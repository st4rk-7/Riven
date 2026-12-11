import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// @ts-expect-error The standalone migration runner is JavaScript.
import { migrate } from "../scripts/migrate.mjs";
import { alertsFor, deliverAlertEmails } from "./alerts.js";
import { saveObservation } from "./save-observation.js";

const reading = (price: string | null, availability = "in_stock", currency: string | null = "GBP") => ({ price, currency, availability });
const product = { name: "Kettle", ownPrice: "20.00", ownCurrency: "GBP" };
const kinds = (list: { kind: string }[]) => list.map((alert) => alert.kind);

describe("alertsFor (FR-08)", () => {
  it("alerts when a price crosses below the retailer's price, once", () => {
    expect(kinds(alertsFor(reading("20.50"), reading("19.99"), product, "Shop"))).toEqual(["below_own_price"]);
    expect(kinds(alertsFor(reading("19.99"), reading("19.80"), product, "Shop"))).toEqual([]);
    expect(kinds(alertsFor(reading("19.99"), reading("19.99", "in_stock", "USD"), product, "Shop"))).toEqual([]);
  });

  it("converts currencies for below-your-price, but not for a 5% change", () => {
    const rates = { date: "2026-12-11", perEuro: { EUR: 1, USD: 1.088, SGD: 1.4064 } };
    const own = { name: "Headphones", ownPrice: "300.00", ownCurrency: "USD" };
    // 337.11 SGD is about 260.79 USD.
    expect(alertsFor(reading(null, "in_stock", "SGD"), reading("337.11", "in_stock", "SGD"), own, "Amazon on Amazon UK", rates))
      .toEqual([{ kind: "below_own_price", message: "Amazon on Amazon UK is now 337.11 SGD (≈ 260.79 USD), below your price of 300.00 USD for Headphones." }]);
    // 400 SGD (about 309 USD) was above 300 USD, 337.11 SGD is below: a crossing.
    expect(kinds(alertsFor(reading("400.00", "in_stock", "SGD"), reading("337.11", "in_stock", "SGD"), own, "Shop", rates))).toEqual(["below_own_price", "price_change"]);
    // Already below: no new alert.
    expect(kinds(alertsFor(reading("340.00", "in_stock", "SGD"), reading("337.11", "in_stock", "SGD"), own, "Shop", rates))).toEqual([]);
    // No rate for the currency: no guess.
    expect(kinds(alertsFor(reading(null, "in_stock", "LKR"), reading("100.00", "in_stock", "LKR"), own, "Shop", rates))).toEqual([]);
  });

  it("alerts on a 5% price change and on stock changes", () => {
    expect(alertsFor(reading("100.00"), reading("95.00"), { ...product, ownPrice: null }, "Shop on Amazon UK"))
      .toEqual([{ kind: "price_change", message: "Shop on Amazon UK changed from 100.00 GBP to 95.00 GBP (-5%) for Kettle." }]);
    expect(kinds(alertsFor(reading("100.00"), reading("96.00"), { ...product, ownPrice: null }, "Shop"))).toEqual([]);
    expect(kinds(alertsFor(reading("100.00"), reading("120.00", "in_stock", "USD"), product, "Shop"))).toEqual([]);
    expect(kinds(alertsFor(reading("30.00", "in_stock"), reading("30.00", "out_of_stock"), product, "Shop"))).toEqual(["stock_change"]);
    expect(kinds(alertsFor(reading("30.00", "unknown"), reading("30.00", "out_of_stock"), product, "Shop"))).toEqual([]);
  });
});

describe.skipIf(!process.env.TEST_DATABASE_URL)("alerts on save and email delivery", () => {
  const database = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const retailer = randomUUID();
  const kettle = randomUUID();
  const offer = (price: string, availability: "in_stock" | "out_of_stock" = "in_stock") => ({
    itemId: "B0ALERT001", productName: "Kettle 1.7L", price, currency: "GBP", availability, seller: "Kettle Co",
  });
  async function save(price: string, at: string, availability: "in_stock" | "out_of_stock" = "in_stock") {
    const connection = await database.connect();
    try {
      await connection.query("BEGIN");
      await saveObservation(connection, retailer, offer(price, availability), "Amazon UK", "extension", new Date(at));
      await connection.query("COMMIT");
    } finally {
      connection.release();
    }
  }
  const alerts = async () => (await database.query(
    "SELECT kind, emailed_at, email_attempts FROM alerts WHERE retailer_id = $1 ORDER BY created_at, kind", [retailer])).rows;

  beforeAll(async () => {
    const { rows } = await database.query("SELECT current_database() AS name");
    if (!rows[0].name.endsWith("_test")) throw new Error("Integration tests require a database name ending in _test.");
    await migrate(process.env.TEST_DATABASE_URL);
    await database.query("INSERT INTO retailers (id, name) VALUES ($1, 'Alert Shop')", [retailer]);
    await database.query(`INSERT INTO "user" (id, name, email, "emailVerified", "retailerId") VALUES ($1, 'Owner', $2, true, $3)`,
      [randomUUID(), `owner-${retailer}@example.test`, retailer]);
    await database.query(`INSERT INTO products (id, retailer_id, name, brand, item_id, own_price, own_currency)
      VALUES ($1, $2, 'Kettle 1.7L', '', 'B0ALERT001', '20.00', 'GBP')`, [kettle, retailer]);
  });

  afterAll(async () => {
    await database.query("DELETE FROM retailers WHERE id = $1", [retailer]);
    await database.end();
  });

  it("records alerts for confirmed offers only when a new reading changes, and emails them once", async () => {
    await save("22.00", "2026-12-01T00:00:00Z");
    expect(await alerts()).toEqual([]);
    await save("19.00", "2026-12-01T07:00:00Z");
    await save("19.00", "2026-12-01T08:00:00Z", "out_of_stock");
    expect((await alerts()).map((a) => a.kind)).toEqual(["below_own_price", "price_change", "stock_change"]);

    const sent: { to: string[]; subject: string; text: string }[] = [];
    expect(await deliverAlertEmails(database, async (to, subject, text) => { sent.push({ to, subject, text }); })).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toEqual([`owner-${retailer}@example.test`]);
    expect(sent[0].subject).toBe("Riven alerts: 3 competitor offers changed");
    expect(sent[0].text).toContain("Kettle Co on Amazon UK is now 19.00 GBP, below your price of 20.00 GBP");
    expect((await alerts()).every((a) => a.emailed_at !== null)).toBe(true);
    expect(await deliverAlertEmails(database, async () => { throw new Error("must not send twice"); })).toBe(false);
  });

  it("keeps an alert queued when sending fails", async () => {
    const before = (await alerts()).length;
    await save("25.00", "2026-12-02T00:00:00Z", "in_stock");
    expect(await deliverAlertEmails(database, async () => { throw new Error("provider down"); })).toBe(true);
    const failed = (await alerts()).slice(before);
    expect(failed.map((a) => a.kind)).toEqual(["price_change", "stock_change"]);
    expect(failed.every((a) => a.emailed_at === null && a.email_attempts === 1)).toBe(true);
  });
});
