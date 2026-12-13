/**
 * THE MONEY PAGES WAIT LESS AND SAY THE SAME (money-fix stage F2, DECISIONS row 397).
 *
 * Stage F2 cuts the sequential D1 round trips behind «الأشخاص», the finance
 * summary, the staff tab and an investment agreement's page: installation
 * probes remembered once true, people read side by side, the month's promotion
 * read once per request (and not at all for a month with no enabled
 * promotion), independent reads sent together, and an agreement's staleness
 * evaluated once per agreement instead of once per sale row.
 *
 * None of that may move a dinar. This file builds one rich, fixed world — two
 * investors on two agreements (one stale after a late collection, one fresh,
 * one sale pending an uncosted line), a linked and an unlinked employee with
 * wages and a payment, a month with an enabled promotion and a general
 * expense beside a month with neither, a credited price protection — and
 * compares every answer with the GOLDEN file recorded from the code before F2
 * (tests/fixtures/financeSpeedParity.golden.json, written at fbe094f6). The
 * comparison is the whole JSON, deep-equal: summary, orders, people (with and
 * without a period), staff, and both agreements' pages.
 *
 * The clock and every random id are fixed while the world is built, so the
 * golden stays the same from run to run and day to day.
 *
 * It also counts what each route costs D1 through the wave meter
 * (tests/fixtures/wavesD1.ts) on a cold isolate (first request) and a warm one
 * (the probes remembered), and pins ceilings, so a change that adds waits
 * fails here by name. Before → after (cold / warm waves) is in DECISIONS row 397.
 *
 * Refresh the golden ONLY from a commit whose figures are the reference:
 *   PARITY_WRITE=1 node --import tsx --test tests/financeSpeedParity.test.ts
 * Run: node --import tsx --test tests/financeSpeedParity.test.ts
 */
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { freshDb, asD1, stubApp, get, post, json, type StubUser, type Mount } from './fixtures/app';
import { ROOT } from './fixtures/d1';
import { wavesD1 } from './fixtures/wavesD1';
import { adminFinanceWorkspaceRoutes } from '../worker/routes/adminFinanceWorkspace';
import { adminFinancePeopleRoutes } from '../worker/routes/adminFinancePeople';
import { adminInvestmentFinanceRoutes } from '../worker/routes/adminInvestmentFinance';
import { investorProjectionStaleSql, ordersInvestorResultsSql, syncInvestorOrder } from '../worker/lib/investorFinance';
import { journalPlan } from '../worker/lib/operations';
import { workspaceInstalled } from '../worker/lib/orderProfit';
import { tableInstalled } from '../worker/lib/installedOnce';
import { newSqlite } from './fixtures/d1';

const GOLDEN = join(ROOT, 'tests', 'fixtures', 'financeSpeedParity.golden.json');
const NOW = Date.parse('2026-11-25T09:00:00.000Z');
const OWNER: StubUser = { id: 'admin', email: 'boss@x.co', role: 'admin', admin_scope: 'full' } as StubUser;
const mount: Mount = (a) => { a.route('/f', adminFinanceWorkspaceRoutes); a.route('/a', adminFinancePeopleRoutes); a.route('/i', adminInvestmentFinanceRoutes); };
const CONTRACT_A = 'op-contract-inv-a', CONTRACT_B = 'op-contract-inv-b';
const RANGE = 'from=2026-10-01&to=2026-11-25';

/**
 * The D1 waves each route may take after F2 (cold isolate, warm isolate), measured on this world. Before F2 the same
 * world took: summary 17/16, orders 13/13, people 50/49, people (all time) 49/47, staff 21/19, agreement 23/21 and
 * 22/20. A change that adds a wait fails here by name; one that removes waits lowers the number.
 */
const CEILINGS: Record<string, [cold: number, warm: number]> = {
  summary: [9, 5], orders: [9, 6], people: [12, 7], people_all_time: [11, 7], staff: [9, 6], contract_a: [7, 4], contract_b: [6, 4],
};

/** The routes compared, in the order they are read. */
const ROUTES: Array<[name: string, path: string]> = [
  ['summary', `/f/summary?${RANGE}`],
  ['orders', `/f/orders?${RANGE}`],
  ['people', `/a/people?${RANGE}`],
  ['people_all_time', '/a/people'],
  ['staff', `/a/staff?${RANGE}`],
  ['contract_a', `/i/contracts/${CONTRACT_A}`],
  ['contract_b', `/i/contracts/${CONTRACT_B}`],
];

