/**
 * «صناديق الخدمات» — SERVICE FUNDS, STAGE 1 (owner spec V1.0, 2026-12-01; DECISIONS row 372; migration 0246;
 * worker/lib/serviceFunds.ts, worker/routes/adminServiceFunds.ts).
 *
 * - The allocation engine: Just / Smart / Complete / Custom packages, the proportional share of a discounted line, a free
 *   service at 0, never above what the line charged.
 * - Expected vs collected: an unpaid COD order earmarks but collects nothing; a collection through the real route moves
 *   the funds (reconcileFinanceOrder); a Gini order waits for the bank; a cancel reverses; a refund lowers.
 * - Idempotency: a re-run, the minute tick twice (the backfill), a duplicate collection — nothing written twice.
 * - Nothing double counted: the fund rows never touch the journal, and their sum never exceeds the line's goods revenue.
 * - History is frozen: a new rule version or a new price never moves an order already allocated.
 * - The rows are immutable; the routes and the strings.
 *
 * Every figure is invented. Run: node --import tsx --test tests/serviceFunds.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { freshDb, asD1, stubApp, get, post, json, count, row, all } from './fixtures/app';
import { adminFinanceOperationsRoutes } from '../worker/routes/adminFinanceOperations';
import { adminServiceFundsRoutes } from '../worker/routes/adminServiceFunds';
import {
  collectedTargets, drainServiceFunds, FUNDS_FROM_DAY, isPaid, planAllocations, ruleInForce, syncOrderServiceFunds, type Definitions,
} from '../worker/lib/serviceFunds';
import { DEFAULT_PRINTER_SERVICES, presetSelection, priceServices } from '../packages/pricing/src/printerServices';
import { SF } from '../src/components/financeWorkspace/serviceFundsStrings';
import type { Env } from '../worker/lib/types';

type Fees = Partial<Record<'warranty' | 'care' | 'packaging' | 'inspection' | 'academy', number>>;
const CHOICE: Record<string, string> = { warranty: 'w12', care: 'c12', packaging: 'extra', inspection: 'full', academy: 'live_whatsapp' };
/** A frozen services snapshot as the checkout writes it: per-unit fees after discounts, and their sum. */
function snap(fees: Fees, pkg = 'custom', choices: Record<string, string> = {}) {
  const lines = Object.entries(fees).map(([service, fee]) => ({ service, choice: choices[service] ?? CHOICE[service], fee_iqd: fee }));
  if (!('packaging' in fees)) lines.push({ service: 'packaging', choice: 'standard', fee_iqd: 0 });
  if (!('academy' in fees)) lines.push({ service: 'academy', choice: 'recorded', fee_iqd: 0 });
  return JSON.stringify({ lines, fee_iqd: lines.reduce((t, l) => t + l.fee_iqd, 0), package: pkg, selection: { package: pkg } });
}
const DEFS: Definitions = {
  fundOf: { warranty: 'sfund_warranty_reserve', care: 'sfund_warranty_reserve', packaging: 'sfund_extra_packaging', inspection: 'sfund_printer_inspection', academy: 'sfund_levo_academy' },
  rules: ['sfund_warranty_reserve', 'sfund_extra_packaging', 'sfund_printer_inspection', 'sfund_levo_academy'].map((f) => ({ id: `${f}_r1`, fund_id: f, version: 1, effective_from: '2026-11-21T21:00:00.000Z' })),
};
const ORDER = { id: 'o', created_at: '2026-11-25T10:00:00.000Z' };
const byService = (rows: ReturnType<typeof planAllocations>) => Object.fromEntries(rows.map((r) => [r.service_key, r.allocated_iqd]));

// ═══════════════════════════════════════════════ the engine, pure

