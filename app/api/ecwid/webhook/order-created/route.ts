import { NextResponse, type NextRequest } from "next/server";
import { timingSafeEqual } from "crypto";

import { cancelOrder, getOrder, type EcwidOrder } from "@/lib/ecwid";
import { extractEmployeeId } from "@/lib/extractEmployeeId";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required env var: ${name}`);
  return value;
}

function requireNumberEnv(name: string): number {
  const value = requireEnv(name);
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Env var ${name} must be a number`);
  }
  return parsed;
}

function safeEqual(a: string, b: string): boolean {
  const aBuf = Buffer.from(a);
  const bBuf = Buffer.from(b);
  if (aBuf.length !== bBuf.length) return false;
  return timingSafeEqual(aBuf, bBuf);
}

function extractInternalId(payload: unknown): number | null {
  if (!payload || typeof payload !== "object") return null;
  const record = payload as Record<string, unknown>;

  const orderMaybe = record["order"];
  if (orderMaybe && typeof orderMaybe === "object") {
    const orderRecord = orderMaybe as Record<string, unknown>;
    const id = orderRecord["id"];
    if (typeof id === "number" && Number.isFinite(id)) return id;
  }

  const directId = record["id"];
  if (typeof directId === "number" && Number.isFinite(directId)) return directId;

  const orderId = record["orderId"];
  if (typeof orderId === "number" && Number.isFinite(orderId)) return orderId;

  const entityId = record["entityId"];
  if (typeof entityId === "number" && Number.isFinite(entityId)) return entityId;
  if (typeof entityId === "string") {
    const parsed = Number(entityId);
    if (Number.isFinite(parsed)) return parsed;
  }

  return null;
}

function coerceOrder(payload: unknown): EcwidOrder | null {
  if (!payload || typeof payload !== "object") return null;
  const record = payload as Record<string, unknown>;
  const orderMaybe = record["order"];
  if (orderMaybe && typeof orderMaybe === "object") {
    return orderMaybe as EcwidOrder;
  }
  return record as EcwidOrder;
}

function extractContact(order: EcwidOrder): { email?: string; name?: string; phone?: string } {
  const email = typeof order.email === "string" && order.email.trim().length > 0 ? order.email.trim() : undefined;

  const nameCandidate =
    order.billingPerson?.name?.trim() ||
    order.shippingPerson?.name?.trim() ||
    undefined;
  const name = nameCandidate && nameCandidate.length > 0 ? nameCandidate : undefined;

  const phoneCandidate =
    order.billingPerson?.phone?.trim() ||
    order.shippingPerson?.phone?.trim() ||
    undefined;
  const phone = phoneCandidate && phoneCandidate.length > 0 ? phoneCandidate : undefined;

  return { email, name, phone };
}

export async function POST(req: NextRequest) {
  const expectedSecret = requireEnv("WEBHOOK_SHARED_SECRET");
  const providedSecret = req.headers.get("x-webhook-secret") ?? "";

  if (!safeEqual(providedSecret, expectedSecret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let payload: unknown;
  try {
    payload = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const internalId = extractInternalId(payload);
  if (!internalId) {
    console.warn("Webhook payload missing order id; skipping");
    return NextResponse.json({ ok: true });
  }

  const icedTeaProductId = requireNumberEnv("ICED_TEA_PRODUCT_ID");

  let order = coerceOrder(payload);
  if (!order || !Array.isArray(order.items)) {
    order = await getOrder(internalId);
  }
  if (!order) {
    console.warn("Unable to resolve order; skipping", { internalId });
    return NextResponse.json({ ok: true });
  }

  const hasIcedTea = (order.items ?? []).some((i) => i?.productId === icedTeaProductId);
  if (!hasIcedTea) {
    return NextResponse.json({ ok: true });
  }

  const employeeId = extractEmployeeId(order);
  if (!employeeId) {
    console.warn("Missing employeeId; cancelling", { internalId });
    await cancelOrder(internalId, "Missing Employee ID for iced tea enforcement.");
    return NextResponse.json({ ok: true });
  }

  const nowIso = new Date().toISOString();
  const contact = extractContact(order);

  const sb = supabaseAdmin();

  // 1) Prefer atomic update of an existing, unclaimed row.
  const updateAttempt = await sb
    .from("tea_claims")
    .update({
      has_ordered: true,
      order_internal_id: internalId,
      ordered_at: nowIso,
      updated_at: nowIso,
      email: contact.email,
      name: contact.name,
      phone: contact.phone
    })
    .eq("employee_id", employeeId)
    .eq("has_ordered", false)
    .select("employee_id")
    .maybeSingle();

  if (updateAttempt.error) {
    console.error("Failed to update claim (existing)", { message: updateAttempt.error.message, internalId });
    // Best-effort strict enforcement: cancel when DB update fails.
    await cancelOrder(internalId, "Internal enforcement error (db update).");
    return NextResponse.json({ ok: true });
  }

  if (updateAttempt.data?.employee_id) {
    console.info("Iced tea claimed (updated existing)", { employeeId, internalId });
    return NextResponse.json({ ok: true });
  }

  // 2) No row updated: either already claimed or row missing.
  const existing = await sb
    .from("tea_claims")
    .select("has_ordered")
    .eq("employee_id", employeeId)
    .maybeSingle();

  if (existing.error) {
    console.error("Failed to read claim", { message: existing.error.message, internalId });
    await cancelOrder(internalId, "Internal enforcement error (db read).");
    return NextResponse.json({ ok: true });
  }

  if (existing.data?.has_ordered === true) {
    console.warn("Duplicate iced tea order; cancelling", { employeeId, internalId });
    await cancelOrder(internalId, "Duplicate iced tea claim for this employee ID.");
    return NextResponse.json({ ok: true });
  }

  const insertAttempt = await sb
    .from("tea_claims")
    .insert({
      employee_id: employeeId,
      has_ordered: true,
      order_internal_id: internalId,
      ordered_at: nowIso,
      updated_at: nowIso,
      email: contact.email,
      name: contact.name,
      phone: contact.phone
    })
    .select("employee_id")
    .single();

  if (insertAttempt.error) {
    // If another request inserted first, treat as duplicate.
    if (insertAttempt.error.code === "23505") {
      console.warn("Concurrent claim detected; cancelling", { employeeId, internalId });
      await cancelOrder(internalId, "Duplicate iced tea claim (concurrent).");
      return NextResponse.json({ ok: true });
    }

    console.error("Failed to insert claim", { message: insertAttempt.error.message, internalId });
    await cancelOrder(internalId, "Internal enforcement error (db insert).");
    return NextResponse.json({ ok: true });
  }

  console.info("Iced tea claimed (inserted)", { employeeId, internalId });
  return NextResponse.json({ ok: true });
}

