/**
 * A COST THE OWNER SAVES ON A PRODUCT CONFIRMS THAT PRODUCT'S UNCONFIRMED DELIVERED LINES (owner 2026-11-30:
 * «i write the cost of products before but they not saved so need deep fix»; DECISIONS row 370).
 *
 * Delivered lines without a stock batch kept their sale-time estimate, or nothing, for ever: every profit-percent wage,
 * the owner's net and the margin of their orders waited whatever the owner had typed on the product. Here: the cost
 * saved today for the line's exact selection (option rung first, then the product's cost moved by the rung's adjustment,
 * then the product's cost) is written through the very correction of «التكاليف الناقصة», a pending wage becomes due,
 * a second run writes nothing, a batch line and a pre-order are left to their order, the product save hands it to the
 * background (only for a saver holding the accounting capability).
 *
 * Every figure is invented. Run: node --import tsx --test tests/financeSavedCosts.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { all, asD1, count, failingD1, freshDb, get, json, post, row, stubApp } from './fixtures/app';
import { codeOf } from './fixtures/source';
import { adminFinanceWorkspaceRoutes } from '../worker/routes/adminFinanceWorkspace';
import { adminFinancePeopleRoutes } from '../worker/routes/adminFinancePeople';
import { adminFinanceOperationsRoutes } from '../worker/routes/adminFinanceOperations';
import { runOrderFinancialEffects } from '../worker/lib/orderFinance';
import { getOrderProfitBase } from '../worker/lib/orderProfit';
import { moveOrderStage } from '../worker/lib/orderStageOps';
import { participantSources } from '../worker/lib/financeParticipants';
import { baghdadDay } from '../worker/lib/operations';
import { applySavedCosts, applySavedCostsAfterSave, drainSavedCosts, savedCostChanged } from '../worker/lib/financeSavedCosts';
import type { Env, SessionUser } from '../worker/lib/types';

const month = () => baghdadDay().slice(0, 7);
const period = () => `from=${month()}-01&to=${new Date(Date.UTC(Number(month().slice(0, 4)), Number(month().slice(5)), 0)).toISOString().slice(0, 10)}`;
const ownerEnv = (db: D1Database) => ({ DB: db, INITIAL_ADMIN_EMAIL: 'boss@x.co' }) as unknown as Env;
const saver = (id: string, email: string, scope = 'full') => ({ id, email, role: 'admin', admin_scope: scope, username: id, is_investor: 0, email_verified_at: '2026-01-01T00:00:00.000Z' }) as unknown as SessionUser;

function world() {
  const raw = freshDb(), { db, failing } = failingD1(raw), env = { DB: db } as Env;
  raw.exec(`INSERT INTO users(id,email,name,role,admin_scope) VALUES ('admin','boss@x.co','Owner','admin','full'),('buyer','buyer@x.co','Buyer','customer',NULL);
    INSERT INTO admin_settings(key,value) VALUES ('exchangeRate','1400') ON CONFLICT(key) DO UPDATE SET value='1400';
    INSERT INTO products(id,name,slug,price_iqd,stock,product_cost_iqd) VALUES
      ('magnet','Round Magnet','saved-magnet',500,0,NULL),('esun','eSUN PLA+','saved-esun',20000,0,13623),('adj','Nozzle','saved-nozzle',30000,0,1000);
    INSERT INTO product_option_groups(id,product_id,name_en,sort,active) VALUES ('g_magnet','magnet','Size',0,1),('g_adj','adj','Size',0,1);
    INSERT INTO product_option_values(id,product_id,group_id,name_en,sort,active,cost_iqd,cost_adjust_iqd) VALUES
      ('opt_d8','magnet','g_magnet','D8x3 mm',0,1,14,NULL),('opt_d6','magnet','g_magnet','D6x2 mm',1,1,NULL,NULL),('opt_04','adj','g_adj','0.4 mm',0,1,NULL,500);`);
  const app = stubApp(db, { id: 'admin', email: 'boss@x.co', role: 'admin', admin_scope: 'full' }, (a) => a.route('/f', adminFinanceWorkspaceRoutes));
  type Line = { id: string; product: string; qty: number; unit: number; option?: string; estimate?: number };
  const sell = async (id: string, lines: Line[], opts: { preorder?: boolean } = {}) => {
    const at = new Date().toISOString(), sub = lines.reduce((v, l) => v + l.qty * l.unit, 0);
    raw.prepare(`INSERT INTO orders(id,user_id,status,address_snapshot,delivery_method_id,delivery_method_snapshot,payment_method_id,subtotal_iqd,exchange_rate,total_iqd,due_on_delivery_iqd,shipping_iqd,shipping_type,created_at,delivered_at)
      VALUES (?,'buyer','delivered','{}','standard','{}','cash',?,1400,?,?,0,?,?,?)`).run(id, sub, sub, sub, opts.preorder ? 'preorder_air' : 'direct', at, at);
    for (const l of lines) {
      raw.prepare(`INSERT INTO order_items(id,order_id,product_id,name_snapshot,option_snapshot,option_id,option_value_ids,qty,unit_price_iqd,line_total_iqd,cost_iqd,cost_basis) VALUES (?,?,?,?,?,?,?,?,?,?,NULL,'unpriced')`)
        .run(l.id, id, l.product, l.product, l.option ?? '', l.option ?? '', JSON.stringify(l.option ? [l.option] : []), l.qty, l.unit, l.qty * l.unit);
      if (l.estimate !== undefined) raw.prepare('UPDATE order_items SET estimated_cost_iqd=? WHERE id=?').run(l.estimate, l.id);
    }
    await runOrderFinancialEffects(env, id, 'delivered');
  };
  const line = async (order: string, id: string) => (await getOrderProfitBase(db, order)).lines.find((l) => l.id === id)!;
  const adjustments = () => count(raw, 'SELECT COUNT(*) n FROM finance_order_adjustments');
  return { raw, db, failing, env, app, sell, line, adjustments };
}

test('the option rung first, then the product’s cost moved by the rung’s adjustment, then the product’s cost: the sheet prefills it and the run confirms it as owner-verified (owner 2026-11-30)', async () => {
  const { db, app, sell, line } = world();
  await sell('m1', [{ id: 'm1:d8', product: 'magnet', option: 'opt_d8', qty: 30, unit: 500 }, { id: 'm1:d6', product: 'magnet', option: 'opt_d6', qty: 5, unit: 500 }]);
  await sell('e1', [{ id: 'e1:a', product: 'esun', qty: 2, unit: 20000, estimate: 14791 }]);
  await sell('n1', [{ id: 'n1:a', product: 'adj', option: 'opt_04', qty: 1, unit: 30000 }]);
  assert.equal((await line('m1', 'm1:d8')).cost_confidence, 'unknown', 'the product has no cost: only its option does');
  const listed = await json(await get(app, `/f/missing-costs?${period()}`));
  const saved = Object.fromEntries((listed.lines as Array<{ line_id: string; saved_unit_iqd: number | null }>).map((l) => [l.line_id, l.saved_unit_iqd]));
  assert.deepEqual(saved, { 'm1:d8': 14, 'm1:d6': null, 'e1:a': 13623, 'n1:a': 1500 }, 'option 14; no cost anywhere; the product 13,623 (not the 14,791 estimate); 1,000 + 500');

  const body = await applySavedCosts(db, 'admin', {});
  assert.deepEqual([body.applied, body.skipped, body.failed, body.remaining_orders], [3, 1, 0, 0]);
  assert.deepEqual(body.products.find((p: { product_id: string }) => p.product_id === 'magnet'), { product_id: 'magnet', applied: 1, skipped: 1, failed: 0 });
  for (const [order, id, cogs] of [['m1', 'm1:d8', 420], ['e1', 'e1:a', 27246], ['n1', 'n1:a', 1500]] as const) {
    const l = await line(order, id);
    assert.deepEqual([l.cogs_iqd, l.cost_confidence], [cogs, 'manual_verified'], id);
  }
  assert.equal((await line('m1', 'm1:d6')).cost_confidence, 'unknown', 'no saved cost: left as it is');
  const after = await json(await get(app, `/f/missing-costs?${period()}`));
  assert.deepEqual(after.lines.map((l: { line_id: string }) => l.line_id), ['m1:d6']);
});

test('idempotent: a second run, by the minute tick or a product save, writes nothing; a confirmed line is never re-costed when the product’s cost changes later', async () => {
  const { raw, db, sell, line, adjustments } = world();
  await sell('i1', [{ id: 'i1:a', product: 'esun', qty: 1, unit: 20000 }]);
  assert.equal((await applySavedCosts(db, 'admin', {})).applied, 1);
  const written = adjustments(), audits = count(raw, "SELECT COUNT(*) n FROM audit_log WHERE action='finance.order_adjusted'");
  const again = await applySavedCosts(db, 'admin', {});
  assert.deepEqual([again.applied, again.skipped, again.failed], [0, 0, 0]);
  raw.exec("UPDATE products SET product_cost_iqd=99999 WHERE id='esun'");
  assert.equal((await applySavedCosts(db, 'admin', { productId: 'esun' })).applied, 0);
  assert.equal(adjustments(), written); assert.equal(count(raw, "SELECT COUNT(*) n FROM audit_log WHERE action='finance.order_adjusted'"), audits);
  assert.equal((await line('i1', 'i1:a')).cogs_iqd, 13623);
});

test('a line with pieces from a stock batch and a pre-order line are left to their order; a few orders a call, the rest counted', async () => {
  const { raw, db, sell, line, adjustments } = world();
  await sell('lot', [{ id: 'lot:a', product: 'esun', qty: 3, unit: 20000 }]);
  raw.prepare(`INSERT INTO inventory_lots(id,product_id,scope,scope_id,qty_received,qty_remaining,unit_cost_iqd,cost_basis,received_at) VALUES ('lot:1','esun','base','',2,0,10000,'opening',?)`).run(new Date().toISOString());
  raw.prepare(`INSERT INTO order_item_inventory_allocations(id,order_id,order_item_id,lot_id,scope,scope_id,qty,unit_cost_iqd,cogs_iqd,idempotency_key) VALUES ('lot:x','lot','lot:a','lot:1','base','',2,10000,20000,'lot:x')`).run();
  await sell('pre', [{ id: 'pre:a', product: 'esun', qty: 1, unit: 20000, estimate: 14791 }], { preorder: true });
  const none = await applySavedCosts(db, 'admin', { productId: 'esun' });
  assert.deepEqual([none.applied, none.skipped, none.failed], [0, 0, 0]);
  assert.equal(adjustments(), 0);
  assert.equal((await line('lot', 'lot:a')).cogs_iqd, null, 'the batch pieces keep their 20,000: never 13,623 × 3');
  assert.equal((await line('pre', 'pre:a')).cost_confidence, 'estimated', 'the arriving batch brings its actual cost');
  for (const id of ['c1', 'c2', 'c3']) await sell(id, [{ id: `${id}:a`, product: 'esun', qty: 1, unit: 20000 }]);
  const first = await applySavedCosts(db, 'admin', { productId: 'esun' }, 2);
  assert.deepEqual([first.applied, first.remaining_orders], [2, 1]);
  assert.deepEqual([(await applySavedCosts(db, 'admin', { productId: 'esun' }, 2)).applied, adjustments()], [1, 3]);
});

test('a profit-percent wage waiting for the cost becomes due once the saved cost confirms the line', async () => {
  const raw = freshDb(), db = asD1(raw), env = { DB: db } as Env;
  raw.exec(`INSERT INTO users(id,email,name,role,admin_scope) VALUES ('boss','boss@x.co','Owner','admin','full'),('employee','employee@example.test','Worker','admin','assistant'),('buyer','buyer@example.test','Buyer','customer',NULL);
    INSERT INTO products(id,name,slug,price_iqd,stock,inventory_mode,product_cost_iqd) VALUES ('printer','Printer','saved-wage-printer',50000,0,'BASE',20000);`);
  const boss = stubApp(db, { id: 'boss', email: 'boss@x.co', role: 'admin', admin_scope: 'full' }, (a) => { a.route('/people', adminFinancePeopleRoutes); a.route('/operations', adminFinanceOperationsRoutes); });
  const staff = await json(await post(boss, '/people/staff', { user_id: 'employee', start_work_date: '2026-09-20' }));
  const rule = await post(boss, '/operations/rules', { staff_id: staff.id, name: 'profit_percent', group_key: 'profit_percent', basis: 'profit_percent', amount: 1000, milestone: 'delivered' });
  assert.equal(rule.status, 200, JSON.stringify(await json(rule)));
  raw.prepare(`INSERT INTO orders(id,user_id,status,stage,shipping_type,address_snapshot,delivery_method_id,delivery_method_snapshot,payment_method_id,subtotal_iqd,exchange_rate,total_iqd,due_on_delivery_iqd,shipping_iqd,created_at)
    VALUES ('w1','buyer','shipped','out_for_delivery','direct','{}','standard','{}','cash',50000,1500,50000,50000,0,'2026-09-21T10:00:00Z')`).run();
  raw.prepare(`INSERT INTO order_items(id,order_id,product_id,name_snapshot,qty,unit_price_iqd,line_total_iqd,cost_iqd,cost_basis) VALUES ('w1:a','w1','printer','Printer',1,50000,50000,NULL,'unpriced')`).run();
  const deferred: Promise<unknown>[] = [];
  assert.equal((await moveOrderStage(env, { orderId: 'w1', to: 'delivered', source: 'delivery_api', now: '2026-09-25T10:00:00Z', defer: (w) => { deferred.push(w); } })).moved, true);
  const wage = () => all<{ amount_iqd: number | null; state: string }>(raw, "SELECT amount_iqd,state FROM finance_order_costs WHERE order_id='w1' AND staff_id IS NOT NULL");
  assert.deepEqual(wage(), [{ amount_iqd: null, state: 'pending_cost' }], 'a wage waiting for a cost no one will ever type again');
  const result = await applySavedCostsAfterSave(ownerEnv(db), saver('boss', 'boss@x.co'), 'printer');
  assert.equal(result?.applied, 1);
  assert.deepEqual(wage().map((w) => w.amount_iqd), [3000], '10% of 50,000 less the saved 20,000');
  assert.notEqual(wage()[0].state, 'pending_cost');
  assert.equal((await participantSources(db, 'employee'))[0].amount_iqd, 3000);
  await Promise.all(deferred);
});

test('the product save hands it to the background: only a cost writer\'s save of a cost, after the commit, never failing the save; a failure is kept beside the product and a clean run clears it', async () => {
  // What counts as a cost change (no D1 read on the save path).
  const doc = { product_cost_iqd: 1000, options: [{ id: 'o', cost_iqd: null, cost_adjust_iqd: null }], colors: [{ id: 'c', cost_iqd: 5 }] };
  assert.equal(savedCostChanged(doc, structuredClone(doc)), false);
  assert.equal(savedCostChanged(doc, { ...doc, product_cost_iqd: 1200 }), true);
  assert.equal(savedCostChanged(doc, { ...doc, options: [{ id: 'o', cost_iqd: null, cost_adjust_iqd: 300 }] }), true);
  assert.equal(savedCostChanged(doc, { ...doc, colors: [{ id: 'c', cost_iqd: 6 }] }), true);
  assert.equal(savedCostChanged(null, doc), false, 'a new product has no delivered line');
  // The route: after saveProductAtomic, in waitUntil, for a cost writer only.
  const route = codeOf('worker/routes/adminProducts.ts');
  const at = route.indexOf('applySavedCostsAfterSave(c.env, admin, doc.id)');
  assert.ok(at > 0 && route.lastIndexOf('await saveProductAtomic(c.env.DB, plan, [', at) > 0, 'after the commit');
  assert.match(route.slice(at - 400, at), /canWriteCost\(c\.env, admin\)[\s\S]*c\.executionCtx\.waitUntil\($/);
  // A failure never throws into the save, and is kept as the product's posting error (no order: it holds no wage).
  const { raw, db, failing, sell } = world();
  await sell('f1', [{ id: 'f1:a', product: 'magnet', option: 'opt_d8', qty: 2, unit: 500 }]);
  failing.failWhen = () => true;
  assert.equal(await applySavedCostsAfterSave(ownerEnv(db), saver('admin', 'boss@x.co'), 'magnet'), null);
  assert.deepEqual(row(raw, "SELECT order_id FROM finance_posting_errors WHERE event_key='saved-costs:magnet'"), { order_id: null });
  failing.failWhen = null;
  assert.equal((await applySavedCostsAfterSave(ownerEnv(db), saver('admin', 'boss@x.co'), 'magnet'))?.applied, 1);
  assert.equal(count(raw, "SELECT COUNT(*) n FROM finance_posting_errors WHERE event_key='saved-costs:magnet'"), 0);
});

test('the background run is gated like the finance routes: a saver without the accounting capability confirms nothing, and the save is not touched (security review 2026-11-30)', async () => {
  const { raw, db, sell, line, adjustments } = world();
  raw.exec("INSERT INTO users(id,email,name,role,admin_scope) VALUES ('editor','editor@x.co','Editor','admin','full')");
  await sell('g1', [{ id: 'g1:a', product: 'esun', qty: 1, unit: 20000 }]);
  // A full-scope admin who is not the owner, with and without an explicit accounting row of 0: never an accounting holder.
  assert.equal(await applySavedCostsAfterSave(ownerEnv(db), saver('editor', 'editor@x.co'), 'esun'), null);
  raw.exec("INSERT INTO ops_permissions(user_id,capability,allowed) VALUES ('editor','accounting',0)");
  assert.equal(await applySavedCostsAfterSave(ownerEnv(db), saver('editor', 'editor@x.co'), 'esun'), null);
  assert.deepEqual([adjustments(), (await line('g1', 'g1:a')).cost_confidence], [0, 'unknown']);
  assert.equal(count(raw, "SELECT COUNT(*) n FROM finance_posting_errors WHERE event_key LIKE 'saved-costs:%'"), 0, 'skipped quietly, not a failure');
  // The owner's save confirms it.
  assert.equal((await applySavedCostsAfterSave(ownerEnv(db), saver('admin', 'boss@x.co'), 'esun'))?.applied, 1);
});

test('no button (owner 2026-11-30: «do not add button in Missing cost, fix them»): the minute tick confirms the waiting lines as the owner, one order a tick, until none is left', async () => {
  const { raw, db, sell, line, adjustments } = world();
  for (const id of ['t1', 't2']) await sell(id, [{ id: `${id}:a`, product: 'esun', qty: 1, unit: 20000 }]);
  // Without a verified owner account the tick does nothing (the same accounting gate as every caller).
  assert.equal(await drainSavedCosts({ DB: db } as Env), null);
  assert.equal(await drainSavedCosts(ownerEnv(db)), null, 'the owner\'s address is not verified yet');
  raw.exec("UPDATE users SET email_verified_at='2026-01-01T00:00:00.000Z' WHERE id='admin'");
  const first = await drainSavedCosts(ownerEnv(db));
  assert.deepEqual([first?.applied, first?.remaining_orders], [1, 1]);
  assert.equal((await drainSavedCosts(ownerEnv(db)))?.applied, 1);
  const idle = await drainSavedCosts(ownerEnv(db));
  assert.deepEqual([idle?.applied, idle?.skipped, adjustments()], [0, 0, 2], 'nothing left: the tick writes nothing more');
  for (const id of ['t1', 't2']) assert.equal((await line(id, `${id}:a`)).cost_confidence, 'manual_verified');
  assert.equal(row(raw, 'SELECT actor_id FROM finance_order_adjustments LIMIT 1')?.actor_id, 'admin', 'written as the owner');
  // Wired on the minute tick; the sheet has no button and the route no bulk endpoint.
  assert.match(codeOf('worker/index.ts'), /if \(jobs === 'minute'\) \{[\s\S]*ctx\.waitUntil\(drainSavedCosts\(env\)\);[\s\S]*return;\s*\}/);
  assert.doesNotMatch(codeOf('worker/routes/adminFinanceWorkspace.ts'), /apply-saved/);
});
