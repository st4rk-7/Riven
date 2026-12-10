// Demo data only: adds one week of made-up readings, every 6 hours, to each priced offer of one product,
// so the price history chart has something to show. Prices drift a few percent and end at the current price.
// Usage on the server: docker compose exec app npm run demo:history -- --product "<product name or id>"
// Rows carry parse_rules {"demo": true}, which also keeps them out of the discovery-preview filter.
// Remove them later: DELETE FROM observations WHERE parse_rules->>'demo' = 'true';
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import pg from "pg";

const STEP_HOURS = 6;
const DAYS = 7;

// Walks backwards from the current price: most steps keep the price, some move it by 1 to 5 percent.
export function pastPrices(current: number, count: number, random = Math.random): number[] {
  const prices: number[] = [];
  let price = current;
  for (let i = 0; i < count; i++) {
    if (random() < 0.4) price *= 1 + (random() < 0.5 ? -1 : 1) * (0.01 + random() * 0.04);
    prices.unshift(Math.round(price * 100) / 100);
  }
  return prices;
}

type Listing = { retailerId: string; productId: string; source: string; itemId: string; productName: string; price: string | null;
  currency: string | null; availability: string; seller: string | null; matchStatus: string; latestAt: Date };

async function main() {
  const { values } = parseArgs({ options: { product: { type: "string" } } });
  const product = values.product?.trim();
  if (!product) throw new Error('Give --product "<product name or id>".');
  if (!process.env.DATABASE_URL) throw new Error("Set DATABASE_URL.");
  const database = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  const connection = await database.connect();
  try {
    const { rows: products } = await connection.query<{ id: string; name: string }>(
      "SELECT id, name FROM products WHERE id::text = $1 OR name ILIKE $2 ORDER BY id", [product, `%${product}%`]);
    if (products.length !== 1) {
      throw new Error(products.length ? `"${product}" matches ${products.length} products; give its id: ${products.map((p) => p.id).join(", ")}`
        : `No product matches "${product}".`);
    }
    const { rows: listings } = await connection.query<Listing>(
      `SELECT DISTINCT ON (source, item_id) retailer_id AS "retailerId", product_id AS "productId", source,
          item_id AS "itemId", product_name AS "productName", price, currency, availability, seller,
          match_status AS "matchStatus", observed_at AS "latestAt"
         FROM observations WHERE product_id = $1 AND match_status <> 'mismatch'
        ORDER BY source, item_id, observed_at DESC, id`, [products[0].id]);
    await connection.query("BEGIN");
    let added = 0;
    // Inserted directly: the 6-hour duplicate rule would drop readings equal to the current price.
    for (const l of listings.filter((listing) => listing.price !== null)) {
      const count = (DAYS * 24) / STEP_HOURS;
      const prices = pastPrices(Number(l.price), count);
      for (let i = 0; i < count; i++) {
        const at = new Date(l.latestAt.getTime() - (count - i) * STEP_HOURS * 3600_000);
        await connection.query(
          `INSERT INTO observations (id, retailer_id, product_id, item_id, product_name, price, currency, availability,
             seller, source, observed_at, match_status, collected_via, parse_rules)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'crawler', '{"demo": true}')`,
          [randomUUID(), l.retailerId, l.productId, l.itemId, l.productName, prices[i].toFixed(2), l.currency,
            l.availability, l.seller, l.source, at, l.matchStatus]);
        added++;
      }
    }
    await connection.query("COMMIT");
    console.log(`Added ${added} demo readings to "${products[0].name}" (${listings.length} offers).`);
  } catch (error) {
    await connection.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    connection.release();
    await database.end();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
