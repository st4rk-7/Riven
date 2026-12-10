import { randomUUID } from "node:crypto";
import { test as base } from "@playwright/test";
import { hashPassword } from "better-auth/crypto";
import pg from "pg";

export type Retailer = {
  email: string;
  password: string;
  retailerId: string;
  workspaceName: string;
  productId: string;
  productName: string;
  offer?: { id: string; seller: string };
};

type RetailerFixtureOptions = {
  withOffer?: boolean;
  workspaceName?: string;
  productName?: string;
  offerSeller?: string;
};

export const test = base.extend<{
  createRetailer: (label: "Alpha" | "Beta", options?: RetailerFixtureOptions) => Promise<Retailer>;
}>({
  createRetailer: async ({}, use) => {
    const db = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
    await db.connect();
    const retailerIds: string[] = [];

    try {
      await use(async (label, { withOffer = false, workspaceName, productName, offerSeller } = {}) => {
        const retailer: Retailer = {
          email: randomUUID() + "@example.test",
          password: randomUUID(),
          retailerId: randomUUID(),
          workspaceName: workspaceName ?? "Synthetic " + label,
          productId: randomUUID(),
          productName: productName ?? "Synthetic " + label + " product",
          offer: withOffer ? { id: randomUUID(), seller: offerSeller ?? "Synthetic offer seller" } : undefined,
        };
        const userId = randomUUID();
        const passwordHash = await hashPassword(retailer.password);
        await db.query("BEGIN");
        try {
          await db.query("INSERT INTO retailers (id, name) VALUES ($1, $2)",
            [retailer.retailerId, retailer.workspaceName]);
          await db.query(`INSERT INTO "user" (id, name, email, "emailVerified", "retailerId")
            VALUES ($1, $2, $3, true, $4)`, [userId, label, retailer.email, retailer.retailerId]);
          await db.query(`INSERT INTO "account" (id, "accountId", "providerId", "userId", password, "updatedAt")
            VALUES ($1, $2, 'credential', $2, $3, now())`, [randomUUID(), userId, passwordHash]);
          await db.query("INSERT INTO products (id, retailer_id, name) VALUES ($1, $2, $3)",
            [retailer.productId, retailer.retailerId, retailer.productName]);
          if (retailer.offer) {
            const itemId = retailer.offer.id.replaceAll("-", "").slice(0, 10).toUpperCase();
            await db.query(`INSERT INTO observations
              (id, retailer_id, product_id, item_id, product_name, source, seller, price,
               currency, availability, match_status, collected_via)
              VALUES ($1, $2, $3, $4, $5, 'Amazon UK', $6, '19.99', 'GBP', 'in_stock', 'confirmed', 'extension')`,
            [retailer.offer.id, retailer.retailerId, retailer.productId, itemId, retailer.productName, retailer.offer.seller]);
          }
          await db.query("COMMIT");
          retailerIds.push(retailer.retailerId);
          return retailer;
        } catch (error) {
          await db.query("ROLLBACK");
          throw error;
        }
      });
    } finally {
      try {
        await db.query("DELETE FROM retailers WHERE id = ANY($1::text[])", [retailerIds]);
      } finally {
        await db.end();
      }
    }
  },
});
