CREATE TABLE extension_listing_claims (
  source text NOT NULL,
  item_id text NOT NULL,
  reserved_until timestamptz,
  checked_at timestamptz,
  PRIMARY KEY (source, item_id)
);
