import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createHash } from 'node:crypto';
import { freshDb } from './fixtures/app';
import { SqliteD1 } from './fixtures/d1';
import type { Env } from '../worker/lib/types';
import { matches } from '../worker/lib/visual/indexing/catalog';
import { engine } from '../worker/lib/visual/indexing/engine';
import { activate, buildIndex, control, dryRun, inspect, manifest, runIndexTick, start, step, stepReport } from '../worker/lib/visual/indexing/jobs';
import { indexSearch } from '../worker/lib/visual/indexing/search';

const webp = 'image/webp';
const hash = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

test('the Worker refuses redirects and enforces the service origin and kill switch', async t => {
  const env = {
    R2_PRIVATE: {}, VISUAL_URL:'http://127.0.0.1:8101', VISUAL_TOKEN:'local-only', VISUAL_ENABLED:'1',
  } as unknown as Env;
  const original = globalThis.fetch;
  let requests = 0;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = (async (input: string, init: RequestInit) => {
    requests++;
    assert.equal(init.redirect,'manual');
    assert.equal(input,'http://127.0.0.1:8101/v1/search/local');
    return Response.redirect('https://untrusted.invalid/',307);
  }) as typeof fetch;
  await assert.rejects(engine(env,'/v1/search/local',new Uint8Array([1]),webp),/engine_unavailable/);
  await assert.rejects(engine({...env,VISUAL_URL:'http://untrusted.invalid'},'/ready'),/invalid_engine_origin/);
  await assert.rejects(engine({...env,VISUAL_ENABLED:'0'},'/ready'),/index_not_ready/);
  assert.equal(requests,1);
});

// No customer input goes through /features. These bytes exercise transport,
// orchestration and authorization only. Pixel matching runs in the CPU suite.
function setup(t: TestContext) {
  const raw = freshDb();
  const db = new SqliteD1(raw) as unknown as D1Database;
  const counts = { heads: 0, photos: 0, features: 0, loads: 0, writes: 0, queries: 0, probes: 0, chunks: 0 };
  const sources = new Map<string, Uint8Array>();
  const blobs = new Map<string, Uint8Array>();
  const bucket = (store: Map<string, Uint8Array>) => {
    const read = (key: string) => {
      const value = store.get(key);
      return value && { size: value.length, etag: hash(value), arrayBuffer: async () => value.buffer };
    };
    return {
      head(key: string) { counts.heads++; return read(key); },
      get(key: string) {
        if (store === blobs) counts.loads++;
        else counts.photos++;
        return read(key);
      },
      put(key: string, value: Uint8Array) {
        assert.equal(store, blobs);
        counts.writes++;
        store.set(key, value);
      },
    };
  };
  const env = {
    DB: db, R2_PRIVATE: bucket(blobs), R2_PUBLIC: bucket(sources),
    VISUAL_URL: 'http://127.0.0.1:8123', VISUAL_ENABLED: '1', VISUAL_TOKEN: 'test-only',
  } as unknown as Env;
  const versions = new Map<string, Set<string>>();
  const staging = new Map<string, Set<string>>();
  const state = { failure: false, processing: 'cv1', allowOld: false, failUpload: false,
    beforeUpload: undefined as (() => Promise<void>) | undefined };
  const saved = globalThis.fetch;
  t.after(() => { globalThis.fetch = saved; raw.close(); });
  globalThis.fetch = (async (path: string, init: RequestInit) => {
    const url = new URL(path);
    assert.equal(url.origin, 'http://127.0.0.1:8123');
    assert.equal(init.redirect, 'manual');
    assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer test-only');
    if (url.pathname === '/ready') {
      counts.probes++;
      return Response.json({
        ready: true, processing: state.processing, settings: { pixels: 100 },
        compatible: state.allowOld ? [{processing:'cv1', settings:{pixels:100}}] : [],
        versions: [...versions].map(([version, set]) => ({version, count: set.size})),
      });
    }
    if (url.pathname === '/v1/features') {
      counts.features++;
      if (state.failure) return new Response('', { status: 503 });
      return new Response(new Uint8Array([2,4,6]));
    }
    const version = url.pathname.split('/').pop()!;
    if (url.pathname.startsWith('/v1/index/')) {
      const data = JSON.parse(String(init.body));
      counts.chunks++;
      await state.beforeUpload?.();
      if (state.failUpload) return new Response('', {status:503});
      if (!data.reset && !staging.has(version)) return new Response('', {status:409});
      assert.ok(data.entries.filter((entry: {data?: string}) => entry.data).length <= 24);
      const set = staging.get(version) ?? new Set<string>();
      for (const entry of data.entries) {
        if (entry.data === undefined) assert.ok(versions.get(data.base)?.has(entry.id));
        else assert.equal(entry.data, 'AgQG');
        set.add(entry.id);
      }
      staging.clear();
      if (data.final) {
        assert.equal(set.size, data.total);
        versions.set(version, set);
      } else staging.set(version, set);
      return Response.json({ version, count: set.size, ready: data.final });
    }
    assert.equal(url.pathname, '/v1/search/' + version);
    counts.queries++;
    if (!versions.has(version)) return new Response('', {status: 409});
    const id = hash(init.body as Uint8Array);
    return Response.json({ status: 'match', candidates: [{id,score:0.95}] });
  }) as typeof fetch;
  raw.exec("INSERT INTO products (id,slug,name) VALUES ('a','a','p'),('b','b','q')");
  const add = (id: string, n: number, product = 'a', variant: string | null = null) => {
    const key = 'products/' + id + '.webp';
    sources.set(key, new Uint8Array([n]));
    raw.prepare('INSERT INTO product_images(id,product_id,url,r2_key,variant_id) VALUES(?,?,?,?,?)')
      .run(id,product,'/files/'+key,key,variant);
  };
  const lookup = (n: number) => indexSearch(env, new Uint8Array([n]), webp);
  return { env, db, raw, state, counts, sources, blobs, versions, staging, add, lookup };
}

