/**
 * «شكاوى الأسعار» — the admin redesign's server side (2026-12-14).
 *
 *   - THE SNAPSHOT BUG: a report froze `products.price_iqd`, which V2 publishing never writes, while the
 *     list's «سعرنا الآن» is MIN(pricing_v2_sku_results.final_price_iqd). For an engine-priced product the
 *     frozen figure was an archived price: a wrong gap, and «تغيّر سعرنا» on a report whose price never
 *     moved. Both figures now come from one expression.
 *   - The list's new filters (q / id / sort / min_gap / since), the per-state counts, the badge.
 *   - «حفظ الملاحظة»: a PATCH without `state` saves the note and leaves the decision and its stamp alone.
 *   - Nothing on this route is a cost: assistants reach it.
 *
 * Run: TZ=UTC node --import tsx --test tests/priceReportsAdmin.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { asD1, freshDb, get, json, patch, post, row, stubApp, withoutTriggers, type StubUser } from './fixtures/app';
import { publishV2 } from './fixtures/v2Publish';
import { adminPriceReportRoutes, priceReportRoutes, reportAdminLink } from '../worker/routes/priceReports';

const BUYER: StubUser = { id: 'buyer', role: 'customer', email: 's@x.co' };
const BUYER2: StubUser = { id: 'buyer2', role: 'customer', email: 'k@x.co' };
const ASSISTANT: StubUser = { id: 'helper', role: 'admin', email: 'helper@x.co', admin_scope: 'assistant' };

function seed(raw: DatabaseSync): void {
  raw.exec(`
    INSERT INTO users (id,name,email,password_hash,role) VALUES ('buyer','Sara','s@x.co','h','customer');
    INSERT INTO users (id,name,email,password_hash,role) VALUES ('buyer2','Karwan','k@x.co','h','customer');
    INSERT INTO users (id,name,email,password_hash,role) VALUES ('helper','Hadi','helper@x.co','h','admin');
    INSERT INTO products (id,slug,name,name_ar,price_iqd,product_cost_iqd,status,stock,inventory_mode,selling_type,sale_types)
      VALUES ('p9','spool-9','Spool','بكرة',25000,11000,'active',20,'BASE','direct_sale','["direct_sale"]');
    INSERT INTO products (id,slug,name,name_ar,price_iqd,product_cost_iqd,status,stock,inventory_mode,selling_type,sale_types)
      VALUES ('p10','printer-10','Printer A1','طابعة',600000,410000,'active',3,'BASE','direct_sale','["direct_sale"]');
  `);
}

const customer = (raw: DatabaseSync, who: StubUser = BUYER) =>
  stubApp(asD1(raw), who, (a) => a.route('/api/price-reports', priceReportRoutes));
const desk = (raw: DatabaseSync) => stubApp(asD1(raw), ASSISTANT, (a) => a.route('/api/admin/price-reports', adminPriceReportRoutes));

async function file(raw: DatabaseSync, productId: string, priceIqd: number, who: StubUser = BUYER, extra: Record<string, unknown> = {}) {
  const res = await post(customer(raw, who), '/api/price-reports', { productId, priceIqd, ...extra });
  assert.equal(res.status, 200, await res.clone().text());
  return String((await json(res)).report.id);
}

test('the frozen «our price» is the V2 price the list calls «now» — never the archived products.price_iqd', async () => {
  const raw = freshDb();
  seed(raw);
  await publishV2(raw, 'p9');
  // V2 publishing never writes products.price_iqd (v2/write.ts): the column holds an archived ladder.
  withoutTriggers(raw, ['engine_lock_products'], "UPDATE products SET price_iqd = 31000 WHERE id = 'p9'");
  const v2 = row<{ n: number }>(raw, "SELECT MIN(final_price_iqd) AS n FROM pricing_v2_sku_results WHERE product_id = 'p9'")!.n;
  assert.equal(v2, 25000);

  const id = await file(raw, 'p9', 19000);
  assert.equal(row<{ n: number }>(raw, 'SELECT our_price_iqd AS n FROM price_reports WHERE id = ?', id)!.n, 25000, 'frozen at the V2 price');

  const list = await json(await get(desk(raw), '/api/admin/price-reports?state=all'));
  const r = list.reports.find((x: { id: string }) => x.id === id);
  assert.equal(r.our_price_iqd, 25000);
  assert.equal(r.product.price_now_iqd, 25000);
  // The screen's «تغيّر سعرنا» fires on price_now !== our_price: nothing moved, so nothing is said.
  assert.equal(r.product.price_now_iqd !== null && r.product.price_now_iqd !== r.our_price_iqd, false);
  assert.equal(r.gap_iqd, 6000);
  assert.equal(r.gap_percent, 24);

  // A real move IS a move.
  withoutTriggers(raw, ['pricing_v2_sku_results_update_guard'], "UPDATE pricing_v2_sku_results SET final_price_iqd = 22000, direct_price_iqd = 22000 WHERE product_id = 'p9'");
  const again = await json(await get(desk(raw), `/api/admin/price-reports?id=${id}`));
  assert.equal(again.reports.length, 1);
  assert.equal(again.reports[0].product.price_now_iqd, 22000);
  assert.equal(again.reports[0].our_price_iqd, 25000, 'the frozen figure stays what the customer saw');
});

test('a product the engine does not price still freezes its own row price', async () => {
  const raw = freshDb();
  seed(raw);
  await publishV2(raw, 'p9');
  const id = await file(raw, 'p9', 20000);
  // Take the product off the engine after filing: «now» is unknown (null), the frozen figure stands.
  withoutTriggers(
    raw,
    ['product_pricing_state_mode_update', 'product_pricing_state_method_update'],
    "UPDATE product_pricing_state SET mode = 'manual', pricing_method = NULL WHERE product_id = 'p9'"
  );
  const list = await json(await get(desk(raw), `/api/admin/price-reports?id=${id}`));
  assert.equal(list.reports[0].product.price_now_iqd, null);
  assert.equal(list.reports[0].our_price_iqd, 25000);
});

test('filters, sort, counts and the extra row facts; never a cost', async () => {
  const raw = freshDb();
  seed(raw);
  const a = await file(raw, 'p9', 24000, BUYER, { sellerName: 'Karrada Prints' }); // 4%
  const b = await file(raw, 'p10', 480000, BUYER); // 20%
  const c = await file(raw, 'p9', 15000, BUYER2); // 40%
  const app = desk(raw);

  const all = await json(await get(app, '/api/admin/price-reports?state=all'));
  assert.deepEqual(all.counts, { new: 3, reviewed: 0, actioned: 0, rejected: 0, all: 3 });
  const one = all.reports.find((x: { id: string }) => x.id === b);
  assert.equal(one.product.slug, 'printer-10');
  assert.equal(one.product.stock, 3);
  assert.equal(one.product.status, 'active');
  assert.equal(one.reported_by.reports, 2, 'Sara filed two');
  assert.equal(one.reviewed_by_name, null);
  // Assistants reach this route: not one cost figure anywhere in the answer.
  const text = JSON.stringify(all);
  assert.doesNotMatch(text, /cost|margin|11000|410000|410,000/i);

  const byGap = await json(await get(app, '/api/admin/price-reports?state=all&sort=gap_pct'));
  assert.deepEqual(byGap.reports.map((x: { id: string }) => x.id), [c, b, a]);
  const byIqd = await json(await get(app, '/api/admin/price-reports?state=all&sort=gap_iqd'));
  assert.deepEqual(byIqd.reports.map((x: { id: string }) => x.id), [b, c, a]);

  const wide = await json(await get(app, '/api/admin/price-reports?state=all&min_gap=10'));
  assert.deepEqual(new Set(wide.reports.map((x: { id: string }) => x.id)), new Set([b, c]));

  const product = await json(await get(app, '/api/admin/price-reports?state=all&product=p9'));
  assert.equal(product.reports.length, 2);
  assert.equal(product.counts.all, 2);

  // The Telegram message names the report id: search finds it, and the seller and the reporter.
  assert.deepEqual((await json(await get(app, `/api/admin/price-reports?state=all&q=${a}`))).reports.map((x: { id: string }) => x.id), [a]);
  assert.deepEqual((await json(await get(app, '/api/admin/price-reports?state=all&q=karrada'))).reports.map((x: { id: string }) => x.id), [a]);
  assert.equal((await json(await get(app, '/api/admin/price-reports?state=all&q=Karwan'))).reports.length, 1);
  // A wildcard typed into search is a character, not a wildcard.
  assert.equal((await json(await get(app, '/api/admin/price-reports?state=all&q=%25'))).reports.length, 0);

  // Dates: a report filed 40 days ago is outside «last 30 days».
  raw.exec(`UPDATE price_reports SET created_at = '${new Date(Date.now() - 40 * 86_400_000).toISOString()}' WHERE id = '${a}'`);
  const recent = await json(await get(app, '/api/admin/price-reports?state=all&since=30'));
  assert.equal(recent.reports.some((x: { id: string }) => x.id === a), false);

  // Counts follow the filters, never the state; the state narrows only the rows.
  await patch(app, `/api/admin/price-reports/${c}`, { state: 'rejected', adminNote: '[reason:grey_market] no warranty' });
  const fresh = await json(await get(app, '/api/admin/price-reports?state=new'));
  assert.deepEqual(fresh.counts, { new: 2, reviewed: 0, actioned: 0, rejected: 1, all: 3 });
  assert.equal(fresh.reports.length, 2);
  const rejected = await json(await get(app, `/api/admin/price-reports?id=${c}`));
  assert.equal(rejected.reports[0].reviewed_by_name, 'Hadi', 'who decided, by name');

  // Unknown sort: refused, not silently ignored.
  assert.equal((await get(app, '/api/admin/price-reports?sort=cost')).status, 400);
});

test('«حفظ الملاحظة»: the note alone, the decision and its stamp untouched; a decision still re-stamps', async () => {
  const raw = freshDb();
  seed(raw);
  const id = await file(raw, 'p9', 20000);
  const app = desk(raw);
  assert.equal((await patch(app, `/api/admin/price-reports/${id}`, { state: 'reviewed', adminNote: 'checked' })).status, 200);
  const stamped = row<{ reviewed_at: string; reviewed_by: string }>(raw, 'SELECT reviewed_at, reviewed_by FROM price_reports WHERE id = ?', id)!;
  assert.equal(stamped.reviewed_by, 'helper');

  const res = await patch(app, `/api/admin/price-reports/${id}`, { adminNote: 'their unit has no warranty' });
  assert.equal(res.status, 200);
  const after = row<{ state: string; admin_note: string; reviewed_at: string; reviewed_by: string }>(
    raw,
    'SELECT state, admin_note, reviewed_at, reviewed_by FROM price_reports WHERE id = ?',
    id
  )!;
  assert.equal(after.state, 'reviewed');
  assert.equal(after.admin_note, 'their unit has no warranty');
  assert.equal(after.reviewed_at, stamped.reviewed_at, 'the stamp is not re-signed by a note');
  assert.equal(row<{ n: number }>(raw, "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'price_report.update' AND target = ?", id)!.n, 2);

  // Back to «new» still clears the stamp.
  await patch(app, `/api/admin/price-reports/${id}`, { state: 'new', adminNote: '' });
  assert.equal(row<{ by: string }>(raw, 'SELECT reviewed_by AS by FROM price_reports WHERE id = ?', id)!.by, '');
  assert.equal((await patch(app, '/api/admin/price-reports/prep_nope', { adminNote: 'x' })).status, 404);
  assert.equal((await patch(app, `/api/admin/price-reports/${id}`, { state: 'matched' })).status, 400);
});

test('the badge counts the reports nobody has looked at; customers are refused', async () => {
  const raw = freshDb();
  seed(raw);
  const id = await file(raw, 'p9', 20000);
  await file(raw, 'p10', 500000);
  const app = desk(raw);
  const res = await get(app, '/api/admin/price-reports/badge');
  assert.equal(res.status, 200);
  assert.deepEqual(await json(res), { success: true, new: 2 });
  await patch(app, `/api/admin/price-reports/${id}`, { state: 'actioned' });
  assert.equal((await json(await get(app, '/api/admin/price-reports/badge'))).new, 1);
  const guest = stubApp(asD1(raw), BUYER, (a) => a.route('/api/admin/price-reports', adminPriceReportRoutes));
  assert.equal((await get(guest, '/api/admin/price-reports/badge')).status, 403);
});

test('the Telegram message carries the deep link to the report (https origin only)', () => {
  assert.equal(reportAdminLink({ APP_ORIGIN: 'https://levonis-iq.com/' }, 'prep_abc'), '\nhttps://levonis-iq.com/admin?tab=price_reports&report=prep_abc');
  assert.equal(reportAdminLink({ APP_ORIGIN: 'http://x.test' }, 'prep_abc'), '');
  assert.equal(reportAdminLink({}, 'prep_abc'), '');
});