test('packages: Just earmarks nothing, Smart its warranty and Care, Complete all four paid services, Custom what was chosen', () => {
  const line = (s: string, total = 1_000_000) => ({ id: 'i', qty: 1, line_total_iqd: total, original_net_goods_iqd: total, services_snapshot: s });
  assert.deepEqual(planAllocations(ORDER, [line(snap({}, 'just'))], DEFS), [], 'Just Printer: nothing paid, nothing earmarked');
  const smart = planAllocations(ORDER, [line(snap({ warranty: 29_000, care: 19_000 }, 'smart'))], DEFS);
  assert.deepEqual(byService(smart), { warranty: 29_000, care: 19_000 });
  assert.ok(smart.every((r) => r.fund_id === 'sfund_warranty_reserve'), 'warranty and Levo Care both feed the Warranty Reserve');
  const complete = planAllocations(ORDER, [line(snap({ warranty: 150_000, care: 19_000, packaging: 7_000, inspection: 10_000 }, 'complete'))], DEFS);
  assert.deepEqual(byService(complete), { warranty: 150_000, care: 19_000, packaging: 7_000, inspection: 10_000 });
  assert.equal(complete.find((r) => r.service_key === 'inspection')!.fund_id, 'sfund_printer_inspection');
  assert.equal(complete.find((r) => r.service_key === 'packaging')!.fund_id, 'sfund_extra_packaging');
  const custom = planAllocations(ORDER, [line(snap({ inspection: 10_000 }))], DEFS);
  assert.deepEqual(byService(custom), { inspection: 10_000 });
  assert.equal(custom[0].package, 'custom');
});

test('the priced Complete package of the default list allocates every paid service at its fee — inspection at 10,000', () => {
  const s = priceServices(DEFAULT_PRINTER_SERVICES, { warranty_family: 'xpa2', delivery_class: 'd2' }, { ...presetSelection(DEFAULT_PRINTER_SERVICES, 'complete'), confirmed: true });
  const rows = planAllocations(ORDER, [{ id: 'i', qty: 2, line_total_iqd: 2_000_000 + 2 * s.fee_iqd, original_net_goods_iqd: 2_000_000 + 2 * s.fee_iqd, services_snapshot: JSON.stringify(s) }], DEFS);
  assert.equal(byService(rows).inspection, 20_000, '2 printers × 10,000');
  assert.equal(rows.reduce((t, r) => t + r.allocated_iqd, 0), 2 * s.fee_iqd);
  assert.ok(rows.every((r) => r.allocated_iqd === r.gross_iqd && r.qty === 2));
});

test('a discounted line: the services carry their proportional share, split by fee, never above what each charged', () => {
  // 1,000,000 line with 44,000 of services; a 100,000 coupon leaves 900,000: services = floor(900,000 × 44,000 / 1,000,000) = 39,600.
  const rows = planAllocations(ORDER, [{ id: 'i', qty: 1, line_total_iqd: 1_000_000, original_net_goods_iqd: 900_000, services_snapshot: snap({ warranty: 25_000, care: 19_000 }) }], DEFS);
  assert.deepEqual(byService(rows), { warranty: 22_500, care: 17_100 });
  assert.ok(rows.every((r) => r.allocated_iqd <= r.gross_iqd));
  // A line given away at 0 earmarks 0; a free (promotional) inspection is recorded at 0 revenue, never invented.
  const free = planAllocations(ORDER, [{ id: 'i', qty: 1, line_total_iqd: 1_000_000, original_net_goods_iqd: 1_000_000, services_snapshot: snap({ warranty: 25_000, inspection: 0 }) }], DEFS);
  assert.deepEqual(byService(free), { warranty: 25_000, inspection: 0 });
  const zero = planAllocations(ORDER, [{ id: 'i', qty: 1, line_total_iqd: 1_000_000, original_net_goods_iqd: 0, services_snapshot: snap({ warranty: 25_000 }) }], DEFS);
  assert.deepEqual(byService(zero), { warranty: 0 });
  // Garbage never throws and never earmarks.
  assert.deepEqual(planAllocations(ORDER, [{ id: 'i', qty: 'x', line_total_iqd: null, services_snapshot: '{bad' }], DEFS), []);
});

