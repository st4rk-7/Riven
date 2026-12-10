CREATE TABLE listing_readings (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source text NOT NULL,
  item_id text NOT NULL,
  observed_at timestamptz NOT NULL,
  reading jsonb NOT NULL,
  reading_hash bytea NOT NULL,
  UNIQUE (source, item_id, observed_at, reading_hash)
);

ALTER TABLE observations ADD COLUMN listing_reading_id bigint REFERENCES listing_readings(id);

-- A reading contains only public listing fields and collection provenance.
CREATE FUNCTION store_listing_reading(observation observations) RETURNS bigint
LANGUAGE plpgsql AS $$
DECLARE
  payload jsonb;
  stored_id bigint;
BEGIN
  payload := jsonb_build_object(
    'productName', observation.product_name,
    'price', observation.price,
    'currency', observation.currency,
    'availability', observation.availability,
    'seller', observation.seller,
    'shippingCost', observation.shipping_cost,
    'shippingCurrency', observation.shipping_currency,
    'condition', observation.item_condition,
    'collectedVia', observation.collected_via,
    'parseRules', observation.parse_rules
  );

  INSERT INTO listing_readings (source, item_id, observed_at, reading, reading_hash)
  VALUES (observation.source, observation.item_id, observation.observed_at,
          payload, sha256(convert_to(payload::text, 'UTF8')))
  ON CONFLICT (source, item_id, observed_at, reading_hash) DO UPDATE
    SET reading_hash = EXCLUDED.reading_hash
  RETURNING id INTO stored_id;

  RETURN stored_id;
END;
$$;

UPDATE observations AS observation
SET listing_reading_id = store_listing_reading(observation);

ALTER TABLE observations ALTER COLUMN listing_reading_id SET NOT NULL;

-- Keep crawler, extension, discovery and seed inserts on the same write path.
CREATE FUNCTION attach_listing_reading() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.listing_reading_id := store_listing_reading(NEW);
  RETURN NEW;
END;
$$;

CREATE TRIGGER attach_listing_reading
BEFORE INSERT OR UPDATE OF source, item_id, observed_at, product_name, price, currency,
  availability, seller, shipping_cost, shipping_currency, item_condition, collected_via, parse_rules
ON observations
FOR EACH ROW EXECUTE FUNCTION attach_listing_reading();
