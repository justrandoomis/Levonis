-- THE CORRECTIONS DESK AND THE STORED MONTHS — money-fix stage F5 «Nothing changes until you approve it» (owner decisions
-- 2026-12-14; DECISIONS row 402; worker/lib/correctionsDesk.ts, worker/lib/closedBooks.ts).
--
-- NUMBERED 0269 ON PURPOSE: 0268 belongs to stage F4, built beside this one. Wrangler applies files by name.
--
-- 1. finance_corrections  one row per proposed fix of the books. Nothing old is ever edited: a fix is a NEW dated row
--    with its kind, the finding it answers, the order or the person, the amount, the debit and credit accounts, the
--    open month it lands in, the reason and who proposed it. A financial admin or the owner proposes; only the proven
--    owner decides. Approval posts the journal pair (Dr debit_account, Cr credit_account) in the SAME batch as the
--    decision, through the existing journal writer, so the two succeed or fail together.
--      state           'proposed' → 'approved' or 'declined', ONCE. Nothing else on a row ever changes, and no row is
--                      ever deleted: CORRECTION_APPEND_ONLY.
--      effective_month the open month the correction counts in. Approving into a closed month (accounting_periods)
--                      is refused: MONTH_CLOSED.
--      batch_id        the approval batch (finance_correction_batches): its approved_at is the Time Travel restore
--                      point for everything the batch changed.
-- 2. finance_correction_batches  one row per approval batch: when, by whom, how many corrections, the total. Append-only.
-- 3. finance_month_snapshots  a month's figures, stored once and never changed.
--      kind 'baseline'  the headline figures as the screens showed them before the first figure-moving stage (and, on
--                       the row of the month it was taken in, each person's balances). Written once per month.
--      kind 'closed'    the month's figures at its close (headline, each order's own figures, and the dated lines of
--                       older closed months that landed in it). With the owner's freeze switch on, the owner's period
--                       reports read a closed month from here; a later change lands as a dated line in the open month.
--    figures_json holds amounts of the live shop: owner-only rows, never copied into the repository.
-- 4. finance_closed_month_lines  THE DATED LINES: what a closed month's sale moved after its month was stored (a refund,
--    a cancel after delivery, a wage recalculation, a pinned goods cost, an investor settlement, a report deduction),
--    written ONCE, when first found, and never changed. Each line names the sale's closed month (sale_month), the
--    figures it moved (figures) and how much (delta_json); it counts in the open month of its day and is stored with
--    that month when it closes. Its day is the event's own day when that falls after the close in a month still open,
--    otherwise the day it was first found — never a closed month: a line dated in one is refused (MONTH_CLOSED).
--      event_key  '<order id>#<n>': the order's n-th line. Two runs that read the same figures write the same key, so a
--                 change lands exactly once (the second insert does nothing).
--      cases_json the refund cases a refund line accounts for (so the next run knows they are counted).
--    Append-only: CLOSED_LINE_APPEND_ONLY.
-- 5. Failed close-snapshot runs are remembered in admin_settings (ops:finance_close_snapshot_failures), not here.
--
-- New tables, so their append-only triggers ship in the same file: nothing older writes to them. Every reader tolerates
-- their absence. Single-statement trigger bodies; comments use `--` only.

