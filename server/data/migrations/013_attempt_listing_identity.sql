ALTER TABLE attempts
  ADD COLUMN item_id text CHECK (item_id ~ '^[A-Za-z0-9:_-]{1,64}$');

CREATE INDEX attempts_listing_time_idx
  ON attempts (retailer_id, source, item_id, attempted_at DESC, id DESC)
  WHERE item_id IS NOT NULL;
