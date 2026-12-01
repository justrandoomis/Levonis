-- SERVICE FUNDS, STAGE 1 — «صناديق الخدمات» (owner spec «Service Funds, Warranty Reserve & Employee Commission
-- Management V1.0», 2026-12-01; DECISIONS row 372; design docs/architecture/service-funds.md).
--
-- Each printer service sold inside a printer line (order_items.services_snapshot, 0234) is earmarked to an internal
-- FUND: the Warranty Reserve, Extra Packaging, Printer Inspection, Levo Academy, and any fund the owner creates. A fund
-- is a SUB-LEDGER (an earmark of revenue the journal already recognised once in 4000), never a second revenue.
--
-- (1) service_funds                 the pots. Four seeded; the owner adds custom ones from the screen.
-- (2) service_definitions           which fund each printer service feeds (Levo Care feeds the Warranty Reserve).
-- (3) service_fund_rule_versions    the internal split of a fund (employee % / fixed, basis gross|net, Levonis share,
--                                   reserve %), IMMUTABLE versions; the customer's price stays in `printerServices`.
-- (4) order_service_allocations     per order line × service: the revenue earmarked when the order was placed, from
--                                   the frozen snapshot, with the rule version in force on the order's day. Immutable;
--                                   deleted only with a cancelled order that never collected (orderDeletion.ts).
-- (5) service_fund_transactions     append-only money of a fund (collection / refund / reversal / expense / release /
--                                   transfer / adjustment / allocation); one UNIQUE event key per movement.
-- (6) service_fund_order_state      what the sync last saw of a serviced order (its fingerprint), so the minute tick
--                                   only reopens an order whose payment, delivery, refunds or cancel changed.
--
-- IQD integers everywhere. Additive; every reader tolerates the tables' absence (worker/lib/serviceFunds.ts).
-- Re-runnable: every CREATE says IF NOT EXISTS and every seed is INSERT OR IGNORE. Comments use `--` only.

CREATE TABLE IF NOT EXISTS service_funds (
  id TEXT PRIMARY KEY,
  -- Stable code: the four seeded funds, or 'custom_<slug>' for one the owner creates.
  code TEXT NOT NULL UNIQUE CHECK (length(code) BETWEEN 3 AND 48 AND code NOT GLOB '*[^a-z0-9_]*'),
  kind TEXT NOT NULL CHECK (kind IN ('reserve', 'service', 'custom')),
  name_ar TEXT NOT NULL CHECK (length(name_ar) BETWEEN 1 AND 80),
  name_en TEXT NOT NULL CHECK (length(name_en) BETWEEN 1 AND 80),
  name_ckb TEXT NOT NULL CHECK (length(name_ckb) BETWEEN 1 AND 80),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  sort INTEGER NOT NULL DEFAULT 100,
  created_by TEXT,
  created_at TEXT NOT NULL
);
-- A fund is never deleted (its transactions name it); its code and kind never change.
CREATE TRIGGER IF NOT EXISTS trg_service_funds_keep
BEFORE DELETE ON service_funds
BEGIN
  SELECT RAISE(ABORT, 'SERVICE_FUND_KEPT');
END;
CREATE TRIGGER IF NOT EXISTS trg_service_funds_identity
BEFORE UPDATE OF id, code, kind ON service_funds
WHEN NEW.id IS NOT OLD.id OR NEW.code IS NOT OLD.code OR NEW.kind IS NOT OLD.kind
BEGIN
  SELECT RAISE(ABORT, 'SERVICE_FUND_IDENTITY');
END;

