/**
 * The warranty receipt's rules, as pure functions: the number, the status the
 * clock decides, the one-year window, the snapshotted terms, and the line
 * between what a receipt holder may see and what belongs to the customer.
 *
 * The database-backed invariants (a serial is mandatory, two devices get two
 * receipts, a cancelled order issues nothing, a reprint creates no second
 * document) live in scripts/e2e-warranty.mjs against a running worker.
 *
 * TWO SECTIONS AT THE END ARE NOT PURE, and deliberately so: both claim routes
 * — the GENERAL claim (`POST /api/profile/warranty-claims`) and the DEVICE
 * claim (`POST /api/devices/units/:unitId/claims`) — are guarded by a UNIQUE
 * constraint and announced from a `waitUntil`, and neither of those is a
 * function you can call. They are proved against the real schema through
 * tests/fixtures/app, because the defects they pin — one press producing two
 * claims, and a claim reaching the owner's group by no path at all, or by two
 * — are invisible to anything that only reads a module. The two routes carry
 * ONE guard written twice, so they are pinned in one file: a change to either
 * that the other does not get is the duplicate coming back on the half nobody
 * re-read.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_WARRANTY_CONFIG,
  PRIVATE_RECEIPT_FIELDS,
  RECEIPT_NO_RE,
  daysRemaining,
  effectiveStatus,
  formatReceiptNo,
  isCovered,
  parseWarrantyConfig,
  publicView,
  receiptNoPrefix,
  receiptNoSequence,
  warrantyWindow,
  type WarrantyReceiptRow,
} from '../worker/lib/warranty';
import { renderWarrantyDoc, type WarrantyDocData } from '../worker/lib/warrantyDoc';
import type { DatabaseSync } from 'node:sqlite';
import { freshDb, asD1, stubApp, post, get, count, json, pending } from './fixtures/app';
import { profileRoutes } from '../worker/routes/profile';
import { deviceRoutes } from '../worker/routes/devices';

// ------------------------------------------------------------ the number

test('the receipt number carries the day it was issued and that day’s sequence', () => {
  assert.equal(formatReceiptNo('2026-09-02T10:00:00.000Z', 1), 'WR-2026-0902-001');
  assert.equal(formatReceiptNo('2026-09-02T23:59:59.000Z', 42), 'WR-2026-0902-042');
  assert.equal(formatReceiptNo('2026-01-05T00:00:00.000Z', 7), 'WR-2026-0105-007');
  // A shop that issues more than 999 in one day keeps counting rather than
  // wrapping back onto a number it already handed out.
  assert.equal(formatReceiptNo('2026-09-02T10:00:00.000Z', 1000), 'WR-2026-0902-1000');
});

test('the prefix and the sequence round-trip, and foreign numbers read as zero', () => {
  const iso = '2026-09-02T10:00:00.000Z';
  assert.equal(receiptNoPrefix(iso), 'WR-2026-0902-');
  assert.equal(receiptNoSequence(formatReceiptNo(iso, 12)), 12);
  assert.equal(receiptNoSequence('INV-2026-1A2B3C4D'), 0);
  assert.equal(receiptNoSequence('WR-2026-0902'), 0);
  assert.equal(receiptNoSequence(''), 0);
});

test('the number pattern accepts our numbers and nothing else', () => {
  assert.ok(RECEIPT_NO_RE.test('WR-2026-0902-001'));
  assert.ok(RECEIPT_NO_RE.test('WR-2026-0902-1000'));
  assert.equal(RECEIPT_NO_RE.test('wr-2026-0902-001'), false);
  assert.equal(RECEIPT_NO_RE.test('WR-2026-0902-1'), false);
  assert.equal(RECEIPT_NO_RE.test('SN-260601014148'), false);
});

// ------------------------------------------------------------ the window

test('one year means the same date next year, and February keeps its footing', () => {
  assert.equal(warrantyWindow('2026-09-02T00:00:00.000Z', 12).end_at, '2027-09-02T00:00:00.000Z');
  assert.equal(warrantyWindow('2026-09-02T00:00:00.000Z', 24).end_at, '2028-09-02T00:00:00.000Z');
  // 29 February + 12 months has no same-date answer; the last day of the
  // target month is the honest one, never 1 March.
  assert.equal(warrantyWindow('2024-02-29T00:00:00.000Z', 12).end_at, '2025-02-28T00:00:00.000Z');
  // The start is preserved exactly, so the document and the record agree.
  assert.equal(warrantyWindow('2026-09-02T13:45:10.000Z', 12).start_at, '2026-09-02T13:45:10.000Z');
});

test('days remaining counts down and goes negative once the window closes', () => {
  const now = '2026-09-02T00:00:00.000Z';
  assert.equal(daysRemaining('2026-09-12T00:00:00.000Z', now), 10);
  assert.equal(daysRemaining('2026-09-02T00:00:00.000Z', now), 0);
  assert.ok((daysRemaining('2026-08-30T00:00:00.000Z', now) ?? 0) < 0);
  assert.equal(daysRemaining(null, now), null);
});

// ------------------------------------------------------------ the status

test('expiry is what the clock says about an active receipt, never a stored word', () => {
  const now = '2026-09-02T00:00:00.000Z';
  assert.equal(effectiveStatus('active', '2027-09-02T00:00:00.000Z', now), 'active');
  assert.equal(effectiveStatus('active', '2026-09-01T00:00:00.000Z', now), 'expired');
  // A draft, a void or a replaced receipt is that whatever the date says.
  assert.equal(effectiveStatus('draft', '2020-01-01T00:00:00.000Z', now), 'draft');
  assert.equal(effectiveStatus('void', '2099-01-01T00:00:00.000Z', now), 'void');
  assert.equal(effectiveStatus('replaced', '2099-01-01T00:00:00.000Z', now), 'replaced');
  // No end date recorded: never claim an expiry that was never computed.
  assert.equal(effectiveStatus('active', null, now), 'active');
  // An unknown stored value degrades to the least-claiming state.
  assert.equal(effectiveStatus('nonsense', null, now), 'draft');
});

test('only a live, in-date receipt counts as covered', () => {
  assert.equal(isCovered('active'), true);
  for (const s of ['draft', 'expired', 'void', 'replaced'] as const) assert.equal(isCovered(s), false);
});

// ------------------------------------------------------------ the config

test('the shop’s details and terms are defaults, not constants', () => {
  const edited = parseWarrantyConfig({
    default_months: 24,
    type_ar: 'ضمان الوكيل',
    terms: [{ ar: 'شرط واحد', en: 'One term' }],
    retailer: { phone: '07700000000' },
  });
  assert.equal(edited.default_months, 24);
  assert.equal(edited.type_ar, 'ضمان الوكيل');
  assert.deepEqual(edited.terms, [{ ar: 'شرط واحد', en: 'One term' }]);
  assert.equal(edited.retailer.phone, '07700000000');
  // Anything not edited keeps the shipped wording rather than becoming empty.
  assert.equal(edited.retailer.name, DEFAULT_WARRANTY_CONFIG.retailer.name);
  assert.equal(edited.coverage_ar, DEFAULT_WARRANTY_CONFIG.coverage_ar);
});

test('a broken or empty config never produces a receipt with no terms', () => {
  for (const junk of [null, undefined, '', 'not json', 42, { terms: [] }, { default_months: 0 }]) {
    const cfg = parseWarrantyConfig(junk);
    assert.ok(cfg.terms.length > 0, `terms lost for ${JSON.stringify(junk)}`);
    assert.ok(cfg.default_months >= 1 && cfg.default_months <= 240);
    assert.ok(cfg.retailer.name.length > 0);
  }
});

test('the default terms say the things the owner requires them to say', () => {
  const ar = DEFAULT_WARRANTY_CONFIG.terms.map((t) => t.ar).join(' ');
  const en = DEFAULT_WARRANTY_CONFIG.terms.map((t) => t.en).join(' ');
  assert.match(ar, /إبراز هذا الوصل/);
  assert.match(ar, /الرقم التسلسلي/);
  assert.match(en, /inspect and diagnose/i);
  assert.match(en, /does not automatically mean replacement/i);
  assert.match(en, /remaining original warranty/i);
  assert.match(en, /void if the serial number has been removed/i);
  assert.match(en, /manufacturer’s applicable policy/i);
});

// ------------------------------------------------------- the public view

const ROW: WarrantyReceiptRow = {
  id: 'wr_1',
  receipt_no: 'WR-2026-0902-001',
  unit_id: 'unit_1',
  order_id: 'ORD-ABC123',
  status: 'active',
  serial_raw: 'SN-260601014148',
  serial_norm: 'SN260601014148',
  customer_name: 'أسامة محمود',
  customer_phone: '07802969048',
  customer_address: 'بغداد، أبو غريب، تقاطع الزيتون',
  customer_email: 'osama@example.com',
  product_description: 'Gigabyte GeForce RTX 5070 Ti AERO 16GB',
  product_model: '5070 Ti AERO 16GB',
  purchase_price_iqd: 1_850_000,
  purchase_date: '2026-09-02T00:00:00.000Z',
  order_receipt_no: 'INV-2026-0902-001',
  warranty_type: 'ضمان Levonis',
  warranty_type_en: 'Levonis Warranty',
  warranty_months: 12,
  coverage_text: 'يغطي عيوب التصنيع',
  coverage_text_en: 'Covers manufacturing defects.',
  terms_json: JSON.stringify(DEFAULT_WARRANTY_CONFIG.terms),
  retailer_json: JSON.stringify(DEFAULT_WARRANTY_CONFIG.retailer),
  warranty_start_at: '2026-09-02T00:00:00.000Z',
  warranty_end_at: '2027-09-02T00:00:00.000Z',
  print_count: 0,
  replaces_receipt_id: null,
  replaced_by_receipt_id: null,
  void_reason: '',
  issued_at: '2026-09-02T00:00:00.000Z',
  created_at: '2026-09-02T00:00:00.000Z',
};

test('public verification proves coverage and tells the holder nothing about the buyer', () => {
  const view = publicView(ROW, '2026-10-01T00:00:00.000Z');
  const json = JSON.stringify(view);
  assert.equal(view.status, 'active');
  assert.equal(view.product, 'Gigabyte GeForce RTX 5070 Ti AERO 16GB');
  assert.equal(view.serial_masked, '****4148');
  assert.ok((view.days_remaining ?? 0) > 300);

  // Nothing that identifies or locates the customer, and no full serial.
  for (const field of PRIVATE_RECEIPT_FIELDS) {
    assert.equal(Object.prototype.hasOwnProperty.call(view, field), false, `public view exposes ${field}`);
  }
  for (const secret of [
    ROW.customer_name,
    ROW.customer_phone,
    ROW.customer_address,
    ROW.customer_email,
    ROW.serial_raw,
    ROW.serial_norm,
    ROW.order_id,
    ROW.unit_id,
    String(ROW.purchase_price_iqd),
  ]) {
    assert.equal(json.includes(secret), false, `public view leaks "${secret}"`);
  }
});

test('a void or replaced receipt verifies as itself, and never as covered', () => {
  const now = '2026-10-01T00:00:00.000Z';
  const voided = publicView({ ...ROW, status: 'void' }, now);
  assert.equal(voided.status, 'void');
  assert.equal(isCovered(voided.status), false);
  assert.equal(voided.note, 'void');
  assert.equal(voided.days_remaining, null);

  const replaced = publicView({ ...ROW, status: 'replaced' }, now);
  assert.equal(replaced.status, 'replaced');
  assert.equal(replaced.note, 'replaced');

  const expired = publicView(ROW, '2028-01-01T00:00:00.000Z');
  assert.equal(expired.status, 'expired');
  assert.equal(isCovered(expired.status), false);
});

test('the amount isolates its digits instead of forcing the row left to right', () => {
  const html = renderWarrantyDoc(DOC, 'ar');
  // U+2066 .. U+2069 around the number. Forcing dir="ltr" on the whole cell
  // laid the Iraqi dinar abbreviation out backwards as «ع.د».
  assert.match(html, /\u2066[\d,]+\u2069 د\.ع/);
  const priceCell = /<div class="lbl">[^<]*سعر[^<]*<\/div><div class="val"[^>]*>/.exec(html);
  assert.ok(priceCell, 'the price row exists');
  assert.equal(priceCell![0].includes('dir="ltr"'), false, 'and it is not forced to LTR');
});

test('the other language is reachable from the document itself', () => {
  assert.match(renderWarrantyDoc(DOC, 'ar'), /href="\?lang=en"/);
  assert.match(renderWarrantyDoc(DOC, 'en'), /href="\?lang=ar"/);
});

// ------------------------------------------------------------- the paper

const DOC: WarrantyDocData = {
  receipt_no: 'WR-2026-0902-001',
  issued_date: '2026-09-02T00:00:00.000Z',
  status: 'active',
  customer: { name: 'أسامة محمود', address: 'بغداد، أبو غريب', phone: '07802969048', email: '' },
  product: {
    description: 'Gigabyte GeForce RTX 5070 Ti AERO 16GB',
    model: '5070 Ti AERO 16GB',
    serial: 'SN-260601014148',
    price_iqd: 1_850_000,
    purchase_date: '2026-09-02T00:00:00.000Z',
    order_receipt_no: 'INV-2026-0902-001',
  },
  warranty: {
    months: 12,
    type: 'ضمان Levonis',
    coverage: 'يغطي عيوب التصنيع وأعطال الأجزاء تحت الاستعمال الطبيعي.',
    start_at: '2026-09-02T00:00:00.000Z',
    end_at: '2027-09-02T00:00:00.000Z',
  },
  terms: DEFAULT_WARRANTY_CONFIG.terms,
  retailer: DEFAULT_WARRANTY_CONFIG.retailer,
  verify_url: 'https://levonis-iq.com/warranty/WR-2026-0902-001',
  chain: { replaces: null, replaced_by: null },
};

test('the document is A4 with real margins, not a thermal roll', () => {
  const html = renderWarrantyDoc(DOC, 'ar');
  assert.match(html, /@page \{ size: A4; margin: 12mm; \}/);
  assert.equal(html.includes('80mm'), false);
  // White paper, dark ink: nothing here depends on a dark UI theme.
  assert.match(html, /background: #fff/);
});

test('every field the owner listed is on the paper', () => {
  const html = renderWarrantyDoc(DOC, 'ar');
  for (const value of [
    'WR-2026-0902-001',
    'أسامة محمود',
    '07802969048',
    'Gigabyte GeForce RTX 5070 Ti AERO 16GB',
    '5070 Ti AERO 16GB',
    'SN-260601014148',
    '1,850,000',
    'INV-2026-0902-001',
    'ضمان Levonis',
    'LEVONIS',
    'LEVONIS-IQ.COM',
    '@LEVONIS_IQ',
    '07838455220',
  ]) {
    assert.ok(html.includes(value), `the document omits ${value}`);
  }
  // The signature block and the verification address.
  assert.match(html, /توقيع الزبون/);
  assert.match(html, /levonis-iq\.com\/warranty\/WR-2026-0902-001/);
  // Every configured term is printed, not a summary of them.
  for (const t of DEFAULT_WARRANTY_CONFIG.terms) assert.ok(html.includes(t.ar), `missing term: ${t.ar}`);
});

test('the English copy is the same document, in English', () => {
  const html = renderWarrantyDoc(DOC, 'en');
  assert.match(html, /<html lang="en" dir="ltr">/);
  assert.ok(html.includes('Warranty Receipt'));
  assert.ok(html.includes('Customer Copy'));
  assert.ok(html.includes('Authorized Retailer Information'));
  assert.ok(html.includes('September 2, 2026'));
  for (const t of DEFAULT_WARRANTY_CONFIG.terms) assert.ok(html.includes(t.en), `missing English term: ${t.en}`);
});

test('a receipt that is not live says so on the paper itself', () => {
  assert.match(renderWarrantyDoc({ ...DOC, status: 'void' }, 'ar'), /وصل ملغى/);
  assert.match(renderWarrantyDoc({ ...DOC, status: 'expired' }, 'ar'), /انتهت مدة الضمان/);
  assert.match(renderWarrantyDoc({ ...DOC, status: 'draft' }, 'ar'), /مسودة/);
  assert.match(renderWarrantyDoc({ ...DOC, status: 'replaced' }, 'en'), /Device replaced/);
  // A live one carries no banner at all.
  assert.equal(/class="banner/.test(renderWarrantyDoc(DOC, 'ar')), false);
});

test('the verification QR is drawn as vector modules, not fetched as an image', () => {
  const html = renderWarrantyDoc(DOC, 'ar');
  assert.match(html, /<svg class="qr"/);
  assert.match(html, /<path d="M/);
  assert.equal(/<img/.test(html), false);
});

test('customer text cannot inject markup into the document', () => {
  const html = renderWarrantyDoc(
    { ...DOC, customer: { ...DOC.customer, name: '<script>alert(1)</script>' } },
    'ar'
  );
  assert.equal(html.includes('<script>alert(1)</script>'), false);
  assert.ok(html.includes('&lt;script&gt;'));
});

test('the print dialog opens only when the caller asked for it', () => {
  assert.equal(renderWarrantyDoc(DOC, 'ar', false).includes('window.print()'), true); // the button
  assert.equal(/addEventListener\('load'/.test(renderWarrantyDoc(DOC, 'ar', false)), false);
  assert.ok(/addEventListener\('load'/.test(renderWarrantyDoc(DOC, 'ar', true)));
});

// --------------------------------------------------------- the migration

test('the printed wording is snapshotted in BOTH languages', () => {
  const sql = readFileSync(new URL('../migrations/0042_warranty_receipts.sql', import.meta.url), 'utf8');
  // Without these two the English document would print the Arabic type and
  // coverage, because the row it reads only ever stored one language.
  assert.match(sql, /warranty_type_en TEXT NOT NULL DEFAULT ''/);
  assert.match(sql, /coverage_text_en TEXT NOT NULL DEFAULT ''/);
});

test('migration 0042 is additive and enforces one live receipt per unit and per serial', () => {
  const sql = readFileSync('migrations/0042_warranty_receipts.sql', 'utf8');
  const statements = sql
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');
  assert.match(statements, /CREATE TABLE IF NOT EXISTS warranty_receipts/);
  assert.match(statements, /CREATE UNIQUE INDEX IF NOT EXISTS idx_warranty_receipts_no/);
  assert.match(
    statements,
    /CREATE UNIQUE INDEX IF NOT EXISTS idx_warranty_receipts_unit_live[\s\S]*?WHERE status IN \('draft','active'\)/
  );
  assert.match(
    statements,
    /CREATE UNIQUE INDEX IF NOT EXISTS idx_warranty_receipts_serial_live[\s\S]*?WHERE status IN \('draft','active'\) AND serial_norm <> ''/
  );
  // Nothing existing is rewritten or dropped.
  assert.doesNotMatch(statements, /DROP|DELETE FROM|ALTER TABLE order_item_units|UPDATE /i);
});

// ===================================================================
// THE GENERAL CLAIM — one press, one claim, and the owner hears about it
// ===================================================================

/**
 * WHY THESE TWO LIVE TOGETHER. They are the two halves of one report: the
 * owner saw «أكثر من طلب في نفس الوقت» — more than one claim for one press —
 * and separately never saw any of them in «🔥 Warranty support». The route is
 * the same eight lines, and a fix for either half that breaks the other (an
 * announce on the replay, a dedupe that also swallows the announce for a real
 * second claim) is a regression this file has to catch.
 */

