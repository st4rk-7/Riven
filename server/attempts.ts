import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { CollectionAttempt, OfferFreshness } from "../shared/collected-observation.js";

const STALE_AFTER_MS = 12 * 60 * 60 * 1000;
const FAILURE_THRESHOLD = 2;

export async function recordAttempt(
  connection: Pool | PoolClient,
  retailerId: string,
  attempt: Omit<CollectionAttempt, "id" | "attemptedAt">,
  attemptedAt = new Date().toISOString(),
  clientAttemptId?: string,
): Promise<CollectionAttempt | null> {
  const result = { id: randomUUID(), attemptedAt, ...attempt, reason: attempt.reason?.slice(0, 300) ?? null };
  const { rowCount } = await connection.query(
    `INSERT INTO attempts (id, retailer_id, product_id, source, item_id, status, reason, attempted_at, client_attempt_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (retailer_id, client_attempt_id) DO NOTHING`,
    [result.id, retailerId, result.productId, result.source, result.itemId, result.status, result.reason,
      attemptedAt, clientAttemptId ?? null],
  );
  return rowCount ? result : null;
}

export function summarizeFreshness(
  lastCheckedAt: Date | null,
  lastSuccessfulAt: Date | null,
  consecutiveFailures: number,
  ageFallbackAt: Date | null,
  now: number,
): OfferFreshness {
  const freshnessSince = lastSuccessfulAt ?? ageFallbackAt;
  const staleAt = freshnessSince === null ? null : freshnessSince.getTime() + STALE_AFTER_MS;
  const checkStatus = consecutiveFailures >= FAILURE_THRESHOLD ? "failing"
    : consecutiveFailures === 1 ? "retrying"
    : lastSuccessfulAt ? "healthy" : "unknown";
  return {
    lastCheckedAt: lastCheckedAt?.toISOString() ?? null,
    lastSuccessfulAt: lastSuccessfulAt?.toISOString() ?? null,
    consecutiveFailures,
    checkStatus,
    staleAt: staleAt === null ? null : new Date(staleAt).toISOString(),
    isStale: staleAt !== null && now >= staleAt,
  };
}