/** One unit of `product` from `lot`, delivered on `at` (ISO); `extra` adds an uncosted filament line. */
async function sale(raw: DatabaseSync, db: D1Database, id: string, at: string, opts: { product?: string; lot?: string; unit?: number; cost?: number; extra?: boolean } = {}) {
  const product = opts.product ?? 'x2d', lot = opts.lot ?? 'lot-x2d', unit = opts.unit ?? 500, cost = opts.cost ?? 200, total = unit + (opts.extra ? 50 : 0), day = at.slice(0, 10);
  raw.prepare(`INSERT INTO orders(id,user_id,status,address_snapshot,delivery_method_id,delivery_method_snapshot,payment_method_id,subtotal_iqd,exchange_rate,total_iqd,due_on_delivery_iqd,shipping_iqd,created_at,delivered_at,updated_at)
    VALUES (?,'buyer','delivered','{}','standard','{}','cash',?,1500,?,?,0,?,?,?)`).run(id, total, total, total, at, at, at);
  raw.prepare(`INSERT INTO order_items(id,order_id,product_id,name_snapshot,qty,unit_price_iqd,line_total_iqd,cost_iqd,cost_basis) VALUES (?,?,?,?,1,?,?,?,'snapshot')`).run(`${id}-item`, id, product, product.toUpperCase(), unit, unit, cost);
  raw.prepare(`INSERT INTO order_item_inventory_allocations(id,order_id,order_item_id,lot_id,scope,scope_id,qty,unit_cost_iqd,cogs_iqd,idempotency_key) VALUES (?,?,?,?,'base','',1,?,?,?)`).run(`${id}-a0`, id, `${id}-item`, lot, cost, cost, `${id}:${lot}`);
  raw.prepare('UPDATE inventory_lots SET qty_remaining=qty_remaining-1 WHERE id=?').run(lot);
  if (opts.extra) raw.prepare(`INSERT INTO order_items(id,order_id,product_id,name_snapshot,qty,unit_price_iqd,line_total_iqd,cost_basis) VALUES (?,?,'esun','eSUN PLA+',1,50,50,'unrecorded')`).run(`${id}-esun`, id);
  await db.batch([...journalPlan(db, { key: `sale:${id}`, day, title: 'Sale', source: 'order', sourceId: id, actor: 'admin' }, [{ account: '1100', debit: total }, { account: '4000', credit: total }]).statements,
    ...journalPlan(db, { key: `cogs:${id}`, day, title: 'COGS', source: 'order', sourceId: id, actor: 'admin' }, [{ account: '5000', debit: cost }, { account: '1200', credit: cost }]).statements]);
}
const collect = (raw: DatabaseSync, id: string, amount: number, day: string) =>
  raw.prepare("INSERT INTO finance_collections(id,order_id,payer,amount_iqd,collection_day,actor_id,created_at) VALUES (?,?,'customer',?,?,'admin',?)").run(`${id}-cash`, id, amount, day, `${day}T12:00:00.000Z`);