const GROUP = '-1009999999999';
const WARRANTY_THREAD = 66;
const ENV = { TELEGRAM_ADMIN_BOT_TOKEN: '999:ADMINTOKEN' };
const CLAIM = { productName: 'Resin printer', description: 'It stopped curing after two weeks of use.' };
const KEY = 'idem-key-aaaaaaaa';

function seedWarrantyClaimDb(): DatabaseSync {
  const raw = freshDb();
  raw.exec(`
    INSERT INTO users (id,name,email,password_hash,role) VALUES ('buyer','Sara','s@x.co','h','customer');
    INSERT INTO users (id,name,email,password_hash,role) VALUES ('other','Ali','a@x.co','h','customer');
  `);
  return raw;
}

/** Only the announce test binds the group; unbound, the send never leaves the isolate. */
function bindWarrantyTopic(raw: DatabaseSync): void {
  raw.exec(`
    INSERT INTO telegram_admin_config (id, group_chat_id, group_title, configured_by, configured_by_tg)
      VALUES ('singleton', '${GROUP}', 'Levonis', 'boss', 1);
    INSERT INTO telegram_admin_topics (topic_key, message_thread_id, enabled, configured_by, configured_by_tg)
      VALUES ('warranty', ${WARRANTY_THREAD}, 1, 'boss', 1);
  `);
}

