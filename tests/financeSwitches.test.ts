/**
 * MONEY-FIX STAGE F0 — THE SAFETY SWITCHES (owner D44 accepted 2026-12-13; DECISIONS row 395; migration 0264).
 *
 * - Pay later: the code default is off, the stored policy is off after 0264, and saving it ON is refused with 409
 *   BNPL_BOOKS_MISSING while its books do not exist; saving it off is stored. A new checkout's eligibility reads
 *   BNPL_DISABLED; repayment never reads the switch.
 * - System expense categories: the five (the month's promotion on the owner, staff service commissions, warranty and Levo
 *   Care claim costs, staff wages) are refused on a hand entry and on an edit (400 SYSTEM_CATEGORY), marked `system` on the
 *   category list, and a row filed under one by hand may still be moved out. The promotion's own writer still writes, and
 *   stamps `source = 'system'`.
 * - 0264 on a database with rows: every row a system writer made is stamped 'system', a hand row stays 'manual', and the
 *   four guards it lifts for the stamp stand again exactly as they were.
 * - One enabled promotion per month: a second hits the unique index, the first stays; a disabled one may share the month.
 * - A promotion expense is never linked to an order, by its promotion row or by its category; a legacy link is listed by
 *   the books check, and so is a hand row in a system category.
 * - No Meta Purchase for an order on an admin, investor or payroll-linked account; a customer's still leaves.
 *
 * Every figure is invented (DECISIONS row 316). Run: node --import tsx --test tests/financeSwitches.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { asD1, dbThrough, freshDb, get, json, OWNER, patch, post, put, stubApp, type App } from './fixtures/app';
import { month, order, previousMonth, world } from './fixtures/financeWorld';
import { expenseWorld } from './fixtures/financeCosts';
import { legacyManualExpense } from './fixtures/legacyExpense';
import { adminFinanceRoutes } from '../worker/routes/adminFinance';
import { adminFinanceWorkspaceRoutes } from '../worker/routes/adminFinanceWorkspace';
import { adminFinanceOperationsRoutes } from '../worker/routes/adminFinanceOperations';
import { adminRoutes } from '../worker/routes/admin';
import { SETTING_DEFAULTS, getSetting } from '../worker/lib/settings';
import { BNPL_BOOKS_READY, bnplEligibility } from '../worker/lib/bnpl';
import { SYSTEM_EXPENSE_CATEGORIES } from '../worker/lib/systemExpenses';
import { runFinanceChecks } from '../worker/lib/financeChecks';
import { queueMetaPurchase } from '../worker/lib/metaCapi';
import { classifyHost } from '../worker/lib/hosts';
import type { AppContext } from '../worker/lib/types';

type W = ReturnType<typeof world>;
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SQL_0264 = readFileSync(join(ROOT, 'migrations', '0264_finance_switches.sql'), 'utf8');
const ownerApp = (w: W): App => stubApp(w.db, { id: 'admin', email: 'boss@x.co', role: 'admin', admin_scope: 'full' }, (a) => {
  a.route('/f', adminFinanceWorkspaceRoutes); a.route('/e', adminFinanceRoutes); a.route('/o', adminFinanceOperationsRoutes);
});
const one = <T>(w: { raw: { prepare(s: string): { get(...a: unknown[]): unknown } } }, sql: string, ...args: unknown[]) => w.raw.prepare(sql).get(...args) as T;
const ensureWages = (w: W) => w.raw.exec("INSERT OR IGNORE INTO expense_categories(id,slug,name_ar,name_en) VALUES ('finance_staff_wages','finance-staff-wages','أجور الموظفين','Staff wages')");

// ═══════════════════════════════════════════════ pay later

test('pay later: the code default is off, 0264 turns the stored policy off, and saving it ON is refused (BNPL_BOOKS_MISSING)', async () => {
  assert.equal(SETTING_DEFAULTS.bnplPolicy.enabled, false, 'the code default');
  assert.equal(BNPL_BOOKS_READY, false);
  const raw = freshDb();
  const stored = JSON.parse((raw.prepare("SELECT value FROM admin_settings WHERE key='bnplPolicy'").get() as { value: string }).value);
  assert.equal(stored.enabled, false, '0066 seeded it on; 0264 turned it off');
  assert.equal(stored.due_days, 30, 'every other field kept');
  // A database still at 0260 holds the seeded ON; 0264 switches it off.
  const before = dbThrough('0260');
  assert.equal(JSON.parse((before.prepare("SELECT value FROM admin_settings WHERE key='bnplPolicy'").get() as { value: string }).value).enabled, true);
  before.exec(SQL_0264);
  assert.equal((await getSetting(asD1(before), 'bnplPolicy')).enabled, false);

  raw.exec(`INSERT INTO users(id,email,name,role) VALUES ('${OWNER.id}','${OWNER.email}','Owner','admin'),('cust','c@x.co','Customer','customer')`);
  const app = stubApp(asD1(raw), OWNER, (a) => a.route('/api/admin', adminRoutes));
  const on = await put(app, '/api/admin/settings/bnplPolicy', { value: { ...stored, enabled: true } });
  assert.equal(on.status, 409);
  assert.equal((await json(on)).code, 'BNPL_BOOKS_MISSING');
  assert.equal(JSON.parse((raw.prepare("SELECT value FROM admin_settings WHERE key='bnplPolicy'").get() as { value: string }).value).enabled, false, 'nothing stored');
  const off = await put(app, '/api/admin/settings/bnplPolicy', { value: { ...stored, enabled: false, due_days: 20 } });
  assert.equal(off.status, 200, await off.clone().text());
  assert.equal((await getSetting(asD1(raw), 'bnplPolicy')).due_days, 20, 'saving it off (or another field) is stored as before');
  // A new checkout reads the switch: pay later is not offered.
  assert.equal((await bnplEligibility(asD1(raw), 'cust', null)).reason, 'BNPL_DISABLED');
});

test('pay later: switching it off reaches only a new checkout — repayment, the overdue sweep and the ledger never read it', () => {
  const src = readFileSync(join(ROOT, 'worker/lib/bnpl.ts'), 'utf8');
  const sweep = src.slice(src.indexOf('export async function sweepBnplOverdue'));
  assert.doesNotMatch(sweep.slice(0, sweep.indexOf('\n}\n')), /bnplPolicy|policy\.enabled/, 'the sweep does not read the switch');
  const routes = readFileSync(join(ROOT, 'worker/routes/memberships.ts'), 'utf8');
  const repay = routes.slice(routes.indexOf("membershipsRoutes.post('/bnpl/repay'"));
  assert.doesNotMatch(repay.slice(0, repay.indexOf('\n});\n')), /bnplEligibility|bnplPolicy/, 'repayment does not read the switch');
});

// ═══════════════════════════════════════════════ system expense categories

test('a hand entry or an edit in a system category is refused (SYSTEM_CATEGORY); the list marks them; a misfiled row may move out', async () => {
  const w = expenseWorld(), app = ownerApp(w);
  ensureWages(w);
  const day = one<{ d: string }>(w, "SELECT expense_day AS d FROM operating_expenses WHERE id='rent'").d;
  for (const category of SYSTEM_EXPENSE_CATEGORIES) {
    const res = await post(app, '/e/expenses', { category_id: category, amount_iqd: 5000, expense_day: day, title: 'by hand' });
    assert.equal(res.status, 400, category);
    assert.equal((await json(res)).code, 'SYSTEM_CATEGORY', category);
  }
  assert.equal(one<{ n: number }>(w, "SELECT COUNT(*) n FROM operating_expenses WHERE title='by hand'").n, 0, 'nothing written');
  // Moved into one by an edit: refused, the row unchanged.
  const moved = await patch(app, '/e/expenses/rent', { category_id: 'exp_care_claims' });
  assert.equal(moved.status, 400);
  assert.equal((await json(moved)).code, 'SYSTEM_CATEGORY');
  assert.equal(one<{ c: string }>(w, "SELECT category_id c FROM operating_expenses WHERE id='rent'").c, 'rent');
  // A row filed under one by hand before the guard: not edited in place, but moved out to an ordinary category.
  legacyManualExpense(w.raw, `INSERT INTO operating_expenses(id,category_id,amount_iqd,expense_day,title,created_by) VALUES ('old-hand','exp_service_commissions',4000,'${day}','Typed by hand','admin')`);
  assert.equal((await patch(app, '/e/expenses/old-hand', { amount_iqd: 4500 })).status, 400);
  const out = await patch(app, '/e/expenses/old-hand', { category_id: 'rent' });
  assert.equal(out.status, 200, await out.clone().text());
  // An ordinary category is entered as before.
  assert.equal((await post(app, '/e/expenses', { category_id: 'power', amount_iqd: 5000, expense_day: day, title: 'Bill' })).status, 200);
  const cats = (await json(await get(app, '/e/expense-categories'))).categories as Array<{ id: string; system: boolean }>;
  for (const c of cats) assert.equal(c.system, (SYSTEM_EXPENSE_CATEGORIES as readonly string[]).includes(c.id), c.id);
  assert.ok(cats.some((c) => c.system) && cats.some((c) => !c.system));
});

test('the system writer still writes its category, and stamps the row source = system', async () => {
  const w = world(), app = ownerApp(w);
  const res = await post(app, '/f/promotions', { month: previousMonth(), currency: 'IQD', amount: 90000 });
  const body = await json(res);
  assert.equal(res.status, 200, JSON.stringify(body));
  const row = one<{ category_id: string; source: string }>(w, 'SELECT category_id, source FROM operating_expenses WHERE id=?', body.promotion.expense_id);
  assert.deepEqual([row.category_id, row.source], ['exp_owner_marketing', 'system']);
  // An edit through the promotion page keeps the stamp; a hand entry is 'manual'.
  assert.equal((await patch(app, `/f/promotions/${body.id}`, { version: 1, amount: 95000 })).status, 200);
  assert.equal(one<{ source: string }>(w, 'SELECT source FROM operating_expenses WHERE id=?', body.promotion.expense_id).source, 'system');
  const hand = await json(await post(app, '/e/expenses', { category_id: 'rent', amount_iqd: 1000, expense_day: `${month()}-01`, title: 'Rent' }));
  assert.equal(one<{ source: string }>(w, 'SELECT source FROM operating_expenses WHERE id=?', hand.ids[0]).source, 'manual');
});

// ═══════════════════════════════════════════════ migration 0264 on a database with rows

function seededAt0260() {
  const raw = dbThrough('0260');
  const m = month(), day = `${m}-02`;
  raw.exec(`INSERT INTO users(id,email,name,role,admin_scope) VALUES ('admin','boss@x.co','Owner','admin','full'),('buyer','buyer@x.co','Buyer','customer',NULL);
    INSERT INTO products(id,name,slug,price_iqd,stock,product_cost_iqd) VALUES ('product','Printer','fig-printer',25000,0,999);
    INSERT INTO expense_categories(id,slug,name_ar) VALUES ('rent','fig-rent','إيجار');`);
  order(raw as never, { id: 'shipped' });
  raw.exec(`INSERT INTO operating_expenses(id,category_id,amount_iqd,expense_day,title,created_by) VALUES
      ('rent','rent',100000,'${day}','Rent','admin'),
      ('promo-exp','exp_owner_marketing',240000,'${m}-01','Promotion','admin'),
      ('wage-exp','rent',7500,'${day}','Packing wage','admin'),
      ('fee-exp','rent',3000,'${day}','Courier fee','admin'),
      ('claim-exp','exp_warranty_claims',6000,'${day}','Claim','admin');
    INSERT INTO finance_monthly_promotions(id,month,title,currency,amount_minor,exchange_rate,amount_iqd,enabled,expense_id,version,created_by,created_at,updated_at) VALUES ('promo','${m}','ترويج','IQD',240000,1,240000,1,'promo-exp',1,'admin','now','now');
    INSERT INTO finance_order_costs(id,order_id,order_item_id,rule_id,rule_version,rule_name,group_key,staff_id,category_id,milestone,qty,amount_iqd,cost_day,state,expense_id,snapshot) VALUES ('c1','shipped',NULL,'r1',1,'Packing wage','g1','staff_sajjad','rent','delivered',1,7500,'${day}','approved','wage-exp','{}');
    INSERT INTO finance_collections(id,order_id,payer,amount_iqd,fee_iqd,collection_day,reference,actor_id,created_at,expense_id) VALUES ('col1','shipped','courier',52000,3000,'${day}','','admin','now','fee-exp');`);
  return raw;
}
const triggerSql = (raw: ReturnType<typeof dbThrough>, name: string) =>
  String((raw.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?").get(name) as { sql: string } | undefined)?.sql ?? '')
    .replace(/IF NOT EXISTS\s+/i, '').replace(/\s+/g, ' ').trim();

test('0264 stamps every system-written row, keeps a hand row manual, and puts the four guards back exactly', () => {
  const raw = seededAt0260();
  const guards = ['expense_closed_update', 'expense_generated_update', 'finance_promotion_expense_guard', 'courier_fee_expense_update'];
  const before = Object.fromEntries(guards.map((g) => [g, triggerSql(raw, g)]));
  for (const g of guards) assert.ok(before[g], `${g} exists before`);
  raw.exec(SQL_0264);
  const source = Object.fromEntries((raw.prepare('SELECT id, source FROM operating_expenses ORDER BY id').all() as Array<{ id: string; source: string }>).map((r) => [r.id, r.source]));
  // claim-exp has no service_claim_costs row here (a hand row in a claims category): it stays manual, and the books check names it.
  assert.deepEqual(source, { 'claim-exp': 'manual', 'fee-exp': 'system', 'promo-exp': 'system', rent: 'manual', 'wage-exp': 'system' });
  for (const g of guards) assert.equal(triggerSql(raw, g), before[g], `${g} is back word for word`);
  assert.throws(() => raw.exec("UPDATE operating_expenses SET title='x' WHERE id='wage-exp'"), /Correct the source operation/);
  assert.throws(() => raw.exec("UPDATE operating_expenses SET title='x' WHERE id='promo-exp'"), /Correct the monthly promotion source/);
  assert.throws(() => raw.exec("UPDATE operating_expenses SET source='other' WHERE id='rent'"), /CHECK constraint/);
  // The column's default is the old Worker's: a row it writes during the deploy is 'manual'.
  raw.exec(`INSERT INTO operating_expenses(id,category_id,amount_iqd,expense_day,title) VALUES ('later','rent',1,'${month()}-03','x')`);
  assert.equal((raw.prepare("SELECT source FROM operating_expenses WHERE id='later'").get() as { source: string }).source, 'manual');
});

// ═══════════════════════════════════════════════ one enabled promotion per month

test('a second enabled promotion in one month hits the unique index and the first stays; a disabled one may share it', async () => {
  const w = expenseWorld(), m = month();
  w.raw.exec(`INSERT INTO operating_expenses(id,category_id,amount_iqd,expense_day,title,created_by,source) VALUES ('promo-2','exp_owner_marketing',50000,'${m}-01','Again','admin','system'),('promo-3','exp_owner_marketing',50000,'${m}-01','Off','admin','system')`);
  assert.throws(() => w.raw.exec(`INSERT INTO finance_monthly_promotions(id,month,title,currency,amount_minor,exchange_rate,amount_iqd,enabled,expense_id,version,created_by,created_at,updated_at) VALUES ('promo2','${m}','x','IQD',50000,1,50000,1,'promo-2',1,'admin','now','now')`), /UNIQUE constraint failed/);
  w.raw.exec(`INSERT INTO finance_monthly_promotions(id,month,title,currency,amount_minor,exchange_rate,amount_iqd,enabled,expense_id,version,created_by,created_at,updated_at) VALUES ('promo3','${m}','x','IQD',50000,1,50000,0,'promo-3',1,'admin','now','now')`);
  // Switching the disabled one on is refused too.
  assert.throws(() => w.raw.exec("UPDATE finance_monthly_promotions SET enabled=1 WHERE id='promo3'"), /UNIQUE constraint failed/);
  const enabled = w.raw.prepare('SELECT id, amount_iqd FROM finance_monthly_promotions WHERE month=? AND enabled=1').all(m) as Array<{ id: string; amount_iqd: number }>;
  assert.deepEqual(enabled.map((r) => [r.id, r.amount_iqd]), [['promo', 240000]], 'the first stays, unchanged');
  // The page's own door says so before the database has to.
  const res = await post(ownerApp(w), '/f/promotions', { month: m, currency: 'IQD', amount: 1000 });
  assert.equal(res.status, 409);
});

// ═══════════════════════════════════════════════ promotion links and the books checks

test('a promotion expense is never linked to an order, by its row or its category; legacy links and hand rows are listed by the books checks', async () => {
  const w = expenseWorld(), app = ownerApp(w), day = one<{ d: string }>(w, "SELECT expense_day AS d FROM operating_expenses WHERE id='rent'").d;
  legacyManualExpense(w.raw, `INSERT INTO operating_expenses(id,category_id,amount_iqd,expense_day,title,created_by) VALUES ('mkt','exp_owner_marketing',8000,'${day}','Ad, typed','admin')`);
  for (const expense of ['promo-exp', 'mkt']) {
    const res = await post(app, '/o/expense-links', { expense_id: expense, order_id: 'shipped', allocation_basis: 'none', target_type: 'all' });
    assert.equal(res.status, 400, expense);
    assert.equal((await json(res)).code, 'EXPENSE_LINK_PROMOTION', expense);
  }
  const clean = new Map((await runFinanceChecks(w.db)).checks.map((c) => [c.key, c]));
  assert.deepEqual([clean.get('promotion_linked_to_order')!.count, clean.get('manual_system_category_expenses')!.count], [0, 1], 'the typed ad is a hand row in a system category');
  assert.deepEqual(clean.get('manual_system_category_expenses')!.sample, ['mkt']);
  // A link made before the door refused it (written straight, as only an old release could).
  w.raw.exec("INSERT INTO finance_expense_links(expense_id,order_id) VALUES ('promo-exp','shipped')");
  const found = new Map((await runFinanceChecks(w.db)).checks.map((c) => [c.key, c]));
  const linked = found.get('promotion_linked_to_order')!;
  assert.deepEqual([linked.severity, linked.count, linked.amount_iqd, linked.sample], ['error', 1, 240000, ['promo-exp']]);
  assert.equal(found.get('manual_system_category_expenses')!.count, 1, 'the promotion\'s own row is the system\'s, not a hand row');
});

// ═══════════════════════════════════════════════ Meta: no Purchase for the shop's own people

async function purchaseFor(user: { id: string; email: string; role?: string; is_investor?: number }, seed?: (raw: ReturnType<typeof freshDb>) => void) {
  const raw = freshDb();
  raw.prepare('INSERT INTO users(id,email,name,role,is_investor) VALUES (?,?,?,?,?)').run(user.id, user.email, 'Person', user.role ?? 'customer', user.is_investor ?? 0);
  seed?.(raw);
  const sent: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url).startsWith('https://graph.facebook.com/')) { sent.push(String(init?.body)); return new Response('{}', { status: 200 }); }
    return realFetch(url, init);
  }) as typeof fetch;
  const pending: Promise<unknown>[] = [];
  const app = new Hono<AppContext>();
  app.use('*', async (c, next) => { c.set('host', classifyHost('levonis-iq.com', 'levonis-iq.com')); await next(); });
  app.post('/buy', (c) => {
    queueMetaPurchase(c, user, { id: 'ORD-F0F0F0F0F0', totalIqd: 30000, exchangeRate: 1500, lines: [{ product_id: 'p1', qty: 1, unit: 30000 }] }, { quickBuy: false });
    return c.json({ ok: true });
  });
  try {
    const res = await app.request('https://levonis-iq.com/buy', { method: 'POST', headers: { 'User-Agent': 'Mozilla/5.0 Chrome/130', 'CF-Connecting-IP': '203.0.113.7' } },
      { DB: asD1(raw), META_CAPI_ACCESS_TOKEN: 'tok' } as never,
      { waitUntil: (p: Promise<unknown>) => pending.push(p), passThroughOnException: () => {} } as never);
    assert.equal(res.status, 200);
    await Promise.all(pending);
  } finally {
    globalThis.fetch = realFetch;
  }
  return sent.flatMap((b) => JSON.parse(new URLSearchParams(b).get('data')!) as Array<{ event_name: string }>);
}

test('no Meta Purchase for an order on an admin, investor or payroll-linked account; a customer\'s still leaves', async () => {
  assert.deepEqual((await purchaseFor({ id: 'cust', email: 'c@x.co' })).map((e) => e.event_name), ['Purchase'], 'a customer\'s order is reported');
  assert.deepEqual(await purchaseFor({ id: 'own', email: 'boss@x.co', role: 'admin' }), [], 'the owner / any admin');
  assert.deepEqual(await purchaseFor({ id: 'inv', email: 'i@x.co', is_investor: 1 }), [], 'an investor');
  assert.deepEqual(await purchaseFor({ id: 'emp', email: 'e@x.co' }, (raw) => raw.exec("UPDATE finance_staff SET user_id='emp' WHERE id='staff_sajjad'")), [], 'an employee on the payroll');
  // An employee who has left is a customer again.
  assert.deepEqual((await purchaseFor({ id: 'gone', email: 'g@x.co' }, (raw) => raw.exec("UPDATE finance_staff SET user_id='gone', active=0, archived_at='2026-01-01T00:00:00Z' WHERE id='staff_sajjad'"))).map((e) => e.event_name), ['Purchase']);
});

// ═══════════════════════════════════════════════ 0265: the database half of the system categories

test('0265: a system category needs the system stamp — a bare insert is refused, a system row keeps its stamp, a legacy hand row may still be corrected', () => {
  const w = expenseWorld(), raw = w.raw;
  const day = one<{ d: string }>(w, "SELECT expense_day AS d FROM operating_expenses WHERE id='rent'").d;
  const ins = (id: string, cat: string, source?: string) =>
    raw.exec(`INSERT INTO operating_expenses(id,category_id,amount_iqd,expense_day,title${source ? ',source' : ''}) VALUES ('${id}','${cat}',1000,'${day}','x'${source ? `,'${source}'` : ''})`);
  for (const cat of SYSTEM_EXPENSE_CATEGORIES) assert.throws(() => ins(`bare-${cat}`, cat), /SYSTEM_CATEGORY/, cat);
  for (const cat of SYSTEM_EXPENSE_CATEGORIES) assert.throws(() => ins(`hand-${cat}`, cat, 'manual'), /SYSTEM_CATEGORY/, cat);
  ins('sys', 'exp_care_claims', 'system');
  // A system row is edited, voided and restored by its writer; it never loses the stamp.
  raw.exec("UPDATE operating_expenses SET amount_iqd=1200, voided_at='2026-01-01' WHERE id='sys'");
  raw.exec("UPDATE operating_expenses SET voided_at=NULL WHERE id='sys'");
  assert.throws(() => raw.exec("UPDATE operating_expenses SET source='manual' WHERE id='sys'"), /SYSTEM_CATEGORY/);
  // An ordinary row is not moved into one without the stamp; the writer's own move (with it) is allowed.
  ins('plain', one<{ c: string }>(w, "SELECT category_id AS c FROM operating_expenses WHERE id='rent'").c);
  assert.throws(() => raw.exec("UPDATE operating_expenses SET category_id='exp_care_claims' WHERE id='plain'"), /SYSTEM_CATEGORY/);
  raw.exec("UPDATE operating_expenses SET category_id='exp_care_claims', source='system' WHERE id='plain'");
  // A row filed under one by hand before 0264 stays correctable: void, restore, edit, move out.
  legacyManualExpense(raw, `INSERT INTO operating_expenses(id,category_id,amount_iqd,expense_day,title) VALUES ('legacy','exp_owner_marketing',5000,'${day}','typed')`);
  raw.exec("UPDATE operating_expenses SET voided_at='2026-01-01' WHERE id='legacy'");
  raw.exec("UPDATE operating_expenses SET voided_at=NULL, amount_iqd=5100 WHERE id='legacy'");
  raw.exec("UPDATE operating_expenses SET category_id=(SELECT category_id FROM operating_expenses WHERE id='rent') WHERE id='legacy'");
  // The helper put the insert trigger back.
  assert.throws(() => ins('after', 'exp_owner_marketing'), /SYSTEM_CATEGORY/);
  // Ordinary categories are untouched.
  ins('power-row', one<{ c: string }>(w, "SELECT category_id AS c FROM operating_expenses WHERE id='rent'").c);
});

test('0265 spells the same five categories as systemExpenses.ts, in both triggers', () => {
  const sql = readFileSync(join(ROOT, 'migrations', '0265_system_expense_source.sql'), 'utf8').split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  const lists = [...sql.matchAll(/category_id IN \(([^)]*)\)/g)].map((m) => m[1].split(',').map((x) => x.trim().replace(/'/g, '')).sort());
  assert.equal(lists.length, 2);
  for (const list of lists) assert.deepEqual(list, [...SYSTEM_EXPENSE_CATEGORIES].sort());
});
