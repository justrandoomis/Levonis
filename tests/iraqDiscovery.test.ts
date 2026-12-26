import { test } from 'node:test';
import assert from 'node:assert/strict';
import { APEX, asD1, ctx, freshDb } from './fixtures/app';
import { discountWorld, SLUG, M1, M2 } from './fixtures/productDiscount';
import { normalizeSearchText, normalizeText } from '../worker/lib/search/normalize';
import { normalizedSynonymSeed } from '../worker/lib/search/vocabulary';
import worker from '../worker/index';
import { unitCost, type PublicProduct } from '../worker/lib/publicOffers';

const origin = 'https://' + APEX;
function client(db: ReturnType<typeof asD1>) {
  const shell =
    '<!doctype html><html lang="ar"><head><title>LEVONIS</title><meta name="description" content="shop"></head><body><div id="root"></div></body></html>';
  const env = {
    DB: db,
    STORE_ROOT_DOMAIN: APEX,
    APP_ORIGIN: origin,
    EXTRA_ALLOWED_ORIGINS: '',
    ASSETS: { fetch: async () => new Response(shell, { headers: { 'Content-Type': 'text/html' } }) },
  };
  return (path: string, host = APEX, headers: Record<string, string> = {}) =>
    worker.fetch(new Request('https://' + host + path, { headers: { Host: host, ...headers } }), env as never, ctx);
}

test('single-page SKU discovery shares direct-sale totals with the exact link and neutral feed', async () => {
  const w = await discountWorld();
  const get = client(w.db);
  const feed = async () => {
    const res = await get('/iraq/offers.json');
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.doesNotMatch(text, /cost_iqd|supplier|reserved|stock_count|pro_iqd|commission_iqd|viewer_tier/);
    return (JSON.parse(text).products as PublicProduct[]).find((p) => p.url.endsWith('/' + SLUG))!;
  };
  const p = await feed();
  assert.deepEqual(
    p.selections.map((s) => s.price).sort((a, b) => Number(a) - Number(b)),
    [900000, 1125000]
  );
  const path = '/product/' + SLUG + '?v=o%3A' + M2 + '&ref=ali';
  const res = await get(path);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('cache-control') || '', /no-store/);
  const html = await res.text();
  assert.equal(html.match(/<h1\b/g)?.length, 1);
  assert.ok(html.includes('rel="canonical" href="' + p.url + '"'));
  assert.match(html, /og:url[^>]*ref=ali/);
  const json = JSON.parse(html.match(/type="application\/ld\+json">([^<]+)/)![1]);
  assert.equal(json['@graph'][1].offers.price, 1125000);
  assert.equal(json['@graph'][1].offers.priceCurrency, 'IQD');
  assert.ok(html.includes('1,125,000 IQD'));
  assert.equal((await get('/product/missing-xyz')).status, 404);
  assert.equal((await get('/iraq/offers.json', 'abc.' + APEX)).status, 404);
  const en = await get(path, APEX, { Cookie: 'lv_lang=en' });
  assert.match(await en.text(), /<html lang="en" dir="ltr">/);
  assert.notEqual(en.headers.get('etag'), res.headers.get('etag'));
  w.raw.exec(`UPDATE product_option_values SET stock=0 WHERE id='${M1}'`);
  const changed = await feed();
  assert.equal(changed.selections.find((s) => s.key === 'o:' + M1)?.price, null);
  assert.equal(changed.selections.find((s) => s.key === 'o:' + M2)?.price, 1125000);
  w.raw.exec(`UPDATE products SET status='draft' WHERE slug='${SLUG}'`);
  assert.equal((await get(path)).status, 404);
  assert.doesNotMatch(await (await get('/iraq/catalog')).text(), new RegExp(SLUG));
});

test('sitemap handles equal timestamps at 1999, 2000, 2001 and after removal', async () => {
  const raw = freshDb();
  const get = client(asD1(raw));
  raw.exec(`WITH RECURSIVE seq(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM seq WHERE x<2001)
    INSERT INTO products(id,slug,name,description,price_iqd,status,updated_at)
    SELECT 'id'||x,'slug-'||x,'Printer','',200000,CASE WHEN x>1999 THEN 'draft' ELSE 'active' END,'2026-12-24' FROM seq`);
  const map = async (path = '/sitemap.xml') => (await get(path)).text();
  const links = (s: string) => [...s.matchAll(/\/product\/(slug-\d+)</g)].map((m) => m[1]);
  raw.exec("UPDATE products SET light_image='/files/products/public.webp' WHERE id='id1'");
  const first = await map();
  assert.equal(links(first).length, 1999);
  assert.ok(first.includes('<image:loc>' + origin + '/files/products/public.webp</image:loc>'));
  raw.exec("UPDATE products SET status='active' WHERE id='id2000'");
  assert.equal(links(await map()).length, 2000);
  raw.exec("UPDATE products SET status='active' WHERE id='id2001'");
  const index = await map();
  assert.match(index, /sitemapindex/);
  const all = [...links(await map('/sitemap/1.xml')), ...links(await map('/sitemap/2.xml'))];
  assert.equal(all.length, 2001);
  assert.equal(new Set(all).size, 2001);
  raw.exec("DELETE FROM products WHERE id='id40'");
  const after = links(await map());
  assert.equal(after.length, 2000);
  assert.ok(!after.includes('slug-40'));
  assert.equal((await get('/sitemap/0.xml')).status, 404);
});

