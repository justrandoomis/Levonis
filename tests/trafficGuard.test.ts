import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Hono } from 'hono';
import { parseJsonc } from './lib/wrangler';
import { APEX, ctx } from './fixtures/app';
import worker from '../worker/index';
import { networkOf, trafficClass, trafficGuard } from '../worker/lib/trafficGuard';
import { LOCAL_LIMITS, StandbyCounters, WorkSlots } from '../worker/lib/localAdmission';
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
    ['POST', '/api/search/visual/product', 'photo'], ['POST', '/api/search/visual/colour', 'search'],
    ['POST', '/api/search/visual/barcode', 'search'],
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

// In-process scheduling tests. A held promise models a slow JSON provider.
// There is no network listener and no provider, database or external address.
test('each expensive JSON handler has independent, recoverable capacity', async () => {
  const bindings = { SHOP_BURST: pass, SHOP_SUSTAINED: pass, SHOP_PRESSURE: pass } satisfies Partial<Env>;
  for (const [path, method, capacity] of [
    ['/api/search/image', 'POST', 3],
    ['/api/support/assistant', 'POST', 8],
    ['/api/products?search=sample', 'GET', 16],
  ] as const) {
    const app = new Hono<AppContext>();
    app.use('*', securityHeaders());
    app.use('*', trafficGuard);
    let admitted = 0;
    let open!: () => void;
    const blocked = new Promise<void>(resolve => { open = resolve; });
    app.all('*', async (c) => {
      if (c.req.path === path.split('?')[0]) {
        admitted++;
        await blocked;
      }
      return c.body(null, 204);
    });
    const visit = (target: string, verb: string) => app.request(target, { method: verb, headers: caller }, bindings);
    const active = Array.from({ length: capacity }, () => visit(path, method));
    // All limiters are resolved in memory. Yield once to run the continuations.
    await new Promise<void>(resolve => setImmediate(resolve));
    try {
      assert.equal(admitted, capacity);
      const excess = await visit(path, method);
      assert.equal(excess.status, 429);
      assert.equal(excess.headers.get('Retry-After'), '3');
      assert.equal(excess.headers.get('Cache-Control'), 'private, no-store');
      assert.ok(excess.headers.has('Content-Security-Policy'));
      assert.equal(admitted, capacity, 'excess work never ran');
      if (path === '/api/search/image') {
        assert.equal((await visit('/api/search/visual/product', 'POST')).status, 429);
      } else if (method === 'GET') {
        for (const mode of ['barcode', 'colour']) {
          assert.equal((await visit('/api/search/visual/' + mode, 'POST')).status, 429);
        }
        assert.equal((await visit('/api/search/visual/status', 'GET')).status, 204);
      }
      for (const other of ['/api/orders', '/api/cart', '/api/auth/logout', '/api/auth/login']) {
        assert.equal((await visit(other, 'POST')).status, 204);
      }
      const independent = path === '/api/support/assistant' ? '/api/search/image' : '/api/support/assistant';
      assert.equal((await visit(independent, 'POST')).status, 204);
    } finally {
      open();
      await Promise.all(active);
    }
    assert.equal((await visit(path, method)).status, 204);
    assert.equal(admitted, capacity + 1);
  }
});

test('exceptional exits and lost continuations cannot permanently occupy a slot', async () => {
  const app = new Hono<AppContext>();
  app.use('*', trafficGuard);
  app.onError((_e, c) => c.body(null, 503));
  let fail = true;
  app.post('/api/search/image', (c) => {
    if (fail) throw new Error('synthetic provider error');
    return c.body(null, 204);
  });
  const visit = () => app.request('/api/search/image', { method: 'POST', headers: caller },
    { SHOP_BURST: pass, SHOP_SUSTAINED: pass, SHOP_PRESSURE: pass } satisfies Partial<Env>);
  for (let n = 0; n < 4; n++) assert.equal((await visit()).status, 503);
  fail = false;
  assert.equal((await visit()).status, 204);

  const slots = new WorkSlots(1);
  const lost = slots.acquire(0);
  assert.ok(lost);
  assert.equal(slots.acquire(119999), null);
  const replacement = slots.acquire(120000);
  assert.ok(replacement);
  lost();
  assert.equal(slots.acquire(120001), null, 'a late completion cannot free another request’s slot');
  replacement();
  assert.ok(slots.acquire(120002));
});

test('standby windows agree with the deployed settings, bound memory and recover independently', () => {
  const config = parseJsonc(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
  const staging = (config.env as Record<string, { ratelimits: Array<{name: string; simple: unknown}> }>).staging;
  const existing = Object.fromEntries(staging.ratelimits.map(limit => [limit.name, limit.simple]));
  assert.deepEqual(LOCAL_LIMITS, existing);
  const fallback = new StandbyCounters();
  assert.equal(fallback.admit('SHOP_SUSTAINED', 'read', 'fixture', 2400, 0), true);
  assert.equal(fallback.admit('SHOP_SUSTAINED', 'read', 'fixture', 1, 59999), false);
  assert.equal(fallback.admit('SHOP_SUSTAINED', 'read', 'fixture', 1, 60000), true);
  assert.equal(fallback.admit('SHOP_PRESSURE', 'photo', 'a', 12000, 0), true);
  assert.equal(fallback.admit('SHOP_PRESSURE', 'photo', 'b', 1, 0), false);
  assert.equal(fallback.admit('SHOP_PRESSURE', 'checkout', 'a', 1, 0), true);
  assert.equal(fallback.admit('SHOP_PRESSURE', 'photo', 'a', 1, 10000), true);
  for (let i = 0; i < 2048; i++) assert.equal(fallback.admit('SHOP_BURST', 'read', String(i), 600, 0), true);
  assert.equal(fallback.admit('SHOP_BURST', 'read', 'extra-one', 600, 1), true);
  assert.equal(fallback.admit('SHOP_BURST', 'read', 'extra-two', 1, 2), false);
  assert.equal(fallback.admit('SHOP_BURST', 'read', '0', 1, 3), false);
  assert.equal(fallback.admit('SHOP_BURST', 'checkout', 'extra-two', 6, 3), true);
  assert.equal(fallback.admit('SHOP_BURST', 'read', '0', 1, 10000), true);
});
