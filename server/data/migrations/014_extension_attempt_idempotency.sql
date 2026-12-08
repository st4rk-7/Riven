ALTER TABLE attempts
  ADD COLUMN client_attempt_id uuid,
  ADD CONSTRAINT attempts_retailer_client_attempt_key UNIQUE (retailer_id, client_attempt_id);