interface SentMessage { chat_id: string; message_thread_id?: number; text: string }

function stubTelegram(): { sent: SentMessage[]; restore: () => void } {
  const sent: SentMessage[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    if (!String(url).includes('api.telegram.org')) return real(url as never, init as never);
    sent.push(JSON.parse(String(init?.body ?? '{}')) as SentMessage);
    return new Response(
      JSON.stringify({ ok: true, result: { message_id: 9, chat: { id: Number(GROUP) } } }),
      { status: 200 }
    );
  }) as typeof fetch;
  return { sent, restore: () => { globalThis.fetch = real; } };
}

async function drain(): Promise<void> {
  while (pending.length) await Promise.all(pending.splice(0, pending.length));
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
}

const claimApp = (raw: DatabaseSync, id: string) =>
  stubApp(asD1(raw), { id, role: 'customer', email: `${id}@x.co` }, (a) => a.route('/api/profile', profileRoutes), {
    env: ENV,
  });

test('one idempotency key is one claim, however many times send is pressed', async () => {
  const raw = seedWarrantyClaimDb();
  try {
    const app = claimApp(raw, 'buyer');
    const first = await post(app, '/api/profile/warranty-claims', { ...CLAIM, idempotencyKey: KEY });
    const second = await post(app, '/api/profile/warranty-claims', { ...CLAIM, idempotencyKey: KEY });
    const a = await json(first);
    const b = await json(second);
    assert.equal(first.status, 200, JSON.stringify(a));
    assert.equal(second.status, 200, JSON.stringify(b));
    // The customer is shown the claim they already have, not a new one.
    assert.equal(b.id, a.id);
    assert.equal(b.replay, true);
    assert.equal(a.replay, undefined);
    assert.equal(count(raw, 'SELECT COUNT(*) n FROM warranty_claims'), 1);
  } finally {
    raw.close();
  }
});

