import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { getMigrations } from "better-auth/db/migration";
import pg from "pg";
import { authOptions } from "../server/auth-options.js";
// @ts-expect-error The migration runner is plain JavaScript, shared with the npm command.
import { migrate } from "./migrate.mjs";

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error("Set TEST_DATABASE_URL to a separate database whose name ends in _test.");
const client = new pg.Client({ connectionString });
await client.connect();
let pool: pg.Pool | undefined;

try {
  const { rows } = await client.query("SELECT current_database() AS name");
  assert.match(rows[0].name, /_test$/, "Database checks require a separate database ending in _test.");
  await migrate(connectionString);
  await migrate(connectionString);

  pool = new pg.Pool({ connectionString });
  const plan = await getMigrations({ ...authOptions, database: pool });
  assert.deepEqual(plan.toBeCreated, [], "Better Auth needs missing tables.");
  assert.deepEqual(plan.toBeAdded, [], "Better Auth needs missing fields.");
  assert.deepEqual(plan.toBeAddedIndexes, [], "Better Auth needs missing indexes.");
  assert.deepEqual(plan.schemaProblems, [], "Better Auth found incompatible fields.");
  assert.deepEqual(plan.unsafeChanges, []);

  await client.query("BEGIN");
  const retailerA = randomUUID();
  const retailerB = randomUUID();
  const product = randomUUID();
  const user = randomUUID();

  await client.query(
    "INSERT INTO retailers (id, name) VALUES ($1, 'Test retailer A'), ($2, 'Test retailer B')",
    [retailerA, retailerB],
  );
  await client.query(
    "INSERT INTO products (id, retailer_id, name) VALUES ($1, $2, 'Test mouse')",
    [product, retailerA],
  );
  await client.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt", "retailerId")
     VALUES ($1, 'Test user', $2, false, now(), now(), $3)`,
    [user, `${user}@example.test`, retailerA],
  );

  async function rejects(sql: string, values: unknown[], code: string) {
    await client.query("SAVEPOINT constraint_check");
    try {
      await assert.rejects(
        client.query(sql, values),
        (error: unknown) => error instanceof Error && "code" in error && error.code === code,
      );
    } finally {
      await client.query("ROLLBACK TO SAVEPOINT constraint_check");
      await client.query("RELEASE SAVEPOINT constraint_check");
    }
  }

  const { rows: [schedule] } = await client.query(
    `SELECT check_every_hours,
            next_check_at = now() + interval '6 hours' AS due_in_six_hours
     FROM products WHERE id = $1`,
    [product],
  );
  assert.equal(schedule.check_every_hours, 6);
  assert.equal(schedule.due_in_six_hours, true);

  await rejects(
    "UPDATE products SET check_every_hours = $1 WHERE id = $2",
    [3, product],
    "23514",
  );

  const { rows: [paused] } = await client.query(
    `UPDATE products SET check_every_hours = NULL, next_check_at = NULL
     WHERE id = $1
     RETURNING check_every_hours, next_check_at`,
    [product],
  );
  assert.deepEqual(paused, {
    check_every_hours: null,
    next_check_at: null,
  });

  const amazonObservation = `INSERT INTO observations
    (retailer_id, product_id, item_id, product_name, source, price, currency, availability, collected_via)
    VALUES ($1, $2, 'B000000001', 'Test mouse', 'Amazon UK', $3, $4, 'unknown', 'extension')`;

  await client.query(amazonObservation, [retailerA, product, "19.99", "GBP"]);
  await client.query(amazonObservation, [retailerB, null, null, null]);

  // The same captured reading can be referenced by two retailers without sharing tracking data.
  await client.query(amazonObservation, [retailerB, null, "19.99", "GBP"]);
  const { rows: [sharedReading] } = await client.query(
    `SELECT count(*)::int AS references, count(DISTINCT o.listing_reading_id)::int AS readings,
            bool_and(r.reading->>'price' = '19.99') AS correct_price,
            bool_and(NOT r.reading ?| ARRAY['retailerId', 'productId', 'matchStatus']) AS public_fields_only
       FROM observations o JOIN listing_readings r ON r.id = o.listing_reading_id
      WHERE o.retailer_id IN ($1, $2) AND o.source = 'Amazon UK' AND o.price = '19.99'`,
    [retailerA, retailerB],
  );
  assert.deepEqual(sharedReading, { references: 2, readings: 1, correct_price: true, public_fields_only: true });
  await client.query("DELETE FROM observations WHERE retailer_id = $1 AND price = '19.99'", [retailerB]);

  const { rows: [ebayRow] } = await client.query(
    `INSERT INTO observations
      (retailer_id, product_id, item_id, product_name, source, price, currency, availability, collected_via,
       seller, shipping_cost, shipping_currency, item_condition)
     VALUES ($1, $2, $3, 'Test eBay mouse', 'eBay US', '25.00', 'USD', 'in_stock', 'extension',
       'Synthetic seller', '4.00', 'USD', 'Used')
     RETURNING id, shipping_cost, shipping_currency, item_condition`,
    [retailerA, product, "123456789012"],
  );
  assert.deepEqual([ebayRow.shipping_cost, ebayRow.shipping_currency, ebayRow.item_condition], ["4.00", "USD", "Used"]);
  const shippingUpdate = "UPDATE observations SET shipping_cost = $1, shipping_currency = $2 WHERE id = $3";
  await rejects(shippingUpdate, ["4.00", null, ebayRow.id], "23514");
  await rejects(shippingUpdate, ["4", "USD", ebayRow.id], "23514");
  await rejects("UPDATE observations SET item_condition = $1 WHERE id = $2", [" ", ebayRow.id], "23514");

  await rejects(amazonObservation, [retailerB, product, "19.99", "GBP"], "23503");
  await rejects(amazonObservation, [null, null, null, null], "23502");
  await rejects(amazonObservation, [retailerA, product, "19.99", null], "23514");
  await rejects(amazonObservation, [retailerA, product, "19.9", "GBP"], "23514");

  const attempt =
    "INSERT INTO attempts (retailer_id, product_id, source, status) VALUES ($1, $2, 'Amazon UK', 'failed')";
  await client.query(attempt, [retailerB, null]);
  await rejects(attempt, [retailerB, product], "23503");
  await rejects(attempt, [null, null], "23502");
  await rejects(
    `INSERT INTO "session" (id, "userId", token, "expiresAt", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, now() + interval '1 day', now(), now())`,
    [randomUUID(), randomUUID(), randomUUID()],
    "23503",
  );

  const a = await client.query(
    "SELECT product_id, source, item_id FROM observations WHERE retailer_id = $1 ORDER BY source",
    [retailerA],
  );
  assert.deepEqual(a.rows, [
    { product_id: product, source: "Amazon UK", item_id: "B000000001" },
    { product_id: product, source: "eBay US", item_id: "123456789012" },
  ]);

  const b = await client.query(
    "SELECT product_id FROM observations WHERE retailer_id = $1",
    [retailerB],
  );
  assert.deepEqual(b.rows, [{ product_id: null }]);

  await client.query("ROLLBACK");
  console.log("Passed: migration reruns, shared listing readings, Amazon and eBay item IDs, ownership, money constraints and session foreign keys.");
  console.log("Run npm run test:integration separately for HTTP sign-in, sign-out and authorization checks.");
} finally {
  await client.query("ROLLBACK").catch(() => {});
  await client.end();
  await pool?.end();
}