test('collected follows what the line RETAINS: a refund lowers it; the paid test needs COD collected and Gini remitted', () => {
  const line = { id: 'i', qty: 1, line_total_iqd: 1_044_000, net_goods_iqd: 1_044_000, services_snapshot: snap({ warranty: 25_000, care: 19_000 }) };
  assert.deepEqual([...collectedTargets([{ ...line, retained_revenue_iqd: 1_044_000 }])], [['i|warranty', 25_000], ['i|care', 19_000]]);
  const half = collectedTargets([{ ...line, retained_revenue_iqd: 522_000 }]);
  assert.equal(half.get('i|warranty')! + half.get('i|care')!, 22_000, 'half the line refunded: half its services');
  const c = { cod_collected_iqd: 0, bank_collected_iqd: 0, gini_refunds_iqd: 0, last_collection_day: null, last_refund_day: null };
  assert.equal(isPaid({ status: 'delivered', due_on_delivery_iqd: 50_000, gini_paid_iqd: 0 }, c), false, 'unpaid COD is not collected');
  assert.equal(isPaid({ status: 'delivered', due_on_delivery_iqd: 50_000, gini_paid_iqd: 0 }, { ...c, cod_collected_iqd: 50_000 }), true);
  assert.equal(isPaid({ status: 'shipped', due_on_delivery_iqd: 0, gini_paid_iqd: 0 }, c), false, 'not delivered: nothing collected yet');
  assert.equal(isPaid({ status: 'delivered', due_on_delivery_iqd: 0, gini_paid_iqd: 0 }, c), true, 'prepaid (wallet) and delivered');
  assert.equal(isPaid({ status: 'delivered', due_on_delivery_iqd: 5_000, gini_paid_iqd: 900_000 }, { ...c, cod_collected_iqd: 5_000 }), false, 'Gini waits for the bank');
  assert.equal(isPaid({ status: 'delivered', due_on_delivery_iqd: 5_000, gini_paid_iqd: 900_000 }, { ...c, cod_collected_iqd: 5_000, bank_collected_iqd: 900_000 }), true);
  assert.equal(isPaid({ status: 'cancelled', due_on_delivery_iqd: 0, gini_paid_iqd: 0 }, c), false);
});

test('the rule in force: an order takes the version effective when it was placed', () => {
  const rules = [{ id: 'v1', fund_id: 'f', version: 1, effective_from: '2026-11-21T21:00:00.000Z' }, { id: 'v2', fund_id: 'f', version: 2, effective_from: '2026-12-05T09:00:00.000Z' }];
  assert.equal(ruleInForce(rules, 'f', '2026-11-25T10:00:00.000Z')?.id, 'v1');
  assert.equal(ruleInForce(rules, 'f', '2026-12-05T09:00:00.000Z')?.id, 'v2');
  assert.equal(ruleInForce(rules, 'f', '2026-01-01T00:00:00.000Z')?.id, 'v1', 'before the first version: the first');
  assert.equal(ruleInForce(rules, 'g', '2026-12-05T09:00:00.000Z'), null);
});

// ═══════════════════════════════════════════════ against the database

