import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { log } from "crawlee";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { crawlListing, crawlNextDueProduct, crawlRetailerProducts, startScheduledCrawler } from "./crawler.js";
import { saveObservation } from "./save-observation.js";
import { searchAmazonCandidates } from "./discovery.js";
// @ts-expect-error The standalone migration runner is JavaScript.
import { migrate } from "../scripts/migrate.mjs";

const pageHtml = readFileSync(new URL("./sources/fixtures/amazon-uk-in-stock.html", import.meta.url), "utf8");

describe.skipIf(!process.env.TEST_DATABASE_URL)("scheduled crawler (Channel B)", () => {
  const database = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL });
  let server: Server;
  let mockPort: number;
  const retailerA = randomUUID();
  const retailerB = randomUUID();
  const productA = randomUUID();
  const productB = randomUUID();

  beforeAll(async () => {
    log.setLevel(log.LEVELS.OFF);
    const { rows } = await database.query("SELECT current_database() AS name");
    if (!rows[0].name.endsWith("_test")) throw new Error("Integration tests require a database name ending in _test.");
    await migrate(process.env.TEST_DATABASE_URL);

    // Seed test retailers and products
    await database.query("INSERT INTO retailers (id, name) VALUES ($1, 'Store A'), ($2, 'Store B')", [retailerA, retailerB]);
    await database.query(
      "INSERT INTO products (id, retailer_id, name, item_id) VALUES ($1, $2, 'Billion-Dollar Ransom', '1529922607')",
      [productA, retailerA],
    );
    await database.query(
      "INSERT INTO products (id, retailer_id, name, item_id) VALUES ($1, $2, 'Blocked Book', 'B000000002')",
      [productB, retailerB],
    );

    // Mock HTTP server standing in for Amazon
    server = createServer((req, res) => {
      if (req.url?.includes("1529922607")) {
        res.writeHead(200, { "content-type": "text/html" }).end(pageHtml);
      } else if (req.url?.includes("B000000002")) {
        res.writeHead(503, { "content-type": "text/html" }).end("<html>Service Unavailable</html>");
      } else {
        res.writeHead(404).end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    mockPort = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await database.query("DELETE FROM attempts WHERE retailer_id IN ($1, $2)", [retailerA, retailerB]);
    await database.query("DELETE FROM observations WHERE retailer_id IN ($1, $2)", [retailerA, retailerB]);
    await database.query("DELETE FROM products WHERE id IN ($1, $2)", [productA, productB]);
    await database.query("DELETE FROM retailers WHERE id IN ($1, $2)", [retailerA, retailerB]);
    await database.end();
  });

  it("crawls an Amazon offer, stores observation as crawler-sourced, and records ok attempt", async () => {
    const res = await crawlListing(
      database,
      { retailerId: retailerA, productId: productA, source: "Amazon UK", itemId: "1529922607" },
      {
        baseUrl: `http://127.0.0.1:${mockPort}/dp`,
        allowedHosts: ["127.0.0.1"],
        timeoutSecs: 5,
      },
    );

    expect(res.status).toBe("ok");

    // Check observation in DB
    const { rows: obs } = await database.query(
      "SELECT * FROM observations WHERE retailer_id = $1 AND product_id = $2",
      [retailerA, productA],
    );
    expect(obs.length).toBe(1);
    expect(obs[0].collected_via).toBe("crawler");
    expect(obs[0].match_status).toBe("confirmed");
    expect(obs[0].price).toBe("18.01");
    expect(obs[0].parse_rules).toMatchObject({ productName: "css:#productTitle", price: expect.stringMatching(/^css:#buybox /) });

    const { rows: [reading] } = await database.query(
      "SELECT is_public FROM listing_readings WHERE id = $1", [obs[0].listing_reading_id],
    );
    expect(reading.is_public).toBe(true);

    // Check attempt in DB
    const { rows: attempts } = await database.query(
      "SELECT * FROM attempts WHERE retailer_id = $1 AND product_id = $2",
      [retailerA, productA],
    );
    expect(attempts.length).toBe(1);
    expect(attempts[0]).toMatchObject({ status: "ok", item_id: "1529922607" });
    expect(attempts[0].reason).toBeNull();
  });

  it("stores an identical check within 6 h as an attempt only, but stores a changed value", async () => {
    const target = { retailerId: retailerA, productId: productA, source: "Amazon UK", itemId: "1529922607" };
    const options = { baseUrl: `http://127.0.0.1:${mockPort}/dp`, allowedHosts: ["127.0.0.1"], timeoutSecs: 5 };
    const count = async (table: "observations" | "attempts") => (await database.query(
      `SELECT count(*)::int AS n FROM ${table} WHERE retailer_id = $1 AND product_id = $2`, [retailerA, productA])).rows[0].n;

    expect((await crawlListing(database, target, options)).status).toBe("ok");
    expect(await count("observations")).toBe(1);
    expect(await count("attempts")).toBe(2);

    const connection = await database.connect();
    try {
      await saveObservation(connection, retailerA, { itemId: "1529922607", productName: "Billion-Dollar Ransom",
        price: "17.50", currency: "GBP", availability: "in_stock", seller: "Amazon" }, "Amazon UK", "extension");
    } finally { connection.release(); }
    expect(await count("observations")).toBe(2);
  });

  it("stops on blocked response (503), records attempt, and does NOT erase observations", async () => {
    // 1. Manually add an existing observation for productB
    const obsId = randomUUID();
    await database.query(
      `INSERT INTO observations (id, retailer_id, product_id, item_id, product_name, source, price, currency, availability, match_status, collected_via)
       VALUES ($1, $2, $3, 'B000000002', 'Blocked Book', 'Amazon UK', '19.99', 'GBP', 'in_stock', 'confirmed', 'extension')`,
      [obsId, retailerB, productB],
    );

    // 2. Run crawler against the product that returns 503
    const res = await crawlListing(
      database,
      { retailerId: retailerB, productId: productB, source: "Amazon UK", itemId: "B000000002" },
      {
        baseUrl: `http://127.0.0.1:${mockPort}/dp`,
        allowedHosts: ["127.0.0.1"],
        timeoutSecs: 5,
      },
    );

    expect(res.status).toBe("blocked");

    // 3. Existing observation is STILL intact (not overwritten or erased)
    const { rows: obs } = await database.query(
      "SELECT * FROM observations WHERE retailer_id = $1 AND product_id = $2",
      [retailerB, productB],
    );
    expect(obs.length).toBe(1);
    expect(obs[0].id).toBe(obsId);
    expect(obs[0].price).toBe("19.99");

    // 4. Blocked attempt was recorded
    const { rows: attempts } = await database.query(
      "SELECT * FROM attempts WHERE retailer_id = $1 AND product_id = $2 ORDER BY attempted_at DESC",
      [retailerB, productB],
    );
    expect(attempts.length).toBe(1);
    expect(attempts[0]).toMatchObject({ status: "blocked", item_id: "B000000002" });
    expect(attempts[0].reason).toContain("503");
  });

  it("crawlRetailerProducts isolates crawls to the target retailer", async () => {
    const ebayObservation = randomUUID();
    await database.query(
      `INSERT INTO observations (id, retailer_id, product_id, item_id, product_name, source, availability, match_status, collected_via)
       VALUES ($1, $2, $3, '123456789012', 'eBay listing', 'eBay US', 'unknown', 'unverified', 'extension')`,
      [ebayObservation, retailerA, productA],
    );
    try {
      const summary = await crawlRetailerProducts(database, retailerA, {
        host: "www.amazon.co.uk",
        baseUrl: `http://127.0.0.1:${mockPort}/dp`,
        allowedHosts: ["127.0.0.1"],
        timeoutSecs: 5,
      });
      // eBay is collected by the extension; the server crawler only rechecks Amazon.
      expect(summary.total).toBe(1);
      expect(summary.ok).toBe(1);
    } finally {
      await database.query("DELETE FROM observations WHERE id = $1", [ebayObservation]);
    }
  });

  it("does not send a product's eBay item ID to the Amazon crawler", async () => {
    const ebayProduct = randomUUID();
    await database.query("INSERT INTO products (id, retailer_id, name, item_id) VALUES ($1, $2, 'eBay phone', '389832446625')",
      [ebayProduct, retailerA]);
    try {
      const summary = await crawlRetailerProducts(database, retailerA, {
        host: "www.amazon.co.uk", baseUrl: `http://127.0.0.1:${mockPort}/dp`,
        allowedHosts: ["127.0.0.1"], timeoutSecs: 5,
      });
      expect(summary.total).toBe(1);
    } finally {
      await database.query("DELETE FROM attempts WHERE product_id = $1", [ebayProduct]);
      await database.query("DELETE FROM observations WHERE product_id = $1", [ebayProduct]);
      await database.query("DELETE FROM products WHERE id = $1", [ebayProduct]);
    }
  });

  it("updates a discovered listing from both channels onto one product", async () => {
    const retailer = randomUUID();
    const product = randomUUID();
    await database.query("INSERT INTO retailers (id, name) VALUES ($1, 'Both Channels')", [retailer]);
    // The product's own title shares nothing with the listing, so only the tracked-listing rule can link them.
    await database.query("INSERT INTO products (id, retailer_id, name) VALUES ($1, $2, 'Thriller paperback')", [product, retailer]);
    await database.query(
      `INSERT INTO observations (id, retailer_id, product_id, item_id, product_name, source, availability, match_status, collected_via)
        VALUES ($1, $2, $3, '1529922607', 'Billion-Dollar Ransom', 'Amazon UK', 'unknown', 'confirmed', 'crawler')`,
      [randomUUID(), retailer, product],
    );
    try {
      const summary = await crawlRetailerProducts(database, retailer, {
        host: "www.amazon.co.uk", baseUrl: `http://127.0.0.1:${mockPort}/dp`, allowedHosts: ["127.0.0.1"], timeoutSecs: 5,
      });
      expect(summary).toMatchObject({ total: 1, ok: 1 });

      const connection = await database.connect();
      try {
        await saveObservation(connection, retailer, { itemId: "1529922607", productName: "Billion-Dollar Ransom",
          price: "17.50", currency: "GBP", availability: "in_stock", seller: "Book Shop Ltd" }, "Amazon UK", "extension");
      } finally { connection.release(); }

      const { rows } = await database.query(
        "SELECT product_id, match_status, collected_via, price FROM observations WHERE retailer_id = $1 ORDER BY observed_at", [retailer]);
      expect(rows.map((r) => r.collected_via)).toEqual(["crawler", "crawler", "extension"]);
      expect(rows.every((r) => r.product_id === product && r.match_status === "confirmed")).toBe(true);
      expect(rows.map((r) => r.price)).toEqual([null, "18.01", "17.50"]);
    } finally {
      await database.query("DELETE FROM retailers WHERE id = $1", [retailer]);
    }
  });

  it("claims the overdue product once and skips paused and future products", async () => {
    const pausedProduct = randomUUID();
    const ebayProduct = randomUUID();
    await database.query(
      `INSERT INTO products (id, retailer_id, name, item_id, check_every_hours, next_check_at)
       VALUES ($1, $2, 'Paused book', 'B000000002', NULL, NULL),
              ($3, $2, 'eBay listing', '123456789012', 6, now() - interval '2 hours')`,
      [pausedProduct, retailerA, ebayProduct],
    );
    try {
      await database.query(
        `UPDATE products
            SET check_every_hours = 6,
                next_check_at = CASE WHEN id = $1 THEN now() - interval '1 hour'
                                     ELSE now() + interval '1 day' END
          WHERE id IN ($1, $2)`,
        [productA, productB],
      );
      const options = {
        host: "www.amazon.co.uk", baseUrl: `http://127.0.0.1:${mockPort}/dp`,
        allowedHosts: ["127.0.0.1"], timeoutSecs: 5,
      };
      const connection = await database.connect();
      try {
        await connection.query("BEGIN");
        await connection.query("SELECT id FROM products WHERE id = $1 FOR NO KEY UPDATE", [productA]);
        expect(await crawlNextDueProduct(database, options)).toBeNull();
      } finally {
        await connection.query("ROLLBACK");
        connection.release();
      }

      const countAttempts = async () => {
        const { rows: [row] } = await database.query<{ count: number }>(
          "SELECT count(*)::int AS count FROM attempts WHERE product_id = $1", [productA],
        );
        return row.count;
      };
      const before = await countAttempts();
      const results = await Promise.all([
        crawlNextDueProduct(database, options),
        crawlNextDueProduct(database, options),
      ]);
      expect(results).toEqual(expect.arrayContaining([productA, null]));
      expect(await countAttempts()).toBe(before + 1);
      const { rows: [schedule] } = await database.query(
        `SELECT next_check_at BETWEEN now() + interval '5 hours 59 minutes'
                                  AND now() + interval '6 hours 1 minute' AS advanced
           FROM products WHERE id = $1`, [productA],
      );
      expect(schedule.advanced).toBe(true);
    } finally {
      await database.query("DELETE FROM products WHERE id IN ($1, $2)", [pausedProduct, ebayProduct]);
    }
  });

  it("runs the scheduled fallback when the polling interval is enabled", async () => {
    await database.query("UPDATE products SET next_check_at = now() - interval '1 hour' WHERE id = $1", [productA]);
    const stop = startScheduledCrawler(database, 20, {
      host: "www.amazon.co.uk", baseUrl: `http://127.0.0.1:${mockPort}/dp`,
      allowedHosts: ["127.0.0.1"], timeoutSecs: 2,
    });
    try {
      await expect.poll(async () => {
        const { rows: [row] } = await database.query(
          "SELECT next_check_at > now() AS completed FROM products WHERE id = $1", [productA],
        );
        return row.completed;
      }, { timeout: 4000 }).toBe(true);
    } finally {
      stop();
    }
  });

  it("can start and stop scheduled crawler without throwing", () => {
    const stop = startScheduledCrawler(database, 100000);
    expect(typeof stop).toBe("function");
    stop();
  });

  it("updates an unverified observation match status on retailer decision", async () => {
    const obsId = randomUUID();
    await database.query(
      `INSERT INTO observations (id, retailer_id, product_id, item_id, product_name, source, price, currency, availability, match_status, collected_via)
       VALUES ($1, $2, $3, 'B099999999', 'Candidate Mouse', 'Amazon SG', '29.99', 'SGD', 'in_stock', 'unverified', 'crawler')`,
      [obsId, retailerA, productA],
    );

    await database.query(
      "UPDATE observations SET match_status = $1 WHERE id = $2 AND retailer_id = $3",
      ["confirmed", obsId, retailerA],
    );

    const { rows } = await database.query("SELECT match_status FROM observations WHERE id = $1", [obsId]);
    expect(rows[0].match_status).toBe("confirmed");

    await database.query("DELETE FROM observations WHERE id = $1", [obsId]);
  });
});
