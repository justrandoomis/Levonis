import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asD1, freshDb, json, post, stubApp } from './fixtures/app';
import { supportRoutes } from '../worker/routes/support';
import { backfillSearchIndex } from '../worker/lib/search/store';

async function assistant(extraLights = 0) {
  const raw = freshDb();
  const insert = raw.prepare(`INSERT INTO products
    (id,slug,name,name_ar,name_ku,price_iqd,status,stock,options,colors,selling_type,sale_types,preorder_transports,images,inventory_mode,ops_policy)
    VALUES (?,?,?,?,'',20000,?,5,?,'[]','direct_sale','["direct_sale"]','[]','[]','BASE','{}')`);
  const options = [
    { id: 'ov-zs', name_en: 'LED Lamp Kit (ZS024)', active: true },
    { id: 'ov-zh', name_en: 'Lighting Kit ZH019', active: true },
    { id: 'ov-ks', name_en: 'Maker’s Kit KS020', active: true },
    { id: 'ov-remote', name_en: 'Remote included - ZL039', active: true },
    { id: 'ov-only', name_en: 'Vehicle only - ZL039-1', active: true },
    ...['MH001','HK001','HK002','HK003','HK004','HK005','ZH068','ZH191'].map((code) => ({
      id: 'ov-' + code, name_en: 'Design Lamp - ' + code, active: true,
    })),
  ];
  insert.run('p_light', 'lamp-kit', 'Bambu LED Lamp Kit', 'مصباح بامبو', 'active', JSON.stringify(options));
  insert.run('p_hidden', 'lamp-old', 'Old lamp', 'مصباح', 'draft', JSON.stringify([{ id: 'ov-old', name_en: 'ZS999' }]));
  insert.run('p_pla', 'pla', 'PLA', 'فلامنت', 'active', '[]');
  if (extraLights) {
    insert.run('p_else', 'another-lamp', 'Other LED Lamp', 'مصباح', 'active', '[]');
    insert.run('p_blue', 'blue', 'Bambu Light Blue PLA', 'فلامنت بامبو', 'active', '[]');
    for (let i = 0; i < extraLights; i++) {
      insert.run('p_light' + i, 'lamp-kit-' + i, 'Bambu LED Lamp Kit ' + i, '', 'active', '[]');
    }
  }
  raw.prepare("INSERT INTO product_option_groups (id,product_id,name_en,sort,active) VALUES ('g_light','p_light','Model',0,1)").run();
  for (const [i, option] of options.entries()) {
    raw.prepare(`INSERT INTO product_option_values (id,product_id,group_id,name_en,name_ar,sort,active,stock,regular_price_iqd)
         VALUES (?, 'p_light','g_light',?,?,?,1,3,20000)`).run(option.id, option.name_en, option.name_en, i);
  }
  const db = asD1(raw);
  assert.deepEqual((await backfillSearchIndex(db, { limit: 50 })).failed, []);
  const app = stubApp(db, null, (a) => a.route('/api/support', supportRoutes));
  return async (text: string, context?: unknown, choice?: { intent: string; params: unknown }) =>
    (await json(await post(app, '/api/support/assistant', { locale: 'ar', text, context, ...choice }))).reply;
}

test('Bambu part codes open their own option in a typed question, a shared URL and a follow-up', async () => {
  const ask = await assistant();
  for (const [text, id] of [
    ['https://www.levonis-iq.com/product/lamp-kit?v=o%3Aov-zh', 'ov-zh'],
    ['Ks020', 'ov-ks'], ['عدكم ks-٠٢٠؟', 'ov-ks'],
    ['ZL039', 'ov-remote'], ['عدكم ZL039 - ١؟', 'ov-only'],
    ['https://vendor.example/products/ZL039-1', 'ov-only'],
    ['https://vendor.example/products?title=Lamp+ZL039-1', 'ov-only'],
    ['ZS024', 'ov-zs'], ['اريد B-ZS024', 'ov-zs'], ['مصباح:ZH019', 'ov-zh'], ['اكو عندكم كود zs-٠٢٤ ؟', 'ov-zs'], ['اريد مصباح zh 019', 'ov-zh'],
    ['شكد سعر ZH019', 'ov-zh'], ['https://vendor.example/product?sku=ZS024', 'ov-zs'],
    ['https://levonis-iq.com/product/lamp-kit?sku=ZH019', 'ov-zh'],
    ['احتاج ZS024 من هذا https://levonis-iq.com/product/lamp-kit', 'ov-zs'],
  ]) {
    const reply = await ask(text);
    assert.deepEqual(reply.context?.shown, ['p_light'], text);
    const expected = '/product/lamp-kit?v=o%3A' + id;
    assert.equal(reply.cards[0].link.to, expected, text);
    const price = await ask('بكم؟', reply.context);
    assert.equal(price.cards[0].link.to, expected, text);
  }
  assert.equal((await ask('https://levonis-iq.com/product/lamp-kit?v=o%3Aforeign')).cards[0].link.to, '/product/lamp-kit');
  assert.equal((await ask('اريد ZS999')).cards, undefined);
  assert.equal((await ask('اريد ZL039-2')).cards, undefined);
});

