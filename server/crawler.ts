import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { listingUrl, saveObservation } from "./save-observation.js";
import { collectAmazonOffer } from "./sources/amazon-collector.js";

// One competitor page Riven re-checks: a listing linked to a product, or the product's own item ID.
export type CrawlTarget = {
  retailerId: string;
  productId: string;
  source: string;
  itemId: string;
};

export type CrawlSummary = {
  total: number;
  ok: number;
  blocked: number;
  failed: number;
};

export type CrawlOptions = {
  allowedHosts?: string[];
  timeoutSecs?: number;
  baseUrl?: string;
  host?: string;
};

export function defaultAmazonHost(): string {
  return process.env.AMAZON_HOST || "amazon.sg";
}

export function sourceNameForHost(hostOrUrl: string): string {
  if (hostOrUrl.includes(".sg")) return "Amazon SG";
  if (hostOrUrl.includes(".co.uk")) return "Amazon UK";
  if (hostOrUrl.includes(".com")) return "Amazon US";
  return "Amazon";
}

// Collects one listing's page and saves it through the same path as the extension.
// Success -> observation (collected_via = 'crawler') + attempt (status = 'ok').
// Blocked / Failed -> attempt (status = 'blocked'|'failed'), earlier observations kept intact.
export async function crawlListing(
  database: Pool,
  target: CrawlTarget,
  options?: CrawlOptions,
): Promise<{ status: "ok" | "blocked" | "failed"; reason?: string }> {
  const result = await collectTarget(target, options);
  const connection = await database.connect();
  try {
    await connection.query("BEGIN");
    await saveCrawlResult(connection, target, result);
    await connection.query("COMMIT");
  } catch (error) {
    await connection.query("ROLLBACK");
    throw error;
  } finally {
    connection.release();
  }
  return result.status === "ok" ? { status: "ok" } : { status: result.status, reason: result.reason };
}

async function collectTarget(target: CrawlTarget, options?: CrawlOptions) {
  const url = options?.baseUrl ? `${options.baseUrl}/${target.itemId}` : listingUrl(target.source, target.itemId);
  return url
    ? collectAmazonOffer(url, options)
    : { status: "failed" as const, reason: `No collector for ${target.source}`, observedAt: new Date().toISOString() };
}

async function saveCrawlResult(
  connection: PoolClient,
  target: CrawlTarget,
  result: Awaited<ReturnType<typeof collectTarget>>,
): Promise<void> {
  if (result.status === "ok") {
    await saveObservation(connection, target.retailerId, { ...result.offer, itemId: result.offer.itemId || target.itemId },
      target.source, "crawler", new Date(result.observedAt), result.rules);
  }
  await connection.query(
    `INSERT INTO attempts (id, retailer_id, product_id, source, status, reason, attempted_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [randomUUID(), target.retailerId, target.productId, target.source, result.status,
      result.status === "ok" ? null : result.reason, result.observedAt],
  );
}

// Every listing linked to a product (unless the retailer rejected it), plus each product's own item ID.
const TARGETS = `
  SELECT "retailerId", "productId", source, "itemId" FROM (
    SELECT DISTINCT ON (product_id, source, item_id)
      retailer_id AS "retailerId", product_id AS "productId", source, item_id AS "itemId", match_status
    FROM observations WHERE source IN ('Amazon UK', 'Amazon SG', 'Amazon US')
      AND product_id IS NOT NULL AND ($1::text IS NULL OR retailer_id = $1)
      AND ($3::text IS NULL OR product_id = $3)
    ORDER BY product_id, source, item_id, observed_at DESC, id
  ) latest WHERE match_status <> 'mismatch'
  UNION
  SELECT retailer_id, id, $2, item_id FROM products WHERE item_id ~ '^[A-Z0-9]{10}$'
    AND ($1::text IS NULL OR retailer_id = $1)
    AND ($3::text IS NULL OR id = $3)
  ORDER BY 1, 2, 3, 4`;

// Sweeps tracked listings. Optional retailerId restricts to one retailer.
export async function crawlRetailerProducts(
  database: Pool,
  retailerId?: string,
  options?: CrawlOptions,
): Promise<CrawlSummary> {
  const ownSource = sourceNameForHost(options?.host ?? defaultAmazonHost());
  const { rows: targets } = await database.query<CrawlTarget>(TARGETS, [retailerId ?? null, ownSource, null]);

  const summary: CrawlSummary = { total: targets.length, ok: 0, blocked: 0, failed: 0 };
  for (const target of targets) {
    try {
      const res = await crawlListing(database, target, options);
      if (res.status === "ok") summary.ok++;
      else if (res.status === "blocked") summary.blocked++;
      else summary.failed++;
    } catch {
      summary.failed++;
    }
  }
  return summary;
}

// Keep the selected product locked until its checks and next due time are saved together.
export async function crawlNextDueProduct(database: Pool, options?: CrawlOptions): Promise<string | null> {
  const connection = await database.connect();
  try {
    await connection.query("BEGIN");
    const { rows: [product] } = await connection.query<{ id: string; retailer_id: string }>(
      `SELECT id, retailer_id FROM products AS product
        WHERE check_every_hours IS NOT NULL AND next_check_at <= now()
          AND (item_id ~ '^[A-Z0-9]{10}$' OR EXISTS (
            SELECT 1 FROM (
              SELECT DISTINCT ON (source, item_id) match_status
                FROM observations
                WHERE product_id = product.id AND retailer_id = product.retailer_id
                  AND source IN ('Amazon UK', 'Amazon SG', 'Amazon US')
                ORDER BY source, item_id, observed_at DESC, id
            ) latest WHERE match_status <> 'mismatch'
          ))
        ORDER BY next_check_at, id
        LIMIT 1 FOR NO KEY UPDATE SKIP LOCKED`,
    );
    if (product) {
      const ownSource = sourceNameForHost(options?.host ?? defaultAmazonHost());
      const { rows: targets } = await connection.query<CrawlTarget>(TARGETS, [product.retailer_id, ownSource, product.id]);
      for (const target of targets) {
        await saveCrawlResult(connection, target, await collectTarget(target, options));
      }
      await connection.query(
        `UPDATE products
            SET next_check_at = clock_timestamp() + check_every_hours * interval '1 hour'
          WHERE id = $1`, [product.id],
      );
    }
    await connection.query("COMMIT");
    return product?.id ?? null;
  } catch (error) {
    await connection.query("ROLLBACK");
    throw error;
  } finally {
    connection.release();
  }
}

// Poll for one due product at a time, allowing other workers to take other products.
export function startScheduledCrawler(
  database: Pool,
  intervalMs: number,
  options?: CrawlOptions,
): () => void {
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) return () => {};
  let stopped = false;
  let timer: NodeJS.Timeout;
  function schedule() {
    const jitter = Math.floor(Math.random() * Math.min(intervalMs, 1000));
    timer = setTimeout(async () => {
      try {
        while (!stopped && await crawlNextDueProduct(database, options)) {
          // Drain the due queue without overlapping polls in this process.
        }
      } catch (error) {
        console.error("Scheduled crawl failed:", error);
      } finally {
        if (!stopped) schedule();
      }
    }, intervalMs + jitter);
    timer.unref();
  }
  schedule();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
