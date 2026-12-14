-- SYSTEM EXPENSES CARRY THE SYSTEM STAMP — money-fix stage F0, second half (owner D44, 2026-12-13; DECISIONS row 395
-- addendum; worker/lib/systemExpenses.ts).
--
-- 0264 added operating_expenses.source ('manual' default / 'system'), stamped the rows the system writers made before, and
-- every writer of that release (live since 8dda37d7) stamps 'system'. This file is the database half of the rule, one push
-- later on purpose: the Worker still running while it applies already stamps, so it is never refused mid-deploy.
--
-- 1. INSERT: a row in one of the five system categories (exp_owner_marketing, exp_service_commissions,
--    exp_warranty_claims, exp_care_claims, finance_staff_wages) without source = 'system' is refused. The hand-entry form
--    already refuses them (400 SYSTEM_CATEGORY); this catches any other door, a script or a future writer that forgets.
-- 2. UPDATE: a system row cannot lose its stamp, and a row cannot be moved INTO a system category without it.
--    A row filed under a system category by hand before 0264 (still 'manual'; the books check
--    manual_system_category_expenses lists them) may still be voided, restored, edited or moved out: refusing those would
--    lock the owner out of correcting exactly the rows the check asks about.
--
-- The category list is spelled out, as in systemExpenses.ts SYSTEM_EXPENSE_CATEGORIES (tests/financeSwitches.test.ts
-- keeps the two equal). Single-statement trigger bodies only (the live parser refuses compound ones). Comments use `--` only.

-- 0. The 0264 stamp, once more, for any row a system writer made while 0264's own deploy was running (the Worker before
--    it wrote no source). Word for word 0264's block: the four update guards are lifted, the stamp written, and each
--    guard re-created inside this file's one transaction; only rows still 'manual' are touched, so it is idempotent.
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

CREATE TRIGGER IF NOT EXISTS expense_system_source_insert
BEFORE INSERT ON operating_expenses
WHEN NEW.category_id IN ('exp_owner_marketing','exp_service_commissions','exp_warranty_claims','exp_care_claims','finance_staff_wages')
 AND NEW.source <> 'system'
BEGIN SELECT RAISE(ABORT, 'SYSTEM_CATEGORY: this category is written by the system only'); END;

CREATE TRIGGER IF NOT EXISTS expense_system_source_update
BEFORE UPDATE ON operating_expenses
WHEN NEW.category_id IN ('exp_owner_marketing','exp_service_commissions','exp_warranty_claims','exp_care_claims','finance_staff_wages')
 AND NEW.source <> 'system'
 AND (OLD.source = 'system' OR OLD.category_id IS NOT NEW.category_id)
BEGIN SELECT RAISE(ABORT, 'SYSTEM_CATEGORY: this category is written by the system only'); END;
