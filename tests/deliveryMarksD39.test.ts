/**
 * OWNER DECISION D39 (2026-12-13; DECISIONS row 396; migration 0266; worker/lib/deliveryMarks.ts): only the right
 * person creates, releases or undoes earnings.
 *
 *   1. an assistant may mark «تم التوصيل»; when the order pays them (a wage, an investor profit or capital) it is
 *      delivered all the same and their own accruals are held 'self_marked' until the owner confirms — a prepaid
 *      order too; the confirmation releases the same amounts, and nothing else moves (delivered_at included);
 *   2. a walk-back of a delivered order, or a cancel that returns wallet money, needs the financial scope; a cancel
 *      after delivery needs the owner;
 *   4. only the owner or a financial admin writes stock off, never on a lot they fund;
 *   5. stock counts are off for an assistant until the owner allows them;
 *   6. only the owner maps courier statuses, and a courier status never moves a delivered or cancelled parcel, nor
 *      cancels an order delivered once;
 *   7. the finance activity names each of these with who did it; /lot-counts writes audit_log.
 *
 * Every figure, name and id is invented. Run: node --import tsx --test tests/deliveryMarksD39.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { all, asD1, count, get, json, post, put, row, stubApp } from './fixtures/app';
import { appAs, giftWorld, paidLine, patch, placeOrder } from './fixtures/giftWorld';
import { adminFinanceWorkspaceRoutes } from '../worker/routes/adminFinanceWorkspace';
import { adminStockOperationsRoutes } from '../worker/routes/adminStockOperations';
import { adminInventoryRoutes } from '../worker/routes/adminInventory';
import { participantSources } from '../worker/lib/financeParticipants';
import { confirmDeliveryMark, pendingDeliveryMarks } from '../worker/lib/deliveryMarks';
import { planCollection } from '../worker/lib/courierCollections';
import { baghdadDay } from '../worker/lib/operations';
import { investorFingerprintSql } from '../worker/lib/investorFinance';
import { setStatusMapping, upsertRemoteStatuses } from '../worker/lib/delivery/statusMap';
import { COURIER_CANCEL_AFTER_DELIVERY, syncOrderDelivery } from '../worker/lib/delivery/sync';
import { moneyAuthority, OWNER_ONLY_ACTS } from '../worker/lib/moneyAuthority';
import { moveOrderStage } from '../worker/lib/orderStageOps';
import { isProvenOwner } from '../worker/lib/adminScope';
import { ACTION_WORDS } from '../src/components/financeWorkspace/activityStrings';
import { ACTIVITY_STOCK_ACTIONS } from '../worker/routes/adminFinanceWorkspace';
import type { DeliveryDriver, DriverResult, RemoteShipmentStatus, RemoteStatus, CreatedShipment } from '../worker/lib/delivery/types';
import type { Env, SessionUser } from '../worker/lib/types';

const PACKER = { id: 'packer', role: 'admin' as const, email: 'packer@x.co', admin_scope: 'assistant' };
const INVESTOR = { id: 'investor', role: 'admin' as const, email: 'investor@x.co', admin_scope: 'assistant' };
const FIN = { id: 'fin', role: 'admin' as const, email: 'fin@x.co', admin_scope: 'full' };
const BOSS = { id: 'boss', role: 'admin' as const, email: 'boss@x.co', admin_scope: 'full' };

class StubCourier implements DeliveryDriver {
  readonly provider = 'alwaseet';
  constructor(private statusId: string) {}
  async listStatuses(): Promise<DriverResult<RemoteStatus[]>> { return { ok: true, value: [{ id: this.statusId, text: 'حالة' }] }; }
  async createShipment(): Promise<DriverResult<CreatedShipment>> { return { ok: false, retryable: false, error: 'not used' }; }
  async getShipment(): Promise<DriverResult<RemoteShipmentStatus>> { return { ok: true, value: { remoteId: 'AW-D39', statusId: this.statusId, statusText: 'حالة' } }; }
}

function world() {
  const raw = giftWorld();
  raw.exec(`UPDATE users SET admin_scope='full',name='المالك' WHERE id='boss';
    INSERT INTO users(id,email,name,role,admin_scope) VALUES ('packer','packer@x.co','مجهز','admin','assistant'),
      ('investor','investor@x.co','مستثمر','admin','assistant'),('fin','fin@x.co','مالي','admin','full');
    UPDATE finance_staff SET user_id='packer',start_work_date='2026-01-01' WHERE id='staff_hussein';
    INSERT INTO inventory_suppliers(id,name) VALUES ('supplier','Supplier');
    INSERT INTO incoming_inventory(id,product_id,scope,scope_id,qty_ordered,qty_received,purchase_unit_iqd,shipping_total_iqd,internal_delivery_total_iqd,supplier_id,status,created_by)
      VALUES ('inc_plain','p_plain','base','',3,3,6000,0,0,'supplier','received','boss');
    INSERT INTO inventory_lots(id,product_id,scope,scope_id,qty_received,qty_remaining,unit_cost_iqd,total_cost_iqd,cost_basis,received_at,incoming_id,supplier_id)
      VALUES ('lot_plain','p_plain','base','',3,3,6000,18000,'received','2026-01-01','inc_plain','supplier');`);
  const db = asD1(raw), env = { DB: db, INITIAL_ADMIN_EMAIL: 'boss@x.co' } as unknown as Env;
  const owner = appAs(db, BOSS), packer = appAs(db, PACKER), fin = appAs(db, FIN), investor = appAs(db, INVESTOR), buyer = appAs(db);
  const mountStock = (x: Parameters<Parameters<typeof stubApp>[2]>[0]) => { x.route('/s', adminStockOperationsRoutes); x.route('/stock', adminInventoryRoutes); x.route('/f', adminFinanceWorkspaceRoutes); };
  const stock = { owner: stubApp(db, BOSS, mountStock), packer: stubApp(db, PACKER, mountStock), fin: stubApp(db, FIN, mountStock) };
  let carts = 0;
  async function placed(over: Record<string, unknown> = {}) {
    paidLine(raw, `cart_d39_${++carts}`, 'p_plain', { qty: 1 });
    const res = await placeOrder(buyer, over);
    return res.id as string;
  }
  const move = (app: typeof owner, id: string, status: string) => patch(app, `/api/admin/orders/${id}`, { status });
  const ok = async (res: Response, what: string) => { const body = await json(res.clone()); assert.equal(res.status, 200, `${what}: ${JSON.stringify(body)}`); return body; };
  const refused = async (res: Response, status: number, code: string, what: string) => {
    const body = await json(res.clone());
    assert.equal(res.status, status, `${what}: ${JSON.stringify(body)}`);
    assert.equal(body.code ?? body.error?.code, code, `${what}: ${JSON.stringify(body)}`);
  };
  /** A confirmed order, ready to be marked delivered. */
  async function confirmed(over: Record<string, unknown> = {}) {
    const id = await placed(over);
    await ok(await move(owner, id, 'confirmed'), 'confirm');
    return id;
  }
  const status = (id: string) => row<{ status: string; delivered_at: string | null }>(raw, 'SELECT status,delivered_at FROM orders WHERE id=?', id)!;
  /** The delivery's own finance step wrote this wage for the packer (the hold is read-time, so how it got here does not matter). */
  const wage = (id: string, amount: number) => raw.prepare(`INSERT INTO finance_order_costs(id,order_id,order_item_id,rule_id,rule_version,rule_name,group_key,staff_id,category_id,milestone,base_iqd,qty,amount_iqd,cost_day,state,snapshot)
    VALUES (?,?,NULL,'rule:d39',1,'تجهيز','prep','staff_hussein',(SELECT id FROM expense_categories LIMIT 1),'delivered',0,1,?,date('now'),'approved','{}')`).run(`cost_d39_${id}`, id, amount);
  const staffRows = async (id: string) => (await participantSources(db, 'packer')).filter((s) => s.kind === 'staff' && s.order_id === id);
  return { raw, db, env, owner, packer, fin, investor, stock, placed, confirmed, move, ok, refused, status, wage, staffRows };
}

