/**
 * «نتيجة بلاغك عن السعر» — the customer hears the outcome of their price report (owner decision 2026-12-15,
 * admin redesign round 2; worker/lib/priceReportNotify.ts).
 *
 *   - Each decision (actioned / reviewed / rejected) reaches the customer ONCE, on the channels every other
 *     outcome notice uses: the in-app bell row (`user_notifications`, kind `price_report`) and the outbox
 *     fan-out (`notifyCustomer`) — in the customer's language.
 *   - Never the team note, a cost, our price, the competitor or a staff name; a reject reason in customer words.
 *   - A double tap, a retry or a concurrent second tap sends nothing more; a reopen + new decision does.
 *   - A bulk decision is one notice per customer.
 *   - A notice that cannot be written never fails the staff action.
 *
 * Run: TZ=UTC node --import tsx --test tests/priceReportNotify.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { all, asD1, freshDb, json, patch, pending, post, row, stubApp, type StubUser } from './fixtures/app';
import { adminPriceReportRoutes, priceReportRoutes } from '../worker/routes/priceReports';
import {
  PRICE_REPORT_REASONS,
  notifyPriceReportDecisions,
  priceReportNoticeText,
  reasonOfNote,
} from '../worker/lib/priceReportNotify';
import type { Env } from '../worker/lib/types';

const SARA: StubUser = { id: 'sara', role: 'customer', email: 'sara@x.co' };
const KARWAN: StubUser = { id: 'karwan', role: 'customer', email: 'karwan@x.co' };
const JOHN: StubUser = { id: 'john', role: 'customer', email: 'john@x.co' };
const HADI: StubUser = { id: 'hadi', role: 'admin', email: 'hadi@x.co', admin_scope: 'assistant' };

const ENV = { APP_ORIGIN: 'https://levonis-iq.com', EMAIL_API_KEY: 're_k', EMAIL_FROM: 'Levonis <no-reply@levonis-iq.com>' };

function seed(): DatabaseSync {
  const raw = freshDb();
  raw.exec(`
    INSERT INTO users (id,name,email,password_hash,role,locale,email_verified_at) VALUES
      ('sara','Sara','sara@x.co','h','customer','ar','2026-01-01T00:00:00.000Z'),
      ('karwan','Karwan','karwan@x.co','h','customer','ku','2026-01-01T00:00:00.000Z'),
      ('john','John','john@x.co','h','customer','en','2026-01-01T00:00:00.000Z'),
      ('hadi','Hadi Staffname','hadi@x.co','h','admin','ar','2026-01-01T00:00:00.000Z');
    INSERT INTO audit_log (actor_id, action, target, detail) VALUES ('john','profile.locale_change','john','{}');
    INSERT INTO products (id,slug,name,name_ar,name_ku,price_iqd,product_cost_iqd,status,stock,inventory_mode,selling_type,sale_types)
      VALUES ('p9','spool-9','Spool PLA','بكرة PLA','بکرەی PLA',25000,11000,'active',20,'BASE','direct_sale','["direct_sale"]'),
             ('p10','printer-10','Printer A1','طابعة A1','چاپکەری A1',600000,410000,'active',3,'BASE','direct_sale','["direct_sale"]');
  `);
  return raw;
}

const customer = (raw: DatabaseSync, who: StubUser) =>
  stubApp(asD1(raw), who, (a) => a.route('/api/price-reports', priceReportRoutes), { env: ENV });
const desk = (raw: DatabaseSync) =>
  stubApp(asD1(raw), HADI, (a) => a.route('/api/admin/price-reports', adminPriceReportRoutes), { env: ENV });

async function file(raw: DatabaseSync, who: StubUser, productId: string, priceIqd: number, extra: Record<string, unknown> = {}) {
  const res = await post(customer(raw, who), '/api/price-reports', { productId, priceIqd, ...extra });
  assert.equal(res.status, 200, await res.clone().text());
  return String((await json(res)).report.id);
}

/** The after-response work (waitUntil) has finished. */
const settle = async () => {
  while (pending.length) await Promise.all(pending.splice(0));
};

