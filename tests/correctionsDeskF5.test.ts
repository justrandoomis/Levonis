/**
 * MONEY-FIX STAGE F5 «Nothing changes until you approve it» (owner decisions 2026-12-14; DECISIONS row 402; migration
 * 0269; worker/lib/correctionsDesk.ts, worker/lib/closedBooks.ts).
 *
 *   - corrections are append-only: once decided, no UPDATE and no DELETE (CORRECTION_APPEND_ONLY);
 *   - a financial admin proposes, an assistant cannot; only the owner approves (403 to anyone else);
 *   - approval and its journal pair succeed or fail together; approval into a closed month is MONTH_CLOSED;
 *   - the baseline is written once per month and never changes;
 *   - with the freeze switch ON, a refund after a month's close moves no closed-month figure and appears dated in the
 *     open month; with the switch OFF the reports are exactly today's;
 *   - any later change of a closed month's sale (a wage recalculated, a backdated refund) is WRITTEN once as a dated line
 *     (finance_closed_month_lines, append-only) and stored with its open month when that month closes;
 *   - a closed month whose store keeps failing is backed off after three tries and the next month is stored; the switch
 *     is not turned on while a closed month has no stored figures; with the switch on a month with an unknown figure is
 *     not closed.
 *
 * Every figure, name and id is invented. Run: node --import tsx --test tests/correctionsDeskF5.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asD1, freshDb, get, json, post, put, row, stubApp } from './fixtures/app';
import { adminFinanceWorkspaceRoutes, closedBooksTick, closedLinesSweep, closedMonthsStoreTick } from '../worker/routes/adminFinanceWorkspace';
import { adminFinanceOperationsRoutes } from '../worker/routes/adminFinanceOperations';
import { blockingClosedMonths, FAILURES_KEY, HEADLINE_FIELDS, ORDER_FIELDS, restartSweep, runCloseSnapshots, SNAPSHOT_BACKOFF_MS, SWEEP_STATEMENT_CAP, SWEPT_KEY, type ComputeMonth } from '../worker/lib/closedBooks';
import { countingD1 } from '../worker/lib/d1Count';
import { runFinanceChecks, settlement2990Statement } from '../worker/lib/financeChecks';
import type { OrderProfitBase } from '../worker/lib/orderProfit';
import { adminFinanceCorrectionsRoutes } from '../worker/routes/adminFinanceCorrections';
import { approveCorrections } from '../worker/lib/correctionsDesk';
import { baghdadDay, journalPlan } from '../worker/lib/operations';
import type { Env } from '../worker/lib/types';

const OWNER = { id: 'owner', email: 'boss@x.co', role: 'admin' as const, admin_scope: 'full' };
const FIN = { id: 'fin', email: 'fin@x.co', role: 'admin' as const, admin_scope: 'full' };
const HELPER = { id: 'helper', email: 'helper@x.co', role: 'admin' as const, admin_scope: 'assistant' };
const SALE_MONTH = '2026-10';

function setup() {
  const raw = freshDb();
  raw.exec(`INSERT INTO users(id,email,name,role,admin_scope) VALUES
    ('owner','boss@x.co','Owner','admin','full'),('fin','fin@x.co','Fin','admin','full'),('helper','helper@x.co','Helper','admin','assistant'),
    ('buyer','buyer@x.co','Buyer','customer',NULL);
    INSERT INTO catalogs(id,name_ar,name_en,slug) VALUES ('f5','تصحيحات','Corrections','f5-cat');
    INSERT INTO products(id,name,slug,price_iqd,product_cost_iqd,category_id) VALUES ('sold','Sold product','f5-sold',25000,10000,'f5');`);
  const db = asD1(raw);
  const mount = (a: Parameters<Parameters<typeof stubApp>[2]>[0]) => { a.route('/f', adminFinanceWorkspaceRoutes); a.route('/c', adminFinanceCorrectionsRoutes); a.route('/o', adminFinanceOperationsRoutes); };
  const owner = stubApp(db, OWNER, mount), fin = stubApp(db, FIN, mount), helper = stubApp(db, HELPER, mount);
  const env = { DB: db, INITIAL_ADMIN_EMAIL: 'boss@x.co' } as unknown as Env;
  const add = (id: string, delivered: string, qty = 2, cost: number | null = 10000) => {
    raw.prepare(`INSERT INTO orders(id,user_id,status,address_snapshot,delivery_method_id,delivery_method_snapshot,payment_method_id,subtotal_iqd,exchange_rate,total_iqd,due_on_delivery_iqd,shipping_iqd,created_at,delivered_at)
      VALUES (?,'buyer','delivered','{}','standard','{}','cash',?,1400,?,?,5000,?,?)`).run(id, qty * 25000, qty * 25000 + 5000, qty * 25000 + 5000, delivered, delivered);
    raw.prepare(`INSERT INTO order_items(id,order_id,product_id,name_snapshot,qty,unit_price_iqd,line_total_iqd,cost_iqd,cost_basis)
      VALUES (?,?,'sold','Sold product',?,25000,?,?,?)`).run(`${id}:item`, id, qty, qty * 25000, cost, cost === null ? 'unpriced' : 'snapshot');
  };
  const refund = (caseId: string, orderId: string, day: string) => {
    raw.prepare(`INSERT INTO return_cases(id,order_id,order_item_id,user_id,qty,reason,state,resolution,decided_at)
      VALUES (?,?,?,'buyer',1,'defective','resolved','refund',?)`).run(caseId, orderId, `${orderId}:item`, `${day}T10:00:00Z`);
    raw.prepare(`INSERT INTO finance_refund_facts(case_id,order_id,refund_iqd,qty,disposition,refunded_day,cogs_iqd,channel)
      VALUES (?,?,25000,1,'restock',?,10000,'wallet')`).run(caseId, orderId, day);
  };
  return { raw, db, env, owner, fin, helper, add, refund };
}

const proposal = (over: Record<string, unknown> = {}) => ({ kind: 'fee', finding: 'G15', amount_iqd: 5200, debit_account: '5200', credit_account: '1100', effective_month: SALE_MONTH, reason: 'Courier fee missing on this parcel', ...over });
async function ok(res: Response, what: string) { const body = await json(res.clone()); assert.equal(res.status, 200, `${what}: ${JSON.stringify(body)}`); return body; }
async function refused(res: Response, status: number, code: string, what: string) {
  const body = await json(res.clone());
  assert.equal(res.status, status, `${what}: ${JSON.stringify(body)}`);
  assert.equal(body.code, code, `${what}: ${JSON.stringify(body)}`);
}

test('a financial admin proposes, an assistant cannot; only the owner approves (non-owner 403)', async () => {
  const { raw, env, owner, fin, helper } = setup();
  await refused(await post(helper, '/c', proposal()), 403, 'FINANCIAL_SCOPE_REQUIRED', 'assistant proposes');
  await refused(await get(helper, '/c/mine'), 403, 'FINANCIAL_SCOPE_REQUIRED', 'assistant lists');
  const made = (await ok(await post(fin, '/c', proposal()), 'financial admin proposes')).correction;
  assert.equal(made.state, 'proposed');
  assert.equal(made.proposed_by, 'fin');
  assert.deepEqual((await ok(await get(fin, '/c/mine'), 'mine')).corrections.map((c: { id: string }) => c.id), [made.id]);
  // The owner's desk door refuses the financial admin before anything is read; the act refuses them too.
  const door = await post(fin, '/f/corrections/approve', { ids: [made.id] });
  assert.equal(door.status, 403);
  await assert.rejects(approveCorrections(env, { ...FIN, email_verified_at: '2026-01-01T00:00:00Z' } as never, [made.id], ''), (e: { status?: number; code?: string }) => e.status === 403 && e.code === 'OWNER_REQUIRED');
  // The owner's address, unverified, is not the owner yet.
  await assert.rejects(approveCorrections(env, { ...OWNER, email_verified_at: null } as never, [made.id], ''), (e: { status?: number }) => e.status === 403);
  assert.equal(row(raw, 'SELECT state FROM finance_corrections WHERE id=?', made.id)?.state, 'proposed');
  assert.equal(row(raw, 'SELECT COUNT(*) n FROM accounting_entries WHERE source_type=\'correction\'')?.n, 0);
  // The owner sees it waiting in the inbox.
  const inbox = await ok(await get(owner, '/f/inbox'), 'inbox');
  assert.deepEqual(inbox.corrections.map((c: { id: string }) => c.id), [made.id]);
  assert.ok(Array.isArray(inbox.delivery_marks));
});

test('the owner approves: the journal pair posts on the approval day in the same batch, and the batch records its time', async () => {
  const { raw, owner, fin } = setup();
  const a = (await ok(await post(fin, '/c', proposal()), 'propose a')).correction;
  const b = (await ok(await post(owner, '/c', proposal({ amount_iqd: 1000, kind: 'other', debit_account: '1000', credit_account: '3000' })), 'propose b')).correction;
  const done = await ok(await post(owner, '/f/corrections/approve', { ids: [a.id, b.id], note: 'batch one' }), 'approve');
  assert.equal(done.corrections, 2);
  assert.equal(done.amount_iqd, 6200);
  const batch = row(raw, 'SELECT * FROM finance_correction_batches WHERE id=?', done.batch_id)!;
  assert.equal(batch.approved_at, done.approved_at);
  assert.equal(batch.approved_by, 'owner');
  for (const c of [a, b]) {
    const r = row(raw, 'SELECT * FROM finance_corrections WHERE id=?', c.id)!;
    assert.deepEqual([r.state, r.decided_by, r.batch_id], ['approved', 'owner', done.batch_id]);
    const e = row(raw, 'SELECT * FROM accounting_entries WHERE event_key=?', `correction:${c.id}`)!;
    assert.deepEqual([e.state, e.entry_day, e.id], ['posted', baghdadDay(), r.journal_entry_id]);
    const lines = raw.prepare('SELECT account_code,debit_iqd,credit_iqd FROM accounting_lines WHERE entry_id=? ORDER BY debit_iqd DESC').all(String(e.id)) as Array<Record<string, unknown>>;
    assert.deepEqual(lines.map((l) => [l.account_code, l.debit_iqd, l.credit_iqd]), [[c.debit_account, c.amount_iqd, 0], [c.credit_account, 0, c.amount_iqd]]);
  }
  // Decided once: a second approval is refused and posts nothing more.
  await refused(await post(owner, '/f/corrections/approve', { ids: [a.id] }), 409, 'CORRECTION_DECIDED', 'approve twice');
  assert.equal(row(raw, "SELECT COUNT(*) n FROM accounting_entries WHERE source_type='correction'")?.n, 2);
  // The month bridge names the corrections in their month, journal against desk (5200 Dr, 1100 Cr: −5,200 profit).
  const bridge = await ok(await get(owner, `/f/books/bridge?from=${SALE_MONTH}&to=${SALE_MONTH}`), 'bridge');
  assert.equal(bridge.months[0].workspace.corrections, -5200);
});

test('UPDATE or DELETE of an approved correction raises CORRECTION_APPEND_ONLY; a declined one too', async () => {
  const { raw, owner, fin } = setup();
  const a = (await ok(await post(fin, '/c', proposal()), 'propose')).correction;
  await ok(await post(owner, '/f/corrections/approve', { ids: [a.id] }), 'approve');
  assert.throws(() => raw.prepare('UPDATE finance_corrections SET amount_iqd=1 WHERE id=?').run(a.id), /CORRECTION_APPEND_ONLY/);
  assert.throws(() => raw.prepare("UPDATE finance_corrections SET state='declined' WHERE id=?").run(a.id), /CORRECTION_APPEND_ONLY/);
  assert.throws(() => raw.prepare('DELETE FROM finance_corrections WHERE id=?').run(a.id), /CORRECTION_APPEND_ONLY/);
  assert.throws(() => raw.prepare('DELETE FROM finance_correction_batches').run(), /CORRECTION_APPEND_ONLY/);
  const d = (await ok(await post(fin, '/c', proposal({ amount_iqd: 7 })), 'propose d')).correction;
  // Even a proposal's figures never change: only its decision is ever written.
  assert.throws(() => raw.prepare('UPDATE finance_corrections SET amount_iqd=8 WHERE id=?').run(d.id), /CORRECTION_APPEND_ONLY/);
  assert.throws(() => raw.prepare('DELETE FROM finance_corrections WHERE id=?').run(d.id), /CORRECTION_APPEND_ONLY/);
  await ok(await post(owner, `/f/corrections/${d.id}/decline`, { note: 'not charged' }), 'decline');
  assert.throws(() => raw.prepare("UPDATE finance_corrections SET state='approved' WHERE id=?").run(d.id), /CORRECTION_APPEND_ONLY/);
  assert.equal(row(raw, 'SELECT amount_iqd FROM finance_corrections WHERE id=?', a.id)?.amount_iqd, 5200);
});

test('approval and its journal pair succeed or fail together; approval into a closed month is MONTH_CLOSED', async () => {
  const { raw, owner, fin } = setup();
  const a = (await ok(await post(fin, '/c', proposal()), 'propose')).correction;
  // A journal entry already holding the correction's key: the pair cannot post, so the approval must not land either.
  raw.prepare("INSERT INTO accounting_entries(id,event_key,entry_day,title,source_type,source_id,created_at) VALUES ('je_block',?,?,'block','manual','x','2026-12-01T00:00:00Z')").run(`correction:${a.id}`, baghdadDay());
  const res = await post(owner, '/f/corrections/approve', { ids: [a.id] });
  assert.notEqual(res.status, 200);
  assert.equal(row(raw, 'SELECT state FROM finance_corrections WHERE id=?', a.id)?.state, 'proposed');
  assert.equal(row(raw, 'SELECT COUNT(*) n FROM finance_correction_batches')?.n, 0);
  assert.equal(row(raw, "SELECT COUNT(*) n FROM accounting_lines l JOIN accounting_entries e ON e.id=l.entry_id WHERE e.source_type='correction'")?.n, 0);
  raw.prepare("DELETE FROM accounting_entries WHERE id='je_block'").run();
  // The month closes while the proposal waits: the approval is refused, at the door and in the database.
  const b = (await ok(await post(fin, '/c', proposal({ amount_iqd: 900 })), 'propose b')).correction;
  raw.prepare("INSERT INTO accounting_periods(month,closed_at,closed_by) VALUES (?,'2026-12-01T00:00:00Z','owner')").run(SALE_MONTH);
  await refused(await post(owner, '/f/corrections/approve', { ids: [b.id] }), 409, 'MONTH_CLOSED', 'approve into a closed month');
  assert.throws(() => raw.prepare("UPDATE finance_corrections SET state='approved',decided_by='owner',decided_at='x',batch_id='b',journal_entry_id='j' WHERE id=?").run(b.id), /MONTH_CLOSED/);
  await refused(await post(fin, '/c', proposal()), 409, 'MONTH_CLOSED', 'propose into a closed month');
  assert.equal(row(raw, "SELECT COUNT(*) n FROM accounting_entries WHERE source_type='correction'")?.n, 0);
});

test('the baseline is written once per month and never changes', async () => {
  const { raw, owner, fin, add, refund } = setup();
  add('ORD-BASE', `${SALE_MONTH}-03T10:00:00Z`);
  await refused(await post(fin, '/f/books/baseline', {}), 403, 'COST_ACCESS_DENIED', 'non-owner baseline');
  const first = await ok(await post(owner, '/f/books/baseline', {}), 'baseline');
  assert.ok(first.written.includes(SALE_MONTH), JSON.stringify(first));
  const stored = row(raw, "SELECT * FROM finance_month_snapshots WHERE kind='baseline' AND month=?", SALE_MONTH)!;
  assert.equal(JSON.parse(String(stored.figures_json)).headline.retained_revenue_iqd, 50000);
  refund('case-base', 'ORD-BASE', `${SALE_MONTH}-05`);
  const again = await ok(await post(owner, '/f/books/baseline', {}), 'baseline again');
  assert.ok(again.skipped.includes(SALE_MONTH));
  assert.ok(!again.written.includes(SALE_MONTH));
  const after = row(raw, "SELECT * FROM finance_month_snapshots WHERE kind='baseline' AND month=?", SALE_MONTH)!;
  assert.deepEqual(after, stored);
  assert.equal(row(raw, "SELECT COUNT(*) n FROM finance_month_snapshots WHERE kind='baseline' AND month=?", SALE_MONTH)?.n, 1);
  assert.throws(() => raw.prepare("UPDATE finance_month_snapshots SET figures_json='{}' WHERE id=?").run(String(stored.id)), /SNAPSHOT_APPEND_ONLY/);
  assert.throws(() => raw.prepare('DELETE FROM finance_month_snapshots WHERE id=?').run(String(stored.id)), /SNAPSHOT_APPEND_ONLY/);
  // This month's row holds the people's balances as shown today.
  const month = baghdadDay().slice(0, 7);
  assert.ok(Array.isArray(JSON.parse(String(row(raw, "SELECT figures_json FROM finance_month_snapshots WHERE kind='baseline' AND month=?", month)!.figures_json)).people));
});

test('switch ON: a refund after the close moves no closed-month figure and lands dated in the open month; switch OFF: today’s rule', async () => {
  const { raw, owner, fin, add, refund } = setup();
  const today = baghdadDay(), open = { from: `${today.slice(0, 7)}-01`, to: today };
  const october = `from=${SALE_MONTH}-01&to=${SALE_MONTH}-31`, current = `from=${open.from}&to=${open.to}`;
  add('ORD-FROZEN', `${SALE_MONTH}-03T10:00:00Z`);
  add('ORD-OPEN', `${today}T08:00:00Z`, 1);
  const before = await ok(await get(owner, `/f/summary?${october}`), 'october before');
  assert.equal(before.closed_books, undefined, 'switch OFF: no closed-books block');
  // The switch is the owner's; it defaults OFF.
  assert.equal((await ok(await get(owner, '/f/books'), 'books')).freeze.on, false);
  await refused(await put(fin, '/f/books/freeze', { on: true }), 403, 'COST_ACCESS_DENIED', 'non-owner switch');
  // October closes; the close stores its figures.
  raw.prepare("INSERT INTO accounting_periods(month,closed_at,closed_by) VALUES (?,?,'owner')").run(SALE_MONTH, new Date().toISOString());
  const run = await ok(await post(owner, '/f/books/close-snapshots', {}), 'close snapshots');
  assert.deepEqual(run.written, [SALE_MONTH]);
  const snap = JSON.parse(String(row(raw, "SELECT figures_json FROM finance_month_snapshots WHERE kind='closed' AND month=?", SALE_MONTH)!.figures_json));
  assert.equal(snap.headline.retained_revenue_iqd, 50000);
  assert.ok(snap.orders['ORD-FROZEN']);
  // A refund of the October sale, today.
  refund('case-late', 'ORD-FROZEN', today);
  const openBefore = await ok(await get(owner, `/f/summary?${current}`), 'open month, switch off');

  // Switch OFF: exactly today's rule — the refund reduces its sale's (closed) month, the open month is untouched.
  const off = await ok(await get(owner, `/f/summary?${october}`), 'october, switch off');
  assert.equal(off.totals.retained_revenue_iqd, 25000);
  assert.equal(off.closed_books, undefined);
  assert.equal(openBefore.totals.retained_revenue_iqd, 25000);

  await ok(await put(owner, '/f/books/freeze', { on: true }), 'switch on');
  const frozen = await ok(await get(owner, `/f/summary?${october}`), 'october, switch on');
  for (const f of ['retained_revenue_iqd', 'refund_iqd', 'cogs_iqd', 'gross_profit_iqd', 'owner_net_iqd', 'owner_period_net_iqd', 'orders_count']) {
    assert.equal(frozen.totals[f], before.totals[f], `${f}: the closed month keeps its figure`);
  }
  assert.deepEqual(frozen.closed_books.frozen_months, [SALE_MONTH]);
  assert.equal(frozen.closed_books.lines.length, 0, 'no line lands in the closed month');
  // The order's own sheet still shows the order as it is today.
  assert.equal(frozen.orders.find((o: { id: string }) => o.id === 'ORD-FROZEN').retained_revenue_iqd, 25000);

  const openOn = await ok(await get(owner, `/f/summary?${current}`), 'open month, switch on');
  const [line] = openOn.closed_books.lines;
  assert.deepEqual([line.day, line.order_id, line.sale_month, line.kind], [today, 'ORD-FROZEN', SALE_MONTH, 'refund']);
  assert.equal(line.delta.retained_revenue_iqd, -25000);
  assert.equal(line.delta.refund_iqd, 25000);
  assert.equal(openOn.totals.retained_revenue_iqd, openBefore.totals.retained_revenue_iqd - 25000);
  assert.equal(openOn.totals.owner_period_net_iqd, openBefore.totals.owner_period_net_iqd + line.delta.owner_net_iqd);

  // Turning it off again: back to exactly today's rule.
  await ok(await put(owner, '/f/books/freeze', { on: false }), 'switch off');
  const offAgain = await ok(await get(owner, `/f/summary?${october}`), 'october, off again');
  assert.deepEqual(offAgain, off);
});

test('switch ON, sale month still open: a refund still reduces its sale’s own period (§2)', async () => {
  const { raw, owner, add, refund } = setup();
  add('ORD-STILL-OPEN', `${SALE_MONTH}-03T10:00:00Z`);
  await ok(await put(owner, '/f/books/freeze', { on: true }), 'switch on');
  refund('case-open', 'ORD-STILL-OPEN', baghdadDay());
  const s = await ok(await get(owner, `/f/summary?from=${SALE_MONTH}-01&to=${SALE_MONTH}-31`), 'october');
  assert.equal(s.totals.retained_revenue_iqd, 25000);
  assert.deepEqual(s.closed_books.lines, []);
  assert.equal(row(raw, 'SELECT COUNT(*) n FROM finance_month_snapshots')?.n, 0);
});

/** October closed and stored, the switch on: the common start of the tests below. */
async function frozenOctober(x: ReturnType<typeof setup>, ...orders: string[]) {
  for (const id of orders) x.add(id, `${SALE_MONTH}-03T10:00:00Z`);
  x.raw.prepare("INSERT INTO accounting_periods(month,closed_at,closed_by) VALUES (?,?,'owner')").run(SALE_MONTH, new Date().toISOString());
  assert.deepEqual((await ok(await post(x.owner, '/f/books/close-snapshots', {}), 'store october')).written, [SALE_MONTH]);
  await ok(await put(x.owner, '/f/books/freeze', { on: true }), 'switch on');
}
const linesOf = (raw: ReturnType<typeof setup>['raw'], orderId: string) => raw.prepare('SELECT * FROM finance_closed_month_lines WHERE order_id=? ORDER BY event_key').all(orderId) as Array<Record<string, unknown>>;

