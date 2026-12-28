/** Camera and assistant share the same image search and provider boundary. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asD1, json, post, stubApp } from './fixtures/app';
import { seedCatalogue } from './lib/bundles';
import { backfillSearchIndex } from '../worker/lib/search/store';
import { imageDayUsed, searchImageRoutes } from '../worker/routes/searchImage';
import { photoTransport } from '../worker/lib/search/photoCatalog';
import { candidateOf, fallbackPhotoPicks, photoOf, validateRead } from '../worker/lib/search/imageSearch';

const image = 'data:image/jpeg;base64,' + btoa(String.fromCharCode(255, 216, 255, 224, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 255, 217));
const photo = { is_product: true, kind: 'printer', brand: 'Bambu Lab', model: 'A1', colour: 'none', codes: [], queries: ['Bambu Lab A1'] };
const pick = { verdict: 'same', picks: [{ key: 'p1', confidence: 'high', option: '' }] };

async function shop(options: { indexed?: boolean; studio?: boolean; photos?: boolean; guests?: boolean; enabled?: boolean; daily?: number } = {}) {
  const raw = seedCatalogue();
  raw.exec(`
    UPDATE products SET name='Bambu Lab A1', category_id='cat_printers_fdm' WHERE id='p_printer';
    UPDATE products SET name='Belt for A1', sku='FAP035' WHERE id='p_nozzle';
    UPDATE products SET name='Secret A1', status='draft' WHERE id='p_pla';
  `);
  if (options.studio) raw.exec("INSERT OR REPLACE INTO creative_provider_settings (id, model) VALUES ('anthropic', 'studio-test-model')");
  const setting = raw.prepare('INSERT OR REPLACE INTO admin_settings (key,value) VALUES (?,?)');
  setting.run('supportAssistantAi', JSON.stringify({ enabled: true, photos: options.photos, guests: options.guests, model: 'test-model' }));
  setting.run('searchImageAi', JSON.stringify({ enabled: options.enabled, daily: options.daily }));
  const db = asD1(raw);
  if (options.indexed) assert.deepEqual((await backfillSearchIndex(db, { limit: 50 })).failed, []);
  const app = stubApp(db, null, (a) => a.route('/api/search', searchImageRoutes), {
    env: { ANTHROPIC_API_KEY: 'fake-camera-test-only-secret' },
  });
  const send = async (extra: Record<string, unknown> = {}, declared = true) => {
    const body = { image, ...extra };
    const headers: Record<string, string> = declared ? { 'content-length': String(new TextEncoder().encode(JSON.stringify(body)).length) } : {};
    return post(app, '/api/search/image', body, headers);
  };
  return { db, send, raw };
}

function provider(responses: unknown[]) {
  const sent: string[] = [];
  photoTransport.fetchImpl = async (_url, init) => {
    sent.push(String(init?.body));
    const reply = responses.shift();
    if (!reply) return new Response('', { status: 500 });
    return Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(reply) }] });
  };
  return sent;
}

test.afterEach(() => { delete photoTransport.fetchImpl; });

test('a shopping screenshot uses the owner-selected support model without Studio, resolves viewer cards even before indexing, and keeps the caption', async () => {
  const { db, send } = await shop();
  const sent = provider([photo, pick]);
  const result = await send({ caption: 'اريد نفس الطابعة' }, false);
  const body = await json(result);
  assert.equal(result.status, 200, JSON.stringify(body));
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.equal(body.products[0]?.id, 'p_printer');
  assert.equal(body.products[0]?.display_price_iqd, 400000);
  assert.equal(body.verdict, 'same');
  assert.equal(sent.length, 2);
  assert.equal(JSON.parse(sent[0]).model, 'test-model');
  assert.match(sent[0], /اريد نفس الطابعة/);
  assert.match(sent[0], /shopping screenshot/);
  assert.doesNotMatch(sent[1], /Secret A1/);
  assert.equal(await imageDayUsed(db), 1);
});

test('an exact printed part number wins without another provider call', async () => {
  const { send } = await shop({ indexed: true, studio: true });
  const sent = provider([{ ...photo, codes: ['FAP035'], kind: 'belt', model: '', queries: ['A1 belt'] }]);
  const result = await send();
  const body = await json(result);
  assert.equal(result.status, 200, JSON.stringify(body));
  assert.equal(body.via, 'code');
  assert.equal(body.products[0]?.id, 'p_nozzle');
  assert.equal(body.confidence.p_nozzle, 'high');
  assert.equal(sent.length, 1);
  assert.equal(JSON.parse(sent[0]).model, 'studio-test-model');
});

async function lampShop() {
  const { db, raw, send } = await shop();
  raw.exec(`
    UPDATE products SET name='LED Lamp Kit', sku=NULL, options='[{"id":"ov_kit","name_en":"Flame ZH019"},{"id":"ov_lamp","name_en":"Lamp KS020"}]' WHERE id='p_nozzle';
    INSERT INTO product_option_groups (id, product_id, name_en) VALUES ('g_kit','p_nozzle','Model');
    INSERT INTO product_option_values (id, product_id, group_id, name_en) VALUES
      ('ov_kit','p_nozzle','g_kit','Flame ZH019'),
      ('ov_lamp','p_nozzle','g_kit','Lamp KS020');
  `);
  assert.deepEqual((await backfillSearchIndex(db, { limit: 50 })).failed, []);
  return send;
}

test('a confirmed on-device label opens the exact visible option without the provider', async () => {
  const send = await lampShop();
  const sent = provider([]);
  const found = await json(await send({ photoCode: 'ZH019' }));
  assert.equal(sent.length, 0);
  assert.equal(found.via, 'code');
  assert.equal(found.query, 'ZH019');
  assert.deepEqual(found.matched.p_nozzle.option_value_ids, ['ov_kit']);
  assert.deepEqual(found.products.map((p: {id: string}) => p.id), ['p_nozzle']);
  const off = await shop({ enabled: false });
  assert.equal((await off.send({ photoCode: 'ZH019' })).status, 409);
});

test('a rejected provider key leaves a code miss useful, but never exposes credentials or an unchecked client value', async () => {
  const send = await lampShop();
  photoTransport.fetchImpl = async () => new Response('private detail', { status: 401 });
  const miss = await json(await send({ photoCode: 'ZS024' }));
  assert.equal(miss.verdict, 'none');
  assert.deepEqual(miss.products, []);
  assert.equal(miss.query, 'ZS024');
  for (const photoCode of ['ZH019 injected', {}, '0001112223334', 'https://example.org/private']) {
    const result = await send({ photoCode });
    assert.equal(result.status, 409);
    assert.doesNotMatch(await result.text(), /private|KEY_REJECTED|ZH019/);
  }
});

test('a gallery file only identifies its visible product, never a draft or a hidden image', async () => {
  const { raw, send } = await shop();
  const hash = '7'.repeat(64);
  const url = '/files/products/import/gallery/' + hash + '.webp';
  raw.prepare("UPDATE products SET images=? WHERE id='p_printer'").run(JSON.stringify([url]));
  raw.prepare("INSERT INTO product_images(id,product_id,url,r2_key,content_type,is_primary) VALUES ('g1','p_printer',?,?,'image/webp',1)")
    .run(url, url.slice('/files/'.length));
  const sent = provider([]);
  const found = await json(await send({ photoCode: 'gallery:' + hash }));
  assert.deepEqual(found.products?.map((p: {id: string}) => p.id), ['p_printer']);
  assert.equal(sent.length, 0);
  raw.exec("UPDATE products SET status='draft' WHERE id='p_printer'");
  assert.equal((await send({ photoCode: 'gallery:' + hash })).status, 502);
  raw.exec(`UPDATE products SET status='active', images='[]' WHERE id='p_printer';
    UPDATE product_images SET r2_key='', content_type='', is_primary=0 WHERE id='g1'`);
  assert.equal((await send({ photoCode: 'gallery:' + hash })).status, 502);
});

test('a screenshot opens the numbered option and the follow-on search keeps the code, even when read as a model', async () => {
  const send = await lampShop();
  for (const codes of [['ZH019'], []]) {
    const sent = provider([{ ...photo, codes, is_product: !!codes.length, kind: 'lamp', model: 'ZH019', queries: ['LED lamp kit'] }]);
    const result = await send();
    const body = await json(result);
    assert.equal(result.status, 200, JSON.stringify(body));
    assert.equal(body.via, 'code');
    assert.equal(body.query, 'ZH019');
    assert.deepEqual(body.matched.p_nozzle.option_value_ids, ['ov_kit']);
    assert.equal(sent.length, 1);
  }
});

test('a second printed barcode still requires a visual pick and keeps the confirmed kit option', async () => {
  const send = await lampShop();
  const barcode = '1234567890128';
  for (const read of [{ codes: [barcode, 'ＫＳ０２０'], model: '' }, { codes: [barcode], model: 'KS 020' }]) {
    const sent = provider([{ ...photo, ...read, kind: 'lamp', queries: ['LED lamp kit'] }, pick]);
    const body = await json(await send());
    assert.equal(sent.length, 2);
    assert.equal(body.via, 'photo');
    assert.equal(body.products[0]?.id, 'p_nozzle');
    assert.equal(body.query, 'KS020');
    assert.deepEqual(body.matched.p_nozzle.option_value_ids, ['ov_lamp']);
  }
});

test('conflicting option codes do not preselect either option, even if the model guesses', async () => {
  const send = await lampShop();
  const read = { ...photo, codes: ['ZH019', 'KS020'], model: '', kind: 'lamp', queries: ['LED lamp kit'] };
  const sent = provider([read, { verdict: 'same', picks: [{ key: 'p1', confidence: 'high', option: 'o1' }] }]);
  const body = await json(await send());
  assert.equal(sent.length, 2);
  assert.equal(body.products[0]?.id, 'p_nozzle');
  assert.deepEqual(body.matched, {});
  provider([read, { verdict: 'none', picks: [] }]);
  const rejected = await json(await send());
  assert.deepEqual(rejected.products, []);
  assert.deepEqual(rejected.matched, {});
});

test('a second provider failure still suggests the recognized printer, never its belt or a hidden listing', async () => {
  const { send } = await shop({ indexed: true });
  const sent = provider([photo]);
  const result = await send();
  const body = await json(result);
  assert.equal(result.status, 200, JSON.stringify(body));
  assert.equal(sent.length, 2);
  assert.doesNotMatch(sent[1], /Secret A1/);
  assert.equal(body.verdict, 'similar');
  assert.deepEqual(body.confidence, { p_printer: 'low' });
  assert.equal(body.products.length, 1);
});

test('a valid negative pick is not replaced with text suggestions', async () => {
  const { send } = await shop({ indexed: true });
  provider([photo, { verdict: 'none', picks: [] }]);
  const result = await send();
  const body = await json(result);
  assert.equal(body.verdict, 'none');
  assert.deepEqual(body.products, []);
});

test('translation uses one photo slot and the same daily cap as search', async () => {
  const { db, send } = await shop({ daily: 1 });
  const sent = provider([{ translation: 'طابعة A1' }]);
  const translated = await send({ mode: 'translate', lang: 'ar' });
  assert.deepEqual(await json(translated), { success: true, translation: 'طابعة A1' });
  assert.equal((await send()).status, 429);
  assert.equal(await imageDayUsed(db), 1);
  assert.equal(sent.length, 1);
});

test('the owner photo switch, model permission and budget gate every upload', async () => {
  const sent = provider([]);
  for (const options of [{ enabled: false, studio: true }, { photos: false }, { guests: false }, { daily: 0 }]) {
    const { db, send } = await shop(options);
    assert.equal((await send()).status, options.daily === 0 ? 429 : 409);
    assert.equal(await imageDayUsed(db), 0);
  }
  assert.equal(sent.length, 0);
});

test('an oversized stream is refused without a declared content length or a model call', async () => {
  const { db, send } = await shop();
  const sent = provider([]);
  const result = await send({ image: 'x'.repeat(2_004_097) }, false);
  assert.equal(result.status, 413);
  assert.equal(sent.length, 0);
  assert.equal(await imageDayUsed(db), 0);
});

test('ambiguous names and malformed base64 never create exact picks', () => {
  const read = validateRead(photo)!;
  const list = ['Belt for A1', 'A10', 'Bambu Lab A1'].map((name, i) => candidateOf(i, { id: String(i), name }));
  assert.deepEqual(fallbackPhotoPicks(read, list).picks.map((p) => p.product_id), ['2']);
  assert.equal(photoOf(image.replace('base64,', 'base64,*')), null);
  assert.equal(photoOf(image.slice(0, -1)), null);
  assert.equal(validateRead({ ...photo, colour: 'constructor' })?.colour, null);
  assert.deepEqual(validateRead({ ...photo, codes: ['١٢٣٤٥٦'] })?.codes, ['١٢٣٤٥٦']);
});