function world() {
  const raw = freshDb();
  raw.exec(`INSERT INTO users(id,name,email,role) VALUES ('admin','المالك','boss@x.co','admin'),('buyer','زبون','buyer@example.test','customer');
    INSERT INTO products(id,name,slug,price_iqd,stock,inventory_mode) VALUES ('printer','Printer','funds-printer',1000000,0,'BASE');`);
  const db = asD1(raw);
  const app = stubApp(db, { id: 'admin', email: 'boss@x.co', role: 'admin' }, (a) => { a.route('/f', adminFinanceOperationsRoutes); a.route('/sf', adminServiceFundsRoutes); });
  const order = (id: string, o: { created?: string; status?: string; due?: number; gini?: number; lines: Array<{ id: string; qty?: number; total: number; coupon?: number; services: string | null }> }) => {
    const total = o.lines.reduce((t, l) => t + l.total - (l.coupon ?? 0), 0);
    const status = o.status ?? 'delivered', created = o.created ?? '2026-11-25T10:00:00.000Z';
    raw.prepare(`INSERT INTO orders(id,user_id,status,address_snapshot,delivery_method_id,delivery_method_snapshot,payment_method_id,subtotal_iqd,exchange_rate,total_iqd,due_on_delivery_iqd,gini_paid_iqd,shipping_iqd,created_at,delivered_at)
      VALUES (?,'buyer',?,'{}','standard','{}','cash',?,1500,?,?,?,0,?,?)`).run(id, status, total, total, o.due ?? total - (o.gini ?? 0), o.gini ?? 0, created, status === 'delivered' ? '2026-11-27T10:00:00.000Z' : null);
    for (const l of o.lines) raw.prepare(`INSERT INTO order_items(id,order_id,product_id,name_snapshot,qty,unit_price_iqd,line_total_iqd,coupon_discount_iqd,cost_iqd,cost_basis,services_snapshot)
      VALUES (?,?,'printer','طابعة',?,?,?,?,500000,'snapshot',?)`).run(l.id, id, l.qty ?? 1, Math.trunc(l.total / (l.qty ?? 1)), l.total, l.coupon ?? 0, l.services);
  };
  const moves = (orderId: string) => all<{ kind: string; amount_iqd: number; service_key: string; reversal_of: string | null; fund_id: string }>(raw,
    'SELECT kind,amount_iqd,service_key,reversal_of,fund_id FROM service_fund_transactions WHERE order_id=? ORDER BY created_at,id', orderId);
  const held = (orderId: string) => count(raw, 'SELECT COALESCE(SUM(amount_iqd),0) n FROM service_fund_transactions WHERE order_id=?', orderId);
  return { raw, db, app, order, moves, held, env: { DB: db } as Env };
}
const COMPLETE = snap({ warranty: 150_000, care: 19_000, packaging: 7_000, inspection: 10_000 }, 'complete');

test('an unpaid COD order earmarks its services (expected) and collects nothing; a recorded collection moves them, once', async () => {
  const w = world();
  w.order('o1', { lines: [{ id: 'l1', total: 1_186_000, services: COMPLETE }] });
  const first = await syncOrderServiceFunds(w.db, 'o1');
  assert.equal(first.allocations, 4);
  assert.equal(first.paid, false);
  assert.equal(w.held('o1'), 0, 'unpaid cash on delivery never increases a fund');
  assert.equal(count(w.raw, "SELECT SUM(allocated_iqd) n FROM order_service_allocations WHERE order_id='o1'"), 186_000);
  const before = await json(await get(w.app, '/sf/overview?from=2026-11-01&to=2026-11-30'));
  assert.equal(before.totals.expected_iqd, 186_000);
  assert.equal(before.totals.collected_iqd, 0);
  const reserve = before.funds.find((f: { code: string }) => f.code === 'warranty_reserve');
  assert.equal(reserve.figures.expected_iqd, 169_000, 'warranty + Levo Care');
  assert.equal(reserve.figures.earmarked_iqd, 169_000);

  const journal = count(w.raw, 'SELECT COUNT(*) n FROM accounting_lines');
  const op = crypto.randomUUID();
  const r = await post(w.app, '/f/collections', { operation_id: op, order_id: 'o1', payer: 'courier', amount_iqd: 1_186_000, collection_day: '2026-11-28' });
  assert.equal(r.status, 200, await r.clone().text());
  // The collection's own journal entry is the only one: the funds wrote nothing to the books.
  const posted = count(w.raw, 'SELECT COUNT(*) n FROM accounting_lines') - journal;
  assert.ok(posted > 0 && !all(w.raw, "SELECT 1 FROM accounting_entries WHERE source_type LIKE '%fund%'").length);
  assert.deepEqual(w.moves('o1').map((m) => [m.kind, m.service_key, m.amount_iqd]).sort(),
    [['collection', 'care', 19_000], ['collection', 'inspection', 10_000], ['collection', 'packaging', 7_000], ['collection', 'warranty', 150_000]]);
  assert.equal(row<{ txn_day: string }>(w.raw, "SELECT txn_day FROM service_fund_transactions WHERE order_id='o1' LIMIT 1")?.txn_day, '2026-11-28', 'dated the day it became paid');
  const after = await json(await get(w.app, '/sf/overview?from=2026-11-01&to=2026-11-30'));
  assert.equal(after.totals.collected_iqd, 186_000);
  assert.equal(after.totals.expected_iqd, 0, 'collected: no longer expected');
  assert.equal(after.totals.balance_iqd, 186_000);
  // Re-runs, the tick and a duplicate of the same collection write nothing more.
  assert.equal((await syncOrderServiceFunds(w.db, 'o1')).movements, 0);
  await drainServiceFunds(w.env); await drainServiceFunds(w.env);
  const again = await post(w.app, '/f/collections', { operation_id: op, order_id: 'o1', payer: 'courier', amount_iqd: 1_186_000, collection_day: '2026-11-28' });
  assert.equal((await json(again)).already, true);
  assert.equal(w.moves('o1').length, 4);
  assert.equal(w.held('o1'), 186_000);
});

