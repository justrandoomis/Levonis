import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asD1, ctx, freshDb, json, stubApp } from './fixtures/app';
import { toSearchDoc } from '../worker/lib/search/document';
import { expandQuery } from '../worker/lib/search';
import { planSearchIndex, searchProducts } from '../worker/lib/search/store';
import { productRoutes } from '../worker/routes/products';

test('a natural Iraqi request preserves the brand, product type, model and exact code', async () => {
  const raw = freshDb();
  const db = asD1(raw);
  const add = async (id: string, name: string, brandName: string, sku = '') => {
    raw.prepare("INSERT INTO products (id,slug,name,sku,price_iqd,status,stock) VALUES (?,?,?,?,10000,'active',5)").run(id, id, name, sku || null);
    await db.batch(planSearchIndex(db, toSearchDoc({ id, name, brandName, sku })));
  };
  await add('traditional', 'Traditional Lantern Kit', 'Bambu Lab', 'KS020');
  await add('mini', 'Mini LED Light', 'Bambu Lab');
  await add('p1s', 'LED Lamp for P1S', 'Bambu Lab');
  await add('wrongbrand', 'LED Lamp for P1S', 'Creality');
  await add('filament', 'PLA Basic Filament Light Gray', 'Bambu Lab');
  await add('parts', 'P1S Spare Parts', 'Bambu Lab');
  await add('printer', 'P1S 3D Printer', 'Bambu Lab');
  await add('nozzle', 'P1S Hardened Nozzle 0.4 mm', 'Bambu Lab');

  const lampIds = ['mini', 'p1s', 'traditional'];
  const app = stubApp(db, null, (a) => a.route('/api/products', productRoutes));
  for (const text of ['أعطني كل أضويه بامبو', 'أضويه بامبو شنو عندهم', 'انطيني كل الأضوية مال بامبو', 'ضواية بمبو', 'أضواء بامبو', 'وريني كل أضويه بامبو لاب']) {
    const result = await searchProducts(db, text, { strong: true });
    assert.deepEqual([...result.ids].sort(), lampIds, text);
    assert.deepEqual([...(result.strong ?? [])].sort(), lampIds, text);
    const response = await app.request('/api/products?nl=1&search=' + encodeURIComponent(text), {}, undefined, ctx);
    assert.equal(response.status, 200);
    const body = await json(response);
    assert.deepEqual(body.products.map((p: { id: string }) => p.id).sort(), lampIds, text);
  }

  for (const [query, expected] of [
    ['أضويه بامبو P1S', 'p1s'],
    ['ضوايات كريالتي', 'wrongbrand'],
    ['كل الفيلامنتات مال بامبو', 'filament'],
    ['شوفلي سبيرات بامبو', 'parts'],
    ['اعطيني قطع غيار بامبو', 'parts'],
    ['فوهات بامبو 0.4', 'nozzle'],
    ['Ks020', 'traditional'],
  ]) {
    const result = await searchProducts(db, query, { strong: true, completeLast: false });
    assert.deepEqual(result.strong, [expected], query);
  }
});

test('shop words stay editable and are matched only as whole words', () => {
  const owner = new Map([['كل', 'custom'], ['فيلامنتات', 'custom']]);
  assert.ok(expandQuery('كل اضويه', owner).literal.includes('كل'));
  assert.ok(expandQuery('الفيلامنتات', owner).lookup.includes('custom'));
  assert.equal(expandQuery('اضويتها', owner).lighting, undefined);
  assert.deepEqual(expandQuery('اعطني كل اضويه بامبو', owner).literal, ['كل', 'اضويه', 'بامبو']);
});
