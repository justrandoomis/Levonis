/**
 * THE MONEY PAGES' FIXED WORLD (money-fix F2, DECISIONS row 397; shared since F3, row 400).
 *
 * Two investors on two agreements (one stale after a late collection, one fresh, one sale pending an uncosted line), a
 * linked and an unlinked employee with wages and a payment, a month with an enabled promotion and a general expense
 * beside a month with neither, a credited price protection. Built with the clock and every random id pinned, so what
 * the routes answer on it is the same from run to run. tests/financeSpeedParity.test.ts compares the answers with its
 * golden; tests/financeRouteCeilings.test.ts runs every finance route on it against its D1 budget.
 */
import { mock } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { freshDb, asD1, stubApp, post, json, type StubUser, type Mount } from './app';
import { adminFinanceWorkspaceRoutes } from '../../worker/routes/adminFinanceWorkspace';
import { adminFinancePeopleRoutes } from '../../worker/routes/adminFinancePeople';
import { adminInvestmentFinanceRoutes } from '../../worker/routes/adminInvestmentFinance';
import { syncInvestorOrder } from '../../worker/lib/investorFinance';
import { journalPlan } from '../../worker/lib/operations';

export const NOW = Date.parse('2026-11-25T09:00:00.000Z');
export const OWNER: StubUser = { id: 'admin', email: 'boss@x.co', role: 'admin', admin_scope: 'full' } as StubUser;
export const mount: Mount = (a) => { a.route('/f', adminFinanceWorkspaceRoutes); a.route('/a', adminFinancePeopleRoutes); a.route('/i', adminInvestmentFinanceRoutes); };
export const CONTRACT_A = 'op-contract-inv-a', CONTRACT_B = 'op-contract-inv-b';
export const RANGE = 'from=2026-10-01&to=2026-11-25';

/** One unit of `product` from `lot`, delivered on `at` (ISO); `extra` adds an uncosted filament line. */
export async function sale(raw: DatabaseSync, db: D1Database, id: string, at: string, opts: { product?: string; lot?: string; unit?: number; cost?: number; extra?: boolean } = {}) {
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
export const collect = (raw: DatabaseSync, id: string, amount: number, day: string) =>
  raw.prepare("INSERT INTO finance_collections(id,order_id,payer,amount_iqd,collection_day,actor_id,created_at) VALUES (?,?,'customer',?,?,'admin',?)").run(`${id}-cash`, id, amount, day, `${day}T12:00:00.000Z`);

/** The fixed world. Built once per test with the clock and the random ids pinned. */
export async function build() {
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
export async function pinned<T>(fn: () => Promise<T>): Promise<T> {
  let seq = 0;
  mock.timers.enable({ apis: ['Date'], now: NOW });
  const uuid = mock.method(globalThis.crypto, 'randomUUID', () => `${(++seq).toString(16).padStart(8, '0')}-0000-4000-8000-000000000000` as `${string}-${string}-${string}-${string}-${string}`);
  try { return await fn(); } finally { uuid.mock.restore(); mock.timers.reset(); }
}
