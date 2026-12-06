ALTER TABLE products ADD COLUMN extension_check_from timestamptz;

UPDATE products SET extension_check_from = next_check_at;

ALTER TABLE products ALTER COLUMN extension_check_from SET DEFAULT (now() + interval '6 hours');