test('switch ON: a wage recalculated on a closed-month sale is written ONCE as a dated line in the open month, and stored with that month at its close', async () => {
  const x = setup();
  const today = baghdadDay(), thisMonth = today.slice(0, 7);
  // October also had a promotion shared over its sales: reading one sale alone must give the same share (no false line).
  x.raw.exec(`INSERT INTO expense_categories(id,slug,name_ar) VALUES ('f5_rent','f5-rent','إيجار');
    INSERT INTO operating_expenses(id,category_id,amount_iqd,expense_day,title,created_by) VALUES ('promo-exp','f5_rent',6001,'${SALE_MONTH}-01','Promotion','owner');
    INSERT INTO finance_monthly_promotions(id,month,title,currency,amount_minor,exchange_rate,amount_iqd,enabled,expense_id,version,created_by,created_at,updated_at) VALUES ('promo','${SALE_MONTH}','ترويج','IQD',6001,1,6001,1,'promo-exp',1,'owner','now','now');`);
  await frozenOctober(x, 'ORD-WAGE', 'ORD-PEER');
  const octSnap = JSON.parse(String(row(x.raw, "SELECT figures_json FROM finance_month_snapshots WHERE kind='closed' AND month=?", SALE_MONTH)!.figures_json));
  assert.ok(octSnap.orders['ORD-PEER'].f.promotion_iqd > 0, JSON.stringify(octSnap.orders['ORD-PEER'].f));
  assert.equal(row(x.raw, 'SELECT COUNT(*) n FROM finance_closed_month_lines')?.n, 0, 'turning the switch on swept every stored sale: nothing moved');
  const current = `from=${thisMonth}-01&to=${today}`;
  const before = await ok(await get(x.owner, `/f/summary?${current}`), 'open month before');
  assert.deepEqual(before.closed_books.lines, []);
  // The wage of the October sale is recalculated after the close.
  x.raw.exec(`INSERT INTO finance_staff(id,name,role,active) VALUES ('staff_f5','Packer','',1)`);
  x.raw.prepare(`INSERT INTO finance_order_costs(id,order_id,order_item_id,rule_id,rule_version,rule_name,group_key,staff_id,category_id,milestone,base_iqd,qty,amount_iqd,cost_day,state,snapshot)
    VALUES ('cost_f5_wage','ORD-WAGE',NULL,'rule:f5',1,'تجهيز','prep','staff_f5',(SELECT id FROM expense_categories LIMIT 1),'delivered',0,1,3000,?,'approved','{}')`).run(`${SALE_MONTH}-03`);
  // Turning the switch on swept every stored sale today; the quarter-hour runs after it look only at refunds and cancels.
  assert.equal((await closedBooksTick(x.db)).lines, 0);
  // The first run of the next day checks every stored sale again and finds it; a second run, a full sweep and two reads
  // later find nothing more: the line is written once and read as written.
  x.raw.prepare("UPDATE admin_settings SET value='2026-01-01' WHERE key='ops:finance_closed_lines_swept'").run();
  const tick = await closedBooksTick(x.db);
  assert.equal(tick.lines, 1, JSON.stringify(tick));
  assert.equal((await closedBooksTick(x.db)).lines, 0);
  assert.equal((await closedLinesSweep(x.db, 'owner', true))?.written.length, 0);
  const lines = linesOf(x.raw, 'ORD-WAGE');
  assert.equal(lines.length, 1);
  assert.equal(row(x.raw, 'SELECT COUNT(*) n FROM finance_closed_month_lines')?.n, 1, 'the other October sale did not move');
  assert.deepEqual([lines[0].event_key, lines[0].day, lines[0].kind, lines[0].sale_month], ['ORD-WAGE#1', today, 'change', SALE_MONTH]);
  assert.ok(String(lines[0].figures).split(',').includes('wages_iqd'), String(lines[0].figures));
  assert.equal(JSON.parse(String(lines[0].delta_json)).wages_iqd, 3000);
  for (let i = 0; i < 2; i++) {
    const open = await ok(await get(x.owner, `/f/summary?${current}`), 'open month with the line');
    assert.equal(open.closed_books.lines.length, 1);
    assert.equal(open.closed_books.lines[0].event_key, 'ORD-WAGE#1');
    assert.equal(open.totals.wages_iqd, before.totals.wages_iqd + 3000);
    assert.equal(open.totals.owner_period_net_iqd, before.totals.owner_period_net_iqd + JSON.parse(String(lines[0].delta_json)).owner_net_iqd);
  }
  // October itself never moves.
  const october = await ok(await get(x.owner, `/f/summary?from=${SALE_MONTH}-01&to=${SALE_MONTH}-31`), 'october');
  assert.equal(october.totals.wages_iqd, 0);
  // The line is append-only, and nothing is ever dated in a closed month.
  assert.throws(() => x.raw.prepare("UPDATE finance_closed_month_lines SET day='2026-10-05'").run(), /CLOSED_LINE_APPEND_ONLY/);
  assert.throws(() => x.raw.prepare('DELETE FROM finance_closed_month_lines').run(), /CLOSED_LINE_APPEND_ONLY/);
  assert.throws(() => x.raw.prepare(`INSERT INTO finance_closed_month_lines(id,event_key,order_id,sale_month,kind,day,figures,delta_json,cases_json,created_at,created_by)
    VALUES ('x','ORD-WAGE#9','ORD-WAGE','2026-09','change','2026-10-20','','{}','[]','now','t')`).run(), /MONTH_CLOSED/);
  // The open month closes: its stored figures hold the line, and its headline counts it.
  x.raw.prepare("INSERT INTO accounting_periods(month,closed_at,closed_by) VALUES (?,?,'owner')").run(thisMonth, new Date().toISOString());
  assert.deepEqual((await ok(await post(x.owner, '/f/books/close-snapshots', {}), 'store this month')).written, [thisMonth]);
  const stored = JSON.parse(String(row(x.raw, "SELECT figures_json FROM finance_month_snapshots WHERE kind='closed' AND month=?", thisMonth)!.figures_json));
  assert.deepEqual(stored.lines.map((l: { event_key: string }) => l.event_key), ['ORD-WAGE#1']);
  assert.equal(stored.headline.wages_iqd, before.totals.wages_iqd + 3000);
});