test('the replay carries the status actually stored, not a hard-coded «submitted»', async () => {
  const raw = seedWarrantyClaimDb();
  try {
    const app = claimApp(raw, 'buyer');
    const id = (await json(await post(app, '/api/profile/warranty-claims', { ...CLAIM, idempotencyKey: KEY }))).id;
    raw.prepare("UPDATE warranty_claims SET status='in_review' WHERE id = ?").run(id);
    const replay = await json(await post(app, '/api/profile/warranty-claims', { ...CLAIM, idempotencyKey: KEY }));
    assert.equal(replay.status, 'in_review');
  } finally {
    raw.close();
  }
});

test('a second, genuinely different claim is still recorded', async () => {
  const raw = seedWarrantyClaimDb();
  try {
    const app = claimApp(raw, 'buyer');
    await post(app, '/api/profile/warranty-claims', { ...CLAIM, idempotencyKey: KEY });
    // A new overlay-open mints a new key, even for the same product and text.
    const again = await json(await post(app, '/api/profile/warranty-claims', { ...CLAIM, idempotencyKey: 'idem-key-bbbbbbbb' }));
    assert.equal(again.replay, undefined);
    assert.equal(count(raw, 'SELECT COUNT(*) n FROM warranty_claims'), 2);
    // And a client that sends no key at all keeps working.
    const none = await post(app, '/api/profile/warranty-claims', CLAIM);
    assert.equal(none.status, 200, JSON.stringify(await json(none)));
    assert.equal(count(raw, 'SELECT COUNT(*) n FROM warranty_claims'), 3);
  } finally {
    raw.close();
  }
});

