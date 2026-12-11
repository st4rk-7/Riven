import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";

import { offerUrl } from "../shared/offer-url.js";
import { currentRates } from "./rates.js";

// Public price comparison at /prices (no sign-in), in the style of a shopping comparison site:
// products with their lowest price, a product page listing every offer, and recent price changes.
// The catalogue is the products of trusted shops (RIVEN_SHARED_READING_RETAILER_IDS), which opted in,
// with their confirmed offers only. Prices come from public listing readings (RIV-44), so no other
// shop's data, match decisions, own prices or alerts are ever shown, and a forged page cannot appear.
const MAX_PRODUCTS = 48;
const MAX_CHANGES = 50;

export type PublicOffer = {
  source: string; itemId: string; url: string | null; productName: string; price: string; currency: string | null;
  availability: string; seller: string | null; condition: string | null; checkedAt: string;
};
export type PublicProduct = { id: string; name: string; brand: string; offers: PublicOffer[] };
export type PricePoint = { source: string; itemId: string; seller: string | null; price: string; currency: string | null; checkedAt: string };
export type PriceChange = {
  productId: string; productName: string; source: string; url: string | null; seller: string | null;
  price: string; previousPrice: string; currency: string | null; availability: string; changedAt: string;
};

// Every word must appear in the product name or brand. LIKE wildcards typed by the visitor are matched literally.
export function searchWords(query: string): string[] {
  return query.toLowerCase().split(/\s+/).map((word) => word.replace(/[\\%_]/g, (c) => `\\${c}`))
    .filter(Boolean).slice(0, 8);
}

// Confirmed listings of trusted shops' products, each with its latest public priced reading.
const CATALOGUE = `
  WITH tracked AS (
    SELECT DISTINCT ON (o.product_id, o.source, o.item_id) o.product_id, o.source, o.item_id, o.match_status
      FROM observations o JOIN products p ON p.id = o.product_id AND p.retailer_id = o.retailer_id
     WHERE o.retailer_id = ANY($1::text[])
     ORDER BY o.product_id, o.source, o.item_id, o.observed_at DESC, o.id
  ), latest AS (
    SELECT DISTINCT ON (source, item_id) source, item_id, observed_at, reading
      FROM listing_readings WHERE is_public
     ORDER BY source, item_id, observed_at DESC, id DESC
  )
  SELECT p.id, p.name, p.brand, l.source, l.item_id, l.observed_at, l.reading
    FROM tracked t JOIN products p ON p.id = t.product_id
    JOIN latest l ON l.source = t.source AND l.item_id = t.item_id
   WHERE t.match_status = 'confirmed' AND l.reading->>'price' IS NOT NULL`;

type CatalogueRow = { id: string; name: string; brand: string; source: string; item_id: string; observed_at: Date; reading: Record<string, string | null> };

function toOffer(row: Pick<CatalogueRow, "source" | "item_id" | "observed_at" | "reading">): PublicOffer {
  return {
    source: row.source, itemId: row.item_id, url: offerUrl(row.source, row.item_id),
    productName: row.reading.productName ?? "", price: row.reading.price!, currency: row.reading.currency ?? null,
    availability: row.reading.availability ?? "unknown", seller: row.reading.seller ?? null,
    condition: row.reading.condition ?? null, checkedAt: row.observed_at.toISOString(),
  };
}

function group(rows: CatalogueRow[]): PublicProduct[] {
  const products = new Map<string, PublicProduct>();
  for (const row of rows) {
    const product = products.get(row.id) ?? { id: row.id, name: row.name, brand: row.brand, offers: [] };
    product.offers.push(toOffer(row));
    products.set(row.id, product);
  }
  return [...products.values()];
}

export async function searchPublicProducts(database: Pool, trusted: string[], query: string): Promise<PublicProduct[]> {
  if (trusted.length === 0) return [];
  const { rows } = await database.query<CatalogueRow>(
    `SELECT * FROM (${CATALOGUE}) catalogue
      WHERE NOT EXISTS (SELECT 1 FROM unnest($2::text[]) AS word
                         WHERE lower(catalogue.name || ' ' || catalogue.brand) NOT LIKE '%' || word || '%')
      ORDER BY observed_at DESC`,
    [trusted, searchWords(query)]);
  return group(rows).slice(0, MAX_PRODUCTS);
}

export async function publicProduct(database: Pool, trusted: string[], productId: string): Promise<PublicProduct | null> {
  if (trusted.length === 0) return null;
  const { rows } = await database.query<CatalogueRow>(`SELECT * FROM (${CATALOGUE}) catalogue WHERE id = $2`, [trusted, productId]);
  return group(rows)[0] ?? null;
}