test('only eligible images, multiview and all selectors, shared images stay ambiguous, bounded live recheck', async t => {
  const { env, raw, db, sources, counts, add, lookup } = setup(t);
  raw.exec(`
    INSERT INTO product_variants(id,product_id,combo_key) VALUES('v','a','foo');
    INSERT INTO product_option_groups(id,product_id,name_en) VALUES('g','a','group');
    INSERT INTO product_option_values(id,product_id,group_id,name_en,image) VALUES('o','a','g','option','/files/products/side.webp');
    INSERT INTO product_colors(id,product_id,name_en,hex,image) VALUES('c','a','test','#000000','/files/products/color.webp');
    INSERT INTO product_images(id,product_id,url,r2_key) VALUES('bad','a','https://external.test/unsafe.webp','products/unsafe.webp');
    INSERT INTO product_images(id,product_id,url,r2_key) VALUES('private','b','/files/orders/secret.webp','orders/secret.webp');
    UPDATE products SET images='["/files/products/stale.webp"]' WHERE id='a';
    UPDATE products SET light_image='/files/products/light.webp' WHERE id='a';
  `);
  sources.set('products/side.webp', new Uint8Array([3]));
  sources.set('products/color.webp', new Uint8Array([4]));
  sources.set('products/light.webp', new Uint8Array([5]));
  add('hero', 1);
  add('same', 1, 'b');
  add('angle', 2, 'a', 'v');
  add('duplicate', 2, 'a', 'v');
  assert.equal((await dryRun(db))?.photos, 7);
  assert.equal(counts.heads, 0);
  await assert.rejects(lookup(2), /index_not_ready/);
  const version = await buildIndex(env);
  assert.equal(counts.features, 5);
  assert.equal(counts.writes, 5);
  assert.equal(counts.loads, 5);
  const readPlan = raw.prepare('EXPLAIN QUERY PLAN ' + matches).all(version,'[]').map(x => x.detail).join('\n');
  assert.match(readPlan, /SEARCH i USING INDEX visual_candidates \(version=\? AND digest=\?\)/);
  assert.match(readPlan, /SEARCH p USING INTEGER PRIMARY KEY/);
  assert.doesNotMatch(readPlan, /idx_products_status/);
  const shared = await lookup(1);
  assert.equal(shared.status,'similar');
  assert.deepEqual(shared.hits.map(hit => hit.product_id), ['a','b']);
  assert.ok(shared.hits.every(hit => hit.shared && !hit.variant_id));
  assert.equal((await lookup(2)).hits[0].variant_id,'v');
  assert.equal((await lookup(3)).hits[0].option_value_id,'o');
  assert.equal((await lookup(4)).hits[0].color_id,'c');
  assert.equal((await lookup(5)).hits[0].image_id,'light');
  assert.equal((await lookup(42)).status,'none');
  raw.exec("UPDATE products SET price_iqd=12345,stock=0 WHERE id='a'");
  assert.equal((await control(db)).dirty,0);
  assert.equal((await lookup(2)).hits[0].product_id,'a');
  raw.exec("UPDATE product_variants SET active=0 WHERE id='v'");
  assert.equal((await lookup(2)).status,'none');
  raw.exec("UPDATE products SET status='hidden' WHERE id='a'");
  assert.deepEqual((await lookup(1)).hits.map(h => h.product_id),['b']);
  raw.exec("DELETE FROM products WHERE id='b'");
  assert.deepEqual((await lookup(1)).hits,[]);
  assert.equal(counts.loads, 5);
  assert.equal(counts.writes, 5);
});