test('switch ON: a refund recorded after the close but dated inside the closed month appears exactly once, dated the day it was found', async () => {
  const x = setup();
  const today = baghdadDay(), thisMonth = today.slice(0, 7);
  await frozenOctober(x, 'ORD-BACK');
  x.refund('case-back', 'ORD-BACK', `${SALE_MONTH}-20`);
  // Not posted to the journal either: still found, still once.
  for (let i = 0; i < 3; i++) { await closedBooksTick(x.db); await closedLinesSweep(x.db, 'owner', i === 1); }
  const lines = linesOf(x.raw, 'ORD-BACK');
  assert.equal(lines.length, 1);
  assert.deepEqual([lines[0].day, lines[0].kind, JSON.parse(String(lines[0].cases_json))], [today, 'refund', ['case-back']]);
  const delta = JSON.parse(String(lines[0].delta_json));
  assert.equal(delta.retained_revenue_iqd, -25000);
  const october = await ok(await get(x.owner, `/f/summary?from=${SALE_MONTH}-01&to=${SALE_MONTH}-31`), 'october');
  assert.equal(october.totals.retained_revenue_iqd, 50000, 'the closed month keeps its figure');
  assert.deepEqual(october.closed_books.lines, []);
  const open = await ok(await get(x.owner, `/f/summary?from=${thisMonth}-01&to=${today}`), 'open month');
  assert.deepEqual(open.closed_books.lines.map((l: { day: string; kind: string }) => [l.day, l.kind]), [[today, 'refund']]);
  assert.equal(open.totals.retained_revenue_iqd, -25000);
});

