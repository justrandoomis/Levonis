/**
 * A TYPED SEARCH ON A PUBLIC LIST IS RATE-LIMITED (worker/lib/searchedListLimit.ts;
 * security round 2026-12-02, DECISIONS row 384).
 *
 * Before: `/api/community/posts?q=…` and its siblings ran a leading-wildcard
 * LIKE over their text columns (and a COUNT on page one) on every request,
 * with no limit and no cache. Now a request WITH a term spends from the
 * community search's bucket (120 a minute per account or address); a list
 * read without one is untouched.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, asD1, ctx, APEX } from './fixtures/app';
import worker from '../worker/index';
import { SEARCHED_LISTS, SEARCHED_LIST_LIMIT } from '../worker/lib/searchedListLimit';

function realWorker() {
  const env = {
    DB: asD1(freshDb()),
    STORE_ROOT_DOMAIN: APEX,
    APP_ORIGIN: `https://${APEX}`,
    EXTRA_ALLOWED_ORIGINS: '',
    ASSETS: { fetch: async () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } }) },
  };
  return (path: string, ip = '9.9.9.9') =>
    worker.fetch(new Request(`https://${APEX}${path}`, { headers: { Host: APEX, 'CF-Connecting-IP': ip, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' } }), env as never, ctx);
}

test('a searched community list is refused past the bucket; the same list without a term is not', async () => {
  const call = realWorker();
  for (let i = 0; i < SEARCHED_LIST_LIMIT; i++) {
    const res = await call(`/api/community/posts?q=gear${i}`);
    assert.notEqual(res.status, 429, `request ${i + 1}`);
  }
  const over = await call('/api/community/posts?q=gear');
  assert.equal(over.status, 429);
  // The siblings share the bucket.
  assert.equal((await call('/api/bundles?search=pla')).status, 429);
  assert.equal((await call('/api/marketplace/requests?q=bracket')).status, 429);
  // No term: the ordinary page is never counted.
  for (const path of ['/api/community/posts', '/api/community/posts?q=', '/api/bundles', '/api/marketplace/requests?q=%20']) {
    assert.notEqual((await call(path)).status, 429, path);
  }
  // Another address has its own bucket.
  assert.notEqual((await call('/api/community/posts?q=gear', '8.8.4.4')).status, 429);
});

test('every list named is a real route path, each with the parameter its handler reads', () => {
  assert.deepEqual(Object.keys(SEARCHED_LISTS).sort(), [
    '/api/bundles',
    '/api/community/creators',
    '/api/community/merchants',
    '/api/community/posts',
    '/api/community/products',
    '/api/community/requests',
    '/api/marketplace/requests',
  ]);
  assert.equal(SEARCHED_LISTS['/api/bundles'], 'search');
});