async function decide(raw: DatabaseSync, id: string, state: string, adminNote = '') {
  const res = await patch(desk(raw), `/api/admin/price-reports/${id}`, { state, adminNote });
  await settle();
  return res;
}

type Note = { user_id: string; kind: string; title_ar: string; title_en: string; body_ar: string; body_en: string; link: string; entity_type: string; entity_id: string; meta: string; event_key: string };
const notices = (raw: DatabaseSync, user?: string) =>
  all<Note>(raw, `SELECT * FROM user_notifications WHERE kind = 'price_report'${user ? ' AND user_id = ?' : ''} ORDER BY created_at, id`, ...(user ? [user] : []));
const outbox = (raw: DatabaseSync) =>
  all<{ event_key: string; kind: string; payload: string; state: string }>(raw, "SELECT * FROM outbox WHERE event_key LIKE 'price_report:%' ORDER BY event_key");

test('each outcome — actioned, reviewed, rejected — reaches the customer once, in their language, on the bell and the outbox', async () => {
  const raw = seed();
  const a = await file(raw, SARA, 'p9', 19000);
  const b = await file(raw, KARWAN, 'p9', 20000);
  const c = await file(raw, JOHN, 'p10', 480000);

  assert.equal((await decide(raw, a, 'actioned')).status, 200);
  assert.equal((await decide(raw, b, 'reviewed')).status, 200);
  assert.equal((await decide(raw, c, 'rejected', '[reason:no_warranty] checked')).status, 200);

  const [na] = notices(raw, 'sara');
  const [nb] = notices(raw, 'karwan');
  const [nc] = notices(raw, 'john');
  assert.equal(notices(raw).length, 3, 'one notice per decision');
  for (const [n, id] of [[na, a], [nb, b], [nc, c]] as const) {
    assert.equal(n.kind, 'price_report');
    assert.equal(n.entity_type, 'price_report');
    assert.equal(n.entity_id, id);
    const meta = JSON.parse(n.meta);
    assert.ok(meta.title_ckb && meta.body_ckb, 'the Sorani rides in meta for the bell');
  }
  assert.match(na.body_ar, /بكرة PLA/);
  assert.match(na.body_ar, /اتخذنا إجراءً/);
  assert.equal(na.link, '/product/spool-9');
  assert.match(JSON.parse(nb.meta).body_ckb, /بکرەی PLA/, 'the Sorani names the Sorani product name');
  assert.match(nc.body_en, /without a warranty/, 'the reject reason in customer words');
  assert.match(nc.body_en, /will not change ours/);

  // The outbound door: one email each (the verified address), in the customer's own language.
  const mails = outbox(raw);
  assert.equal(mails.length, 3);
  assert.ok(mails.every((m) => m.kind === 'email' && m.state === 'pending' && m.event_key.endsWith(':email')));
  const mailFor = (id: string) => JSON.parse(mails.find((m) => m.event_key.startsWith(`price_report:${id}:`))!.payload) as Record<string, string>;
  assert.match(JSON.stringify(mailFor(a)), /بكرة PLA/, 'Sara reads Arabic');
  assert.match(JSON.stringify(mailFor(b)), /بکرەی PLA/, 'Karwan reads Sorani');
  assert.match(JSON.stringify(mailFor(c)), /Printer A1/, 'John chose English');
});

