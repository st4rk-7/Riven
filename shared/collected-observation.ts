import { z } from "zod";

export const ClientAttemptIdSchema = z.uuid().optional();

// What the browser extension sends: one offer read from a page the user viewed.
export const ExtensionOfferSchema = z
  .object({
    pageUrl: z.url(),
    clientAttemptId: ClientAttemptIdSchema,
    itemId: z.string().regex(/^[A-Za-z0-9:_-]{1,64}$/),
    productName: z.string().trim().min(1).max(500),
    price: z
      .string()
      .regex(/^\d+\.\d{2}$/)
      .nullable(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .nullable(),
    availability: z.enum(["in_stock", "out_of_stock", "unknown"]),
    seller: z.string().trim().max(200).nullable(),
    shippingCost: z.string().regex(/^\d+\.\d{2}$/).nullable().default(null),
    shippingCurrency: z.string().regex(/^[A-Z]{3}$/).nullable().default(null),
    condition: z.string().trim().min(1).max(80).nullable().default(null),
  })
  .refine((offer) => offer.price === null || offer.currency !== null, {
    message: "A price needs a currency.",
    path: ["currency"],
  })
  .refine((offer) => offer.shippingCost === null || offer.shippingCurrency !== null, {
    message: "A shipping cost needs a currency.",
    path: ["shippingCurrency"],
  });

export type ExtensionOffer = z.infer<typeof ExtensionOfferSchema>;

// What the extension sends now: the product part of a page; the server reads it and discards it (NFR-12).
export const CapturedPageSchema = z.object({
  pageUrl: z.url(),
  html: z.string().min(1).max(2_000_000),
  clientAttemptId: ClientAttemptIdSchema,
});

// What Riven stores and shows for a collected offer.
export type CollectedObservation = {
  id: string;
  // The retailer product this offer was linked to; null when none matched.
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
};

// What the extension sends when it could not read an offer from a page.
export const AttemptReportSchema = z.object({
  pageUrl: z.url(),
  status: z.enum(["failed", "blocked"]),
  reason: z.string().trim().min(1).max(300),
  clientAttemptId: ClientAttemptIdSchema,
  attemptedAt: z.iso.datetime().optional(),
});

export type AttemptReport = z.infer<typeof AttemptReportSchema>;

export type OfferFreshness = {
  lastCheckedAt: string | null;
  lastSuccessfulAt: string | null;
  consecutiveFailures: number;
  checkStatus: "unknown" | "healthy" | "retrying" | "failing";
  staleAt: string | null;
  isStale: boolean;
};

// One try at collecting an offer, kept whether or not it produced an observation.
export type CollectionAttempt = {
  id: string;
  productId: string | null;
  itemId: string | null;
  source: string;
  status: "ok" | "blocked" | "failed";
  reason: string | null;
  attemptedAt: string;
};