test('cash pickup: handover records one customer receipt and one settlement, retaining the employee hold on both delivery and retry', async () => {
  const w = world();
  const id = await w.confirmed({ deliveryMethodId: 'pickup' });
  const due = count(w.raw, 'SELECT due_on_delivery_iqd n FROM orders WHERE id=?', id);
  assert.ok(due > 0);
  assert.equal(count(w.raw, 'SELECT COUNT(*) n FROM finance_collections WHERE order_id=?', id), 0);
  await w.refused(await post(w.packer, `/api/orders/${id}/settlement`, { amountIqd: due, eventKey: 'manual' }), 403, 'FINANCIAL_SCOPE_REQUIRED', 'no manual settlement right');
  const body = await w.ok(await patch(w.packer, `/api/admin/orders/${id}`, { status: 'delivered', amount_iqd: 1, payer: 'bank', fee_iqd: 10 }), 'handover');
  assert.equal(body.held_for_owner, true);
  w.wage(id, 7500);
  assert.ok((await w.staffRows(id)).some(s => s.release_wait === 'self_marked' && s.available_iqd === 0));
  await w.ok(await w.move(w.fin, id, 'shipped'), 'walk back');
  await w.ok(await w.move(w.packer, id, 'delivered'), 'repeat delivery');
  assert.deepEqual(all(w.raw, 'SELECT payer,amount_iqd,fee_iqd,actor_id FROM finance_collections WHERE order_id=?', id),
    [{ payer: 'customer', amount_iqd: due, fee_iqd: 0, actor_id: 'packer' }]);
  assert.deepEqual(all(w.raw, "SELECT amount_iqd,actor_id,recorded_by FROM order_payment_settlements WHERE order_id=? AND kind='cod_collection'", id),
    [{ amount_iqd: due, actor_id: 'packer', recorded_by: 'system' }]);
  assert.equal(count(w.raw, "SELECT COUNT(*) n FROM audit_log WHERE action='finance.collection_recorded' AND actor_id='packer'"), 1);
  assert.equal(count(w.raw, `SELECT SUM(l.debit_iqd-l.credit_iqd) n FROM accounting_lines l JOIN accounting_entries e ON e.id=l.entry_id
    WHERE e.state='posted' AND l.account_code='1000' AND e.source_id IN (SELECT id FROM finance_collections WHERE order_id=?)`, id), due);
  assert.equal(count(w.raw, "SELECT COUNT(*) n FROM accounting_entries WHERE event_key=? AND state='posted'", `sale:${id}`), 1);
  assert.equal(count(w.raw, "SELECT COUNT(*) n FROM accounting_lines WHERE account_code='1100' AND debit_iqd>0"), 0);
});