test('Iraqi catalogue requests keep the Bambu qualifier and show real model options, then a specific code', async () => {
  const ask = await assistant();
  for (const text of ['أعطني كل أضويه بامبو', 'أضويه بامبو شنو عندهم', 'انطيني كل اضوية بامبو', 'شوّفلي أضواء بامبو']) {
    const reply = await ask(text);
    assert.deepEqual(reply.context?.shown, ['p_light'], text + ' — ' + reply.text);
    assert.match(reply.cards[0].fields[0].value, /ZS024.*ZH019.*KS020.*ZH191/);
    assert.match(reply.cards[0].fields[0].value, /ZL039 · ZL039-1/);
    assert.doesNotMatch(reply.text, /أخرى|المواصفات/);
    const model = await ask('Ks020', reply.context);
    assert.equal(model.cards[0].link.to, '/product/lamp-kit?v=o%3Aov-ks');
    assert.match(model.cards[0].fields[0].value, /KS020/);
    assert.doesNotMatch(model.cards[0].fields[0].value, /ZS024|ZH019/);
  }
  for (const text of ['أعطني كل PLA', 'شوفلي PLA', 'PLA شنو عندهم']) {
    assert.deepEqual((await ask(text)).context?.shown, ['p_pla'], text);
  }
  const missed = await ask('أريد أضوية ماركة غامضة');
  assert.match(missed.text, /خيارات إضاءة أخرى/);
  assert.deepEqual(missed.context?.shown, ['p_light']);
  const unknown = await ask('Ks998');
  assert.match(unknown.text, /KS998.*صورة.*رابط/);
  assert.equal(unknown.cards, undefined);
  assert.match((await ask('انطيني كل عدسات المريخ')).text, /صورة.*رابط/);
});

test('more results by tap or text are the next Bambu lights, never another brand or a pale filament', async () => {
  const ask = await assistant(8);
  const first = await ask('أعطني كل أضويه بامبو');
  assert.equal(first.cards?.length, 6, JSON.stringify(first));
  assert.match(first.links[0].to, /^\/products\?search=/);
  assert.equal(first.choices[0].params.step, 'more_catalog');
  for (const line of ['', 'اكو غيرها؟', 'عرض المزيد', 'شنو بعد؟']) {
    const more = await ask(line, first.context, line ? undefined : first.choices[0]);
    assert.equal(more.cards?.length, 3, line + ' ' + JSON.stringify(more));
    const all = [...first.context.shown, ...more.context.shown];
    assert.equal(new Set(all).size, 9);
    assert.ok(all.every((id) => id.startsWith('p_light')));
    assert.match((await ask('كمل', more.context)).text, /لا توجد نتائج أخرى/);
  }
});

test('Iraqi lamp requests search lighting while an actual nozzle clog still starts printer support', async () => {
  const ask = await assistant();
  for (const text of ['لمبه', 'عدكم مصباح؟', 'اريد كلوب', 'بكم الكلوب', 'كلوب']) {
    const reply = await ask(text);
    assert.deepEqual(reply.context?.shown, ['p_light'], text);
    assert.equal(reply.cards[0].link.to, '/product/lamp-kit', text);
  }
  assert.equal((await ask('اي ون بيها كلوب')).intent, 'printer_problem');
  assert.equal((await ask('كلوب', { v: 1, triage: { stage: 'symptom' }, printer: { model: 'A1' } })).intent, 'printer_problem');
});
