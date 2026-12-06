import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";

import { linkOffer } from "./matching.js";
import { collectAmazonOffer, type CollectResult } from "./sources/amazon-collector.js";

// Either a link to the product's Amazon page, or the name typed in by hand.
const NewProductSchema = z.union([
  z.object({ url: z.string().trim().url().max(2000) }).strict(),
  z.object({
    name: z.string().trim().min(1).max(500),
    brand: z.string().trim().max(200).default(""),
    itemId: z.string().trim().regex(/^[A-Za-z0-9:_-]{1,64}$/).optional(),
  }).strict(),
]);

export type NewProduct = { name: string; brand: string; itemId: string | null };

// Renaming keeps the item ID: it identifies the product for matching, so it is not editable here.
// The own price is optional: blank clears it; "1,049" is stored as "1049.00", like observation prices.
const ProductEditSchema = z.object({
  name: z.string().trim().min(1).max(500),
  brand: z.string().trim().max(200).default(""),
  ownPrice: z.string().trim().regex(/^$|^(\d{1,3}(,\d{3})+|\d+)(\.\d{1,2})?$/).nullable().default(null)
    .transform((v) => (v ? Number(v.replace(/,/g, "")).toFixed(2) : null)),
  ownCurrency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).nullable().default(null),
}).strict().refine((e) => e.ownPrice === null || e.ownCurrency !== null, { message: "A price needs a currency." });

export type ProductEdit = { name: string; brand: string; ownPrice: string | null; ownCurrency: string | null };

export function parseProductEdit(body: unknown): ProductEdit | null {
  const parsed = ProductEditSchema.safeParse(body);
  if (!parsed.success) return null;
  const { ownPrice, ownCurrency } = parsed.data;
  return { ...parsed.data, ownCurrency: ownPrice === null ? null : ownCurrency };
}

const PRODUCT_COLUMNS = `id, name, brand, item_id AS "itemId", own_price AS "ownPrice", own_currency AS "ownCurrency"`;

// Turns the request body into a product, reading the page when given a link.
// The collector only fetches allowed Amazon hosts, so a link can't reach internal addresses.
export async function resolveNewProduct(
  body: unknown,
  collect: (url: string) => Promise<CollectResult> = collectAmazonOffer,
): Promise<{ product: NewProduct } | { error: string }> {
  const parsed = NewProductSchema.safeParse(body);
  if (!parsed.success) return { error: "Enter an Amazon product link, or a product name." };
  if ("name" in parsed.data) return { product: { ...parsed.data, itemId: parsed.data.itemId ?? null } };

  const result = await collect(parsed.data.url);
  if (result.status !== "ok") {
    return { error: "Could not read that page. Use an Amazon product link, or enter the name instead." };
  }
  return { product: { name: result.offer.productName.slice(0, 500), brand: "", itemId: result.offer.itemId || null } };
}

// Runs statements in one transaction so a removal never leaves half its rows behind.
async function inTransaction<T>(database: Pool, work: (connection: PoolClient) => Promise<T>): Promise<T> {
  const connection = await database.connect();
  try {
    await connection.query("BEGIN");
    const result = await work(connection);
    await connection.query("COMMIT");
    return result;
  } catch (error) {
    await connection.query("ROLLBACK");
    throw error;
  } finally {
    connection.release();
  }
}