test('a closed month whose store keeps failing is backed off after three tries; the next month is stored; the owner sees it', async () => {
  const x = setup();
  x.raw.exec(`INSERT INTO accounting_periods(month,closed_at,closed_by) VALUES ('2026-08','2026-09-01T00:00:00Z','owner'),('2026-09','2026-10-01T00:00:00Z','owner')`);
  const tried: string[] = [];
  const compute: ComputeMonth = async (month) => {
    tried.push(month);
    if (month === '2026-08') throw new Error('D1 timeout');
    return { totals: {}, bases: [], lines: [], dayOf: () => `${month}-01` };
  };
  const t0 = Date.parse('2026-12-14T00:00:00Z');
  for (let i = 1; i <= 3; i++) {
    const run = await runCloseSnapshots(x.db, 'system', compute, { max: 1, now: t0 + i * 1000 });
    assert.deepEqual([run.written, run.failed], [[], ['2026-08']], `try ${i}`);
  }
  const fourth = await runCloseSnapshots(x.db, 'system', compute, { max: 1, now: t0 + 4000 });
  assert.deepEqual([fourth.written, fourth.backed_off], [['2026-09'], ['2026-08']]);
  assert.deepEqual(tried, ['2026-08', '2026-08', '2026-08', '2026-09']);
  const failures = JSON.parse(String(row(x.raw, 'SELECT value FROM admin_settings WHERE key=?', FAILURES_KEY)!.value));
  assert.equal(failures['2026-08'].count, 3);
  assert.match(failures['2026-08'].error, /D1 timeout/);
  // The owner's screen names the month and how often it failed.
  const books = await ok(await get(x.owner, '/f/books'), 'books');
  assert.deepEqual(books.unstored.map((u: { month: string; attempts: number }) => [u.month, u.attempts]), [['2026-08', 3]]);
  // A day later it is tried again; stored, its failure is forgotten.
  const later = await runCloseSnapshots(x.db, 'system', async (m) => ({ totals: {}, bases: [], lines: [], dayOf: () => `${m}-01` }), { now: t0 + SNAPSHOT_BACKOFF_MS + 5000 });
  assert.deepEqual(later.written, ['2026-08']);
  assert.equal(JSON.parse(String(row(x.raw, 'SELECT value FROM admin_settings WHERE key=?', FAILURES_KEY)!.value))['2026-08'], undefined);
});