CREATE TABLE IF NOT EXISTS service_definitions (
  service_key TEXT PRIMARY KEY CHECK (service_key IN ('warranty', 'care', 'packaging', 'inspection', 'academy')),
  fund_id TEXT NOT NULL REFERENCES service_funds(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS service_fund_rule_versions (
  id TEXT PRIMARY KEY,
  fund_id TEXT NOT NULL REFERENCES service_funds(id),
  version INTEGER NOT NULL CHECK (version >= 1),
  -- The pool's split in whole percent: employee + Levonis + reserve = 100.
  employee_pct INTEGER NOT NULL CHECK (employee_pct BETWEEN 0 AND 100),
  levonis_pct INTEGER NOT NULL CHECK (levonis_pct BETWEEN 0 AND 100),
  reserve_pct INTEGER NOT NULL CHECK (reserve_pct BETWEEN 0 AND 100),
  -- A fixed commission per service unit, taken first and never above the pool; NULL = none.
  employee_fixed_iqd INTEGER CHECK (employee_fixed_iqd IS NULL OR employee_fixed_iqd BETWEEN 0 AND 100000000),
  -- gross: the split is of the collected revenue; net: of collected revenue − refunds − approved direct expenses.
  basis TEXT NOT NULL CHECK (basis IN ('gross', 'net')),
  -- Who carries the fund's direct expenses on a gross basis: the pool before the split, or Levonis's share.
  expenses_from TEXT NOT NULL DEFAULT 'pool' CHECK (expenses_from IN ('pool', 'levonis_share')),
  -- A commission needs the owner's approval before it becomes payable (stage 2).
  approval_required INTEGER NOT NULL DEFAULT 1 CHECK (approval_required IN (0, 1)),
  note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 300),
  -- The instant from which NEW orders take this version (an order keeps the version in force when it was placed).
  effective_from TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL,
  CHECK (employee_pct + levonis_pct + reserve_pct = 100),
  UNIQUE (fund_id, version)
);
CREATE INDEX IF NOT EXISTS idx_service_fund_rules_fund ON service_fund_rule_versions(fund_id, effective_from);
CREATE TRIGGER IF NOT EXISTS trg_service_fund_rule_immutable
BEFORE UPDATE ON service_fund_rule_versions
BEGIN
  SELECT RAISE(ABORT, 'SERVICE_FUND_RULE_IMMUTABLE');
END;
CREATE TRIGGER IF NOT EXISTS trg_service_fund_rule_delete
BEFORE DELETE ON service_fund_rule_versions
BEGIN
  SELECT RAISE(ABORT, 'SERVICE_FUND_RULE_IMMUTABLE');
END;

CREATE TABLE IF NOT EXISTS order_service_allocations (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  order_item_id TEXT NOT NULL REFERENCES order_items(id),
  service_key TEXT NOT NULL CHECK (service_key IN ('warranty', 'care', 'packaging', 'inspection', 'academy')),
  -- The option bought: w12 / w24, c12, extra, full, live_whatsapp / live_in_person, recorded.
  choice TEXT NOT NULL CHECK (length(choice) BETWEEN 1 AND 32),
  fund_id TEXT NOT NULL REFERENCES service_funds(id),
  rule_version_id TEXT NOT NULL REFERENCES service_fund_rule_versions(id),
  package TEXT,
  qty INTEGER NOT NULL CHECK (qty >= 1),
  -- The frozen per-unit fee the customer was charged for this service (after the PRO discount), × qty.
  unit_fee_iqd INTEGER NOT NULL CHECK (unit_fee_iqd >= 0),
  gross_iqd INTEGER NOT NULL CHECK (gross_iqd >= 0),
  -- The revenue earmarked: the services' share of what the customer pays for the line (proportional by default),
  -- never above gross; 0 for a free / promotional service.
  allocated_iqd INTEGER NOT NULL CHECK (allocated_iqd >= 0 AND allocated_iqd <= gross_iqd),
  method TEXT NOT NULL DEFAULT 'proportional' CHECK (method IN ('proportional', 'custom')),
  -- The Baghdad day the order was placed (the rule version in force on it).
  order_day TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (order_item_id, service_key)
);
CREATE INDEX IF NOT EXISTS idx_service_allocations_order ON order_service_allocations(order_id);
CREATE INDEX IF NOT EXISTS idx_service_allocations_fund ON order_service_allocations(fund_id, order_day);

CREATE TABLE IF NOT EXISTS service_fund_transactions (
  id TEXT PRIMARY KEY,
  fund_id TEXT NOT NULL REFERENCES service_funds(id),
  kind TEXT NOT NULL CHECK (kind IN ('allocation', 'collection', 'refund', 'reversal', 'expense', 'release', 'transfer', 'adjustment')),
  -- Signed: + money into the fund, − money out of it.
  amount_iqd INTEGER NOT NULL CHECK (amount_iqd <> 0),
  order_id TEXT REFERENCES orders(id),
  order_item_id TEXT REFERENCES order_items(id),
  allocation_id TEXT REFERENCES order_service_allocations(id),
  service_key TEXT,
  -- Idempotency: one movement per key, whoever writes it and however often.
  event_key TEXT NOT NULL UNIQUE,
  reversal_of TEXT REFERENCES service_fund_transactions(id),
  txn_day TEXT NOT NULL CHECK (txn_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  note TEXT NOT NULL DEFAULT '',
  actor_id TEXT,
  created_at TEXT NOT NULL,
  -- An order's revenue movement always names its allocation.
  CHECK (kind NOT IN ('collection', 'refund', 'reversal') OR allocation_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_service_fund_txn_fund_day ON service_fund_transactions(fund_id, txn_day);
CREATE INDEX IF NOT EXISTS idx_service_fund_txn_allocation ON service_fund_transactions(allocation_id);
CREATE INDEX IF NOT EXISTS idx_service_fund_txn_order ON service_fund_transactions(order_id);
-- Never edited, never deleted: a wrong movement is corrected by a reversal or an adjustment.
CREATE TRIGGER IF NOT EXISTS trg_service_fund_txn_immutable
BEFORE UPDATE ON service_fund_transactions
BEGIN
  SELECT RAISE(ABORT, 'SERVICE_FUND_TXN_IMMUTABLE');
END;
CREATE TRIGGER IF NOT EXISTS trg_service_fund_txn_delete
BEFORE DELETE ON service_fund_transactions
BEGIN
  SELECT RAISE(ABORT, 'SERVICE_FUND_TXN_IMMUTABLE');
END;
-- An allocation is frozen; it is deleted only with its cancelled order, and only while no money moved on it.
CREATE TRIGGER IF NOT EXISTS trg_service_allocation_immutable
BEFORE UPDATE ON order_service_allocations
BEGIN
  SELECT RAISE(ABORT, 'SERVICE_ALLOCATION_IMMUTABLE');
END;
CREATE TRIGGER IF NOT EXISTS trg_service_allocation_delete
BEFORE DELETE ON order_service_allocations
WHEN EXISTS (SELECT 1 FROM service_fund_transactions t WHERE t.allocation_id = OLD.id)
  OR NOT EXISTS (SELECT 1 FROM orders o WHERE o.id = OLD.order_id AND o.status = 'cancelled')
BEGIN
  SELECT RAISE(ABORT, 'SERVICE_ALLOCATION_IMMUTABLE');
END;

-- The minute tick's discovery: the serviced lines only (a few hundred among every order line), so an idle tick reads
-- an index, not the whole order_items table.
CREATE INDEX IF NOT EXISTS idx_order_items_serviced ON order_items(order_id) WHERE services_snapshot IS NOT NULL;
-- The fingerprint and the paid test read an order's collections and refund facts; neither table had an order index.
CREATE INDEX IF NOT EXISTS idx_finance_collections_order ON finance_collections(order_id);
CREATE INDEX IF NOT EXISTS idx_finance_refund_facts_order ON finance_refund_facts(order_id);

CREATE TABLE IF NOT EXISTS service_fund_order_state (
  order_id TEXT PRIMARY KEY REFERENCES orders(id),
  fingerprint TEXT NOT NULL,
  synced_at TEXT NOT NULL
);

-- THE SEEDS. Levo Care is a claim obligation of the same kind as the warranty (a discount on a part after it), so its
-- revenue feeds the pooled Warranty Reserve; each allocation keeps service_key 'care', so reports still separate it.
INSERT OR IGNORE INTO service_funds (id, code, kind, name_ar, name_en, name_ckb, active, sort, created_by, created_at) VALUES
  ('sfund_warranty_reserve', 'warranty_reserve', 'reserve', 'احتياطي الضمان', 'Warranty Reserve', 'یەدەگی گەرەنتی', 1, 10, NULL, '2026-12-01T00:00:00.000Z'),
  ('sfund_extra_packaging', 'extra_packaging', 'service', 'التغليف الإضافي', 'Extra Packaging', 'پێچانەوەی زیادە', 1, 20, NULL, '2026-12-01T00:00:00.000Z'),
  ('sfund_printer_inspection', 'printer_inspection', 'service', 'فحص الطابعة قبل الشحن', 'Printer Inspection', 'پشکنینی پرینتەر پێش ناردن', 1, 30, NULL, '2026-12-01T00:00:00.000Z'),
  ('sfund_levo_academy', 'levo_academy', 'service', 'أكاديمية ليفو', 'Levo Academy', 'ئەکادیمیای لیڤۆ', 1, 40, NULL, '2026-12-01T00:00:00.000Z');

INSERT OR IGNORE INTO service_definitions (service_key, fund_id, created_at) VALUES
  ('warranty', 'sfund_warranty_reserve', '2026-12-01T00:00:00.000Z'),
  ('care', 'sfund_warranty_reserve', '2026-12-01T00:00:00.000Z'),
  ('packaging', 'sfund_extra_packaging', '2026-12-01T00:00:00.000Z'),
  ('inspection', 'sfund_printer_inspection', '2026-12-01T00:00:00.000Z'),
  ('academy', 'sfund_levo_academy', '2026-12-01T00:00:00.000Z');

-- Version 1 of each rule, in force from the printer services' first counted day (owner ruling: backfill since
-- 2026-11-22, Baghdad = 2026-11-21T21:00Z). Warranty: all to the reserve. Packaging: 50/50 of positive net. Inspection:
-- 70/30 of gross, its direct expenses from Levonis's share. Academy: Levonis 100%.
INSERT OR IGNORE INTO service_fund_rule_versions (id, fund_id, version, employee_pct, levonis_pct, reserve_pct, employee_fixed_iqd, basis, expenses_from, approval_required, note, effective_from, created_by, created_at) VALUES
  ('sfrule_warranty_reserve_1', 'sfund_warranty_reserve', 1, 0, 0, 100, NULL, 'gross', 'pool', 1, 'owner spec 2026-12-01 §4', '2026-11-21T21:00:00.000Z', NULL, '2026-12-01T00:00:00.000Z'),
  ('sfrule_extra_packaging_1', 'sfund_extra_packaging', 1, 50, 50, 0, NULL, 'net', 'pool', 1, 'owner spec 2026-12-01 §5', '2026-11-21T21:00:00.000Z', NULL, '2026-12-01T00:00:00.000Z'),
  ('sfrule_printer_inspection_1', 'sfund_printer_inspection', 1, 70, 30, 0, NULL, 'gross', 'levonis_share', 1, 'owner spec 2026-12-01 §6', '2026-11-21T21:00:00.000Z', NULL, '2026-12-01T00:00:00.000Z'),
  ('sfrule_levo_academy_1', 'sfund_levo_academy', 1, 0, 100, 0, NULL, 'gross', 'pool', 1, 'owner spec 2026-12-01 (no split named)', '2026-11-21T21:00:00.000Z', NULL, '2026-12-01T00:00:00.000Z');
