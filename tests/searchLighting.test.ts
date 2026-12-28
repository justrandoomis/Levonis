import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asD1, ctx, freshDb, json, stubApp } from './fixtures/app';
import { productRoutes } from '../worker/routes/products';
import { expandQuery, FIELD_WEIGHT } from '../worker/lib/search/index';
import { searchProducts } from '../worker/lib/search/store';

test('Iraqi lamp names find old lamp, lantern and LED light listings without a backfill', async () => {
  const raw = freshDb();
  const db = asD1(raw);
  // Literal tokens only, as stored before these words were connected.
  const insert = raw.prepare("INSERT INTO products (id, slug, name, price_iqd, status) VALUES (?,?,?,1000,'active')");
  const token = raw.prepare('INSERT INTO search_tokens (product_id, token, weight) VALUES (?, ?, ?)');
  const seed = (id: string, words: string[]) => {
    insert.run(id, id, words.join(' '));
    for (const word of words) token.run(id, word, FIELD_WEIGHT.name);
  };
  seed('lantern', ['traditional', 'lantern', 'kit']);
  seed('lamp', ['mini', 'led', 'lamp']);
  seed('lights', ['mini', 'led', 'lights']);
  seed('board', ['led', 'light', 'board']);
  seed('kit', ['lighting', 'kit']);
  seed('arabic', ['مصباح', 'المكتب']);
  seed('bulb', ['bulb']);
  seed('iraqi', ['الكلوب']);
  seed('sorani', ['چرا']);
  seed('filament', ['pla', 'light', 'gray']);
  seed('display', ['led', 'display']);
  seed('unrelated', ['lightweight', 'clamp']);
  token.run('unrelated', 'lamp', FIELD_WEIGHT.description);

  const matches = ['lantern', 'lamp', 'lights', 'board', 'kit', 'arabic', 'bulb', 'iraqi', 'sorani'].sort();
  for (const text of ['لمبه', 'لمبة', 'اللمبة', 'لامبة', 'لمبات', 'مصباح', 'المصابيح', 'كلوب', 'گلوب', 'كُلوب', 'فانوس', 'إضاءة', 'عندكم كلوب', 'لمبة مصباح كلوب']) {
    const result = await searchProducts(db, text, { strong: true });
    assert.deepEqual([...result.ids].sort(), matches, text);
    assert.deepEqual([...(result.strong ?? [])].sort(), matches, text);
  }
  assert.deepEqual((await searchProducts(db, 'light gray PLA', { strong: true })).strong, ['filament']);
  assert.deepEqual((await searchProducts(db, 'لمبة mini', { strong: true })).strong?.sort(), ['lamp', 'lights']);
  assert.equal((await searchProducts(db, 'lantern')).ids[0], 'lantern');
  assert.equal((await searchProducts(db, 'lamp')).ids[0], 'lamp');

  // The public route re-ranks by name/stock and still gates visibility.
  seed('hidden', ['mini', 'led', 'lamp']);
  raw.exec("UPDATE products SET status='draft' WHERE id='hidden'");
  const app = stubApp(db, null, (a) => a.route('/api/products', productRoutes));
  for (const text of ['لمبة', 'مصباح ', 'كلوب', 'lamp', 'lantern', 'light', 'lighting']) {
    const response = await app.request('/api/products?search=' + encodeURIComponent(text), {}, undefined, ctx);
    assert.equal(response.status, 200);
    const body = await json(response);
    assert.deepEqual(body.products.map((p: { id: string }) => p.id).sort(), matches, text);
  }
});

test('lighting groups respect the owner dictionary and do not trigger on substrings or clog terms', () => {
  assert.equal(expandQuery('كُلوب', new Map([['كلوب', 'special']])).lighting, undefined);
  for (const q of ['clog', 'clogged', 'انسداد', 'light gray', 'lightweight', 'كلوبي']) {
    assert.equal(expandQuery(q, new Map()).lighting, undefined, q);
  }
});