test('the freeze is not turned on while a closed month has no stored figures (FREEZE_MONTHS_MISSING, naming the months)', async () => {
  const x = setup();
  x.raw.prepare("INSERT INTO accounting_periods(month,closed_at,closed_by) VALUES ('2026-09','2026-10-01T00:00:00Z','owner')").run();
  // Its store failed three times just now: backed off, so the switch's own run does not store it either.
  x.raw.prepare('INSERT INTO admin_settings(key,value) VALUES (?,?)').run(FAILURES_KEY, JSON.stringify({ '2026-09': { count: 3, last_at: new Date().toISOString(), error: 'D1 timeout' } }));
  const res = await put(x.owner, '/f/books/freeze', { on: true });
  const body = await json(res.clone());
  assert.equal(res.status, 409, JSON.stringify(body));
  assert.equal(body.code, 'FREEZE_MONTHS_MISSING');
  assert.deepEqual(body.details.months, ['2026-09']);
  assert.match(body.error, /2026-09/);
  assert.equal((await ok(await get(x.owner, '/f/books'), 'books')).freeze.on, false);
  // Turning it off is never refused.
  await ok(await put(x.owner, '/f/books/freeze', { on: false }), 'switch off');
});

test('switch ON: a month with a figure still unknown is not closed (MONTH_FIGURES_UNKNOWN); switch OFF: it closes, is NOT stored while unknown, is listed, reads live and never holds the switch off', async () => {
  const x = setup();
  x.add('ORD-NOCOST', `${SALE_MONTH}-04T10:00:00Z`, 1, null);
  x.raw.exec(`INSERT INTO accounting_periods(month,closed_at,closed_by) VALUES ('2026-08','2026-09-01T00:00:00Z','owner')`);
  x.raw.prepare('INSERT INTO admin_settings(key,value) VALUES (?,?)').run('ops:finance_freeze_closed_months', JSON.stringify({ on: true, at: new Date().toISOString(), by: 'owner' }));
  const refusedClose = await post(x.owner, '/o/periods/close', { month: SALE_MONTH });
  const body = await json(refusedClose.clone());
  assert.equal(refusedClose.status, 409, JSON.stringify(body));
  assert.equal(body.code, 'MONTH_FIGURES_UNKNOWN');
  assert.ok(body.details.figures.includes('cogs_iqd'), JSON.stringify(body.details));
  assert.equal(row(x.raw, 'SELECT COUNT(*) n FROM accounting_periods WHERE month=?', SALE_MONTH)?.n, 0);
  // Off: the month closes as before; the close tries that month only (August stays the jobs'), and does not store it
  // while its goods cost is unknown.
  await ok(await put(x.owner, '/f/books/freeze', { on: false }), 'switch off');
  const closed = await ok(await post(x.owner, '/o/periods/close', { month: SALE_MONTH }), 'close october');
  assert.deepEqual(closed.stored, []);
  assert.equal(row(x.raw, "SELECT COUNT(*) n FROM finance_month_snapshots WHERE kind='closed'")?.n, 0);
  const books = await ok(await get(x.owner, '/f/books'), 'books');
  const october = books.unstored.find((u: { month: string }) => u.month === SALE_MONTH);
  assert.equal(october.reason, 'unknown');
  assert.ok(october.figures.includes('cogs_iqd'), JSON.stringify(october));
  // It never holds the switch off: August is stored on the way, October is read live.
  assert.deepEqual(await blockingClosedMonths(x.db), ['2026-08']);
  await ok(await put(x.owner, '/f/books/freeze', { on: true }), 'switch on with an unknown month');
  assert.equal(row(x.raw, "SELECT COUNT(*) n FROM finance_month_snapshots WHERE kind='closed' AND month='2026-08'")?.n, 1);
  const live = await ok(await get(x.owner, `/f/summary?from=${SALE_MONTH}-01&to=${SALE_MONTH}-31`), 'october live');
  assert.deepEqual(live.closed_books.frozen_months, [], 'not frozen: read live');
  assert.equal(live.totals.cogs_iqd, null);
});

