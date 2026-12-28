import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Hono } from 'hono';
import { parseJsonc } from './lib/wrangler';
import { APEX, ctx } from './fixtures/app';
import worker from '../worker/index';
import { networkOf, trafficClass, trafficGuard } from '../worker/lib/trafficGuard';
import { securityHeaders } from '../worker/lib/http';
import type { AppContext, Env } from '../worker/lib/types';

const url = (path: string) => 'https://' + APEX + path;
const caller = { Host: APEX, 'CF-Connecting-IP': '192.0.2.8' };
const pass = { limit: async () => ({ success: true }) };
const stop = { limit: async () => ({ success: false }) };

test('admission classes reserve separate capacity for different storefront work', () => {
  const cases = [
    ['POST', '/api/auth/login', 'signIn'], ['POST', '/api/auth/logout', 'signOut'],
    ['POST', '/api/support/assistant', 'assistant'], ['POST', '/api/search/image', 'photo'],
    ['GET', '/api/auth/telegram/status', 'read'], ['POST', '/api/chats/abc', 'message'],
    ['GET', '/api/admin/ui/example.js', 'adminUi'], ['PUT', '/api/admin/taxonomy', 'adminWrite'],
    ['GET', '/api/admin/orders', 'adminRead'], ['HEAD', '/files/products/sample.png', 'media'],
    ['POST', '/api/orders', 'checkout'], ['GET', '/api/community/posts?q=printer', 'search'],
    ['GET', '/api/products?search=abc', 'search'], ['GET', '/api/products/?category=123', 'read'],
    ['GET', '/product/abc', 'document'], ['POST', '/api/meta-events', 'telemetry'],
  ];
  for (const [method, path, expected] of cases) {
    assert.equal(trafficClass(method, new URL(url(path)).pathname, url(path)), expected, path);
  }
  assert.equal(networkOf('2001:0db8:42:0:1:2:3:4'), networkOf('2001:db8:42::a'));
  assert.notEqual(networkOf('2001:db8:42::a'), networkOf('2001:db8:43::a'));
  assert.equal(networkOf('::1'), '0:0:0:0::/64');
  assert.equal(networkOf(undefined), null);
});

test('the real Worker stops a refused request before any session, route, event or asset I/O', async () => {
  for (const [binding, seconds] of [['SHOP_BURST', '10'], ['SHOP_SUSTAINED', '60'], ['SHOP_PRESSURE', '10']]) {
    let reads = 0;
    const unexpected = () => { reads++; throw new Error('unexpected work after admission refusal'); };
    const env = {
      STORE_ROOT_DOMAIN: APEX, APP_ORIGIN: url(''), EXTRA_ALLOWED_ORIGINS: '',
      DB: { prepare: unexpected, batch: unexpected }, ASSETS: { fetch: unexpected },
      SHOP_BURST: pass, SHOP_SUSTAINED: pass, SHOP_PRESSURE: pass, [binding]: stop,
    };
    const res = await worker.fetch(new Request(url('/api/support/assistant'), {
      method: 'POST', body: '{}', headers: { ...caller, Cookie: 'levonis_session=fixture', Origin: url(''), 'Content-Type': 'application/json' },
    }), env as never, ctx);
    assert.equal(res.status, 429);
    assert.equal(res.headers.get('Retry-After'), seconds);
    assert.equal(res.headers.get('Cache-Control'), 'private, no-store');
    assert.ok(res.headers.has('Content-Security-Policy'));
    assert.equal((await res.json() as { code: string }).code, 'RATE_LIMITED');
    assert.equal(reads, 0);
  }
});

function harness(bindings: Partial<Env>) {
  let work = 0;
  const app = new Hono<AppContext>();
  app.use('*', securityHeaders());
  app.use('*', trafficGuard);
  app.all('*', (c) => { work++; return c.text('ok'); });
  return {
    run: (path: string, headers: Record<string, string> = caller) =>
      app.request(url(path), { method: 'POST', headers }, bindings as Env),
    work: () => work,
  };
}

test('live limits use finite, weighted counters and denied requests never spend the shared pool', async () => {
  const config = parseJsonc(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
  const staging = (config.env as Record<string, { ratelimits: { name: string; namespace_id: string; simple: {limit: number; period: number} }[] }>).staging;
  const limits = staging.ratelimits;
  assert.deepEqual(limits.map((entry) => [entry.name, entry.simple.period]), [
    ['SHOP_BURST', 10], ['SHOP_SUSTAINED', 60], ['SHOP_PRESSURE', 10],
  ]);
  assert.equal(new Set(limits.map((entry) => entry.namespace_id)).size, 3);
  const spent = new Map<string, number>();
  const bindings = Object.fromEntries(limits.map(({ name, simple }) => [name, {
    limit: async ({ key, delta }: {key: string; delta: number}) => {
      const id = name + ':' + key;
      const used = spent.get(id) ?? 0;
      spent.set(id, used + delta);
      return { success: used < simple.limit };
    },
  }]));
  const h = harness(bindings);
  assert.equal((await h.run('/api/support/assistant?term=private')).status, 200);
  assert.equal(spent.get('SHOP_BURST:assistant|192.0.2.8'), 20);
  // Set deterministic boundary values, without generating traffic.
  spent.set('SHOP_BURST:assistant|192.0.2.8', limits[0].simple.limit);
  assert.equal((await h.run('/api/support/assistant', { ...caller, 'X-Forwarded-For': '192.0.2.99' })).status, 429);
  assert.equal(spent.get('SHOP_PRESSURE:assistant'), 20);
  assert.equal((await h.run('/api/orders')).status, 200);
  spent.set('SHOP_PRESSURE:assistant', limits[2].simple.limit);
  assert.equal((await h.run('/api/support/assistant', { 'CF-Connecting-IP': '192.0.2.55' })).status, 429);
  assert.equal((await h.run('/api/support/assistant', {})).status, 429);
  assert.equal((await h.run('/api/auth/logout')).status, 200);
  assert.equal(h.work(), 3);
  assert.ok([...spent.keys()].every(k => !k.includes('private') && !k.includes('term=')));
});

test('a missing or temporarily unavailable binding leaves every other guard in place', async () => {
  const failed = { limit: async () => { throw new Error('unavailable'); } };
  const h = harness({ SHOP_BURST: failed, SHOP_PRESSURE: stop });
  assert.equal((await h.run('/api/orders')).status, 429);
  assert.equal(h.work(), 0);
  assert.equal((await harness({ SHOP_BURST: failed }).run('/api/orders')).status, 200);
  assert.equal((await harness({}).run('/api/orders')).status, 200);
});
