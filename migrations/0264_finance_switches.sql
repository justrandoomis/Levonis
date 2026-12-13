-- FINANCE SAFETY SWITCHES — money-fix stage F0 (owner, 2026-12-13: recommended D44 «books safeguards» accepted;
-- DECISIONS row 395; worker/lib/systemExpenses.ts, worker/lib/bnpl.ts BNPL_BOOKS_READY).
--
-- NUMBERED 0264 ON PURPOSE: 0251-0256 and 0261-0262 belong to work that is written and not yet pushed. Wrangler applies
-- files by name, so a gap costs nothing.
--
-- 1. operating_expenses.source   who wrote the row: 'manual' (the hand-entry form, and every row the old Worker writes during
--    this deploy — the default) or 'system' (a writer with its own rules: the month's promotion, an order's wage or cost,
--    a staff service commission, a collection's or courier transfer's fee, a claim's cost). The rows those writers made
--    before are found by the source row that holds each one and stamped 'system' here. Nothing refuses a row by its source
--    yet: the trigger that refuses a system category without source = 'system' is 0265, one push later, after every writer
--    of this release stamps it (the old Worker would otherwise be refused mid-deploy).
--
--    The stamp has to pass four guards that refuse ANY update of such a row (0162 expense_closed_update and
--    expense_generated_update, 0163 finance_promotion_expense_guard, 0233 courier_fee_expense_update). Each is dropped,
--    the stamp written, and each re-created word for word, inside this file's one transaction: no write can land between.
--    The stamp touches only rows still 'manual', so a re-run changes nothing and fires no trigger.
--
-- 2. One ENABLED promotion per month (G93, INV-16): promotionWrite already fences it and the live table holds no duplicate;
--    the database now refuses a second one too. A disabled promotion is free to share its month.
--
-- 3. Pay later OFF (gap-bnpl-unpaid-treated-as-collected-6, INV-15; DECISIONS row 10 says it stays disabled until the
--    owner sets its rules, and no pay-later order exists). 0066 seeded the stored policy with enabled:true; it is turned
--    off here, every other field kept. The code default is false too, and the admin PUT refuses true (BNPL_BOOKS_MISSING)
--    until the BNPL books exist. Existing pay-later rows (none today) keep repaying and sweeping: only a new checkout reads it.
--
-- Comments use `--` only.

ALTER TABLE operating_expenses ADD COLUMN source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'system'));

DROP TRIGGER IF EXISTS expense_closed_update;
DROP TRIGGER IF EXISTS expense_generated_update;
DROP TRIGGER IF EXISTS finance_promotion_expense_guard;
DROP TRIGGER IF EXISTS courier_fee_expense_update;

UPDATE operating_expenses SET source = 'system'
 WHERE source <> 'system'
   AND (id IN (SELECT expense_id FROM finance_monthly_promotions)
     OR id IN (SELECT expense_id FROM finance_order_costs WHERE expense_id IS NOT NULL)
     OR id IN (SELECT expense_id FROM finance_collections WHERE expense_id IS NOT NULL)
     OR id IN (SELECT expense_id FROM courier_remittance_fees WHERE expense_id IS NOT NULL)
     OR id IN (SELECT expense_id FROM courier_remittance_undone WHERE expense_id IS NOT NULL)
     OR id IN (SELECT expense_id FROM service_claim_costs));

CREATE TRIGGER IF NOT EXISTS expense_closed_update BEFORE UPDATE ON operating_expenses WHEN EXISTS(SELECT 1 FROM accounting_periods WHERE month IN (substr(NEW.expense_day,1,7),substr(OLD.expense_day,1,7))) BEGIN SELECT RAISE(ABORT,'Accounting period closed'); END;
CREATE TRIGGER IF NOT EXISTS expense_generated_update BEFORE UPDATE ON operating_expenses WHEN EXISTS(SELECT 1 FROM finance_order_costs WHERE expense_id=OLD.id) OR EXISTS(SELECT 1 FROM finance_collections WHERE expense_id=OLD.id) BEGIN SELECT RAISE(ABORT,'Correct the source operation'); END;
CREATE TRIGGER IF NOT EXISTS finance_promotion_expense_guard BEFORE UPDATE ON operating_expenses
 WHEN EXISTS(SELECT 1 FROM finance_monthly_promotions WHERE expense_id=OLD.id)
 AND NOT EXISTS(SELECT 1 FROM ops_guards WHERE id='promotion-write:'||OLD.id)
 BEGIN SELECT RAISE(ABORT,'Correct the monthly promotion source'); END;
CREATE TRIGGER IF NOT EXISTS courier_fee_expense_update
BEFORE UPDATE ON operating_expenses
WHEN EXISTS (SELECT 1 FROM courier_remittance_fees f WHERE f.expense_id = OLD.id)
  OR EXISTS (SELECT 1 FROM courier_remittance_undone u WHERE u.expense_id = OLD.id)
BEGIN SELECT RAISE(ABORT, 'Correct the source operation'); END;

CREATE UNIQUE INDEX IF NOT EXISTS uq_monthly_promotion_enabled ON finance_monthly_promotions(month) WHERE enabled = 1;

UPDATE admin_settings SET value = json_set(value, '$.enabled', json('false'))
 WHERE key = 'bnplPolicy' AND json_valid(value);
