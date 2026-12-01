/**
 * THE OWNER'S WAGE AUDIT (owner ruling 3, 2026-12-01; DECISIONS row 379; migration 0249; worker/lib/wageAudit.ts).
 *
 * A dry run first: missing, wrong, duplicate, settled, orphan and the silent assignment gap are reported and nothing
 * moves; the run is idempotent and owner-only. The owner's approval only appends (an adjustment keyed
 * audit:<run>:<finding>, or the missing row) with its journal and audit entry; a cut below what was paid is netted
 * only when the owner ticks it; a decided finding is final. And the manual reverse (brief §C4) no longer breaks the
 * order's reconcile. Owner ruling 4: a wage and a service commission on one line are never a duplicate.
 *
 * Every figure is invented. Run: node --import tsx --test tests/wageAudit.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { all, count, freshDb, asD1, get, json, post, row, stubApp } from './fixtures/app';
import { continueStaffReconciliation } from '../worker/lib/financeStaffAccrual';
import { runOrderFinancialEffects } from '../worker/lib/orderFinance';
import { reconcileFinanceOrder } from '../worker/lib/financeReconcile';
import { compareTargets, duplicateFindings } from '../worker/lib/wageAudit';
import { adminFinanceOperationsRoutes } from '../worker/routes/adminFinanceOperations';
import { adminFinancePeopleRoutes } from '../worker/routes/adminFinancePeople';
import type { WageTarget } from '../worker/lib/financeWageCalculation';
import type { Env } from '../worker/lib/types';

async function setup() {
  const raw = freshDb();
  raw.exec(`INSERT INTO users(id,email,name,role,admin_scope) VALUES ('boss','boss@x.co','Owner','admin','full'),('hussein','hussein@x.co','Hussein','admin','assistant'),('buyer','buyer@x.co','Buyer','customer',NULL);
    UPDATE finance_staff SET user_id='hussein',start_work_date='2026-09-01' WHERE id='staff_hussein';
    INSERT INTO products(id,name,slug,price_iqd,product_cost_iqd) VALUES ('p','Printer','audit-printer',50000,20000);`);
  const db = asD1(raw), env = { DB: db } as Env;
  const app = (id: string, scope: string) => stubApp(db, { id, email: `${id}@x.co`, role: 'admin', admin_scope: scope }, (a) => {
    a.route('/operations', adminFinanceOperationsRoutes); a.route('/people', adminFinancePeopleRoutes);
  });
  const boss = app('boss', 'full'), self = app('hussein', 'assistant');
  for (const rule of [{ basis: 'order', amount: 2500, group_key: 'replies' }, { basis: 'order', amount: 1000, group_key: 'packing', requires_assignment: true }]) {
    const r = await post(boss, '/operations/rules', { staff_id: 'staff_hussein', milestone: 'delivered', ...rule });
    assert.equal(r.status, 200, JSON.stringify(await json(r)));
  }
  for (let i = 0; i < 20; i++) if ((await continueStaffReconciliation(env, 'staff_hussein'))?.state === 'complete') break;
  const insertOrder = (id: string) => {
    raw.prepare(`INSERT INTO orders(id,user_id,status,address_snapshot,delivery_method_id,delivery_method_snapshot,payment_method_id,subtotal_iqd,exchange_rate,total_iqd,due_on_delivery_iqd,created_at,delivered_at)
      VALUES (?,'buyer','delivered','{}','standard','{}','cash',50000,1500,50000,50000,'2026-10-01T10:00:00.000Z','2026-10-16T10:00:00.000Z')`).run(id);
    raw.prepare(`INSERT INTO order_items(id,order_id,product_id,name_snapshot,qty,unit_price_iqd,line_total_iqd,cost_iqd,cost_basis) VALUES (?,?,'p','Printer',1,50000,50000,20000,'snapshot')`).run(`line:${id}`, id);
  };
  const delivered = async (id: string) => { insertOrder(id); await runOrderFinancialEffects(env, id, 'delivered'); };
  const wage = (id: string) => row<{ id: string; effective: number; state: string }>(raw, `SELECT c.id,c.state,c.amount_iqd+COALESCE((SELECT SUM(delta_iqd) FROM finance_cost_adjustments a WHERE a.cost_id=c.id),0) effective
    FROM finance_order_costs c WHERE c.order_id=? AND c.staff_id='staff_hussein' AND c.group_key='replies'`, id);
  const nudge = (costId: string, delta: number) => {
    const before = row<{ e: number }>(raw, 'SELECT amount_iqd+COALESCE((SELECT SUM(delta_iqd) FROM finance_cost_adjustments WHERE cost_id=c.id),0) e FROM finance_order_costs c WHERE id=?', costId)!.e;
    raw.prepare(`INSERT INTO finance_cost_adjustments(id,cost_id,kind,delta_iqd,before_iqd,after_iqd,adjustment_day,created_at) VALUES (?,?,'recalculation',?,?,?,'2026-10-20','2026-10-20T00:00:00.000Z')`).run(`nudge:${costId}:${delta}`, costId, delta, before, before + delta);
  };
  const audit = async (op: string) => {
    let r = await json(await post(boss, '/people/staff/staff_hussein/audit', { operation_id: op }));
    assert.equal(r.success, true, JSON.stringify(r));
    let run = r.run;
    for (let i = 0; i < 30 && run.state !== 'complete'; i++) run = (await json(await post(boss, `/people/audit/${run.id}/continue`, {}))).run;
    assert.equal(run.state, 'complete');
    r = await json(await get(boss, `/people/audit/${run.id}`));
    return r as { run: { id: string; orders_seen: number }; findings: Array<{ id: string; class: string; order_id: string; cost_id: string | null; expected_iqd: number | null; recorded_iqd: number | null; paid_iqd: number; evidence: Record<string, unknown>; state: string }> };
  };
  const money = () => ({ adjustments: count(raw, 'SELECT COUNT(*) n FROM finance_cost_adjustments'), costs: count(raw, 'SELECT COUNT(*) n FROM finance_order_costs'), lines: count(raw, 'SELECT COUNT(*) n FROM accounting_lines') });
  const balanced = () => count(raw, 'SELECT COALESCE(SUM(debit_iqd-credit_iqd),0) n FROM accounting_lines');
  return { raw, db, env, boss, self, insertOrder, delivered, wage, nudge, audit, money, balanced };
}

// ═══════════════════════════════════════════════ the comparison, pure

const rule = { id: 'r1', name: 'ردود', group_key: 'replies', milestone: 'delivered', basis: 'order' } as WageTarget['rule'];
const cost = (o: Partial<Parameters<typeof duplicateFindings>[2][number]>) => ({ id: 'c', staff_id: 's1', rule_id: 'r1', rule_name: 'ردود', group_key: 'replies', milestone: 'delivered', order_item_id: null, state: 'due', effective_iqd: 2500, paid_iqd: 0, held_iqd: 0, settled: 0, ...o });

test('pure: a settled row is reported as settled, a planner-less row on an order no longer delivered as an orphan', () => {
  const settled = cost({ id: 'cs', settled: 1, effective_iqd: 0 });
  const out = compareTargets('o', '2026-11-01', [{ cost: { id: 'cs' } as WageTarget['cost'], rule, line_id: null, amount: 2500, qty: 1, base_iqd: 0, manual: false, line_ids: [] }], [settled], new Set(['r1']), true);
  assert.deepEqual(out.map((f) => [f.class, f.expected_iqd, f.recorded_iqd]), [['settled', 2500, 0]]);
  const orphan = compareTargets('o', null, [], [cost({ id: 'co', rule_id: 'legacy' })], new Set(), false);
  assert.deepEqual(orphan.map((f) => [f.class, f.expected_iqd]), [['orphan', 0]]);
  assert.deepEqual(compareTargets('o', '2026-11-01', [], [cost({ id: 'co', rule_id: 'legacy' })], new Set(), true), [], 'delivered: the legacy writer’s row is not an orphan');
  // A missing wage on an order inside a closed settlement is «settled», not «missing» (review fix 6).
  const none = { cost: null, rule, line_id: null, amount: 2500, qty: 1, base_iqd: 0, manual: false, line_ids: [] } as WageTarget;
  assert.deepEqual(compareTargets('o', '2026-11-01', [none], [], new Set(['r1']), true, '2026-11-10').map((f) => f.class), ['settled']);
  assert.deepEqual(compareTargets('o', '2026-11-10', [none], [], new Set(['r1']), true, '2026-11-10').map((f) => f.class), ['missing'], 'delivered on the through day: after the settlement, as the planner reads it');
  // A row still waiting for its cost (amount NULL) is never «wrong» with a recorded 0 (review fix 4).
  const pendingRow = cost({ id: 'cp', state: 'pending_cost', effective_iqd: 0, amount_null: 1 });
  assert.deepEqual(compareTargets('o', '2026-11-01', [{ ...none, cost: { id: 'cp' } as WageTarget['cost'] }], [pendingRow], new Set(['r1']), true), []);
});

test('pure: the row a duplicate keeps does not depend on which record is audited (review fix 3)', () => {
  const linked = cost({ id: 'z-linked', staff_id: 's-linked', linked: 1 }), loose = cost({ id: 'a-loose', staff_id: 's-loose', linked: 0 });
  assert.deepEqual(duplicateFindings('o', null, [linked, loose]).map((f) => f.cost_id), ['a-loose'], 'the account-linked record keeps it, whatever the ids');
  assert.deepEqual(duplicateFindings('o', null, [loose, linked]).map((f) => f.cost_id), ['a-loose']);
});

test('pure: one task paid through two staff records is a duplicate; a wage and a commission on one line are not (ruling 4)', () => {
  const wage = cost({ id: 'w', order_item_id: 'l1', group_key: 'prep' });
  const commission = cost({ id: 'svc', order_item_id: 'l1', group_key: 'service_commission', rule_id: 'svc_commission:packaging:s1' });
  assert.deepEqual(duplicateFindings('o', null, [wage, commission]), [], 'preparation wage + packaging commission both pay');
  const twin = cost({ id: 'w2', staff_id: 's2', order_item_id: 'l1', group_key: 'prep' });
  assert.deepEqual(duplicateFindings('o', null, [wage, commission, twin]).map((f) => [f.class, f.cost_id, f.expected_iqd]), [['duplicate', 'w2', 0]]);
  const twinCommission = cost({ id: 'svc2', staff_id: 's2', order_item_id: 'l1', group_key: 'service_commission', rule_id: 'svc_commission:packaging:s2' });
  assert.deepEqual(duplicateFindings('o', null, [commission, twinCommission]).map((f) => f.cost_id), ['svc2'], 'the same commission twice is a duplicate');
});

// ═══════════════════════════════════════════════ the dry run

test('the dry run reports missing, wrong, duplicate and the assignment gap — and moves no money; owner only; idempotent', async () => {
  const x = await setup();
  await x.delivered('ORD-OK');
  await x.delivered('ORD-W'); x.nudge(x.wage('ORD-W')!.id, -500);
  x.insertOrder('ORD-M');
  x.raw.exec(`INSERT INTO finance_staff(id,name,role,active) VALUES ('staff_hussein_old','حسين','',0);
    INSERT INTO finance_order_costs(id,order_id,order_item_id,rule_id,rule_version,rule_name,group_key,staff_id,category_id,milestone,base_iqd,qty,amount_iqd,cost_day,state,snapshot)
      SELECT 'dup',order_id,NULL,'rule:dup',1,rule_name,group_key,'staff_hussein_old',category_id,milestone,0,1,2500,'2026-10-16','due','{}' FROM finance_order_costs WHERE order_id='ORD-OK' AND group_key='replies'`);
  assert.notEqual((await post(x.self, '/people/staff/staff_hussein/audit', { operation_id: 'audit-self-1' })).status, 200, 'an employee never audits');
  const before = x.money();
  const report = await x.audit('audit-run-1');
  assert.deepEqual(x.money(), before, 'a dry run writes no money row');
  const by = (cls: string, order: string) => report.findings.filter((f) => f.class === cls && f.order_id === order);
  assert.deepEqual(by('wrong', 'ORD-W').map((f) => [f.expected_iqd, f.recorded_iqd]), [[2500, 2000]]);
  assert.deepEqual(by('missing', 'ORD-M').filter((f) => f.expected_iqd !== null).map((f) => f.expected_iqd), [2500]);
  assert.deepEqual(by('duplicate', 'ORD-OK').map((f) => [f.cost_id, f.expected_iqd]), [['dup', 0]]);
  const gaps = report.findings.filter((f) => f.class === 'missing' && f.evidence.assignment_missing);
  assert.equal(gaps.length, 3, 'the «packing» rule needs an assignment on every delivered order');
  assert.equal(by('wrong', 'ORD-OK').length, 0);
  const again = await json(await post(x.boss, '/people/staff/staff_hussein/audit', { operation_id: 'audit-run-1' }));
  assert.equal(again.already, true, 'the same operation id is the same run');
  assert.equal(count(x.raw, 'SELECT COUNT(*) n FROM finance_wage_audit_runs'), 1);
  assert.notEqual((await get(x.self, `/people/audit/${report.run.id}`)).status, 200, 'the report is the owner’s');
});

// ═══════════════════════════════════════════════ the owner's approval

test('approval appends one keyed adjustment with its journal; replay and a second run add nothing; a missing wage is written once', async () => {
  const x = await setup();
  await x.delivered('ORD-W'); x.nudge(x.wage('ORD-W')!.id, -500);
  x.insertOrder('ORD-M');
  const report = await x.audit('audit-run-2');
  const wrong = report.findings.find((f) => f.class === 'wrong')!, missing = report.findings.find((f) => f.class === 'missing' && f.expected_iqd !== null)!;
  const gap = report.findings.find((f) => f.evidence.assignment_missing)!;
  assert.notEqual((await post(x.self, `/people/audit/${report.run.id}/apply`, { operation_id: 'apply-self', items: [{ finding_id: wrong.id }] })).status, 200);
  const applied = await json(await post(x.boss, `/people/audit/${report.run.id}/apply`, { operation_id: 'apply-run-2', items: [{ finding_id: wrong.id }, { finding_id: missing.id }, { finding_id: gap.id }] }));
  assert.deepEqual(applied.results.map((r: { result: string; delta_iqd?: number; message?: string }) => [r.result, r.delta_iqd ?? r.message]), [['applied', 500], ['applied', 2500], ['refused', 'assignment_first']]);
  assert.equal(x.wage('ORD-W')!.effective, 2500);
  assert.equal(x.wage('ORD-M')!.effective, 2500, 'the missing wage row');
  const adj = row<{ kind: string; cause: string; recalculation_key: string }>(x.raw, "SELECT kind,cause,recalculation_key FROM finance_cost_adjustments WHERE recalculation_key LIKE 'audit:%'")!;
  assert.deepEqual([adj.kind, adj.cause, adj.recalculation_key], ['recalculation', 'audit', `audit:${report.run.id}:${wrong.id}`]);
  assert.equal(x.balanced(), 0, 'every correction is journaled, balanced');
  assert.equal(count(x.raw, "SELECT COUNT(*) n FROM audit_log WHERE action='finance.wage_audit_applied'"), 2);
  const replay = await json(await post(x.boss, `/people/audit/${report.run.id}/apply`, { operation_id: 'apply-run-2', items: [{ finding_id: wrong.id }, { finding_id: missing.id }] }));
  assert.deepEqual(replay.results.map((r: { result: string }) => r.result), ['already', 'already']);
  assert.throws(() => x.raw.exec(`INSERT INTO finance_cost_adjustments(id,cost_id,kind,delta_iqd,before_iqd,after_iqd,adjustment_day,created_at,recalculation_key) VALUES ('again','${wrong.cost_id}','manual',1,2500,2501,'2026-12-01','now','audit:${report.run.id}:${wrong.id}')`), /UNIQUE/);
  assert.throws(() => x.raw.exec(`UPDATE finance_wage_audit_findings SET state='open' WHERE id='${wrong.id}'`), /final/);
  // The ordinary calculation agrees with the corrected rows: nothing new, no duplicate row.
  const costs = count(x.raw, 'SELECT COUNT(*) n FROM finance_order_costs');
  await reconcileFinanceOrder(x.db, 'ORD-M'); await reconcileFinanceOrder(x.db, 'ORD-W');
  assert.equal(count(x.raw, 'SELECT COUNT(*) n FROM finance_order_costs'), costs);
  assert.deepEqual([x.wage('ORD-W')!.effective, x.wage('ORD-M')!.effective], [2500, 2500]);
  const second = await x.audit('audit-run-3');
  assert.deepEqual(second.findings.filter((f) => f.class !== 'missing' || f.expected_iqd !== null).map((f) => f.class), [], 'a second run finds nothing left to correct');
});

test('a cut below what was paid: clamped to the paid amount unless the owner ticks «net it against future earnings»', async () => {
  const x = await setup();
  for (const id of ['ORD-P', 'ORD-Q']) {
    await x.delivered(id);
    const c = x.wage(id)!.id;
    x.nudge(c, 1000);
    x.raw.exec(`INSERT INTO finance_staff_payments(id,staff_id,amount_iqd,kind,payment_day,note,actor_id,created_at) VALUES ('pay:${id}','staff_hussein',3500,'payment','2026-10-21','','boss','now');
      INSERT INTO finance_payment_allocations(payment_id,cost_id,amount_iqd) VALUES ('pay:${id}','${c}',3500)`);
  }
  const report = await x.audit('audit-run-4');
  const p = report.findings.find((f) => f.class === 'wrong' && f.order_id === 'ORD-P')!, q = report.findings.find((f) => f.class === 'wrong' && f.order_id === 'ORD-Q')!;
  assert.deepEqual([p.expected_iqd, p.recorded_iqd, p.paid_iqd], [2500, 3500, 3500]);
  const r = await json(await post(x.boss, `/people/audit/${report.run.id}/apply`, { operation_id: 'apply-run-4', items: [{ finding_id: p.id }, { finding_id: q.id, net_overpayment: true }] }));
  assert.deepEqual(r.results.map((x: { delta_iqd: number; overpayment_iqd: number }) => [x.delta_iqd, x.overpayment_iqd]), [[0, 1000], [-1000, 0]]);
  assert.deepEqual([x.wage('ORD-P')!.effective, x.wage('ORD-Q')!.effective], [3500, 2500], 'not ticked: nothing becomes debt; ticked: the 1,000 is netted against future earnings');
  assert.deepEqual(all(x.raw, 'SELECT overpayment_iqd,netted,pinned_iqd FROM finance_wage_audit_corrections ORDER BY netted').map((c) => [c.overpayment_iqd, c.netted, c.pinned_iqd]), [[1000, 0, 3500], [1000, 1, null]]);
  // The next reconcile (the cron, a return elsewhere on the order, a rule change) keeps the owner's decision (review fix 1).
  await reconcileFinanceOrder(x.db, 'ORD-P'); await reconcileFinanceOrder(x.db, 'ORD-Q');
  assert.deepEqual([x.wage('ORD-P')!.effective, x.wage('ORD-Q')!.effective], [3500, 2500], 'not ticked: still held at what was paid after a reconcile');
  assert.equal(count(x.raw, "SELECT COUNT(*) n FROM finance_cost_adjustments a JOIN finance_order_costs c ON c.id=a.cost_id WHERE c.order_id='ORD-P' AND a.recalculation_key NOT LIKE 'audit:%' AND a.id NOT LIKE 'nudge:%'"), 0, 'no recalculation cut it to 2,500');
  const second = await x.audit('audit-run-4b');
  assert.deepEqual(second.findings.filter((f) => f.class === 'wrong').map((f) => f.order_id), [], 'the pinned row is the planner’s amount now');
});

test('a missing wage approved after the order was cancelled is refused; nothing is written (review fix 2)', async () => {
  const x = await setup();
  x.insertOrder('ORD-M');
  const report = await x.audit('audit-run-6');
  const missing = report.findings.find((f) => f.class === 'missing' && f.expected_iqd !== null)!;
  x.raw.exec("UPDATE orders SET status='cancelled' WHERE id='ORD-M'");
  const before = x.money();
  const r = await json(await post(x.boss, `/people/audit/${report.run.id}/apply`, { operation_id: 'apply-run-6', items: [{ finding_id: missing.id }] }));
  assert.deepEqual(r.results.map((x: { result: string; message?: string }) => [x.result, x.message]), [['refused', 'changed']]);
  assert.deepEqual(x.money(), before);
  assert.equal(row<{ state: string }>(x.raw, 'SELECT state FROM finance_wage_audit_findings WHERE id=?', missing.id)!.state, 'open');
});

test('approving the duplicate from both records’ audits cuts it once; the task keeps one wage (review fix 3)', async () => {
  const x = await setup();
  await x.delivered('ORD-D');
  x.raw.exec(`INSERT INTO finance_staff(id,name,role,active) VALUES ('staff_hussein_old','حسين','',0);
    INSERT INTO finance_order_costs(id,order_id,order_item_id,rule_id,rule_version,rule_name,group_key,staff_id,category_id,milestone,base_iqd,qty,amount_iqd,cost_day,state,snapshot)
      SELECT 'dup',order_id,NULL,'rule:dup',1,rule_name,group_key,'staff_hussein_old',category_id,milestone,0,1,2500,'2026-10-16','due','{}' FROM finance_order_costs WHERE order_id='ORD-D' AND group_key='replies'`);
  const a = await x.audit('audit-run-7a');
  let b = await json(await post(x.boss, '/people/staff/staff_hussein_old/audit', { operation_id: 'audit-run-7b' }));
  let run = b.run; for (let i = 0; i < 30 && run.state !== 'complete'; i++) run = (await json(await post(x.boss, `/people/audit/${run.id}/continue`, {}))).run;
  b = await json(await get(x.boss, `/people/audit/${run.id}`));
  const da = a.findings.find((f) => f.class === 'duplicate')!, db2 = (b.findings as typeof a.findings).find((f) => f.class === 'duplicate')!;
  assert.deepEqual([da.cost_id, db2.cost_id], ['dup', 'dup'], 'both audits name the same row to cut');
  const r1 = await json(await post(x.boss, `/people/audit/${a.run.id}/apply`, { operation_id: 'apply-run-7a', items: [{ finding_id: da.id }] }));
  const r2 = await json(await post(x.boss, `/people/audit/${run.id}/apply`, { operation_id: 'apply-run-7b', items: [{ finding_id: db2.id }] }));
  assert.deepEqual([r1.results[0].result, r2.results[0].result], ['applied', 'refused']);
  assert.equal(x.wage('ORD-D')!.effective, 2500, 'the linked record keeps the task’s one wage');
});

test('a duplicate on the empty second record is cut to 0 as an owner correction; a dismissed finding stays decided', async () => {
  const x = await setup();
  await x.delivered('ORD-D');
  x.raw.exec(`INSERT INTO finance_staff(id,name,role,active) VALUES ('staff_hussein_old','حسين','',0);
    INSERT INTO finance_order_costs(id,order_id,order_item_id,rule_id,rule_version,rule_name,group_key,staff_id,category_id,milestone,base_iqd,qty,amount_iqd,cost_day,state,snapshot)
      SELECT 'dup',order_id,NULL,'rule:dup',1,rule_name,group_key,'staff_hussein_old',category_id,milestone,0,1,2500,'2026-10-16','due','{}' FROM finance_order_costs WHERE order_id='ORD-D' AND group_key='replies'`);
  const report = await x.audit('audit-run-5');
  const dup = report.findings.find((f) => f.class === 'duplicate')!, gap = report.findings.find((f) => f.evidence.assignment_missing)!;
  const r = await json(await post(x.boss, `/people/audit/${report.run.id}/apply`, { operation_id: 'apply-run-5', items: [{ finding_id: dup.id }, { finding_id: gap.id, action: 'dismiss' }] }));
  assert.deepEqual(r.results.map((x: { result: string }) => x.result), ['applied', 'dismissed']);
  assert.equal(row<{ e: number }>(x.raw, "SELECT amount_iqd+COALESCE((SELECT SUM(delta_iqd) FROM finance_cost_adjustments WHERE cost_id='dup'),0) e FROM finance_order_costs WHERE id='dup'")!.e, 0);
  assert.equal(row<{ kind: string }>(x.raw, "SELECT kind FROM finance_cost_adjustments WHERE cost_id='dup'")!.kind, 'manual');
  assert.equal(x.wage('ORD-D')!.effective, 2500, 'the person keeps one wage for the task');
});

test('C4: a wage reversed by hand stays reversed — the order still reconciles, no second row, no posting error', async () => {
  const x = await setup();
  await x.delivered('ORD-R');
  const id = x.wage('ORD-R')!.id;
  assert.equal((await post(x.boss, `/operations/costs/${id}/reverse`, { reason: 'خطأ في الإسناد' })).status, 200);
  await reconcileFinanceOrder(x.db, 'ORD-R');
  assert.deepEqual(all(x.raw, "SELECT state FROM finance_order_costs WHERE order_id='ORD-R' AND group_key='replies'").map((r) => r.state), ['reversed']);
  assert.equal(count(x.raw, "SELECT COUNT(*) n FROM finance_posting_errors WHERE order_id='ORD-R'"), 0);
});
