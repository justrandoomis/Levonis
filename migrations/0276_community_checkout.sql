-- Community shops share a basket and a checkout. Platform inventory retains
-- its separate pricing, delivery and payment path. Reject a competing write
-- in the database, including one that changes a row's owner or seller type.
DROP TRIGGER IF EXISTS trg_cart_items_one_seller_insert;
DROP TRIGGER IF EXISTS trg_cart_items_one_seller_update;

CREATE TRIGGER trg_cart_items_one_seller_insert
BEFORE INSERT ON cart_items
FOR EACH ROW
WHEN EXISTS (
  SELECT 1 FROM cart_items x
   WHERE x.user_id = NEW.user_id
     AND x.id <> NEW.id
     AND x.seller_type <> NEW.seller_type
)
BEGIN
  SELECT RAISE(ABORT, 'CART_SELLER_CONFLICT');
END;

CREATE TRIGGER trg_cart_items_one_seller_update
BEFORE UPDATE OF user_id, seller_type, merchant_id, store_id ON cart_items
FOR EACH ROW
WHEN EXISTS (
  SELECT 1 FROM cart_items x
   WHERE x.user_id = NEW.user_id
     AND x.id <> NEW.id
     AND x.seller_type <> NEW.seller_type
) OR (OLD.seller_type = 'merchant' AND (NEW.merchant_id IS NOT OLD.merchant_id OR NEW.store_id IS NOT OLD.store_id))
BEGIN
  SELECT RAISE(ABORT, 'CART_SELLER_CONFLICT');
END;

-- Only private, buyer-bound products created by the chat flow may use
-- a non-standard plan. The checkout computes each instalment server-side.
ALTER TABLE community_products ADD COLUMN payment_plan TEXT NOT NULL DEFAULT 'full'
  CHECK (payment_plan IN ('full', 'half', 'direct') AND (payment_plan = 'full' OR audience_user_id IS NOT NULL));

-- Terms in an existing private card cannot be revised at checkout.
CREATE TRIGGER trg_private_product_payment_plan
BEFORE UPDATE OF payment_plan ON community_products
FOR EACH ROW
WHEN NEW.payment_plan IS NOT OLD.payment_plan
BEGIN
  SELECT RAISE(ABORT, 'CUSTOM_PRODUCT_LOCKED');
END;

-- The first order owns the buyer's idempotency key. Its siblings share this
-- internal reference so a retry returns every order even after the cart clears.
ALTER TABLE orders ADD COLUMN store_checkout_id TEXT;
CREATE INDEX idx_orders_store_checkout ON orders(user_id, store_checkout_id) WHERE store_checkout_id IS NOT NULL;
CREATE INDEX idx_cart_buyer_store ON cart_items(user_id, store_id) WHERE seller_type = 'merchant';
