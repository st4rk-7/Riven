import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { buildApp } from "./app.js";
import { buildCatalog } from "../web/data.js";
import type { ApiObservation } from "../web/riven-api.js";
import { recordAttempt } from "./attempts.js";
import { deliverQueuedRegistrationEmail, registrationSecretCodec, type RegistrationEmail } from "./registration-mail.js";
// @ts-expect-error The standalone migration runner is JavaScript.
import { migrate } from "../scripts/migrate.mjs";

const config = { secret: "Riven-integration-only-secret-12345678901234567890",
  baseURL: "http://127.0.0.1:3000", webOrigin: "http://127.0.0.1:5173",
  extensionOrigin: `chrome-extension://${"a".repeat(32)}` };
const offer = { pageUrl: "https://www.amazon.co.uk/dp/1529922607", itemId: "1529922607",
  productName: "Billion-Dollar Ransom", price: "18.01", currency: "GBP", availability: "in_stock", seller: "Amazon" };
const a = { retailer: randomUUID(), user: randomUUID(), product: randomUUID(), email: `${randomUUID()}@example.test` };
const b = { retailer: randomUUID(), user: randomUUID(), product: randomUUID(), email: `${randomUUID()}@example.test` };
const password = `Integration-only-${randomUUID()}`;

describe.skipIf(!process.env.TEST_DATABASE_URL)("real PostgreSQL authentication and retailer isolation", () => {
  const database = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL });
  let app: ReturnType<typeof buildApp>;
  let verifiedTestDatabase = false;
  let loginNumber = 0;
  const sentMail: RegistrationEmail[] = [];
  const authWithMail = { ...config, sendRegistrationEmail: async (message: RegistrationEmail) => { sentMail.push(message); } };
  const verificationBase = `${config.webOrigin}/app#verify=`;
  async function flushMail(send = authWithMail.sendRegistrationEmail) {
    const decrypt = registrationSecretCodec(config.secret).decrypt;
    for (let count = 0; count < 20; count++) {
      if (!await deliverQueuedRegistrationEmail(database, send, decrypt, verificationBase)) return;
    }
    throw new Error("Registration outbox did not drain.");
  }
  function headers(cookie?: string) { return { origin: config.webOrigin, ...(cookie ? { cookie } : {}) }; }
  async function login(account = a) {
    const response = await app.inject({ method: "POST", url: "/api/v1/auth/sign-in", headers: headers(),
      remoteAddress: `127.0.2.${++loginNumber}`, payload: { email: account.email, password } });
    expect(response.statusCode).toBe(200);
    const values = response.headers["set-cookie"];
    const cookies = Array.isArray(values) ? values : [String(values)];
    expect(cookies.join(";")).toContain("HttpOnly");
    expect(cookies.join(";")).toContain("SameSite=Lax");
    expect(response.json()).toEqual({ user: { id: account.user, name: "Test user" },
      retailer: { id: account.retailer, name: "Test store" } });
    return cookies.map((value) => value.split(";")[0]).join("; ");
  }
  beforeAll(async () => {
    const { rows } = await database.query("SELECT current_database() AS name");
    if (!rows[0].name.endsWith("_test")) throw new Error("Integration tests require a database name ending in _test.");
    verifiedTestDatabase = true;
    await migrate(process.env.TEST_DATABASE_URL);
    const hash = await hashPassword(password);
    for (const account of [a, b]) {
      await database.query("INSERT INTO retailers (id, name) VALUES ($1, 'Test store')", [account.retailer]);
      await database.query(`INSERT INTO "user" (id, name, email, "emailVerified", "retailerId")
        VALUES ($1, 'Test user', $2, true, $3)`, [account.user, account.email, account.retailer]);
      await database.query(`INSERT INTO "account" (id, "accountId", "providerId", "userId", password, "updatedAt")
        VALUES ($1, $2, 'credential', $2, $3, now())`, [randomUUID(), account.user, hash]);
      await database.query("INSERT INTO products (id, retailer_id, name, item_id) VALUES ($1, $2, $3, $4)",
        [account.product, account.retailer, account === a ? offer.productName : "Other product", account === a ? offer.itemId : "B000000001"]);
    }
    app = buildApp({ logger: false, database, authentication: authWithMail });
    await app.ready();
  }, 30000);
  afterAll(async () => {
    try {
      await app?.close();
      if (verifiedTestDatabase) await database.query("DELETE FROM retailers WHERE id = ANY($1::text[])", [[a.retailer, b.retailer]]);
    } finally { await database.end(); }
  });

  test("rejects signed-out reads and writes", async () => {
    for (const resource of ["products", "observations", "attempts", "listings/due", "auth/me"]) {
      expect((await app.inject(`/api/v1/${resource}`)).statusCode).toBe(401);
    }
    for (const resource of ["observations", "attempts"]) {
      expect((await app.inject({ method: "POST", url: `/api/v1/${resource}`, headers: headers(), payload: offer })).statusCode).toBe(401);
    }
  });
  test("rejects wrong passwords, unknown users and malformed credentials", async () => {
    for (const email of [a.email, "missing@example.test"]) {
      const response = await app.inject({ method: "POST", url: "/api/v1/auth/sign-in", headers: headers(),
        remoteAddress: "127.0.3.1", payload: { email, password: "wrong-password" } });
      expect(response.statusCode).toBe(401);
      expect(response.json()).toEqual({ code: "INVALID_CREDENTIALS", message: "Email or password is incorrect." });
      expect(response.headers["set-cookie"]).toBeUndefined();
    }
    expect((await app.inject({ method: "POST", url: "/api/v1/auth/sign-in", headers: headers(), payload: {} })).statusCode).toBe(400);
  });
  test("verification creates an isolated workspace only once, after the email link is opened", async () => {
    const email = `${randomUUID()}@example.test`;
    const signup = (address: string, remoteAddress: string) => app.inject({ method: "POST", url: "/api/v1/auth/sign-up",
      headers: headers(), remoteAddress, payload: { retailerName: "New store", email: address, password } });
    const mailCountBefore = sentMail.length;
    const started = Date.now();
    const requested = await signup(email, "127.0.5.1");
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    expect(requested.statusCode).toBe(202);
    expect(requested.json()).toEqual({ message: "Check your inbox to finish creating your account." });
    expect(requested.headers["set-cookie"]).toBeUndefined();
    expect(sentMail).toHaveLength(mailCountBefore);
    expect((await app.inject({ url: "/api/v1/auth/me", headers: headers() })).statusCode).toBe(401);
    expect((await database.query('SELECT id FROM "user" WHERE email = $1', [email])).rowCount).toBe(0);
    const { rows: [pending] } = await database.query("SELECT expires_at FROM pending_signups WHERE email = $1", [email]);
    expect(new Date(pending.expires_at).getTime() - Date.now()).toBeGreaterThan(23 * 60 * 60 * 1000);
    await flushMail();
    expect(sentMail.at(-1)).toMatchObject({ kind: "verify", to: email });
    const verificationUrl = (sentMail.at(-1) as Extract<RegistrationEmail, { kind: "verify" }>).verificationUrl;
    const token = new URLSearchParams(new URL(verificationUrl).hash.slice(1)).get("verify");
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const verified = await app.inject({ method: "POST", url: "/api/v1/auth/verify-sign-up", headers: headers(),
      payload: { token } });
    expect(verified.statusCode).toBe(200);
    expect(verified.json()).toMatchObject({ user: { name: "New store" }, retailer: { name: "New store" } });
    const cookie = String(verified.headers["set-cookie"]).split(";")[0];
    const own = await app.inject({ url: "/api/v1/products", headers: headers(cookie) });
    expect(own.statusCode).toBe(200);
    expect(own.json().products).toEqual([]);
    const other = await app.inject({ url: "/api/v1/products", headers: headers(await login(a)) });
    expect(other.json().products.some((row: { id: string }) => row.id === a.product)).toBe(true);
    expect((await app.inject({ method: "POST", url: "/api/v1/auth/verify-sign-up", headers: headers(),
      payload: { token } })).statusCode).toBe(400);

    const duplicateStarted = Date.now();
    const duplicate = await signup(email, "127.0.5.2");
    expect(Date.now() - duplicateStarted).toBeGreaterThanOrEqual(900);
    expect(duplicate.statusCode).toBe(requested.statusCode);
    expect(duplicate.json()).toEqual(requested.json());
    expect(duplicate.headers["set-cookie"]).toBeUndefined();
    await flushMail();
    expect(sentMail.at(-1)).toEqual({ kind: "existing", to: email });
    await database.query("DELETE FROM retailers WHERE id = $1", [verified.json().retailer.id]);
  });
  test("an expired verification link creates no retailer or user", async () => {
    const email = `${randomUUID()}@example.test`;
    const requested = await app.inject({ method: "POST", url: "/api/v1/auth/sign-up", headers: headers(),
      remoteAddress: "127.0.5.8", payload: { retailerName: "Expired store", email, password } });
    expect(requested.statusCode).toBe(202);
    await flushMail();
    const url = (sentMail.at(-1) as Extract<RegistrationEmail, { kind: "verify" }>).verificationUrl;
    const token = new URLSearchParams(new URL(url).hash.slice(1)).get("verify");
    await database.query("UPDATE pending_signups SET expires_at = now() - interval '1 second' WHERE email = $1", [email]);
    expect((await app.inject({ method: "POST", url: "/api/v1/auth/verify-sign-up", headers: headers(),
      payload: { token } })).statusCode).toBe(400);
    expect((await database.query('SELECT id FROM "user" WHERE email = $1', [email])).rowCount).toBe(0);
    await database.query("DELETE FROM pending_signups WHERE email = $1", [email]);
  });
  test("sign-up is unavailable without a sender for every valid address", async () => {
    const withoutMail = buildApp({ logger: false, database, authentication: config });
    try {
      for (const email of [a.email, `${randomUUID()}@example.test`]) {
        const response = await withoutMail.inject({ method: "POST", url: "/api/v1/auth/sign-up",
          headers: headers(), remoteAddress: "127.0.5.9",
          payload: { retailerName: "Store", email, password } });
        expect(response.statusCode).toBe(503);
        expect(response.json()).toEqual({ code: "SIGNUP_UNAVAILABLE", message: "Sign-up is temporarily unavailable." });
      }
    } finally { await withoutMail.close(); }
  });
  test("a delivery failure does not reveal account existence in the response", async () => {
    const undeliverable = buildApp({ logger: false, database, authentication: {
      ...config, sendRegistrationEmail: async () => { throw new Error("Synthetic mail outage"); },
    } });
    const email = `${randomUUID()}@example.test`;
    try {
      const request = (address: string, remoteAddress: string) => undeliverable.inject({ method: "POST",
        url: "/api/v1/auth/sign-up", headers: headers(), remoteAddress,
        payload: { retailerName: "Store", email: address, password } });
      const first = await request(email, "127.0.5.10");
      const second = await request(a.email, "127.0.5.11");
      expect(first.statusCode).toBe(202);
      expect(second.statusCode).toBe(202);
      expect(first.json()).toEqual(second.json());
      expect(first.headers["set-cookie"]).toBeUndefined();
      expect(second.headers["set-cookie"]).toBeUndefined();
      const queued = await database.query("SELECT kind FROM registration_mail_outbox WHERE email = ANY($1::text[])", [[email, a.email]]);
      expect(queued.rows.map((row) => row.kind).sort()).toEqual(["existing", "verify"]);
      const failedSend = async (_message: RegistrationEmail) => { throw new Error("Synthetic mail outage"); };
      expect(await deliverQueuedRegistrationEmail(database, failedSend, registrationSecretCodec(config.secret).decrypt, verificationBase)).toBe(true);
      expect((await database.query("SELECT count(*)::int AS count FROM registration_mail_outbox WHERE email = ANY($1::text[])", [[email, a.email]])).rows[0].count).toBe(2);
    } finally {
      await database.query("DELETE FROM pending_signups WHERE email = $1", [email]);
      await database.query("DELETE FROM registration_mail_outbox WHERE email = ANY($1::text[])", [[email, a.email]]);
      await undeliverable.close();
    }
  });
  test("sign-up rejects malformed input, cross-site requests and excessive attempts", async () => {
    const request = (payload: Record<string, string>, remoteAddress: string, origin = config.webOrigin) => app.inject({
      method: "POST", url: "/api/v1/auth/sign-up", remoteAddress, headers: { origin }, payload,
    });
    expect((await request({ retailerName: "Store", email: "bad", password }, "127.0.5.2")).statusCode).toBe(400);
    expect((await request({ retailerName: "Store", email: "new@example.test", password }, "127.0.5.3", "https://untrusted.example")).statusCode).toBe(403);
    for (let i = 0; i < 5; i++) await request({}, "127.0.5.4");
    const limited = await request({}, "127.0.5.4");
    expect(limited.statusCode).toBe(429);
    expect(limited.headers["retry-after"]).toBeDefined();
  });
  test("isolates products and ignores a client-supplied retailer identity", async () => {
    const cookie = await login();
    const response = await app.inject({ url: `/api/v1/products?retailerId=${b.retailer}`, headers: { ...headers(cookie), "x-retailer-id": b.retailer } });
    expect(response.json().products.map((p: { id: string }) => p.id)).toEqual([a.product]);
    expect((await app.inject({ url: "/api/v1/auth/me", headers: headers(cookie) })).json().retailer.id).toBe(a.retailer);
  });
  test("lets only the owner schedule or pause a product", async () => {
  const owner = await login(a);
  const other = await login(b);
  const update = (checkEveryHours: number | null, cookie?: string) =>
      app.inject({
        method: "PATCH",
        url: `/api/v1/products/${a.product}/schedule`,
        headers: headers(cookie),
        payload: { checkEveryHours },
      });

    expect((await update(12)).statusCode).toBe(401);
    expect((await update(12, other)).statusCode).toBe(404);
    expect((await update(3, owner)).statusCode).toBe(400);

    const scheduled = await update(12, owner);
    expect(scheduled.statusCode).toBe(200);
    expect(scheduled.json()).toMatchObject({
      checkEveryHours: 12,
      nextCheckAt: expect.any(String),
    });

    const paused = await update(null, owner);
    expect(paused.statusCode).toBe(200);
    expect(paused.json()).toEqual({
      checkEveryHours: null,
      nextCheckAt: null,
    });
  });
  test("reserves due URLs independently within each account until a check succeeds or the claim expires", async () => {
    const reader = await login(a);
    const otherReader = await login(b);
    const products = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const [due, duplicate, paused, future] = products;
    await database.query(
      `INSERT INTO products (id, retailer_id, name, check_every_hours, next_check_at, extension_check_from)
       VALUES ($1, $5, 'Due', 6, now() + interval '6 hours', now() - interval '1 hour'),
              ($2, $6, 'Also tracked', 6, now() + interval '6 hours', now() - interval '1 hour'),
              ($3, $5, 'Paused', NULL, NULL, NULL),
              ($4, $5, 'Future', 6, now() + interval '6 hours', now() + interval '1 hour')`,
      [...products, b.retailer, a.retailer],
    );
    async function addListing(product: string, retailer: string, item: string, via: string, status = "confirmed") {
      await database.query(
        `INSERT INTO observations (retailer_id, product_id, source, item_id, product_name, availability, match_status,
                                   collected_via, observed_at)
         VALUES ($1, $2, 'eBay UK', $3, 'Listing', 'unknown', $4, $5,
                 CASE WHEN $5 = 'extension' THEN now() - interval '5 minutes' ELSE now() - interval '2 hours' END)`,
        [retailer, product, item, status, via],
      );
    }
    try {
      await addListing(due, b.retailer, "389832446625:123456789012", "crawler");
      await addListing(duplicate, a.retailer, "389832446625:123456789012", "crawler");
      await addListing(due, b.retailer, "389832446626", "crawler");
      await addListing(paused, b.retailer, "389832446627", "crawler");
      await addListing(future, b.retailer, "389832446628", "crawler");
      await addListing(due, b.retailer, "389832446629", "extension");
      await addListing(due, b.retailer, "389832446630", "crawler", "mismatch");

      const claim = (cookie: string) => app.inject({ url: "/api/v1/listings/due",
        headers: { origin: config.extensionOrigin, cookie } });
      await database.query("UPDATE products SET item_id = '123456789098' WHERE id = $1", [duplicate]);
      const ownListings = (await claim(reader)).json().listings;
      expect(ownListings).toHaveLength(2);
      expect(ownListings).toEqual(expect.arrayContaining([
        { url: "https://www.ebay.com/itm/123456789098" },
        { url: "https://www.ebay.co.uk/itm/389832446625?var=123456789012" },
      ]));
      expect((await claim(reader)).json().listings).toEqual([]);
      const responses = await Promise.all([claim(otherReader), claim(otherReader)]);
      expect(responses.map((response) => response.statusCode)).toEqual([200, 200]);
      const listings = responses.flatMap((response) => response.json<{ listings: { url: string }[] }>().listings);
      const variantUrl = "https://www.ebay.co.uk/itm/389832446625?var=123456789012";
      const checkedUrl = "https://www.ebay.co.uk/itm/389832446626";
      expect(listings).toHaveLength(2);
      expect(listings).toEqual(expect.arrayContaining([{ url: variantUrl }, { url: checkedUrl }]));
      expect((await claim(otherReader)).json()).toEqual({ listings: [] });

      const submitted = await app.inject({ method: "POST", url: "/api/v1/observations", headers: headers(otherReader),
        payload: { ...offer, pageUrl: checkedUrl, itemId: "389832446626" } });
      expect(submitted.statusCode).toBe(201);
      const { rows: [completed] } = await database.query(
        `SELECT reserved_until IS NULL AS released, checked_at IS NOT NULL AS checked
           FROM extension_listing_claims WHERE source = 'eBay UK' AND item_id = '389832446626'`,
      );
      expect(completed).toEqual({ released: true, checked: true });

      await database.query(
        `UPDATE extension_listing_claims SET reserved_until = now() - interval '1 minute'
          WHERE source = 'eBay UK' AND item_id = '389832446625:123456789012'`,
      );
      expect((await claim(otherReader)).json()).toEqual({ listings: [{ url: variantUrl }] });

      for (let index = 631; index <= 637; index++) {
        await addListing(due, b.retailer, `389832446${index}`, "crawler");
      }
      expect((await claim(otherReader)).json().listings).toHaveLength(6);
      expect((await claim(otherReader)).json().listings).toHaveLength(1);
    } finally {
      await database.query(
        `DELETE FROM extension_listing_claims WHERE source = 'eBay UK' AND item_id LIKE '389832446%'`,
      );
      await database.query(
        `DELETE FROM observations WHERE product_id = ANY($1::text[])
          OR (retailer_id = $2 AND source = 'eBay UK' AND item_id = '389832446626')`, [products, b.retailer],
      );
      await database.query("DELETE FROM attempts WHERE retailer_id = $1 AND source = 'eBay UK'", [b.retailer]);
      await database.query("DELETE FROM products WHERE id = ANY($1::text[])", [products]);
    }
  });

  test("persists observations, scopes matching and records supported-source sends", async () => {
    const cookie = await login();
    const other = await login(b);
    const created = await app.inject({ method: "POST", url: "/api/v1/observations", headers: headers(cookie),
      payload: { ...offer, retailerId: b.retailer, productId: b.product } });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ productId: a.product, matchStatus: "confirmed", price: "18.01", collectedVia: "extension" });
    const unlinked = await app.inject({ method: "POST", url: "/api/v1/observations", headers: headers(other), payload: offer });
    expect(unlinked.statusCode).toBe(201);
    expect(unlinked.json()).toMatchObject({ productId: null, matchStatus: "unverified" });
    const bad = await app.inject({ method: "POST", url: "/api/v1/observations", headers: headers(cookie), payload: { ...offer, price: "0" } });
    expect(bad.json().code).toBe("INVALID_OFFER");
    const unsupported = await app.inject({ method: "POST", url: "/api/v1/observations", headers: headers(cookie), payload: { ...offer, pageUrl: "https://example.com/item" } });
    expect(unsupported.json().code).toBe("UNSUPPORTED_SOURCE");
    const list = (await app.inject({ url: `/api/v1/observations?retailer_id=${b.retailer}`, headers: headers(cookie) })).json();
    expect(list.filter((reading: { trackingId?: string }) => !reading.trackingId)
      .map((reading: { id: string }) => reading.id)).toEqual([created.json().id]);
    expect(list.every((reading: { productId: string }) => reading.productId === a.product)).toBe(true);
    const attempts = (await app.inject({ url: "/api/v1/attempts", headers: headers(cookie) })).json();
    expect(attempts).toHaveLength(2);
    expect(attempts[0]).toMatchObject({ status: "failed" });
    expect(attempts[0].reason).toContain("price");
    expect(attempts[1]).toMatchObject({ status: "ok", productId: a.product, reason: null });
    await app.close();
    app = buildApp({ logger: false, database, authentication: authWithMail });
    const reopened = (await app.inject({ url: "/api/v1/observations", headers: headers(cookie) })).json();
    expect(reopened.find((reading: { trackingId?: string }) => !reading.trackingId).id).toBe(created.json().id);
    const otherList = (await app.inject({ url: "/api/v1/observations", headers: headers(other) })).json();
    expect(otherList.map((o: { id: string }) => o.id)).toEqual([unlinked.json().id]);
  });
  test("reports check freshness per retailer, marketplace and item without modifying price history", async () => {
    const cookie = await login();
    const otherCookie = await login(b);
    const itemId = "B0RIV39XXX";
    const secondItemId = "B0RIV39YYY";
    const now = Date.now();
    const hoursAgo = (hours: number) => new Date(now - hours * 60 * 60 * 1000).toISOString();
    const observedAt = hoursAgo(16);
    const firstFailureAt = hoursAgo(15);
    const secondFailureAt = hoursAgo(14);
    const thirdFailureAt = hoursAgo(13);
    const reads = [
      [a.retailer, a.product, "Amazon UK", itemId],
      [a.retailer, a.product, "Amazon UK", secondItemId],
      [a.retailer, a.product, "Amazon US", itemId],
      [b.retailer, b.product, "Amazon UK", itemId],
    ];
    const report = async (status: "failed" | "blocked", at: string) => {
      const response = await app.inject({ method: "POST", url: "/api/v1/attempts", headers: headers(cookie),
        payload: { pageUrl: `https://www.amazon.co.uk/dp/${itemId}`, status, reason: "Synthetic check",
          clientAttemptId: randomUUID(), attemptedAt: at } });
      expect(response.statusCode).toBe(201);
      expect(response.json()).toMatchObject({ productId: null, itemId, source: "Amazon UK", status, attemptedAt: at });
    };
    const read = async (session: string) => {
      const response = await app.inject({ url: "/api/v1/observations?includeFreshness=true", headers: headers(session) });
      expect(response.statusCode).toBe(200);
      return response.json<Array<{ source: string; itemId: string; observedAt: string; price: string }>>()
        .filter((row) => row.itemId === itemId || row.itemId === secondItemId);
    };
    const primary = async () => (await read(cookie)).find((row) => row.itemId === itemId && row.source === "Amazon UK");
    try {
      for (const reading of reads) {
        await database.query(`INSERT INTO observations
          (retailer_id, product_id, source, item_id, product_name, price, currency, availability, observed_at, collected_via)
          VALUES ($1, $2, $3, $4, 'Synthetic mouse', '20.00', 'GBP', 'unknown', $5, 'extension')`, [...reading, observedAt]);
      }
      const attempt = { productId: a.product, source: "Amazon UK", itemId, status: "ok", reason: null } as const;
      await recordAttempt(database, a.retailer, attempt, observedAt);
      await report("failed", firstFailureAt);
      expect(await primary()).toMatchObject({
        price: "20.00", observedAt, freshness: { lastCheckedAt: firstFailureAt, lastSuccessfulAt: observedAt,
          checkStatus: "retrying", consecutiveFailures: 1, isStale: true },
      });
      await report("blocked", secondFailureAt);
      expect(await primary()).toMatchObject({
        freshness: { lastCheckedAt: secondFailureAt, lastSuccessfulAt: observedAt, checkStatus: "failing", consecutiveFailures: 2 },
      });
      await report("failed", thirdFailureAt);
      const unaffected = { freshness: { lastCheckedAt: null, lastSuccessfulAt: null, consecutiveFailures: 0, checkStatus: "unknown" } };
      expect(await read(cookie)).toEqual(expect.arrayContaining([
        expect.objectContaining({ itemId, source: "Amazon UK",
          freshness: expect.objectContaining({ consecutiveFailures: 3, checkStatus: "failing" }) }),
        expect.objectContaining({ itemId: secondItemId, source: "Amazon UK",
          freshness: expect.objectContaining(unaffected.freshness) }),
        expect.objectContaining({ itemId, source: "Amazon US", freshness: expect.objectContaining(unaffected.freshness) }),
      ]));
      expect(await read(otherCookie)).toEqual([
        expect.objectContaining({ itemId, source: "Amazon UK", freshness: expect.objectContaining(unaffected.freshness) }),
      ]);

      // Simulate RIV-40 keeping the original observation after an unchanged successful check.
      const recentSuccess = new Date(Date.now() - 1000).toISOString();
      await recordAttempt(database, a.retailer, attempt, recentSuccess);
      expect(await primary()).toMatchObject({ price: "20.00", observedAt,
        freshness: { lastCheckedAt: recentSuccess, lastSuccessfulAt: recentSuccess, checkStatus: "healthy",
          consecutiveFailures: 0, isStale: false } });
      expect(await read(cookie)).toHaveLength(3);
      const blockedAt = new Date().toISOString();
      await report("blocked", blockedAt);
      expect(await primary()).toMatchObject({
        freshness: { lastSuccessfulAt: recentSuccess, lastCheckedAt: blockedAt, checkStatus: "retrying", consecutiveFailures: 1 },
      });
    } finally {
      const keys = [[a.retailer, b.retailer], [itemId, secondItemId]];
      await database.query("DELETE FROM attempts WHERE retailer_id = ANY($1::text[]) AND item_id = ANY($2::text[])", keys);
      await database.query("DELETE FROM observations WHERE retailer_id = ANY($1::text[]) AND item_id = ANY($2::text[])", keys);
    }
  });

  test("accepts unknown prices, rejects missing currency and preserves observations after failed attempts", async () => {
    const cookie = await login();
    expect((await app.inject({ method: "POST", url: "/api/v1/observations", headers: headers(cookie),
      payload: { ...offer, price: null, currency: null, availability: "unknown" } })).statusCode).toBe(201);
    expect((await app.inject({ method: "POST", url: "/api/v1/observations", headers: headers(cookie), payload: { ...offer, currency: null } })).statusCode).toBe(400);
    const before = (await app.inject({ url: "/api/v1/observations", headers: headers(cookie) })).json();
    const reported = await app.inject({ method: "POST", url: "/api/v1/attempts", headers: headers(cookie),
      payload: { pageUrl: offer.pageUrl, status: "blocked", reason: "Test access refused", retailerId: b.retailer } });
    expect(reported.statusCode).toBe(201);
    expect(reported.json()).toMatchObject({ productId: null, status: "blocked", source: "Amazon UK" });
    expect((await app.inject({ url: "/api/v1/observations", headers: headers(cookie) })).json()).toEqual(before);
    expect((await app.inject({ method: "POST", url: "/api/v1/attempts", headers: headers(cookie), payload: { pageUrl: offer.pageUrl } })).json().code).toBe("INVALID_ATTEMPT");
    const other = await login(b);
    const otherAttempts = (await app.inject({ url: "/api/v1/attempts", headers: headers(other) })).json();
    expect(otherAttempts.some((v: { id: string }) => v.id === reported.json().id)).toBe(false);
  });
  test("adds an extension send to the discovered listing it updates", async () => {
    const cookie = await login();
    const asin = "B0COMPET01";
    // A discovered competitor the retailer has already confirmed; its ASIN differs from the product's own.
    await database.query(`INSERT INTO observations (id, retailer_id, product_id, item_id, product_name, source, availability, match_status, collected_via)
      VALUES ($1, $2, $3, $4, 'Billion-Dollar Ransom hardback', 'Amazon UK', 'unknown', 'confirmed', 'crawler')`,
    [randomUUID(), a.retailer, a.product, asin]);
    const sent = await app.inject({ method: "POST", url: "/api/v1/observations", headers: headers(cookie),
      payload: { ...offer, pageUrl: `https://www.amazon.co.uk/dp/${asin}`, itemId: asin, seller: "Book Shop Ltd" } });
    expect(sent.statusCode).toBe(201);
    expect(sent.json()).toMatchObject({ productId: a.product, matchStatus: "confirmed", seller: "Book Shop Ltd", price: "18.01" });
  });

  test("reads a page sent by the extension with the site rules and keeps only the offer", async () => {
    const cookie = await login();
    const html = readFileSync(new URL("./sources/fixtures/amazon-uk-in-stock.html", import.meta.url), "utf8");
    const sent = await app.inject({ method: "POST", url: "/api/v1/pages", headers: headers(cookie), payload: { pageUrl: offer.pageUrl, html } });
    expect(sent.statusCode).toBe(201);
    expect(sent.json()).toMatchObject({ productId: a.product, price: "18.01", currency: "GBP", collectedVia: "extension" });
    const { rows: [saved] } = await database.query("SELECT parse_rules FROM observations WHERE id = $1", [sent.json().id]);
    expect(saved.parse_rules).toMatchObject({ productName: "css:#productTitle" });

    const unreadable = await app.inject({ method: "POST", url: "/api/v1/pages", headers: headers(cookie),
      payload: { pageUrl: offer.pageUrl, html: "<html><body>Nothing here</body></html>" } });
    expect(unreadable.statusCode).toBe(422);
    const attempts = (await app.inject({ url: "/api/v1/attempts", headers: headers(cookie) })).json();
    expect(attempts[0]).toMatchObject({ itemId: offer.itemId, status: "failed", reason: expect.stringContaining("no product title") });
    const other = await app.inject({ method: "POST", url: "/api/v1/pages", headers: headers(cookie),
      payload: { pageUrl: "https://example.com/item", html } });
    expect(other.json().code).toBe("UNSUPPORTED_SOURCE");
  });

  test("saves an eBay page from the extension as an unverified offer", async () => {
    const cookie = await login();
    const html = readFileSync(new URL("./sources/fixtures/ebay-buy-it-now.html", import.meta.url), "utf8");
    const sent = await app.inject({ method: "POST", url: "/api/v1/pages", headers: headers(cookie), payload: {
      pageUrl: "https://www.ebay.com/itm/327469082563", html,
    } });
    expect(sent.statusCode).toBe(201);
    expect(sent.json()).toMatchObject({ itemId: "327469082563", source: "eBay US", price: "925.00",
      currency: "USD", availability: "in_stock", seller: "reddog-2014", matchStatus: "unverified",
      shippingCost: "40.78", shippingCurrency: "USD", condition: "Open box" });
    const { rows: [saved] } = await database.query(
      "SELECT item_id, source, shipping_cost, shipping_currency, item_condition, parse_rules FROM observations WHERE id = $1 AND retailer_id = $2",
      [sent.json().id, a.retailer],
    );
    expect(saved).toMatchObject({ item_id: "327469082563", source: "eBay US",
      shipping_cost: "40.78", shipping_currency: "USD", item_condition: "Open box" });
    expect(saved.parse_rules).toMatchObject({ itemId: expect.any(String), shipping: expect.any(String), condition: expect.any(String) });
  });

  test("keeps two eBay variants as separate item histories", async () => {
    const cookie = await login();
    const html = readFileSync(new URL("./sources/fixtures/ebay-variation.html", import.meta.url), "utf8");
    const send = (variant: string) => app.inject({ method: "POST", url: "/api/v1/pages", headers: headers(cookie),
      payload: { pageUrl: `https://www.ebay.com/itm/389832446625?var=${variant}`, html } });
    const first = await send("123456789012");
    const second = await send("123456789013");
    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    expect(first.json().itemId).toBe("389832446625:123456789012");
    expect(second.json().itemId).toBe("389832446625:123456789013");
    const { rows } = await database.query("SELECT item_id FROM observations WHERE id = ANY($1::text[]) ORDER BY item_id",
      [[first.json().id, second.json().id]]);
    expect(rows.map((row) => row.item_id)).toEqual(["389832446625:123456789012", "389832446625:123456789013"]);
  });

  test("rolls back the observation when its success-attempt write fails", async () => {
    const cookie = await login();
    const before = (await app.inject({ url: "/api/v1/observations", headers: headers(cookie) })).json();
    const name = `test_failure_${randomUUID().replaceAll("-", "")}`;
    await database.query(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.retailer_id = TG_ARGV[0] THEN RAISE EXCEPTION 'Synthetic write failure'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER ${name} BEFORE INSERT ON attempts FOR EACH ROW EXECUTE FUNCTION ${name}('${a.retailer}');`);
    try {
      const failed = await app.inject({ method: "POST", url: "/api/v1/observations", headers: headers(cookie), payload: offer });
      expect(failed.statusCode).toBe(500);
      expect(failed.json()).toEqual({ code: "INTERNAL_ERROR", message: "The request could not be completed." });
      expect((await app.inject({ url: "/api/v1/observations", headers: headers(cookie) })).json()).toEqual(before);
    } finally { await database.query(`DROP TRIGGER ${name} ON attempts; DROP FUNCTION ${name}();`); }
  });
  test("invalidates sessions on sign-out and rejects expired or tampered cookies", async () => {
    const cookie = await login();
    const out = await app.inject({ method: "POST", url: "/api/v1/auth/sign-out", headers: headers(cookie) });
    expect(out.statusCode).toBe(204);
    expect(String(out.headers["set-cookie"])).toContain("Max-Age=0");
    expect((await app.inject({ url: "/api/v1/products", headers: headers(cookie) })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/api/v1/auth/sign-out", headers: headers() })).statusCode).toBe(204);
    const expired = await login();
    await database.query('UPDATE "session" SET "expiresAt" = now() - interval \'1 hour\' WHERE "userId" = $1', [a.user]);
    expect((await app.inject({ url: "/api/v1/auth/me", headers: headers(expired) })).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/v1/products", headers: headers(`${expired}tampered`) })).statusCode).toBe(401);
  });
  test("rejects cross-site writes and permits only the configured extension origin", async () => {
    const cookie = await login();
    for (const origin of ["https://untrusted.example", "null", `chrome-extension://${"b".repeat(32)}`]) {
      expect((await app.inject({ method: "POST", url: "/api/v1/observations", headers: { origin, cookie }, payload: offer })).statusCode).toBe(403);
    }
    expect((await app.inject({ method: "POST", url: "/api/v1/observations", headers: { cookie }, payload: offer })).statusCode).toBe(403);
    const allowed = await app.inject({ method: "POST", url: "/api/v1/observations", headers: { origin: config.extensionOrigin, cookie }, payload: offer });
    expect(allowed.statusCode).toBe(201);
    expect(allowed.headers["access-control-allow-origin"]).toBe(config.extensionOrigin);
    expect(allowed.headers["access-control-allow-credentials"]).toBe("true");
  });
  test("removes a listing or a whole product only for its own retailer", async () => {
    const [cookie, other] = [await login(), await login(b)];
    const product = randomUUID();
    await database.query("INSERT INTO products (id, retailer_id, name) VALUES ($1, $2, 'Kettle')", [product, a.retailer]);
    const rows = [["B0KETTLE01", 1], ["B0KETTLE01", 2], ["B0KETTLE02", 1]] as const;
    const ids = rows.map(() => randomUUID());
    for (const [i, [asin]] of rows.entries()) {
      await database.query(`INSERT INTO observations (id, retailer_id, product_id, item_id, product_name, source, availability, collected_via)
        VALUES ($1, $2, $3, $4, 'Kettle', 'Amazon UK', 'unknown', 'extension')`, [ids[i], a.retailer, product, asin]);
    }
    const remaining = async () => (await database.query("SELECT id FROM observations WHERE product_id = $1 ORDER BY id", [product])).rows.map((r) => r.id);
    const del = (url: string, cookieHeader: string, origin: string | null = config.webOrigin) =>
      app.inject({ method: "DELETE", url, headers: { cookie: cookieHeader, ...(origin ? { origin } : {}) } });

    expect((await del(`/api/v1/products/${product}`, other)).statusCode).toBe(404);
    expect((await del(`/api/v1/observations/${ids[0]}/listing`, other)).statusCode).toBe(404);
    expect((await del(`/api/v1/products/${product}`, cookie, null)).statusCode).toBe(403);
    expect(await remaining()).toHaveLength(3);

    expect((await del(`/api/v1/observations/${ids[0]}/listing`, cookie)).statusCode).toBe(204);
    expect(await remaining()).toEqual([ids[2]]);

    expect((await del(`/api/v1/products/${product}`, cookie)).statusCode).toBe(204);
    expect(await remaining()).toEqual([]);
    expect((await database.query("SELECT 1 FROM products WHERE id = $1", [product])).rowCount).toBe(0);
  });

  test("settles a submitted page and its fallback once, including a lost success response", async () => {
    const cookie = await login();
    const html = readFileSync(new URL("./sources/fixtures/amazon-uk-in-stock.html", import.meta.url), "utf8");
    const extensionHeaders = { origin: config.extensionOrigin, cookie, "x-riven-workspace": a.retailer };
    const submit = (clientAttemptId: string, pageHtml = html, pageUrl = offer.pageUrl) =>
      app.inject({ method: "POST", url: "/api/v1/pages", headers: extensionHeaders, payload: { pageUrl, html: pageHtml, clientAttemptId } });
    const fallback = (clientAttemptId: string, pageUrl = offer.pageUrl) =>
      app.inject({ method: "POST", url: "/api/v1/attempts", headers: extensionHeaders,
        payload: { pageUrl, clientAttemptId, status: "failed", reason: "Could not confirm the page response" } });
    const attemptRows = async (clientAttemptId: string) => (await database.query(
      "SELECT status, item_id, source FROM attempts WHERE retailer_id = $1 AND client_attempt_id = $2",
      [a.retailer, clientAttemptId],
    )).rows;
    const observations = async () => (await app.inject({ url: "/api/v1/observations", headers: headers(cookie) })).json<unknown[]>();

    const initial = await observations();
    const successId = randomUUID();
    expect((await submit(successId)).statusCode).toBe(201);
    expect((await fallback(successId)).json()).toEqual({ duplicate: true });
    expect((await submit(successId)).json().code).toBe("ATTEMPT_ALREADY_RECORDED");
    expect(await attemptRows(successId)).toEqual([{ status: "ok", item_id: offer.itemId, source: "Amazon UK" }]);
    expect(await observations()).toHaveLength(initial.length + 1);

    const unreadableId = randomUUID();
    expect((await submit(unreadableId, "<p>Unreadable</p>")).json().code).toBe("UNREADABLE_PAGE");
    expect((await fallback(unreadableId)).statusCode).toBe(200);
    expect(await attemptRows(unreadableId)).toEqual([{ status: "failed", item_id: offer.itemId, source: "Amazon UK" }]);

    const redirectedId = randomUUID();
    const otherItemId = "B000000009";
    expect((await submit(redirectedId, html, `https://www.amazon.co.uk/dp/${otherItemId}`)).json().code).toBe("UNREADABLE_PAGE");
    expect(await attemptRows(redirectedId)).toEqual([{ status: "failed", item_id: otherItemId, source: "Amazon UK" }]);

    const blockedId = randomUUID();
    expect((await submit(blockedId, "<title>Robot Check</title>")).json().code).toBe("BLOCKED_PAGE");
    expect(await attemptRows(blockedId)).toEqual([{ status: "blocked", item_id: offer.itemId, source: "Amazon UK" }]);

    const missedId = randomUUID();
    expect((await fallback(missedId)).statusCode).toBe(201);
    expect((await submit(missedId)).json().code).toBe("ATTEMPT_ALREADY_RECORDED");
    expect(await attemptRows(missedId)).toEqual([{ status: "failed", item_id: offer.itemId, source: "Amazon UK" }]);
    expect(await observations()).toHaveLength(initial.length + 1);
  });

  test("records a missed page once, retains the eBay variant and scopes an attempt ID to its retailer", async () => {
    const cookie = await login();
    const other = await login(b);
    const clientAttemptId = randomUUID();
    const payload = { clientAttemptId, attemptedAt: new Date(Date.now() - 60_000).toISOString(),
      pageUrl: "https://www.ebay.co.uk/itm/389832446625?var=123456789012", status: "failed", reason: "Page request did not reach Riven" };
    const report = (session: string, workspace: string) => app.inject({
      method: "POST", url: "/api/v1/attempts", headers: { ...headers(session), "x-riven-workspace": workspace }, payload,
    });
    const responses = await Promise.all([report(cookie, a.retailer), report(cookie, a.retailer)]);
    expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 201]);
    const [created] = responses.filter((response) => response.statusCode === 201);
    expect(created.json()).toMatchObject({
      attemptedAt: payload.attemptedAt, productId: null, itemId: "389832446625:123456789012", source: "eBay UK",
    });
    expect((await report(other, a.retailer)).json().code).toBe("WORKSPACE_CHANGED");
    const independent = await report(other, b.retailer);
    expect(independent.statusCode).toBe(201);
    const otherAttempts = (await app.inject({ url: "/api/v1/attempts", headers: headers(other) })).json<Array<{ id: string }>>();
    expect(otherAttempts.some((attempt) => attempt.id === created.json().id)).toBe(false);
    expect(otherAttempts.some((attempt) => attempt.id === independent.json().id)).toBe(true);
    expect((await database.query("SELECT 1 FROM attempts WHERE client_attempt_id = $1", [clientAttemptId])).rowCount).toBe(2);
  });

  test("overlapping page submissions after an unconfirmed lookup record one observation and attempt", async () => {
    const [cookie, other] = [await login(), await login(b)];
    const clientAttemptId = randomUUID();
    const extensionHeaders = { origin: config.extensionOrigin, cookie, "x-riven-workspace": a.retailer };
    const html = readFileSync(new URL("./sources/fixtures/amazon-uk-in-stock.html", import.meta.url), "utf8");
    const submit = async () => app.inject({
      method: "POST", url: "/api/v1/pages", headers: extensionHeaders, payload: { ...offer, html, clientAttemptId },
    });
    const reconcileUrl = `/api/v1/attempts/${clientAttemptId}`;
    const countObservations = async () => Number((await database.query(
      "SELECT count(*) FROM observations WHERE retailer_id = $1 AND source = 'Amazon UK' AND item_id = $2",
      [a.retailer, offer.itemId],
    )).rows[0].count);
    // Age earlier readings past the 6 h window so this identical page is stored, not skipped (FR-06).
    await database.query(
      "UPDATE observations SET observed_at = observed_at - interval '7 hours' WHERE retailer_id = $1 AND source = 'Amazon UK' AND item_id = $2",
      [a.retailer, offer.itemId],
    );
    const before = await countObservations();
    const lock = await database.connect();
    const waitingToSave = async () => (await database.query(
      "SELECT count(*)::int AS waiting FROM pg_locks WHERE relation = 'observations'::regclass AND mode = 'RowExclusiveLock' AND NOT granted",
    )).rows[0].waiting;
    const saving = await (async () => {
      try {
        await lock.query("BEGIN");
        await lock.query("LOCK TABLE observations IN SHARE MODE");
        const inFlight = submit();
        await expect.poll(waitingToSave, { timeout: 4000 }).toBe(1);
        const lookup = await app.inject({ url: reconcileUrl, headers: extensionHeaders });
        expect(lookup.statusCode).toBe(404);
        expect(lookup.json().code).toBe("ATTEMPT_NOT_FOUND");
        const retryInFlight = submit();
        await expect.poll(waitingToSave, { timeout: 4000 }).toBe(2);
        return [inFlight, retryInFlight];
      } finally {
        await lock.query("ROLLBACK");
        lock.release();
      }
    })();

    const outcomes = await Promise.all(saving);
    expect(outcomes.map(({ statusCode }) => statusCode).sort()).toEqual([201, 409]);
    expect(outcomes.find(({ statusCode }) => statusCode === 409)?.json().code).toBe("ATTEMPT_ALREADY_RECORDED");
    expect((await app.inject({ url: reconcileUrl, headers: extensionHeaders })).json()).toEqual({ status: "ok" });
    expect((await app.inject({ url: reconcileUrl, headers: headers(other) })).statusCode).toBe(404);
    expect((await database.query("SELECT status FROM attempts WHERE retailer_id = $1 AND client_attempt_id = $2",
      [a.retailer, clientAttemptId])).rows).toEqual([{ status: "ok" }]);
    expect(await countObservations()).toBe(before + 1);
  });

  test("validates the delayed reporting window before recording an attempt", async () => {
    const cookie = await login();
    const now = Date.now();
    const postAt = (clientAttemptId: string, attemptedAt: string) => app.inject({
      method: "POST", url: "/api/v1/attempts", headers: headers(cookie),
      payload: { pageUrl: offer.pageUrl, status: "failed", reason: "Test timestamp", attemptedAt, clientAttemptId },
    });

    for (const at of [now, now - 2 * 60 * 60 * 1000, now - (24 * 60 - 1) * 60 * 1000]) {
      const attemptedAt = new Date(at).toISOString();
      const valid = await postAt(randomUUID(), attemptedAt);
      expect(valid.statusCode).toBe(201);
      expect(valid.json().attemptedAt).toBe(attemptedAt);
    }
    const start = Date.now();
    const skewed = await postAt(randomUUID(), new Date(start + 2 * 60 * 1000).toISOString());
    expect(skewed.statusCode).toBe(201);
    expect(Date.parse(skewed.json().attemptedAt)).toBeGreaterThanOrEqual(start);
    expect(Date.parse(skewed.json().attemptedAt)).toBeLessThanOrEqual(Date.now());

    const rejected = [];
    for (const attemptedAt of [
      new Date(now - 24 * 60 * 60 * 1000 - 1).toISOString(),
      new Date(now + 10 * 60 * 1000).toISOString(),
      "not a timestamp",
    ]) {
      const id = randomUUID();
      rejected.push(id);
      const invalid = await postAt(id, attemptedAt);
      expect(invalid.statusCode).toBe(400);
      expect(invalid.json().code).toBe("INVALID_ATTEMPT_TIME");
    }
    expect((await database.query("SELECT 1 FROM attempts WHERE client_attempt_id = ANY($1::uuid[])", [rejected])).rowCount).toBe(0);
  });

  test("orders equal-time checks by recording sequence and delayed reports by event time", async () => {
    const cookie = await login();
    const itemId = "B0RIV39TIE";
    const source = "Amazon UK";
    const attemptedAt = new Date(Date.now() - 60_000).toISOString();
    await database.query(`INSERT INTO observations
      (retailer_id, product_id, source, item_id, product_name, price, currency, availability, observed_at, collected_via)
      VALUES ($1, $2, $3, $4, 'Check ordering fixture', '10.00', 'GBP', 'unknown', $5, 'extension')`,
    [a.retailer, a.product, source, itemId, attemptedAt]);

    const insert = (id: string, status: string) => database.query(`INSERT INTO attempts
      (id, retailer_id, product_id, source, item_id, status, attempted_at) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [id, a.retailer, a.product, source, itemId, status, attemptedAt]);
    const read = async (resource: string) => (await app.inject({ url: resource, headers: headers(cookie) }))
      .json<Array<{ id: string; itemId: string; freshness?: unknown }>>().filter((row) => row.itemId === itemId);
    const freshness = async () => (await read("/api/v1/observations?includeFreshness=true"))[0].freshness;
    const nonce = randomUUID();
    const ids = [`f-${nonce}`, `e-${nonce}`, `d-${nonce}`, `a-${nonce}`];
    await insert(ids[0], "ok");
    await insert(ids[1], "failed");
    await insert(ids[2], "blocked");

    expect(await freshness()).toMatchObject({ lastCheckedAt: attemptedAt, lastSuccessfulAt: attemptedAt,
      consecutiveFailures: 2, checkStatus: "failing" });
    expect((await read("/api/v1/attempts")).map(({ id }) => id)).toEqual([ids[2], ids[1], ids[0]]);

    await insert(ids[3], "ok");
    const delayed = await app.inject({
      method: "POST", url: "/api/v1/attempts", headers: headers(cookie), payload: {
        pageUrl: `https://www.amazon.co.uk/dp/${itemId}`, status: "failed", reason: "Delayed report",
        clientAttemptId: randomUUID(), attemptedAt: new Date(Date.parse(attemptedAt) - 1).toISOString(),
      },
    });
    expect(delayed.statusCode).toBe(201);
    expect(await freshness()).toMatchObject({ lastCheckedAt: attemptedAt, lastSuccessfulAt: attemptedAt,
      consecutiveFailures: 0, checkStatus: "healthy" });
    expect((await read("/api/v1/attempts")).map(({ id }) => id)).toEqual([...ids].reverse().concat(delayed.json().id));
  });

  test("shares readings only with retailers tracking the listing and keeps their decisions private", async () => {
    const [owner, follower] = [await login(a), await login(b)];
    const itemId = String(BigInt(`0x${randomUUID().replaceAll("-", "")}`) % 900000000000n + 100000000000n);
    const source = "eBay US";
    const pageUrl = `https://www.ebay.com/itm/${itemId}`;
    const html = readFileSync(new URL("./sources/fixtures/ebay-buy-it-now.html", import.meta.url), "utf8")
      .replaceAll("327469082563", itemId);
    const sharedApp = buildApp({ logger: false, database, authentication: config,
      sharedReadingRetailerIds: new Set([a.retailer]) });
    async function track(retailer: string, product: string, status: "confirmed" | "unverified", observedAt: string) {
      const { rows: [row] } = await database.query<{ id: string }>(
        `INSERT INTO observations (retailer_id, product_id, item_id, product_name, source, availability,
                                   match_status, collected_via, observed_at)
         VALUES ($1, $2, $3, 'Shared test listing', $4, 'unknown', $5, 'crawler', $6)
         RETURNING id`, [retailer, product, itemId, source, status, observedAt],
      );
      return row.id;
    }
    async function history(cookie: string, includeFreshness = false) {
      const response = await sharedApp.inject({ url: "/api/v1/observations" + (includeFreshness ? "?includeFreshness=true" : ""),
        headers: headers(cookie) });
      expect(response.statusCode).toBe(200);
      return response.json<ApiObservation[]>()
        .filter((reading) => reading.itemId === itemId);
    }
    const decide = (cookie: string, id: string) => sharedApp.inject({ method: "PATCH",
      url: `/api/v1/observations/${id}`, headers: headers(cookie), payload: { matchStatus: "mismatch" } });
    const sendPage = (cookie: string, capture: string) => sharedApp.inject({
      method: "POST", url: "/api/v1/pages", headers: headers(cookie), payload: { pageUrl, html: capture },
    });
    try {
      const ownerTracking = await track(a.retailer, a.product, "confirmed", "2025-01-01T00:00:00Z");
      const oldTracking = await track(b.retailer, b.product, "unverified", "2025-01-01T00:00:00Z");
      const fail = (retailer: typeof a, observedAt: string) => recordAttempt(database, retailer.retailer, {
        productId: retailer.product, itemId, source, status: "failed", reason: "Fixture check failed",
      }, observedAt);
      await fail(b, "2025-01-01T01:00:00Z");
      await fail(b, "2025-01-01T02:00:00Z");
      expect((await history(follower, true))[0].freshness).toMatchObject({
        checkStatus: "failing", consecutiveFailures: 2, lastSuccessfulAt: null, isStale: true,
      });
      await database.query("DELETE FROM observations WHERE id = $1", [oldTracking]);

      const submitted = await sendPage(owner, html);
      expect(submitted.statusCode).toBe(201);
      const ownerReading = submitted.json<ApiObservation>();
      expect(ownerReading).toMatchObject({ productId: a.product, price: "925.00", matchStatus: "confirmed" });
      expect(await history(follower)).toEqual([]);

      const lateTrackingTime = new Date(Date.parse(ownerReading.observedAt) + 1).toISOString();
      const followerTracking = await track(b.retailer, b.product, "unverified", lateTrackingTime);
      const basicHistory = await history(follower);
      expect(basicHistory[0]).not.toHaveProperty("freshness");
      const followerHistory = await history(follower, true);
      expect(followerHistory[0]).toMatchObject({ id: followerTracking, discoveryPreview: true });
      expect(followerHistory[0].freshness).toMatchObject({
        lastCheckedAt: ownerReading.observedAt, lastSuccessfulAt: ownerReading.observedAt,
        consecutiveFailures: 0, checkStatus: "healthy", isStale: false,
      });
      const shared = followerHistory[1];
      expect(shared).toMatchObject({ trackingId: followerTracking, productId: b.product, price: "925.00", matchStatus: "unverified" });
      expect(shared.id).not.toBe(ownerReading.id);
      expect(shared).not.toHaveProperty("retailerId");
      expect(shared).not.toHaveProperty("ownPrice");
      expect((await history(owner)).map((reading) => reading.id)).toEqual([ownerReading.id, ownerTracking]);

      const product = { id: b.product, name: "Follower product", brand: "", itemId, ownPrice: null, ownCurrency: null };
      expect(buildCatalog([product], followerHistory)[0].offers[0])
        .toMatchObject({ id: followerTracking, matchStatus: "unverified", price: "925.00", availability: "in_stock",
          freshness: { lastSuccessfulAt: ownerReading.observedAt, checkStatus: "healthy", isStale: false } });

      const afterShare = new Date(Date.parse(ownerReading.observedAt) + 2).toISOString();
      await fail(b, afterShare);
      expect((await history(follower, true))[0].freshness).toMatchObject({
        lastCheckedAt: afterShare, lastSuccessfulAt: ownerReading.observedAt, consecutiveFailures: 1, checkStatus: "retrying",
      });
      expect((await history(owner, true))[0].freshness).toMatchObject({ consecutiveFailures: 0, checkStatus: "healthy" });

      const ordinaryCapture = await sendPage(follower, html.replaceAll("925.0", "930.0"));
      expect(ordinaryCapture.statusCode).toBe(201);
      expect((await history(follower)).some((reading) => reading.price === "930.00")).toBe(true);
      expect((await history(owner)).some((reading) => reading.price === "930.00")).toBe(false);

      const manual = await sharedApp.inject({ method: "POST", url: "/api/v1/observations", headers: headers(owner),
        payload: { ...offer, pageUrl, itemId, price: "29.99", currency: "USD" } });
      expect(manual.statusCode).toBe(201);
      expect((await history(owner)).some((reading) => reading.price === "29.99")).toBe(true);
      expect((await history(follower)).some((reading) => reading.price === "29.99")).toBe(false);

      const { rows: [stored] } = await database.query(
        `SELECT count(*)::int AS readings FROM listing_readings
          WHERE source = $1 AND item_id = $2 AND is_public`, [source, itemId],
      );
      expect(stored.readings).toBe(1);
      expect((await decide(follower, ownerTracking)).statusCode).toBe(404);
      expect((await decide(follower, shared.id)).statusCode).toBe(404);
      const currentFollowerTracking = (await history(follower))[0].id;
      expect((await decide(follower, currentFollowerTracking)).statusCode).toBe(200);
      expect((await history(follower)).some((reading) => reading.price === "925.00")).toBe(false);
      expect((await history(owner)).find((reading) => reading.id === ownerReading.id))
        .toMatchObject({ matchStatus: "confirmed" });
    } finally {
      await database.query("DELETE FROM attempts WHERE source = $1 AND item_id = $2", [source, itemId]);
      await database.query("DELETE FROM observations WHERE source = $1 AND item_id = $2", [source, itemId]);
      await database.query("DELETE FROM listing_readings WHERE source = $1 AND item_id = $2", [source, itemId]);
      await sharedApp.close();
    }
  });

  test("rate-limits sign-ins even when a client spoofs forwarding headers", async () => {
    const responses = [];
    for (let i = 0; i < 6; i++) responses.push(await app.inject({ method: "POST", url: "/api/v1/auth/sign-in",
      remoteAddress: "127.0.4.1", headers: { ...headers(), "x-riven-ip": `198.51.100.${i}` },
      payload: { email: a.email, password: "wrong-password" } }));
    expect(responses.at(-1)!.statusCode).toBe(429);
    expect(responses.at(-1)!.json().code).toBe("RATE_LIMITED");
  });
});
