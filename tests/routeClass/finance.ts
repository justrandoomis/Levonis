/**
 * ROUTE CLASSIFICATION — the finance routers (owner decision 2, step S1; the
 * vocabulary is in ./_types.ts, the test is tests/costRouteClassification.test.ts).
 *
 * Expenses, the profit report, the finance workspace, payroll and withdrawals,
 * compensation rules, journals, period close and investor contracts: COST, the
 * owner's alone. Each router has a door — the rate limit, then
 * `requireCostRead` — on a `use()` line above its first route
 * (tests/costPredicateUsage.test.ts), so every non-owner is refused before an
 * id is read. Investor contract voiding is the owner's act by identity. The
 * lot list of investment-finance stays open: a receiving assistant reads lots,
 * with every cost stripped.
 */
import type { RouteClassFile } from './_types';
import { adminFinanceRoutes } from '../../worker/routes/adminFinance';
import { adminFinanceOperationsRoutes } from '../../worker/routes/adminFinanceOperations';
import { adminFinancePeopleRoutes } from '../../worker/routes/adminFinancePeople';
import { adminFinanceReportRoutes } from '../../worker/routes/adminFinanceReport';
import { adminFinanceWorkspaceRoutes } from '../../worker/routes/adminFinanceWorkspace';
import { adminFinanceCorrectionsRoutes } from '../../worker/routes/adminFinanceCorrections';
import { adminInvestmentFinanceRoutes } from '../../worker/routes/adminInvestmentFinance';
import { adminServiceFundsRoutes } from '../../worker/routes/adminServiceFunds';

