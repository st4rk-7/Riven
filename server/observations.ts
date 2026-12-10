import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";

import {
  AttemptReportSchema,
  CapturedPageSchema,
  ClientAttemptIdSchema,
  type CollectedObservation,
  type ExtensionOffer,
  ExtensionOfferSchema,
} from "../shared/collected-observation.js";
import { itemIdFromPageUrl, offerUrl, sourceOf } from "../shared/offer-url.js";
import { normalizeReportedAttemptTime, recordAttempt, summarizeFreshness } from "./attempts.js";
import { saveObservation } from "./save-observation.js";
import { extractOffer, type MatchedRules } from "./sources/extract.js";
import { siteForHost } from "./sources/sites.js";
import { crawlRetailerProducts, defaultAmazonHost, sourceNameForHost } from "./crawler.js";
import { addEbayCandidates, discoverProductCompetitors } from "./discovery.js";

type ObservationWithChecks = CollectedObservation & {
  trackingId: string | null;
  discoveryPreview: boolean;
  lastCheckedAt: Date | null;
  lastSuccessfulAt: Date | null;
  consecutiveFailures: number;
  lastObservedAt: Date;
};

// Search cards carry no stock or seller; prices are the seller's own US dollars or none.
const EbayCandidatesSchema = z.object({
  candidates: z.array(z.object({
    itemId: z.string().regex(/^\d{12}$/),
    productName: z.string().trim().min(3).max(500),
    price: z.string().regex(/^\d{1,7}\.\d{2}$/).nullable(),
    currency: z.literal("USD").nullable(),
  }).strict()).max(60),
}).strict();

const VISIBLE_OBSERVATIONS = `
  WITH own AS (
    SELECT id, product_id, source, item_id, match_status, observed_at, listing_reading_id,
           collected_via = 'crawler' AND parse_rules IS NULL AS discovery_preview
    FROM observations WHERE retailer_id = $1
  ), tracked AS (
    SELECT DISTINCT ON (product_id, source, item_id) id, product_id, source, item_id, match_status
    FROM own WHERE product_id IS NOT NULL
    ORDER BY product_id, source, item_id, observed_at DESC, id
  ), shared AS (
    SELECT tracked.id AS tracking_id, tracked.product_id, tracked.source, tracked.item_id,
           tracked.match_status, reading.id AS listing_reading_id, reading.observed_at
    FROM tracked JOIN listing_readings reading USING (source, item_id)
    WHERE tracked.match_status <> 'mismatch' AND reading.is_public
  ), visible AS (
    SELECT id, NULL::text AS tracking_id, product_id, match_status, listing_reading_id, discovery_preview
    FROM own
    UNION ALL
    SELECT 'shared-' || encode(sha256(convert_to(shared.product_id || ':' || shared.listing_reading_id, 'UTF8')), 'hex'),
           shared.tracking_id, shared.product_id, shared.match_status, shared.listing_reading_id, false
    FROM shared
    WHERE NOT EXISTS (
      SELECT 1 FROM own WHERE own.product_id = shared.product_id AND own.listing_reading_id = shared.listing_reading_id
    )
  )`;

const VISIBLE_FIELDS = `visible.id, visible.tracking_id AS "trackingId", visible.product_id AS "productId",
  visible.discovery_preview AS "discoveryPreview", reading.item_id AS "itemId",
  reading.reading->>'productName' AS "productName", reading.reading->>'price' AS price,
  reading.reading->>'currency' AS currency, reading.reading->>'availability' AS availability,
  reading.reading->>'seller' AS seller, reading.reading->>'shippingCost' AS "shippingCost",
  reading.reading->>'shippingCurrency' AS "shippingCurrency", reading.reading->>'condition' AS condition,
  reading.source, reading.observed_at AS "observedAt", visible.match_status AS "matchStatus",
  reading.reading->>'collectedVia' AS "collectedVia"`;

