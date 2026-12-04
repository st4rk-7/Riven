ALTER TABLE observations
  ADD COLUMN shipping_cost text CHECK (shipping_cost ~ '^[0-9]+\.[0-9]{2}$'),
  ADD COLUMN shipping_currency text CHECK (shipping_currency ~ '^[A-Z]{3}$'),
  ADD COLUMN item_condition text CHECK (length(btrim(item_condition)) BETWEEN 1 AND 80),
  ADD CONSTRAINT observations_shipping_requires_currency_check
    CHECK (shipping_cost IS NULL OR shipping_currency IS NOT NULL);
