/**
 * THE BOOKS CHECKS OF MONEY-FIX F4 (DECISIONS row 401; worker/lib/financeChecks.ts): each with a clean fixture — the money
 * moved by the real writers (or rows in exactly their shape where the writer needs a whole world of its own) — and a
 * failing one. tests/financeChecks.test.ts seeds one failure of each beside the older checks.
 *
 * - 2100 − 1400 per person against the staff ledger: wages earned on delivery, a payment, an advance and its settlement
 *   against wages, a wage brought to 0 when its order lost its delivery — clean; a hand journal line on 2100 and a wage
 *   row edited by hand — found, each on its own row.
 * - Withdrawals: allocations, payments and payment lines that agree — clean; lines short of their payment — found. A
 *   withdrawal paid out to staff is put on the person through its wd: payment.
 * - Door cash and Gini's bank money by their days: recorded, refunded or within the days — clean; older — found.
 * - 2990: corrections through the order-sheet writer, and the reversal of one — explained by class; a hand entry — found.
 * - Costs on an order cancelled after delivery: none left once the wage came to 0 — clean.
 * - The nightly recompute: only unchecked and known differences, or differences of an older night or of a night still
 *   running — clean.
 *
 * Every figure is invented. Run: node --import tsx --test tests/financeBooksChecks.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { all, asD1, freshDb, json, post, stubApp } from './fixtures/app';
import { continueStaffReconciliation } from '../worker/lib/financeStaffAccrual';
import { runOrderFinancialEffects } from '../worker/lib/orderFinance';
import { drainOrderFinanceRecovery } from '../worker/lib/financeOrderRecovery';
import { planWorkspacePosting } from '../worker/lib/orderProfit';
import { journalPlan } from '../worker/lib/operations';
import { adminFinanceOperationsRoutes } from '../worker/routes/adminFinanceOperations';
import { runFinanceChecks, settlement2990Statement, UNRECORDED_CASH_SINCE, GINI_BANK_DAYS, PERSONAL_CASH_DAYS, PICKUP_CASH_DAYS, VIP_CASH_DAYS, type FinanceCheckKey } from '../worker/lib/financeChecks';
import type { Env } from '../worker/lib/types';

type Raw = ReturnType<typeof freshDb>;
const NOW = new Date('2026-11-20T09:00:00.000Z');
const check = async (db: D1Database, key: FinanceCheckKey) => {
  // This file's world is older than the day the unrecorded-cash age checks start (UNRECORDED_CASH_SINCE).
  const c = (await runFinanceChecks(db, NOW, { unrecordedSince: '2026-10-01' })).checks.find((x) => x.key === key)!;
  return { count: c.count, amount: c.amount_iqd, sample: c.sample };
};

function users(raw: Raw) {
  raw.exec(`INSERT INTO users(id,email,name,role,admin_scope) VALUES
    ('boss','boss@x.co','Owner','admin','full'),('hussein','hussein@x.co','Hussein','admin','assistant'),('buyer','buyer@x.co','Buyer','customer',NULL)`);
}
function order(raw: Raw, id: string, o: { status?: string; delivered?: string | null; due?: number; method?: string; gini?: number; giniAt?: string }) {
  raw.prepare(`INSERT INTO orders(id,user_id,status,address_snapshot,delivery_method_id,delivery_method_snapshot,payment_method_id,
      subtotal_iqd,exchange_rate,total_iqd,due_on_delivery_iqd,created_at,delivered_at,gini_paid_iqd,gini_received_at)
    VALUES (?,'buyer',?,'{}',?,'{}','cash',50000,1500,50000,?,'2026-10-01T10:00:00.000Z',?,?,?)`)
    .run(id, o.status ?? 'delivered', o.method ?? 'standard', o.due ?? 50000, o.delivered === undefined ? '2026-10-16T10:00:00.000Z' : o.delivered, o.gini ?? 0, o.giniAt ?? null);
}

/** Hussein on the wage timeline, 2,500 an order, and three orders delivered through the delivery hook. */
async function staffWorld() {
  const raw = freshDb(), db = asD1(raw), env = { DB: db } as Env;
  users(raw);
  raw.exec(`UPDATE finance_staff SET user_id='hussein',start_work_date='2026-09-01' WHERE id='staff_hussein';
    INSERT INTO products(id,name,slug,price_iqd,product_cost_iqd) VALUES ('p','Printer','books-checks-printer',50000,20000);`);
  const boss = stubApp(db, { id: 'boss', email: 'boss@x.co', role: 'admin', admin_scope: 'full' }, (a) => a.route('/operations', adminFinanceOperationsRoutes));
  const ok = async (path: string, body: Record<string, unknown>) => { const r = await post(boss, path, body); assert.equal(r.status, 200, `${path}: ${JSON.stringify(await json(r))}`); };
  await ok('/operations/rules', { staff_id: 'staff_hussein', milestone: 'delivered', basis: 'order', amount: 2500, group_key: 'replies' });
  for (let i = 0; i < 20; i++) if ((await continueStaffReconciliation(env, 'staff_hussein'))?.state === 'complete') break;
  for (const id of ['ORD-BK00000001', 'ORD-BK00000002', 'ORD-BK00000003']) {
    order(raw, id, {});
    raw.prepare(`INSERT INTO order_items(id,order_id,product_id,name_snapshot,qty,unit_price_iqd,line_total_iqd,cost_iqd,cost_basis) VALUES (?,?,'p','Printer',1,50000,50000,20000,'snapshot')`).run(`line:${id}`, id);
    await runOrderFinancialEffects(env, id, 'delivered');
  }
  return { raw, db, env, ok };
}

