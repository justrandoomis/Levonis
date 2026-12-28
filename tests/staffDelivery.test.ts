import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { asD1, ctx, freshDb, APEX, MERCHANT_HOST } from './fixtures/app';
import worker from '../worker/index';
import { sha256Hex } from '../worker/lib/crypto';
import { securityHeaders } from '../worker/lib/http';
import { noStoreUnlessSet } from '../worker/lib/edgePolicy';
import type { AppContext } from '../worker/lib/types';

test('only a live admin session on the platform can read a private dashboard module', async () => {
  const db = freshDb();
  const admin = 'fixture-staff-session', shopper = 'fixture-buyer-session';
  db.exec(`INSERT INTO users (id,name,email,password_hash,role,username) VALUES
    ('staff','Staff','staff@example.test','h','admin','staffuser'),
    ('buyer','Buyer','buyer@example.test','h','customer','buyeruser')`);
  for (const [user, id] of [['staff', admin], ['buyer', shopper]]) {
    db.prepare('INSERT INTO sessions (id,user_id,expires_at) VALUES (?,?,?)')
      .run(await sha256Hex(id), user, new Date(Date.now() + 3600000).toISOString());
  }
  const filename = 'a'.repeat(24) + '.js';
  let reads = 0;
  const env = {
    DB: asD1(db), STORE_ROOT_DOMAIN: APEX, APP_ORIGIN: 'https://' + APEX,
    EXTRA_ALLOWED_ORIGINS: '', INITIAL_ADMIN_EMAIL: 'staff@example.test',
    ASSETS: { fetch: async (request: Request) => {
      reads++;
      assert.equal(request.headers.has('cookie'), false);
      return new URL(request.url).pathname === '/api/admin/ui/' + filename
        ? new Response('export const marker = "admin-fixture"', { headers: {
            'Content-Type': 'application/javascript', 'Cache-Control': 'public, max-age=31536000',
          } })
        : new Response('spa', { headers: { 'Content-Type': 'text/html' } });
    } },
  };
  const get = (token = '', host: string = APEX, name = filename) => worker.fetch(
    new Request('https://' + host + '/api/admin/ui/' + name, { headers: {
      Host: host, 'CF-Connecting-IP': '192.0.2.9', ...(token ? { Cookie: 'levonis_session=' + token } : {}),
    } }), env as never, ctx);
  for (const [token, host, status] of [['', APEX, 401], [shopper, APEX, 403], [admin, MERCHANT_HOST, 404]] as const) {
    const response = await get(token, host);
    assert.equal(response.status, status);
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
    assert.doesNotMatch(await response.text(), /admin-fixture/);
  }
  assert.equal(reads, 0);
  const permitted = await get(admin);
  assert.equal(permitted.status, 200);
  assert.equal(permitted.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(permitted.headers.get('Cross-Origin-Resource-Policy'), 'same-origin');
  assert.match(await permitted.text(), /admin-fixture/);
  assert.equal((await get(admin, APEX, 'b'.repeat(24) + '.js')).status, 404, 'no HTML fallback');
  assert.equal(reads, 2);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run('staff');
  assert.equal((await get(admin)).status, 401);
  assert.equal(reads, 2);
});

test('a nested staff answer cannot opt back into shared or browser caches', async () => {
  const app = new Hono<AppContext>();
  app.use('*', securityHeaders());
  app.use('/api/*', noStoreUnlessSet);
  app.get('*', (c) => c.text('fixture', 200, {
    'Cache-Control': 'public, max-age=600',
    'CDN-Cache-Control': 'max-age=600',
    'Cloudflare-CDN-Cache-Control': 'max-age=600',
  }));
  for (const path of ['/api/admin', '/api/admin/price', '/api/support/admin/tickets', '/api/kyc/admin']) {
    const res = await app.request(path);
    assert.equal(res.headers.get('Cache-Control'), 'private, no-store');
    assert.equal(res.headers.get('CDN-Cache-Control'), null);
    assert.equal(res.headers.get('Cloudflare-CDN-Cache-Control'), null);
  }
  assert.equal((await app.request('/api/products/administer')).headers.get('Cache-Control'), 'public, max-age=600');
});
