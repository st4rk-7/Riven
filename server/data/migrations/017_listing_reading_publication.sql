ALTER TABLE listing_readings ADD COLUMN is_public boolean NOT NULL DEFAULT false;

-- Discovery and legacy direct submissions have no trusted product-page provenance.
UPDATE listing_readings AS reading
SET is_public = true
WHERE EXISTS (
  SELECT 1 FROM observations AS observation
  WHERE observation.listing_reading_id = reading.id
    AND observation.collected_via = 'crawler'
    AND observation.parse_rules IS NOT NULL
);

CREATE INDEX listing_readings_public_history_idx
  ON listing_readings (source, item_id, observed_at DESC) WHERE is_public;