test('2100 − 1400 per person: wages, a payment, an advance set against wages and a wage brought to 0 agree with the ledger; a hand line and a hand edit do not', async () => {
  const w = await staffWorld();
  const owed = () => all<{ n: number }>(w.raw, "SELECT COALESCE(SUM(credit_iqd-debit_iqd),0) n FROM accounting_lines WHERE account_code='2100'")[0].n;
  assert.equal(owed(), 7500, 'three wages owed in the journal');
  assert.deepEqual(await check(w.db, 'staff_ledger_vs_journal'), { count: 0, amount: 0, sample: [] });
  for (const c of all<{ id: string }>(w.raw, "SELECT id FROM finance_order_costs WHERE staff_id='staff_hussein' ORDER BY order_id")) await w.ok(`/operations/costs/${c.id}/approve`, {});
  await w.ok('/operations/staff/staff_hussein/payments', { operation_id: 'pay-00000001', amount_iqd: 3000, kind: 'payment', payment_day: '2026-10-20' });
  await w.ok('/operations/staff/staff_hussein/payments', { operation_id: 'adv-00000001', amount_iqd: 1000, kind: 'advance', payment_day: '2026-10-21' });
  assert.deepEqual((await check(w.db, 'staff_ledger_vs_journal')).count, 0, 'a payment and an open advance');
  await w.ok('/operations/staff/staff_hussein/advance-settlements', { operation_id: 'set-00000001', amount_iqd: 1000, day: '2026-10-22' });
  assert.deepEqual((await check(w.db, 'staff_ledger_vs_journal')).count, 0, 'the advance set against wages');
  // The third order lost its delivery: its wage comes to 0 through the minute recovery, with its journal.
  w.raw.prepare("UPDATE orders SET status='cancelled' WHERE id='ORD-BK00000003'").run();
  await drainOrderFinanceRecovery(w.env);
  assert.equal(owed(), 7500 - 3000 - 1000 - 2500);
  assert.deepEqual((await check(w.db, 'staff_ledger_vs_journal')).count, 0, 'a wage brought to 0');
  assert.deepEqual((await check(w.db, 'costs_on_ended_orders')).count, 0, 'nothing left on the order that lost its delivery');
  // G99: a staff payment typed as a hand journal entry — no person's ledger explains it.
  await w.ok('/operations/journal', { operation_id: 'hand-0000001', day: '2026-10-23', title: 'دفعة يدوية', lines: [{ account: '2100', debit: 500 }, { account: '1000', credit: 500 }] });
  assert.deepEqual(await check(w.db, 'staff_ledger_vs_journal'), { count: 1, amount: 500, sample: ['unattributed'] });
  // A wage row edited by hand: the person's ledger no longer matches what the journal carries for them.
  w.raw.prepare("UPDATE finance_order_costs SET amount_iqd=amount_iqd+700 WHERE order_id='ORD-BK00000001' AND staff_id='staff_hussein'").run();
  assert.deepEqual(await check(w.db, 'staff_ledger_vs_journal'), { count: 2, amount: 1200, sample: ['staff_hussein', 'unattributed'] });
});