test('a month too big: RANGE_TOO_WIDE is listed as too big and tried once a day, a row past 1.5 MB keeps its headline only; neither holds the switch off', async () => {
  const x = setup();
  x.raw.exec(`INSERT INTO accounting_periods(month,closed_at,closed_by) VALUES ('2026-07','2026-08-01T00:00:00Z','owner'),('2026-08','2026-09-01T00:00:00Z','owner')`);
  const tried: string[] = [];
  const many = Array.from({ length: 3000 }, (_, i) => ({ order_id: `ORD-${String(i).padStart(5, '0')}`, totals: Object.fromEntries(ORDER_FIELDS.map((f) => [f, 123456789])) })) as unknown as OrderProfitBase[];
  const compute: ComputeMonth = async (month) => {
    tried.push(month);
    if (month === '2026-07') throw Object.assign(new Error('too wide'), { code: 'RANGE_TOO_WIDE' });
    return { totals: Object.fromEntries(HEADLINE_FIELDS.map((f) => [f, 0])), bases: many, lines: [], dayOf: () => `${month}-02` };
  };
  const first = await runCloseSnapshots(x.db, 'system', compute, { max: 5 });
  assert.deepEqual([first.unstorable, first.written, first.failed], [['2026-07'], ['2026-08'], []]);
  const stored = JSON.parse(String(row(x.raw, "SELECT figures_json FROM finance_month_snapshots WHERE kind='closed' AND month='2026-08'")!.figures_json));
  assert.deepEqual([stored.orders, stored.orders_omitted], [{}, 3000], 'the headline only');
  assert.ok(String(row(x.raw, "SELECT figures_json FROM finance_month_snapshots WHERE month='2026-08'")!.figures_json).length < 1_500_000);
  const again = await runCloseSnapshots(x.db, 'system', compute, { max: 5 });
  assert.deepEqual(again.unstorable, ['2026-07'], 'not tried again within the day');
  assert.deepEqual(tried, ['2026-07', '2026-08']);
  assert.deepEqual(await blockingClosedMonths(x.db), []);
  const books = await ok(await get(x.owner, '/f/books'), 'books');
  assert.deepEqual(books.unstored.map((u: { month: string; reason: string }) => [u.month, u.reason]).sort(), [['2026-07', 'too_big'], ['2026-08', 'headline_only']]);
});

