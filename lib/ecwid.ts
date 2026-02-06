import "server-only";

type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required env var: ${name}`);
  return value;
}

function ecwidBaseUrl(): string {
  const storeId = requireEnv("ECWID_STORE_ID");
  return `https://app.ecwid.com/api/v3/${encodeURIComponent(storeId)}`;
}

function ecwidAuthHeader(): string {
  const token = requireEnv("ECWID_SECRET_TOKEN");
  return `Bearer ${token}`;
}

async function safeReadJson<T>(response: Response): Promise<T | null> {
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("application/json")) return null;
  return (await response.json()) as T;
}

export async function ecwidRequest<T>(
  path: string,
  method: HttpMethod,
  body?: unknown
): Promise<{ ok: true; data: T | null } | { ok: false; status: number; errorText: string }> {
  const url = new URL(path.startsWith("/") ? path : `/${path}`, ecwidBaseUrl());

  const res = await fetch(url, {
    method,
    headers: {
      Authorization: ecwidAuthHeader(),
      "Content-Type": "application/json"
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store"
  });

  if (!res.ok) {
    const errorText = await res.text().catch(() => "");
    return { ok: false, status: res.status, errorText };
  }

  const data = await safeReadJson<T>(res);
  return { ok: true, data };
}

export type EcwidOrderItem = {
  productId?: number;
  name?: string;
  quantity?: number;
};

export type EcwidExtraField = {
  id?: string;
  title?: string;
  name?: string;
  value?: unknown;
};

export type EcwidOrder = {
  id?: number;
  email?: string;
  orderComments?: string;
  items?: EcwidOrderItem[];
  orderExtraFields?: EcwidExtraField[];
  extraFields?: EcwidExtraField[];
  billingPerson?: {
    name?: string;
    phone?: string;
  };
  shippingPerson?: {
    name?: string;
    phone?: string;
  };
};

export async function getOrder(internalId: number): Promise<EcwidOrder | null> {
  const res = await ecwidRequest<EcwidOrder>(`/orders/${internalId}`, "GET");
  if (!res.ok) {
    console.warn("Ecwid getOrder failed", { internalId, status: res.status });
    return null;
  }
  return res.data;
}

export async function cancelOrder(internalId: number, reason: string): Promise<boolean> {
  // Ecwid order update fields can vary based on API version/config.
  // Assumption: setting paymentStatus to CANCELLED cancels/voids the order in Ecwid.
  // TODO: Confirm exact semantics in Ecwid API docs and adjust if needed.
  const payload = {
    paymentStatus: "CANCELLED",
    privateAdminNotes: reason
  };

  const res = await ecwidRequest<unknown>(`/orders/${internalId}`, "PUT", payload);
  if (!res.ok) {
    console.error("Ecwid cancelOrder failed", { internalId, status: res.status });
    return false;
  }

  console.info("Ecwid order cancelled", { internalId });
  return true;
}