test('no double counting: the funds are a breakdown of the line’s goods revenue, never above it', async () => {
  const w = world();
  // A 1,000,000 + 44,000 Smart line with a 104,400 coupon: services keep floor(939,600 × 44,000 / 1,044,000) = 39,600.
  w.order('o2', { due: 0, lines: [{ id: 'l2', total: 1_044_000, coupon: 104_400, services: snap({ warranty: 25_000, care: 19_000 }, 'smart') }] });
  await syncOrderServiceFunds(w.db, 'o2');
  assert.equal(w.held('o2'), 39_600, 'prepaid and delivered: collected');
  assert.ok(w.held('o2') <= 1_044_000 - 104_400, 'never above the line’s net goods');
  assert.equal(count(w.raw, "SELECT SUM(allocated_iqd) n FROM order_service_allocations WHERE order_id='o2'"), 39_600);
  assert.equal(count(w.raw, 'SELECT COUNT(*) n FROM accounting_lines'), 0, 'the sync posts nothing to the journal');
});

test('a Gini order waits for the bank’s transfer; a cancel reverses what was collected', async () => {
  const w = world();
  w.order('g', { gini: 1_044_000, due: 0, lines: [{ id: 'lg', total: 1_044_000, services: snap({ warranty: 25_000, care: 19_000 }, 'smart') }] });
  await syncOrderServiceFunds(w.db, 'g');
  assert.equal(w.held('g'), 0, 'Gini not remitted yet');
  await post(w.app, '/f/collections', { operation_id: crypto.randomUUID(), order_id: 'g', payer: 'bank', amount_iqd: 1_044_000, collection_day: '2026-11-29' });
  assert.equal(w.held('g'), 44_000);
  w.raw.prepare("UPDATE orders SET status='cancelled' WHERE id='g'").run();
  await syncOrderServiceFunds(w.db, 'g');
  assert.equal(w.held('g'), 0, 'cancelled: the fund gives it back');
  const reversals = w.moves('g').filter((m) => m.kind === 'reversal');
  assert.equal(reversals.length, 2);
  assert.ok(reversals.every((m) => m.reversal_of), 'each reversal names the collection it undoes');
  assert.equal((await syncOrderServiceFunds(w.db, 'g')).movements, 0, 'idempotent');
});

