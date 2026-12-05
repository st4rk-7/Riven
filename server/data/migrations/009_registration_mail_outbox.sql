-- Delivery is durable so sign-up responses do not wait for the mail provider.
CREATE TABLE registration_mail_outbox (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  email text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('verify', 'existing')),
  encrypted_token text,
  available_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'verify' AND encrypted_token IS NOT NULL)
    OR (kind = 'existing' AND encrypted_token IS NULL))
);
CREATE INDEX registration_mail_outbox_available_idx ON registration_mail_outbox (available_at);
