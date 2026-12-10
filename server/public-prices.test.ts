import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// @ts-expect-error The standalone migration runner is JavaScript.
import { migrate } from "../scripts/migrate.mjs";
import { convert } from "../web/prices/convert.js";
import { searchPublicOffers, searchWords } from "./public-prices.js";

describe("public price search helpers", () => {
  it("matches typed wildcards literally and keeps at most eight words", () => {
    expect(searchWords(" 100%  Cotton_Shirt ")).toEqual(["100\\%", "cotton\\_shirt"]);
    expect(searchWords("a b c d e f g h i j")).toHaveLength(8);
  });

  it("converts prices for sorting and leaves unknown currencies unconverted", () => {
    const rates = { date: "2026-12-10", perEuro: { EUR: 1, GBP: 0.8, USD: 1.2 } };
    expect(convert({ price: "12.00", currency: "USD" }, "GBP", rates)).toBeCloseTo(8);
    expect(convert({ price: "5.00", currency: "GBP" }, "GBP", null)).toBe(5);
    expect(convert({ price: "5.00", currency: "LKR" }, "GBP", rates)).toBeNull();
  });
});

describe.skipIf(!process.env.TEST_DATABASE_URL)("searchPublicOffers", () => {
  const database = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const retailer = randomUUID();
  const item = (n: number) => `B0PUB${String(n).padStart(5, "0")}`;

  beforeAll(async () => {
    const { rows } = await database.query("SELECT current_database() AS name");
    if (!rows[0].name.endsWith("_test")) throw new Error("Integration tests require a database name ending in _test.");
    await migrate(process.env.TEST_DATABASE_URL);
    await database.query("INSERT INTO retailers (id, name) VALUES ($1, 'Private Shop')", [retailer]);
    const insert = (itemId: string, name: string, price: string | null, at: string) => database.query(
      `INSERT INTO observations (id, retailer_id, item_id, product_name, price, currency, availability, seller, source, observed_at, collected_via, parse_rules)
       VALUES ($1, $2, $3, $4, $5, 'GBP', 'in_stock', 'Seller', 'Amazon UK', $6, 'crawler', '{}')`,
      [randomUUID(), retailer, itemId, name, price, at]);
    await insert(item(1), "Zebrawidget Kettle", "30.00", "2026-12-01T00:00:00Z");
    await insert(item(1), "Zebrawidget Kettle", "28.00", "2026-12-02T00:00:00Z");
    await insert(item(2), "Zebrawidget Toaster", null, "2026-12-02T00:00:00Z");
    await insert(item(3), "Zebrawidget Kettle private", "5.00", "2026-12-02T00:00:00Z");
    await database.query("UPDATE listing_readings SET is_public = true WHERE item_id IN ($1, $2)", [item(1), item(2)]);
  });

  afterAll(async () => {
    await database.query("DELETE FROM retailers WHERE id = $1", [retailer]);
    await database.query("DELETE FROM listing_readings WHERE item_id LIKE 'B0PUB%'");
    await database.end();
  });

  it("returns only the latest public, priced reading per listing, with no shop data", async () => {
    const offers = await searchPublicOffers(database, "zebrawidget kettle");
    expect(offers).toEqual([{
      source: "Amazon UK", itemId: item(1), url: `https://www.amazon.co.uk/dp/${item(1)}`, productName: "Zebrawidget Kettle",
      price: "28.00", currency: "GBP", availability: "in_stock", seller: "Seller", condition: null,
      checkedAt: "2026-12-02T00:00:00.000Z",
    }]);
    expect(await searchPublicOffers(database, "zebrawidget toaster")).toEqual([]);
  });
});