test('history is frozen: a new rule version or a new price never moves an order already allocated; new orders take the new rule', async () => {
  const w = world();
  w.order('h1', { lines: [{ id: 'lh1', total: 1_010_000, services: snap({ inspection: 5_000 }) }] });
  await syncOrderServiceFunds(w.db, 'h1');
  const was = row(w.raw, "SELECT * FROM order_service_allocations WHERE order_id='h1'");
  assert.equal(was?.rule_version_id, 'sfrule_printer_inspection_1');
  const r = await post(w.app, '/sf/funds/sfund_printer_inspection/rules', { employee_pct: 60, levonis_pct: 40, reserve_pct: 0, basis: 'net', expenses_from: 'pool' });
  const saved = await json(r);
  assert.equal(saved.version, 2);
  await syncOrderServiceFunds(w.db, 'h1');
  assert.deepEqual(row(w.raw, "SELECT * FROM order_service_allocations WHERE order_id='h1'"), was, 'the old order kept its 5,000 inspection and its rule');
  w.order('h2', { created: new Date(Date.now() + 60_000).toISOString(), lines: [{ id: 'lh2', total: 1_010_000, services: snap({ inspection: 10_000 }) }] });
  await syncOrderServiceFunds(w.db, 'h2');
  const now = row(w.raw, "SELECT allocated_iqd,rule_version_id FROM order_service_allocations WHERE order_id='h2'");
  assert.equal(now?.allocated_iqd, 10_000);
  assert.equal(now?.rule_version_id, saved.id);
  // The same rule again is not a version; a split not adding to 100 is refused.
  assert.equal((await json(await post(w.app, '/sf/funds/sfund_printer_inspection/rules', { employee_pct: 60, levonis_pct: 40, reserve_pct: 0, basis: 'net', expenses_from: 'pool' }))).already, true);
  const bad = await post(w.app, '/sf/funds/sfund_printer_inspection/rules', { employee_pct: 70, levonis_pct: 40, reserve_pct: 0, basis: 'gross' });
  assert.equal(bad.status, 400);
  assert.throws(() => w.raw.prepare("UPDATE service_fund_rule_versions SET employee_pct=0 WHERE id='sfrule_printer_inspection_1'").run(), /SERVICE_FUND_RULE_IMMUTABLE/);
});

test('the backfill: the minute tick allocates every serviced order since 2026-11-22 and collects the paid ones — twice is once', async () => {
  const w = world();
  assert.equal(FUNDS_FROM_DAY, '2026-11-22');
  w.order('old', { created: '2026-11-20T10:00:00.000Z', due: 0, lines: [{ id: 'lo', total: 1_044_000, services: snap({ warranty: 25_000, care: 19_000 }) }] });
  w.order('edge', { created: '2026-11-21T21:30:00.000Z', due: 0, lines: [{ id: 'le', total: 1_044_000, services: snap({ warranty: 25_000, care: 19_000 }) }] });
  w.order('paid', { due: 0, lines: [{ id: 'lp', total: 1_017_000, services: snap({ packaging: 7_000, inspection: 10_000 }) }] });
  w.order('cod', { lines: [{ id: 'lc', total: 1_007_000, services: snap({ packaging: 7_000 }) }] });
  w.order('cancelled', { status: 'cancelled', lines: [{ id: 'lx', total: 1_007_000, services: snap({ packaging: 7_000 }) }] });
  w.order('plain', { lines: [{ id: 'ln', total: 50_000, services: null }] });
  const one = await drainServiceFunds(w.env, 10);
  assert.equal(one.length, 4, 'every serviced order placed since the day is looked at once (the old one and the plain one are not candidates)');
  const snapshot = () => [count(w.raw, 'SELECT COUNT(*) n FROM order_service_allocations'), count(w.raw, 'SELECT COUNT(*) n FROM service_fund_transactions'),
    count(w.raw, 'SELECT COALESCE(SUM(amount_iqd),0) n FROM service_fund_transactions')];
  assert.equal(count(w.raw, "SELECT COUNT(*) n FROM order_service_allocations WHERE order_id='old'"), 0, 'placed before 2026-11-22 (Baghdad): not allocated');
  assert.equal(count(w.raw, "SELECT COUNT(*) n FROM order_service_allocations WHERE order_id='edge'"), 2, '00:30 Baghdad on the 22nd counts');
  assert.equal(count(w.raw, "SELECT COUNT(*) n FROM order_service_allocations WHERE order_id='cancelled'"), 0);
  assert.equal(w.held('paid'), 17_000);
  assert.equal(w.held('cod'), 0);
  const was = snapshot();
  assert.deepEqual(was, [5, 4, 61_000]);
  assert.deepEqual(await drainServiceFunds(w.env, 10), [], 'nothing changed: the tick reads and finds nothing');
  assert.deepEqual(snapshot(), was);
  // A change of an order (its cash collected) reopens just that order.
  await post(w.app, '/f/collections', { operation_id: crypto.randomUUID(), order_id: 'cod', payer: 'courier', amount_iqd: 1_007_000 });
  assert.equal(w.held('cod'), 7_000);
  assert.equal(count(w.raw, "SELECT COUNT(*) n FROM service_fund_order_state WHERE order_id='cod'"), 0, 'the hook ran on its caller’s read: the tick checks again with its own');
  const tick = await drainServiceFunds(w.env, 10);
  assert.deepEqual(tick.map((r) => [r.order_id, r.movements]), [['cod', 0]], 'the tick confirms the order the hook already moved');
});

