-- FINANCE LOOKUP INDEXES (money-fix stage F2, finding G64; DECISIONS row 397).
--
-- Six lookups the finance pages run inside correlated subqueries had no index, so every evaluation
-- scanned the whole table (EXPLAIN QUERY PLAN showed SCAN on each):
--
--   finance_payment_allocations(cost_id)    what of a wage was paid (staff balances, payouts)
--   finance_collections(expense_id)         "is this expense a courier fee?" in every general-expense test
--   finance_expense_links(order_id)         an order's linked expenses (profit basis, fingerprints)
--   price_protection_claims(order_id)       the report's credited price protection per order
--   finance_investor_earnings(user_id)      a person's investor sources («أرباحي», «الأشخاص», payouts)
--   trade_in_credit_reissues(return_case_id) a returned sale's trade-in credit given back
--
-- Indexes only: no row, no figure and no stored fingerprint changes. IF NOT EXISTS, so a stage that
-- adds the same index under the same name first (the money-fix plan's guard rails) is not repeated.
-- None of these is in an earlier migration, nor in the parked 0253 journal-lookup indexes.
-- finance_collections(expense_id) is partial: almost every collection has no expense, and an
-- equality lookup implies expense_id IS NOT NULL, so SQLite uses it for `c.expense_id=e.id`.
-- No PRAGMA optimize: the stage review left it out of this migration.

CREATE INDEX IF NOT EXISTS idx_payment_allocations_cost ON finance_payment_allocations(cost_id);
CREATE INDEX IF NOT EXISTS idx_finance_collections_expense ON finance_collections(expense_id) WHERE expense_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_expense_links_order ON finance_expense_links(order_id);
CREATE INDEX IF NOT EXISTS idx_price_protection_order ON price_protection_claims(order_id);
CREATE INDEX IF NOT EXISTS idx_finance_investor_earnings_user ON finance_investor_earnings(user_id);
CREATE INDEX IF NOT EXISTS idx_trade_in_credit_reissues_case ON trade_in_credit_reissues(return_case_id);
