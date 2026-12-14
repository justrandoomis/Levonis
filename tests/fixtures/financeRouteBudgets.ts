/**
 * WHAT EACH FINANCE READ MAY COST THE DATABASE (money-fix F3, DECISIONS row 400; finding G67).
 *
 * One row per GET route of the finance routers, as the production meter (worker/lib/financeMeter.ts) counts it on the
 * fixed money world (tests/fixtures/financeParityWorld.ts) on a cold isolate: `statements` (a batch counts each of its
 * statements, as D1 bills) and `waves` (sequential waits). tests/financeRouteCeilings.test.ts fails when a route goes over
 * its row, or a GET route has no row. A change that LOWERS a figure lowers the row in the same commit; one that raises it
 * says why in its DECISIONS row first.
 *
 * Measured at money-f3 (F2's people, summary, staff and agreement pages included: tests/financeSpeedParity.test.ts keeps
 * its own cold/warm wave ceilings beside these). Refresh with:
 *   CEILINGS_WRITE=1 node --import tsx --test tests/financeRouteCeilings.test.ts
 * which prints the measured table; paste it here only from a commit whose costs are the reference.
 */
export const FINANCE_ROUTE_BUDGETS: Record<string, { statements: number; waves: number }> = {
  'GET /api/admin/finance-operations/config': { statements: 9, waves: 2 }, // answers 200
  'GET /api/admin/finance-operations/rules': { statements: 3, waves: 3 }, // answers 200
  'GET /api/admin/finance-operations/costs': { statements: 3, waves: 3 }, // answers 200
  'GET /api/admin/finance-operations/payroll': { statements: 26, waves: 9 }, // answers 200
  'GET /api/admin/finance-operations/expenses': { statements: 4, waves: 4 }, // answers 200
  'GET /api/admin/finance-operations/receivables': { statements: 3, waves: 3 }, // answers 200
  'GET /api/admin/finance-operations/journal': { statements: 5, waves: 3 }, // answers 200
  'GET /api/admin/finance-operations/orders/:id/profit': { statements: 6, waves: 4 }, // answers 200
  'GET /api/admin/finance-operations/posting-errors': { statements: 3, waves: 3 }, // answers 200
  'GET /api/admin/finance-operations/report': { statements: 29, waves: 11 }, // answers 200
  'GET /api/admin/finance-workspace/participant-report': { statements: 11, waves: 4 }, // answers 200
  'GET /api/admin/finance-workspace/summary': { statements: 32, waves: 9 }, // answers 200
  'GET /api/admin/finance-workspace/missing-costs': { statements: 36, waves: 10 }, // answers 200
  'GET /api/admin/finance-workspace/orders': { statements: 28, waves: 9 }, // answers 200
  'GET /api/admin/finance-workspace/orders/:id': { statements: 51, waves: 27 }, // answers 200
  'GET /api/admin/finance-workspace/promotions': { statements: 9, waves: 5 }, // answers 200
  'GET /api/admin/finance-workspace/expenses': { statements: 5, waves: 3 }, // answers 200
  // Raised at money-f345 (F4 + F5, DECISIONS rows 401-402): F4's twelve new books checks ride in the same one batch (+12),
  // plus the 2990 statement (+1) and the nightly recompute's summary (a batch of 4); the 2990 statement now reads beside
  // the checks (no wait of its own), the recompute's batch after them (+1 wait: two batches are not interleaved).
  'GET /api/admin/finance-workspace/accounting-checks': { statements: 35, waves: 5 }, // answers 200
  'GET /api/admin/finance-workspace/activity': { statements: 3, waves: 3 }, // answers 200
  // New at money-f345 (F5, DECISIONS row 402): the owner's inbox (the desk's install check, then its two reads beside the
  // delivery marks and the withdrawals), the corrections list, the stored months (switch, snapshots, closed months, the
  // unstored ones and their failures, side by side) and the month bridge — per month one period read (~29 statements,
  // ~7 waits) after one journal read; this world's range is two months, so 58 and 15 (12 months at most a request).
  'GET /api/admin/finance-workspace/inbox': { statements: 8, waves: 4 }, // answers 200
  'GET /api/admin/finance-workspace/corrections': { statements: 4, waves: 4 }, // answers 200
  'GET /api/admin/finance-workspace/books': { statements: 9, waves: 4 }, // answers 200
  'GET /api/admin/finance-workspace/books/bridge': { statements: 58, waves: 15 }, // answers 200
  'GET /api/admin/finance-workspace/delivery-marks': { statements: 4, waves: 4 }, // answers 200
  'GET /api/admin/finance-workspace/export.xlsx': { statements: 32, waves: 9 }, // answers 200
  'GET /api/admin/finance-workspace/statements': { statements: 4, waves: 3 }, // answers 200
  'GET /api/admin/finance-workspace/statements/staff-payments/:id/export.xlsx': { statements: 13, waves: 9 }, // answers 200
  'GET /api/admin/finance-workspace/statements/staff-payments/:id/print': { statements: 13, waves: 9 }, // answers 200
  'GET /api/admin/finance-workspace/statements/withdrawals/:id/export.xlsx': { statements: 3, waves: 3 }, // answers 404
  'GET /api/admin/finance-workspace/statements/withdrawals/:id/print': { statements: 3, waves: 3 }, // answers 404
  'GET /api/admin/finance-workspace/courier': { statements: 11, waves: 6 }, // answers 200
  'GET /api/admin/finance-workspace/courier/remittances/:id': { statements: 5, waves: 5 }, // answers 404
  'GET /api/admin/finance-workspace/print': { statements: 32, waves: 9 }, // answers 200
  'GET /api/admin/finance-workspace/export.csv': { statements: 27, waves: 8 }, // answers 200
  'GET /api/admin/finance-people/staff/:id/history': { statements: 14, waves: 7 }, // answers 200
  'GET /api/admin/finance-people/accounts': { statements: 3, waves: 3 }, // answers 200
  'GET /api/admin/finance-people/staff': { statements: 32, waves: 9 }, // answers 200
  'GET /api/admin/finance-people/staff/:id/reconcile': { statements: 3, waves: 3 }, // answers 404
  'GET /api/admin/finance-people/staff/:id/audits': { statements: 3, waves: 3 }, // answers 200
  'GET /api/admin/finance-people/audit/:run': { statements: 3, waves: 3 }, // answers 404
  'GET /api/admin/finance-people/people': { statements: 55, waves: 12 }, // answers 200
  'GET /api/admin/finance-people/accounts/:id/earnings': { statements: 32, waves: 19 }, // answers 200
  'GET /api/admin/finance-people/withdrawals': { statements: 4, waves: 3 }, // answers 200
  'GET /api/admin/investment-finance/profiles': { statements: 36, waves: 27 }, // answers 200
  'GET /api/admin/investment-finance/profiles/:id': { statements: 3, waves: 3 }, // answers 404
  'GET /api/admin/investment-finance/legacy': { statements: 5, waves: 5 }, // answers 200
  'GET /api/admin/investment-finance/config': { statements: 4, waves: 2 }, // answers 200
  'GET /api/admin/investment-finance/contracts': { statements: 2, waves: 2 }, // answers 200
  'GET /api/admin/investment-finance/contracts/:id': { statements: 25, waves: 7 }, // answers 200
  'GET /api/admin/investment-finance/orders/:id': { statements: 31, waves: 19 }, // answers 200
  'GET /api/admin/investment-finance/lots': { statements: 3, waves: 3 }, // answers 200
  'GET /api/admin/investment-finance/lots/:id': { statements: 5, waves: 4 }, // answers 200
  // New at money-f345 (F5): the financial admins' proposing door, metered like every finance prefix.
  'GET /api/admin/finance-corrections/options': { statements: 2, waves: 2 }, // answers 200
  'GET /api/admin/finance-corrections/mine': { statements: 3, waves: 3 }, // answers 200
  'GET /api/admin/finance/expense-categories': { statements: 3, waves: 3 }, // answers 200
  'GET /api/admin/finance/expenses': { statements: 4, waves: 4 }, // answers 200
  'GET /api/admin/finance/report/summary': { statements: 17, waves: 4 }, // answers 200
  'GET /api/admin/finance/report/products': { statements: 10, waves: 3 }, // answers 200
  'GET /api/admin/finance/report/categories': { statements: 10, waves: 3 }, // answers 200
};