/** The fixed world. Built once per test with the clock and the random ids pinned. */
async function build() {
  const raw = freshDb();
  raw.exec(`INSERT INTO users(id,email,role,admin_scope,name) VALUES ('admin','boss@x.co','admin','full','Owner'),
      ('inv_a','inv-a@x.co','admin','assistant','Investor A'),('inv_b','inv-b@x.co','admin','assistant','Investor B'),('buyer','buyer@x.co','customer',NULL,'Buyer');
    INSERT INTO inventory_suppliers(id,name) VALUES ('supplier','Supplier');
    INSERT INTO expense_categories(id,slug,name_ar) VALUES ('wages','parity-wages','أجور'),('rent','parity-rent','إيجار');
    INSERT INTO products(id,name,name_ar,slug,sku,price_iqd,product_cost_iqd,stock,inventory_mode) VALUES
      ('x2d','X2D','طابعة X2D','pp-x2d','X2D',500,200,5,'BASE'),('a1','A1','طابعة A1','pp-a1','A1',300,100,3,'BASE'),
      ('esun','eSUN','فلمنت','pp-esun','ESUN',50,NULL,0,'BASE'),('plain','Plain','قطعة','pp-plain','PLAIN',900,300,9,'BASE');
    INSERT INTO incoming_inventory(id,product_id,scope,scope_id,qty_ordered,qty_received,purchase_unit_iqd,shipping_total_iqd,internal_delivery_total_iqd,supplier_id,status,created_by,created_at) VALUES
      ('inc-x2d','x2d','base','',5,5,200,0,0,'supplier','received','admin','2026-10-01T08:00:00.000Z'),('inc-a1','a1','base','',3,3,100,0,0,'supplier','received','admin','2026-10-01T08:00:00.000Z'),
      ('inc-plain','plain','base','',9,9,300,0,0,'supplier','received','admin','2026-10-01T08:00:00.000Z');
    INSERT INTO inventory_lots(id,product_id,scope,scope_id,qty_received,qty_remaining,unit_cost_iqd,total_cost_iqd,cost_basis,received_at,incoming_id,supplier_id,created_at) VALUES
      ('lot-x2d','x2d','base','',5,5,200,1000,'received','2026-10-02','inc-x2d','supplier','2026-10-02T08:00:00.000Z'),
      ('lot-a1','a1','base','',3,3,100,300,'received','2026-10-02','inc-a1','supplier','2026-10-02T08:00:00.000Z'),
      ('lot-plain','plain','base','',9,9,300,2700,'received','2026-10-02','inc-plain','supplier','2026-10-02T08:00:00.000Z');
    UPDATE finance_staff SET user_id='inv_a',role='تجهيز الطلبات',start_work_date='2026-09-27' WHERE id='staff_sajjad';
    UPDATE finance_staff SET start_work_date='2026-09-27' WHERE id='staff_hussein';
    INSERT INTO finance_staff(id,name,role,active,inactive_periods_json) VALUES ('staff_idle','Idle','—',0,'[{"from":"2026-10-01T00:00:00.000Z","to":null}]');`);
  const db = asD1(raw), owner = stubApp(db, OWNER, mount);
  for (const [id, incoming, user, principal] of [[CONTRACT_A, 'inc-x2d', 'inv_a', 1000], [CONTRACT_B, 'inc-a1', 'inv_b', 300]] as const) {
    const made = await post(owner, '/i/contracts', { operation_id: id, incoming_id: incoming, user_id: user, name: `تمويل ${incoming}`, principal_iqd: principal, capital_share_bps: 10000, profit_share_bps: 4500, loss_share_bps: 0 });
    assert.equal(made.status, 200, JSON.stringify(await json(made.clone())));
    const funded = await post(owner, `/i/contracts/${id}/funding`, { operation_id: `${id}-funding`, amount_iqd: principal, payment_day: '2026-10-03', reference: 'cash' });
    assert.equal(funded.status, 200, JSON.stringify(await json(funded.clone())));
  }
  // October: four funded X2D sales and one plain sale, no promotion, no general expense.
  for (const [i, id] of ['x1', 'x2', 'x3', 'x4'].entries()) { await sale(raw, db, id, `2026-10-1${i}T10:00:00.000Z`); await syncInvestorOrder(db, id); }
  await sale(raw, db, 'p1', '2026-10-20T10:00:00.000Z', { product: 'plain', lot: 'lot-plain', unit: 900, cost: 300 });
  // x1's cash arrives after its projection: agreement A reads stale until it is re-synced.
  collect(raw, 'x1', 500, '2026-10-25');
  // November: an X2D sale with an uncosted extra line (pending), two A1 sales (agreement B, fresh), a plain sale.
  await sale(raw, db, 'x5', '2026-11-05T10:00:00.000Z', { extra: true });
  await assert.rejects(syncInvestorOrder(db, 'x5'), /معلقة/);
  for (const id of ['b1', 'b2']) { await sale(raw, db, id, `2026-11-0${id === 'b1' ? 6 : 7}T10:00:00.000Z`, { product: 'a1', lot: 'lot-a1', unit: 300, cost: 100 }); collect(raw, id, 300, '2026-11-08'); await syncInvestorOrder(db, id); }
  await sale(raw, db, 'p2', '2026-11-09T10:00:00.000Z', { product: 'plain', lot: 'lot-plain', unit: 900, cost: 300 });
  collect(raw, 'p2', 900, '2026-11-10');
  raw.exec(`INSERT INTO operating_expenses(id,category_id,amount_iqd,expense_day,title,created_by,created_at,updated_at) VALUES
      ('rent-nov','rent',700,'2026-11-12','Rent','admin','2026-11-12T08:00:00.000Z','2026-11-12T08:00:00.000Z'),
      ('promo-nov-exp','rent',600,'2026-11-01','Promotion','admin','2026-11-01T08:00:00.000Z','2026-11-01T08:00:00.000Z'),
      ('promo-dec-exp','rent',90,'2026-12-01','Promotion','admin','2026-11-20T08:00:00.000Z','2026-11-20T08:00:00.000Z');
    INSERT INTO finance_monthly_promotions(id,month,title,currency,amount_minor,exchange_rate,amount_iqd,enabled,expense_id,version,created_by,created_at,updated_at) VALUES
      ('promo-nov','2026-11','ترويج','IQD',600,1,600,1,'promo-nov-exp',1,'admin','2026-11-01T08:00:00.000Z','2026-11-01T08:00:00.000Z'),
      ('promo-dec','2026-12','ترويج','IQD',90,1,90,0,'promo-dec-exp',1,'admin','2026-11-20T08:00:00.000Z','2026-11-20T08:00:00.000Z');
    INSERT INTO price_protection_claims(id,user_id,order_id,order_item_id,original_unit_iqd,observed_unit_iqd,qty,credited_iqd,state) VALUES ('pp1','buyer','p2','p2-item',900,850,1,50,'credited');
    INSERT INTO finance_order_costs(id,order_id,rule_id,rule_version,rule_name,group_key,staff_id,category_id,milestone,base_iqd,qty,amount_iqd,cost_day,state,snapshot) VALUES
      ('wage-a1','p1','rule-unit',1,'أجر التجهيز','prep','staff_sajjad','wages','delivered',100,1,40,'2026-10-20','approved','{}'),
      ('wage-a2','p2','rule-unit',1,'أجر التجهيز','prep','staff_sajjad','wages','delivered',100,1,40,'2026-11-09','approved','{}'),
      ('wage-h1','p2','rule-msg',1,'أجر الرسائل','messages','staff_hussein','wages','delivered',100,1,25,'2026-11-09','approved','{}');
    INSERT INTO finance_staff_payments(id,staff_id,amount_iqd,kind,payment_day,note,actor_id,created_at) VALUES ('pay-a1','staff_sajjad',30,'payment','2026-10-22','','admin','2026-10-22T08:00:00.000Z');
    INSERT INTO finance_payment_allocations(payment_id,cost_id,amount_iqd) VALUES ('pay-a1','wage-a1',30);`);
  // Agreement B is re-synced after the month's expense and promotion: it reads fresh, beside A's stale one.
  for (const id of ['b1', 'b2']) await syncInvestorOrder(db, id);
  return raw;
}