test('cash pickup: stage handover takes only the remaining balances in each ledger', async () => {
  const w = world();
  w.raw.exec("UPDATE wallet_transactions SET amount=100 WHERE id='dep_b'");
  const id = await w.confirmed({ deliveryMethodId: 'pickup', useWallet: true });
  const due = count(w.raw, 'SELECT due_on_delivery_iqd n FROM orders WHERE id=?', id);
  assert.ok(count(w.raw, 'SELECT wallet_applied_iqd n FROM orders WHERE id=?', id) > 0);
  const plan = await planCollection(w.db, { id: 'prior-cash', orderId: id, payer: 'customer', amount: 1000, fee: 0, day: baghdadDay(), reference: '', categoryId: '', actor: 'boss' });
  assert.ok(!plan.already);
  await w.db.batch(plan.statements);
  await w.ok(await post(w.fin, `/api/orders/${id}/settlement`, { amountIqd: 500, eventKey: 'prior-payment' }), 'partial settlement');
  await w.ok(await patch(w.fin, `/api/admin/orders/${id}/stage`, { stage: 'delivered' }), 'stage handover');
  const replay = await w.ok(await post(w.fin, `/api/orders/${id}/settlement`, { amountIqd: 500, eventKey: 'prior-payment' }), 'manual retry');
  assert.equal(replay.settlement.duplicate, true);
  await w.refused(await post(w.fin, `/api/orders/${id}/settlement`, { amountIqd: 1, eventKey: 'late' }), 409, 'PICKUP_PAYMENT_CHANGED', 'second payment after handover');
  assert.equal(count(w.raw, "SELECT amount_iqd n FROM finance_collections WHERE order_id=? AND actor_id='fin'", id), due - 1000);
  assert.equal(count(w.raw, "SELECT amount_iqd n FROM order_payment_settlements WHERE order_id=? AND recorded_by='system' AND kind='cod_collection'", id), due - 500);
  assert.equal(count(w.raw, "SELECT COUNT(*) n FROM points_accruals WHERE order_id=? AND settled_at IS NOT NULL", id), 1);
});

test('cash pickup: no collection for prepaid, fee-waived courier or financed orders', async () => {
  const w = world();
  const prepaid = await w.confirmed({ deliveryMethodId: 'pickup', useWallet: true });
  const freeShipping = await w.confirmed();
  const financed = await w.confirmed({ deliveryMethodId: 'pickup' });
  w.raw.prepare("UPDATE orders SET shipping_iqd=0,delivery_waived=1 WHERE id=?").run(freeShipping);
  w.raw.prepare("UPDATE orders SET payment_method_id='bnpl',bnpl_due_iqd=total_iqd WHERE id=?").run(financed);
  for (const id of [prepaid, freeShipping, financed]) await w.ok(await w.move(w.packer, id, 'delivered'), 'ordinary delivery');
  assert.equal(count(w.raw, 'SELECT COUNT(*) n FROM finance_collections'), 0);
  assert.equal(count(w.raw, "SELECT COUNT(*) n FROM order_payment_settlements WHERE kind='cod_collection'"), 0);
});

