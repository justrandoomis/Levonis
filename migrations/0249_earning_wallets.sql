-- WALLETS — the work wallet and the investor wallet on the ONE earnings ledger (owner rulings 2026-12-01; DECISIONS
-- row 379; brief D:/lv-tmp/funds/WALLETS-AUDIT.md §D–§F; design docs/architecture/service-funds.md §6).
--
-- (1) finance_hold_policies     WHEN an earning becomes withdrawable. Versioned and immutable: one row per wallet ×
--                               scope × effective_from. An earning takes the version in force on its order's DELIVERY
--                               day, so a later version never reprices an earning already delivered (the same rule as
--                               the service-fund rule versions). Scopes: printer (a line filed under a printer
--                               catalog), goods (every other line), service (a service commission). Basis:
--                               'collected' waits for the order's cash (COD recorded / Gini remitted) and then the
--                               hold; 'delivered' counts the hold from delivery only. Owner rulings: printer 7 days,
--                               other goods and services 0, work earnings wait for collection, investor profit the
--                               same. Seeded from 2026-12-01 (the ruling's day): deliveries before it keep the old rule.
-- (2) finance_withdrawals.wallet  'work' | 'investor' for an earnings withdrawal chosen per wallet. NULL on every
--                               older row: its wallet is read from its allocations (a mixed legacy request reads as
--                               «work + investor», exactly as it was reserved and paid). Immutable once written.
-- (3) finance_cost_adjustments.cause  why an earning moved: return / cancel / settlement / audit / rule. NULL on older
--                               rows (the statuses then read the order: a resolved refund → Refunded, an order no
--                               longer delivered → Cancelled).
-- (4) finance_wage_audit_runs / _findings / _corrections — the owner's historical wage audit: a dry run walks one
--                               employee's orders a page at a time and records what the wage planner expects against
--                               what was recorded (missing, wrong, duplicate, orphan, settled, unverifiable). NOTHING
--                               is credited or debited until the owner approves a finding; an approval only APPENDS a
--                               finance_cost_adjustments row (recalculation_key audit:<run>:<finding>, unique) or a
--                               missing wage row, with its journal and audit entries, and a correction row. An
--                               overpayment is netted against future earnings only when the owner ticks it; otherwise
--                               the row is pinned at what was paid (pinned_iqd), which the planner keeps.
--
-- IQD integers. Additive; every reader tolerates the tables' and columns' absence (worker/lib/earningWallets.ts,
-- worker/lib/wageAudit.ts). Comments use `--` only.

CREATE TABLE IF NOT EXISTS finance_hold_policies (
  id TEXT PRIMARY KEY,
  wallet TEXT NOT NULL CHECK (wallet IN ('work', 'investor')),
  scope TEXT NOT NULL CHECK (scope IN ('printer', 'goods', 'service')),
  hold_days INTEGER NOT NULL CHECK (hold_days >= 0 AND hold_days <= 90),
  basis TEXT NOT NULL CHECK (basis IN ('delivered', 'collected')),
  effective_from TEXT NOT NULL CHECK (effective_from GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  reason TEXT NOT NULL DEFAULT '',
  actor_id TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (wallet, scope, effective_from)
);
CREATE TRIGGER IF NOT EXISTS finance_hold_policy_immutable BEFORE UPDATE ON finance_hold_policies
BEGIN SELECT RAISE(ABORT, 'Hold policies are immutable'); END;
CREATE TRIGGER IF NOT EXISTS finance_hold_policy_no_delete BEFORE DELETE ON finance_hold_policies
BEGIN SELECT RAISE(ABORT, 'Hold policies are immutable'); END;
INSERT OR IGNORE INTO finance_hold_policies (id, wallet, scope, hold_days, basis, effective_from, reason, actor_id, created_at) VALUES
  ('hold:work:printer:v1', 'work', 'printer', 7, 'collected', '2026-12-01', 'owner ruling 2026-12-01', NULL, '2026-12-01T00:00:00.000Z'),
  ('hold:work:goods:v1', 'work', 'goods', 0, 'collected', '2026-12-01', 'owner ruling 2026-12-01', NULL, '2026-12-01T00:00:00.000Z'),
  ('hold:work:service:v1', 'work', 'service', 0, 'collected', '2026-12-01', 'owner ruling 2026-12-01', NULL, '2026-12-01T00:00:00.000Z'),
  ('hold:investor:printer:v1', 'investor', 'printer', 7, 'collected', '2026-12-01', 'owner ruling 2026-12-01', NULL, '2026-12-01T00:00:00.000Z'),
  ('hold:investor:goods:v1', 'investor', 'goods', 0, 'collected', '2026-12-01', 'owner ruling 2026-12-01', NULL, '2026-12-01T00:00:00.000Z'),
  ('hold:investor:service:v1', 'investor', 'service', 0, 'collected', '2026-12-01', 'owner ruling 2026-12-01', NULL, '2026-12-01T00:00:00.000Z');

ALTER TABLE finance_withdrawals ADD COLUMN wallet TEXT CHECK (wallet IS NULL OR wallet IN ('work', 'investor'));
CREATE TRIGGER IF NOT EXISTS finance_withdrawal_wallet_immutable BEFORE UPDATE OF wallet ON finance_withdrawals
WHEN NEW.wallet IS NOT OLD.wallet
BEGIN SELECT RAISE(ABORT, 'Withdrawal identity is immutable'); END;

ALTER TABLE finance_cost_adjustments ADD COLUMN cause TEXT
  CHECK (cause IS NULL OR cause IN ('return', 'cancel', 'settlement', 'audit', 'rule'));

CREATE TABLE IF NOT EXISTS finance_wage_audit_runs (
  id TEXT PRIMARY KEY,
  staff_id TEXT NOT NULL REFERENCES finance_staff(id),
  operation_id TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL DEFAULT 'running' CHECK (state IN ('running', 'complete')),
  cursor TEXT NOT NULL DEFAULT '',
  orders_seen INTEGER NOT NULL DEFAULT 0 CHECK (orders_seen >= 0),
  findings INTEGER NOT NULL DEFAULT 0 CHECK (findings >= 0),
  revision INTEGER NOT NULL DEFAULT 1,
  actor_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wage_audit_runs_staff ON finance_wage_audit_runs(staff_id, created_at);

CREATE TABLE IF NOT EXISTS finance_wage_audit_findings (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES finance_wage_audit_runs(id),
  finding_key TEXT NOT NULL,
  staff_id TEXT NOT NULL REFERENCES finance_staff(id),
  order_id TEXT NOT NULL,
  cost_id TEXT,
  class TEXT NOT NULL CHECK (class IN ('missing', 'wrong', 'duplicate', 'orphan', 'settled', 'unverifiable')),
  expected_iqd INTEGER,
  recorded_iqd INTEGER,
  paid_iqd INTEGER NOT NULL DEFAULT 0,
  held_iqd INTEGER NOT NULL DEFAULT 0,
  delivered_day TEXT,
  -- The order's sale inputs (status, delivery, lines, refunds, returns, task assignments) when the run read it: an
  -- approval is refused once they changed (worker/lib/wageAudit.ts saleFingerprintSql).
  sale_fingerprint TEXT,
  evidence_json TEXT NOT NULL DEFAULT '{}',
  state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'approved', 'dismissed')),
  decided_by TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (run_id, finding_key)
);
CREATE INDEX IF NOT EXISTS idx_wage_audit_findings_run ON finance_wage_audit_findings(run_id, state);
-- A decided finding is final: only open → approved | dismissed, once.
CREATE TRIGGER IF NOT EXISTS finance_wage_audit_finding_final BEFORE UPDATE ON finance_wage_audit_findings
WHEN OLD.state <> 'open' OR NEW.expected_iqd IS NOT OLD.expected_iqd OR NEW.recorded_iqd IS NOT OLD.recorded_iqd OR NEW.cost_id IS NOT OLD.cost_id OR NEW.class <> OLD.class
BEGIN SELECT RAISE(ABORT, 'Audit findings are final once decided'); END;
CREATE TRIGGER IF NOT EXISTS finance_wage_audit_finding_no_delete BEFORE DELETE ON finance_wage_audit_findings
BEGIN SELECT RAISE(ABORT, 'Audit findings are never deleted'); END;

CREATE TABLE IF NOT EXISTS finance_wage_audit_corrections (
  finding_id TEXT PRIMARY KEY REFERENCES finance_wage_audit_findings(id),
  run_id TEXT NOT NULL REFERENCES finance_wage_audit_runs(id),
  cost_id TEXT NOT NULL,
  adjustment_id TEXT,
  delta_iqd INTEGER NOT NULL,
  overpayment_iqd INTEGER NOT NULL DEFAULT 0 CHECK (overpayment_iqd >= 0),
  -- The amount the owner fixed this row at (a duplicate, an orphan, a settled row, or a cut held at what was already
  -- paid because the owner did not net the overpayment): the wage planner keeps it as it keeps a manual amount.
  pinned_iqd INTEGER CHECK (pinned_iqd IS NULL OR pinned_iqd >= 0),
  netted INTEGER NOT NULL DEFAULT 0 CHECK (netted IN (0, 1)),
  operation_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS finance_wage_audit_correction_immutable BEFORE UPDATE ON finance_wage_audit_corrections
BEGIN SELECT RAISE(ABORT, 'Audit corrections are immutable'); END;
CREATE TRIGGER IF NOT EXISTS finance_wage_audit_correction_no_delete BEFORE DELETE ON finance_wage_audit_corrections
BEGIN SELECT RAISE(ABORT, 'Audit corrections are immutable'); END;