test('interrupted build, stale job fencing, content reuse, cold restore, explicit rollback and no stale mappings', async t => {
  const { env, db, raw, counts, versions, state, add, lookup, sources } = setup(t);
  add('lead', 1);
  const a = await buildIndex(env);
  add('new', 2);
  const b = await start(env);
  assert.equal((await stepReport(db,b)).remaining, 2);
  state.failure = true;
  await assert.rejects(step(env,b), /engine_unavailable/);
  assert.equal((await control(db)).active, a);
  assert.equal((await lookup(2)).hits.length, 0);
  state.failure = false;
  assert.equal(await step(env,b), false);
  assert.equal(await step(env,b), true);
  add('last', 3);
  await assert.rejects(activate(env,b), /superseded_or_stale/);
  const c = await start(env);
  await assert.rejects(step(env,b), /busy_or_superseded/);
  await assert.rejects(activate(env,c), /index_not_ready/);
  while (!(await step(env,c))) { /* resume */ }
  await activate(env,c);
  assert.equal((await control(db)).active,c);
  assert.equal((await control(db)).previous,a);
  assert.equal(counts.features,4); // one failed request, three unique files
  versions.clear();
  assert.equal((await lookup(2)).hits.length,1);
  await activate(env,a,true);
  assert.equal((await control(db)).active,a);
  assert.equal((await control(db)).paused,1);
  raw.exec("DELETE FROM product_images WHERE id='lead'");
  await runIndexTick(env);
  assert.equal((await control(db)).active,a);
  assert.equal((await lookup(1)).hits.length,0);
  sources.set('products/new.webp',new Uint8Array([9]));
  await buildIndex(env);
  assert.equal((await lookup(2)).hits.length,0);
  assert.equal((await lookup(9)).hits.length,1);
  assert.equal((await control(db)).paused,0);
});