test('nothing internal leaks: not the team note, a cost, our price, the competitor or the staff name', async () => {
  const raw = seed();
  const id = await file(raw, SARA, 'p10', 451000, { sellerName: 'Karrada Prints', url: 'https://rival.example/a1', note: 'saw it at the market' });
  const note = '[reason:grey_market] internal: cost 410000, margin thin — Hadi Staffname checked Karrada Prints';
  assert.equal((await decide(raw, id, 'rejected', note)).status, 200);

  const [n] = notices(raw, 'sara');
  // The words the customer reads: the bell row, and each outbound message's subject and text. The email's
  // HTML card is checked too, less the one word its own CSS legitimately carries («margin»).
  const mails = outbox(raw).map((m) => JSON.parse(m.payload) as { subject: string; text: string; html: string });
  assert.equal(mails.length, 1);
  const text = JSON.stringify(n) + JSON.stringify(mails.map((m) => [m.subject, m.text]));
  const banned = ['internal', '410000', '410,000', 'margin', 'cost', 'Hadi', 'Staffname', 'Karrada', 'rival.example', '451000', '600000', '600,000', '[reason', 'grey_market', 'saw it at the market'];
  for (const word of banned) assert.equal(text.includes(word), false, `«${word}» must not reach the customer`);
  for (const word of banned.filter((b) => b !== 'margin')) assert.equal(mails[0].html.includes(word), false, `«${word}» in the email card`);
  assert.match(n.body_ar, /مستوردة بشكل غير رسمي/, 'the reason, in the customer words');

  // Every state × reason combination, straight from the text builder: no code, no digit, no bracket.
  for (const state of ['actioned', 'reviewed', 'rejected'] as const) {
    for (const reason of [...PRICE_REPORT_REASONS, null]) {
      const t = priceReportNoticeText({ state, reason, product: { name: 'Spool', name_ar: 'بكرة', name_ku: 'بکرە' } });
      for (const lang of ['ar', 'en', 'ckb'] as const) {
        const all3 = `${t.title[lang]} ${t.body[lang]}`;
        assert.doesNotMatch(all3, /\[|\]|reason:|_|\d|undefined|null/, `${state}/${reason}/${lang}: ${all3}`);
        assert.ok(t.body[lang].length > 20);
      }
    }
  }
  assert.equal(reasonOfNote('[reason:not_true] x'), 'not_true');
  assert.equal(reasonOfNote('[reason:made_up] x'), null);
  assert.equal(reasonOfNote('plain text'), null);
});

test('a double tap, a retry and a concurrent second tap send nothing more; a reopen and a new decision does', async () => {
  const raw = seed();
  const id = await file(raw, SARA, 'p9', 19000);

  // Two taps racing.
  const [r1, r2] = await Promise.all([
    patch(desk(raw), `/api/admin/price-reports/${id}`, { state: 'reviewed', adminNote: '' }),
    patch(desk(raw), `/api/admin/price-reports/${id}`, { state: 'reviewed', adminNote: '' }),
  ]);
  await settle();
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.equal(notices(raw).length, 1, 'one notice for one decision');

  // A retry of the same decision, and a note saved afterwards.
  assert.equal((await decide(raw, id, 'reviewed', 'again')).status, 200);
  assert.equal((await patch(desk(raw), `/api/admin/price-reports/${id}`, { adminNote: 'a note only' })).status, 200);
  await settle();
  assert.equal(notices(raw).length, 1);
  assert.equal(outbox(raw).length, 1);

  // Reopening tells nobody …
  assert.equal((await decide(raw, id, 'new')).status, 200);
  assert.equal(notices(raw).length, 1);
  // … and a new decision is news.
  assert.equal((await decide(raw, id, 'actioned')).status, 200);
  const list = notices(raw);
  assert.equal(list.length, 2);
  assert.notEqual(list[0].event_key, list[1].event_key);
  assert.equal(outbox(raw).length, 2);

  // Replaying the notifier for a decision already told is a no-op on both doors.
  const at = row<{ reviewed_at: string }>(raw, 'SELECT reviewed_at FROM price_reports WHERE id = ?', id)!.reviewed_at;
  await notifyPriceReportDecisions({ DB: asD1(raw), ...ENV } as unknown as Env, [{ id, state: 'actioned', at }]);
  assert.equal(notices(raw).length, 2);
  assert.equal(outbox(raw).length, 2);
});