test('the established search vocabulary resolves Iraqi spellings and both numeral sets', () => {
  const aliases = new Map(normalizedSynonymSeed().map(({ term, canonical }) => [term, canonical]));
  for (const term of ['فلمنت', 'فيلمنت', 'فلامنت', 'خيوط']) assert.equal(aliases.get(normalizeText(term)), 'filament');
  for (const term of ['بامبو لاب', 'بامبولاب']) assert.equal(aliases.get(normalizeText(term)), 'bambu');
  assert.equal(normalizeSearchText('طابعة بحدود ٥٠٠ ألف'), normalizeSearchText('طابعة بحدود 500 ألف'));
  assert.equal(normalizeSearchText('فلمنت ١٠٠٠ g'), normalizeSearchText('فلمنت 1000 g'));
  for (const term of ['حبر', 'طابعة مكتبية', 'inkjet']) assert.notEqual(aliases.get(normalizeText(term)), 'printer');
});

test('a backend outage returns a retryable page without a zero price or a false deletion', async () => {
  const broken = client({
    prepare() {
      throw new Error('offline');
    },
  } as unknown as D1Database);
  const res = await broken('/product/outage');
  assert.equal(res.status, 503);
  assert.equal(res.headers.get('retry-after'), '60');
  assert.doesNotMatch(await res.text(), /application\/ld\+json|0 IQD/);
  assert.equal((await broken('/iraq/offers.json')).status, 503);
});

test('the unit comparison never substitutes shipping weight or an unknown amount', () => {
  assert.equal(unitCost(18000, 750), 24000);
  assert.equal(unitCost(18000, 750, 100), 2400);
  assert.equal(unitCost(18000, 0), null);
  assert.equal(unitCost(0, 1000), null);
});

test('direct printer and filament totals survive guest quote, basket and checkout delivery quote in the local DB', async () => {
  const { seedOptionless, writeV2 } = await import('./fixtures/pricingV2');
  const w = await discountWorld({ costFirst: false });
  const id = 'spooled';
  seedOptionless(w.raw, id, { colours: 2, saleTypes: ['direct_sale'], routes: [] });
  w.raw.exec(`UPDATE products SET name='PLA+ </script><em>test</em>',template_family='materials',inventory_mode='COLOR',
      spec_fields='{"material_type":"PLA+","diameter":"1.75","supplier_cost":"do-not-export"}',
      net_weight_g=750,package_weight_g=1100 WHERE id='spooled';
    UPDATE product_colors SET stock=0 WHERE id='spooled_c0';
    UPDATE product_colors SET name_en='BEIGE' WHERE id='spooled_c1';`);
  await writeV2(w.db, id, {
    method: 'usd',
    points: [
      { scope: 'product', scope_id: '', kind: 'fixed', usd: '10' },
      { scope: 'color', scope_id: 'spooled_c1', kind: 'delta', usd: '+2' },
    ],
  });
  const get = client(w.db);
  const products = ((await (await get('/iraq/offers.json')).json()) as { products: PublicProduct[] }).products;
  const spool = products.find((p) => p.id === id)!;
  const printer = products.find((p) => p.url.endsWith(SLUG))!;
  const beige = spool.selections.find((s) => s.key === 'c:spooled_c1')!;
  assert.equal(spool.selections.find((s) => s.key === 'c:spooled_c0')?.price, null);
  assert.equal(beige.price, 18000);
  assert.equal(beige.perKg, 24000);
  const html = await (await get('/product/slug-spooled?v=c%3Aspooled_c1', APEX, { Cookie: 'lv_lang=en' })).text();
  assert.doesNotMatch(html, /do-not-export|<em>test/);
  const ld = JSON.parse(html.match(/type="application\/ld\+json">([^<]+)/)![1])['@graph'][1];
  assert.equal(ld.hasVariant.find((s: { color: string }) => s.color === 'BEIGE').offers.price, 18000);
  for (const [p, selection, options] of [
    [printer, printer.selections.find((s) => s.key === 'o:' + M1)!, { optionId: M1, optionValueIds: [M1] }],
    [spool, beige, { colorId: 'spooled_c1' }],
  ] as const) {
    const input = { qty: 1, fulfillmentType: 'direct_sale', ...options };
    const q = await w.call(w.guest, 'POST', '/api/products/' + new URL(p.url).pathname.split('/').pop() + '/quote', input);
    assert.equal(q.body.quote.unit_subtotal_iqd, selection.price);
    const add = await w.addToCart({ productId: p.id, ...input });
    assert.equal(add.status, 200, JSON.stringify(add.body).slice(0, 200));
    const quote = await w.quote('cash');
    assert.equal(quote.status, 200, JSON.stringify(quote.body).slice(0, 220));
    assert.ok(quote.body.quote.lines.some((l: { unit_price_iqd: number }) => l.unit_price_iqd === selection.price));
  }
  assert.equal((await w.cart()).status, 200);
});

test('IndexNow is opt-in and bounds repeat submissions and retries', async () => {
  const { notifyIndexNow } = await import('../worker/lib/indexNow');
  let calls = 0;
  const url = origin + '/product/test';
  const post: typeof fetch = async (_url, init) => {
    calls++;
    assert.deepEqual(JSON.parse(String(init?.body)).urlList, [url]);
    return new Response(null, { status: 503 });
  };
  await notifyIndexNow('examplekey', [url, url, 'https://other.example/product/test'], post, 1000);
  await notifyIndexNow('examplekey', [url], post, 2000);
  assert.equal(calls, 2);
});