test('the key is scoped to the account, so one customer cannot spend another’s', async () => {
  /**
   * The failure migration 0064 was written to remove: the key is minted by the
   * CLIENT, so a globally unique one lets any account burn a key another
   * account is about to use and deny that person their claim for ever.
   */
  const raw = seedWarrantyClaimDb();
  try {
    const mine = await json(await post(claimApp(raw, 'buyer'), '/api/profile/warranty-claims', { ...CLAIM, idempotencyKey: KEY }));
    const theirs = await post(claimApp(raw, 'other'), '/api/profile/warranty-claims', { ...CLAIM, idempotencyKey: KEY });
    const row2 = await json(theirs);
    assert.equal(theirs.status, 200, JSON.stringify(row2));
    assert.notEqual(row2.id, mine.id);
    assert.equal(row2.replay, undefined);
    assert.equal(count(raw, 'SELECT COUNT(*) n FROM warranty_claims'), 2);
    assert.equal(count(raw, "SELECT COUNT(*) n FROM warranty_claims WHERE user_id='other'"), 1);
  } finally {
    raw.close();
  }
});

test('the general claim reaches «🔥 Warranty support» — once, and without the description', async () => {
  const raw = seedWarrantyClaimDb();
  bindWarrantyTopic(raw);
  const tg = stubTelegram();
  try {
    const app = claimApp(raw, 'buyer');
    const created = await json(await post(app, '/api/profile/warranty-claims', { ...CLAIM, idempotencyKey: KEY }));
    await drain();
    assert.equal(tg.sent.length, 1, 'the claim the owner never heard about is announced');
    assert.equal(tg.sent[0].chat_id, GROUP);
    assert.equal(tg.sent[0].message_thread_id, WARRANTY_THREAD);
    assert.match(tg.sent[0].text, new RegExp(created.id), 'the id staff open it by');
    assert.match(tg.sent[0].text, /Resin printer/);
    assert.match(tg.sent[0].text, /Not linked to a device/, 'staff know there is no serial before they open it');
    assert.doesNotMatch(
      tg.sent[0].text,
      /stopped curing/,
      'the 3000-character description stays in the claim, not in a group chat'
    );
    // A replayed double-tap must not post the message a second time.
    await post(app, '/api/profile/warranty-claims', { ...CLAIM, idempotencyKey: KEY });
    await drain();
    assert.equal(tg.sent.length, 1, 'the replay announces nothing');
  } finally {
    tg.restore();
    raw.close();
  }
});

// ===================================================================
// THE DEVICE CLAIM — the same guard, on the route that has the evidence
// ===================================================================

/**
 * «مطالبة الضمان … وتتكرر عند إعادة الإرسال». The general claim above was
 * fixed first and this route — POST /api/devices/units/:unitId/claims, the
 * FORMAL claim with stages and up to six private attachments — was left with
 * the identical defect: a flood limit instead of an identity, and an overlay
 * `busy` flag that releases the instant the first request settles. It is the
 * route the owner's customers actually use, so the duplicate the report
 * describes was still happening after the first fix shipped.
 *
 * The announce is the second half, exactly as it is above: it sits BELOW the
 * replay return, and a fix that moves it back would turn one duplicated row
 * into two identical Telegram messages instead of removing it.
 */

const DEVICE_CLAIM = { subject: 'Nozzle clog', description: 'It stopped extruding after two prints.' };

function seedDeviceClaimDb(): DatabaseSync {
  const raw = seedWarrantyClaimDb();
  raw.exec(`
    INSERT INTO products (id,slug,name,price_iqd) VALUES ('p1','a1','Bambu A1',899000);
    INSERT INTO orders (id, user_id, status, address_snapshot, delivery_method_id, delivery_method_snapshot,
       payment_method_id, subtotal_iqd, shipping_iqd, exchange_rate, total_iqd, due_on_delivery_iqd, delivered_at)
     VALUES ('ORD-1','buyer','delivered','{}','standard','{}','cash',899000,0,1400,899000,0,'2026-01-04T10:00:00.000Z');
    INSERT INTO order_items (id, order_id, product_id, name_snapshot, qty, unit_price_iqd, line_total_iqd)
     VALUES ('oi1','ORD-1','p1','Bambu A1',1,899000,899000);
    INSERT INTO order_item_units (id, order_id, order_item_id, product_id, owner_user_id, unit_index,
       delivered_at, warranty_base_months, warranty_start_at, warranty_end_at)
     VALUES ('u1','ORD-1','oi1','p1','buyer',1,'2026-01-04T10:00:00.000Z',12,'2026-01-04T10:00:00.000Z','2099-01-04T10:00:00.000Z');
    INSERT INTO device_registrations (unit_id, user_id) VALUES ('u1','buyer');
  `);
  return raw;
}

