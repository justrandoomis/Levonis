/**
 * MONEY-FIX STAGE F5 «Nothing changes until you approve it» (owner decisions 2026-12-14; DECISIONS row 402; migration
 * 0269; worker/lib/correctionsDesk.ts, worker/lib/closedBooks.ts).
 *
 *   - corrections are append-only: once decided, no UPDATE and no DELETE (CORRECTION_APPEND_ONLY);
 *   - a financial admin proposes, an assistant cannot; only the owner approves (403 to anyone else);
 *   - approval and its journal pair succeed or fail together; approval into a closed month is MONTH_CLOSED;
 *   - the baseline is written once per month and never changes;
 *   - with the freeze switch ON, a refund after a month's close moves no closed-month figure and appears dated in the
 *     open month; with the switch OFF the reports are exactly today's.
 *
 * Every figure, name and id is invented. Run: node --import tsx --test tests/correctionsDeskF5.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asD1, freshDb, get, json, post, put, row, stubApp } from './fixtures/app';
import { adminFinanceWorkspaceRoutes } from '../worker/routes/adminFinanceWorkspace';
import { adminFinanceCorrectionsRoutes } from '../worker/routes/adminFinanceCorrections';
import { approveCorrections } from '../worker/lib/correctionsDesk';
import { baghdadDay } from '../worker/lib/operations';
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
  const mount = (a: Parameters<Parameters<typeof stubApp>[2]>[0]) => { a.route('/f', adminFinanceWorkspaceRoutes); a.route('/c', adminFinanceCorrectionsRoutes); };
  const owner = stubApp(db, OWNER, mount), fin = stubApp(db, FIN, mount), helper = stubApp(db, HELPER, mount);
  const env = { DB: db, INITIAL_ADMIN_EMAIL: 'boss@x.co' } as unknown as Env;
  const add = (id: string, delivered: string, qty = 2) => {
    raw.prepare(`INSERT INTO orders(id,user_id,status,address_snapshot,delivery_method_id,delivery_method_snapshot,payment_method_id,subtotal_iqd,exchange_rate,total_iqd,due_on_delivery_iqd,shipping_iqd,created_at,delivered_at)
      VALUES (?,'buyer','delivered','{}','standard','{}','cash',?,1400,?,?,5000,?,?)`).run(id, qty * 25000, qty * 25000 + 5000, qty * 25000 + 5000, delivered, delivered);
    raw.prepare(`INSERT INTO order_items(id,order_id,product_id,name_snapshot,qty,unit_price_iqd,line_total_iqd,cost_iqd,cost_basis)
      VALUES (?,?,'sold','Sold product',?,25000,?,10000,'snapshot')`).run(`${id}:item`, id, qty, qty * 25000);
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