test('cash pickup: a missing advance, closed period or payment race never leaves a partial handover', async () => {
  const w = world();
  const id = await w.confirmed({ deliveryMethodId: 'pickup' });
  const own = appAs(w.db, { ...PACKER, id: 'buyer', email: 'buyer@x.co' });
  await w.refused(await w.move(own, id, 'delivered'), 403, 'FORBIDDEN', 'the buyer cannot certify their own cash');
  w.raw.prepare('UPDATE orders SET wallet_applied_iqd=1,due_on_delivery_iqd=total_iqd-1 WHERE id=?').run(id);
  await w.refused(await w.move(w.owner, id, 'delivered'), 409, 'PICKUP_PAYMENT_MISMATCH', 'unpaid advance');
  w.raw.prepare('UPDATE orders SET wallet_applied_iqd=0,due_on_delivery_iqd=total_iqd WHERE id=?').run(id);
  w.raw.exec(`CREATE TRIGGER race_pickup AFTER INSERT ON order_delivery_marks BEGIN
    INSERT INTO order_payment_settlements(id,order_id,event_key,kind,amount_iqd,settled_at) VALUES ('race',NEW.order_id,'race','cod_collection',1,'now'); END;`);
  await w.refused(await w.move(w.owner, id, 'delivered'), 409, 'PICKUP_PAYMENT_CHANGED', 'racing payment');
  w.raw.prepare("INSERT INTO accounting_periods(month,closed_at,closed_by) VALUES (?, 'now','boss')").run(baghdadDay().slice(0,7));
  await w.refused(await w.move(w.owner, id, 'delivered'), 409, 'PERIOD_CLOSED', 'closed books');
  assert.equal(w.status(id).status, 'confirmed');
  assert.equal(count(w.raw, 'SELECT COUNT(*) n FROM order_delivery_marks'), 0);
  assert.equal(count(w.raw, 'SELECT COUNT(*) n FROM finance_collections'), 0);
  assert.equal(count(w.raw, "SELECT COUNT(*) n FROM order_payment_settlements WHERE kind='cod_collection'"), 0);
});

// ═══════════════════════════════════════════════ rule 1: the self-marked hold

test('a staff member marks their own wage order delivered (a prepaid order): delivered, the wage held «self_marked»; the owner’s confirm releases the same amount', async () => {
  const w = world();
  const id = await w.confirmed({ useWallet: true });
  assert.equal(row<{ due: number }>(w.raw, 'SELECT due_on_delivery_iqd AS due FROM orders WHERE id=?', id)?.due, 0, 'prepaid: nothing due at the door');
  const body = await w.ok(await w.move(w.packer, id, 'delivered'), 'the packer marks it delivered');
  assert.equal(body.held_for_owner, true);
  const before = w.status(id);
  assert.equal(before.status, 'delivered', 'the order IS delivered');
  const mark = row<{ id: string; actor_id: string; self_benefit: number; confirmed_at: string | null; marked_at: string }>(w.raw, 'SELECT * FROM order_delivery_marks WHERE order_id=?', id)!;
  assert.deepEqual([mark.actor_id, mark.self_benefit, mark.confirmed_at], ['packer', 1, null]);
  assert.ok(Math.abs(Date.parse(mark.marked_at) - Date.parse(String(before.delivered_at))) < 5000, 'the click is the delivery time');

  // Whatever wage the delivery wrote, plus this one: every packer row on the order waits whole.
  w.wage(id, 7500);
  const held = await w.staffRows(id);
  assert.ok(held.length >= 1);
  for (const s of held) {
    assert.equal(s.release_wait, 'self_marked', JSON.stringify(s));
    assert.equal(s.available_iqd, 0);
  }
  const amounts = held.map((s) => [s.id, s.amount_iqd, s.accrued_iqd]);
  const list = await pendingDeliveryMarks(w.db);
  assert.equal(list.length, 1);
  assert.equal(list[0].order_id, id);
  assert.equal(list[0].wage_iqd, held.reduce((n, s) => n + s.amount_iqd, 0));

  // Only the owner confirms: a financial admin hears OWNER_REQUIRED, an assistant FINANCIAL_SCOPE_REQUIRED.
  await assert.rejects(confirmDeliveryMark(w.env, { ...FIN, email_verified_at: '2026-01-01T00:00:00.000Z' } as unknown as SessionUser, mark.id), (e: { code?: string }) => e.code === 'OWNER_REQUIRED');
  await assert.rejects(confirmDeliveryMark(w.env, PACKER as unknown as SessionUser, mark.id), (e: { code?: string }) => e.code === 'FINANCIAL_SCOPE_REQUIRED');
  assert.equal((await post(w.stock.fin, `/f/delivery-marks/${mark.id}/confirm`, {})).status, 403, 'the finance workspace is the owner’s');

  await w.ok(await post(w.stock.owner, `/f/delivery-marks/${mark.id}/confirm`, {}), 'the owner confirms');
  const released = await w.staffRows(id);
  assert.deepEqual(released.map((s) => [s.id, s.amount_iqd, s.accrued_iqd]), amounts, 'the same rows, the same amounts');
  for (const s of released) {
    assert.notEqual(s.release_wait, 'self_marked');
    assert.equal(s.available_iqd, s.amount_iqd, 'prepaid goods: available at once once confirmed');
  }
  assert.equal(w.status(id).delivered_at, before.delivered_at, 'the confirmation never re-stamps the delivery');
  assert.equal((await pendingDeliveryMarks(w.db)).length, 0);
  assert.equal((await confirmDeliveryMark(w.env, { ...BOSS, email_verified_at: '2026-01-01T00:00:00.000Z' } as unknown as SessionUser, mark.id)).already, true, 'replay-safe');

  // Append-only: the confirmation was the one change ever allowed.
  assert.throws(() => w.raw.prepare("UPDATE order_delivery_marks SET confirmed_by='x' WHERE id=?").run(mark.id), /append-only/);
  assert.throws(() => w.raw.prepare('DELETE FROM order_delivery_marks WHERE id=?').run(mark.id), /append-only/);
});