const deviceApp = (raw: DatabaseSync, id: string) =>
  stubApp(asD1(raw), { id, role: 'customer', email: `${id}@x.co` }, (a) => a.route('/api/devices', deviceRoutes), {
    env: ENV,
  });

test('the device claim: one idempotency key is one claim, however many times send is pressed', async () => {
  const raw = seedDeviceClaimDb();
  try {
    const app = deviceApp(raw, 'buyer');
    const first = await json(await post(app, '/api/devices/units/u1/claims', { ...DEVICE_CLAIM, idempotencyKey: KEY }));
    const second = await json(await post(app, '/api/devices/units/u1/claims', { ...DEVICE_CLAIM, idempotencyKey: KEY }));
    assert.equal(second.id, first.id, JSON.stringify(second));
    assert.equal(second.replay, true);
    assert.equal(first.replay, undefined);
    assert.equal(count(raw, 'SELECT COUNT(*) n FROM warranty_claims'), 1);
    // The replay is still a full answer: the coverage facts come off the unit,
    // so the overlay that retried shows the same claim and the same warranty.
    assert.equal(second.warranty_facts.warranty_end_at, first.warranty_facts.warranty_end_at);
    assert.equal(second.warranty_facts.state, first.warranty_facts.state);
  } finally {
    raw.close();
  }
});

test('the device replay carries the stage actually stored, not a hard-coded «received»', async () => {
  const raw = seedDeviceClaimDb();
  try {
    const app = deviceApp(raw, 'buyer');
    const id = (await json(await post(app, '/api/devices/units/u1/claims', { ...DEVICE_CLAIM, idempotencyKey: KEY }))).id;
    raw.prepare("UPDATE warranty_claims SET stage='diagnosing' WHERE id = ?").run(id);
    const replay = await json(await post(app, '/api/devices/units/u1/claims', { ...DEVICE_CLAIM, idempotencyKey: KEY }));
    assert.equal(replay.stage, 'diagnosing');
  } finally {
    raw.close();
  }
});

test('a second, genuinely different device claim is recorded, and a client with no key still works', async () => {
  const raw = seedDeviceClaimDb();
  try {
    const app = deviceApp(raw, 'buyer');
    const first = (await json(await post(app, '/api/devices/units/u1/claims', { ...DEVICE_CLAIM, idempotencyKey: KEY }))).id as string;
    // One open case per device (0191, W-3): while the first is open, a new key is refused and pointed at it…
    const refused = await post(app, '/api/devices/units/u1/claims', { ...DEVICE_CLAIM, idempotencyKey: 'idem-key-cccccccc' });
    const rb = await json(refused);
    assert.equal(refused.status, 409, JSON.stringify(rb));
    assert.equal(rb.code, 'CLAIM_ALREADY_OPEN');
    assert.equal(rb.details?.claim_id, first);
    assert.equal(count(raw, 'SELECT COUNT(*) n FROM warranty_claims'), 1);
    // …so the first is closed before the next is filed.
    raw.prepare("UPDATE warranty_claims SET stage = 'resolved', status = 'approved' WHERE id = ?").run(first);
    // A new overlay-open mints a new key, even for the same printer and text.
    const again = await json(await post(app, '/api/devices/units/u1/claims', { ...DEVICE_CLAIM, idempotencyKey: 'idem-key-bbbbbbbb' }));
    assert.equal(again.replay, undefined);
    assert.equal(count(raw, 'SELECT COUNT(*) n FROM warranty_claims'), 2);
    raw.prepare("UPDATE warranty_claims SET stage = 'resolved', status = 'approved' WHERE id = ?").run(again.id);
    const none = await post(app, '/api/devices/units/u1/claims', DEVICE_CLAIM);
    assert.equal(none.status, 200, JSON.stringify(await json(none)));
    assert.equal(count(raw, 'SELECT COUNT(*) n FROM warranty_claims'), 3);
  } finally {
    raw.close();
  }
});

test('the device key is scoped to the account, so one customer cannot spend another’s', async () => {
  const raw = seedDeviceClaimDb();
  try {
    // 'other' is the account that HOLDS a device of its own; without the
    // per-user scoping in the derived id, 'buyer' spending KEY first would
    // deny this claim for ever.
    raw.exec(`
      INSERT INTO order_item_units (id, order_id, order_item_id, product_id, owner_user_id, unit_index,
         delivered_at, warranty_base_months, warranty_start_at, warranty_end_at)
       VALUES ('u2','ORD-1','oi1','p1','buyer',2,'2026-01-04T10:00:00.000Z',12,'2026-01-04T10:00:00.000Z','2099-01-04T10:00:00.000Z');
      INSERT INTO device_registrations (unit_id, user_id) VALUES ('u2','other');
    `);
    const mine = await json(await post(deviceApp(raw, 'buyer'), '/api/devices/units/u1/claims', { ...DEVICE_CLAIM, idempotencyKey: KEY }));
    const theirs = await post(deviceApp(raw, 'other'), '/api/devices/units/u2/claims', { ...DEVICE_CLAIM, idempotencyKey: KEY });
    const row2 = await json(theirs);
    assert.equal(theirs.status, 200, JSON.stringify(row2));
    assert.notEqual(row2.id, mine.id);
    assert.equal(row2.replay, undefined);
    assert.equal(count(raw, "SELECT COUNT(*) n FROM warranty_claims WHERE user_id='other'"), 1);
  } finally {
    raw.close();
  }
});

