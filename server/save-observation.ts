import { randomUUID } from "node:crypto";

import type { PoolClient } from "pg";

import type { CollectedObservation, ExtensionOffer } from "../shared/collected-observation.js";
import { recordAlerts } from "./alerts.js";
import { linkOffer, type RetailerProduct } from "./matching.js";
import type { MatchedRules } from "./sources/extract.js";

// The one save path for competitor offers, used by the extension (Channel A) and the
// scheduled crawler (Channel B), so a listing behaves the same whichever channel updates it.

export type LinkableProduct = RetailerProduct & { id: string };
type OfferDetails = Pick<ExtensionOffer, "shippingCost" | "shippingCurrency" | "condition">;
export type ListingOffer = Omit<ExtensionOffer, "pageUrl" | "clientAttemptId" | keyof OfferDetails> & Partial<OfferDetails>;

export { itemIdFromPageUrl, sourceOf } from "../shared/offer-url.js";

const UNCHANGED_WINDOW_MS = 6 * 60 * 60 * 1000;
// Every value the retailer sees; any difference stores a new observation.
const UNCHANGED_FIELDS = ["productId", "productName", "price", "currency", "availability", "seller",
  "shippingCost", "shippingCurrency", "condition", "matchStatus"] as const;
type UnchangedField = (typeof UNCHANGED_FIELDS)[number];

const HOSTS: Record<string, string> = { "Amazon UK": "www.amazon.co.uk", "Amazon SG": "www.amazon.sg", "Amazon US": "www.amazon.com" };

// The page a listing lives on, or null for a source Riven cannot fetch.
export function listingUrl(source: string, itemId: string): string | null {
  return HOSTS[source] ? `https://${HOSTS[source]}/dp/${itemId}` : null;
}

export function buildObservation(
  offer: ListingOffer,
  source: string,
  collectedVia: CollectedObservation["collectedVia"],
  now: Date,
  products: LinkableProduct[] = [],
): CollectedObservation {
  const link = linkOffer(products, { ...offer, source });
  return {
    id: randomUUID(),
    productId: link?.product.id ?? null,
    itemId: offer.itemId,
    productName: offer.productName,
    price: offer.price,
    currency: offer.currency,
    availability: offer.availability,
    seller: offer.seller,
    shippingCost: offer.shippingCost ?? null,
    shippingCurrency: offer.shippingCurrency ?? null,
    condition: offer.condition ?? null,
    source,
    observedAt: now.toISOString(),
    // An offer linked to no product stays unverified until the retailer decides.
    matchStatus: link?.status ?? "unverified",
    collectedVia,
  };
}

// Saves one observation inside the caller's transaction.
export async function saveObservation(
  connection: PoolClient,
  retailerId: string,
  offer: ListingOffer,
  source: string,
  collectedVia: CollectedObservation["collectedVia"],
  now = new Date(),
  // Which site rule read each field; null when the page was parsed outside the server.
  parseRules: MatchedRules | null = null,
  publishReading = false,
): Promise<CollectedObservation> {
  const { rows: products } = await connection.query<LinkableProduct>(
    'SELECT id, name, brand, item_id AS "itemId" FROM products WHERE retailer_id = $1 ORDER BY id', [retailerId]);
  const observation = buildObservation(offer, source, collectedVia, now, products);
  // A listing Riven already tracks keeps its product and the retailer's match decision.
  const { rows: [tracked] } = await connection.query<{ productId: string; matchStatus: CollectedObservation["matchStatus"] }>(
    `SELECT product_id AS "productId", match_status AS "matchStatus" FROM observations
      WHERE retailer_id = $1 AND source = $2 AND item_id = $3 AND product_id IS NOT NULL
      ORDER BY observed_at DESC, id LIMIT 1`,
    [retailerId, source, observation.itemId]);
  if (tracked) Object.assign(observation, tracked);
  // FR-06: an identical reading within 6 h adds no observation; the caller still records the attempt.
  const { rows: [latest] } = await connection.query<Pick<CollectedObservation, "id" | "collectedVia" | UnchangedField>
    & { observedAt: Date; listingReadingId: string }>(
    `SELECT id, observed_at AS "observedAt", collected_via AS "collectedVia", product_id AS "productId",
       product_name AS "productName", price, currency, availability, seller, shipping_cost AS "shippingCost",
       shipping_currency AS "shippingCurrency", item_condition AS "condition", match_status AS "matchStatus",
       listing_reading_id AS "listingReadingId"
      FROM observations WHERE retailer_id = $1 AND source = $2 AND item_id = $3
      ORDER BY observed_at DESC, id LIMIT 1`,
    [retailerId, source, observation.itemId]);
  if (latest && now.getTime() - latest.observedAt.getTime() < UNCHANGED_WINDOW_MS
      && UNCHANGED_FIELDS.every((field) => latest[field] === observation[field])) {
    // A trusted re-check still publishes the reading it confirmed.
    if (publishReading) await publish(connection, latest.listingReadingId);
    return { ...observation, id: latest.id, observedAt: latest.observedAt.toISOString(), collectedVia: latest.collectedVia };
  }
  const { rows: [saved] } = await connection.query<{ listing_reading_id: string }>(`INSERT INTO observations
    (id, retailer_id, product_id, item_id, product_name, price, currency, availability, seller,
      shipping_cost, shipping_currency, item_condition, source, observed_at, match_status, collected_via, parse_rules)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
    RETURNING listing_reading_id`,
  [observation.id, retailerId, observation.productId, observation.itemId, observation.productName,
    observation.price, observation.currency, observation.availability, observation.seller,
    observation.shippingCost, observation.shippingCurrency, observation.condition,
    observation.source, observation.observedAt, observation.matchStatus, observation.collectedVia, parseRules]);
  if (publishReading) await publish(connection, saved.listing_reading_id);
  await recordAlerts(connection, retailerId, observation, latest);
  return observation;
}

function publish(connection: PoolClient, listingReadingId: string) {
  return connection.query("UPDATE listing_readings SET is_public = true WHERE id = $1 AND NOT is_public", [listingReadingId]);
}
