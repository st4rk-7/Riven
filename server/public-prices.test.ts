import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// @ts-expect-error The standalone migration runner is JavaScript.
import { migrate } from "../scripts/migrate.mjs";
import { convert, shortName } from "../web/prices/convert.js";
import { publicPriceHistory, publicProduct, recentPriceChanges, searchPublicProducts, searchWords } from "./public-prices.js";

describe("public price helpers", () => {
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

describe.skipIf(!process.env.TEST_DATABASE_URL)("public catalogue", () => {
  const database = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const trusted = randomUUID();
  const other = randomUUID();
  const kettle = randomUUID();
  const hidden = randomUUID();
  const item = (n: number) => `B0PUB${String(n).padStart(5, "0")}`;

  async function observe(retailer: string, product: string, itemId: string, price: string | null, at: string, match = "confirmed") {
    await database.query(
      `INSERT INTO observations (id, retailer_id, product_id, item_id, product_name, price, currency, availability, seller, source, observed_at, match_status, collected_via, parse_rules)
       VALUES ($1, $2, $3, $4, 'Zebrawidget Kettle listing', $5, 'GBP', 'in_stock', 'Seller', 'Amazon UK', $6, $7, 'extension', '{}')`,
      [randomUUID(), retailer, product, itemId, price, at, match]);
  }

  beforeAll(async () => {
    const { rows } = await database.query("SELECT current_database() AS name");
    if (!rows[0].name.endsWith("_test")) throw new Error("Integration tests require a database name ending in _test.");
    await migrate(process.env.TEST_DATABASE_URL);
    await database.query("INSERT INTO retailers (id, name) VALUES ($1, 'Trusted'), ($2, 'Other')", [trusted, other]);
    await database.query(`INSERT INTO products (id, retailer_id, name, brand) VALUES
      ($1, $3, 'Zebrawidget Kettle', 'Zebra'), ($2, $4, 'Zebrawidget Secret', 'Zebra')`, [kettle, hidden, trusted, other]);
    await observe(trusted, kettle, item(1), "30.00", "2026-12-01T00:00:00Z");
    await observe(trusted, kettle, item(1), "27.00", "2026-12-02T00:00:00Z");
    await observe(trusted, kettle, item(2), "25.00", "2026-12-02T00:00:00Z", "unverified");
    await observe(trusted, kettle, item(3), null, "2026-12-02T00:00:00Z");
    await observe(other, hidden, item(4), "5.00", "2026-12-02T00:00:00Z");
    await database.query("UPDATE listing_readings SET is_public = true WHERE item_id LIKE 'B0PUB%'");
  });

  afterAll(async () => {
    await database.query("DELETE FROM retailers WHERE id IN ($1, $2)", [trusted, other]);
    await database.query("DELETE FROM listing_readings WHERE item_id LIKE 'B0PUB%'");
    await database.end();
  });

  it("lists trusted shops' products with confirmed, priced offers only", async () => {
    const products = await searchPublicProducts(database, [trusted], "zebrawidget");
    expect(products).toEqual([{ id: kettle, name: "Zebrawidget Kettle", brand: "Zebra", offers: [expect.objectContaining({
      source: "Amazon UK", itemId: item(1), price: "27.00", url: `https://www.amazon.co.uk/dp/${item(1)}`,
    })] }]);
    expect(await searchPublicProducts(database, [], "zebrawidget")).toEqual([]);
    expect(await publicProduct(database, [trusted], hidden)).toBeNull();
  });

  it("returns the price history of confirmed offers only, oldest first", async () => {
    // Move the fixed test dates into the 90-day window, keeping their order.
    await database.query("UPDATE listing_readings SET observed_at = observed_at + (now() - timestamptz '2026-12-03') WHERE item_id LIKE 'B0PUB%'");
    const history = await publicPriceHistory(database, [trusted], kettle);
    expect(history.map((p) => [p.itemId, p.price])).toEqual([[item(1), "30.00"], [item(1), "27.00"]]);
    expect(await publicPriceHistory(database, [], kettle)).toEqual([]);
  });

  it("reports price changes between consecutive public readings", async () => {
    expect(await recentPriceChanges(database, [trusted])).toEqual([expect.objectContaining({
      productId: kettle, productName: "Zebrawidget Kettle", price: "27.00", previousPrice: "30.00", currency: "GBP",
    })]);
  });
});

describe("shortName", () => {
  it("keeps the product name part of a marketplace title", () => {
    expect(shortName("Google Pixel 10 - Unlocked Android Smartphone with Gemini, 128GB")).toBe("Google Pixel 10");
    expect(shortName("Sony WH-1000XM6 Flagship Wireless Noise Cancelling Headphones, Black")).toBe("Sony WH-1000XM6 Flagship Wireless Noise Cancelling Headphones");
    expect(shortName("Russell Hobbs Kettle (Fast Boil 3KW)")).toBe("Russell Hobbs Kettle");
    expect(shortName("MX Master 3S Wireless Mouse")).toBe("MX Master 3S Wireless Mouse");
  });
});
