ALTER TABLE products DROP CONSTRAINT products_asin_check;
ALTER TABLE products RENAME COLUMN asin TO item_id;
ALTER TABLE products ADD CONSTRAINT products_item_id_check
  CHECK (item_id ~ '^[A-Za-z0-9:_-]{1,64}$');

ALTER TABLE observations DROP CONSTRAINT observations_asin_check;
ALTER TABLE observations RENAME COLUMN asin TO item_id;
ALTER TABLE observations ADD CONSTRAINT observations_item_id_check
  CHECK (item_id ~ '^[A-Za-z0-9:_-]{1,64}$');