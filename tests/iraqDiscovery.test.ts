import { test } from 'node:test';
import assert from 'node:assert/strict';
import { APEX, asD1, ctx, freshDb } from './fixtures/app';
import { discountWorld, SLUG, M1, M2, seedPrinter, option, PID } from './fixtures/productDiscount';
import { SNAPMAKER_U1 } from '@levonis/pricing/automaticCoupon';
import { writeV2 } from './fixtures/pricingV2';
import { acceptedPolicies } from './lib/policies';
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

async function couponWorld() {
  const w = await discountWorld({ rate: '1000', costFirst: false });
  seedPrinter(w.raw, SNAPMAKER_U1, 'snapmaker-u1', [{ id: 'u1', en: 'U1', ar: 'U1', ckb: 'U1' }], 1699000);
  await writeV2(w.db, SNAPMAKER_U1, { method: 'usd', points: [option('u1', '1699')] });
  const targets = [{ product_id: SNAPMAKER_U1, option_value_ids: ['u1'], color_id: null }];
  w.raw.prepare("INSERT INTO coupons (id, code, kind, value, scope, product_ids) VALUES ('snap','SNAPU1','fixed_iqd',100000,'selections',?)").run(JSON.stringify(targets));
  const item = { productId: SNAPMAKER_U1, optionId: 'u1', optionValueIds: ['u1'], fulfillmentType: 'direct_sale', qty: 1 };
  const order = { addressId: 'addr_b', deliveryMethodId: 'standard', paymentMethodId: 'cash', useWallet: false, usePoints: false, itemIds: [] };
  return { w, item, order, get: client(w.db) };
}

test('SNAPU1 is one automatic discount from discovery through an actual local order, never a second unit-price reduction', async () => {
  const { w, item, order, get } = await couponWorld();
  const url = '/product/snapmaker-u1?v=o%3Au1';
  const html = await (await get(url)).text();
  assert.ok(html.includes('SNAPU1') && html.includes('"price":1599000'), html.slice(0, 200));
  const data = (await (await get('/iraq/offers.json')).json()) as { products: PublicProduct[] };
  const sku = data.products.find(p => p.id === SNAPMAKER_U1)!.selections[0];
  assert.equal(sku.price, 1599000);
  assert.deepEqual(sku.promotion, { code: 'SNAPU1', automatic: true, before_iqd: 1699000, discount_iqd: 100000, after_iqd: 1599000 });
  const detail = await w.call(w.guest, 'GET', '/api/products/snapmaker-u1');
  assert.deepEqual(detail.body.pricing.automatic_coupon, sku.promotion);
  const listing = await w.call(w.guest, 'GET', '/api/products?search=snapmaker');
  const card = listing.body.products.find((p: { id: string }) => p.id === SNAPMAKER_U1);
  assert.deepEqual(card?.automatic_coupon, sku.promotion);
  const { assistantCardFrom } = await import('../worker/routes/support');
  const { priceFromCard } = await import('../worker/lib/publicApi/common');
  assert.equal(priceFromCard(detail.body.product).amount, 1599000);
  assert.match(assistantCardFrom('en', card, {}, 'U1').subtitle ?? '', /SNAPU1/);
  const feed = await (await get('/api/products/price-feed.csv')).text();
  assert.match(feed.split('\n').find(line => line.includes('snapmaker-u1')) ?? '', /1,599,000.*1,699,000.*SNAPU1/);
  const q = await w.call(w.guest, 'POST', '/api/products/snapmaker-u1/quote', item);
  assert.equal(q.body.quote.unit_subtotal_iqd, 1699000);
  assert.deepEqual(q.body.quote.automatic_coupon, sku.promotion);
  assert.equal((await w.addToCart(item)).status, 200);
  assert.equal((await w.cart()).body.items[0].automatic_coupon_candidate, true);
  const check = await w.call(w.buyer, 'POST', '/api/cart/coupon-check', { automatic: true });
  assert.equal(check.body.code, 'SNAPU1');
  assert.equal(check.body.merchandise_iqd, 100000);
  const quote = (await w.quote()).body.quote;
  assert.equal(quote.coupon.code, 'SNAPU1');
  assert.equal(quote.coupon.automatic, true);
  assert.equal(quote.coupon.discount_iqd, 100000);
  const explicit = await w.call(w.buyer, 'POST', '/api/orders/quote', { ...order, couponCode: 'snapu1' });
  assert.equal(explicit.body.quote.total_iqd, quote.total_iqd);
  w.raw.exec("UPDATE coupons SET active=0 WHERE id='snap'");
  assert.equal((await w.quote()).body.quote.total_iqd, quote.total_iqd + 100000);
  const refused = await w.call(w.buyer, 'POST', '/api/orders', { ...order, couponDiscountSeen: 100000,
    idempotencyKey: 'expired-auto-coupon', policyAcceptance: acceptedPolicies() });
  assert.equal(refused.status, 409, JSON.stringify(refused.body).slice(0, 150));
  assert.equal(w.raw.prepare('SELECT count(*) AS n FROM orders').get()?.n, 0);
  w.raw.exec("UPDATE coupons SET active=1 WHERE id='snap'");
  const placed = await w.placeOrder();
  assert.ok(placed.status < 300, JSON.stringify(placed.body).slice(0, 180));
  assert.equal(w.raw.prepare("SELECT count(*) AS n FROM coupon_redemptions WHERE coupon_id='snap' AND state='active'").get()?.n, 1);
  assert.equal(w.raw.prepare('SELECT coupon_discount_iqd FROM order_items').get()?.coupon_discount_iqd, 100000);
  const used = await w.call(w.buyer, 'POST', '/api/products/snapmaker-u1/quote', item);
  assert.equal(used.body.quote.automatic_coupon, undefined);
});

