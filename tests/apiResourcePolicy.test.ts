/**
 * AN API ANSWER IS FOR THIS SITE'S OWN PAGES (worker/lib/http.ts
 * securityHeaders; security round 2026-12-02, DECISIONS row 384).
 *
 * Every /api/* answer carries `Cross-Origin-Resource-Policy: same-site`, so a
 * foreign page cannot pull one in as a no-cors resource; store subdomains and
 * Studio are same-site and unaffected. The public API (CORS `*`) and the
 * public files keep no such header. Refusals carry it too.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, asD1, ctx, APEX } from './fixtures/app';
import worker from '../worker/index';

function call(path: string, method = 'GET') {
  const env = {
    DB: asD1(freshDb()),
    STORE_ROOT_DOMAIN: APEX,
    APP_ORIGIN: `https://${APEX}`,
    EXTRA_ALLOWED_ORIGINS: '',
    ASSETS: { fetch: async () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } }) },
  };
  return worker.fetch(
    new Request(`https://${APEX}${path}`, { method, headers: { Host: APEX, 'CF-Connecting-IP': '9.9.9.9', 'content-type': 'application/json' }, body: method === 'GET' ? undefined : '{}' }),
    env as never,
    ctx
  );
}

test('API answers, refusals included, are same-site resources', async () => {
  for (const [path, method] of [['/api/health', 'GET'], ['/api/no-such-route', 'GET'], ['/api/cart', 'GET'], ['/api/auth/login', 'POST']] as const) {
    const res = await call(path, method);
    assert.equal(res.headers.get('Cross-Origin-Resource-Policy'), 'same-site', `${method} ${path} (${res.status})`);
  }
});

test('the public API and the public files are left for other sites to use', async () => {
  const api = await call('/api/public/v1/products');
  assert.equal(api.headers.get('Cross-Origin-Resource-Policy'), null, `public API (${api.status})`);
  const file = await call('/files/products/catalog/gallery/x.webp');
  assert.equal(file.headers.get('Cross-Origin-Resource-Policy'), null, `public file (${file.status})`);
});