/** A withdrawal in the shape payWithdrawal (financeParticipants.ts) leaves it: allocations, payment, lines, wd: staff payment, journal. */
async function withdrawalWorld(lines: number) {
  const raw = freshDb(), db = asD1(raw);
  users(raw);
  order(raw, 'ORD-WD00000001', {});
  raw.exec(`INSERT INTO expense_categories(id,slug,name_ar) VALUES ('cat-w','books-checks-w','أجور');
    INSERT INTO finance_order_costs(id,order_id,rule_id,rule_version,rule_name,group_key,staff_id,category_id,milestone,qty,amount_iqd,cost_day,state,snapshot)
      VALUES ('cost-w','ORD-WD00000001','rule-w',1,'تجهيز','prep','staff_hussein','cat-w','delivered',1,4000,'2026-10-16','due','{}');
    INSERT INTO finance_withdrawals(id,user_id,amount_iqd,paid_iqd,state,created_at,updated_at) VALUES ('wd-1','hussein',4000,4000,'paid','2026-10-17T08:00:00.000Z','2026-10-18T08:00:00.000Z');
    INSERT INTO finance_withdrawal_allocations(withdrawal_id,source_kind,source_id,amount_iqd,paid_iqd) VALUES ('wd-1','staff','cost-w',4000,4000);
    INSERT INTO finance_staff_payments(id,staff_id,amount_iqd,kind,payment_day,actor_id,created_at) VALUES ('wd:wpay-1:staff_hussein','staff_hussein',4000,'payment','2026-10-18','boss','2026-10-18T08:00:00.000Z');
    INSERT INTO finance_payment_allocations(payment_id,cost_id,amount_iqd) VALUES ('wd:wpay-1:staff_hussein','cost-w',4000);
    INSERT INTO finance_withdrawal_payments(id,withdrawal_id,amount_iqd,payment_day,reference,actor_id,created_at) VALUES ('wpay-1','wd-1',4000,'2026-10-18','receipt','boss','2026-10-18T08:00:00.000Z');`);
  raw.prepare("INSERT INTO finance_withdrawal_payment_lines(payment_id,source_kind,source_id,amount_iqd) VALUES ('wpay-1','staff','cost-w',?)").run(lines);
  await db.batch([
    ...journalPlan(db, { key: 'order-cost:cost-w', day: '2026-10-16', title: 'تجهيز', source: 'order_cost', sourceId: 'cost-w', actor: 'boss' }, [{ account: '5100', debit: 4000 }, { account: '2100', credit: 4000 }]).statements,
    ...journalPlan(db, { key: 'earnings-withdrawal:wpay-1', day: '2026-10-18', title: 'تسديد', source: 'finance_withdrawal', sourceId: 'wd-1', actor: 'boss' }, [{ account: '2100', debit: 4000 }, { account: '1000', credit: 4000 }]).statements,
  ]);
  return { raw, db };
}