test('a bulk decision tells each customer once, and its retry tells nobody', async () => {
  const raw = seed();
  const s1 = await file(raw, SARA, 'p9', 19000);
  const s2 = await file(raw, SARA, 'p10', 500000);
  const k1 = await file(raw, KARWAN, 'p9', 20000);

  const bulk = () =>
    post(desk(raw), '/api/admin/price-reports/bulk', { ids: [s1, s2, k1, 'prep_missing'], state: 'rejected', adminNote: '[reason:different_model] seen' });
  const res = await bulk();
  await settle();
  assert.equal(res.status, 200);
  const out = await json(res);
  assert.equal(out.saved, 3);
  assert.deepEqual(
    out.results.map((r: { id: string; ok: boolean; code?: string }) => [r.id, r.ok, r.code ?? null]),
    [[s1, true, null], [s2, true, null], [k1, true, null], ['prep_missing', false, 'NOT_FOUND']]
  );
  assert.equal(row<{ n: number }>(raw, "SELECT COUNT(*) AS n FROM price_reports WHERE state = 'rejected'")!.n, 3);
  assert.equal(row<{ n: number }>(raw, "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'price_report.update'")!.n, 3, 'audited one by one');

  const sara = notices(raw, 'sara');
  assert.equal(sara.length, 1, 'two of Sara’s reports, one notice');
  assert.match(sara[0].body_ar, /\(2\)/);
  assert.match(sara[0].body_en, /different model/);
  assert.equal(sara[0].link, '/');
  assert.deepEqual(JSON.parse(sara[0].meta).reports, [s1, s2].sort());
  const karwan = notices(raw, 'karwan');
  assert.equal(karwan.length, 1);
  assert.match(JSON.parse(karwan[0].meta).body_ckb, /بکرەی PLA/, 'a single report in the bulk names its product');
  assert.equal(outbox(raw).length, 2);

  // The retry (a lost answer, a second press): every report already decided — nothing more.
  assert.equal((await bulk()).status, 200);
  await settle();
  assert.equal(notices(raw).length, 2);
  assert.equal(outbox(raw).length, 2);

  // Refusals.
  assert.equal((await post(desk(raw), '/api/admin/price-reports/bulk', { ids: [], state: 'reviewed' })).status, 400);
  assert.equal((await post(desk(raw), '/api/admin/price-reports/bulk', { ids: [s1], state: 'sold' })).status, 400);
  const guest = stubApp(asD1(raw), SARA, (a) => a.route('/api/admin/price-reports', adminPriceReportRoutes), { env: ENV });
  assert.equal((await post(guest, '/api/admin/price-reports/bulk', { ids: [s1], state: 'reviewed' })).status, 403);
});

test('a notice that cannot be written never fails the staff decision', async () => {
  const raw = seed();
  const id = await file(raw, SARA, 'p9', 19000);
  const id2 = await file(raw, KARWAN, 'p9', 20000);
  // Both doors refuse every write.
  raw.exec(`
    CREATE TRIGGER no_notices BEFORE INSERT ON user_notifications BEGIN SELECT RAISE(ABORT, 'notices are down'); END;
    CREATE TRIGGER no_outbox BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT, 'outbox is down'); END;
  `);
  const res = await decide(raw, id, 'actioned');
  assert.equal(res.status, 200, await res.clone().text());
  assert.equal((await json(res)).report.state, 'actioned');
  assert.equal(row<{ state: string }>(raw, 'SELECT state FROM price_reports WHERE id = ?', id)!.state, 'actioned');
  const bulk = await post(desk(raw), '/api/admin/price-reports/bulk', { ids: [id2], state: 'reviewed' });
  await settle();
  assert.equal(bulk.status, 200);
  assert.equal((await json(bulk)).saved, 1);
  assert.equal(notices(raw).length, 0);

  // And a notifier whose database throws outright resolves quietly.
  const broken = { DB: { prepare: () => { throw new Error('D1 is down'); } } } as unknown as Env;
  await assert.doesNotReject(notifyPriceReportDecisions(broken, [{ id, state: 'actioned', at: '2026-12-15T00:00:00.000Z' }]));
});