test('the baseline is saved twelve months a request; `next` names where the screen continues', async () => {
  const x = setup();
  x.add('ORD-OLD', '2025-01-10T10:00:00Z', 1);
  const first = await ok(await post(x.owner, '/f/books/baseline', {}), 'baseline, first part');
  assert.equal(first.written.length, 12);
  assert.equal(first.next, '2026-01');
  const second = await ok(await post(x.owner, '/f/books/baseline', {}), 'baseline, the rest');
  assert.equal(second.next, null);
  assert.equal(second.written[0], '2026-01');
  assert.equal(second.written.at(-1), baghdadDay().slice(0, 7));
});

test('the quarter-hour sweep never passes its cap, puts refunds first, and a pass over many stored sales with many changes completes over several ticks; the store waits for a tick with room', async () => {
  const x = setup();
  const N = 450, ids = Array.from({ length: N }, (_, i) => `ORD-B${String(i).padStart(4, '0')}`);
  for (const id of ids) x.add(id, `${SALE_MONTH}-05T10:00:00Z`, 1);
  x.raw.prepare("INSERT INTO accounting_periods(month,closed_at,closed_by) VALUES (?,?,'owner')").run(SALE_MONTH, new Date().toISOString());
  // The store runs last in the tick and only when what is left covers the month.
  assert.equal(await closedMonthsStoreTick(x.db, 40), null, 'no room: not even tried');
  const stored = await closedMonthsStoreTick(x.db, 300);
  assert.deepEqual(stored?.written, [SALE_MONTH]);
  await ok(await put(x.owner, '/f/books/freeze', { on: true }), 'switch on');
  // 250 wages recalculated and 5 refunds, after the close.
  const wage = x.raw.prepare(`INSERT INTO finance_order_costs(id,order_id,order_item_id,rule_id,rule_version,rule_name,group_key,staff_id,category_id,milestone,base_iqd,qty,amount_iqd,cost_day,state,snapshot)
    VALUES (?,?,NULL,'rule:budget',1,'تجهيز','prep','staff_sajjad',(SELECT id FROM expense_categories LIMIT 1),'delivered',0,1,1000,?,'approved','{}')`);
  for (const id of ids.slice(0, 250)) wage.run(`cost_${id}`, id, `${SALE_MONTH}-05`);
  for (const id of ids.slice(440, 445)) x.refund(`case-${id}`, id, baghdadDay());
  await restartSweep(x.db);
  const counted = countingD1(x.db);
  let ticks = 0, refundsFirst = false;
  for (; ticks < 20; ticks++) {
    const before = counted.executed;
    const tick = await closedBooksTick(counted.db);
    const spent = counted.executed - before;
    assert.ok(spent <= SWEEP_STATEMENT_CAP + 1, `tick ${ticks}: ${spent} statements (cap ${SWEEP_STATEMENT_CAP} + the switch read)`);
    assert.notEqual((tick as { cut?: boolean }).cut, true, `tick ${ticks} was cut off by its cap`);
    if (ticks === 0) refundsFirst = Number(row(x.raw, "SELECT COUNT(*) n FROM finance_closed_month_lines WHERE kind='refund'")?.n) === 5;
    if (row(x.raw, 'SELECT value FROM admin_settings WHERE key=?', SWEPT_KEY)?.value === baghdadDay()) break;
  }
  assert.ok(refundsFirst, 'the refunds are written on the first tick');
  assert.ok(ticks >= 2 && ticks < 20, `completed over several ticks (${ticks + 1})`);
  assert.equal(row(x.raw, 'SELECT COUNT(*) n FROM finance_closed_month_lines')?.n, 255, 'every change written once');
  assert.equal(row(x.raw, 'SELECT COUNT(DISTINCT order_id) n FROM finance_closed_month_lines')?.n, 255);
});

