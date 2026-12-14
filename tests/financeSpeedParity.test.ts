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
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { asD1, stubApp, get } from './fixtures/app';
import { ROOT } from './fixtures/d1';
import { wavesD1 } from './fixtures/wavesD1';
import { investorProjectionStaleSql, ordersInvestorResultsSql, syncInvestorOrder } from '../worker/lib/investorFinance';
import { workspaceInstalled } from '../worker/lib/orderProfit';
import { tableInstalled } from '../worker/lib/installedOnce';
import { freshDb } from './fixtures/app';
import { newSqlite } from './fixtures/d1';
// The fixed world (built once per test, clock and ids pinned) lives in tests/fixtures/financeParityWorld.ts since F3.
import { FINANCE_ORDER_READS } from './fixtures/financeOrderReads';
import { build, pinned, OWNER, mount, CONTRACT_A, CONTRACT_B, RANGE } from './fixtures/financeParityWorld';

const GOLDEN = join(ROOT, 'tests', 'fixtures', 'financeSpeedParity.golden.json');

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
  // F3 (DECISIONS row 400): an order row carries, of the order itself, only the fields the screens and files read
  // (worker/lib/financeOrderFields.ts), no longer all 88 columns. The golden's rows lose exactly those other columns here:
  // only a column of the `orders` table the new row does not carry, never one the screens read (FINANCE_ORDER_READS).
  // Every other key — every figure — of every row stays compared.
  const columns = new Set([...(freshDb().prepare("SELECT name FROM pragma_table_info('orders')").all() as Array<{ name: string }>).map((c) => c.name), 'original_shipping_iqd', 'original_cod_tax_iqd']);
  const cut = (name: string, golden: unknown): unknown => {
    if (name !== 'summary' && name !== 'orders') return golden;
    const now = (answers[name] as { orders: Array<Record<string, unknown>> }).orders, was = golden as { orders: Array<Record<string, unknown>> };
    assert.equal(now.length, was.orders.length, `${name}: the same orders`);
    return { ...was, orders: was.orders.map((row, i) => Object.fromEntries(Object.entries(row).filter(([key]) => {
      if (key in now[i] || !columns.has(key)) return true;
      assert.ok(!(FINANCE_ORDER_READS as readonly string[]).includes(key), `${name}: ${key} is read by the screens and must stay in the row`);
      return false;
    }))) };
  };
  for (const [name] of ROUTES) assert.deepEqual(same(drop(answers[name])), same(cut(name, golden.answers[name])), `${name} differs from the answer before F2`);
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