/** Pin the clock and the random ids while `fn` runs (the world and its reads). */
async function pinned<T>(fn: () => Promise<T>): Promise<T> {
  let seq = 0;
  mock.timers.enable({ apis: ['Date'], now: NOW });
  const uuid = mock.method(globalThis.crypto, 'randomUUID', () => `${(++seq).toString(16).padStart(8, '0')}-0000-4000-8000-000000000000` as `${string}-${string}-${string}-${string}-${string}`);
  try { return await fn(); } finally { uuid.mock.restore(); mock.timers.reset(); }
}

type Counts = { cold: { waves: number; executions: number }; warm: { waves: number; executions: number } };
/** Every route on a fresh counting binding (a cold isolate: nothing remembered), then again on it (warm). */
async function readAll(raw: DatabaseSync) {
  const answers: Record<string, unknown> = {}, counts: Record<string, Counts> = {};
  for (const [name, path] of ROUTES) {
    const { waves, db } = wavesD1(raw), app = stubApp(db, OWNER, mount);
    const once = async () => {
      waves.reset();
      const res = await get(app, path), body = await res.json() as Record<string, unknown>;
      assert.equal(res.status, 200, `${path}: ${JSON.stringify(body)}`);
      return { body, waves: waves.counts.waves, executions: waves.counts.executions };
    };
    const cold = await once(), warm = await once();
    assert.deepEqual(warm.body, cold.body, `${name}: a warm isolate answers exactly as a cold one`);
    answers[name] = cold.body;
    counts[name] = { cold: { waves: cold.waves, executions: cold.executions }, warm: { waves: warm.waves, executions: warm.executions } };
  }
  return { answers, counts };
}