test('one cold writer, no query replay during partial loads, bounded cron and safe interrupted transfer', async t => {
  const { env, db, state, counts, versions, staging, add, lookup } = setup(t);
  for (let i=0;i<105;i++) add('photo'+i,i);
  const id = await buildIndex(env);
  versions.clear();
  const baseline = {...counts};
  let release!: () => void;
  const parked = new Promise<void>(resolve => { release = resolve; });
  const waiting = new Promise<void>(resolve => {
    state.beforeUpload = async () => { resolve(); await parked; };
  });
  const customer = assert.rejects(lookup(2), /index_not_ready/);
  await waiting;
  try {
    await assert.rejects(lookup(3), /index_not_ready/);
    await runIndexTick(env);
    assert.equal(counts.queries - baseline.queries, 1);
    assert.equal(counts.loads - baseline.loads, 24);
    assert.equal(counts.chunks - baseline.chunks, 1);
  } finally {
    release();
  }
  await customer;
  state.beforeUpload = undefined;
  assert.equal((await manifest(db,id)).loaded,24);
  state.failUpload = true;
  await assert.rejects(lookup(2), /engine_unavailable/);
  assert.equal((await manifest(db,id)).loaded,24);
  state.failUpload = false;
  staging.clear(); // CPU restart invalidated its staging buffer
  await assert.rejects(lookup(2),/index_not_ready/);
  assert.equal((await manifest(db,id)).loaded,0);
  assert.equal(counts.queries - baseline.queries,1);
  const before = {...counts};
  await runIndexTick(env);
  assert.equal(counts.loads - before.loads,96);
  assert.equal(counts.chunks - before.chunks,4);
  assert.equal((await manifest(db,id)).loaded,96);
  await runIndexTick(env);
  assert.equal(counts.loads - before.loads,105);
  assert.equal((await manifest(db,id)).loaded,0);
  assert.equal((await lookup(2)).hits[0].product_id,'a');
  assert.equal(counts.photos,baseline.photos);
  assert.equal(counts.writes,baseline.writes);
});

test('processing upgrades require a new build, old formats must be explicitly compatible, private warming is opt-in', async t => {
  const {env, db, state, counts, versions, add, lookup} = setup(t);
  add('v1-photo',1);
  const v1 = await buildIndex(env);
  state.processing = 'cv2';
  versions.clear();
  const loads = counts.loads;
  await assert.rejects(lookup(1),/index_not_ready/);
  assert.equal(counts.loads,loads);
  for (let i=0;i<3;i++) await runIndexTick(env);
  const after = await control(db);
  assert.notEqual(after.active,v1);
  assert.equal(after.previous,v1);
  assert.equal(counts.features,2);
  await assert.rejects(activate(env,v1,true),/processing_changed/);
  state.allowOld = true;
  await activate(env,v1,true);
  assert.equal((await control(db)).paused,1);
  versions.clear();
  const probes = counts.probes;
  env.VISUAL_CPU = { fetch: async (req:Request) => {
    const path = new URL(req.url).pathname;
    return fetch('http://127.0.0.1:8123'+path, {
      method:req.method, headers:req.headers, redirect:req.redirect,
      body:req.method==='GET' ? undefined : await req.text(),
    });
  } } as unknown as Fetcher;
  env.VISUAL_URL = undefined;
  await runIndexTick(env);
  assert.equal(counts.probes,probes);
  env.VISUAL_KEEP_WARM = '1';
  await runIndexTick(env);
  assert.ok(versions.has(v1));
  assert.equal((await control(db)).paused,1);
});

test('imports, legacy mirror and periodic repair skip unchanged source bytes and reuse resident descriptors', async t => {
  const { db, env, raw, sources, counts, add, lookup } = setup(t);
  raw.exec(`UPDATE products SET images='["/files/products/old.webp",{"id":"m","key":"products/m.webp"}]' WHERE id='b'`);
  sources.set('products/old.webp', new Uint8Array([6]));
  sources.set('products/m.webp', new Uint8Array([7]));
  add('lead', 1);
  await buildIndex(env);
  assert.equal((await lookup(7)).hits[0].image_id,'m');
  assert.equal(counts.features,3);
  assert.equal(counts.loads,3);
  add('change', 4);
  for (let i=0; i<3; i++) await runIndexTick(env);
  assert.equal((await control(db)).pending,null);
  assert.equal(counts.features,4);
  assert.equal(counts.photos,4);
  assert.equal(counts.loads,4);
  assert.equal((await lookup(4)).hits[0].product_id,'a');
  sources.set('products/lead.webp',new Uint8Array([8]));
  raw.exec('UPDATE visual_control SET checked_at=0');
  for (let i=0; i<3; i++) await runIndexTick(env);
  assert.equal((await lookup(8)).hits.length,1);
  assert.equal((await lookup(1)).hits.length,0);
  assert.equal(counts.features,5);
  const report = await inspect(db);
  assert.equal(report.version, report.active);
});
