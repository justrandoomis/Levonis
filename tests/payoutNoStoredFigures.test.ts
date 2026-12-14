/**
 * INV-17: PAYOUT, WITHDRAWAL AND FENCE CODE NEVER READ STORED FIGURES OR CACHES (money-fix plan; the static test starts
 * at stage F3, DECISIONS row 400).
 *
 * What a person may withdraw, what a withdrawal pays and the fence that refuses a payout when its sources moved are
 * computed from the source rows every time (financeParticipants.ts). Later stages add stored figures — a per-order figures
 * table (`finance_order_figures`, stage F23) — and the money pages may be cached; neither may ever decide a payout. This
 * test walks every module the payout paths import, transitively, and fails if one of them:
 *
 *   - names the stored figures table (`finance_order_figures`) or a module that reads it (`financeOrderFigures`);
 *   - reaches the edge cache (`caches.default`, `caches.open`) or the finance meter's per-request store;
 *   - is the finance meter itself (worker/lib/financeMeter.ts counts; it is never something a payout reads).
 *
 * The paths: the withdrawal request (POST /api/finance-earnings/withdrawals), its approval, rejection and cancellation,
 * its payment (POST /api/admin/finance-people/withdrawals/:id/pay), `sourceSetFence` (financeParticipants.ts and
 * investorSurplus.ts) and the direct staff payment (POST /api/admin/finance-operations/staff/:id/payments: the budget,
 * the advance settlement and the commit). The route files are checked to call exactly these entry points.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { ROOT } from './fixtures/d1';

/** The modules the payout paths enter by. */
const ENTRIES = ['worker/lib/financeParticipants.ts', 'worker/lib/investorSurplus.ts', 'worker/lib/payrollAdvance.ts', 'worker/lib/staffSettledSql.ts'];
const FORBIDDEN_TEXT: Array<[RegExp, string]> = [
  [/\bfinance_order_figures\b/, 'the stored figures table'],
  [/\bfinanceOrderFigures\b/, 'the stored figures reader'],
  [/\bcaches\s*\.\s*(default|open)\b/, 'the edge cache'],
  [/\bAsyncLocalStorage\b/, 'a request-scoped store'],
];
const FORBIDDEN_MODULES = new Set(['worker/lib/financeMeter.ts']);

/** Strips comments, so a sentence that names a forbidden thing to forbid it is not a use of it. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

/** A relative import's file, as the bundler resolves it ('./x' → x.ts, x/index.ts). */
function resolveImport(from: string, spec: string): string | null {
  const base = resolve(dirname(join(ROOT, from)), spec);
  for (const candidate of [base, `${base}.ts`, join(base, 'index.ts')]) if (existsSync(candidate) && candidate.endsWith('.ts')) return relative(ROOT, candidate).replace(/\\/g, '/');
  return null;
}

/** Every module reachable from `entries` by relative imports (type-only imports included: a cheap over-approximation). */
function closure(entries: string[]): Set<string> {
  const seen = new Set<string>(), queue = [...entries];
  while (queue.length) {
    const file = queue.shift()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = readFileSync(join(ROOT, file), 'utf8');
    for (const m of text.matchAll(/(?:import|export)\s[^'"]*?from\s*['"](\.{1,2}\/[^'"]+)['"]|import\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)) {
      const target = resolveImport(file, m[1] ?? m[2]);
      if (target && !seen.has(target)) queue.push(target);
    }
  }
  return seen;
}

test('INV-17: the payout, withdrawal and fence code reaches no stored figures, no cache and no meter', () => {
  const reached = closure(ENTRIES);
  assert.ok(reached.size > 5, `the walk follows the imports (${reached.size} modules)`);
  const found: string[] = [];
  for (const file of reached) {
    if (FORBIDDEN_MODULES.has(file)) found.push(`${file} is imported`);
    const text = code(readFileSync(join(ROOT, file), 'utf8'));
    for (const [pattern, what] of FORBIDDEN_TEXT) if (pattern.test(text)) found.push(`${file} reaches ${what}`);
  }
  assert.deepEqual(found, [], 'the payout paths compute from source rows only');
});

test('INV-17: the routes pay through those modules — request, approve/reject/cancel, pay, staff payment', () => {
  const people = readFileSync(join(ROOT, 'worker/routes/adminFinancePeople.ts'), 'utf8');
  const earnings = readFileSync(join(ROOT, 'worker/routes/financeEarnings.ts'), 'utf8');
  const operations = readFileSync(join(ROOT, 'worker/routes/adminFinanceOperations.ts'), 'utf8');
  assert.match(earnings, /import \{[^}]*\brequestWithdrawal\b[^}]*\} from '\.\.\/lib\/financeParticipants'/);
  assert.match(earnings, /import \{[^}]*\bchangeWithdrawalState\b[^}]*\} from '\.\.\/lib\/financeParticipants'/);
  assert.match(people, /import \{[^}]*\bpayWithdrawal\b[^}]*\} from '\.\.\/lib\/financeParticipants'/);
  assert.match(people, /import \{[^}]*\bchangeWithdrawalState\b[^}]*\} from '\.\.\/lib\/financeParticipants'/);
  assert.match(operations, /import \{[^}]*\bstaffPaymentBudget\b[^}]*\} from '\.\.\/lib\/financeParticipants'/);
  assert.match(operations, /import \{[^}]*\bcommitParticipantStatements\b[^}]*\} from '\.\.\/lib\/financeParticipants'/);
  assert.match(operations, /import \{ settleAdvance \} from '\.\.\/lib\/payrollAdvance'/);
  // The staff payment handler itself reads no cache and no stored figures either.
  const start = operations.indexOf("adminFinanceOperationsRoutes.post('/staff/:id/payments'"), end = operations.indexOf('adminFinanceOperationsRoutes.', start + 10);
  assert.ok(start > 0 && end > start, 'the staff payment handler is found');
  const handler = code(operations.slice(start, end));
  for (const [pattern, what] of FORBIDDEN_TEXT) assert.doesNotMatch(handler, pattern, `the staff payment handler reaches ${what}`);
  // sourceSetFence is where both modules define it.
  for (const file of ['worker/lib/financeParticipants.ts', 'worker/lib/investorSurplus.ts']) assert.match(readFileSync(join(ROOT, file), 'utf8'), /sourceSetFence/, file);
});

test('INV-17: the walk catches a forbidden reach (the check is not vacuous)', () => {
  assert.ok(FORBIDDEN_TEXT.some(([p]) => p.test(code('const r = await caches.default.match(req);'))));
  assert.ok(FORBIDDEN_TEXT.some(([p]) => p.test(code("db.prepare('SELECT owner_net_iqd FROM finance_order_figures WHERE order_id=?')"))));
  assert.ok(!FORBIDDEN_TEXT.some(([p]) => p.test(code('// never caches.default here'))), 'a comment is not a use');
  // The meter module is reachable from the routes' door, never from the payout modules.
  assert.ok(closure(['worker/lib/financeMeter.ts']).has('worker/lib/financeMeter.ts'));
});
