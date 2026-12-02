/**
 * AN ADMIN'S POWERS IN THE CUSTOMER ROUTERS FOLLOW THE APEX RULE TOO (security round 2026-12-02, sec-authz).
 *
 * `requireAdmin` refuses platform administration on every host where a merchant controls the page
 * (worker/lib/http.ts), because the session cookie is the parent domain's and a storefront's request is
 * same-origin with its API. The customer routers opened a record to staff with the bare ROLE instead —
 * an order, its units and tracking, an invoice, a return case, a warranty claim, any receipt, support or
 * trade-in file under /files, any ticket's upload folder — so a storefront page that ran script with a
 * visiting admin's session reached all of them. They now ask `isPlatformAdmin(c)`: off the apex an admin
 * gets exactly the customer's answer, on the apex nothing changes.
 *
 * Run: node --import tsx --test tests/secAuthzStaffHostRule.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './fixtures/d1';
import { freshDb, asD1, stubApp, get, post, MERCHANT_HOST, memoryBucket, type StubUser, type Mount } from './fixtures/app';
import { orderRoutes } from '../worker/routes/orders';
import { invoiceRoutes } from '../worker/routes/invoices';
import { returnRoutes } from '../worker/routes/returns';
import { fileRoutes, uploadRoutes } from '../worker/routes/uploads';

const ADMIN: StubUser = { id: 'boss', role: 'admin', email: 'boss@x.co' };

const mount: Mount = (a) => {
  a.route('/api/orders', orderRoutes);
  a.route('/api/invoices', invoiceRoutes);
  a.route('/api/returns', returnRoutes);
  a.route('/api/uploads', uploadRoutes);
  a.route('/files', fileRoutes);
};

function world() {
  const raw = freshDb();
  raw.exec(`
    INSERT INTO users (id,name,email,password_hash,role) VALUES ('boss','Boss','boss@x.co','h','admin'), ('u1','Sara','u1@x.co','h','customer');
    INSERT INTO orders (id, user_id, status, stage, shipping_type, address_snapshot, delivery_method_id, delivery_method_snapshot,
                        payment_method_id, subtotal_iqd, shipping_iqd, exchange_rate, total_iqd, due_on_delivery_iqd, created_at, updated_at)
      VALUES ('ORD-1','u1','confirmed','confirmed','direct','{"name":"Sara","phone":"+9647700000001"}','standard','{}','cash',
              25000,0,1400,25000,25000,'2026-11-01T10:00:00.000Z','2026-11-01T10:00:00.000Z');
    INSERT INTO support_tickets (id,user_id,subject,state) VALUES ('tk1','u1','Broken nozzle','open');
  `);
  const bucket = memoryBucket();
  void bucket.put('receipts/u1/r1.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
  return { raw, bucket };
}

const app = (w: ReturnType<typeof world>, host?: string) => stubApp(asD1(w.raw), ADMIN, mount, { host, env: { BUCKET: w.bucket } });

test('off the apex an admin reads none of a customer\'s records; on the apex the desk still does', async () => {
  const w = world();
  for (const path of ['/api/orders/ORD-1', '/api/orders/ORD-1/units', '/api/orders/ORD-1/tracking']) {
    assert.equal((await get(app(w, MERCHANT_HOST), path)).status, 404, `${path} on a storefront`);
    assert.equal((await get(app(w), path)).status, 200, `${path} on the apex`);
  }
  const file = '/files/receipts/u1/r1.png';
  assert.equal((await get(app(w, MERCHANT_HOST), file)).status, 403, 'a receipt on a storefront');
  assert.equal((await get(app(w), file)).status, 200, 'a receipt on the apex');
});

test('off the apex an admin cannot write into a customer\'s support ticket folder', async () => {
  const w = world();
  const form = () => {
    const f = new FormData();
    f.set('purpose', 'support');
    f.set('entity_id', 'tk1');
    f.set('file', new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], 'x.png', { type: 'image/png' }));
    return f;
  };
  const off = await app(w, MERCHANT_HOST).request(`https://${MERCHANT_HOST}/api/uploads`, { method: 'POST', body: form() });
  assert.equal(off.status, 403, await off.clone().text());
  assert.match(await off.text(), /Not your ticket/);
});

test('pin: no customer router opens a record to staff with the bare role — staff branches ask isPlatformAdmin(c)', () => {
  const offenders: string[] = [];
  for (const f of ['orders.ts', 'invoices.ts', 'returns.ts', 'devices.ts', 'chats.ts', 'marketplace.ts', 'printQuote.ts', 'reviews.ts', 'uploads.ts']) {
    const src = readFileSync(join(ROOT, 'worker/routes', f), 'utf8');
    src.split('\n').forEach((line, i) => {
      if (/\b(user|viewer)\??\.role\s*[!=]==\s*'admin'/.test(line) && !/^\s*(\/\/|\*)/.test(line)) offenders.push(`${f}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(offenders, []);
  assert.ok(readdirSync(join(ROOT, 'worker/routes')).includes('uploads.ts'));
});

// `post` is kept imported for the next door that needs it.
void post;