export default {
  family: 'finance',
  mounts: [
    {
      prefix: '/api/admin/finance',
      name: 'adminFinanceRoutes',
      router: adminFinanceRoutes,
      routes: {
        'GET /expense-categories': 'cost_read',
        'POST /expense-categories': 'cost_write',
        'PATCH /expense-categories/:id': 'cost_write',
        'GET /expenses': 'cost_read',
        'POST /expenses': 'cost_write',
        'PATCH /expenses/:id': 'cost_write',
        'DELETE /expenses/:id': 'cost_write',
        'POST /expenses/:id/restore': 'cost_write',
      },
    },
    {
      prefix: '/api/admin/finance/report',
      name: 'adminFinanceReportRoutes',
      router: adminFinanceReportRoutes,
      routes: {
        'GET /summary': 'cost_read',
        'GET /products': 'cost_read',
        'GET /categories': 'cost_read',
      },
    },
    {
      prefix: '/api/admin/finance-operations',
      name: 'adminFinanceOperationsRoutes',
      router: adminFinanceOperationsRoutes,
      routes: {
        'GET /config': 'cost_read',
        'POST /staff': 'cost_write',
        'PATCH /staff/:id': 'cost_write',
        'POST /centers': 'cost_write',
        'PATCH /centers/:id': 'cost_write',
        'GET /rules': 'cost_read',
        'POST /rules': 'cost_write',
        'PUT /rules/:id': 'cost_write',
        'GET /costs': 'cost_read',
        'POST /orders/:id/reconcile': 'cost_write',
        'POST /orders/:id/assignment': 'cost_write',
        'POST /costs/:id/approve': 'cost_write',
        'POST /costs/:id/reverse': 'cost_write',
        'GET /payroll': 'cost_read',
        'POST /staff/:id/payments': 'cost_write',
        'POST /staff/:id/advance-settlements': 'cost_write',
        'GET /expenses': 'cost_read',
        'POST /expense-links': 'cost_write',
        'POST /collections': 'cost_write',
        'GET /receivables': 'cost_read',
        'GET /journal': 'cost_read',
        'POST /journal': 'cost_write',
        'POST /journal/:id/reverse': 'cost_write',
        'POST /periods/close': 'cost_write',
        'PUT /permissions': 'cost_write',
        'GET /orders/:id/profit': 'cost_read',
        'GET /posting-errors': 'cost_read',
        'POST /orders/:id/retry-posting': 'cost_write',
        'GET /report': 'cost_read',
      },
    },
    {
      prefix: '/api/admin/finance-workspace',
      name: 'adminFinanceWorkspaceRoutes',
      router: adminFinanceWorkspaceRoutes,
      routes: {
        'GET /participant-report': 'cost_read',
        'GET /summary': 'cost_read',
        'GET /missing-costs': 'cost_read',
        'POST /missing-costs/lines': 'cost_write',
        'GET /accounting-checks': 'cost_read',
        'GET /delivery-marks': 'cost_read',
        'POST /delivery-marks/:id/confirm': 'cost_write',
        // F5 (DECISIONS row 402): «بانتظار موافقتك», the owner's decisions on the corrections desk, the stored months.
        'GET /inbox': 'cost_read',
        'GET /corrections': 'cost_read',
        'POST /corrections/approve': 'cost_write',
        'POST /corrections/:id/decline': 'cost_write',
        'GET /books': 'cost_read',
        'PUT /books/freeze': { cls: 'cost_write', body: { on: false } },
        'POST /books/close-snapshots': 'cost_write',
        'POST /books/baseline': 'cost_write',
        'GET /books/bridge': 'cost_read',
        'GET /activity': 'cost_read',
        'GET /export.xlsx': 'cost_read',
        'GET /print': 'cost_read',
        'GET /statements/staff-payments/:id/export.xlsx': 'cost_read',
        'GET /statements/staff-payments/:id/print': 'cost_read',
        'GET /statements/withdrawals/:id/export.xlsx': 'cost_read',
        'GET /statements/withdrawals/:id/print': 'cost_read',
        'GET /statements': 'cost_read',
        'GET /courier': 'cost_read',
        'GET /courier/remittances/:id': 'cost_read',
        'POST /courier/remittances': 'cost_write',
        'POST /courier/remittances/:id/reconcile': 'cost_write',
        'POST /courier/remittances/:id/undo': 'cost_write',
        'GET /orders': 'cost_read',
        'GET /orders/:id': 'cost_read',
        'POST /orders/:id/adjustments': 'cost_write',
        'GET /promotions': 'cost_read',
        'POST /promotions': 'cost_write',
        'PATCH /promotions/:id': 'cost_write',
        'DELETE /promotions/:id': 'cost_write',
        // Costs → General expenses (redesign step 5, DECISIONS row 317): every entry of the period with where it counts.
        'GET /expenses': 'cost_read',
        'GET /export.csv': 'cost_read',
      },
    },
    {
      // F5 (DECISIONS row 402): a financial admin proposes a correction; an assistant is refused at the guard. The
      // proposer reads only their own rows and the accounts' names: no profit or cost figure.
      prefix: '/api/admin/finance-corrections',
      name: 'adminFinanceCorrectionsRoutes',
      router: adminFinanceCorrectionsRoutes,
      routes: {
        'GET /options': 'money',
        'GET /mine': 'money',
        'POST /': { cls: 'money', body: { kind: 'other', amount_iqd: 1000, debit_account: '1000', credit_account: '3000', reason: 'route sweep correction' } },
      },
    },
    {
      prefix: '/api/admin/finance-people',
      name: 'adminFinancePeopleRoutes',
      router: adminFinancePeopleRoutes,
      routes: {
        'POST /rules/:id/preview': 'cost_write',
        'POST /rules/:id/apply': 'cost_write',
        'GET /staff/:id/history': 'cost_read',
        'GET /accounts': 'cost_read',
        'GET /staff': 'cost_read',
        'POST /staff': 'cost_write',
        'PATCH /staff/:id': 'cost_write',
        'DELETE /staff/:id': 'cost_write',
        'GET /staff/:id/reconcile': 'cost_read',
        'POST /staff/:id/reconcile': 'cost_write',
        'POST /staff/:id/recheck': 'cost_write',
        'POST /staff/:id/settle': 'cost_write',
        // The owner's wage audit (DECISIONS row 379): a dry run, its pages, its report, the owner's decisions.
        'POST /staff/:id/audit': 'cost_write',
        'GET /staff/:id/audits': 'cost_read',
        'POST /audit/:run/continue': 'cost_write',
        'GET /audit/:run': 'cost_read',
        'POST /audit/:run/apply': 'cost_write',
        'GET /people': 'cost_read',
        'GET /accounts/:id/earnings': 'cost_read',
        'GET /withdrawals': 'cost_read',
        'POST /withdrawals/:id/approve': 'cost_write',
        'POST /withdrawals/:id/reject': 'cost_write',
        'POST /withdrawals/:id/pay': 'cost_write',
        'PATCH /costs/:id': 'cost_write',
      },
    },
    {
      prefix: '/api/admin/investment-finance',
      name: 'adminInvestmentFinanceRoutes',
      router: adminInvestmentFinanceRoutes,
      routes: {
        'GET /profiles': 'cost_read',
        'POST /profiles': 'cost_write',
        'GET /profiles/:id': 'cost_read',
        'GET /legacy': 'cost_read',
        'POST /legacy/:id/link': 'cost_write',
        'GET /config': 'cost_read',
        'GET /contracts': 'cost_read',
        'POST /contracts': 'cost_write',
        'POST /contracts/:id/funding': 'cost_write',
        // Voiding a contract is decided by identity (isOwner) inside the handler.
        'POST /contracts/:id/void': { cls: 'owner', refusal: { status: 403, code: 'FORBIDDEN' } },
        'GET /contracts/:id': 'cost_read',
        'GET /orders/:id': 'cost_read',
        // A receiving assistant's lot list: cost stripped, quantities kept (§52).
        'GET /lots': 'op',
        'GET /lots/:id': 'op',
        'POST /lot-cost-adjustments': 'cost_write',
      },
    },
    {
      // «صناديق الخدمات» (0246; DECISIONS row 372): the service funds sub-ledger — owner-only until stage 5's roles.
      prefix: '/api/admin/service-funds',
      name: 'adminServiceFundsRoutes',
      router: adminServiceFundsRoutes,
      routes: {
        'GET /overview': 'cost_read',
        'GET /funds/:id': 'cost_read',
        'GET /transactions': 'cost_read',
        'GET /settings': 'cost_read',
        'POST /funds': 'cost_write',
        'POST /funds/:id/rules': 'cost_write',
        // Stage 2 (0248; DECISIONS row 373): employee commissions, their approvals, payouts and statements.
        'GET /commissions': 'cost_read',
        'GET /commissions/approvals': 'cost_read',
        'POST /commissions/approve': 'cost_write',
        'POST /commissions/payouts': 'cost_write',
        'GET /commissions/statement.xlsx': 'cost_read',
        'GET /commissions/statement/print': 'cost_read',
      },
    },
  ],
} satisfies RouteClassFile;