test('public auto coupon is limited to the selected printer, respects exclusions and yields to an explicit code', async () => {
  const { w, item, order, get } = await couponWorld();
  const preview = async () => (await w.call(w.guest, 'POST', '/api/products/snapmaker-u1/quote', item)).body.quote.automatic_coupon;
  for (const [field, value] of [['active', 0], ['ends_at', '2020-01-01'], ['starts_at', '2099-01-01'], ['assigned_user_id', 'u_buyer'],
    ['min_total_iqd', 2000000], ['tier_required', 'pro'], ['value', 90000], ['product_ids', '[]']] as const) {
    w.raw.exec('SAVEPOINT inactive');
    w.raw.prepare('UPDATE coupons SET ' + field + '=? WHERE id=\'snap\'').run(value);
    assert.equal(await preview(), undefined, field);
    w.raw.exec('ROLLBACK TO inactive; RELEASE inactive');
  }
  w.raw.exec("INSERT INTO coupons (id,code,kind,value) VALUES ('other','OTHER','fixed_iqd',5000)");
  assert.equal((await w.addToCart({ ...item, productId: PID, optionId: M1, optionValueIds: [M1] })).status, 200);
  assert.equal((await w.quote()).body.quote.coupon, null);
  assert.equal((await w.addToCart({ ...item, qty: 2 })).status, 200);
  const mixed = (await w.quote()).body.quote;
  assert.equal(mixed.coupon.discount_iqd, 100000);
  const manual = await w.call(w.buyer, 'POST', '/api/orders/quote', { ...order, couponCode: 'OTHER' });
  assert.equal(manual.body.quote.coupon.code, 'OTHER');
  assert.equal(manual.body.quote.total_iqd, mixed.total_iqd + 95000);
  w.raw.exec("UPDATE product_option_values SET stock=0 WHERE id='u1'");
  assert.ok(!(await (await get('/product/snapmaker-u1?v=o%3Au1')).text()).includes('SNAPU1'));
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
