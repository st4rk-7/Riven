// Calls to Riven's API (docs/api.md). The session lives in an HttpOnly cookie.
import type { OfferFreshness } from "../shared/collected-observation.js";

export type Session = {
  user: { id: string; name: string };
  retailer: { id: string; name: string };
};

export type ApiProduct = { id: string; name: string; brand: string; itemId: string | null; ownPrice: string | null; ownCurrency: string | null };

// Units of each currency per euro (European Central Bank daily rates).
export type Rates = { date: string; perEuro: Record<string, number> };

export type ProductEditInput = { name: string; brand: string; ownPrice: string; ownCurrency: string };

export type NewProductInput = { url: string } | { name: string; brand: string };

export type ApiObservation = {
  id: string;
  trackingId?: string;
  discoveryPreview?: boolean;
  productId: string | null;
  itemId: string;
  productName: string;
  price: string | null;
  currency: string | null;
  availability: "in_stock" | "out_of_stock" | "unknown";
  seller: string | null;
  shippingCost: string | null;
  shippingCurrency: string | null;
  condition: string | null;
  source: string;
  observedAt: string;
  matchStatus: "confirmed" | "unverified" | "mismatch";
  collectedVia: "extension" | "crawler";
  freshness?: OfferFreshness;
};

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(
  path: string,
  method: "GET" | "POST" | "PATCH" | "DELETE" = "GET",
  body?: unknown,
  options?: Pick<RequestInit, "cache" | "signal">,
): Promise<T> {
  const response = await fetch(`/api/v1${path}`, {
    ...options,
    method,
    credentials: "include",
    // Fastify rejects an empty body sent as JSON, so only label requests that carry one.
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 204) return undefined as T;
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(response.status, data?.code ?? "INTERNAL_ERROR", data?.message ?? `Request failed (${response.status}).`);
  }
  return data as T;
}

export const api = {
  me: (signal?: AbortSignal) => request<Session>("/auth/me", "GET", undefined, { cache: "no-store", signal }),
  signIn: (email: string, password: string) => request<Session>("/auth/sign-in", "POST", { email, password }),
  signUp: (retailerName: string, email: string, password: string) =>
    request<{ message: string }>("/auth/sign-up", "POST", { retailerName, email, password }),
  verifySignUp: (token: string) => request<Session>("/auth/verify-sign-up", "POST", { token }),
  signOut: (signal: AbortSignal) => request<void>("/auth/sign-out", "POST", undefined, { signal }),
  products: () => request<{ products: ApiProduct[] }>("/products").then((r) => r.products),
  createProduct: (input: NewProductInput) => request<ApiProduct>("/products", "POST", input),
  observations: () => request<ApiObservation[]>("/observations?includeFreshness=true"),
  discoverCompetitors: (productId: string) =>
    request<{ discovered: number }>(`/products/${productId}/discover`, "POST"),
  addEbayCandidates: (productId: string, candidates: unknown[]) =>
    request<{ discovered: number }>(`/products/${productId}/discover/ebay`, "POST", { candidates }),
  updateMatchStatus: (observationId: string, matchStatus: "confirmed" | "mismatch") =>
    request<ApiObservation>(`/observations/${observationId}`, "PATCH", { matchStatus }),
  updateProduct: (productId: string, input: ProductEditInput) =>
    request<ApiProduct>(`/products/${productId}`, "PATCH", input),
  removeProduct: (productId: string) => request<void>(`/products/${productId}`, "DELETE"),
  removeListing: (observationId: string) => request<void>(`/observations/${observationId}/listing`, "DELETE"),
  // Comparisons still work in one currency when rates are unavailable.
  rates: () => request<Rates>("/rates").catch(() => null),
};
