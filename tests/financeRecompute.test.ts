/**
 * THE NIGHTLY RECOMPUTE OF EVERY ORDER'S FIGURES (money-fix F4, DECISIONS row 401; worker/lib/financeRecompute.ts).
 *
 * - A night on a clean world finds nothing: every order with a delivery is recomputed, the run finishes, no difference.
 * - It resumes from its cursor: a small share a tick takes several ticks, each within its share (the statements counted
 *   at the binding), and ends exactly where one big tick ends.
 * - A planted mismatch — a stored wage edited by hand — is reported against its order, and the books check
 *   `nightly_recompute_mismatch` names that order.
 * - An order that cannot fit even a whole share is written down as unchecked, so the run always moves; a share too small
 *   for an order otherwise waits for the next tick without moving the cursor.
 * - Starting is idempotent while a run is open; the 00:00 UTC six-hour tick opens the night's run after the exchange
 *   rates, within what they left, and the quarter-hour tick carries it on.
 *
 * Every figure is invented. Run: node --import tsx --test tests/financeRecompute.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { all, asD1, freshDb, json, post, row, stubApp } from './fixtures/app';
import { continueStaffReconciliation } from '../worker/lib/financeStaffAccrual';
import { runOrderFinancialEffects } from '../worker/lib/orderFinance';
import { adminFinanceOperationsRoutes } from '../worker/routes/adminFinanceOperations';
import { adminFinanceWorkspaceRoutes } from '../worker/routes/adminFinanceWorkspace';
import { adminInvestmentFinanceRoutes } from '../worker/routes/adminInvestmentFinance';
import { syncInvestorOrder } from '../worker/lib/investorFinance';
import { baghdadDay, journalPlan } from '../worker/lib/operations';
import { continueNightlyRecompute, readRecomputeSummary, startNightlyRecompute, wageContext, RECOMPUTE_WRITE_RESERVE } from '../worker/lib/financeRecompute';
import { runFinanceChecks } from '../worker/lib/financeChecks';
import { FINANCE_RECOMPUTE_TICK_BUDGET, QUARTER_HOUR_TICK_LIMIT, quarterHourRecomputeBudget, sixHourRecomputeBudget } from '../worker/lib/quarterHourBudget';
import { FX_INVOCATION_STATEMENT_BUDGET } from '../worker/lib/fx/budget';
import type { Env } from '../worker/lib/types';

type Raw = ReturnType<typeof freshDb>;

/**
 * A D1 binding that counts every statement it is sent — a query, or each statement of a batch — as Cloudflare does.
 * The recompute's own scoped view sits on top of it, so what is counted here is everything the step sent.
 */
