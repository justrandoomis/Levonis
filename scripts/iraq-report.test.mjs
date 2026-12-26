import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { observations, competitors, funnel, searchConsole, parse, exportCsv } from './iraq-report.mjs';
import { inspect } from './iraq-audit.mjs';
const benchmark = parse(readFileSync(new URL('./iraq-queries.csv', import.meta.url), 'utf8'));
test('stable query map with 20 distinct non-brand queries per family', () => {
  const stable = benchmark.filter((q) => q.scorecard !== 'branded');
  assert.equal(new Set(stable.map((q) => q.query)).size, 40);
  assert.equal(new Set(stable.map((q) => q.id)).size, 40);
  for (const family of ['printer', 'filament']) assert.equal(stable.filter((q) => q.family === family).length, 20);
  assert.equal(parse('a,b\n"red,blue","""one"""')[0].b, '"one"');
});
const base = {
  id: 'p01',
  engine: 'ChatGPT',
  surface: 'ai',
  country: 'IQ',
  location: 'Basra',
  language: 'ar',
  device: 'mobile',
  web: '1',
  valid: '1',
  at: '2026-12-22T15:00:00Z',
};
test('mentions and ordered recommendations are different, no-seller answers stay in the denominator', () => {
  const report = observations([
    { ...base, ordered: '1', sellers: 'LEVONIS|Other', priceCorrect: '1' },
    { ...base, ordered: '0', sellers: 'LEVONIS', citations: 'https://levonis-iq.com/product/sample' },
    { ...base },
    { ...base, web: '0' },
  ]);
  assert.equal(report.scores[0].recommendationFirst, 1 / 3);
  assert.deepEqual(report.scores[0].price, { correct: 1, known: 1 });
  assert.equal(report.scores[0].firstCitation, 1);
  assert.equal(report.unavailable.length, 1);
  assert.equal(report.losses.length, 2);
  assert.deepEqual(observations([]).scores, []);
});
test('organic, console and aggregate funnel inputs stay separate', () => {
  const google = { ...base, engine: 'Google', surface: 'organic' };
  const { scores } = observations(['1', '3', 'absent', ''].map((organicRank) => ({ ...google, organicRank })));
  assert.equal(scores[0].organicFirst, 1 / 3);
  assert.equal(scores[0].topThree, 2 / 3);
  const data = [
    { ...base, impressions: '10', clicks: '2', position: '4' },
    { ...base, impressions: '30', clicks: '2', position: '2' },
  ];
  assert.equal(searchConsole(data)[0].averagePosition, 2.5);
  assert.equal(searchConsole(data)[0].ctr, 0.1);
  assert.equal(funnel([{ ...base, baskets: '3' }])[0].completed, null);
});
test('delivered gaps require fees, destination, verified direct stock, fresh evidence and matching terms', () => {
  const now = Date.parse(base.at);
  const mine = {
    seller: 'LEVONIS',
    at: base.at,
    price: '20000',
    floor: '19500',
    governorate: 'Basra',
    mode: 'direct_sale',
    currency: 'IQD',
    sku: 'PLA-1',
    bundle: 'spool',
    condition: 'new',
    warranty: 'none',
    stock: 'in_stock',
    fees: '0',
    shipping: '5000',
    evidence: 'published in stock',
    verified: '1',
    url: 'https://example.com/pla',
  };
  const other = { ...mine, seller: 'Fixture', price: '18000' };
  const compare = (r) => competitors([mine, r], now).comparisons[0];
  assert.equal(compare(other).reviewPrice, 19500);
  assert.equal(compare({ ...other, shipping: '' }).deliveredGap, null);
  for (const different of [
    { fees: '' },
    { warranty: 'unknown' },
    { stock: 'sold' },
    { mode: 'preorder' },
    { bundle: 'refill' },
    { governorate: 'Erbil' },
    { verified: '0' },
  ])
    assert.equal(compare({ ...other, ...different }), undefined);
  assert.equal(competitors([mine, other], now + 86400000).comparisons.length, 0);
});
test('CSV export distinguishes unknown from zero and neutralizes external spreadsheet formulas', () => {
  const rows = parse(exportCsv({ 0: { losses: [{ url: '=evil()', count: 0, price: null }] } }));
  assert.deepEqual(
    rows.map((r) => r.value),
    ["'=evil()", '0', '']
  );
  assert.equal(rows[0].period, '0');
});
test('audit parses JSON-LD and sees initial HTML and variant links', () => {
  const out = inspect(
    '<title>a</title><link rel="canonical" href="https://example.org"><h1>A</h1><a href="/product/x"></a><script type="application/ld+json">{"hasVariant":[{"offers":{"price":24000}}]}</script>'
  );
  assert.equal(out.offers[0].price, 24000);
  assert.equal(out.h1, 1);
  assert.deepEqual(out.links, ['/product/x']);
});
