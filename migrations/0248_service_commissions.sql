-- SERVICE FUNDS, STAGE 2 — tasks, the inspection workflow and employee commissions (owner spec «Service Funds, Warranty
-- Reserve & Employee Commission Management V1.0», 2026-12-01, §6–§9 and §11; DECISIONS row 373; design
-- docs/architecture/service-funds.md §5 «Stage 2»).
--
-- (1) order_service_tasks (0234) gains its WORK status: open → assigned → in_progress → completed, or failed (an
--     inspection that found a defect: the task stays OPEN, so trg_orders_inspection_gate keeps blocking dispatch until
--     a passing re-inspection or an owner override with a reason). `status` stays the dispatch truth (open / done /
--     cancelled) and the done-final trigger is untouched: everything a finished task still needs lives in the tables
--     below.
-- (2) service_task_assignments    who does a task: one or many employees (finance_staff), each a percentage of the
--                                 commission pool or a fixed amount. Σ percent ≤ 100 (trigger); Σ fixed is capped at
--                                 the pool by the calculation. Frozen once the task's completion is approved.
-- (3) service_task_reviews        the owner's (stage 5: the operations manager's) decision on a task: approved,
--                                 rejected, or an override that releases a failed inspection. Append-only; one
--                                 approval per task.
-- (4) service_inspection_reports  one per inspection attempt: the model-adaptive checklist, the serial and its check,
--     service_inspection_files    notes, defects, «test object in the box» — and its evidence files (printer photos,
--                                 the test print, an optional video, defect photos) uploaded through the private claims
--                                 door (claims/<uploader>/…). Append-only.
-- (5) service_commissions         one per task × employee: the frozen rule version (the allocation's), the base, the
--                                 pool, the employee's amount and its status — estimated, pending_completion,
--                                 pending_payment, pending_approval, payable, partially_paid, paid, reversed. When it
--                                 becomes payable it ACCRUES once into finance_order_costs (group_key
--                                 'service_commission'; Dr 5100 / Cr 2100 under order-cost:<cost id>), so the staff
--                                 payment, withdrawal, wallet and statement machinery pays and shows it; a refund or a
--                                 cancel lowers it with a finance_cost_adjustments row (never a delete).
-- (6) finance_staff_payments.method / reference — how a payout was made (cash, bank, wallet …) and its reference.
-- (7) the expense category the accrual's operating expense is filed under.
--
-- IQD integers. Additive; every reader tolerates the tables' absence (worker/lib/serviceCommissions.ts).
-- Re-runnable as this repo's rules allow: CREATE … IF NOT EXISTS, INSERT OR IGNORE; ALTER TABLE ADD COLUMN is left to
-- D1's bookkeeping (scripts/migrate-check.mjs --twice). Comments use `--` only.

ALTER TABLE order_service_tasks ADD COLUMN work_status TEXT NOT NULL DEFAULT 'open'
  CHECK (work_status IN ('open', 'assigned', 'in_progress', 'failed', 'completed', 'overridden'));
ALTER TABLE order_service_tasks ADD COLUMN started_at TEXT;
ALTER TABLE order_service_tasks ADD COLUMN override_reason TEXT;

ALTER TABLE finance_staff_payments ADD COLUMN method TEXT NOT NULL DEFAULT ''
  CHECK (method IN ('', 'cash', 'bank', 'wallet', 'zaincash', 'other'));
ALTER TABLE finance_staff_payments ADD COLUMN reference TEXT NOT NULL DEFAULT '' CHECK (length(reference) <= 120);

CREATE TABLE IF NOT EXISTS service_task_assignments (
  task_id TEXT NOT NULL REFERENCES order_service_tasks(id),
  order_id TEXT NOT NULL REFERENCES orders(id),
  staff_id TEXT NOT NULL REFERENCES finance_staff(id),
  -- pct: a whole percent of the commission pool; fixed: IQD, the pool capping the sum.
  share_kind TEXT NOT NULL CHECK (share_kind IN ('pct', 'fixed')),
  share_value INTEGER NOT NULL CHECK (share_value >= 0 AND share_value <= 100000000),
  assigned_by TEXT NOT NULL,
  assigned_at TEXT NOT NULL,
  PRIMARY KEY (task_id, staff_id),
  CHECK (share_kind <> 'pct' OR share_value <= 100)
);
CREATE INDEX IF NOT EXISTS idx_service_task_assignments_staff ON service_task_assignments(staff_id);
CREATE INDEX IF NOT EXISTS idx_service_task_assignments_order ON service_task_assignments(order_id);

CREATE TABLE IF NOT EXISTS service_task_reviews (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES order_service_tasks(id),
  order_id TEXT NOT NULL REFERENCES orders(id),
  decision TEXT NOT NULL CHECK (decision IN ('approved', 'rejected', 'override')),
  note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  actor_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  -- An override releases a failed inspection: its reason is required.
  CHECK (decision <> 'override' OR length(note) >= 3)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_service_task_review_approved ON service_task_reviews(task_id) WHERE decision = 'approved';
CREATE INDEX IF NOT EXISTS idx_service_task_reviews_order ON service_task_reviews(order_id);

CREATE TABLE IF NOT EXISTS service_inspection_reports (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES order_service_tasks(id),
  order_id TEXT NOT NULL REFERENCES orders(id),
  attempt INTEGER NOT NULL CHECK (attempt >= 1),
  result TEXT NOT NULL CHECK (result IN ('pass', 'fail')),
  -- The checklist the model needed, with each item's answer: [{"key":"power_on","result":"pass","note":""}, …].
  checklist_json TEXT NOT NULL CHECK (json_valid(checklist_json)),
  multi_material INTEGER NOT NULL DEFAULT 0 CHECK (multi_material IN (0, 1)),
  serial TEXT NOT NULL DEFAULT '' CHECK (length(serial) <= 80),
  -- What device_serials said of it: match (this order's unit), unknown (not registered yet), mismatch (another unit).
  serial_check TEXT NOT NULL DEFAULT 'none' CHECK (serial_check IN ('none', 'match', 'unknown', 'mismatch')),
  notes TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 2000),
  defects TEXT NOT NULL DEFAULT '' CHECK (length(defects) <= 2000),
  test_object_included INTEGER NOT NULL DEFAULT 0 CHECK (test_object_included IN (0, 1)),
  actor_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (task_id, attempt),
  CHECK (result <> 'fail' OR length(defects) >= 3)
);
CREATE INDEX IF NOT EXISTS idx_service_inspection_reports_order ON service_inspection_reports(order_id);

CREATE TABLE IF NOT EXISTS service_inspection_files (
  id TEXT PRIMARY KEY,
  report_id TEXT NOT NULL REFERENCES service_inspection_reports(id),
  order_id TEXT NOT NULL REFERENCES orders(id),
  kind TEXT NOT NULL CHECK (kind IN ('printer_photo', 'test_print', 'video', 'defect')),
  -- A private object of the claims door: claims/<uploader id>/(photos|video)/<id>.<ext>.
  file_key TEXT NOT NULL CHECK (file_key GLOB 'claims/*' AND file_key NOT GLOB '*..*'),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_service_inspection_files_report ON service_inspection_files(report_id);
CREATE INDEX IF NOT EXISTS idx_service_inspection_files_key ON service_inspection_files(file_key);
CREATE INDEX IF NOT EXISTS idx_service_inspection_files_order ON service_inspection_files(order_id);

CREATE TABLE IF NOT EXISTS service_commissions (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES order_service_tasks(id),
  order_id TEXT NOT NULL REFERENCES orders(id),
  order_item_id TEXT NOT NULL REFERENCES order_items(id),
  allocation_id TEXT REFERENCES order_service_allocations(id),
  fund_id TEXT REFERENCES service_funds(id),
  rule_version_id TEXT REFERENCES service_fund_rule_versions(id),
  service_key TEXT NOT NULL CHECK (service_key IN ('packaging', 'inspection', 'academy')),
  staff_id TEXT NOT NULL REFERENCES finance_staff(id),
  share_kind TEXT NOT NULL CHECK (share_kind IN ('pct', 'fixed')),
  share_value INTEGER NOT NULL CHECK (share_value >= 0),
  -- The basis the pool was taken of (collected, or the earmark while nothing is collected), the employees' pool, and
  -- this employee's part of it — the current figure; once accrued, finance_order_costs carries the money.
  base_iqd INTEGER NOT NULL DEFAULT 0 CHECK (base_iqd >= 0),
  pool_iqd INTEGER NOT NULL DEFAULT 0 CHECK (pool_iqd >= 0),
  amount_iqd INTEGER NOT NULL DEFAULT 0 CHECK (amount_iqd >= 0),
  status TEXT NOT NULL CHECK (status IN ('estimated', 'pending_completion', 'pending_payment', 'pending_approval', 'payable', 'partially_paid', 'paid', 'reversed')),
  -- Set once, when it first became payable: the staff earning row that pays it.
  cost_id TEXT UNIQUE REFERENCES finance_order_costs(id),
  accrued_at TEXT,
  reason TEXT NOT NULL DEFAULT '' CHECK (length(reason) <= 300),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (task_id, staff_id)
);
CREATE INDEX IF NOT EXISTS idx_service_commissions_staff ON service_commissions(staff_id, status);
CREATE INDEX IF NOT EXISTS idx_service_commissions_order ON service_commissions(order_id);
CREATE INDEX IF NOT EXISTS idx_service_commissions_status ON service_commissions(status);

-- A task whose completion was approved, or whose commission accrued, keeps its people.
CREATE TRIGGER IF NOT EXISTS trg_service_task_assignment_frozen_insert BEFORE INSERT ON service_task_assignments
WHEN EXISTS (SELECT 1 FROM service_task_reviews r WHERE r.task_id = NEW.task_id AND r.decision = 'approved')
  OR EXISTS (SELECT 1 FROM service_commissions c WHERE c.task_id = NEW.task_id AND c.cost_id IS NOT NULL)
BEGIN
  SELECT RAISE(ABORT, 'SERVICE_TASK_APPROVED');
END;
CREATE TRIGGER IF NOT EXISTS trg_service_task_assignment_frozen_update BEFORE UPDATE ON service_task_assignments
WHEN EXISTS (SELECT 1 FROM service_task_reviews r WHERE r.task_id = OLD.task_id AND r.decision = 'approved')
  OR EXISTS (SELECT 1 FROM service_commissions c WHERE c.task_id = OLD.task_id AND c.cost_id IS NOT NULL)
BEGIN
  SELECT RAISE(ABORT, 'SERVICE_TASK_APPROVED');
END;
CREATE TRIGGER IF NOT EXISTS trg_service_task_assignment_frozen_delete BEFORE DELETE ON service_task_assignments
WHEN (EXISTS (SELECT 1 FROM service_task_reviews r WHERE r.task_id = OLD.task_id AND r.decision = 'approved')
    OR EXISTS (SELECT 1 FROM service_commissions c WHERE c.task_id = OLD.task_id AND c.cost_id IS NOT NULL))
  AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.id = OLD.order_id AND o.status = 'cancelled')
BEGIN
  SELECT RAISE(ABORT, 'SERVICE_TASK_APPROVED');
END;
-- Never more than the whole pool in percentages.
CREATE TRIGGER IF NOT EXISTS trg_service_task_assignment_pct_insert AFTER INSERT ON service_task_assignments
WHEN (SELECT COALESCE(SUM(share_value), 0) FROM service_task_assignments WHERE task_id = NEW.task_id AND share_kind = 'pct') > 100
BEGIN
  SELECT RAISE(ABORT, 'SERVICE_TASK_SHARES_OVER_100');
END;
CREATE TRIGGER IF NOT EXISTS trg_service_task_assignment_pct_update AFTER UPDATE ON service_task_assignments
WHEN (SELECT COALESCE(SUM(share_value), 0) FROM service_task_assignments WHERE task_id = NEW.task_id AND share_kind = 'pct') > 100
BEGIN
  SELECT RAISE(ABORT, 'SERVICE_TASK_SHARES_OVER_100');
END;

-- Reviews, reports and evidence are records: never edited; deleted only with a cancelled order (orderDeletion.ts).
CREATE TRIGGER IF NOT EXISTS trg_service_task_review_immutable BEFORE UPDATE ON service_task_reviews
BEGIN
  SELECT RAISE(ABORT, 'SERVICE_TASK_RECORD_IMMUTABLE');
END;
CREATE TRIGGER IF NOT EXISTS trg_service_task_review_delete BEFORE DELETE ON service_task_reviews
WHEN NOT EXISTS (SELECT 1 FROM orders o WHERE o.id = OLD.order_id AND o.status = 'cancelled')
BEGIN
  SELECT RAISE(ABORT, 'SERVICE_TASK_RECORD_IMMUTABLE');
END;
CREATE TRIGGER IF NOT EXISTS trg_service_inspection_report_immutable BEFORE UPDATE ON service_inspection_reports
BEGIN
  SELECT RAISE(ABORT, 'SERVICE_TASK_RECORD_IMMUTABLE');
END;
CREATE TRIGGER IF NOT EXISTS trg_service_inspection_report_delete BEFORE DELETE ON service_inspection_reports
WHEN NOT EXISTS (SELECT 1 FROM orders o WHERE o.id = OLD.order_id AND o.status = 'cancelled')
BEGIN
  SELECT RAISE(ABORT, 'SERVICE_TASK_RECORD_IMMUTABLE');
END;
CREATE TRIGGER IF NOT EXISTS trg_service_inspection_file_immutable BEFORE UPDATE ON service_inspection_files
BEGIN
  SELECT RAISE(ABORT, 'SERVICE_TASK_RECORD_IMMUTABLE');
END;
CREATE TRIGGER IF NOT EXISTS trg_service_inspection_file_delete BEFORE DELETE ON service_inspection_files
WHEN NOT EXISTS (SELECT 1 FROM orders o WHERE o.id = OLD.order_id AND o.status = 'cancelled')
BEGIN
  SELECT RAISE(ABORT, 'SERVICE_TASK_RECORD_IMMUTABLE');
END;

-- A commission is never deleted once it accrued (and only with a cancelled order at all); its identity and its accrual
-- never change.
CREATE TRIGGER IF NOT EXISTS trg_service_commission_delete BEFORE DELETE ON service_commissions
WHEN OLD.cost_id IS NOT NULL OR NOT EXISTS (SELECT 1 FROM orders o WHERE o.id = OLD.order_id AND o.status = 'cancelled')
BEGIN
  SELECT RAISE(ABORT, 'SERVICE_COMMISSION_KEPT');
END;
CREATE TRIGGER IF NOT EXISTS trg_service_commission_identity BEFORE UPDATE ON service_commissions
WHEN NEW.id IS NOT OLD.id OR NEW.task_id IS NOT OLD.task_id OR NEW.staff_id IS NOT OLD.staff_id OR NEW.order_id IS NOT OLD.order_id
  OR (OLD.cost_id IS NOT NULL AND NEW.cost_id IS NOT OLD.cost_id)
BEGIN
  SELECT RAISE(ABORT, 'SERVICE_COMMISSION_IDENTITY');
END;

INSERT OR IGNORE INTO expense_categories (id, slug, name_ar, name_en, name_ckb, sort) VALUES
  ('exp_service_commissions', 'service-commissions', 'عمولات خدمات الموظفين', 'Employee service commissions', 'کۆمیسیۆنی خزمەتگوزاریی کارمەندان', 93);
