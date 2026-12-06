-- Existing anonymous reservations have no reliable owner and expire during rollout.
ALTER TABLE extension_listing_claims RENAME TO extension_listing_claims_legacy;
CREATE TABLE extension_listing_claims (
  retailer_id text NOT NULL REFERENCES retailers(id) ON DELETE CASCADE,
  source text NOT NULL,
  item_id text NOT NULL,
  reserved_until timestamptz,
  checked_at timestamptz,
  PRIMARY KEY (retailer_id, source, item_id)
);