test('withdrawals: allocations, payments and lines that agree are clean, and the payout is the person’s; lines short of their payment are found', async () => {
  const clean = await withdrawalWorld(4000);
  assert.deepEqual(await check(clean.db, 'withdrawal_payments_mismatch'), { count: 0, amount: 0, sample: [] });
  assert.deepEqual((await check(clean.db, 'staff_ledger_vs_journal')).count, 0, 'the withdrawal payout is put on the person through its wd: payment');
  const short = await withdrawalWorld(3000);
  assert.deepEqual(await check(short.db, 'withdrawal_payments_mismatch'), { count: 1, amount: 1000, sample: ['wd-1'] });
});

test('door cash and Gini’s bank money by their days: recorded, refunded or within the days is clean; older is found', async () => {
  const raw = freshDb(), db = asD1(raw);
  users(raw);
  assert.deepEqual([PICKUP_CASH_DAYS, PERSONAL_CASH_DAYS, VIP_CASH_DAYS, GINI_BANK_DAYS], [3, 7, 7, 14], 'the owner’s days');
  const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86400000).toISOString();
  // Pickup: one recorded by the store, one within its 3 days, one partly recorded and 4 days old (the rest is found).
  order(raw, 'ORD-DC00000001', { method: 'pickup', delivered: daysAgo(10), due: 20000 });
  raw.exec("INSERT INTO finance_collections(id,order_id,payer,amount_iqd,fee_iqd,collection_day,actor_id,created_at) VALUES ('c1','ORD-DC00000001','customer',20000,0,'2026-11-10','boss','2026-11-10T08:00:00.000Z')");
  order(raw, 'ORD-DC00000002', { method: 'pickup', delivered: daysAgo(2), due: 20000 });
  order(raw, 'ORD-DC00000003', { method: 'pickup', delivered: daysAgo(4), due: 20000 });
  raw.exec("INSERT INTO finance_collections(id,order_id,payer,amount_iqd,fee_iqd,collection_day,actor_id,created_at) VALUES ('c3','ORD-DC00000003','customer',5000,0,'2026-11-17','boss','2026-11-17T08:00:00.000Z')");
  // Personal and VIP: 6 days is within, 8 days is not. A courier parcel is the courier check's, not these.
  order(raw, 'ORD-DC00000004', { method: 'personal', delivered: daysAgo(6), due: 9000 });
  order(raw, 'ORD-DC00000005', { method: 'personal', delivered: daysAgo(8), due: 9000 });
  order(raw, 'ORD-DC00000006', { method: 'vip', delivered: daysAgo(6), due: 11000 });
  order(raw, 'ORD-DC00000007', { method: 'vip', delivered: daysAgo(8), due: 11000 });
  order(raw, 'ORD-DC00000008', { method: 'standard', delivered: daysAgo(8), due: 13000 });
  // Gini: recorded at the bank; refunded through Gini; received 10 days ago on an older delivery (age from the later); 20 days.
  order(raw, 'ORD-DC00000009', { delivered: daysAgo(30), due: 0, gini: 30000, giniAt: daysAgo(30) });
  raw.exec("INSERT INTO finance_collections(id,order_id,payer,amount_iqd,fee_iqd,collection_day,actor_id,created_at) VALUES ('c9','ORD-DC00000009','bank',30000,0,'2026-10-25','boss','2026-10-25T08:00:00.000Z')");
  order(raw, 'ORD-DC0000000A', { delivered: daysAgo(30), due: 0, gini: 30000, giniAt: daysAgo(30) });
  raw.exec(`INSERT INTO products(id,name,slug,price_iqd) VALUES ('p','Printer','books-checks-gini',50000);
    INSERT INTO order_items(id,order_id,product_id,name_snapshot,qty,unit_price_iqd,line_total_iqd) VALUES ('line-a','ORD-DC0000000A','p','Printer',1,30000,30000);
    INSERT INTO return_cases(id,order_id,order_item_id,user_id,qty,reason,state,resolution) VALUES ('rc-a','ORD-DC0000000A','line-a','buyer',1,'defective','resolved','refund');
    INSERT INTO finance_refund_facts(case_id,order_id,refund_iqd,qty,disposition,channel,refunded_day) VALUES ('rc-a','ORD-DC0000000A',30000,1,'restock','gini','2026-10-30')`);
  order(raw, 'ORD-DC0000000B', { delivered: daysAgo(30), due: 0, gini: 30000, giniAt: daysAgo(10) });
  order(raw, 'ORD-DC0000000C', { delivered: daysAgo(20), due: 0, gini: 25000, giniAt: daysAgo(20) });
  assert.deepEqual(await check(db, 'pickup_cash_unrecorded'), { count: 1, amount: 15000, sample: ['ORD-DC00000003'] });
  assert.deepEqual(await check(db, 'personal_cash_unrecorded'), { count: 1, amount: 9000, sample: ['ORD-DC00000005'] });
  assert.deepEqual(await check(db, 'vip_cash_unrecorded'), { count: 1, amount: 11000, sample: ['ORD-DC00000007'] });
  assert.deepEqual(await check(db, 'gini_bank_unrecorded'), { count: 1, amount: 25000, sample: ['ORD-DC0000000C'] });
});

