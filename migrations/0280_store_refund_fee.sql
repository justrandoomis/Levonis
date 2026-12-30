-- NULL preserves the original refund agreement on existing and platform orders.
-- New community checkouts freeze the fee on the amount collected online.
ALTER TABLE orders ADD COLUMN store_refund_fee_iqd INTEGER
  CHECK (store_refund_fee_iqd IS NULL OR (
    seller_type = 'merchant' AND store_refund_fee_iqd >= 0
    AND store_refund_fee_iqd <= wallet_applied_iqd AND store_refund_fee_iqd = platform_fee_iqd
  ));

CREATE TRIGGER trg_orders_store_refund_fee_locked
BEFORE UPDATE OF store_refund_fee_iqd ON orders
FOR EACH ROW WHEN NEW.store_refund_fee_iqd IS NOT OLD.store_refund_fee_iqd
BEGIN
  SELECT RAISE(ABORT, 'STORE_REFUND_TERMS_LOCKED');
END;