test('the owner (or anyone the order does not pay) marking it delivered holds nothing', async () => {
  const w = world();
  const a = await w.confirmed({ useWallet: true });
  const body = await w.ok(await w.move(w.owner, a, 'delivered'), 'owner');
  assert.equal(body.held_for_owner, undefined);
  w.wage(a, 5000);
  assert.ok((await w.staffRows(a)).every((s) => s.release_wait !== 'self_marked'));
  assert.equal(row<{ n: number }>(w.raw, 'SELECT self_benefit AS n FROM order_delivery_marks WHERE order_id=?', a)?.n, 0);
  // The stage panel writes the mark too, and the fin admin is paid nothing by this order.
  const b = await w.confirmed();
  await w.ok(await patch(w.fin, `/api/admin/orders/${b}/stage`, { stage: 'delivered' }), 'stage panel');
  assert.deepEqual(row(w.raw, 'SELECT actor_id,self_benefit FROM order_delivery_marks WHERE order_id=?', b), { actor_id: 'fin', self_benefit: 0 });
});

test('an investor who marks an order of their own funded lot delivered: their profit and capital on it wait for the owner', async () => {
  const w = world();
  w.raw.exec(`INSERT INTO investment_contracts(id,incoming_id,user_id,name,principal_iqd,capital_share_bps,profit_share_bps,loss_share_bps,created_by,created_at,request_json)
    VALUES ('k_d39','inc_plain','investor','Investment',18000,10000,3500,0,'boss','now','{}')`);
  const id = await w.confirmed({ useWallet: true });
  await w.ok(await w.move(w.investor, id, 'delivered'), 'the investor marks it delivered');
  assert.equal(row<{ n: number }>(w.raw, 'SELECT self_benefit AS n FROM order_delivery_marks WHERE order_id=?', id)?.n, 1);
  const alloc = row<{ id: string }>(w.raw, 'SELECT id FROM order_item_inventory_allocations WHERE order_id=? LIMIT 1', id)!;
  assert.ok(alloc, 'the unit came from the funded lot');
  const fp = row<{ fp: string }>(w.raw, `SELECT ${investorFingerprintSql.replace(/\?1/g, `'${id}'`)} AS fp`)!.fp;
  w.raw.prepare(`INSERT OR REPLACE INTO investor_allocation_results(allocation_id,contract_id,profit_iqd,capital_iqd,loss_iqd,eligible,pending,snapshot,version) VALUES (?,?,3150,6000,0,1,0,?,1)`)
    .run(alloc.id, 'k_d39', JSON.stringify({ source_fingerprint: fp }));
  w.raw.exec(`INSERT OR REPLACE INTO finance_investor_earnings(id,user_id,contract_id,kind,title,amount_iqd,accrued_iqd,state,day,updated_at) VALUES
    ('invprofit:k_d39','investor','k_d39','investor_profit','Investment profit',3150,3150,'available',date('now'),'now'),
    ('invcapital:k_d39','investor','k_d39','investor_capital','Investment capital',6000,6000,'available',date('now'),'now')`);
  const read = async () => Object.fromEntries((await participantSources(w.db, 'investor')).filter((s) => s.kind !== 'staff' && s.contract_id === 'k_d39').map((s) => [s.kind, [s.amount_iqd, s.accrued_iqd]]));
  assert.deepEqual(await read(), { investor_profit: [0, 3150], investor_capital: [0, 6000] }, 'held: nothing withdrawable, the accrual unchanged');
  const mark = (await pendingDeliveryMarks(w.db))[0];
  assert.deepEqual([mark.investor_profit_iqd, mark.capital_iqd], [3150, 6000]);
  await w.ok(await post(w.stock.owner, `/f/delivery-marks/${mark.id}/confirm`, {}), 'confirm');
  assert.deepEqual(await read(), { investor_profit: [3150, 3150], investor_capital: [6000, 6000] }, 'released, the same figures');
});

// ═══════════════════════════════════════════════ rule 2: walk-backs and cancels

