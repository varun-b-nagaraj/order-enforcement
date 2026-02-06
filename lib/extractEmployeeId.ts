import "server-only";

import type { EcwidExtraField, EcwidOrder } from "@/lib/ecwid";

function normalizeKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function isEmployeeIdKey(value: string): boolean {
  const k = normalizeKey(value);
  return (
    k === "pvhvhag" ||
    k === "employee_id" ||
    k === "employeeid" ||
    k === "employee" ||
    k === "employee_number" ||
    k === "employeeid_number" ||
    k === "snumber" ||
    k === "enumber" ||
    k === "s_number_or_e_number" ||
    k === "s_number_e_number" ||
    k.includes("s_number") ||
    k.includes("e_number") ||
    k.includes("employee_id")
  );
}

function toNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function extractFromExtraFields(fields: EcwidExtraField[] | undefined): string | null {
  if (!fields || !Array.isArray(fields)) return null;
  for (const field of fields) {
    const keyCandidates = [field.id, field.title, field.name].filter(
      (v): v is string => typeof v === "string" && v.trim().length > 0
    );
    if (!keyCandidates.some(isEmployeeIdKey)) continue;

    const direct = toNonEmptyString(field.value);
    if (direct) return direct;

    if (typeof field.value === "number" && Number.isFinite(field.value)) {
      return String(field.value);
    }

    if (field.value && typeof field.value === "object") {
      const maybeValue = (field.value as { value?: unknown }).value;
      const nested = toNonEmptyString(maybeValue);
      if (nested) return nested;
    }
  }
  return null;
}

function extractFromComments(orderComments: unknown): string | null {
  const comments = toNonEmptyString(orderComments);
  if (!comments) return null;

  const patterns: RegExp[] = [
    /employee\s*id\s*[:=#]\s*([A-Za-z0-9_-]{2,64})/i,
    /employee_id\s*[:=#]\s*([A-Za-z0-9_-]{2,64})/i,
    /\bemployeeId\b\s*[:=#]\s*([A-Za-z0-9_-]{2,64})/i,
    /\b(sNumber|eNumber)\b\s*[:=#]\s*([A-Za-z0-9_-]{2,64})/i
  ];

  for (const re of patterns) {
    const match = comments.match(re);
    if (!match) continue;
    const candidate = match[2] ?? match[1];
    const value = toNonEmptyString(candidate);
    if (value) return value;
  }

  return null;
}

export function extractEmployeeId(order: EcwidOrder): string | null {
  const fromOrderExtraFields = extractFromExtraFields(order.orderExtraFields);
  if (fromOrderExtraFields) return fromOrderExtraFields;

  const fromExtraFields = extractFromExtraFields(order.extraFields);
  if (fromExtraFields) return fromExtraFields;

  const fromComments = extractFromComments(order.orderComments);
  if (fromComments) return fromComments;

  return null;
}
