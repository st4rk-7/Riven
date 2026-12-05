-- A pending request is not a retailer or user. Tokens are stored as SHA-256 hashes.
CREATE TABLE pending_signups (
  email text PRIMARY KEY,
  retailer_name text NOT NULL CHECK (length(btrim(retailer_name)) BETWEEN 1 AND 200),
  encrypted_password text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pending_signups_expires_at_idx ON pending_signups (expires_at);