test('a walk-back without the financial scope is refused (both doors); a financial admin walks back; a cancel after delivery is the owner’s', async () => {
  const w = world();
  const id = await w.confirmed();
  await w.ok(await w.move(w.owner, id, 'delivered'), 'deliver');
  await w.refused(await w.move(w.packer, id, 'shipped'), 403, 'FINANCIAL_SCOPE_REQUIRED', 'status door');
  await w.refused(await patch(w.packer, `/api/admin/orders/${id}/stage`, { stage: 'out_for_delivery' }), 403, 'FINANCIAL_SCOPE_REQUIRED', 'stage panel');
  assert.equal(w.status(id).status, 'delivered', 'nothing moved');
  await w.ok(await w.move(w.fin, id, 'shipped'), 'the financial admin walks it back');
  assert.equal(count(w.raw, "SELECT COUNT(*) n FROM audit_log WHERE action='finance.order_walked_back' AND target=? AND actor_id='fin'", id), 1);
  // Now shipped, but delivered once: its cancel is the owner's.
  await w.refused(await w.move(w.fin, id, 'cancelled'), 403, 'OWNER_REQUIRED', 'fin cancels after delivery');
  await w.refused(await patch(w.packer, `/api/admin/orders/${id}/stage`, { stage: 'cancelled' }), 403, 'FINANCIAL_SCOPE_REQUIRED', 'packer cancels after delivery');
  await w.ok(await w.move(w.owner, id, 'cancelled'), 'the owner cancels');
  assert.equal(count(w.raw, "SELECT COUNT(*) n FROM audit_log WHERE action='finance.order_cancel_after_delivery' AND target=? AND actor_id='boss'", id), 1);
});

test('a cancel that returns wallet money needs the financial scope; an unpaid cash order stays on the desk', async () => {
  const w = world();
  const paid = await w.confirmed({ useWallet: true });
  await w.refused(await w.move(w.packer, paid, 'cancelled'), 403, 'FINANCIAL_SCOPE_REQUIRED', 'packer cancels a wallet order');
  assert.equal(w.status(paid).status, 'confirmed');
  await w.ok(await w.move(w.fin, paid, 'cancelled'), 'fin cancels it');
  const cash = await w.confirmed();
  await w.ok(await w.move(w.packer, cash, 'cancelled'), 'the desk cancels an unpaid order');
  assert.equal(count(w.raw, "SELECT COUNT(*) n FROM audit_log WHERE action='finance.order_cancel_refund' AND target=? AND actor_id='fin'", paid), 1);
  assert.equal(count(w.raw, "SELECT COUNT(*) n FROM audit_log WHERE action LIKE 'finance.order_cancel%' AND target=?", cash), 0);
});

test('money authority: the D39 acts', () => {
  const env = { INITIAL_ADMIN_EMAIL: 'boss@x.co' } as unknown as Env;
  for (const act of ['order_cancel_delivered', 'delivery_mark_confirm', 'courier_status_map'] as const) assert.ok(OWNER_ONLY_ACTS.has(act), act);
  for (const act of ['order_walk_back_delivered', 'order_cancel_refund', 'stock_write_off'] as const) {
    assert.equal(moneyAuthority(env, { ...FIN, email_verified_at: 'x' } as never, { act }).tier, 'financial');
    assert.throws(() => moneyAuthority(env, PACKER as never, { act }), (e: { code?: string }) => e.code === 'FINANCIAL_SCOPE_REQUIRED');
  }
});

// ═══════════════════════════════════════════════ rules 4 and 5: write-offs and counts

test('stock counts are off for an assistant until the owner allows them; even then a write-off is not theirs, and nobody writes off a lot they fund', async () => {
  const w = world();
  const down = () => ({ operation_id: crypto.randomUUID(), lot_id: 'lot_plain', counted_qty: 2 });
  assert.equal((await get(w.stock.packer, '/s/counts')).status, 403, 'counts are off for an assistant');
  w.raw.exec("INSERT INTO ops_permissions(user_id,capability,allowed) VALUES ('packer','count',1)");
  assert.equal((await get(w.stock.packer, '/s/counts')).status, 200, 'the owner allowed it');
  await w.refused(await post(w.stock.packer, '/s/lot-counts', down()), 403, 'FINANCIAL_SCOPE_REQUIRED', 'an assistant cannot write off');
  await w.refused(await post(w.stock.packer, '/stock/adjustments', { product_id: 'p_plain', scope: 'base', delta: -1, reason: 'damaged' }), 403, 'FINANCIAL_SCOPE_REQUIRED', 'nor by adjustment');

  // The financial admin funds this lot: refused on it, by lot count and by adjustment.
  w.raw.exec(`INSERT INTO investment_contracts(id,incoming_id,user_id,name,principal_iqd,capital_share_bps,profit_share_bps,loss_share_bps,created_by,created_at,request_json)
    VALUES ('k_fin','inc_plain','fin','Investment',18000,10000,3500,0,'boss','now','{}')`);
  await w.refused(await post(w.stock.fin, '/s/lot-counts', down()), 403, 'STOCK_WRITE_OFF_OWN_FUNDED', 'own funded lot');
  await w.refused(await post(w.stock.fin, '/stock/adjustments', { product_id: 'p_plain', scope: 'base', delta: -1, reason: 'damaged' }), 403, 'STOCK_WRITE_OFF_OWN_FUNDED', 'own funded lot, FIFO');
  assert.equal(row<{ q: number }>(w.raw, "SELECT qty_remaining AS q FROM inventory_lots WHERE id='lot_plain'")?.q, 3, 'nothing written off');

  // The owner may: and /lot-counts writes audit_log.
  const body = down();
  await w.ok(await post(w.stock.owner, '/s/lot-counts', body), 'the owner counts');
  assert.equal(count(w.raw, "SELECT COUNT(*) n FROM audit_log WHERE action='stock.lot_counted' AND target=? AND actor_id='boss'", body.operation_id), 1);
});