function counted(db: D1Database) {
  let n = 0;
  const real = new WeakMap<object, D1PreparedStatement>();
  const wrap = (s: D1PreparedStatement): D1PreparedStatement => {
    const p = new Proxy(s, {
      get(target, prop) {
        if (prop === 'bind') return (...v: unknown[]) => wrap(target.bind(...v));
        if (prop === 'run' || prop === 'all' || prop === 'first' || prop === 'raw') {
          const f = (target as unknown as Record<string, (...a: unknown[]) => unknown>)[prop as string];
          return (...a: unknown[]) => { n++; return f.apply(target, a); };
        }
        const v = (target as unknown as Record<PropertyKey, unknown>)[prop];
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
    real.set(p as unknown as object, s);
    return p;
  };
  const view = new Proxy(db, {
    get(target, prop) {
      if (prop === 'prepare') return (sql: string) => wrap(target.prepare(sql));
      if (prop === 'batch') return (list: D1PreparedStatement[]) => { n += list.length; return target.batch(list.map((s) => real.get(s as unknown as object) ?? s)); };
      const v = (target as unknown as Record<PropertyKey, unknown>)[prop];
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
  return { db: view, get n() { return n; } };
}

/** Hussein on the wage timeline (a start date), 2,500 an order, and `orders` orders delivered through the delivery hook. */
async function world(orders: number) {
  const raw = freshDb(), db = asD1(raw), env = { DB: db } as Env;
  raw.exec(`INSERT INTO users(id,email,name,role,admin_scope) VALUES
      ('boss','boss@x.co','Owner','admin','full'),('hussein','hussein@x.co','Hussein','admin','assistant'),('buyer','buyer@x.co','Buyer','customer',NULL);
    UPDATE finance_staff SET user_id='hussein',start_work_date='2026-09-01' WHERE id='staff_hussein';
    INSERT INTO products(id,name,slug,price_iqd,product_cost_iqd) VALUES ('p','Printer','recompute-printer',50000,20000);`);
  const boss = stubApp(db, { id: 'boss', email: 'boss@x.co', role: 'admin', admin_scope: 'full' }, (a) => {
    a.route('/operations', adminFinanceOperationsRoutes);
    a.route('/workspace', adminFinanceWorkspaceRoutes);
  });
  const rule = await post(boss, '/operations/rules', { staff_id: 'staff_hussein', milestone: 'delivered', basis: 'order', amount: 2500, group_key: 'replies' });
  assert.equal(rule.status, 200, JSON.stringify(await json(rule)));
  for (let i = 0; i < 20; i++) {
    const job = await continueStaffReconciliation(env, 'staff_hussein');
    assert.notEqual(job?.state, 'failed', JSON.stringify(job));
    if (job?.state === 'complete') break;
  }
  const ids: string[] = [];
  for (let i = 1; i <= orders; i++) {
    const id = `ORD-RC${String(i).padStart(8, '0')}`;
    raw.prepare(`INSERT INTO orders(id,user_id,status,address_snapshot,delivery_method_id,delivery_method_snapshot,payment_method_id,
        subtotal_iqd,exchange_rate,total_iqd,due_on_delivery_iqd,created_at,delivered_at)
      VALUES (?,'buyer','delivered','{}','standard','{}','cash',50000,1500,50000,50000,'2026-10-01T10:00:00.000Z','2026-10-16T10:00:00.000Z')`).run(id);
    raw.prepare(`INSERT INTO order_items(id,order_id,product_id,name_snapshot,qty,unit_price_iqd,line_total_iqd,cost_iqd,cost_basis)
      VALUES (?,?,'p','Printer',1,50000,50000,20000,'snapshot')`).run(`line:${id}`, id);
    await runOrderFinancialEffects(env, id, 'delivered');
    ids.push(id);
  }
  // An order with no delivery is not the night's.
  raw.prepare(`INSERT INTO orders(id,user_id,status,address_snapshot,delivery_method_id,delivery_method_snapshot,payment_method_id,
      subtotal_iqd,exchange_rate,total_iqd,due_on_delivery_iqd,created_at) VALUES ('ORD-RCZZZZZZZZ','buyer','processing','{}','standard','{}','cash',1,1500,1,1,'2026-10-01T10:00:00.000Z')`).run();
  const wages = all<{ id: string; order_id: string; amount_iqd: number }>(raw, "SELECT id,order_id,amount_iqd FROM finance_order_costs WHERE staff_id='staff_hussein' ORDER BY order_id");
  assert.equal(wages.length, orders, 'each order carries its wage');
  assert.ok(wages.every((w) => w.amount_iqd === 2500));
  return { raw, db, env, boss, ids, wages };
}

const run = (raw: Raw) => row<{ id: string; cursor: string; orders_checked: number; differences: number; orders_unchecked: number; finished_at: string | null }>(raw,
  'SELECT * FROM finance_recompute_runs ORDER BY started_at DESC LIMIT 1');
const diffs = (raw: Raw) => all<{ order_id: string; figure: string; shown_iqd: number | null; recomputed_iqd: number | null; known_stage: string | null }>(raw,
  'SELECT order_id,figure,shown_iqd,recomputed_iqd,known_stage FROM finance_recompute_diffs ORDER BY order_id,figure');

/** Ticks of `budget` statements until the run finishes; each tick's statements as counted at the binding. */
async function ticks(db: D1Database, budget: number, fullShare = true) {
  const spent: number[] = [];
  for (let i = 0; i < 60; i++) {
    const c = counted(db);
    const r = await continueNightlyRecompute({ DB: c.db }, { budget, fullShare, now: new Date('2026-11-12T01:00:00.000Z') });
    spent.push(c.n);
    assert.equal(r.statements, c.n, 'the step counts what it sends');
    if (r.done || r.run_id === null) return spent;
  }
  assert.fail('the run did not finish');
}

test('a clean night: every delivered order recomputed, the run finished, nothing different', async () => {
  const w = await world(3);
  assert.equal(await startNightlyRecompute(w.db, new Date('2026-11-12T00:00:00.000Z')), 'started');
  const spent = await ticks(w.db, FINANCE_RECOMPUTE_TICK_BUDGET);
  const r = run(w.raw)!;
  assert.ok(r.finished_at, 'finished');
  assert.deepEqual([r.orders_checked, r.differences, r.orders_unchecked], [3, 0, 0]);
  assert.equal(r.cursor, w.ids[2], 'the cursor at the last delivered order');
  assert.deepEqual(diffs(w.raw), []);
  assert.ok(spent.every((n) => n <= FINANCE_RECOMPUTE_TICK_BUDGET), `within its share: ${spent}`);
  // Once finished, a tick reads that no run is open, and nothing more.
  const c = counted(w.db);
  assert.equal((await continueNightlyRecompute({ DB: c.db }, { budget: FINANCE_RECOMPUTE_TICK_BUDGET })).run_id, null);
  assert.equal(c.n, 1);
  const checks = await runFinanceChecks(w.db);
  assert.equal(checks.checks.find((x) => x.key === 'nightly_recompute_mismatch')!.count, 0);
});

test('it resumes from its cursor: a small share takes several ticks, each within it, and ends where one big tick ends', async () => {
  const small = await world(6), big = await world(6);
  await startNightlyRecompute(small.db, new Date('2026-11-12T00:00:00.000Z'));
  await startNightlyRecompute(big.db, new Date('2026-11-12T00:00:00.000Z'));
  // Measure one order's cost, then give a share that fits about two.
  const one = counted(big.db);
  const bigTick = await continueNightlyRecompute({ DB: one.db }, { budget: QUARTER_HOUR_TICK_LIMIT, now: new Date('2026-11-12T01:00:00.000Z') });
  assert.equal(bigTick.done, true, 'one big tick finishes the run');
  const share = Math.ceil(one.n / 3);
  const cursors: string[] = [];
  const spent: number[] = [];
  for (let i = 0; i < 60; i++) {
    const c = counted(small.db);
    const r = await continueNightlyRecompute({ DB: c.db }, { budget: share, fullShare: true, now: new Date('2026-11-12T01:00:00.000Z') });
    spent.push(c.n);
    cursors.push(run(small.raw)!.cursor);
    if (r.done) break;
  }
  assert.ok(spent.length >= 3, `several ticks (${spent.length}) for a share of ${share}`);
  assert.ok(spent.every((n) => n <= share), `every tick within its ${share}: ${spent}`);
  assert.deepEqual([...cursors].sort(), cursors, 'the cursor only moves forward');
  const a = run(small.raw)!, b = run(big.raw)!;
  assert.deepEqual([a.cursor, a.orders_checked, a.differences, a.orders_unchecked, !!a.finished_at], [b.cursor, b.orders_checked, b.differences, b.orders_unchecked, true]);
  assert.equal(a.orders_checked, 6, 'no order counted twice or skipped');
});

test('a planted mismatch — a stored wage edited by hand — is reported against its order, and the books check names it', async () => {
  const w = await world(3);
  const edited = w.wages[1];
  w.raw.prepare('UPDATE finance_order_costs SET amount_iqd=3700 WHERE id=?').run(edited.id);
  await startNightlyRecompute(w.db, new Date('2026-11-12T00:00:00.000Z'));
  await ticks(w.db, 120);
  assert.deepEqual(diffs(w.raw), [{ order_id: edited.order_id, figure: `wage:${edited.id}`, shown_iqd: 3700, recomputed_iqd: 2500, known_stage: null }]);
  assert.deepEqual([run(w.raw)!.differences, run(w.raw)!.orders_checked], [1, 3]);
  const check = (await runFinanceChecks(w.db)).checks.find((x) => x.key === 'nightly_recompute_mismatch')!;
  assert.deepEqual([check.count, check.amount_iqd, check.sample], [1, 1200, [edited.order_id]]);
  // The accounting page's answer carries the night beside the checks.
  const summary = await readRecomputeSummary(w.db);
  assert.equal(summary!.finished!.differences, 1);
  assert.deepEqual(summary!.diffs.map((d) => d.figure), [`wage:${edited.id}`]);
  const page = await json(await w.boss.request('/workspace/accounting-checks')) as { recompute: { diffs: unknown[] } | null; settlement_2990: unknown };
  assert.equal(page.recompute!.diffs.length, 1);
  // A wage row that disappeared is a planned wage with no row.
  w.raw.exec('PRAGMA foreign_keys=OFF');
  w.raw.prepare('DELETE FROM finance_order_costs WHERE id=?').run(w.wages[2].id);
  w.raw.exec('PRAGMA foreign_keys=ON');
  await startNightlyRecompute(w.db, new Date('2026-11-13T00:00:00.000Z'));
  await ticks(w.db, 120);
  const night2 = diffs(w.raw).filter((d) => d.order_id === w.wages[2].order_id);
  assert.equal(night2.length, 1);
  assert.match(night2[0].figure, /^wage:new:staff_hussein:/);
  assert.deepEqual([night2[0].shown_iqd, night2[0].recomputed_iqd], [0, 2500]);
});

test('two continuations from the same cursor (the six-hour and quarter-hour ticks at 00:00): the later write is dropped whole, differences included', async () => {
  const w = await world(3);
  // The third order's stored wage edited: a continuation that reaches it finds a difference.
  const edited = w.wages[2];
  w.raw.prepare('UPDATE finance_order_costs SET amount_iqd=3700 WHERE id=?').run(edited.id);
  await startNightlyRecompute(w.db, new Date('2026-11-12T00:00:00.000Z'));
  // One continuation reaches only the first order; the other all three but writes later (its batch held back), as when
  // both ticks read the same cursor at 00:00.
  const probe = counted(w.db);
  await wageContext(probe.db);
  const oneOrder = 1 + probe.n + 1 + 30 + RECOMPUTE_WRITE_RESERVE;
  const late = new Proxy(w.db, {
    get(target, prop) {
      if (prop === 'batch') return async (list: D1PreparedStatement[]) => { await new Promise((r) => setTimeout(r, 50)); return target.batch(list); };
      const v = (target as unknown as Record<PropertyKey, unknown>)[prop];
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
  const [first, second] = await Promise.all([
    continueNightlyRecompute({ DB: w.db }, { budget: oneOrder, fullShare: true }),
    continueNightlyRecompute({ DB: late }, { budget: QUARTER_HOUR_TICK_LIMIT, fullShare: true }),
  ]);
  assert.equal(first.orders, 1, 'the first wrote its one order');
  assert.deepEqual([second.orders, second.done, second.diffs], [0, false, 0], 'the second found the cursor moved and wrote nothing');
  assert.equal(run(w.raw)!.cursor, w.ids[0]);
  assert.deepEqual(diffs(w.raw), [], 'no difference past the cursor');
  // The wage put right before the run reaches it again: the night ends with nothing to report.
  w.raw.prepare('UPDATE finance_order_costs SET amount_iqd=2500 WHERE id=?').run(edited.id);
  await ticks(w.db, FINANCE_RECOMPUTE_TICK_BUDGET);
  assert.deepEqual([run(w.raw)!.orders_checked, run(w.raw)!.differences, !!run(w.raw)!.finished_at], [3, 0, true]);
  assert.deepEqual(diffs(w.raw), []);
});

test('an order that never fits a whole share is written down as unchecked; a cut-short share waits without moving', async () => {
  const w = await world(2);
  await startNightlyRecompute(w.db, new Date('2026-11-12T00:00:00.000Z'));
  // Room for the run's read, the rule versions, one page of ids, one statement of an order and the write — not a whole order.
  const context = counted(w.db);
  await wageContext(context.db);
  const tiny = 1 + context.n + 1 + 1 + RECOMPUTE_WRITE_RESERVE;
  // Not the step's whole share: nothing is written, the cursor stays.
  const c = counted(w.db);
  const waited = await continueNightlyRecompute({ DB: c.db }, { budget: tiny, fullShare: false });
  assert.deepEqual([waited.orders, waited.done], [0, false]);
  assert.ok(c.n <= tiny);
  assert.equal(run(w.raw)!.cursor, '');
  // Its whole share: the order is set aside as too big, and the run moves on.
  const spent = await ticks(w.db, tiny);
  assert.ok(spent.every((n) => n <= tiny), `${spent}`);
  const r = run(w.raw)!;
  assert.ok(r.finished_at);
  assert.deepEqual([r.orders_checked, r.differences, r.orders_unchecked], [2, 0, 2]);
  assert.deepEqual(diffs(w.raw).map((d) => d.figure), ['unchecked:too_big', 'unchecked:too_big']);
  // Unchecked orders are not differences: the books check stays quiet, the page says how many to review.
  assert.equal((await runFinanceChecks(w.db)).checks.find((x) => x.key === 'nightly_recompute_mismatch')!.count, 0);
});

test('starting: one run a night, an open run continued not restarted, the oldest runs pruned', async () => {
  const w = await world(1);
  assert.equal(await startNightlyRecompute(w.db, new Date('2026-11-12T00:00:00.000Z')), 'started');
  assert.equal(await startNightlyRecompute(w.db, new Date('2026-11-13T00:00:00.000Z')), 'running', 'an open run is continued');
  assert.equal(all(w.raw, 'SELECT id FROM finance_recompute_runs').length, 1);
  await ticks(w.db, 200);
  for (let d = 13; d <= 30; d++) {
    await startNightlyRecompute(w.db, new Date(`2026-11-${d}T00:00:00.000Z`));
    await ticks(w.db, 200);
  }
  assert.equal(all(w.raw, 'SELECT id FROM finance_recompute_runs').length, 14, 'two weeks of nights kept');
  assert.equal(all(w.raw, "SELECT 1 FROM finance_recompute_diffs WHERE run_id NOT IN (SELECT id FROM finance_recompute_runs)").length, 0);
  // A database without migration 0268: nothing, and no error.
  w.raw.exec('DROP TABLE finance_recompute_diffs; DROP TABLE finance_recompute_runs;');
  assert.equal(await startNightlyRecompute(w.db), 'absent');
  assert.equal((await continueNightlyRecompute(w.env, { budget: 300 })).run_id, null);
  assert.equal(await readRecomputeSummary(w.db), null);
});

test('the shares: the quarter-hour step gets its own 300 cut to what the tick left; the six-hour one what the exchange rates left', () => {
  assert.equal(quarterHourRecomputeBudget(0), FINANCE_RECOMPUTE_TICK_BUDGET);
  assert.equal(quarterHourRecomputeBudget(QUARTER_HOUR_TICK_LIMIT - 40), 40);
  assert.equal(quarterHourRecomputeBudget(QUARTER_HOUR_TICK_LIMIT + 5), 0);
  // The rates are given 600 whether they spend it or not; the recompute never reaches into their budget.
  assert.equal(sixHourRecomputeBudget(12, FX_INVOCATION_STATEMENT_BUDGET), FINANCE_RECOMPUTE_TICK_BUDGET);
  assert.equal(sixHourRecomputeBudget(900, FX_INVOCATION_STATEMENT_BUDGET), QUARTER_HOUR_TICK_LIMIT - 900);
  assert.equal(sixHourRecomputeBudget(1000, FX_INVOCATION_STATEMENT_BUDGET), 0);
  assert.ok(FX_INVOCATION_STATEMENT_BUDGET + FINANCE_RECOMPUTE_TICK_BUDGET <= QUARTER_HOUR_TICK_LIMIT, 'both fit one invocation');
});

/** A funded batch (the agreement and its funding through the investment routes) and two units of it sold and projected. */
async function investorWorld() {
  const raw = freshDb();
  raw.exec(`INSERT INTO users(id,email,role,admin_scope,name) VALUES ('admin','boss@x.co','admin','full','Owner'),('investor','investor@x.co','admin','assistant','Investor'),('buyer','buyer@x.co','customer',NULL,'Buyer');
    INSERT INTO inventory_suppliers(id,name) VALUES ('supplier','Supplier');
    INSERT INTO products(id,name,name_ar,slug,sku,price_iqd,product_cost_iqd,stock,inventory_mode) VALUES ('part','Part','قطعة','recompute-part','RCPART',500,100,3,'BASE');
    INSERT INTO incoming_inventory(id,product_id,scope,scope_id,qty_ordered,qty_received,purchase_unit_iqd,shipping_total_iqd,internal_delivery_total_iqd,supplier_id,status,created_by) VALUES ('inc-a','part','base','',3,3,100,0,0,'supplier','received','admin');
    INSERT INTO inventory_lots(id,product_id,scope,scope_id,qty_received,qty_remaining,unit_cost_iqd,total_cost_iqd,cost_basis,received_at,incoming_id,supplier_id) VALUES ('lot-a','part','base','',3,3,100,300,'received','2026-01-01','inc-a','supplier');`);
  const db = asD1(raw);
  const app = stubApp(db, { id: 'admin', email: 'boss@x.co', role: 'admin', admin_scope: 'full' }, (a) => a.route('/i', adminInvestmentFinanceRoutes));
  const contract = crypto.randomUUID();
  const made = await post(app, '/i/contracts', { operation_id: contract, incoming_id: 'inc-a', user_id: 'investor', name: 'تمويل قطع', principal_iqd: 300, capital_share_bps: 10000, profit_share_bps: 3500, loss_share_bps: 0 });
  assert.equal(made.status, 200, JSON.stringify(await json(made.clone())));
  const funded = await post(app, `/i/contracts/${contract}/funding`, { operation_id: crypto.randomUUID(), amount_iqd: 300, payment_day: baghdadDay(), reference: 'cash receipt' });
  assert.equal(funded.status, 200, JSON.stringify(await json(funded.clone())));
  for (const id of ['ORD-RI00000001', 'ORD-RI00000002']) {
    const at = '2026-10-16T10:00:00.000Z';
    raw.prepare(`INSERT INTO orders(id,user_id,status,address_snapshot,delivery_method_id,delivery_method_snapshot,payment_method_id,subtotal_iqd,exchange_rate,total_iqd,due_on_delivery_iqd,shipping_iqd,created_at,delivered_at)
      VALUES (?,'buyer','delivered','{}','standard','{}','cash',500,1500,500,500,0,?,?)`).run(id, at, at);
    raw.prepare(`INSERT INTO order_items(id,order_id,product_id,name_snapshot,qty,unit_price_iqd,line_total_iqd,cost_iqd,cost_basis) VALUES (?,?,'part','قطعة',1,500,500,100,'snapshot')`).run(`${id}-item`, id);
    raw.prepare(`INSERT INTO order_item_inventory_allocations(id,order_id,order_item_id,lot_id,scope,scope_id,qty,unit_cost_iqd,cogs_iqd,idempotency_key) VALUES (?,?,?,'lot-a','base','',1,100,100,?)`).run(`${id}-a`, id, `${id}-item`, `alloc:${id}`);
    raw.prepare("UPDATE inventory_lots SET qty_remaining=qty_remaining-1 WHERE id='lot-a'").run();
    raw.prepare("INSERT INTO finance_collections(id,order_id,payer,amount_iqd,collection_day,actor_id,created_at) VALUES (?,?,'customer',500,'2026-10-16','admin',?)").run(`${id}-cash`, id, at);
    await db.batch([...journalPlan(db, { key: `sale:${id}`, day: '2026-10-16', title: 'Sale', source: 'order', sourceId: id, actor: 'admin' }, [{ account: '1100', debit: 500 }, { account: '4000', credit: 500 }]).statements,
      ...journalPlan(db, { key: `cogs:${id}`, day: '2026-10-16', title: 'COGS', source: 'order', sourceId: id, actor: 'admin' }, [{ account: '5000', debit: 100 }, { account: '1200', credit: 100 }]).statements]);
    await syncInvestorOrder(db, id, { day: '2026-10-16' });
  }
  return { raw, db, contract };
}

test('the investor split: recomputed from the raw rows against the stored projection — clean, then a stored profit edited by hand', async () => {
  const w = await investorWorld();
  const stored = all<{ allocation_id: string; profit_iqd: number }>(w.raw, 'SELECT allocation_id,profit_iqd FROM investor_allocation_results ORDER BY allocation_id');
  assert.equal(stored.length, 2, 'both sales projected');
  assert.ok(stored.every((r) => r.profit_iqd > 0));
  await startNightlyRecompute(w.db, new Date('2026-11-12T00:00:00.000Z'));
  await ticks(w.db, FINANCE_RECOMPUTE_TICK_BUDGET);
  assert.deepEqual([run(w.raw)!.orders_checked, run(w.raw)!.differences, run(w.raw)!.orders_unchecked], [2, 0, 0]);
  // The real writers keep the books with the people ledgers: the investor's profit and capital agree with 2450 and 3100.
  const books = new Map((await runFinanceChecks(w.db)).checks.map((c) => [c.key, c.count]));
  assert.deepEqual([books.get('investor_profit_vs_journal'), books.get('investor_capital_vs_journal')], [0, 0]);
  // The stored profit of the second sale edited by hand: its profit differs, and so does the owner's net beside it.
  const edited = stored[1];
  w.raw.prepare('UPDATE investor_allocation_results SET profit_iqd=profit_iqd+40 WHERE allocation_id=?').run(edited.allocation_id);
  await startNightlyRecompute(w.db, new Date('2026-11-13T00:00:00.000Z'));
  await ticks(w.db, FINANCE_RECOMPUTE_TICK_BUDGET);
  assert.deepEqual(diffs(w.raw).filter((d) => d.order_id === 'ORD-RI00000002').map((d) => [d.figure, d.shown_iqd! - d.recomputed_iqd!]), [
    ['investor_profit:' + w.contract + ':' + edited.allocation_id, 40],
    ['owner_net', -40],
  ].sort());
});
