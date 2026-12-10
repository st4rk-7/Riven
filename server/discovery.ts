import { randomUUID } from "node:crypto";
import * as cheerio from "cheerio";
import type { Pool } from "pg";
import { defaultAmazonHost, sourceNameForHost } from "./crawler.js";
import { recordAttempt } from "./attempts.js";
import { isCaptchaPage } from "./sources/amazon-collector.js";
import { matchOffer } from "./matching.js";
import { parsePrice } from "./sources/amazon.js";

// Competitor listings kept per product, so repeated discovery cannot flood the offer list.
const MAX_LISTINGS_PER_PRODUCT = 5;

export type SearchCandidate = {
  asin: string;
  productName: string;
  price: string | null;
  currency: string | null;
  availability: "in_stock" | "out_of_stock" | "unknown";
  seller: string | null;
};

// Searches Amazon for competitor candidate products matching a query.
export async function searchAmazonCandidates(
  query: string,
  host: string = defaultAmazonHost(),
): Promise<
  { status: "ok"; candidates: SearchCandidate[] }
  | { status: "failed" | "blocked"; reason: string }
> {
  const url = `https://${host}/s?k=${encodeURIComponent(query)}`;
  const response = await fetch(url, {
    headers: {
      "User-Agent": "RivenBot/0.1 (EC5406 student project)",
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9",
    },
  });

  const html = await response.text();
  if ([403, 429, 503].includes(response.status) || isCaptchaPage(html)) {
    return { status: "blocked", reason: `Discovery blocked (HTTP ${response.status})` };
  }
  if (!response.ok) return { status: "failed", reason: `Discovery returned HTTP ${response.status}` };
  return { status: "ok", candidates: parseSearchResults(html) };
}

// Reads search result cards in page order, one per ASIN.
export function parseSearchResults(html: string): SearchCandidate[] {
  const $ = cheerio.load(html);
  const candidates = new Map<string, SearchCandidate>();

  $("[data-asin]").each((_, el) => {
    const asin = $(el).attr("data-asin")?.trim();
    if (!asin || asin.length !== 10 || candidates.has(asin)) return;
    const headings = $(el).find("h2");
    // Amazon UK cards put the brand in one heading and the full title in another's aria-label.
    const title = (headings.filter("[aria-label]").first().attr("aria-label") ?? headings.last().text()).trim();
    if (title.length < 3) return;
    const brand = headings.length > 1 ? headings.first().text().trim() : "";
    const productName = brand && !title.toLowerCase().startsWith(brand.toLowerCase()) ? `${brand} ${title}` : title;
    const { price, currency } = parsePrice($(el).find(".a-price .a-offscreen").first().text().trim());
    candidates.set(asin, {
      asin,
      productName,
      price,
      currency,
      availability: "unknown", // Search-card prices do not establish stock.
      // Result cards do not name the seller; the product page or extension does.
      seller: null,
    });
  });

  return [...candidates.values()];
}

// Discovers competitors for a retailer product and adds candidate observations.
export async function discoverProductCompetitors(
  database: Pool,
  retailerId: string,
  productId: string,
  host: string = defaultAmazonHost(),
): Promise<number> {
  const { rows: products } = await database.query<{ id: string; name: string; brand: string; asin: string | null }>(
    'SELECT id, name, brand, item_id AS asin FROM products WHERE id = $1 AND retailer_id = $2',
    [productId, retailerId],
  );
  if (products.length === 0) return 0;

  const target = products[0];
  const searchQuery = target.brand ? `${target.brand} ${target.name}` : target.name;
  const source = sourceNameForHost(host);
  const search = await searchAmazonCandidates(searchQuery, host).catch(async (error: unknown) => {
    await recordAttempt(database, retailerId, {
      productId: target.id, source, itemId: null, status: "failed", reason: "Discovery request failed",
    });
    throw error;
  });
  if (search.status !== "ok") {
    await recordAttempt(database, retailerId, {
      productId: target.id, source, itemId: null, status: search.status, reason: search.reason,
    });
    return 0;
  }
  return addDiscoveredListings(database, retailerId, target, source,
    search.candidates.map(({ asin, ...candidate }) => ({ itemId: asin, ...candidate })));
}

export type DiscoveredListing = Omit<SearchCandidate, "asin"> & { itemId: string };
type DiscoveryTarget = { id: string; name: string; brand: string; asin: string | null };

// Adds search results as unverified listings (the product's own item ID is confirmed), up to the cap per marketplace.
async function addDiscoveredListings(
  database: Pool, retailerId: string, target: DiscoveryTarget, source: string, candidates: DiscoveredListing[],
): Promise<number> {
  if (candidates.length === 0) return 0;
  const now = new Date().toISOString();
  let added = 0;

  const connection = await database.connect();
  try {
    await connection.query("BEGIN");
    // Locking the product serialises concurrent discovery so the cap holds.
    await connection.query("SELECT 1 FROM products WHERE id = $1 FOR UPDATE", [target.id]);
    const { rows: listed } = await connection.query<{ item_id: string }>(
      "SELECT DISTINCT item_id FROM observations WHERE retailer_id = $1 AND product_id = $2 AND source = $3",
      [retailerId, target.id, source],
    );
    const known = new Set(listed.map((row) => row.item_id));
    for (const candidate of candidates) {
      if (known.size >= MAX_LISTINGS_PER_PRODUCT) break;
      if (known.has(candidate.itemId)) continue;

      // A different item ID can still be the same product, so judge it by title, model and pack size.
      const sameItem = target.asin === candidate.itemId;
      if (!sameItem && matchOffer(target, { productName: candidate.productName }) === "mismatch") continue;
      known.add(candidate.itemId);

      await connection.query(
        `INSERT INTO observations
          (id, retailer_id, product_id, item_id, product_name, price, currency, availability, seller, source, observed_at, match_status, collected_via)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'crawler')`,
        [randomUUID(), retailerId, target.id, candidate.itemId, candidate.productName, candidate.price,
          candidate.currency, candidate.availability, candidate.seller, source, now, sameItem ? "confirmed" : "unverified"],
      );
      await recordAttempt(connection, retailerId, {
        productId: target.id, source, itemId: candidate.itemId, status: "ok", reason: null,
      }, now);
      added++;
    }
    await connection.query("COMMIT");
  } catch (error) {
    await connection.query("ROLLBACK");
    throw error;
  } finally {
    connection.release();
  }

  return added;
}

// eBay blocks server requests, so the extension searches eBay in the retailer's browser and the website
// sends the result cards here. They are treated like Amazon search cards: unverified until the retailer confirms.
export async function addEbayCandidates(
  database: Pool, retailerId: string, productId: string, candidates: DiscoveredListing[],
): Promise<number | null> {
  const { rows: [target] } = await database.query<DiscoveryTarget>(
    "SELECT id, name, brand, item_id AS asin FROM products WHERE id = $1 AND retailer_id = $2", [productId, retailerId]);
  return target ? addDiscoveredListings(database, retailerId, target, "eBay US", candidates) : null;
}
