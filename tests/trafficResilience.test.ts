import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Hono } from 'hono';
import { trafficGuard } from '../worker/lib/trafficGuard';
import type { AppContext, Env } from '../worker/lib/types';

const network = '198.51.100.10';
const otherNetwork = '198.51.100.11';
const assistant = '/api/support/assistant';

// Only the middleware runs. The in-memory handler records admissions and
// produces an empty response, with no sessions, order data or external calls.
function fixture(bindings: Partial<Env>) {
  const app = new Hono<AppContext>();
  const admitted: string[] = [];
  app.use('*', trafficGuard);
  app.all('*', (c) => {
    admitted.push(c.req.path);
    return c.body(null, 204);
  });
  function visit(path: string, method: 'GET' | 'POST', peer = network) {
    return app.request(path, { method, headers: { 'CF-Connecting-IP': peer } }, bindings as Env);
  }
  function shopping() {
    return [
      visit('/api/products', 'GET'),
      visit('/api/products?search=fixture', 'GET'),
      visit('/api/cart', 'POST'),
      visit('/api/orders', 'POST'),
      visit('/api/auth/login', 'POST'),
      visit('/api/auth/logout', 'POST'),
    ];
  }
  return { visit, shopping, admitted };
}

async function limited(response: Response, retry: number) {
  assert.equal(response.status, 429);
  assert.equal(response.headers.get('Retry-After'), String(retry));
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  assert.equal((await response.json() as { code: string }).code, 'RATE_LIMITED');
}

test('an unavailable counter service keeps a bounded assistant budget and independent shopping capacity', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1) });
  const offline = { limit: async () => { throw new Error('counter offline'); } };
  const shop = fixture({ SHOP_BURST: offline, SHOP_SUSTAINED: offline, SHOP_PRESSURE: offline });

  // Five concurrent visitors at a time, below the separate in-flight cap.
  // The first six groups use the 600 units for this network (30 × 20).
  for (let group = 0; group < 8; group++) {
    const questions = Array.from({ length: 5 }, () => shop.visit(assistant, 'POST'));
    const shoppers = group >= 6 ? shop.shopping() : [];
    const responses = await Promise.all([...questions, ...shoppers]);
    for (const response of responses.slice(0, 5)) {
      if (group < 6) assert.equal(response.status, 204);
      else await limited(response, 10);
    }
    for (const response of responses.slice(5)) assert.equal(response.status, 204);
  }
  assert.equal(shop.admitted.filter((path) => path === assistant).length, 30);
  assert.equal(shop.admitted.length, 42, '30 accepted questions and 12 ordinary shopping operations');

  const neighbors = await Promise.all([shop.visit(assistant, 'POST', otherNetwork), shop.visit(assistant, 'POST', otherNetwork)]);
  assert.deepEqual(neighbors.map((r) => r.status), [204, 204]);
  t.mock.timers.tick(10_000);
  assert.equal((await shop.visit(assistant, 'POST')).status, 204);
  assert.equal(shop.admitted.length, 45);
});

test('a surviving counter can still refuse a question while sign-in, shopping and checkout continue', async () => {
  for (const tier of ['sustained', 'pressure'] as const) {
    const pressureKeys: string[] = [];
    const shop = fixture({
      SHOP_BURST: { limit: async () => { throw new Error('burst offline'); } },
      SHOP_SUSTAINED: { limit: async ({ key }) => ({ success: tier !== 'sustained' || !key.startsWith('assistant|') }) },
      SHOP_PRESSURE: { limit: async ({ key }) => {
        pressureKeys.push(key);
        return { success: tier !== 'pressure' || key !== 'assistant' };
      } },
    });
    const [question, ...ordinary] = await Promise.all([shop.visit(assistant, 'POST'), ...shop.shopping()]);
    await limited(question, tier === 'sustained' ? 60 : 10);
    assert.ok(ordinary.every((r) => r.status === 204));
    assert.equal(shop.admitted.length, 6);
    assert.equal(pressureKeys.includes('assistant'), tier === 'pressure', 'early refusals preserve the shared pool');
    assert.equal(pressureKeys.length, tier === 'sustained' ? 6 : 7);
  }
});