test('summary, orders, people, staff and agreement pages answer byte-for-byte as before F2', async () => {
  const { answers, counts } = await pinned(async () => readAll(await build()));
  // A sanity floor: the world really holds what the comparison is about.
  const summary = answers.summary as { totals: Record<string, unknown> }, people = answers.people as { people: Array<{ name: string }> };
  assert.equal(summary.totals.orders_count, 9);
  assert.equal(summary.totals.promotion_iqd, 600);
  assert.equal(summary.totals.general_expenses_iqd, 700);
  assert.deepEqual(people.people.map((p) => p.name).sort(), ['Investor A', 'Investor B', 'حسين'].sort());
  console.log('D1 waves per route (cold → warm):', JSON.stringify(counts));
  if (process.env.PARITY_WRITE === '1') {
    writeFileSync(GOLDEN, `${JSON.stringify({ note: 'Recorded from the code before money-fix F2 (fbe094f6). Never regenerate from code under test.', counts, answers }, null, 1)}\n`);
    return;
  }
  assert.ok(existsSync(GOLDEN), 'the golden file is committed');
  const golden = JSON.parse(readFileSync(GOLDEN, 'utf8')) as { answers: Record<string, unknown> };
  // Fields added after the golden was recorded, by design, and nothing else: F1 (DECISIONS row 396) adds
  // `waiting_owner_iqd`, the part of a wallet waiting for the owner's confirmation. Every figure stays compared.
  const ADDED = new Set(['waiting_owner_iqd']);
  const drop = (v: unknown): unknown => Array.isArray(v) ? v.map(drop) : v && typeof v === 'object'
    ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([k]) => !ADDED.has(k)).map(([k, x]) => [k, drop(x)])) : v;
  // A stored snapshot's source_fingerprint is SQL json text, and SQLite versions differ in whether a nested json()
  // inside json_array() is written as an array or as a quoted string (3.53 vs 3.54, the CI's Node 22.23.5). The old
  // and the new code agree on each version; what is compared here is the fingerprint's content, not its spelling.
  const deep = (v: unknown): unknown => {
    if (typeof v === 'string' && /^[[{]/.test(v)) { try { return deep(JSON.parse(v)); } catch { return v; } }
    return Array.isArray(v) ? v.map(deep) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, deep(x)])) : v;
  };
  const same = (v: unknown): unknown => Array.isArray(v) ? v.map(same) : v && typeof v === 'object'
    ? Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, k === 'snapshot' ? deep(x) : same(x)])) : v;
  for (const [name] of ROUTES) assert.deepEqual(same(drop(answers[name])), same(golden.answers[name]), `${name} differs from the answer before F2`);
  for (const [name] of ROUTES) {
    const [cold, warm] = CEILINGS[name], got = counts[name];
    assert.ok(got.cold.waves <= cold && got.warm.waves <= warm, `${name}: ${got.cold.waves}/${got.warm.waves} D1 waves (cold/warm), the ceiling is ${cold}/${warm}`);
  }
});