test('fund rows are immutable: never edited or deleted; an allocation goes only with a cancelled order that never collected', async () => {
  const w = world();
  w.order('i1', { due: 0, lines: [{ id: 'li1', total: 1_007_000, services: snap({ packaging: 7_000 }) }] });
  await syncOrderServiceFunds(w.db, 'i1');
  assert.throws(() => w.raw.prepare("UPDATE service_fund_transactions SET amount_iqd=1 WHERE order_id='i1'").run(), /SERVICE_FUND_TXN_IMMUTABLE/);
  assert.throws(() => w.raw.prepare("DELETE FROM service_fund_transactions WHERE order_id='i1'").run(), /SERVICE_FUND_TXN_IMMUTABLE/);
  assert.throws(() => w.raw.prepare("UPDATE order_service_allocations SET allocated_iqd=1 WHERE order_id='i1'").run(), /SERVICE_ALLOCATION_IMMUTABLE/);
  assert.throws(() => w.raw.prepare("DELETE FROM order_service_allocations WHERE order_id='i1'").run(), /SERVICE_ALLOCATION_IMMUTABLE/);
  assert.throws(() => w.raw.prepare("DELETE FROM service_funds WHERE code='extra_packaging'").run(), /SERVICE_FUND_KEPT/);
  w.order('i2', { lines: [{ id: 'li2', total: 1_007_000, services: snap({ packaging: 7_000 }) }] });
  await syncOrderServiceFunds(w.db, 'i2');
  w.raw.prepare("UPDATE orders SET status='cancelled' WHERE id='i2'").run();
  w.raw.prepare("DELETE FROM order_service_allocations WHERE order_id='i2'").run();
  assert.equal(count(w.raw, "SELECT COUNT(*) n FROM order_service_allocations WHERE order_id='i2'"), 0);
});

