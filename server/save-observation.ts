import { randomUUID } from "node:crypto";

import type { PoolClient } from "pg";

import type { CollectedObservation, ExtensionOffer } from "../shared/collected-observation.js";
import { linkOffer, type RetailerProduct } from "./matching.js";
import type { MatchedRules } from "./sources/extract.js";

// The one save path for competitor offers, used by the extension (Channel A) and the
// scheduled crawler (Channel B), so a listing behaves the same whichever channel updates it.

export type LinkableProduct = RetailerProduct & { id: string };
type OfferDetails = Pick<ExtensionOffer, "shippingCost" | "shippingCurrency" | "condition">;
export type ListingOffer = Omit<ExtensionOffer, "pageUrl" | keyof OfferDetails> & Partial<OfferDetails>;

const SOURCES: Record<string, string> = {
  "www.amazon.co.uk": "Amazon UK",
  "amazon.co.uk": "Amazon UK",
  "www.amazon.sg": "Amazon SG",
  "amazon.sg": "Amazon SG",
  "www.amazon.com": "Amazon US",
  "amazon.com": "Amazon US",
  "www.ebay.com": "eBay US",
  "ebay.com": "eBay US",
  "www.ebay.co.uk": "eBay UK",
  "ebay.co.uk": "eBay UK",
};

const HOSTS: Record<string, string> = { "Amazon UK": "www.amazon.co.uk", "Amazon SG": "www.amazon.sg", "Amazon US": "www.amazon.com" };

export function sourceOf(pageUrl: unknown): string | null {
  if (typeof pageUrl !== "string" || !URL.canParse(pageUrl)) return null;
  return SOURCES[new URL(pageUrl).hostname] ?? null;
}

// An unsuccessful check has no parsed offer, so only use IDs explicit in the URL.
export function itemIdFromPageUrl(pageUrl: unknown): string | null {
  const source = sourceOf(pageUrl);
  if (!source || typeof pageUrl !== "string") return null;
  const url = new URL(pageUrl);
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;

  if (source.startsWith("Amazon ")) {
    const asin = /\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})(?:\/|$)/i.exec(url.pathname);
    return asin?.[1].toUpperCase() ?? null;
  }

  const listing = /^\/itm\/(?:[^/]+\/)?(\d{12})\/?$/.exec(url.pathname);
  if (!listing) return null;
  const variants = url.searchParams.getAll("var");
  if (variants.length === 0) return listing[1];
  if (variants.length !== 1 || !/^\d{1,20}$/.test(variants[0])) return null;
  return [listing[1], variants[0]].join(":");
}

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
  await connection.query(`INSERT INTO observations
    (id, retailer_id, product_id, item_id, product_name, price, currency, availability, seller,
      shipping_cost, shipping_currency, item_condition, source, observed_at, match_status, collected_via, parse_rules)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
  [observation.id, retailerId, observation.productId, observation.itemId, observation.productName,
    observation.price, observation.currency, observation.availability, observation.seller,
    observation.shippingCost, observation.shippingCurrency, observation.condition,
    observation.source, observation.observedAt, observation.matchStatus, observation.collectedVia, parseRules]);
  return observation;
}
