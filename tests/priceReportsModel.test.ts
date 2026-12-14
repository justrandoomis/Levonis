/**
 * «شكاوى الأسعار» — the admin screen's pure rules (src/components/adminPriceReports/model.ts) and the
 * screen's own promises: Sorani for every word, no promise to match, no cost on the page.
 *
 * Run: TZ=UTC node --import tsx --test tests/priceReportsModel.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ageText,
  composeNote,
  gapNow,
  groupByProduct,
  linkHost,
  listQuery,
  parseNote,
  priceMoved,
  signedPercent,
  stillCheaper,
  type AdminPriceReport,
} from '../src/components/adminPriceReports/model';
import { W } from '../src/components/adminPriceReports/words';

const report = (over: Partial<AdminPriceReport> = {}, now: number | null = 25000): AdminPriceReport => ({
  id: 'prep_1',
  product: { id: 'p1', slug: 'p1', name_ar: 'بكرة', name_en: 'Spool', price_now_iqd: now },
  our_price_iqd: 25000,
  their_price_iqd: 19000,
  gap_iqd: 6000,
  gap_percent: 24,
  seller_name: '',
  url: '',
  note: '',
  state: 'new',
  admin_note: '',
  reviewed_by: null,
  reviewed_at: null,
  reported_by: { id: 'u1', name: 'Sara', username: 'sara' },
  created_at: '2026-12-14T10:00:00.000Z',
  ...over,
});

test('«our price moved» fires only when today\'s price is known and differs', () => {
  assert.equal(priceMoved(report()), false, 'same price: nothing moved, nothing said');
  assert.equal(priceMoved(report({}, null)), false, 'unknown now (needs pricing): nothing said');
  assert.equal(priceMoved(report({}, 22000)), true);
});

test('the gap now, «still cheaper there», and signed per cents', () => {
  assert.deepEqual(gapNow(report({}, 22000)), { iqd: 3000, percent: 13.6 });
  assert.equal(gapNow(report({}, null)), null);
  assert.equal(stillCheaper(report({}, 18000)), false, 'we are now under their price');
  assert.equal(stillCheaper(report()), true);
  assert.equal(signedPercent(24), '+24%');
  assert.equal(signedPercent(-7.9), '−7.9%');
  assert.equal(signedPercent(null), '—');
});

test('reject reasons live in the existing note, and an old note stays plain text', () => {
  const stored = composeNote('grey_market', '  no warranty  ');
  assert.equal(stored, '[reason:grey_market] no warranty');
  assert.deepEqual(parseNote(stored), { reason: 'grey_market', text: 'no warranty' });
  assert.deepEqual(parseNote('checked by phone'), { reason: null, text: 'checked by phone' });
  assert.deepEqual(parseNote('[reason:bogus] x'), { reason: null, text: '[reason:bogus] x' });
  assert.equal(composeNote('other', ''), '[reason:other]');
  assert.equal(composeNote(null, 'x'.repeat(600)).length, 500, 'within the server\'s 500');
});

test('by product: counts, widest gap first', () => {
  const g = groupByProduct([
    report({ id: 'a', gap_percent: 5 }),
    report({ id: 'b', gap_percent: 30, their_price_iqd: 15000 }),
    report({ id: 'c', state: 'rejected', product: { id: 'p2', slug: 'p2', name_ar: 'ب', name_en: 'B', price_now_iqd: 1 }, gap_percent: 10 }),
  ]);
  assert.equal(g[0].productId, 'p1');
  assert.equal(g[0].count, 2);
  assert.equal(g[0].open, 2);
  assert.equal(g[0].widest, 30);
  assert.equal(g[0].lowestTheirs, 15000);
  assert.equal(g[1].open, 0);
});

test('the list query names only what is set; the link label is its host, parsed, never requested', () => {
  assert.equal(listQuery({ state: 'new', q: '', sort: 'new', minGap: 0, since: 0, product: '' }), 'state=new&limit=200');
  assert.equal(
    listQuery({ state: 'all', q: ' prep_1 ', sort: 'gap_pct', minGap: 10, since: 30, product: 'p1' }),
    'state=all&limit=200&q=prep_1&sort=gap_pct&min_gap=10&since=30&product=p1'
  );
  assert.equal(linkHost('https://www.instagram.com/p/x'), 'instagram.com');
  assert.equal(linkHost('not a url'), 'not a url');
  const loc = (_ar: string, en: string) => en;
  assert.equal(ageText('2026-12-14T09:00:00.000Z', loc, Date.parse('2026-12-14T12:00:00.000Z')), '3 h ago');
  assert.equal(ageText(null, loc), '—');
});

test('every word has real Sorani, and nothing promises to match a price', () => {
  for (const [key, [ar, en, ckb]] of Object.entries(W)) {
    assert.ok(ar && en && ckb, `${key}: all three languages`);
    if (/[؀-ۿ]/.test(ar) && ar.length > 6) assert.notEqual(ckb, ar, `${key}: the Sorani is not the Arabic copied`);
    assert.doesNotMatch(`${ar} ${en} ${ckb}`, /\bwe will match\b|سنطابق|نطابق السعر/i, key);
  }
});

test('the screen never sends or shows a cost, and never fetches the competitor link', () => {
  const dir = join(import.meta.dirname, '../src/components/adminPriceReports');
  for (const f of ['PriceReportsPanel.tsx', 'ReportDetail.tsx', 'model.ts']) {
    // Code only: the comments explain WHY there is no cost here, in those words.
    const src = readFileSync(join(dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(src, /cost_iqd|margin|can_view_cost/, f);
    assert.doesNotMatch(src, /fetch\(|<img[^>]*\burl\b|favicon/, f);
  }
});