export function registerProductRoutes(app: FastifyInstance, database: Pool) {
  app.get("/api/v1/products", async (request) => {
    const { rows } = await database.query(`SELECT ${PRODUCT_COLUMNS} FROM products WHERE retailer_id = $1 ORDER BY created_at, id`, [request.identity!.retailer.id]);
    return { products: rows };
  });

  app.post("/api/v1/products", async (request, reply) => {
    const resolved = await resolveNewProduct(request.body);
    if ("error" in resolved) return reply.code(400).send({ code: "INVALID_PRODUCT", message: resolved.error });
    const { name, brand, itemId } = resolved.product;
    const retailerId = request.identity!.retailer.id;

    const product = await inTransaction(database, async (connection) => {
      const { rows: [created] } = await connection.query(
        `INSERT INTO products (retailer_id, name, brand, item_id) VALUES ($1, $2, $3, $4) RETURNING ${PRODUCT_COLUMNS}`,
        [retailerId, name, brand, itemId]);
      // Offers sent before this product existed: link the ones that match it.
      const { rows: unlinked } = await connection.query<{ id: string; productName: string; itemId: string; source: string }>(
        `SELECT id, product_name AS "productName", item_id AS "itemId", source FROM observations WHERE retailer_id = $1 AND product_id IS NULL`, [retailerId]);
      for (const offer of unlinked) {
        const link = linkOffer([created], offer);
        if (link) await connection.query("UPDATE observations SET product_id = $1, match_status = $2 WHERE id = $3",
          [created.id, link.status, offer.id]);
      }
      return created;
    });
    return reply.code(201).send(product);
  });

  // Changes a product's name, brand and own price; only the signed-in retailer's own products match.
  app.patch("/api/v1/products/:id", async (request, reply) => {
    const edit = parseProductEdit(request.body);
    if (!edit) return reply.code(400).send({ code: "INVALID_PRODUCT", message: "Enter a product name, and a price like 1049.00 with a currency." });
    const { id } = request.params as { id: string };
    const { rows: [updated] } = await database.query(
      `UPDATE products SET name = $1, brand = $2, own_price = $3, own_currency = $4 WHERE retailer_id = $5 AND id = $6 RETURNING ${PRODUCT_COLUMNS}`,
      [edit.name, edit.brand, edit.ownPrice, edit.ownCurrency, request.identity!.retailer.id, id]);
    if (!updated) return reply.code(404).send({ code: "NOT_FOUND", message: "Product not found." });
    return updated;
  });
  app.patch("/api/v1/products/:id/schedule", async (request, reply) => {
    const parsed = z.object({
      checkEveryHours: z.union([z.literal(6), z.literal(12), z.literal(24)]).nullable(),
    }).strict().safeParse(request.body);

    if (!parsed.success) {
      return reply.code(400).send({
        code: "INVALID_SCHEDULE",
        message: "checkEveryHours must be 6, 12, 24, or null.",
      });
    }

    const { id } = request.params as { id: string };
    const retailerId = request.identity!.retailer.id;
    const { rows: [schedule] } = await database.query(
      `UPDATE products
       SET check_every_hours = $1::smallint,
           next_check_at = CASE
             WHEN $1::smallint IS NULL THEN NULL
             ELSE now() + make_interval(hours => $1::integer)
           END,
           extension_check_from = now() + make_interval(hours => $1::integer)
       WHERE id = $2 AND retailer_id = $3
       RETURNING check_every_hours AS "checkEveryHours",
                 next_check_at AS "nextCheckAt"`,
      [parsed.data.checkEveryHours, id, retailerId],
    );

    if (!schedule) {
      return reply.code(404).send({
        code: "NOT_FOUND",
        message: "Product not found.",
      });
    }

    return schedule;
  });

  // Removes a product with its offer history and collection attempts.
  app.delete("/api/v1/products/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const retailerId = request.identity!.retailer.id;
    const removed = await inTransaction(database, async (connection) => {
      await connection.query("DELETE FROM observations WHERE retailer_id = $1 AND product_id = $2", [retailerId, id]);
      await connection.query("DELETE FROM attempts WHERE retailer_id = $1 AND product_id = $2", [retailerId, id]);
      return (await connection.query("DELETE FROM products WHERE retailer_id = $1 AND id = $2", [retailerId, id])).rowCount;
    });
    if (!removed) return reply.code(404).send({ code: "NOT_FOUND", message: "Product not found." });
    return reply.code(204).send();
  });

  // Removes one competitor listing (every observation of its page) from a product.
  app.delete("/api/v1/observations/:id/listing", async (request, reply) => {
    const { id } = request.params as { id: string };
    const { rowCount } = await database.query(
      `DELETE FROM observations o USING observations picked
        WHERE picked.id = $1 AND picked.retailer_id = $2
          AND o.retailer_id = picked.retailer_id AND o.source = picked.source AND o.item_id = picked.item_id
          AND o.product_id IS NOT DISTINCT FROM picked.product_id`,
      [id, request.identity!.retailer.id]);
    if (!rowCount) return reply.code(404).send({ code: "NOT_FOUND", message: "Offer not found." });
    return reply.code(204).send();
  });
}
