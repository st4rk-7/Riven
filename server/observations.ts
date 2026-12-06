import { randomUUID } from "node:crypto";

import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";

import {
  AttemptReportSchema,
  CapturedPageSchema,
  type CollectionAttempt,
  type ExtensionOffer,
  ExtensionOfferSchema,
} from "../shared/collected-observation.js";
import { offerUrl } from "../shared/offer-url.js";
import { saveObservation, sourceOf } from "./save-observation.js";
import { extractOffer, type MatchedRules } from "./sources/extract.js";
import { siteForHost } from "./sources/sites.js";
import { crawlRetailerProducts, defaultAmazonHost, sourceNameForHost } from "./crawler.js";
import { discoverProductCompetitors } from "./discovery.js";

export function registerObservationRoutes(app: FastifyInstance, database: Pool) {
  async function recordAttempt(
    retailerId: string,
    attempt: Omit<CollectionAttempt, "id" | "attemptedAt">,
    connection: Pool | PoolClient = database,
  ): Promise<CollectionAttempt> {
    const result = { id: randomUUID(), attemptedAt: new Date().toISOString(), ...attempt };
    await connection.query(`INSERT INTO attempts (id, retailer_id, product_id, source, status, reason, attempted_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [result.id, retailerId, result.productId, result.source, result.status, result.reason, result.attemptedAt]);
    return result;
  }

  app.post("/api/v1/observations", async (request, reply) => {
    const retailerId = request.identity!.retailer.id;
    const parsed = ExtensionOfferSchema.safeParse(request.body);
    if (!parsed.success) {
      const message = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ").slice(0, 300);
      const source = sourceOf((request.body as { pageUrl?: unknown } | null)?.pageUrl);
      if (source) await recordAttempt(retailerId, { productId: null, source, status: "failed", reason: message });
      return reply.code(400).send({ code: "INVALID_OFFER", message });
    }
    if (!sourceOf(parsed.data.pageUrl)) {
      return reply.code(400).send({ code: "UNSUPPORTED_SOURCE", message: "Only supported marketplace pages are accepted." });
    }
    return reply.code(201).send(await saveExtensionOffer(retailerId, parsed.data, null));
  });

  // Saves an offer from the extension with its ok attempt, in one transaction.
  async function saveExtensionOffer(retailerId: string, { pageUrl, ...offer }: ExtensionOffer, rules: MatchedRules | null) {
    const connection = await database.connect();
    try {
      await connection.query("BEGIN");
      const observation = await saveObservation(connection, retailerId, offer, sourceOf(pageUrl)!, "extension", new Date(), rules);
      await recordAttempt(retailerId, { productId: observation.productId, source: observation.source, status: "ok", reason: null }, connection);
      await connection.query(
        `UPDATE extension_listing_claims
            SET checked_at = GREATEST(checked_at, $3::timestamptz), reserved_until = NULL
          WHERE source = $1 AND item_id = $2 AND retailer_id = $4`,
        [observation.source, observation.itemId, observation.observedAt, retailerId],
      );
      await connection.query("COMMIT");
      return observation;
    } catch (error) {
      await connection.query("ROLLBACK");
      throw error;
    } finally {
      connection.release();
    }
  }

  // The extension sends the product part of a page; the server reads it with the site's rules and keeps only the offer.
  app.post("/api/v1/pages", { bodyLimit: 3 * 1024 * 1024 }, async (request, reply) => {
    const retailerId = request.identity!.retailer.id;
    const parsed = CapturedPageSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "INVALID_PAGE", message: "pageUrl and html are required." });
    const { pageUrl, html } = parsed.data;
    const source = sourceOf(pageUrl);
    const site = siteForHost(new URL(pageUrl).hostname);
    if (!source || !site) {
      return reply.code(400).send({ code: "UNSUPPORTED_SOURCE", message: "Only supported marketplace pages are accepted." });
    }
    let offer: ExtensionOffer;
    let rules: MatchedRules;
    try {
      const extracted = extractOffer(html, site, pageUrl);
      rules = extracted.rules;
      const checked = ExtensionOfferSchema.safeParse({ pageUrl, ...extracted.offer });
      if (!checked.success) throw new Error(checked.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
      offer = checked.data;
    } catch (error) {
      const reason = (error as Error).message.slice(0, 300);
      await recordAttempt(retailerId, { productId: null, source, status: "failed", reason });
      return reply.code(422).send({ code: "UNREADABLE_PAGE", message: reason });
    }
    return reply.code(201).send(await saveExtensionOffer(retailerId, offer, rules));
  });

  app.get("/api/v1/listings/due", async (request) => {
    // The signed-in extension receives public URLs only. Keep tracking and match decisions private.
    const { rows } = await database.query<{ source: string; item_id: string }>(
      `WITH candidates AS (
         SELECT o.product_id, o.retailer_id, o.source, o.item_id, o.match_status, o.observed_at, o.id, o.collected_via
         FROM observations o WHERE o.retailer_id = $1
         UNION ALL
         SELECT p.id, p.retailer_id,
                CASE WHEN p.item_id ~ '^[A-Z0-9]{10}$' THEN $2 ELSE 'eBay US' END,
                p.item_id, 'confirmed', NULL::timestamptz, p.id, NULL::text
         FROM products p WHERE p.retailer_id = $1
           AND (p.item_id ~ '^[A-Z0-9]{10}$' OR p.item_id ~ '^[0-9]{12}(:[0-9]{1,20})?$')
           AND NOT EXISTS (SELECT 1 FROM observations o WHERE o.product_id = p.id AND o.item_id = p.item_id)
       ), tracked AS (
         SELECT DISTINCT ON (o.product_id, o.source, o.item_id)
           o.source, o.item_id, o.match_status,
           GREATEST(p.extension_check_from,
             GREATEST(claim.checked_at,
               max(o.observed_at) FILTER (WHERE o.collected_via = 'extension')
                 OVER (PARTITION BY o.product_id, o.source, o.item_id))
               + p.check_every_hours * interval '1 hour') AS due_at
         FROM candidates o
         JOIN products p ON p.id = o.product_id AND p.retailer_id = o.retailer_id
         LEFT JOIN extension_listing_claims claim ON claim.retailer_id = $1 AND claim.source = o.source AND claim.item_id = o.item_id
         WHERE p.check_every_hours IS NOT NULL AND p.extension_check_from <= now()
           AND (claim.reserved_until IS NULL OR claim.reserved_until <= now())
           AND ((o.source IN ('Amazon UK', 'Amazon SG', 'Amazon US') AND o.item_id ~ '^[A-Z0-9]{10}$')
             OR (o.source IN ('eBay UK', 'eBay US') AND o.item_id ~ '^[0-9]{12}(:[0-9]{1,20})?$'))
         ORDER BY o.product_id, o.source, o.item_id, o.observed_at DESC, o.id
       ), batch AS (
         SELECT tracked.source, tracked.item_id, claim.checked_at, min(tracked.due_at) AS due_at
         FROM tracked
         LEFT JOIN extension_listing_claims claim
           ON claim.retailer_id = $1 AND claim.source = tracked.source AND claim.item_id = tracked.item_id
         WHERE tracked.match_status = 'confirmed' AND tracked.due_at <= now()
         GROUP BY tracked.source, tracked.item_id, claim.checked_at
         ORDER BY due_at, tracked.source, tracked.item_id
         LIMIT 6
       ), claimed AS (
         INSERT INTO extension_listing_claims (retailer_id, source, item_id, reserved_until, checked_at)
         SELECT $1, source, item_id, now() + interval '5 minutes', checked_at
         FROM batch ORDER BY source, item_id
         ON CONFLICT (retailer_id, source, item_id) DO UPDATE SET reserved_until = EXCLUDED.reserved_until
         WHERE (extension_listing_claims.reserved_until IS NULL OR extension_listing_claims.reserved_until <= now())
           AND extension_listing_claims.checked_at IS NOT DISTINCT FROM EXCLUDED.checked_at
         RETURNING source, item_id
       )
       SELECT claimed.source, claimed.item_id FROM claimed JOIN batch USING (source, item_id)
       ORDER BY batch.due_at, claimed.source, claimed.item_id`,
      [request.identity!.retailer.id, sourceNameForHost(defaultAmazonHost())],
    );
    const listings = rows.flatMap(({ source, item_id }) => {
      const url = offerUrl(source, item_id);
      return url ? [{ url }] : [];
    });
    return { listings };
  });

  app.get("/api/v1/observations", async (request) => {
    const { rows } = await database.query(`SELECT id, product_id AS "productId", item_id AS "itemId",
      product_name AS "productName", price, currency, availability, seller,
      shipping_cost AS "shippingCost", shipping_currency AS "shippingCurrency", item_condition AS "condition", source,
      observed_at AS "observedAt", match_status AS "matchStatus", collected_via AS "collectedVia"
      FROM observations WHERE retailer_id = $1 ORDER BY observed_at DESC, id`, [request.identity!.retailer.id]);
    return rows;
  });

  app.post("/api/v1/attempts", async (request, reply) => {
    const parsed = AttemptReportSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ code: "INVALID_ATTEMPT", message: "pageUrl, status and reason are required." });
    }
    const source = sourceOf(parsed.data.pageUrl);
    if (!source) {
      return reply.code(400).send({ code: "UNSUPPORTED_SOURCE", message: "Only supported marketplace pages are accepted." });
    }
    const attempt = await recordAttempt(request.identity!.retailer.id,
      { productId: null, source, status: parsed.data.status, reason: parsed.data.reason });
    return reply.code(201).send(attempt);
  });

  app.get("/api/v1/attempts", async (request) => {
    const { rows } = await database.query(`SELECT id, product_id AS "productId", source, status, reason,
      attempted_at AS "attemptedAt" FROM attempts WHERE retailer_id = $1 ORDER BY attempted_at DESC, id`,
    [request.identity!.retailer.id]);
    return rows;
  });

  app.post("/api/v1/crawl", async (request, reply) => {
    const retailerId = request.identity!.retailer.id;
    queueMicrotask(() => {
      crawlRetailerProducts(database, retailerId).catch((error) => {
        app.log.error(error, "Background crawl failed");
      });
    });
    return reply.code(202).send({ message: "Collection started." });
  });

  app.post("/api/v1/products/:id/discover", async (request, reply) => {
    const { id } = request.params as { id: string };
    const retailerId = request.identity!.retailer.id;
    const discovered = await discoverProductCompetitors(database, retailerId, id);
    return reply.code(200).send({ discovered });
  });

  app.patch("/api/v1/observations/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const retailerId = request.identity!.retailer.id;
    const { matchStatus } = (request.body as { matchStatus?: unknown }) ?? {};
    if (matchStatus !== "confirmed" && matchStatus !== "mismatch") {
      return reply.code(400).send({ code: "INVALID_STATUS", message: "matchStatus must be 'confirmed' or 'mismatch'." });
    }
    const { rows } = await database.query(
      `UPDATE observations SET match_status = $1 WHERE id = $2 AND retailer_id = $3
       RETURNING id, product_id AS "productId", item_id AS "itemId", product_name AS "productName", price, currency, availability, seller,
         shipping_cost AS "shippingCost", shipping_currency AS "shippingCurrency", item_condition AS "condition", source,
         observed_at AS "observedAt", match_status AS "matchStatus", collected_via AS "collectedVia"`,
      [matchStatus, id, retailerId],
    );
    if (rows.length === 0) {
      return reply.code(404).send({ code: "NOT_FOUND", message: "Observation not found." });
    }
    return rows[0];
  });
}
