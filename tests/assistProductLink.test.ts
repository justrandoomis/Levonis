import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asD1, freshDb, json, post, stubApp } from './fixtures/app';
import { supportRoutes } from '../worker/routes/support';

function assistant() {
  const raw = freshDb();
  const insert = raw.prepare(`INSERT INTO products
    (id,slug,name,name_ar,name_ku,price_iqd,status,stock,options,colors,selling_type,sale_types,preorder_transports,images,inventory_mode,ops_policy)
    VALUES (?,?,?,?,'',1400000,?,5,'[]','[]','direct_sale','["direct_sale"]','[]','[]','BASE','{}')`);
  insert.run('p_a1c', 'a1-combo', 'A1 Combo', 'A1 Combo', 'active');
  insert.run('p_p1s', 'machine-2026', 'P1S', 'P1S', 'active');
  insert.run('p_hidden', 'hidden-a1-combo', 'A1 Combo Special', 'A1 Combo Special', 'draft');
  const app = stubApp(asD1(raw), null, (a) => a.route('/api/support', supportRoutes));
  return async (text: string, extra = {}) =>
    (await json(await post(app, '/api/support/assistant', { locale: 'ar', text, ...extra }))).reply;
}

test('a pasted shopping link searches the shop, remembers returned IDs and leaves tapped chips alone', async () => {
  const ask = assistant();
  for (const text of [
    'اريد نفس هذا عندكم https://shop.example/products/bambu-lab-a1-combo-3d-printer?ref=abc؟',
    'shop.example/A1%20Combo/dp/B012345678',
    'https://example.com/search?q=A1+Combo',
    'https://shop.example/item/123456789?title=A1%20Combo&utm_source=' + 'x'.repeat(540),
    'عندكم A1 Combo مثل هذا؟ https://example.com/detail/12345',
    'https://shop.example/products/bambu-lab-a1-combo-multi-color-high-speed-3d-printer',
    'https://shop.example/products/a1-combo?ref=' + 'z'.repeat(2050),
  ]) {
    const reply = await ask(text);
    assert.equal(reply.intent, 'product_search', text);
    assert.deepEqual(reply.context?.shown, ['p_a1c'], text);
    assert.equal(reply.cards[0].link.to, '/product/a1-combo');
    assert.equal(reply.cards[0].price_iqd, 1_400_000);
    assert.doesNotMatch(JSON.stringify(reply), /example\.com|shop\.example|p_hidden/);
  }
  const tapped = await ask('https://shop.example/products/a1-combo', { intent: 'greeting' });
  assert.equal(tapped.intent, 'greeting');
});

test('local product links resolve the actual slug and preserve the public listing boundary', async () => {
  const ask = assistant();
  const reply = await ask('www.levonis-iq.com/product/machine-2026?utm_source=user');
  assert.equal(reply.cards[0].product_id, 'p_p1s');
  const stale = await ask('https://levonis-iq.com/product/hidden-a1-combo');
  assert.equal(stale.cards, undefined);
  assert.doesNotMatch(JSON.stringify(stale), /p_hidden|Special/);
});

test('an opaque marketplace link uses only the page title as a search hint and never remote prices or pictures', async (t) => {
  const ask = assistant();
  const seen: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    seen.push(String(url));
    return new Response('<meta property="og:title" content="Bambu Lab A1 Combo 3D Printer"><meta property="og:image" content="https://example.com/track.png"><title>USD 999</title>', { headers: { 'content-type': 'text/html' } });
  });
  const reply = await ask('هذا متوفر؟ https://item.taobao.com/item.htm?id=123456&token=secret');
  assert.equal(reply.cards[0].product_id, 'p_a1c');
  assert.equal(reply.cards[0].price_iqd, 1_400_000);
  assert.deepEqual(seen, ['https://item.taobao.com/item.htm?id=123456']);
  assert.doesNotMatch(JSON.stringify(reply), /secret|example\.com|USD/);
});

test('a short Taobao share can redirect to the product page, while the sharing token remains private', async (t) => {
  const ask = assistant();
  const seen: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    seen.push(String(url));
    if (seen.length === 1) return new Response(null, { status: 302, headers: { Location: 'https://item.taobao.com/item.htm?id=1234' } });
    return new Response('<title>拓竹Bambu Lab A1 Combo多色3D打印机</title>', { headers: { 'content-type': 'text/html' } });
  });
  const reply = await ask('عدكم نفسه؟ https://e.tb.cn/h.sH0rtRef?tk=private');
  assert.deepEqual(reply.context?.shown, ['p_a1c']);
  assert.deepEqual(seen, ['https://e.tb.cn/h.sH0rtRef', 'https://item.taobao.com/item.htm?id=1234']);
});

test('unreadable links ask for the name or photo, with no unrestricted or cross-host request', async (t) => {
  const ask = assistant();
  const seen: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    seen.push(String(url));
    return new Response(null, { status: 302, headers: { Location: 'https://offsite.example/checkout' } });
  });
  for (const url of [
    'https://example.com/item/12345', 'https://item.taobao.com.evil.example/item.htm?id=12345',
    'https://127.0.0.1/product/a1-combo', 'https://item.taobao.com:9000/item.htm?id=12345',
    'https://user:secret@item.taobao.com/item.htm?id=12345', 'https://item.taobao.com/item.htm?id=12345',
  ]) {
    const reply = await ask(url);
    assert.match(reply.text, /صورة/, url);
    assert.equal(reply.cards, undefined, url);
  }
  assert.deepEqual(seen, ['https://item.taobao.com/item.htm?id=12345']);
});