test('approved corrections of each kind leave the books checks ok (2990 has its own reason class); a correction entry no approved row explains is still unattributed', async () => {
  const x = setup();
  const month = baghdadDay().slice(0, 7);
  const kinds = [
    { kind: 'wage', debit_account: '5100', credit_account: '2100', person_id: 'staff_sajjad' },
    { kind: 'wage', debit_account: '2100', credit_account: '1400', person_id: 'staff_sajjad' },
    { kind: 'capital', debit_account: '1000', credit_account: '3100' },
    { kind: 'benefit', debit_account: '5200', credit_account: '2450' },
    { kind: 'settlement', debit_account: '2990', credit_account: '4000' },
  ];
  const keys = ['staff_ledger_vs_journal', 'investor_profit_vs_journal', 'investor_capital_vs_journal', 'settlement_2990_unexplained'];
  const counts = async () => Object.fromEntries((await runFinanceChecks(x.db)).checks.filter((c) => keys.includes(c.key)).map((c) => [c.key, c.count]));
  assert.deepEqual(await counts(), Object.fromEntries(keys.map((k) => [k, 0])), 'clean before');
  const ids: string[] = [];
  for (const k of kinds) ids.push((await ok(await post(x.fin, '/c', proposal({ ...k, finding: '', effective_month: month, amount_iqd: 7000, reason: `Approved ${k.kind} fix` })), `propose ${k.kind}`)).correction.id);
  await ok(await post(x.owner, '/f/corrections/approve', { ids }), 'approve all');
  const report = await runFinanceChecks(x.db);
  assert.deepEqual(await counts(), Object.fromEntries(keys.map((k) => [k, 0])), 'still clean after approval');
  assert.equal(report.ok, true, JSON.stringify(report.checks.filter((c) => c.severity === 'error' && c.count)));
  const statement = await settlement2990Statement(x.db);
  assert.deepEqual(statement?.classes.map((c) => [c.class, c.amount_iqd]), [['correction', -7000]]);
  // A journal entry that says 'correction' with no approved row behind it is a hand entry: still unattributed.
  const plan = journalPlan(x.db, { key: 'correction:none', day: baghdadDay(), title: 'hand entry', source: 'correction', sourceId: 'none', actor: 'owner' },
    [{ account: '5100', debit: 3000 }, { account: '2100', credit: 3000 }]);
  await x.db.batch(plan.statements);
  const after = (await runFinanceChecks(x.db)).checks.find((c) => c.key === 'staff_ledger_vs_journal')!;
  assert.deepEqual([after.count, after.sample], [1, ['unattributed']]);
});
