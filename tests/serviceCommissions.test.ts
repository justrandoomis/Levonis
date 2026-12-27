/**
 * «عمولات الموظفين» — SERVICE FUNDS, STAGE 2 (owner spec V1.0, 2026-12-01, §6–§9, §11, §16; DECISIONS row 373;
 * migration 0248; worker/lib/serviceCommissions.ts, serviceTasks.ts).
 *
 * The acceptance tests this stage owns (§16): 7,000 commission on a paid 10,000 inspection; an inspection inside a Smart
 * Package (proportional allocation → commission on the allocated amount); several employees splitting one task;
 * settlement + partial payout; cancellation / return reversal; unpaid COD → not payable; duplicate payments and repeated
 * syncs → nothing twice; an employee sees only his own and never approves his own; a rule change leaves historical
 * orders alone; the backfill of completed tasks is idempotent. Plus the inspection workflow: evidence required, a failed
 * inspection keeps blocking dispatch until the owner releases it with a reason, the customer's report.
 *
 * Every figure is invented. Run: node --import tsx --test tests/serviceCommissions.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, asD1, stubApp, get, post, json, count, row, all } from './fixtures/app';
import { adminFinanceOperationsRoutes } from '../worker/routes/adminFinanceOperations';
import { adminServiceFundsRoutes } from '../worker/routes/adminServiceFunds';
import { adminOrderServiceTaskRoutes } from '../worker/routes/adminPrinterServices';
import { financeEarningsRoutes } from '../worker/routes/financeEarnings';
import { drainServiceFunds, syncOrderServiceFunds } from '../worker/lib/serviceFunds';
import { commissionPool, commissionStatus, splitPool, syncOrderCommissions, type StatusInput } from '../worker/lib/serviceCommissions';
import { customerInspectionReports, customerMayViewInspectionFile, ownEvidenceKey } from '../worker/lib/serviceTasks';
import { inspectionChecklistFor, isMultiMaterialLine } from '../packages/contracts/src/inspectionChecklist';
import type { Env } from '../worker/lib/types';
import { CM } from '../src/lib/commissionStrings';
import { COMMISSION_WORDS } from '../worker/lib/financeStatements';
import { INSPECTION_ITEM_WORDS, INSPECTION_SERVICE_COPY } from '../packages/contracts/src/inspectionChecklist';

const CHOICE: Record<string, string> = { warranty: 'w12', care: 'c12', packaging: 'extra', inspection: 'full', academy: 'live_whatsapp' };
function snap(fees: Record<string, number>, pkg = 'custom') {
  const lines = Object.entries(fees).map(([service, fee]) => ({ service, choice: CHOICE[service], fee_iqd: fee }));
  if (!('packaging' in fees)) lines.push({ service: 'packaging', choice: 'standard', fee_iqd: 0 });
  if (!('academy' in fees)) lines.push({ service: 'academy', choice: 'recorded', fee_iqd: 0 });
  return JSON.stringify({ lines, fee_iqd: lines.reduce((t, l) => t + l.fee_iqd, 0), package: pkg, selection: { package: pkg } });
}

// ═══════════════════════════════════════════════ the arithmetic, pure

test('the pool: inspection 70% of collected gross, its expenses from Levonis’s share; packaging 50% of net, never negative', () => {
  const inspection = { employee_pct: 70, employee_fixed_iqd: null, basis: 'gross', expenses_from: 'levonis_share' };
  assert.deepEqual(commissionPool(inspection, 1, 10_000, 0), { kept: 10_000, pool: 7_000 }, '10,000 inspection → 7,000');
  assert.equal(commissionPool(inspection, 1, 10_000, 4_000).pool, 7_000, 'test filament comes off Levonis’s 3,000, never the employee');
  const packaging = { employee_pct: 50, employee_fixed_iqd: null, basis: 'net', expenses_from: 'pool' };
  assert.equal(commissionPool(packaging, 1, 100_000, 40_000).pool, 30_000, 'spec §5: 100,000 − 40,000 materials → 30,000 each');
  assert.equal(commissionPool(packaging, 1, 7_000, 9_000).pool, 0, 'a loss is the fund’s: no negative commission');
  assert.equal(commissionPool({ ...inspection, employee_fixed_iqd: 6_000 }, 1, 10_000, 0).pool, 6_000 + 2_800, 'fixed first, then the percent of the rest');
  assert.equal(commissionPool({ ...inspection, employee_fixed_iqd: 50_000 }, 1, 10_000, 0).pool, 10_000, 'never above what was kept');
});

test('the split: percents of the pool exact to the dinar, fixed first and scaled to the pool, the rest the shop’s', () => {
  assert.deepEqual([...splitPool(7_000, [{ staff_id: 'a', share_kind: 'pct', share_value: 60 }, { staff_id: 'b', share_kind: 'pct', share_value: 40 }])], [['a', 4_200], ['b', 2_800]]);
  assert.deepEqual([...splitPool(7_001, [{ staff_id: 'a', share_kind: 'pct', share_value: 50 }, { staff_id: 'b', share_kind: 'pct', share_value: 50 }])].reduce((t, [, v]) => t + v, 0), 7_001);
  assert.deepEqual([...splitPool(7_000, [{ staff_id: 'a', share_kind: 'fixed', share_value: 5_000 }, { staff_id: 'b', share_kind: 'pct', share_value: 100 }])], [['a', 5_000], ['b', 2_000]]);
  assert.deepEqual([...splitPool(7_000, [{ staff_id: 'a', share_kind: 'fixed', share_value: 6_000 }, { staff_id: 'b', share_kind: 'fixed', share_value: 6_000 }])], [['a', 3_500], ['b', 3_500]], 'never above the pool');
  assert.deepEqual([...splitPool(7_000, [{ staff_id: 'a', share_kind: 'pct', share_value: 50 }])], [['a', 3_500]], 'half the pool assigned: the other half stays the shop’s');
});

test('the statuses: exactly the spec’s eight, in order', () => {
  const base: StatusInput = { kind: 'inspection', task_status: 'open', work_status: 'assigned', order_status: 'processing', paid: false, approved: false, rejected: false, assigned: true, base: 10_000, accrued: null };
  assert.equal(commissionStatus(base), 'estimated');
  assert.equal(commissionStatus({ ...base, paid: true, order_status: 'delivered' }), 'pending_completion');
  assert.equal(commissionStatus({ ...base, task_status: 'done' }), 'pending_payment');
  assert.equal(commissionStatus({ ...base, task_status: 'done', paid: true }), 'pending_approval');
  assert.equal(commissionStatus({ ...base, task_status: 'done', paid: true, approved: true }), 'payable');
  assert.equal(commissionStatus({ ...base, task_status: 'done', paid: true, approved: true, accrued: { effective: 7_000, paid: 3_000 } }), 'partially_paid');
  assert.equal(commissionStatus({ ...base, task_status: 'done', paid: true, approved: true, accrued: { effective: 7_000, paid: 7_000 } }), 'paid');
  assert.equal(commissionStatus({ ...base, order_status: 'cancelled' }), 'reversed');
  assert.equal(commissionStatus({ ...base, task_status: 'done', work_status: 'overridden' }), 'reversed', 'a failed inspection released by override earns nothing');
  assert.equal(commissionStatus({ ...base, kind: 'packaging', task_status: 'done', paid: true, approved: true }), 'pending_completion', 'packaging waits for its materials (stage 3)');
});

test('the checklist adapts to the model; evidence keys must be the uploader’s own', () => {
  assert.equal(inspectionChecklistFor(false).includes('multi_material'), false);
  assert.equal(inspectionChecklistFor(true).length, 15);
  assert.equal(isMultiMaterialLine('Bambu Lab P1S', 'Combo'), true);
  assert.equal(isMultiMaterialLine('Bambu Lab A1 mini', 'Standard'), false);
  assert.equal(ownEvidenceKey('claims/u1/photos/abcd1234.jpg', 'u1'), 'claims/u1/photos/abcd1234.jpg');
  assert.equal(ownEvidenceKey('/api/devices/claim-files/claims/u1/video/abcd1234.mp4', 'u1'), 'claims/u1/video/abcd1234.mp4');
  assert.equal(ownEvidenceKey('claims/u2/photos/abcd1234.jpg', 'u1'), null, 'another uploader’s file');
  assert.equal(ownEvidenceKey('claims/u1/../x.jpg', 'u1'), null);
});

// ═══════════════════════════════════════════════ against the database

const OWNER = { id: 'admin', email: 'boss@x.co', role: 'admin' as const };
const SAJJAD = { id: 'sajjad', email: 'sajjad@x.co', role: 'admin' as const };
const HUSSEIN = { id: 'hussein', email: 'hussein@x.co', role: 'admin' as const };
function world() {
  const raw = freshDb();
  raw.exec(`INSERT INTO users(id,name,email,role) VALUES ('admin','المالك','boss@x.co','admin'),('sajjad','سجاد','sajjad@x.co','admin'),('hussein','حسين','hussein@x.co','admin'),('buyer','زبون','buyer@example.test','customer');
    UPDATE finance_staff SET user_id='sajjad' WHERE id='staff_sajjad';
    UPDATE finance_staff SET user_id='hussein' WHERE id='staff_hussein';
    INSERT INTO products(id,name,slug,price_iqd,stock,inventory_mode) VALUES ('printer','Printer','comm-printer',1000000,0,'BASE');`);
  const db = asD1(raw);
  const mount = (a: ReturnType<typeof stubApp>) => { a.route('/f', adminFinanceOperationsRoutes); a.route('/sf', adminServiceFundsRoutes); a.route('/t', adminOrderServiceTaskRoutes); a.route('/e', financeEarningsRoutes); };
  const owner = stubApp(db, OWNER, mount), sajjad = stubApp(db, SAJJAD, mount), hussein = stubApp(db, HUSSEIN, mount);
  const order = (id: string, o: { created?: string; status?: string; services: string; total?: number; coupon?: number; option?: string; tasks?: Array<'inspection' | 'packaging'> }) => {
    const total = o.total ?? 1_010_000, coupon = o.coupon ?? 0, status = o.status ?? 'processing';
    raw.prepare(`INSERT INTO orders(id,user_id,status,address_snapshot,delivery_method_id,delivery_method_snapshot,payment_method_id,subtotal_iqd,exchange_rate,total_iqd,due_on_delivery_iqd,gini_paid_iqd,shipping_iqd,created_at,delivered_at)
      VALUES (?,'buyer',?,'{}','standard','{}','cash',?,1500,?,?,0,0,?,NULL)`).run(id, status, total - coupon, total - coupon, total - coupon, o.created ?? '2026-11-25T10:00:00.000Z');
    raw.prepare(`INSERT INTO order_items(id,order_id,product_id,name_snapshot,option_snapshot,qty,unit_price_iqd,line_total_iqd,coupon_discount_iqd,cost_iqd,cost_basis,services_snapshot)
      VALUES (?,?,'printer','Bambu Lab P1S',?,1,?,?,?,500000,'snapshot',?)`).run(`${id}_l`, id, o.option ?? 'Standard', total, total, coupon, o.services);
    for (const kind of o.tasks ?? ['inspection']) raw.prepare(`INSERT INTO order_service_tasks(id,order_id,order_item_id,kind,choice,qty,note,status,created_at) VALUES (?,?,?,?,?,1,'n','open',?)`)
      .run(`${id}_${kind}`, id, `${id}_l`, kind, kind === 'inspection' ? 'full' : 'extra', o.created ?? '2026-11-25T10:00:00.000Z');
  };
  const deliver = (id: string) => raw.prepare("UPDATE orders SET status='delivered',delivered_at='2026-11-27T10:00:00.000Z' WHERE id=?").run(id);
  const collect = async (id: string) => {
    const total = count(raw, 'SELECT total_iqd n FROM orders WHERE id=?', id);
    const r = await post(owner, '/f/collections', { operation_id: crypto.randomUUID(), order_id: id, payer: 'courier', amount_iqd: total, collection_day: '2026-11-28' });
    assert.equal(r.status, 200, JSON.stringify(await json(r.clone())));
  };
  const comm = (taskId: string, staff = 'staff_sajjad') => {
    const r = row<{ status: string; amount_iqd: number; pool_iqd: number; base_iqd: number; cost_id: string | null; reason: string }>(raw,
      'SELECT status,amount_iqd,pool_iqd,base_iqd,cost_id,reason FROM service_commissions WHERE task_id=? AND staff_id=?', taskId, staff);
    assert.ok(r, `a commission row for ${taskId} / ${staff}`);
    return r;
  };
  const effective = (costId: string) => count(raw, 'SELECT c.amount_iqd+COALESCE((SELECT SUM(delta_iqd) FROM finance_cost_adjustments WHERE cost_id=c.id),0) n FROM finance_order_costs c WHERE c.id=?', costId);
  const files = (uid: string) => [
    { kind: 'printer_photo', key: `claims/${uid}/photos/front1234.jpg` }, { kind: 'test_print', key: `claims/${uid}/photos/bench1234.jpg` },
  ];
  const report = (uid: string, over: Record<string, unknown> = {}, multi = false) => ({
    checklist: inspectionChecklistFor(multi).map((key) => ({ key, result: 'pass' })), serial: '01P00A1234', notes: 'كل شيء سليم', test_object_included: true, files: files(uid), ...over,
  });
  return { raw, db, owner, sajjad, hussein, order, deliver, collect, comm, effective, report, env: { DB: db } as Env };
}

test('§16: a paid 10,000 inspection earns its inspector 7,000 — estimated, then pending payment while COD is uncollected, payable once collected and approved, accrued once', async () => {
  const w = world();
  w.order('o1', { services: snap({ inspection: 10_000 }) });
  await syncOrderServiceFunds(w.db, 'o1');
  // The old door no longer closes an inspection: the report does, with its evidence.
  const old = await post(w.sajjad, '/t/o1_inspection/done', { result_note: 'checked' });
  assert.equal((await json(old)).code, 'INSPECTION_REPORT_REQUIRED');
  assert.equal((await post(w.sajjad, '/t/o1_inspection/claim')).status, 200);
  assert.deepEqual({ ...w.comm('o1_inspection') }, { status: 'estimated', amount_iqd: 7_000, pool_iqd: 7_000, base_iqd: 10_000, cost_id: null, reason: '' });
  assert.equal((await json(await post(w.hussein, '/t/o1_inspection/claim'))).code, 'SERVICE_TASK_TAKEN', 'a claimed task is not taken from under its employee');
  assert.equal((await post(w.sajjad, '/t/o1_inspection/start')).status, 200);
  const bare = await post(w.sajjad, '/t/o1_inspection/inspection', w.report('sajjad', { files: [] }));
  assert.equal((await json(bare)).code, 'INSPECTION_EVIDENCE_REQUIRED', 'no photos, no pass');
  const half = await post(w.sajjad, '/t/o1_inspection/inspection', { ...w.report('sajjad'), checklist: [{ key: 'power_on', result: 'pass' }] });
  assert.equal((await json(half)).code, 'INSPECTION_CHECKLIST_INCOMPLETE');
  const foreign = await post(w.sajjad, '/t/o1_inspection/inspection', w.report('hussein'));
  assert.equal((await json(foreign)).code, 'INSPECTION_FILE_INVALID', 'evidence is the inspector’s own upload');
  const done = await json(await post(w.sajjad, '/t/o1_inspection/inspection', w.report('sajjad')));
  assert.equal(done.result, 'pass');
  assert.equal(done.tasks[0].work.work_status, 'completed');
  assert.equal(done.tasks[0].work.reports[0].files.length, 2);
  assert.equal(w.comm('o1_inspection').status, 'pending_payment');
  // Approved before the money: still waiting for the customer.
  const approved = await json(await post(w.owner, '/sf/commissions/approve', { task_ids: ['o1_inspection'] }));
  assert.deepEqual(approved.results, [{ task_id: 'o1_inspection', ok: true }]);
  w.deliver('o1');
  await syncOrderServiceFunds(w.db, 'o1');
  assert.equal(w.comm('o1_inspection').status, 'pending_payment', 'cash on delivery not collected: not payable');
  assert.equal(count(w.raw, "SELECT COUNT(*) n FROM finance_order_costs WHERE group_key='service_commission'"), 0);
  await w.collect('o1');
  await syncOrderServiceFunds(w.db, 'o1'); // the minute tick
  const c = w.comm('o1_inspection');
  assert.equal(c.status, 'payable');
  assert.equal(c.amount_iqd, 7_000);
  assert.ok(c.cost_id);
  assert.equal(w.effective(c.cost_id!), 7_000);
  const journal = all<{ account_code: string; debit_iqd: number; credit_iqd: number }>(w.raw, `SELECT l.account_code,l.debit_iqd,l.credit_iqd FROM accounting_lines l JOIN accounting_entries e ON e.id=l.entry_id WHERE e.event_key=? ORDER BY l.account_code`, `order-cost:${c.cost_id}`);
  assert.deepEqual(journal.map((l) => [l.account_code, l.debit_iqd, l.credit_iqd]), [['2100', 0, 7_000], ['5100', 7_000, 0]], 'Dr expense / Cr staff payables, once');
  // Re-runs, the tick twice, a duplicate collection hook: nothing written twice.
  await syncOrderServiceFunds(w.db, 'o1');
  await syncOrderCommissions(w.db, 'o1');
  await drainServiceFunds(w.env); await drainServiceFunds(w.env);
  assert.equal(count(w.raw, "SELECT COUNT(*) n FROM finance_order_costs WHERE group_key='service_commission'"), 1);
  assert.equal(count(w.raw, "SELECT COUNT(*) n FROM accounting_entries WHERE event_key LIKE 'order-cost:oc_scom%'"), 1);
  // The commission is the shop's cost, not the participants': the investor / staff profit fingerprints leave it out.
  assert.equal(count(w.raw, "SELECT COUNT(*) n FROM finance_order_costs WHERE group_key='service_commission' AND category_id='exp_service_commissions' AND state='approved'"), 1);
  assert.equal(count(w.raw, "SELECT COUNT(*) n FROM operating_expenses e JOIN finance_order_costs c ON c.expense_id=e.id WHERE c.category_id='exp_service_commissions' AND e.source='system'"), 1, 'the commission writer stamps its row (row 395)');
});

test('paying commissions cannot use a released wage to settle an unconfirmed delivery', async () => {
  const w = world();
  w.order('o1', { services: snap({ inspection: 10_000 }) });
  await syncOrderServiceFunds(w.db, 'o1');
  await post(w.sajjad, '/t/o1_inspection/claim');
  await post(w.sajjad, '/t/o1_inspection/inspection', w.report('sajjad'));
  await post(w.owner, '/sf/commissions/approve', { task_ids: ['o1_inspection'] });
  w.deliver('o1'); await w.collect('o1'); await syncOrderServiceFunds(w.db, 'o1');
  assert.equal(w.comm('o1_inspection').status, 'payable');
  w.order('o2', { services: snap({}), tasks: [] });
  w.deliver('o2');
  w.raw.exec(`INSERT INTO order_delivery_marks(id,order_id,actor_id,marked_at,self_benefit) VALUES ('m1','o1','sajjad','2026-11-27',1);
    INSERT INTO finance_order_costs(id,order_id,rule_id,rule_version,rule_name,group_key,staff_id,category_id,milestone,base_iqd,qty,amount_iqd,cost_day,state,snapshot)
    VALUES ('released','o2','fix',1,'Other','prep','staff_sajjad','exp_service_commissions','delivered',50000,1,7000,'2026-11-27','approved','{}')`);
  const payment = { operation_id: 'held-commission', staff_id: 'staff_sajjad', amount_iqd: 7000, method: 'cash', payment_day: '2026-11-29' };
  const denied = await post(w.owner, '/sf/commissions/payouts', payment);
  assert.equal((await json(denied)).code, 'PAYOUT_ABOVE_PAYABLE');
  assert.equal(count(w.raw, 'SELECT COUNT(*) n FROM finance_payment_allocations'), 0);
  w.raw.exec("UPDATE order_delivery_marks SET confirmed_by='admin',confirmed_at='2026-11-29' WHERE id='m1'");
  assert.equal((await post(w.owner, '/sf/commissions/payouts', payment)).status, 200);
});

test('§16: settlement + partial payouts settle the payable only — never above it, the same operation twice is one payout', async () => {
  const w = world();
  w.order('o1', { services: snap({ inspection: 10_000 }) });
  await syncOrderServiceFunds(w.db, 'o1');
  await post(w.sajjad, '/t/o1_inspection/claim');
  await post(w.sajjad, '/t/o1_inspection/inspection', w.report('sajjad'));
  await post(w.owner, '/sf/commissions/approve', { task_ids: ['o1_inspection'] });
  w.deliver('o1'); await w.collect('o1'); await syncOrderServiceFunds(w.db, 'o1');
  const over = await post(w.owner, '/sf/commissions/payouts', { operation_id: 'pay-over-1', staff_id: 'staff_sajjad', amount_iqd: 7_001, method: 'cash', payment_day: '2026-11-29' });
  assert.equal((await json(over)).code, 'PAYOUT_ABOVE_PAYABLE');
  assert.equal((await json(await post(w.owner, '/sf/commissions/payouts', { operation_id: 'pay-bank-1', staff_id: 'staff_sajjad', amount_iqd: 1_000, method: 'bank', payment_day: '2026-11-29' }))).code, 'REFERENCE_REQUIRED');
  const first = await post(w.owner, '/sf/commissions/payouts', { operation_id: 'pay-part-1', staff_id: 'staff_sajjad', amount_iqd: 3_000, method: 'cash', payment_day: '2026-11-29', note: 'أسبوعي' });
  assert.equal(first.status, 200, JSON.stringify(await json(first.clone())));
  assert.equal(w.comm('o1_inspection').status, 'partially_paid');
  const again = await json(await post(w.owner, '/sf/commissions/payouts', { operation_id: 'pay-part-1', staff_id: 'staff_sajjad', amount_iqd: 3_000, method: 'cash', payment_day: '2026-11-29' }));
  assert.equal(again.already, true, 'a double tap is the same payout');
  const p = row<{ method: string; actor_id: string; kind: string }>(w.raw, "SELECT method,actor_id,kind FROM finance_staff_payments WHERE id='pay-part-1'");
  assert.deepEqual({ ...p }, { method: 'cash', actor_id: 'admin', kind: 'payment' }, 'the method and the approving admin');
  const rest = await post(w.owner, '/sf/commissions/payouts', { operation_id: 'pay-rest-1', staff_id: 'staff_sajjad', amount_iqd: 4_000, method: 'zaincash', reference: 'ZC-778', payment_day: '2026-11-30' });
  assert.equal(rest.status, 200);
  assert.equal(w.comm('o1_inspection').status, 'paid');
  assert.equal(count(w.raw, "SELECT COALESCE(SUM(amount_iqd),0) n FROM finance_payment_allocations WHERE payment_id IN ('pay-part-1','pay-rest-1')"), 7_000);
  // Payment settles the payable: Dr 2100 / Cr 1000, no expense again.
  assert.equal(count(w.raw, "SELECT COALESCE(SUM(l.debit_iqd),0) n FROM accounting_lines l JOIN accounting_entries e ON e.id=l.entry_id WHERE e.event_key IN ('staff-payment:pay-part-1','staff-payment:pay-rest-1') AND l.account_code='2100'"), 7_000);
  assert.equal(count(w.raw, "SELECT COUNT(*) n FROM accounting_lines l JOIN accounting_entries e ON e.id=l.entry_id WHERE e.event_key LIKE 'staff-payment:pay-%' AND l.account_code='5100'"), 0);
  // The statements: the owner's workbook and page; the employee's own.
  const xlsx = await get(w.owner, '/sf/commissions/statement.xlsx?staff=staff_sajjad&from=2026-11-22&to=2026-12-31');
  assert.equal(xlsx.status, 200);
  assert.match(xlsx.headers.get('content-type') ?? '', /spreadsheet/);
  const page = await (await get(w.owner, '/sf/commissions/statement/print?staff=staff_sajjad&lang=ckb')).text();
  assert.match(page, /کەشفی کۆمیسیۆنی خزمەتگوزارییەکان/);
  const ownPage = await get(w.sajjad, '/e/commissions/statement/print?lang=en');
  assert.equal(ownPage.status, 200);
  const ownText = await ownPage.text();
  assert.doesNotMatch(ownText, /Employees’ pool|>Base</, 'his copy carries his share and its money, never the shop’s base or pool');
  assert.match(page, /بەشی کارمەندان/, 'the owner’s copy has the pool');
  // The wallet: his own money, and only his.
  const mine = await json(await get(w.sajjad, '/e/commissions'));
  assert.equal(mine.summary.earned_iqd, 7_000);
  assert.equal(mine.summary.paid_iqd, 7_000);
  assert.equal(mine.summary.payable_iqd, 0);
  assert.equal(mine.summary.by_service.inspection.tasks, 1);
  assert.equal(mine.rows[0].status, 'paid');
  assert.equal('pool_iqd' in mine.rows[0], false, 'the pool and the base are the shop’s figures');
  const his = await json(await get(w.hussein, '/e/commissions'));
  assert.equal(his.summary, null, 'Hussein sees none of Sajjad’s commissions');
  assert.deepEqual(his.rows, []);
});

test('§16: an inspection inside a discounted Smart Package earns on its allocated share; several employees split it; nobody sets his own share', async () => {
  const w = world();
  // A 1,010,000 line with a 101,000 coupon: services = ⌊909,000 × 10,000 / 1,010,000⌋ = 9,000 → pool 6,300.
  w.order('pk', { services: snap({ inspection: 10_000 }, 'smart'), coupon: 101_000 });
  await syncOrderServiceFunds(w.db, 'pk');
  assert.equal(count(w.raw, "SELECT allocated_iqd n FROM order_service_allocations WHERE order_id='pk' AND service_key='inspection'"), 9_000);
  const self = await post(w.sajjad, '/t/pk_inspection/assign', { assignees: [{ staff_id: 'staff_sajjad', share_kind: 'pct', share_value: 100 }] });
  assert.equal(self.status, 403, 'an employee never sets his own share');
  const other = await post(w.hussein, '/t/pk_inspection/assign', { assignees: [{ staff_id: 'staff_sajjad', share_kind: 'pct', share_value: 100 }] });
  assert.equal(other.status, 403, 'nor moves anyone’s: only the manager assigns');
  const over = await post(w.owner, '/t/pk_inspection/assign', { assignees: [{ staff_id: 'staff_sajjad', share_kind: 'pct', share_value: 70 }, { staff_id: 'staff_hussein', share_kind: 'pct', share_value: 40 }] });
  assert.equal((await json(over)).code, 'SERVICE_TASK_SHARES_OVER_100');
  const above = await post(w.owner, '/t/pk_inspection/assign', { assignees: [{ staff_id: 'staff_sajjad', share_kind: 'fixed', share_value: 7_000 }] });
  assert.equal((await json(above)).code, 'SERVICE_TASK_ABOVE_POOL', 'fixed shares never above the pool');
  const ok = await json(await post(w.owner, '/t/pk_inspection/assign', { assignees: [{ staff_id: 'staff_sajjad', share_kind: 'pct', share_value: 60 }, { staff_id: 'staff_hussein', share_kind: 'pct', share_value: 40 }] }));
  assert.deepEqual(ok.tasks[0].work.assignees.map((a: { staff_id: string; share_value: number }) => [a.staff_id, a.share_value]), [['staff_hussein', 40], ['staff_sajjad', 60]]);
  assert.equal(w.comm('pk_inspection').pool_iqd, 6_300);
  assert.equal(w.comm('pk_inspection').amount_iqd, 3_780);
  assert.equal(w.comm('pk_inspection', 'staff_hussein').amount_iqd, 2_520);
  await post(w.sajjad, '/t/pk_inspection/inspection', w.report('sajjad'));
  w.deliver('pk'); await w.collect('pk');
  // Hussein is the owner's account here too: he may not approve a task he is on.
  w.raw.exec("UPDATE finance_staff SET user_id=NULL WHERE id='staff_hussein'; UPDATE finance_staff SET user_id='admin' WHERE id='staff_hussein'");
  const own = await json(await post(w.owner, '/sf/commissions/approve', { task_ids: ['pk_inspection'] }));
  assert.deepEqual(own.results, [{ task_id: 'pk_inspection', ok: false, code: 'OWN_TASK' }]);
  w.raw.exec("UPDATE finance_staff SET user_id='hussein' WHERE id='staff_hussein'");
  assert.equal((await post(w.sajjad, '/sf/commissions/approve', { task_ids: ['pk_inspection'] })).status, 403, 'an employee approves nothing (the funds door is the owner’s)');
  assert.equal((await get(w.sajjad, '/sf/commissions')).status, 403, 'nor sees anyone’s commissions');
  await post(w.owner, '/sf/commissions/approve', { task_ids: ['pk_inspection'] });
  await syncOrderServiceFunds(w.db, 'pk');
  assert.equal(w.comm('pk_inspection').status, 'payable');
  assert.equal(w.effective(w.comm('pk_inspection').cost_id!) + w.effective(w.comm('pk_inspection', 'staff_hussein').cost_id!), 6_300, 'the two shares are the whole pool');
  const all = await json(await get(w.owner, '/sf/commissions'));
  assert.equal(all.summaries.length, 2);
  const overview = await json(await get(w.owner, '/sf/overview?from=2026-11-01&to=2026-11-30'));
  const fund = overview.funds.find((f: { code: string }) => f.code === 'printer_inspection');
  assert.equal(fund.figures.commissions_earned_iqd, 6_300);
  assert.equal(fund.figures.retained_iqd, 9_000 - 6_300, 'Levonis keeps the rest of the fund’s net');
});

test('§16: a cancel after the commission accrued reverses it with a reversal row and the reverse journal — what was paid stays as debt', async () => {
  const w = world();
  w.order('rv', { services: snap({ inspection: 10_000 }) });
  await syncOrderServiceFunds(w.db, 'rv');
  await post(w.sajjad, '/t/rv_inspection/claim');
  await post(w.sajjad, '/t/rv_inspection/inspection', w.report('sajjad'));
  await post(w.owner, '/sf/commissions/approve', { task_ids: ['rv_inspection'] });
  w.deliver('rv'); await w.collect('rv'); await syncOrderServiceFunds(w.db, 'rv');
  await post(w.owner, '/sf/commissions/payouts', { operation_id: 'pay-rv-0001', staff_id: 'staff_sajjad', amount_iqd: 2_000, method: 'cash', payment_day: '2026-11-29' });
  const costId = w.comm('rv_inspection').cost_id!;
  w.raw.prepare("UPDATE orders SET status='cancelled' WHERE id='rv'").run();
  await syncOrderServiceFunds(w.db, 'rv');
  const c = w.comm('rv_inspection');
  assert.equal(c.status, 'reversed');
  assert.equal(c.reason, 'order cancelled');
  assert.equal(c.amount_iqd, 7_000, 'the row shows what was reversed');
  assert.equal(w.effective(costId), 0, 'the accrual is taken to 0 by an adjustment, never deleted');
  assert.equal(count(w.raw, 'SELECT COUNT(*) n FROM finance_order_costs WHERE id=?', costId), 1);
  assert.equal(count(w.raw, "SELECT COALESCE(SUM(l.debit_iqd),0) n FROM accounting_lines l JOIN accounting_entries e ON e.id=l.entry_id WHERE e.event_key LIKE 'svc-commission-adjust:%' AND l.account_code='2100'"), 7_000);
  const mine = await json(await get(w.sajjad, '/e/commissions'));
  assert.equal(mine.summary.debt_iqd, 2_000, 'the part already paid is his debt, as for any wage');
  await syncOrderServiceFunds(w.db, 'rv');
  assert.equal(count(w.raw, 'SELECT COUNT(*) n FROM finance_cost_adjustments WHERE cost_id=?', costId), 1, 'reversed once');
});

test('a failed inspection keeps blocking dispatch until the owner releases it with a reason; its commission is reversed; a pass resolves it instead', async () => {
  const w = world();
  w.order('fx', { services: snap({ inspection: 10_000 }), option: 'Combo' });
  w.order('fy', { services: snap({ inspection: 10_000 }) });
  await syncOrderServiceFunds(w.db, 'fx'); await syncOrderServiceFunds(w.db, 'fy');
  await post(w.sajjad, '/t/fx_inspection/claim');
  const noAms = await post(w.sajjad, '/t/fx_inspection/inspection', w.report('sajjad'));
  assert.equal((await json(noAms)).code, 'INSPECTION_CHECKLIST_INCOMPLETE', 'a Combo is asked about its AMS');
  const failed = await json(await post(w.sajjad, '/t/fx_inspection/inspection', w.report('sajjad', {
    checklist: inspectionChecklistFor(true).map((key) => ({ key, result: key === 'extrusion' ? 'fail' : 'pass' })), defects: 'انسداد في الفوهة', files: [{ kind: 'defect', key: 'claims/sajjad/photos/nozz1234.jpg' }],
  }, true)));
  assert.equal(failed.result, 'fail');
  assert.equal(failed.tasks[0].status, 'open');
  assert.equal(failed.tasks[0].work.work_status, 'failed');
  assert.throws(() => w.deliver('fx'), /INSPECTION_NOT_DONE/, 'the dispatch gate still holds');
  assert.equal((await post(w.sajjad, '/t/fx_inspection/override', { reason: 'الزبون وافق' })).status, 403, 'only the owner releases');
  assert.equal((await json(await post(w.owner, '/t/fx_inspection/override', { reason: '' }))).code, 'OVERRIDE_REASON_REQUIRED');
  const released = await json(await post(w.owner, '/t/fx_inspection/override', { reason: 'الزبون وافق على الاستلام بعد إبلاغه' }));
  assert.equal(released.tasks[0].work.work_status, 'overridden');
  assert.equal(count(w.raw, "SELECT COUNT(*) n FROM audit_log WHERE action='order_service_task.inspection_overridden'"), 1);
  w.deliver('fx');
  assert.equal(w.comm('fx_inspection').status, 'reversed');
  // The other: failed, then a passing re-inspection resolves it.
  await post(w.sajjad, '/t/fy_inspection/claim');
  await post(w.sajjad, '/t/fy_inspection/inspection', w.report('sajjad', { checklist: inspectionChecklistFor(false).map((key) => ({ key, result: key === 'screen' ? 'fail' : 'pass' })), defects: 'شاشة لا تستجيب', files: [{ kind: 'defect', key: 'claims/sajjad/photos/scrn1234.jpg' }] }));
  const pass = await json(await post(w.sajjad, '/t/fy_inspection/inspection', w.report('sajjad')));
  assert.equal(pass.tasks[0].work.reports.length, 2);
  assert.equal(pass.tasks[0].status, 'done');
  w.deliver('fy');
  // The customer's report: the passing one only, its photos his to open; nobody else's.
  const reports = await customerInspectionReports(w.db, 'fy');
  assert.equal(reports.length, 1);
  assert.equal(reports[0].test_object_included, true);
  assert.equal(reports[0].serial, '01P00A1234');
  assert.equal(reports[0].photos.length, 2);
  assert.equal(await customerMayViewInspectionFile(w.db, 'claims/sajjad/photos/front1234.jpg', 'buyer'), true);
  assert.equal(await customerMayViewInspectionFile(w.db, 'claims/sajjad/photos/scrn1234.jpg', 'buyer'), false, 'a defect photo stays internal');
  assert.equal(await customerMayViewInspectionFile(w.db, 'claims/sajjad/photos/front1234.jpg', 'someone'), false);
  assert.deepEqual(await customerInspectionReports(w.db, 'fx'), [], 'a released (failed) inspection shows no report');
});

test('§16: a rule change after an order was placed never moves its commission; a later order takes the new rule', async () => {
  const w = world();
  w.order('h1', { services: snap({ inspection: 10_000 }), created: '2026-11-25T10:00:00.000Z' });
  await syncOrderServiceFunds(w.db, 'h1');
  const r = await post(w.owner, '/sf/funds/sfund_printer_inspection/rules', { employee_pct: 50, levonis_pct: 50, reserve_pct: 0, basis: 'gross', expenses_from: 'levonis_share' });
  assert.equal(r.status, 200);
  w.order('h2', { services: snap({ inspection: 10_000 }), created: new Date(Date.now() + 60_000).toISOString() });
  await syncOrderServiceFunds(w.db, 'h2');
  await post(w.sajjad, '/t/h1_inspection/claim'); await post(w.sajjad, '/t/h2_inspection/claim');
  assert.equal(w.comm('h1_inspection').amount_iqd, 7_000, 'placed under version 1: 70%');
  assert.equal(w.comm('h2_inspection').amount_iqd, 5_000, 'placed under version 2: 50%');
});

test('§16: the backfill — tasks completed since 2026-11-22 are given to whoever completed them, wait for approval, and accrue once', async () => {
  const w = world();
  w.order('bf', { services: snap({ inspection: 10_000, packaging: 7_000 }), tasks: ['inspection', 'packaging'] });
  // Done before stage 2, through the old door, by Sajjad's account.
  w.raw.exec("UPDATE order_service_tasks SET status='done',result_note='checked',done_by='sajjad',done_at='2026-11-26T09:00:00.000Z' WHERE order_id='bf'");
  w.deliver('bf'); await w.collect('bf');
  const env = w.env;
  await drainServiceFunds(env); await drainServiceFunds(env); await drainServiceFunds(env);
  assert.equal(count(w.raw, "SELECT COUNT(*) n FROM service_task_assignments WHERE order_id='bf' AND staff_id='staff_sajjad' AND assigned_by='system:completed_by'"), 2);
  assert.equal(w.comm('bf_inspection').status, 'pending_approval', 'the owner approves before it is payable');
  const pack = w.comm('bf_packaging');
  assert.equal(pack.status, 'pending_completion', 'packaging waits for its materials’ cost (stage 3)');
  assert.equal(pack.amount_iqd, 3_500, 'its estimate: 50% of the collected 7,000 less recorded costs');
  const queue = await json(await get(w.owner, '/sf/commissions/approvals'));
  assert.deepEqual(queue.tasks.map((t: { id: string }) => t.id).sort(), ['bf_inspection', 'bf_packaging']);
  await post(w.owner, '/sf/commissions/approve', { task_ids: ['bf_inspection', 'bf_packaging'] });
  await drainServiceFunds(env); await syncOrderServiceFunds(w.db, 'bf'); await syncOrderServiceFunds(w.db, 'bf');
  assert.equal(w.comm('bf_inspection').status, 'payable');
  assert.equal(w.comm('bf_packaging').status, 'pending_completion', 'approved, but packaging never becomes payable before stage 3');
  assert.equal(count(w.raw, "SELECT COUNT(*) n FROM finance_order_costs WHERE order_id='bf' AND group_key='service_commission'"), 1);
  assert.equal(count(w.raw, "SELECT COUNT(*) n FROM service_commissions WHERE order_id='bf'"), 2);
  // An accrued commission keeps its people, even before an approval would (approval_required 0 is not the seed, so use the trigger).
  assert.throws(() => w.raw.exec("DELETE FROM service_task_assignments WHERE task_id='bf_inspection'"), /SERVICE_TASK_APPROVED/);
  // An approved task keeps its people.
  assert.equal((await json(await post(w.owner, '/t/bf_inspection/assign', { assignees: [{ staff_id: 'staff_hussein', share_kind: 'pct', share_value: 100 }] }))).code, 'SERVICE_TASK_APPROVED');
});

test('the rows are records: an accrued commission is never deleted, a review or a report never edited', () => {
  const w = world();
  w.order('im', { services: snap({ inspection: 10_000 }) });
  w.raw.exec(`INSERT INTO service_task_reviews(id,task_id,order_id,decision,note,actor_id,created_at) VALUES ('rv1','im_inspection','im','rejected','bad','admin','2026-11-26')`);
  assert.throws(() => w.raw.exec("UPDATE service_task_reviews SET decision='approved' WHERE id='rv1'"), /SERVICE_TASK_RECORD_IMMUTABLE/);
  assert.throws(() => w.raw.exec("DELETE FROM service_task_reviews WHERE id='rv1'"), /SERVICE_TASK_RECORD_IMMUTABLE/);
  assert.throws(() => w.raw.exec(`INSERT INTO service_task_reviews(id,task_id,order_id,decision,note,actor_id,created_at) VALUES ('rv2','im_inspection','im','override','','admin','2026-11-26')`), /CHECK/, 'an override names its reason');
  assert.throws(() => w.raw.exec(`INSERT INTO service_task_assignments(task_id,order_id,staff_id,share_kind,share_value,assigned_by,assigned_at) VALUES
    ('im_inspection','im','staff_sajjad','pct',70,'admin','x'),('im_inspection','im','staff_hussein','pct',40,'admin','x')`), /SERVICE_TASK_SHARES_OVER_100/);
});

test('every word of stage 2 is in three languages, and no Sorani slot is the Arabic pasted across (DECISIONS row 183)', () => {
  const tables: Array<[string, Record<string, readonly [string, string, string]>]> = [['CM', CM], ['COMMISSION_WORDS', COMMISSION_WORDS], ['INSPECTION_ITEM_WORDS', INSPECTION_ITEM_WORDS], ['copy', { copy: INSPECTION_SERVICE_COPY }]];
  for (const [name, t] of tables) for (const [k, [ar, en, ckb]] of Object.entries(t)) {
    assert.ok(ar && en && ckb, `${name}.${k}`);
    if (/[؀-ۿ]/.test(ar) && ar.length > 4) assert.notEqual(ckb, ar, `${name}.${k}: Sorani is not the Arabic`);
  }
});