test('the device claim announces once — the replay does not re-announce to «🔥 Warranty support»', async () => {
  const raw = seedDeviceClaimDb();
  bindWarrantyTopic(raw);
  const tg = stubTelegram();
  try {
    const app = deviceApp(raw, 'buyer');
    const created = await json(await post(app, '/api/devices/units/u1/claims', { ...DEVICE_CLAIM, idempotencyKey: KEY }));
    await drain();
    assert.equal(tg.sent.length, 1, 'the claim is announced');
    assert.equal(tg.sent[0].message_thread_id, WARRANTY_THREAD);
    assert.match(tg.sent[0].text, new RegExp(created.id), 'the id staff open it by');
    assert.doesNotMatch(
      tg.sent[0].text,
      /stopped extruding/,
      'the 5000-character description stays in the claim, not in a group chat'
    );
    // This is the line that fails if announceAfterResponse moves back above
    // the replay return: one duplicated row becomes two identical messages.
    await post(app, '/api/devices/units/u1/claims', { ...DEVICE_CLAIM, idempotencyKey: KEY });
    await drain();
    assert.equal(tg.sent.length, 1, 'the replay announces nothing');
  } finally {
    tg.restore();
    raw.close();
  }
});

// ===================================================================
// THE OVERLAY'S HALF — the key is minted per OPEN, and the general form is gone
// ===================================================================

/**
 * The route guard is only half the fix, and the half that cannot enforce
 * itself. Both claim routes accept a MISSING key so old browsers keep working,
 * so a client that simply stops sending one turns the guard off silently and
 * the owner's «وتتكرر عند إعادة الإرسال» comes back with nothing failing. That
 * is what these read the source for.
 *
 * PER OPEN is the part worth pinning. `useState(newIdempotencyKey())` or a
 * module-level constant would mint ONE key for the life of the mounted page:
 * the customer's genuine SECOND claim on the same printer would come back as a
 * replay of the first — a worse bug than the duplicate. Seeding it inside the
 * effect that resets the form ties the key to the window opening, which is the
 * boundary the route's contract asks for.
 */

const srcFile = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('the claim overlay mints one key per OPEN of the window, and sends it', () => {
  const form = srcFile('src/components/warranty/ClaimForms.tsx');
  assert.match(form, /idempotencyKey: claimKey\.current/, 'the key reaches the route');
  // Held in a ref and seeded where the form resets — the effect keyed on the
  // unit the window opened on.
  assert.match(form, /const claimKey = useRef\(''\)/);
  assert.match(
    form,
    /if \(unitId\) \{[\s\S]*?claimKey\.current = newIdempotencyKey\(\);[\s\S]*?\}\n\s*\}, \[unitId\]\);/,
    'the key is seeded in the open-the-window effect, not at mount'
  );
  // The two ways to get this wrong: one key for the life of the mount, or a
  // fresh key on every press (which guards nothing).
  assert.doesNotMatch(form, /useState\(\(?\)? ?=?>? ?newIdempotencyKey/);
  assert.doesNotMatch(form, /idempotencyKey: newIdempotencyKey\(\)/);
});