CREATE TABLE IF NOT EXISTS finance_corrections (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('price','fee','benefit','capital','purpose','stock','wallet','settlement','wage','other')),
  finding TEXT NOT NULL DEFAULT '' CHECK (length(finding) <= 40),
  order_id TEXT,
  person_id TEXT,
  amount_iqd INTEGER NOT NULL CHECK (amount_iqd > 0),
  debit_account TEXT NOT NULL REFERENCES accounting_accounts(code),
  credit_account TEXT NOT NULL REFERENCES accounting_accounts(code),
  effective_month TEXT NOT NULL CHECK (effective_month GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 5 AND 500),
  proposed_by TEXT NOT NULL,
  proposed_at TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'proposed' CHECK (state IN ('proposed','approved','declined')),
  decided_by TEXT,
  decided_at TEXT,
  decision_note TEXT NOT NULL DEFAULT '',
  batch_id TEXT,
  journal_entry_id TEXT,
  CHECK (debit_account <> credit_account),
  CHECK ((state = 'proposed') = (decided_by IS NULL)),
  CHECK ((decided_by IS NULL) = (decided_at IS NULL)),
  CHECK (state <> 'approved' OR (batch_id IS NOT NULL AND journal_entry_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_finance_corrections_state ON finance_corrections(state, proposed_at);
CREATE INDEX IF NOT EXISTS idx_finance_corrections_month ON finance_corrections(effective_month, state);

-- The one change a correction ever takes: its decision, once, from 'proposed'. Everything else refuses.
CREATE TRIGGER IF NOT EXISTS finance_corrections_append_only BEFORE UPDATE ON finance_corrections
WHEN OLD.state <> 'proposed' OR NEW.state NOT IN ('approved','declined')
  OR NEW.id IS NOT OLD.id OR NEW.kind IS NOT OLD.kind OR NEW.finding IS NOT OLD.finding OR NEW.order_id IS NOT OLD.order_id
  OR NEW.person_id IS NOT OLD.person_id OR NEW.amount_iqd IS NOT OLD.amount_iqd OR NEW.debit_account IS NOT OLD.debit_account
  OR NEW.credit_account IS NOT OLD.credit_account OR NEW.effective_month IS NOT OLD.effective_month OR NEW.reason IS NOT OLD.reason
  OR NEW.proposed_by IS NOT OLD.proposed_by OR NEW.proposed_at IS NOT OLD.proposed_at
BEGIN SELECT RAISE(ABORT, 'CORRECTION_APPEND_ONLY'); END;
CREATE TRIGGER IF NOT EXISTS finance_corrections_no_delete BEFORE DELETE ON finance_corrections
BEGIN SELECT RAISE(ABORT, 'CORRECTION_APPEND_ONLY'); END;
-- A closed month never changes: no correction is approved into one.
CREATE TRIGGER IF NOT EXISTS finance_corrections_open_month BEFORE UPDATE OF state ON finance_corrections
WHEN NEW.state = 'approved' AND EXISTS (SELECT 1 FROM accounting_periods WHERE month = NEW.effective_month)
BEGIN SELECT RAISE(ABORT, 'MONTH_CLOSED'); END;

CREATE TABLE IF NOT EXISTS finance_correction_batches (
  id TEXT PRIMARY KEY,
  approved_at TEXT NOT NULL,
  approved_by TEXT NOT NULL,
  corrections INTEGER NOT NULL CHECK (corrections > 0),
  amount_iqd INTEGER NOT NULL CHECK (amount_iqd > 0)
);
CREATE TRIGGER IF NOT EXISTS finance_correction_batches_no_update BEFORE UPDATE ON finance_correction_batches
BEGIN SELECT RAISE(ABORT, 'CORRECTION_APPEND_ONLY'); END;
CREATE TRIGGER IF NOT EXISTS finance_correction_batches_no_delete BEFORE DELETE ON finance_correction_batches
BEGIN SELECT RAISE(ABORT, 'CORRECTION_APPEND_ONLY'); END;

CREATE TABLE IF NOT EXISTS finance_month_snapshots (
  id TEXT PRIMARY KEY,
  month TEXT NOT NULL CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
  kind TEXT NOT NULL CHECK (kind IN ('baseline','closed')),
  figures_json TEXT NOT NULL CHECK (json_valid(figures_json)),
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  UNIQUE (month, kind)
);
CREATE TRIGGER IF NOT EXISTS finance_month_snapshots_no_update BEFORE UPDATE ON finance_month_snapshots
BEGIN SELECT RAISE(ABORT, 'SNAPSHOT_APPEND_ONLY'); END;
CREATE TRIGGER IF NOT EXISTS finance_month_snapshots_no_delete BEFORE DELETE ON finance_month_snapshots
BEGIN SELECT RAISE(ABORT, 'SNAPSHOT_APPEND_ONLY'); END;

CREATE TABLE IF NOT EXISTS finance_closed_month_lines (
  id TEXT PRIMARY KEY,
  event_key TEXT NOT NULL UNIQUE,
  order_id TEXT NOT NULL,
  sale_month TEXT NOT NULL CHECK (sale_month GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
  kind TEXT NOT NULL CHECK (kind IN ('refund','cancel','change')),
  day TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  figures TEXT NOT NULL DEFAULT '' CHECK (length(figures) <= 1000),
  delta_json TEXT NOT NULL CHECK (json_valid(delta_json)),
  cases_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(cases_json)),
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  CHECK (substr(day,1,7) > sale_month)
);
CREATE INDEX IF NOT EXISTS idx_finance_closed_month_lines_day ON finance_closed_month_lines(day);
CREATE INDEX IF NOT EXISTS idx_finance_closed_month_lines_order ON finance_closed_month_lines(order_id);
CREATE TRIGGER IF NOT EXISTS finance_closed_month_lines_no_update BEFORE UPDATE ON finance_closed_month_lines
BEGIN SELECT RAISE(ABORT, 'CLOSED_LINE_APPEND_ONLY'); END;
CREATE TRIGGER IF NOT EXISTS finance_closed_month_lines_no_delete BEFORE DELETE ON finance_closed_month_lines
BEGIN SELECT RAISE(ABORT, 'CLOSED_LINE_APPEND_ONLY'); END;
-- A closed month never changes: no line is dated in one.
CREATE TRIGGER IF NOT EXISTS finance_closed_month_lines_open_month BEFORE INSERT ON finance_closed_month_lines
WHEN EXISTS (SELECT 1 FROM accounting_periods WHERE month = substr(NEW.day,1,7))
BEGIN SELECT RAISE(ABORT, 'MONTH_CLOSED'); END;
