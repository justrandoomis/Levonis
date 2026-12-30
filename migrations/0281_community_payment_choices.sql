-- A NULL value retains the original offer/product terms, plus full wallet payment.
-- The original columns keep their narrow CHECK for older clients.
ALTER TABLE community_offers ADD COLUMN payment_options TEXT
  CHECK (payment_options IS NULL OR json_valid(payment_options));
ALTER TABLE community_products ADD COLUMN payment_options TEXT
  CHECK (payment_options IS NULL OR json_valid(payment_options));
ALTER TABLE merchant_stores ADD COLUMN payment_options TEXT
  CHECK (payment_options IS NULL OR json_valid(payment_options));
ALTER TABLE orders ADD COLUMN store_payment_snapshot TEXT
  CHECK (store_payment_snapshot IS NULL OR json_valid(store_payment_snapshot));

CREATE TRIGGER IF NOT EXISTS trg_store_payment_snapshot_locked
BEFORE UPDATE OF store_payment_snapshot ON orders
FOR EACH ROW WHEN NEW.store_payment_snapshot IS NOT OLD.store_payment_snapshot
BEGIN
  SELECT RAISE(ABORT, 'STORE_PAYMENT_TERMS_LOCKED');
END;

CREATE TRIGGER IF NOT EXISTS trg_private_payment_options_immutable
BEFORE UPDATE OF payment_options ON community_products
FOR EACH ROW
WHEN NEW.payment_options IS NOT OLD.payment_options
BEGIN
  SELECT RAISE(ABORT, 'CUSTOM_PRODUCT_LOCKED');
END;