// ═══════════════════════════════════════════════ rule 6: the courier

test('only the owner maps courier statuses; a mapping never moves a delivered parcel, nor cancels one delivered once', async () => {
  const w = world();
  const now = new Date().toISOString();
  await upsertRemoteStatuses(w.db, 'alwaseet', [{ id: '17', text: 'راجع' }], now);
  await w.refused(await put(w.packer, '/api/admin/delivery/statuses/17', { stage: 'cancelled' }), 403, 'FINANCIAL_SCOPE_REQUIRED', 'assistant');
  await w.refused(await put(w.fin, '/api/admin/delivery/statuses/17', { stage: 'cancelled' }), 403, 'OWNER_REQUIRED', 'financial admin');
  await w.ok(await put(w.owner, '/api/admin/delivery/statuses/17', { stage: 'cancelled' }), 'the owner maps it');
  await setStatusMapping(w.db, 'alwaseet', '17', 'cancelled', now);

  const delivered = await w.confirmed();
  await w.ok(await w.move(w.owner, delivered, 'delivered'), 'deliver');
  w.raw.prepare("UPDATE orders SET delivery_provider='alwaseet',delivery_remote_id='AW-D39' WHERE id=?").run(delivered);
  const a = await syncOrderDelivery(w.env, new StubCourier('17'), delivered);
  assert.equal(a.outcome, 'unchanged', JSON.stringify(a));
  assert.equal(w.status(delivered).status, 'delivered', 'a delivered parcel stays delivered');

  const back = await w.confirmed();
  await w.ok(await w.move(w.owner, back, 'delivered'), 'deliver');
  await w.ok(await w.move(w.fin, back, 'shipped'), 'walk back');
  w.raw.prepare("UPDATE orders SET delivery_provider='alwaseet',delivery_remote_id='AW-D39' WHERE id=?").run(back);
  const b = await syncOrderDelivery(w.env, new StubCourier('17'), back);
  assert.deepEqual([b.outcome, b.error], ['error', COURIER_CANCEL_AFTER_DELIVERY], JSON.stringify(b));
  assert.equal(w.status(back).status, 'shipped', 'not cancelled: the owner decides');
});

// ═══════════════════════════════════════════════ rule 7: the finance activity

test('the finance activity shows delivery, walk-back, cancel with refund, write-off, lot count and mapping, each with who did it', async () => {
  const w = world();
  const id = await w.confirmed({ useWallet: true });
  await w.ok(await w.move(w.packer, id, 'delivered'), 'deliver');
  await w.ok(await w.move(w.fin, id, 'shipped'), 'walk back');
  await w.ok(await w.move(w.owner, id, 'cancelled'), 'cancel after delivery');
  await w.ok(await post(w.stock.owner, '/s/lot-counts', { operation_id: crypto.randomUUID(), lot_id: 'lot_plain', counted_qty: Number(row<{ q: number }>(w.raw, "SELECT qty_remaining AS q FROM inventory_lots WHERE id='lot_plain'")!.q) - 1 }), 'write-off');
  await upsertRemoteStatuses(w.db, 'alwaseet', [{ id: '4', text: 'تم' }], new Date().toISOString());
  await w.ok(await put(w.owner, '/api/admin/delivery/statuses/4', { stage: 'delivered' }), 'map');
  const day = new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
  const feed = await w.ok(await get(w.stock.owner, `/f/activity?from=${day}&to=${day}`), 'activity');
  const by = (action: string) => (feed.rows as Array<{ action: string; actor_id: string }>).filter((r) => r.action === action).map((r) => r.actor_id);
  assert.deepEqual(by('finance.order_delivered'), ['packer']);
  assert.deepEqual(by('finance.order_walked_back'), ['fin']);
  assert.deepEqual(by('finance.order_cancel_after_delivery'), ['boss']);
  assert.deepEqual(by('stock.lot_counted'), ['boss']);
  assert.deepEqual(by('delivery.status_map'), ['boss']);
  for (const a of ['finance.order_delivered', 'finance.order_walked_back', 'finance.order_cancel_refund', 'finance.order_cancel_after_delivery', 'finance.delivery_confirmed', ...ACTIVITY_STOCK_ACTIONS]) assert.ok(a in ACTION_WORDS, `${a} has words`);
  assert.ok(all(w.raw, "SELECT 1 FROM audit_log WHERE action='finance.order_cancel_after_delivery' AND json_extract(detail,'$.after_delivery')=1").length === 1);
});