test('the age checks start on the day they shipped and stop at a closed month; the rest is listed once, for review', async () => {
  const raw = freshDb(), db = asD1(raw);
  users(raw);
  assert.equal(UNRECORDED_CASH_SINCE, '2026-12-14');
  const now = new Date('2027-01-10T09:00:00.000Z');
  const run = async () => new Map((await runFinanceChecks(db, now)).checks.map((c) => [c.key, c]));
  // Before the start: pickup cash and Gini money never recorded — the opening position, whatever their age.
  order(raw, 'ORD-ST00000001', { method: 'pickup', delivered: '2026-12-10T09:00:00.000Z', due: 7000 });
  order(raw, 'ORD-ST00000002', { delivered: '2026-12-01T09:00:00.000Z', due: 0, gini: 30000, giniAt: '2026-12-01T09:00:00.000Z' });
  // From the start, in an open month: the age checks'. Baghdad's midnight is the line (20:59Z the day before is before it).
  order(raw, 'ORD-ST00000003', { method: 'pickup', delivered: '2026-12-13T20:59:00.000Z', due: 1000 });
  order(raw, 'ORD-ST00000004', { method: 'pickup', delivered: '2026-12-13T21:00:00.000Z', due: 4000 });
  order(raw, 'ORD-ST00000005', { delivered: '2026-12-15T09:00:00.000Z', due: 0, gini: 20000, giniAt: '2026-12-15T09:00:00.000Z' });
  let c = await run();
  assert.deepEqual([c.get('pickup_cash_unrecorded')!.count, c.get('pickup_cash_unrecorded')!.sample], [1, ['ORD-ST00000004']]);
  assert.deepEqual([c.get('gini_bank_unrecorded')!.count, c.get('gini_bank_unrecorded')!.sample], [1, ['ORD-ST00000005']]);
  const opening = c.get('unrecorded_cash_opening')!;
  assert.deepEqual([opening.count, opening.amount_iqd, opening.sample, opening.review, opening.severity],
    [3, 38000, ['ORD-ST00000001', 'ORD-ST00000002', 'ORD-ST00000003'], true, 'warning']);
  // December closed: its cash can no longer be recorded there — out of the age checks, into the review list.
  raw.exec("INSERT INTO accounting_periods(month,closed_at,closed_by) VALUES ('2026-12','2027-01-05T08:00:00.000Z','boss')");
  c = await run();
  assert.deepEqual([c.get('pickup_cash_unrecorded')!.count, c.get('gini_bank_unrecorded')!.count, c.get('unrecorded_cash_opening')!.count], [0, 0, 5]);
});