test('the routes: settings, one fund, its movements; a custom fund once per request; a database without 0246 answers empty', async () => {
  const w = world();
  w.order('r1', { due: 0, lines: [{ id: 'lr1', total: 1_186_000, services: COMPLETE }] });
  await syncOrderServiceFunds(w.db, 'r1');
  const settings = await json(await get(w.app, '/sf/settings'));
  assert.deepEqual(settings.funds.map((f: { code: string }) => f.code), ['warranty_reserve', 'extra_packaging', 'printer_inspection', 'levo_academy']);
  assert.equal(settings.definitions.find((d: { service_key: string }) => d.service_key === 'care').fund_id, 'sfund_warranty_reserve');
  const fund = await json(await get(w.app, '/sf/funds/sfund_printer_inspection?from=2026-11-01&to=2026-11-30'));
  assert.equal(fund.figures.collected_iqd, 10_000);
  assert.equal(fund.days[0].in_iqd, 10_000);
  assert.equal(fund.by_service[0].allocated_iqd, 10_000);
  const txns = await json(await get(w.app, '/sf/transactions?from=2026-11-01&to=2026-11-30&fund=sfund_warranty_reserve&kind=collection'));
  assert.equal(txns.total, 2);
  assert.equal(txns.sum_iqd, 169_000);
  assert.equal((await get(w.app, '/sf/transactions?kind=nonsense')).status, 400);
  assert.equal((await get(w.app, '/sf/funds/nope')).status, 404);
  const body = { name_ar: 'صندوق التركيب', name_en: 'Installation', name_ckb: 'سندووقی دامەزراندن', request_id: 'abcdef0123456789' };
  const made = await json(await post(w.app, '/sf/funds', body));
  assert.equal(made.already, false);
  assert.equal((await json(await post(w.app, '/sf/funds', body))).already, true, 'a double tap is one fund');
  assert.equal(count(w.raw, "SELECT COUNT(*) n FROM service_funds WHERE kind='custom'"), 1);
  assert.equal(count(w.raw, `SELECT levonis_pct n FROM service_fund_rule_versions WHERE fund_id='${made.id}'`), 100);
  assert.equal(count(w.raw, "SELECT COUNT(*) n FROM audit_log WHERE action IN ('service_funds.fund_created','service_funds.rule_versioned')"), 1);
  assert.equal((await post(w.app, '/sf/funds', { ...body, name_en: '', request_id: 'zzzzzzzz11' })).status, 400);

  const bare = freshDb();
  for (const t of ['service_fund_transactions', 'service_fund_order_state', 'order_service_allocations', 'service_fund_rule_versions', 'service_definitions', 'service_funds']) bare.exec(`DROP TABLE ${t}`);
  bare.exec("INSERT INTO users(id,name,email,role) VALUES ('admin','المالك','boss@x.co','admin')");
  const { resetServiceFundsInstalledCache } = await import('../worker/lib/serviceFunds');
  resetServiceFundsInstalledCache();
  const old = stubApp(asD1(bare), { id: 'admin', email: 'boss@x.co', role: 'admin' }, (a) => a.route('/sf', adminServiceFundsRoutes));
  const answer = await json(await get(old, '/sf/overview'));
  assert.equal(answer.installed, false);
  assert.deepEqual(answer.funds, []);
  assert.deepEqual(await drainServiceFunds({ DB: asD1(bare) } as Env), []);
  resetServiceFundsInstalledCache();
});

test('the inspection costs 10,000 by default and the customer reads the owner’s words in three languages', () => {
  assert.equal(DEFAULT_PRINTER_SERVICES.inspection.price_iqd, 10_000);
  const explain = readFileSync(new URL('../src/components/product/printerServicesExplain.ts', import.meta.url), 'utf8');
  assert.match(explain, /Levonis professionally inspects and tests your printer before dispatch, including printing a physical test object that will be included with your shipment\./);
  const strings = readFileSync(new URL('../src/components/product/printerServicesStrings.ts', import.meta.url), 'utf8');
  assert.match(strings, /Professional Pre-shipping Inspection & Test Print/);
});

test('every word of the funds pages exists in three languages, and no Sorani slot is the Arabic', () => {
  const ARABIC = /[؀-ۿ]/, ARABIC_ONLY = /[ةىيك]/;
  for (const [key, [ar, en, ckb]] of Object.entries(SF)) {
    assert.ok(ar && en && ckb, key);
    assert.doesNotMatch(ckb, ARABIC_ONLY, `${key}: «${ckb}» has a letter Sorani does not write`);
    if (ARABIC.test(ar)) assert.notEqual(ckb, ar, `${key}: the Sorani is the Arabic`);
    assert.doesNotMatch(en, ARABIC, `${key}: English with Arabic letters`);
  }
});
