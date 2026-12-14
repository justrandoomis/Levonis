-- THE NIGHTLY RECOMPUTE OF EVERY ORDER'S FIGURES (money-fix stage F4 «a nightly check of every figure»,
-- invariant INV-9; DECISIONS row 401).
--
-- A run starts on the 00:00 UTC run of the six-hour cron (03:00 Baghdad) and continues on the quarter-hour
-- ticks from its cursor (an order id) until every order with a delivery has been recomputed read-only
-- (worker/lib/financeRecompute.ts). Each figure the recompute does not agree with is one row of
-- finance_recompute_diffs: what the screens show beside what the raw rows give today.
--
-- New tables only: no existing row, figure or fingerprint changes. IF NOT EXISTS so a second pass is a no-op.
-- No trigger. Comments with two dashes only (the live D1 parser).
--
--   finance_recompute_runs.cursor            the last order id the run has finished ('' before the first)
--   finance_recompute_runs.orders_checked    orders recomputed so far
--   finance_recompute_runs.differences       diff rows that are not 'unchecked'
--   finance_recompute_runs.orders_unchecked  orders the recompute could not decide (a review is needed, or too big)
--   finance_recompute_diffs.figure           owner_net, wage:<cost>, investor_profit|capital|loss:<agreement>:<allocation>,
--                                            or unchecked:<why> with both amounts NULL
--   finance_recompute_diffs.known_stage      the later money-fix stage that fixes a known cause of this difference
--                                            (the screen says «known, fixed in Fn» instead of raising it), or NULL

CREATE TABLE IF NOT EXISTS finance_recompute_runs (
  id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  cursor TEXT NOT NULL DEFAULT '',
  orders_checked INTEGER NOT NULL DEFAULT 0 CHECK (orders_checked >= 0),
  differences INTEGER NOT NULL DEFAULT 0 CHECK (differences >= 0),
  orders_unchecked INTEGER NOT NULL DEFAULT 0 CHECK (orders_unchecked >= 0)
);

CREATE INDEX IF NOT EXISTS idx_finance_recompute_runs_started ON finance_recompute_runs(started_at);

CREATE TABLE IF NOT EXISTS finance_recompute_diffs (
  run_id TEXT NOT NULL REFERENCES finance_recompute_runs(id),
  order_id TEXT NOT NULL,
  figure TEXT NOT NULL,
  shown_iqd INTEGER,
  recomputed_iqd INTEGER,
  known_stage TEXT,
  PRIMARY KEY (run_id, order_id, figure)
);