// Keep attempt data retailer-scoped while eligible public readings count as successful checks.
const OBSERVATION_CHECKS = `, own_latest AS (
    SELECT source, item_id, max(observed_at) AS last_observed_at
    FROM own GROUP BY source, item_id
  ), shared_latest AS (
    SELECT product_id, source, item_id, max(observed_at) AS observed_at
    FROM shared GROUP BY product_id, source, item_id
  ), checks AS MATERIALIZED (
    SELECT product.product_id, product.source, product.item_id, l.last_observed_at,
      GREATEST(latest.attempted_at, public_reading.observed_at) AS last_checked_at,
      GREATEST(success.attempted_at, public_reading.observed_at) AS last_successful_at,
      failure.total AS consecutive_failures
    FROM (SELECT DISTINCT product_id, source, item_id FROM own) product
    JOIN own_latest l USING (source, item_id)
    LEFT JOIN shared_latest public_reading USING (product_id, source, item_id)
    LEFT JOIN LATERAL (
      SELECT attempted_at FROM attempts
      WHERE retailer_id = $1 AND source = l.source AND item_id = l.item_id
      ORDER BY attempted_at DESC, recorded_order DESC LIMIT 1
    ) latest ON true
    LEFT JOIN LATERAL (
      SELECT attempted_at, recorded_order FROM attempts
      WHERE retailer_id = $1 AND source = l.source AND item_id = l.item_id AND status = 'ok'
      ORDER BY attempted_at DESC, recorded_order DESC LIMIT 1
    ) success ON true
    CROSS JOIN LATERAL (
      SELECT count(*)::int AS total FROM attempts
      WHERE retailer_id = $1 AND source = l.source AND item_id = l.item_id AND status IN ('failed', 'blocked')
        AND (attempted_at, recorded_order) > (
          COALESCE(success.attempted_at, '-infinity'::timestamptz), COALESCE(success.recorded_order, 0)
        )
        AND (public_reading.observed_at IS NULL OR public_reading.observed_at <= success.attempted_at
          OR attempted_at > public_reading.observed_at)
    ) failure
  )`;

const CHECK_FIELDS = `, checks.last_checked_at AS "lastCheckedAt", checks.last_successful_at AS "lastSuccessfulAt",
  checks.consecutive_failures AS "consecutiveFailures", checks.last_observed_at AS "lastObservedAt"`;
const CHECK_JOIN = `JOIN checks ON checks.source = reading.source AND checks.item_id = reading.item_id
  AND checks.product_id IS NOT DISTINCT FROM visible.product_id`;