test('«منتج غير مرتبط كطابعة؟» is gone from the UI — and the route behind it is not', () => {
  // «يحذف — فالضمان للطابعات فقط»: no control opens a general claim any more.
  const form = srcFile('src/components/warranty/ClaimForms.tsx');
  const page = srcFile('src/pages/Warranty.tsx');
  // Every table of the page's words (split by subject under copy/ in phase 5), not the barrel alone.
  const strings = ['strings.ts', 'copy/page.ts', 'copy/add.ts', 'copy/claims.ts', 'copy/care.ts'].map((f) => srcFile(`src/components/warranty/${f}`)).join('\n');
  assert.doesNotMatch(form, /export function LegacyClaimOverlay/);
  assert.doesNotMatch(page, /LegacyClaimOverlay|legacyClaimLink|showLegacy/);
  assert.doesNotMatch(strings, /legacyClaimLink/);
  assert.doesNotMatch(form, /api\.post\('\/api\/profile\/warranty-claims'/);

  /**
   * THE ROUTE STAYS. It is the only writer of `warranty_claims` rows with
   * `unit_id IS NULL`, and the claims list and the admin queue both LIST those
   * rows: sealing or 410-ing it would not remove one duplicate, it would make
   * the general claims customers already filed unanswerable. Removing the
   * affordance is the whole change.
   */
  const route = srcFile('worker/routes/profile.ts');
  assert.match(route, /profileRoutes\.post\('\/warranty-claims'/);
  /**
   * ANCHORED TO A STATUS CODE, not to three digits anywhere in the file.
   * `doesNotMatch(route, /410/)` passed only because the digits happened to
   * occur nowhere in profile.ts, and this is an IQD shop whose prices are
   * six-digit integers: the first 4100-dinar literal, the first limit of 1410
   * or the first id carrying 410 would have turned this red with a message
   * telling whoever wrote it they had sealed POST /warranty-claims, which they
   * had not. A false failure in the file the gates most want green.
   */
  assert.doesNotMatch(
    route,
    /\b410\s*[,)]|status\(\s*410|statusCode:\s*410|['"]410['"]/,
    'the route must not answer 410 — see above for why it stays'
  );
});

test('«مطالباتي» still lists the general claims — the ones with no unit', async () => {
  /**
   * THE HALF THE SOURCE GREP COULD NOT PIN. The change removed the affordance
   * that OPENS a general claim and deliberately left POST /warranty-claims
   * alive, because it is the only writer of `warranty_claims` rows with
   * `unit_id IS NULL` and the customer's list is what makes the ones already
   * filed answerable. The assertion offered for that half was
   * `assert.match(srcFile('worker/routes/devices.ts'), /unit_id IS NULL|c\.unit_id/)`,
   * which is vacuous: its left alternative matches `r.unit_id IS NULL` in the
   * add-a-printer join and `replaced_by_unit_id IS NULL` in the replacement
   * guard, and its right one matches the `wc.unit_id` of an unrelated LEFT
   * JOIN. Adding `AND wc.unit_id IS NOT NULL` to GET /api/devices/claims makes
   * every general claim a customer has filed vanish from their list and the
   * whole warranty suite stays green.
   *
   * So this asks the route, through the door the customer uses, with a claim
   * that HAS no unit sitting beside one that has.
   */
  const raw = seedDeviceClaimDb();
  try {
    const app = deviceApp(raw, 'buyer');
    // The general claim, written the only way there is to write one.
    const general = await json(
      await post(
        stubApp(asD1(raw), { id: 'buyer', role: 'customer', email: 'b@x.co' }, (a) => a.route('/api/profile', profileRoutes), {
          env: ENV,
        }),
        '/api/profile/warranty-claims',
        { ...CLAIM, idempotencyKey: KEY }
      )
    );
    assert.equal(
      count(raw, "SELECT COUNT(*) n FROM warranty_claims WHERE id = ? AND unit_id IS NULL", general.id),
      1,
      'the general claim really has no unit — otherwise this test proves nothing'
    );
    // ...and a device claim, so the list is not trivially one row.
    const device = await json(
      await post(app, '/api/devices/units/u1/claims', { ...DEVICE_CLAIM, idempotencyKey: 'idem-key-cccccccc' })
    );

    const listed = await json(await get(app, '/api/devices/claims'));
    const ids = (listed.claims as { id: string }[]).map((c) => c.id);
    assert.ok(ids.includes(general.id), `the general claim must stay listed — got ${JSON.stringify(ids)}`);
    assert.ok(ids.includes(device.id));

    // And it is openable, not merely counted: a claim a customer can see in a
    // list and cannot open is the same silence with an extra step.
    const opened = await json(await get(app, `/api/devices/claims/${general.id}`));
    assert.equal(opened.claim.id, general.id);
  } finally {
    raw.close();
  }
});

test('one key posted at TWO units never answers with a mixture of both', async () => {
  /**
   * The derived id's preimage is the caller and the key, and NOT the unit —
   * deliberately, so that one open of the form is one claim whatever the
   * customer edits before pressing send. That makes the URL's `:unitId` free,
   * while `warranty_facts` in the response is read off the unit in THAT URL.
   * The replay lookup was scoped by user alone, so a key sent at two units
   * returned unit A's claim id and stage carrying unit B's `order_id`,
   * `delivered_at`, `warranty_end_at` and `remaining_days`, and the overlay
   * drew that mixture as one printer's coverage.
   *
   * Today's overlay reseeds its key whenever `unitId` changes, so this is not
   * reachable through the shipped client — which is the point: a guard that
   * holds only while a component stays written a particular way is not a
   * guard, and the client is one refactor from making it live.
   */
  const raw = seedDeviceClaimDb();
  try {
    // A SECOND printer on the same account, with a DIFFERENT warranty end, so
    // a mixture would be visible rather than coincidentally identical.
    raw.exec(`
      INSERT INTO order_item_units (id, order_id, order_item_id, product_id, owner_user_id, unit_index,
         delivered_at, warranty_base_months, warranty_start_at, warranty_end_at)
       VALUES ('u9','ORD-1','oi1','p1','buyer',9,'2026-01-04T10:00:00.000Z',24,'2026-01-04T10:00:00.000Z','2098-06-04T10:00:00.000Z');
      INSERT INTO device_registrations (unit_id, user_id) VALUES ('u9','buyer');
    `);
    const app = deviceApp(raw, 'buyer');
    const first = await json(await post(app, '/api/devices/units/u1/claims', { ...DEVICE_CLAIM, idempotencyKey: KEY }));
    assert.equal(first.warranty_facts.warranty_end_at, '2099-01-04T10:00:00.000Z');

    const crossed = await post(app, '/api/devices/units/u9/claims', { ...DEVICE_CLAIM, idempotencyKey: KEY });
    const body = await json(crossed);
    assert.notEqual(crossed.status, 200, `a cross-unit key must not answer 200: ${JSON.stringify(body)}`);
    assert.equal(body.code, 'CLAIM_KEY_COLLISION');
    // The refusal is the whole point: nothing was recorded on the second unit
    // and nothing on the first was rewritten.
    assert.equal(count(raw, 'SELECT COUNT(*) n FROM warranty_claims'), 1);
    assert.equal(count(raw, "SELECT COUNT(*) n FROM warranty_claims WHERE unit_id='u1'"), 1);
  } finally {
    raw.close();
  }
});

test('the claimant\'s list is the claimant view: no staff assignee, evidence as authorised links (security round, row 384)', async () => {
  const raw = seedWarrantyClaimDb();
  try {
    const app = claimApp(raw, 'buyer');
    const filed = await json(await post(app, '/api/profile/warranty-claims', { ...CLAIM, idempotencyKey: KEY }));
    raw.prepare("UPDATE warranty_claims SET assigned_staff = 'usr_staff_7', evidence = '[\"claims/buyer/a.webp\"]' WHERE id = ?").run(filed.id);
    const list = await json(await get(app, '/api/profile/warranty-claims'));
    assert.equal(list.claims.length, 1);
    const claim = list.claims[0];
    assert.equal(claim.id, filed.id);
    assert.equal('assigned_staff' in claim, false);
    assert.equal(JSON.stringify(claim).includes('usr_staff_7'), false);
    assert.deepEqual(claim.evidence, [{ key: 'claims/buyer/a.webp', url: '/api/devices/claim-files/claims/buyer/a.webp' }]);
  } finally {
    raw.close();
  }
});