test('2990: corrections through the order-sheet writer and the reversal of one are explained by class; a hand entry is not', async () => {
  const raw = freshDb(), db = asD1(raw);
  users(raw);
  order(raw, 'ORD-SE00000001', {});
  const shipping = planWorkspacePosting(db, 'ORD-SE00000001', 'shipping_iqd', 2000, '2026-10-17', 'boss');
  const price = planWorkspacePosting(db, 'ORD-SE00000001', 'net_goods_iqd', -3000, '2026-10-18', 'boss');
  const fee = planWorkspacePosting(db, 'ORD-SE00000001', 'courier_fee_iqd', 1500, '2026-10-19', 'boss');
  await db.batch([...shipping.statements, ...price.statements, ...fee.statements]);
  // The fee correction reversed in the journal: still explained, by the entry it reverses.
  await db.batch(journalPlan(db, { key: `reverse:${fee.journalId}`, day: '2026-10-20', title: 'عكس', source: 'journal_reversal', sourceId: fee.journalId, actor: 'boss', reversalOf: fee.journalId },
    [{ account: '2990', debit: 1500 }, { account: '5300', credit: 1500 }]).statements);
  assert.deepEqual(await check(db, 'settlement_2990_unexplained'), { count: 0, amount: 0, sample: [] });
  const statement = await settlement2990Statement(db);
  assert.deepEqual(statement!.classes.map((c) => [c.class, c.amount_iqd, c.orders]), [['delivery_income', -2000, 1], ['fees', 0, 1], ['price', 3000, 1]]);
  assert.equal(statement!.balance_iqd, 1000);
  // G98: a 2990 credit typed by hand, with no correction behind it.
  await db.batch(journalPlan(db, { key: 'manual:hand-2990', day: '2026-10-21', title: 'تسوية', source: 'manual', sourceId: 'hand-2990', actor: 'boss' },
    [{ account: '1000', debit: 4000 }, { account: '2990', credit: 4000 }]).statements);
  const hand = (raw.prepare("SELECT id FROM accounting_entries WHERE event_key='manual:hand-2990'").get() as { id: string }).id;
  assert.deepEqual(await check(db, 'settlement_2990_unexplained'), { count: 1, amount: 4000, sample: [hand] });
  const after = await settlement2990Statement(db);
  assert.deepEqual(after!.classes.find((c) => c.class === 'unexplained'), { class: 'unexplained', amount_iqd: 4000, orders: 0, entries: 1, since: '2026-10-21' });
});

test('the nightly recompute: unchecked and known differences, an older night’s and a running night’s are not news', async () => {
  const raw = freshDb(), db = asD1(raw);
  raw.exec(`INSERT INTO finance_recompute_runs(id,started_at,finished_at,cursor,orders_checked,differences,orders_unchecked) VALUES
      ('rcp:2026-11-18','2026-11-18T00:00:00.000Z','2026-11-18T02:00:00.000Z','ORD-9',9,1,0),
      ('rcp:2026-11-19','2026-11-19T00:00:00.000Z','2026-11-19T02:00:00.000Z','ORD-9',9,1,1),
      ('rcp:2026-11-20','2026-11-20T00:00:00.000Z',NULL,'ORD-3',3,1,0);
    INSERT INTO finance_recompute_diffs(run_id,order_id,figure,shown_iqd,recomputed_iqd,known_stage) VALUES
      ('rcp:2026-11-18','ORD-1','wage:c1',100,200,NULL),
      ('rcp:2026-11-19','ORD-2','owner_net',900,800,'F10'),
      ('rcp:2026-11-19','ORD-3','unchecked:too_big',NULL,NULL,NULL),
      ('rcp:2026-11-20','ORD-1','wage:c1',100,200,NULL);`);
  assert.deepEqual(await check(db, 'nightly_recompute_mismatch'), { count: 0, amount: 0, sample: [] });
});