// Every public priced reading of a catalogue product's confirmed offers in the last 90 days, oldest first.
export async function publicPriceHistory(database: Pool, trusted: string[], productId: string): Promise<PricePoint[]> {
  if (trusted.length === 0) return [];
  const { rows } = await database.query<{ source: string; item_id: string; observed_at: Date; reading: Record<string, string | null> }>(
    `WITH tracked AS (
       SELECT DISTINCT ON (o.source, o.item_id) o.source, o.item_id, o.match_status
         FROM observations o JOIN products p ON p.id = o.product_id AND p.retailer_id = o.retailer_id
        WHERE o.retailer_id = ANY($1::text[]) AND o.product_id = $2
        ORDER BY o.source, o.item_id, o.observed_at DESC, o.id
     )
     SELECT r.source, r.item_id, r.observed_at, r.reading
       FROM listing_readings r JOIN tracked t ON t.source = r.source AND t.item_id = r.item_id AND t.match_status = 'confirmed'
      WHERE r.is_public AND r.reading->>'price' IS NOT NULL AND r.observed_at > now() - interval '90 days'
      ORDER BY r.observed_at, r.id
      LIMIT 2000`,
    [trusted, productId]);
  return rows.map((row) => ({
    source: row.source, itemId: row.item_id, seller: row.reading.seller ?? null, price: row.reading.price!,
    currency: row.reading.currency ?? null, checkedAt: row.observed_at.toISOString(),
  }));
}

// Consecutive public readings of a catalogue listing whose price changed, newest first.
export async function recentPriceChanges(database: Pool, trusted: string[], productId: string | null = null): Promise<PriceChange[]> {
  if (trusted.length === 0) return [];
  const { rows } = await database.query<{
    product_id: string; name: string; source: string; item_id: string; observed_at: Date;
    price: string; previous_price: string; currency: string | null; seller: string | null; availability: string | null;
  }>(
    `WITH tracked AS (
       SELECT DISTINCT ON (o.product_id, o.source, o.item_id) o.product_id, o.source, o.item_id, o.match_status
         FROM observations o JOIN products p ON p.id = o.product_id AND p.retailer_id = o.retailer_id
        WHERE o.retailer_id = ANY($1::text[]) AND ($2::text IS NULL OR o.product_id = $2)
        ORDER BY o.product_id, o.source, o.item_id, o.observed_at DESC, o.id
     ), readings AS (
       SELECT r.source, r.item_id, r.observed_at, r.reading->>'price' AS price, r.reading->>'currency' AS currency,
              r.reading->>'seller' AS seller, r.reading->>'availability' AS availability,
              lag(r.reading->>'price') OVER w AS previous_price, lag(r.reading->>'currency') OVER w AS previous_currency
         FROM listing_readings r
        WHERE r.is_public AND r.reading->>'price' IS NOT NULL
          AND EXISTS (SELECT 1 FROM tracked t WHERE t.source = r.source AND t.item_id = r.item_id AND t.match_status = 'confirmed')
       WINDOW w AS (PARTITION BY r.source, r.item_id ORDER BY r.observed_at, r.id)
     )
     SELECT DISTINCT ON (r.source, r.item_id, r.observed_at) t.product_id, p.name, r.source, r.item_id, r.observed_at,
            r.price, r.previous_price, r.currency, r.seller, r.availability
       FROM readings r JOIN tracked t ON t.source = r.source AND t.item_id = r.item_id AND t.match_status = 'confirmed'
       JOIN products p ON p.id = t.product_id
      WHERE r.previous_price IS NOT NULL AND r.previous_price::numeric <> r.price::numeric
        AND r.previous_currency IS NOT DISTINCT FROM r.currency
      ORDER BY r.source, r.item_id, r.observed_at DESC`,
    [trusted, productId]);
  return rows
    .sort((a, b) => b.observed_at.getTime() - a.observed_at.getTime())
    .slice(0, MAX_CHANGES)
    .map((row) => ({
      productId: row.product_id, productName: row.name, source: row.source, url: offerUrl(row.source, row.item_id),
      seller: row.seller, price: row.price, previousPrice: row.previous_price, currency: row.currency,
      availability: row.availability ?? "unknown", changedAt: row.observed_at.toISOString(),
    }));
}

export function registerPublicPriceRoutes(app: FastifyInstance, database: Pool, trustedShops: ReadonlySet<string>) {
  const trusted = [...trustedShops];
  app.get("/api/v1/public/products", async (request, reply) => {
    const { q } = request.query as { q?: unknown };
    if (q !== undefined && (typeof q !== "string" || q.length > 120)) {
      return reply.code(400).send({ code: "INVALID_QUERY", message: "Search with up to 120 characters." });
    }
    const [products, rates] = await Promise.all([searchPublicProducts(database, trusted, q ?? ""), currentRates()]);
    return { products, rates };
  });

  app.get("/api/v1/public/products/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const [product, changes, history, rates] = await Promise.all([
      publicProduct(database, trusted, id), recentPriceChanges(database, trusted, id),
      publicPriceHistory(database, trusted, id), currentRates()]);
    return product ? { product, changes, history, rates } : reply.code(404).send({ code: "NOT_FOUND", message: "Product not found." });
  });

  app.get("/api/v1/public/price-changes", async () => {
    const [changes, rates] = await Promise.all([recentPriceChanges(database, trusted), currentRates()]);
    return { changes, rates };
  });
}
