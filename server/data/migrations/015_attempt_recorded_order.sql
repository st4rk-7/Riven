ALTER TABLE attempts ADD COLUMN recorded_order bigint;

CREATE SEQUENCE attempts_recorded_order_seq AS bigint OWNED BY attempts.recorded_order;

-- Historical insertion order is unavailable. Use a stable order for the one-time backfill.
WITH legacy_order AS (
  SELECT id, row_number() OVER (ORDER BY attempted_at, id) AS value
  FROM attempts
)
UPDATE attempts a SET recorded_order = legacy_order.value
FROM legacy_order WHERE a.id = legacy_order.id;

SELECT setval('attempts_recorded_order_seq', COALESCE(max(recorded_order), 0) + 1, false)
FROM attempts;

ALTER TABLE attempts
  ALTER COLUMN recorded_order SET DEFAULT nextval('attempts_recorded_order_seq'),
  ALTER COLUMN recorded_order SET NOT NULL;

DROP INDEX attempts_retailer_time_idx;
CREATE INDEX attempts_retailer_time_idx
  ON attempts (retailer_id, attempted_at DESC, recorded_order DESC);

DROP INDEX attempts_listing_time_idx;
CREATE INDEX attempts_listing_time_idx
  ON attempts (retailer_id, source, item_id, attempted_at DESC, recorded_order DESC)
  WHERE item_id IS NOT NULL;
