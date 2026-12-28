import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Hono } from 'hono';
import worker from '../worker/index';
import { searchImageRoutes } from '../worker/routes/searchImage';
import { tooMany } from '../worker/lib/http';
import { rateLimit, rateLimitedBucket, rateLimitKey, rateLimitRetryAfter } from '../worker/lib/ratelimit';
import type { AppContext, Env } from '../worker/lib/types';
import { APEX, asD1, ctx } from './fixtures/app';

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rate_limits (key TEXT PRIMARY KEY, window_start INTEGER, count INTEGER)');
  const env = { DB: asD1(db), STORE_ROOT_DOMAIN: APEX, APP_ORIGIN: 'https://' + APEX } as Env;
  return { db, env };
}

test('the Worker returns only the remaining fixed window on a D1 429, with no caller or quota details', async (t) => {
  const { db, env } = fixture();
  t.after(() => db.close());
  const window = 1_800_000_000;
  let offsetMs = 0;
  t.mock.method(Date, 'now', () => window * 1000 + offsetMs);
  const ip = '192.0.2.8';
  db.prepare('INSERT INTO rate_limits VALUES (?, ?, 120)').run(rateLimitKey('compare-read', null, ip), window);
  const call = () => worker.fetch(new Request(env.APP_ORIGIN + '/api/compare', {
    headers: { Host: APEX, 'CF-Connecting-IP': ip },
  }), env, ctx);
  for (const [elapsed, remaining] of [[0, '60'], [12_501, '48'], [59_999, '1']] as const) {
    offsetMs = elapsed;
    const response = await call();
    assert.equal(response.status, 429);
    assert.equal(response.headers.get('Retry-After'), remaining);
    assert.match(response.headers.get('Cache-Control') ?? '', /no-store/);
    assert.deepEqual(await response.json(), { success: false, error: tooMany().message, code: 'RATE_LIMITED' });
  }
  assert.equal(db.prepare('SELECT count FROM rate_limits').get()?.count, 123);
  offsetMs = 60_000;
  const reset = await call();
  assert.equal(reset.status, 400, 'the request reached the missing product IDs check');
  assert.equal(reset.headers.get('Retry-After'), null);
  assert.equal(db.prepare('SELECT count FROM rate_limits').get()?.count, 1);
});

test('the visual route preserves its compact response while reporting the remaining lookup quota window', async (t) => {
  const { db, env } = fixture();
  t.after(() => db.close());
  const window = 1_800_000_000;
  t.mock.method(Date, 'now', () => window * 1000 + 12_501);
  const ip = '192.0.2.8';
  for (const mode of ['barcode', 'colour']) {
    db.prepare('INSERT INTO rate_limits VALUES (?, ?, 30)').run(rateLimitKey('visual-' + mode, null, ip), window);
    const response = await searchImageRoutes.request('/visual/' + mode, {
      method: 'POST', headers: { 'CF-Connecting-IP': ip },
    }, { ...env, VISUAL_ENABLED: '1' });
    assert.equal(response.status, 429);
    assert.equal(response.headers.get('Retry-After'), '48');
    assert.match(response.headers.get('Cache-Control') ?? '', /no-store/);
    assert.deepEqual(await response.json(), { code: 'RATE_LIMIT' });
  }
});

test('a handled refusal keeps the audit signal without giving a successful response a retry header', async (t) => {
  const { db, env } = fixture();
  t.after(() => db.close());
  const app = new Hono<AppContext>();
  let now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  app.get('/', async c => {
    await assert.rejects(rateLimit(c, 'synthetic', 0, 300, 'fixture'), (error: Error) => {
      assert.equal(rateLimitRetryAfter(error), 300);
      now += 301_000;
      assert.equal(rateLimitRetryAfter(error), 1, 'a reset during I/O cannot yield a negative delay');
      return true;
    });
    assert.equal(rateLimitedBucket(c), 'synthetic');
    assert.equal(rateLimitRetryAfter(tooMany()), null, 'an unrelated refusal has no D1 reset time');
    return c.text('partial result');
  });
  const response = await app.request('/', {}, env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Retry-After'), null);
});
