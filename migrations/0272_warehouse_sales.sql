-- Anonymous counter sales. Keep the parent tables, keys, references and child rows
-- intact. SQLite cannot relax a NOT NULL column in place. Copy the two owner
-- columns before replacing them. No table rebuild, foreign-key bypass or user stub.
-- The BNPL guard below is the unchanged guard from 0066, restored in this migration.
ALTER TABLE orders ADD COLUMN pos_buyer TEXT REFERENCES users(id);
UPDATE orders SET pos_buyer=user_id;
ALTER TABLE order_item_units ADD COLUMN pos_owner TEXT REFERENCES users(id);
UPDATE order_item_units SET pos_owner=owner_user_id;

INSERT INTO ops_guards(id,ok)
 SELECT 'pos-owners-0272', CASE WHEN EXISTS (SELECT 1 FROM orders WHERE user_id IS NOT pos_buyer)
 OR EXISTS (SELECT 1 FROM order_item_units WHERE owner_user_id IS NOT pos_owner) THEN 0 ELSE 1 END;
DELETE FROM ops_guards WHERE id='pos-owners-0272';

DROP INDEX idx_orders_user_created;
DROP INDEX idx_orders_user_idempotency;
DROP INDEX idx_units_owner;
DROP TRIGGER trg_bnpl_charge_guard;
ALTER TABLE orders DROP COLUMN user_id;
ALTER TABLE orders RENAME COLUMN pos_buyer TO user_id;
ALTER TABLE order_item_units DROP COLUMN owner_user_id;
ALTER TABLE order_item_units RENAME COLUMN pos_owner TO owner_user_id;

CREATE INDEX IF NOT EXISTS idx_orders_user_created ON orders(user_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_user_idempotency ON orders(user_id, client_idempotency_key);
CREATE INDEX IF NOT EXISTS idx_units_owner ON order_item_units(owner_user_id);
CREATE TRIGGER IF NOT EXISTS trg_bnpl_charge_guard
BEFORE INSERT ON bnpl_ledger
WHEN NEW.kind = 'charge' AND NOT EXISTS (
  SELECT 1 FROM bnpl_ledger l WHERE l.idempotency_key = NEW.idempotency_key
)
BEGIN
  SELECT RAISE(ABORT, 'BNPL_AMOUNT_INVALID') WHERE NEW.amount_iqd <= 0;
  SELECT RAISE(ABORT, 'BNPL_ORDER_REQUIRED') WHERE NEW.order_id IS NULL;
  SELECT RAISE(ABORT, 'BNPL_ORDER_INVALID') WHERE NOT EXISTS (
    SELECT 1 FROM orders o
     WHERE o.id = NEW.order_id AND o.user_id = NEW.user_id AND o.payment_method_id = 'bnpl'
  );
  SELECT RAISE(ABORT, 'BNPL_PRO_REQUIRED') WHERE NOT EXISTS (
    SELECT 1 FROM memberships m
     WHERE m.user_id = NEW.user_id AND m.tier = 'pro' AND m.state = 'active'
       AND (m.expires_at IS NULL OR m.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  SELECT RAISE(ABORT, 'BNPL_RESTRICTED') WHERE EXISTS (
    SELECT 1 FROM restriction_cases r, json_each(r.benefit_flags) f
     WHERE r.user_id = NEW.user_id AND r.state = 'active'
       AND f.value IN ('bnpl')
  );
  SELECT RAISE(ABORT, 'BNPL_NOT_APPROVED') WHERE NOT EXISTS (
    SELECT 1 FROM bnpl_accounts a
     WHERE a.user_id = NEW.user_id AND a.state = 'approved' AND a.credit_limit_iqd > 0
  );
  SELECT RAISE(ABORT, 'BNPL_IDENTITY_REQUIRED') WHERE NOT EXISTS (
    SELECT 1 FROM kyc_cases k WHERE k.user_id = NEW.user_id AND k.state = 'verified'
  );
  SELECT RAISE(ABORT, 'BNPL_APPROVED_ADDRESS_REQUIRED') WHERE NOT EXISTS (
    SELECT 1
      FROM orders o JOIN approved_addresses a ON a.user_id = o.user_id AND a.state = 'approved'
     WHERE o.id = NEW.order_id
       AND (
         a.source_address_id = json_extract(o.address_snapshot, '$.id')
         OR (
           lower(trim(a.name)) = lower(trim(json_extract(o.address_snapshot, '$.name')))
           AND lower(trim(a.address)) = lower(trim(json_extract(o.address_snapshot, '$.address')))
         )
       )
  );
  SELECT RAISE(ABORT, 'BNPL_LIMIT_EXCEEDED') WHERE (
    SELECT MAX(0, COALESCE(SUM( CASE
      WHEN l.kind = 'charge' THEN l.amount_iqd
      WHEN l.kind = 'repayment' THEN -l.amount_iqd
      ELSE l.amount_iqd END ), 0))
      FROM bnpl_ledger l WHERE l.user_id = NEW.user_id
  ) + NEW.amount_iqd > (
    SELECT a.credit_limit_iqd FROM bnpl_accounts a WHERE a.user_id = NEW.user_id
  );
END;

CREATE TABLE IF NOT EXISTS warehouse_sales (
 order_id TEXT PRIMARY KEY REFERENCES orders(id),
 actor_id TEXT NOT NULL REFERENCES users(id),
 request_key TEXT NOT NULL UNIQUE,
 request_digest TEXT NOT NULL,
 created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_warehouse_sales_actor ON warehouse_sales(actor_id, created_at DESC);
-- The catalog import's BEFORE INSERT financial guard (0195) must refuse
-- order writes first. RAISE(ABORT) here still rolls back the entire statement.
CREATE TRIGGER IF NOT EXISTS orders_guest_insert AFTER INSERT ON orders
WHEN (NEW.user_id IS NULL) <> (NEW.origin='pos')
 OR (NEW.origin='pos' AND (NEW.seller_type<>'levonis' OR NEW.delivery_method_id<>'pickup'
 OR NEW.status<>'delivered' OR NEW.payment_method_id<>'cash' OR NEW.delivered_at IS NULL))
BEGIN
 SELECT RAISE(ABORT,'INVALID_GUEST_ORDER');
END;
CREATE TRIGGER IF NOT EXISTS orders_guest_update BEFORE UPDATE OF user_id,origin ON orders
WHEN (NEW.user_id IS NULL) <> (NEW.origin='pos') OR (NEW.origin='pos') <> (OLD.origin='pos')
BEGIN
 SELECT RAISE(ABORT,'INVALID_GUEST_ORDER');
END;
CREATE TRIGGER IF NOT EXISTS units_guest_insert BEFORE INSERT ON order_item_units
WHEN NEW.owner_user_id IS NULL AND NOT EXISTS
 (SELECT 1 FROM orders WHERE id=NEW.order_id AND user_id IS NULL AND origin='pos')
BEGIN
 SELECT RAISE(ABORT,'INVALID_GUEST_UNIT');
END;
CREATE TRIGGER IF NOT EXISTS units_guest_update BEFORE UPDATE OF owner_user_id,order_id ON order_item_units
WHEN NEW.owner_user_id IS NULL AND NOT EXISTS
 (SELECT 1 FROM orders WHERE id=NEW.order_id AND user_id IS NULL AND origin='pos')
BEGIN
 SELECT RAISE(ABORT,'INVALID_GUEST_UNIT');
END;
