/**
 * STAFF DOORS THAT GIVE OR MOVE MONEY ASK FOR MONEY AUTHORITY (security round 2026-12-02, sec-authz).
 *
 * Owner decision 3 (DECISIONS row 223): «المساعد لا يحرّك مالاً أبداً». Each door below carried only the
 * admin ROLE, so an assistant-scope admin could:
 *   · settle a cash-on-delivery order — his own included — which marks it paid, releases its points and
 *     starts the membership it bought (`POST /api/orders/:id/settlement`, also off the apex host);
 *   · grant any account (his own) a free membership, refund a membership into a wallet, re-price a plan;
 *   · pay a printer-gift review its fallback points by REFUSING it (his own review included);
 *   · rewrite the shop's deposit account numbers, the BNPL policy, the PRO pre-order gift or the review
 *     points value through `PUT /api/admin/settings/:key`;
 *   · revise the paid/due figures of a customer's invoice, and withdraw a financial admin's price proposal.
 *
 * Run: node --import tsx --test tests/secAuthzStaffMoneyScope.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, asD1, stubApp, post, put, patch, json, MERCHANT_HOST, OWNER, type StubUser, type Mount } from './fixtures/app';
import { adminRoutes } from '../worker/routes/admin';
import { orderRoutes } from '../worker/routes/orders';
import { membershipsRoutes } from '../worker/routes/memberships';
import { reviewRoutes } from '../worker/routes/reviews';
import { invoiceRoutes } from '../worker/routes/invoices';
import { adminOrderPriceRoutes } from '../worker/routes/orderPriceAdjust';

const ASSISTANT: StubUser = { id: 'asst', role: 'admin', email: 'asst@x.co', admin_scope: 'assistant' };
const FULL: StubUser = { id: 'full', role: 'admin', email: 'full@x.co', admin_scope: 'full' };

const mount: Mount = (a) => {
  a.route('/api/admin', adminRoutes);
  a.route('/api/orders', orderRoutes);
  a.route('/api/memberships', membershipsRoutes);
  a.route('/api/reviews', reviewRoutes);
  a.route('/api/invoices', invoiceRoutes);
  a.route('/api/admin/orders', adminOrderPriceRoutes);
};

function world() {
  const raw = freshDb();
  const future = new Date(Date.now() + 200 * 86_400_000).toISOString();
  raw.exec(`
    INSERT INTO users (id,name,email,password_hash,role,admin_scope) VALUES
      ('usr_owner','Boss','boss@x.co','h','admin',NULL), ('asst','Asst','asst@x.co','h','admin','assistant'),
      ('full','Full','full@x.co','h','admin','full'), ('u1','One','u1@x.co','h','customer',NULL);
    INSERT INTO products (id,slug,name,name_ar,price_iqd,images) VALUES ('p1','printer-x','Printer X','طابعة',900000,'[]');
    INSERT INTO reviews (id,user_id,product_id,stars,body) VALUES ('rv1','asst','p1',5,'great printer, works well');
    INSERT INTO review_rewards (id,review_id,user_id,kind) VALUES ('rr1','rv1','asst','printer_gift');
    INSERT INTO admin_settings (key,value) VALUES ('reviewPointsConfig','{"enabled":true,"points":25}')
      ON CONFLICT(key) DO UPDATE SET value = excluded.value;
  `);
  raw.prepare(`INSERT INTO memberships (id,user_id,plan_id,tier,state,duration_months,starts_at,expires_at)
    VALUES ('m1','u1','plus_1mo','plus','active',1,?,?)`).run(new Date().toISOString(), future);
  return raw;
}

const refused = async (res: Response, code = 'FINANCIAL_SCOPE_REQUIRED', label = '') => {
  const body = await json(res);
  assert.equal(res.status, 403, `${label} ${JSON.stringify(body)}`);
  assert.equal(body.code, code, label);
};

test('an assistant cannot write the money settings: deposit accounts, payout channels, BNPL, gifts, review points', async () => {
  const raw = world();
  const before = raw.prepare("SELECT key, value FROM admin_settings WHERE key IN ('paymentMethods','bnplPolicy','reviewPointsConfig')").all();
  const app = stubApp(asD1(raw), ASSISTANT, mount);
  for (const [key, value] of [
    ['paymentMethods', [{ id: 'zain', name: 'ZainCash', details: '0780 ATTACKER' }]],
    ['payoutMethods', []],
    ['checkoutPaymentMethods', []],
    ['bnplPolicy', { enabled: true, require_verified_identity: false }],
    ['preorderGiftConfig', { enabled: true, product_id: 'p1', qty: 10 }],
    ['reviewPointsConfig', { enabled: true, points: 1_000_000 }],
    ['communityFeeMinIqd', 0],
    ['merchantDeliveryFeeMaxIqd', 10_000_000],
  ] as const) {
    await refused(await put(app, `/api/admin/settings/${key}`, { value }), 'FINANCIAL_SCOPE_REQUIRED', key);
  }
  assert.deepEqual(raw.prepare("SELECT key, value FROM admin_settings WHERE key IN ('paymentMethods','bnplPolicy','reviewPointsConfig')").all(), before);
  // Control: a full admin still keeps the shop's accounts.
  const ok = await put(stubApp(asD1(raw), FULL, mount), '/api/admin/settings/paymentMethods', { value: [{ id: 'zain', name: 'ZainCash', details: '0780 SHOP' }] });
  assert.equal(ok.status, 200, JSON.stringify(await json(ok)));
});

test('settling an order is money and apex-only: an assistant is refused, an admin off the apex finds no route', async () => {
  const raw = world();
  await refused(await post(stubApp(asD1(raw), ASSISTANT, mount), '/api/orders/ORD-X/settlement', { amountIqd: 1, eventKey: 'k-123' }));
  const offApex = await post(stubApp(asD1(raw), FULL, mount, { host: MERCHANT_HOST }), '/api/orders/ORD-X/settlement', { amountIqd: 1, eventKey: 'k-123' });
  assert.equal(offApex.status, 404);
  // Control: a full admin on the apex reaches the handler (the order does not exist).
  const full = await post(stubApp(asD1(raw), FULL, mount), '/api/orders/ORD-X/settlement', { amountIqd: 1, eventKey: 'k-123' });
  assert.equal(full.status, 404);
  assert.equal((await json(full)).error, 'Order not found');
});

test('memberships: an assistant grants, refunds and re-prices nothing; a full admin never grants himself', async () => {
  const raw = world();
  const asst = stubApp(asD1(raw), ASSISTANT, mount);
  await refused(await post(asst, '/api/memberships/admin/grant', { userId: 'u1', planId: 'plus_1mo', reason: 'loyal customer', idempotencyKey: 'grant-key-0001' }));
  await refused(await post(asst, '/api/memberships/admin/m1/cancel', { refund: true }));
  await refused(await patch(asst, '/api/memberships/admin/plans/plus_1mo', { price_iqd: 1 }));
  assert.equal((raw.prepare("SELECT state FROM memberships WHERE id = 'm1'").get() as { state: string }).state, 'active');
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM memberships WHERE user_id IN ('u1','asst','full')").get()!.n, 1);

  const full = stubApp(asD1(raw), FULL, mount);
  await refused(await post(full, '/api/memberships/admin/grant', { userId: 'full', planId: 'plus_1mo', reason: 'myself', idempotencyKey: 'grant-key-0002' }), 'OWNER_REQUIRED');
  // Control: a full admin grants a customer.
  const ok = await post(full, '/api/memberships/admin/grant', { userId: 'u1', planId: 'pro_12mo', reason: 'loyal customer', idempotencyKey: 'grant-key-0003' });
  assert.notEqual(ok.status, 403, JSON.stringify(await json(ok)));
});

test('refusing a printer-gift review pays its fallback points, so an assistant cannot refuse one — his own least of all', async () => {
  const raw = world();
  const res = await post(stubApp(asD1(raw), ASSISTANT, mount), '/api/reviews/admin/rv1/reward', { action: 'reject', reason: 'no instagram post' });
  await refused(res);
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM wallet_transactions WHERE user_id = 'asst'").get()!.n, 0);
  assert.equal((raw.prepare("SELECT state FROM review_rewards WHERE id = 'rr1'").get() as { state: string }).state, 'submitted');
  // Control: the owner may, with a reason because the reviewer is an admin's own account.
  const owner = await post(stubApp(asD1(raw), OWNER, mount), '/api/reviews/admin/rv1/reward', { action: 'reject', reason: 'no instagram post', ownerReason: 'checked by the owner' });
  assert.equal(owner.status, 200, JSON.stringify(await json(owner)));
});

test('an assistant cannot revise an invoice\'s money figures or withdraw a price proposal', async () => {
  const raw = world();
  const asst = stubApp(asD1(raw), ASSISTANT, mount);
  await refused(await post(asst, '/api/invoices/inv1/revise', { reason: 'paid in cash', amountPaidIqd: 900000, paymentStatus: 'paid' }));
  await refused(await post(asst, '/api/admin/orders/ORD-X/price-adjustment/pa1/withdraw', {}));
});
