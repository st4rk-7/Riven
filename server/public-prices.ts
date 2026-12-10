import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";

import { offerUrl } from "../shared/offer-url.js";
import { currentRates } from "./rates.js";

// Public price search (no sign-in): anyone can look up the lowest prices Riven has seen for a product.
// Only public listing readings are shown: Riven's own server checks and trusted shops' checks (RIV-44),
// so a shop cannot publish a forged page. Nothing about which shop tracks a listing is exposed.
const MAX_RESULTS = 60;

export type PublicOffer = {
  source: string;
  itemId: string;
  url: string | null;
  productName: string;
  price: string;
  currency: string | null;
  availability: string;
  seller: string | null;
  condition: string | null;
  checkedAt: string;
};

// Every word must appear in the title. LIKE wildcards typed by the visitor are matched literally.
export function searchWords(query: string): string[] {
  return query.toLowerCase().split(/\s+/).map((word) => word.replace(/[\\%_]/g, (c) => `\\${c}`))
    .filter(Boolean).slice(0, 8);
}

export async function searchPublicOffers(database: Pool, query: string): Promise<PublicOffer[]> {
  const { rows } = await database.query<{ source: string; item_id: string; observed_at: Date; reading: Record<string, string | null> }>(
    `SELECT source, item_id, observed_at, reading FROM (
        SELECT DISTINCT ON (source, item_id) source, item_id, observed_at, reading
          FROM listing_readings WHERE is_public
         ORDER BY source, item_id, observed_at DESC, id DESC
      ) latest
      WHERE reading->>'price' IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM unnest($1::text[]) AS word
                         WHERE lower(reading->>'productName') NOT LIKE '%' || word || '%')
      ORDER BY observed_at DESC
      LIMIT ${MAX_RESULTS}`,
    [searchWords(query)]);
  return rows.map((row) => ({
    source: row.source,
    itemId: row.item_id,
    url: offerUrl(row.source, row.item_id),
    productName: row.reading.productName ?? "",
    price: row.reading.price!,
    currency: row.reading.currency ?? null,
    availability: row.reading.availability ?? "unknown",
    seller: row.reading.seller ?? null,
    condition: row.reading.condition ?? null,
    checkedAt: row.observed_at.toISOString(),
  }));
}

export function registerPublicPriceRoutes(app: FastifyInstance, database: Pool) {
  app.get("/api/v1/public/prices", async (request, reply) => {
    const { q } = request.query as { q?: unknown };
    if (q !== undefined && (typeof q !== "string" || q.length > 120)) {
      return reply.code(400).send({ code: "INVALID_QUERY", message: "Search with up to 120 characters." });
    }
    const [offers, rates] = await Promise.all([searchPublicOffers(database, q ?? ""), currentRates()]);
    return { offers, rates };
  });
}