test('an agreement evaluated once gives every sale the flag the per-row check gave (G4), stale, pending, fresh and re-synced', async () => {
  await pinned(async () => {
    const raw = await build(), db = asD1(raw);
    const ids = JSON.stringify(['x1', 'x2', 'x3', 'x4', 'x5', 'b1', 'b2', 'p1', 'p2']);
    const perRow = `SELECT a.order_id,a.order_item_id,r.profit_iqd,r.loss_iqd,r.pending,r.snapshot,${investorProjectionStaleSql('r.contract_id')} projection_stale
      FROM investor_allocation_results r JOIN order_item_inventory_allocations a ON a.id=r.allocation_id WHERE a.order_id IN (SELECT value FROM json_each(?))`;
    const key = (r: Record<string, unknown>) => `${r.order_id}|${r.order_item_id}|${r.snapshot}`;
    const sorted = (rows: Array<Record<string, unknown>>) => rows.map((r) => ({ ...r })).sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
    const same = (label: string) => {
      const before = sorted(raw.prepare(perRow).all(ids) as Array<Record<string, unknown>>), after = sorted(raw.prepare(ordersInvestorResultsSql).all(ids) as Array<Record<string, unknown>>);
      assert.ok(before.length > 0, label);
      assert.deepEqual(after, before, label);
      return new Set(before.filter((r) => Number(r.projection_stale) > 0).map((r) => String(r.order_id)));
    };
    // A: stale (x1's cash came after its projection) beside x5 pending; B: fresh.
    assert.deepEqual([...same('as built')].sort(), ['x1', 'x2', 'x3', 'x4', 'x5']);
    // A re-synced: its sales are fresh, but x5 still pending keeps the whole agreement flagged.
    for (const id of ['x1', 'x2', 'x3', 'x4']) await syncInvestorOrder(db, id);
    assert.deepEqual([...same('A re-synced')].sort(), ['x1', 'x2', 'x3', 'x4', 'x5'], 'x5 still pending marks agreement A stale');
    // B goes stale too: a late collection on b1.
    raw.prepare("INSERT INTO finance_collections(id,order_id,payer,amount_iqd,collection_day,actor_id,created_at) VALUES ('b1-late','b1','customer',1,'2026-11-20','admin','2026-11-20T12:00:00.000Z')").run();
    assert.deepEqual([...same('two agreements stale')].sort(), ['b1', 'b2', 'x1', 'x2', 'x3', 'x4', 'x5']);
    // B re-synced: fresh again, A still held by its pending sale.
    for (const id of ['b1', 'b2']) await syncInvestorOrder(db, id);
    assert.deepEqual([...same('B re-synced')].sort(), ['x1', 'x2', 'x3', 'x4', 'x5']);
  });
});

test('an installation probe remembers only «installed», asks again while absent, and side-by-side callers share one question', async () => {
  const raw = newSqlite();
  const { waves, db } = wavesD1(raw);
  assert.equal(await workspaceInstalled(db), false);
  assert.equal(await workspaceInstalled(db), false);
  assert.equal(waves.counts.executions, 2, 'an absent table is asked about every time, never remembered');
  raw.exec('CREATE TABLE finance_order_adjustments(id TEXT)');
  assert.equal(await workspaceInstalled(db), true, 'a table created later is seen at once');
  waves.reset();
  assert.equal(await workspaceInstalled(db), true);
  assert.equal(waves.counts.executions, 0, 'once installed, remembered for the binding');
  const [a, b, c] = await Promise.all([tableInstalled(db, 'probe_x'), tableInstalled(db, 'probe_x'), tableInstalled(db, 'probe_x')]);
  assert.deepEqual([a, b, c, waves.counts.executions], [false, false, false, 1], 'three callers side by side, one question');
  // Another binding over the same database remembers nothing of the first.
  const other = wavesD1(raw);
  assert.equal(await workspaceInstalled(other.db), true);
  assert.equal(other.waves.counts.executions, 1);
});

test('the six finance lookups search an index, never scan (migration 0267, G64)', () => {
  const raw = freshDb();
  const plan = (sql: string) => (raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail: string }>).map((r) => r.detail).join(' | ');
  const cases: Array<[sql: string, index: string]> = [
    ["SELECT amount_iqd FROM finance_payment_allocations WHERE cost_id='c'", 'idx_payment_allocations_cost'],
    ['SELECT e.id FROM operating_expenses e WHERE NOT EXISTS(SELECT 1 FROM finance_collections c WHERE c.expense_id=e.id)', 'idx_finance_collections_expense'],
    ["SELECT expense_id FROM finance_expense_links WHERE order_id='o'", 'idx_expense_links_order'],
    ["SELECT credited_iqd FROM price_protection_claims WHERE order_id='o'", 'idx_price_protection_order'],
    ["SELECT id FROM finance_investor_earnings WHERE user_id='u'", 'idx_finance_investor_earnings_user'],
    ["SELECT amount_iqd FROM trade_in_credit_reissues WHERE return_case_id='r'", 'idx_trade_in_credit_reissues_case'],
  ];
  for (const [sql, index] of cases) assert.match(plan(sql), new RegExp(`SEARCH \\w+ USING (COVERING )?INDEX ${index}`), `${sql}: ${plan(sql)}`);
});
