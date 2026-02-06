import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { supabaseAdmin } from "@/lib/supabaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RateEntry = { count: number; resetAt: number };

declare global {
  // eslint-disable-next-line no-var
  var __teaEligibilityRate: Map<string, RateEntry> | undefined;
}

const rateMap: Map<string, RateEntry> = globalThis.__teaEligibilityRate ?? new Map<string, RateEntry>();
globalThis.__teaEligibilityRate = rateMap;

const WINDOW_MS = 5 * 60 * 1000;
const MAX_REQUESTS_PER_WINDOW = 30;

function getClientIp(req: NextRequest): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0]?.trim() || "unknown";
  const realIp = req.headers.get("x-real-ip");
  if (realIp) return realIp.trim();
  return "unknown";
}

function rateLimitOrThrow(ip: string): { limited: true; retryAfterSeconds: number } | { limited: false } {
  const now = Date.now();
  const entry = rateMap.get(ip);
  if (!entry || entry.resetAt <= now) {
    rateMap.set(ip, { count: 1, resetAt: now + WINDOW_MS });
    return { limited: false };
  }

  if (entry.count >= MAX_REQUESTS_PER_WINDOW) {
    const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    return { limited: true, retryAfterSeconds };
  }

  entry.count += 1;
  rateMap.set(ip, entry);
  return { limited: false };
}

const BodySchema = z.object({
  employeeId: z.string().trim().min(1).max(64),
  email: z.string().email().optional(),
  name: z.string().trim().min(1).max(200).optional(),
  phone: z.string().trim().min(1).max(50).optional()
});

type TeaClaimUpsert = {
  employee_id: string;
  updated_at: string;
  email?: string;
  name?: string;
  phone?: string;
};

export async function POST(req: NextRequest) {
  const ip = getClientIp(req);
  const limited = rateLimitOrThrow(ip);
  if (limited.limited) {
    return NextResponse.json(
      { error: "Rate limit exceeded" },
      {
        status: 429,
        headers: {
          "Retry-After": String(limited.retryAfterSeconds)
        }
      }
    );
  }

  let parsedBody: z.infer<typeof BodySchema>;
  try {
    parsedBody = BodySchema.parse(await req.json());
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const payload: TeaClaimUpsert = {
    employee_id: parsedBody.employeeId,
    updated_at: new Date().toISOString()
  };
  if (parsedBody.email) payload.email = parsedBody.email;
  if (parsedBody.name) payload.name = parsedBody.name;
  if (parsedBody.phone) payload.phone = parsedBody.phone;

  const sb = supabaseAdmin();
  const { data, error } = await sb
    .from("tea_claims")
    .upsert(payload, { onConflict: "employee_id" })
    .select("has_ordered")
    .single();

  if (error) {
    console.error("Eligibility upsert failed", { message: error.message });
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }

  if (data?.has_ordered) {
    return NextResponse.json({ eligible: false, reason: "Already claimed iced tea." });
  }

  return NextResponse.json({ eligible: true });
}