// ═══════════════════════════════════════════════ security review of the F1 code (owner, 2026-12-14)

test('the mark’s owner exemption is the PROVEN owner: the owner’s address on an unverified row is judged like anyone the order pays', async () => {
  const w = world();
  // For this test the owner's address also holds the wage profile, so the order pays whoever clicks as «boss».
  w.raw.exec("UPDATE finance_staff SET user_id='boss' WHERE id='staff_hussein'");
  const unproven = { ...BOSS, email_verified_at: null };
  assert.equal(isProvenOwner(w.env, unproven), false);
  assert.equal(isProvenOwner(w.env, { ...BOSS, email_verified_at: '2026-01-01T00:00:00.000Z' }), true);
  assert.equal(isProvenOwner(w.env, { ...BOSS, role: 'customer' as never, email_verified_at: '2026-01-01T00:00:00.000Z' }), false, 'an admin row only');
  assert.equal(isProvenOwner(w.env, { ...BOSS, email_verified_at: '   ' }), false, 'a blank stamp is no stamp');

  const a = await w.confirmed();
  await w.ok(await w.move(appAs(w.db, unproven), a, 'delivered'), 'the unproven row marks it delivered');
  assert.deepEqual(row(w.raw, 'SELECT actor_id,self_benefit FROM order_delivery_marks WHERE order_id=?', a), { actor_id: 'boss', self_benefit: 1 }, 'held for the owner like any self-mark');

  const b = await w.confirmed();
  await w.ok(await w.move(w.owner, b, 'delivered'), 'the proven owner');
  assert.deepEqual(row(w.raw, 'SELECT actor_id,self_benefit FROM order_delivery_marks WHERE order_id=?', b), { actor_id: 'boss', self_benefit: 0 }, 'the proven owner is the one who confirms');
});

test('the stage door moves only the row it judged: another status or delivery stamp found by the move is RACED, nothing written', async () => {
  const w = world();
  const id = await w.confirmed();
  const before = row<Record<string, unknown>>(w.raw, 'SELECT status,stage,delivered_at,updated_at FROM orders WHERE id=?', id)!;
  // Judged as «pending», found «confirmed» (a move landed between the door's read and this one).
  const raced = await moveOrderStage(w.env, { orderId: id, to: 'cancelled', source: 'manual', changedBy: 'boss', expect: { status: 'pending', delivered_at: '' } });
  assert.deepEqual([raced.moved, raced.reason], [false, 'RACED']);
  // Same status, but a delivery stamp appeared (delivered and walked back in between): a cancel after delivery now.
  const stamped = await moveOrderStage(w.env, { orderId: id, to: 'cancelled', source: 'manual', changedBy: 'boss', expect: { status: 'confirmed', delivered_at: '2026-01-02T00:00:00.000Z' } });
  assert.deepEqual([stamped.moved, stamped.reason], [false, 'RACED']);
  assert.deepEqual(row(w.raw, 'SELECT status,stage,delivered_at,updated_at FROM orders WHERE id=?', id), before, 'nothing written');
  // The row as judged moves.
  const moved = await moveOrderStage(w.env, { orderId: id, to: 'cancelled', source: 'manual', changedBy: 'boss', expect: { status: 'confirmed', delivered_at: String(before.delivered_at ?? '') } });
  assert.equal(moved.moved, true, JSON.stringify(moved));
});

test('the status door’s flip is fenced on the delivery stamp it judged, not only the status', async () => {
  const w = world();
  const id = await w.confirmed();
  // A stamp written behind the door's back after its read cannot be simulated inside one request here, so the fence's
  // SQL is checked where it lives: both flips name the stamp.
  const src = (await import('node:fs')).readFileSync(new URL('../worker/routes/admin.ts', import.meta.url), 'utf8');
  const flips = src.match(/WHERE id = \? AND status = \? AND COALESCE\(delivered_at,''\) = \?`/g) ?? [];
  assert.equal(flips.length, 2, 'delivered and every other status');
  // And the ordinary path is unchanged.
  await w.ok(await w.move(w.owner, id, 'cancelled'), 'a plain cancel');
  assert.equal(w.status(id).status, 'cancelled');
});
