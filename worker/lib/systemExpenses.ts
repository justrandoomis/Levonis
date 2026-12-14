/**
 * THE EXPENSES ONLY THE SYSTEM WRITES (money-fix stage F0, DECISIONS row 395; owner D44, 2026-12-13).
 *
 * Five categories are filled by a writer that carries its own rules, never by the hand-entry form:
 *   exp_owner_marketing      the month's promotion on the owner (promotionWrite, adminFinanceWorkspace.ts) — the owner's
 *                            alone, spread over the month's sales; typed by hand it became ordinary overhead shared with
 *                            staff and investors and missing from the promotion page;
 *   exp_service_commissions  staff service commissions (serviceCommissions.ts), each with its staff earnings row;
 *   exp_warranty_claims,
 *   exp_care_claims          a claim's cost (deviceCare.ts), corrected from its claim only;
 *   finance_staff_wages      the default wage-rule category (financeWageCalculation.ts, orderFinance.ts, wageAudit.ts).
 *
 * So POST and PATCH /api/admin/finance/expenses refuse them (400 SYSTEM_CATEGORY), GET /expense-categories marks them
 * `system: true`, and the entry forms leave them out of their lists. The writers are not refused: they never pass through
 * that door, and each now stamps `operating_expenses.source = 'system'` (migration 0264). A database trigger that refuses a
 * system category without that stamp is 0265, one push later, so the Worker still running during this deploy is never refused.
 */

export const SYSTEM_EXPENSE_CATEGORIES = [
  'exp_owner_marketing',
  'exp_service_commissions',
  'exp_warranty_claims',
  'exp_care_claims',
  'finance_staff_wages',
] as const;

export type SystemExpenseCategory = (typeof SYSTEM_EXPENSE_CATEGORIES)[number];

export function isSystemExpenseCategory(id: string | null | undefined): id is SystemExpenseCategory {
  return (SYSTEM_EXPENSE_CATEGORIES as readonly string[]).includes(String(id ?? ''));
}

export const SYSTEM_CATEGORY_MESSAGE =
  'هذه الفئة يكتبها النظام وحده (ترويج الشهر، عمولات الخدمات، المطالبات، الأجور) / This category is written by the system only (monthly promotion, service commissions, claims, wages)';

const sourceColumn = new WeakSet<object>();

/**
 * Does operating_expenses carry `source` yet (migration 0264)? A yes is kept per database handle; a no (an older
 * database) is asked again next time, so the column is used from the first request after it arrives.
 */
export async function expenseSourceInstalled(db: D1Database): Promise<boolean> {
  if (sourceColumn.has(db)) return true;
  const yes = await db
    .prepare("SELECT 1 AS x FROM pragma_table_info('operating_expenses') WHERE name = 'source'")
    .first()
    .then((r) => !!r)
    .catch(() => false);
  if (yes) sourceColumn.add(db);
  return yes;
}

/**
 * The column and the value a system writer adds to its INSERT INTO operating_expenses: always `,source` and `,'system'`.
 * Since 0265 (expense_system_source_insert) an unstamped row in a system category aborts its whole batch — a wage rides
 * the delivery flip — so the stamp no longer waits on the column probe, whose passing error would have dropped it. 0264
 * is applied everywhere this code runs (migrations apply before the Worker). Kept async so the writers' calls stand.
 */
export async function systemSourceSql(_db: D1Database): Promise<{ col: string; val: string }> {
  return { col: ',source', val: ",'system'" };
}