export function registerObservationRoutes(
  app: FastifyInstance,
  database: Pool,
  sharedReadingRetailerIds: ReadonlySet<string> = new Set(),
) {
  async function recordExtensionFailure(
    retailerId: string, pageUrl: unknown, status: "failed" | "blocked", reason: string,
    clientAttemptId?: string, attemptedAt?: string,
  ) {
    const source = sourceOf(pageUrl);
    if (!source) return undefined;
    return recordAttempt(database, retailerId, {
      productId: null, itemId: itemIdFromPageUrl(pageUrl), source, status, reason,
    }, attemptedAt, clientAttemptId);
  }

  const alreadyRecorded = { code: "ATTEMPT_ALREADY_RECORDED", message: "Riven already recorded this check." };
  const unsupportedSource = { code: "UNSUPPORTED_SOURCE", message: "Only supported marketplace pages are accepted." };
  const invalidAttemptId = { code: "INVALID_ATTEMPT_ID", message: "clientAttemptId must be a UUID." };

  app.post("/api/v1/observations", async (request, reply) => {
    const retailerId = request.identity!.retailer.id;
    const body = request.body as { pageUrl?: unknown; clientAttemptId?: unknown } | null;
    const attemptId = ClientAttemptIdSchema.safeParse(body?.clientAttemptId);
    if (!attemptId.success) return reply.code(400).send(invalidAttemptId);

    const parsed = ExtensionOfferSchema.safeParse(request.body);
    if (!parsed.success) {
      const message = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ").slice(0, 300);
      await recordExtensionFailure(retailerId, body?.pageUrl, "failed", message, attemptId.data);
      return reply.code(400).send({ code: "INVALID_OFFER", message });
    }
    const { pageUrl } = parsed.data;
    const source = sourceOf(pageUrl);
    if (!source) return reply.code(400).send(unsupportedSource);

    const expectedItemId = itemIdFromPageUrl(pageUrl);
    if (expectedItemId && expectedItemId !== parsed.data.itemId) {
      const message = "The offer item ID did not match the listing URL.";
      await recordExtensionFailure(retailerId, pageUrl, "failed", message, attemptId.data);
      return reply.code(400).send({ code: "INVALID_OFFER", message });
    }
    const observation = await saveExtensionOffer(retailerId, source, parsed.data, null);
    return observation ? reply.code(201).send(observation) : reply.code(409).send(alreadyRecorded);
  });

  // The observation and terminal attempt commit together.
  async function saveExtensionOffer(
    retailerId: string, source: string, { pageUrl, clientAttemptId, ...offer }: ExtensionOffer, rules: MatchedRules | null,
  ) {
    const connection = await database.connect();
    try {
      await connection.query("BEGIN");
      const now = new Date();
      const checkedAt = now.toISOString();
      const publishReading = rules !== null && sharedReadingRetailerIds.has(retailerId);
      const observation = await saveObservation(connection, retailerId, offer, source, "extension", now, rules, publishReading);
      const attempt = await recordAttempt(connection, retailerId, {
        productId: observation.productId, itemId: observation.itemId, source: observation.source, status: "ok", reason: null,
      }, checkedAt, clientAttemptId);
      if (!attempt) {
        await connection.query("ROLLBACK");
        return null;
      }
      await connection.query(
        `UPDATE extension_listing_claims
            SET checked_at = GREATEST(checked_at, $3::timestamptz), reserved_until = NULL
          WHERE source = $1 AND item_id = $2 AND retailer_id = $4`,
        [observation.source, observation.itemId, checkedAt, retailerId],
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

  // The extension sends the product part of a page; the server keeps the reading.
  app.post("/api/v1/pages", { bodyLimit: 3 * 1024 * 1024 }, async (request, reply) => {
    const retailerId = request.identity!.retailer.id;
    const body = request.body as { pageUrl?: unknown; clientAttemptId?: unknown } | null;
    const attemptId = ClientAttemptIdSchema.safeParse(body?.clientAttemptId);
    if (!attemptId.success) return reply.code(400).send(invalidAttemptId);

    const parsed = CapturedPageSchema.safeParse(request.body);
    if (!parsed.success) {
      const message = "pageUrl and html are required.";
      await recordExtensionFailure(retailerId, body?.pageUrl, "failed", message, attemptId.data);
      return reply.code(400).send({ code: "INVALID_PAGE", message });
    }
    const { pageUrl, html, clientAttemptId } = parsed.data;
    const source = sourceOf(pageUrl);
    const site = siteForHost(new URL(pageUrl).hostname);
    if (!source || !site) return reply.code(400).send(unsupportedSource);

    if (site.blocked.test(html)) {
      const message = "The marketplace showed a challenge page.";
      await recordExtensionFailure(retailerId, pageUrl, "blocked", message, clientAttemptId);
      return reply.code(422).send({ code: "BLOCKED_PAGE", message });
    }

    let offer: ExtensionOffer;
    let rules: MatchedRules;
    try {
      const extracted = extractOffer(html, site, pageUrl);
      rules = extracted.rules;
      const checked = ExtensionOfferSchema.safeParse({ pageUrl, clientAttemptId, ...extracted.offer });
      if (!checked.success) throw new Error(checked.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
      const expectedItemId = itemIdFromPageUrl(pageUrl);
      if (expectedItemId && expectedItemId !== checked.data.itemId) {
        throw new Error("The captured item ID did not match the listing URL.");
      }
      offer = checked.data;
    } catch (error) {
      const reason = (error as Error).message.slice(0, 300);
      await recordExtensionFailure(retailerId, pageUrl, "failed", reason, clientAttemptId);
      return reply.code(422).send({ code: "UNREADABLE_PAGE", message: reason });
    }
    const observation = await saveExtensionOffer(retailerId, source, offer, rules);
    return observation ? reply.code(201).send(observation) : reply.code(409).send(alreadyRecorded);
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
    const retailerId = request.identity!.retailer.id;
    const { includeFreshness } = request.query as { includeFreshness?: unknown };
    const withChecks = includeFreshness === "true";
    const { rows } = await database.query<ObservationWithChecks>(
      `${VISIBLE_OBSERVATIONS}
       ${withChecks ? OBSERVATION_CHECKS : ""}
       SELECT ${VISIBLE_FIELDS}
              ${withChecks ? CHECK_FIELDS : ""}
         FROM visible JOIN listing_readings reading ON reading.id = visible.listing_reading_id
         ${withChecks ? CHECK_JOIN : ""}
        ORDER BY reading.observed_at DESC, visible.id`,
      [retailerId],
    );
    const now = Date.now();
    return rows.map(({
      trackingId, discoveryPreview, lastCheckedAt, lastSuccessfulAt, consecutiveFailures, lastObservedAt, ...observation
    }) => ({
      ...observation,
      ...(trackingId ? { trackingId } : {}),
      ...(discoveryPreview ? { discoveryPreview } : {}),
      ...(withChecks ? { freshness: summarizeFreshness(lastCheckedAt, lastSuccessfulAt, consecutiveFailures, lastObservedAt, now) } : {}),
    }));
  });

  app.post("/api/v1/attempts", async (request, reply) => {
    const parsed = AttemptReportSchema.safeParse(request.body);
    const invalidTime = { code: "INVALID_ATTEMPT_TIME", message: "A delayed attempt needs a UUID and a valid time within the reporting window." };
    if (!parsed.success) {
      if (parsed.error.issues.some((issue) => issue.path[0] === "attemptedAt")) return reply.code(400).send(invalidTime);
      return reply.code(400).send({ code: "INVALID_ATTEMPT", message: "Check the attempt fields." });
    }
    const { pageUrl, status, reason, clientAttemptId, attemptedAt } = parsed.data;
    const reportTime = attemptedAt && clientAttemptId ? normalizeReportedAttemptTime(attemptedAt) : undefined;
    if (attemptedAt !== undefined && !reportTime) return reply.code(400).send(invalidTime);
    const attempt = await recordExtensionFailure(
      request.identity!.retailer.id, pageUrl, status, reason, clientAttemptId, reportTime ?? undefined,
    );
    if (attempt === undefined) return reply.code(400).send(unsupportedSource);
    return attempt ? reply.code(201).send(attempt) : reply.code(200).send({ duplicate: true });
  });

  app.get("/api/v1/attempts/:clientAttemptId", async (request, reply) => {
    const { clientAttemptId } = request.params as { clientAttemptId: string };
    const parsed = ClientAttemptIdSchema.safeParse(clientAttemptId);
    if (!parsed.success || !parsed.data) return reply.code(400).send(invalidAttemptId);
    const { rows: [attempt] } = await database.query(
      "SELECT status FROM attempts WHERE retailer_id = $1 AND client_attempt_id = $2",
      [request.identity!.retailer.id, parsed.data],
    );
    return attempt ?? reply.code(404).send({ code: "ATTEMPT_NOT_FOUND", message: "No completed check was found." });
  });

  app.get("/api/v1/attempts", async (request) => {
    const { rows } = await database.query(`SELECT id, product_id AS "productId", item_id AS "itemId", source, status, reason,
      attempted_at AS "attemptedAt" FROM attempts WHERE retailer_id = $1 ORDER BY attempted_at DESC, recorded_order DESC`,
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

  // Result cards the extension read from an eBay search in the retailer's browser.
  app.post("/api/v1/products/:id/discover/ebay", { bodyLimit: 64 * 1024 }, async (request, reply) => {
    const parsed = EbayCandidatesSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "INVALID_CANDIDATES", message: "Check the eBay result fields." });
    const { id } = request.params as { id: string };
    const discovered = await addEbayCandidates(database, request.identity!.retailer.id, id,
      parsed.data.candidates.map((c) => ({ ...c, availability: "unknown" as const, seller: null })));
    return discovered === null
      ? reply.code(404).send({ code: "NOT_FOUND", message: "Product not found." })
      : reply.code(200).send({ discovered });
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
