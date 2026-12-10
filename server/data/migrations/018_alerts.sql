-- FR-08: one row per alert. The unique key means the same reading never alerts twice for one condition.
CREATE TABLE alerts (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  retailer_id text NOT NULL REFERENCES retailers(id) ON DELETE CASCADE,
  product_id text NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  observation_id text NOT NULL REFERENCES observations(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('below_own_price', 'price_change', 'stock_change')),
  message text NOT NULL CHECK (length(message) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  emailed_at timestamptz,
  email_attempts integer NOT NULL DEFAULT 0,
  next_email_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (observation_id, kind)
);
CREATE INDEX alerts_unsent_idx ON alerts (next_email_at) WHERE emailed_at IS NULL;
CREATE INDEX alerts_retailer_idx ON alerts (retailer_id, created_at DESC);
