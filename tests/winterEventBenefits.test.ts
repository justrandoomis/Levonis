/**
 * «مهرجان الشتاء» — «كل مزايا العضوية مجانية لجميع المستخدمين» (DECISIONS row 386).
 *
 * While the perk is on, every customer gets the membership's SHOPPING benefits
 * of the top tier without being made PRO anywhere: the PRO rule's product
 * discount (never a typed PRO price), the PRO services discount, the 14-day
 * fee-free return and the priority lane. These tests run the product page, the
 * cart, the checkout, the order and the returns door on real migrations, so a
 * price that disagrees between two screens, or a return window that forgets the
 * event, fails here rather than at the door.
 *
 * Run: npm run test:unit
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { ROOT, SqliteD1 } from './fixtures/d1';
import type { AppContext } from '../worker/lib/types';
import { HttpError } from '../worker/lib/http';
import { adminMembershipBenefitRoutes } from '../worker/routes/adminMembershipBenefits';
import { orderRoutes } from '../worker/routes/orders';
import { cartRoutes } from '../worker/routes/cart';
import { productRoutes } from '../worker/routes/products';
import { returnRoutes } from '../worker/routes/returns';
import { eventFallbackFor, forgetPricingInputs } from '../worker/lib/membershipBenefits';
import { boughtUnderWinterEvent, returnTermsFor } from '../worker/lib/returnWindow';
import { eventBenefitStatus, eventGrantAllowed, EVENT_GRANT_GATES } from '../worker/lib/winterEvent';
import { activeEventFrom } from '../packages/pricing/src/winterEvent';
import { acceptedPolicies } from './lib/policies';
import { resetPolicyCorpusMemo } from '../worker/lib/policySync';
import { PRINTER_STANDARD_DELIVERY_POLICY } from '../packages/shipping/src/printerDeliveryPolicy';
import { autoPublishFromEnv } from './fixtures/autoPublish';

/* ------------------------------------------------------------------ fixture */

const EVENT_ON = {
  enabled: true,
  starts_at: '2026-01-01T00:00:00.000Z',
  ends_at: null,
  // Only the perk under test: free delivery, the courier tax and the membership freeze are other forks'.
  perks: { freeHomeDelivery: false, noCourierTax: false, noPrinterAdvance: false, noFilamentLimit: false, membershipFreeForAll: true, pauseMemberships: false },
  ended_at: null,
  updated_at: null,
  updated_by: null,
};

function setup() {
  resetPolicyCorpusMemo();
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');
  const dir = join(ROOT, 'migrations');
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) raw.exec(readFileSync(join(dir, f), 'utf8'));
  raw.exec(`
    INSERT INTO users (id,name,email,password_hash,role) VALUES
      ('boss','Admin','boss@x.co','h','admin'),
      ('plain','Sara','s@x.co','h','customer'),
      ('promem','Omar','o@x.co','h','customer');
    INSERT INTO addresses (id,user_id,label,name,phone,address,landmark,is_default) VALUES
      ('a_plain','plain','Home','Sara','+9647701234567','Baghdad, Karrada 12','',1),
      ('a_pro','promem','Home','Omar','+9647709876543','Erbil, Ankawa 4','',1);
    INSERT INTO approved_addresses (id,user_id,version,name,phone_e164,address,landmark,state)
      VALUES ('ap1','promem',1,'Omar','+9647709876543','Erbil, Ankawa 4','','approved');
    INSERT INTO memberships (id,user_id,plan_id,tier,state,duration_months,price_paid_iqd,starts_at,expires_at) VALUES
      ('m_pro','promem','pro_12mo','pro','active',12,499000,'2026-01-01T00:00:00.000Z','2099-01-01T00:00:00.000Z');
    INSERT INTO wallet_transactions (id,user_id,type,currency,amount,status) VALUES
      ('w1','plain','deposit','USD',200000,'approved'),
      ('w2','promem','deposit','USD',200000,'approved');
    INSERT INTO catalogs (id,parent_id,slug,name_ar,name_en,is_printer_catalog) VALUES
      ('we_printers',NULL,'we-printers','طابعات','Printers',1),
      ('we_bambu','we_printers','we-bambu','بامبو','Bambu',1);
    INSERT INTO products (id,slug,name,name_ar,price_iqd,pro_price_iqd,status,stock,options,colors,selling_type,sale_types,preorder_transports,images,category_id,sub_category_id) VALUES
      ('p_a1','we-a1','Bambu A1','بامبو A1',1850000,NULL,'active',20,'[]','[]','direct_sale','["direct_sale"]','[]','[]','we_printers','we_bambu'),
      ('p_typed','we-typed','Typed PRO','سعر PRO مكتوب',500000,300000,'active',20,'[]','[]','direct_sale','["direct_sale"]','[]','[]',NULL,NULL);
    INSERT INTO product_catalogs (product_id,catalog_id,position) VALUES ('p_a1','we_bambu',0);
  `);
  raw.exec(`UPDATE admin_settings SET value = '{"paused":false,"since":null}' WHERE key = 'proPause'`);
  const db = new SqliteD1(raw) as unknown as D1Database;
  forgetPricingInputs(db);
  return { raw, db };
}

function setEvent(raw: DatabaseSync, db: D1Database, value: Record<string, unknown> | null) {
  if (value === null) raw.prepare(`DELETE FROM admin_settings WHERE key = 'winterEvent'`).run();
  else
    raw
      .prepare(`INSERT INTO admin_settings (key,value) VALUES ('winterEvent', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
      .run(JSON.stringify(value));
  forgetPricingInputs(db);
}

function appAs(db: D1Database, userId: string | null, role: 'admin' | 'customer' = 'customer') {
  const a = new Hono<AppContext>();
  a.use('*', async (c, next) => {
    if (userId) c.set('user', { id: userId, role, email: `${userId}@x.co`, username: userId } as never);
    c.set('host', { kind: 'main' } as never);
    c.env = { DB: db } as never;
    await next();
  });
  a.use('*', autoPublishFromEnv);
  a.route('/api/admin/membership-benefits', adminMembershipBenefitRoutes);
  a.route('/api/orders', orderRoutes);
  a.route('/api/cart', cartRoutes);
  a.route('/api/products', productRoutes);
  a.route('/api/returns', returnRoutes);
  a.onError((err, c) => {
    if (err instanceof HttpError) {
      return c.json({ success: false, error: err.message, code: err.code, details: err.details ?? null }, err.status as 400);
    }
    throw err;
  });
  return a;
}

const pending: Promise<unknown>[] = [];
const ctx = {
  waitUntil: (p: Promise<unknown>) => {
    pending.push(p.catch(() => undefined));
  },
  passThroughOnException() {},
} as unknown as ExecutionContext;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (res: Response) => (await res.json()) as Record<string, any>;
const send = (a: Hono<AppContext>, method: string, path: string, body?: unknown) =>
  a.request(
    path,
    { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) },
    undefined,
    ctx
  );

function cartLine(raw: DatabaseSync, id: string, user: string, productId: string, qty = 1) {
  raw
    .prepare(
      `INSERT INTO cart_items (id,user_id,product_id,option_id,option_value_ids,color_id,shipping_method_id,transport_method,warranty_plan_id,qty)
       VALUES (?,?,?,'','[]','','','','',?)`
    )
    .run(id, user, productId, qty);
}

let seq = 0;
const checkoutBody = (addressId: string) => ({
  addressId,
  deliveryMethodId: 'standard',
  paymentMethodId: 'cash',
  useWallet: false,
  usePoints: false,
  itemIds: [],
});
const orderBody = (addressId: string) => ({
  printerStandardDeliveryAcceptance: { version: PRINTER_STANDARD_DELIVERY_POLICY.version, accepted: true },
  ...checkoutBody(addressId),
  idempotencyKey: `we-${++seq}-${addressId}`,
  policyAcceptance: acceptedPolicies(),
});

/** The owner's PRO printer rule: 10%, capped at 100,000 per unit. */
const PRINTER_RULE = {
  tier: 'pro',
  benefit_type: 'product_discount',
  scope: 'category',
  category_id: 'we_printers',
  discount_mode: 'percent',
  percent: 10,
  max_discount_iqd: 100_000,
  cap_scope: 'per_unit',
  label: 'PRO printers',
};

async function withRule(db: D1Database) {
  const created = await json(await send(appAs(db, 'boss', 'admin'), 'POST', '/api/admin/membership-benefits', PRINTER_RULE));
  assert.equal(created.success, true, JSON.stringify(created));
  forgetPricingInputs(db);
  return created.rule.id as string;
}

/* ------------------------------------------------------------ pure halves */

test('the event status is handed to the rules only, and an active PRO keeps their own', () => {
  const ev = activeEventFrom(EVENT_ON, '2026-12-10T00:00:00.000Z');
  const off = activeEventFrom({ ...EVENT_ON, perks: { ...EVENT_ON.perks, membershipFreeForAll: false } }, '2026-12-10T00:00:00.000Z');
  assert.ok(ev);
  const free = { tier: 'free', active: false, expires_at: null, pending_launch: null, gated_benefits: ['priorityService'], paused: null } as never;
  const status = eventBenefitStatus(free, ev);
  assert.equal(status?.tier, 'pro');
  assert.deepEqual(status?.gated_benefits, ['priorityService'], 'a restriction case still gates the event');
  assert.equal(eventBenefitStatus(free, off), free, 'perk off: the status is untouched');
  // No rules → a rule of null, but the services half still rides (no restriction case on a guest).
  assert.deepEqual(
    eventFallbackFor([], ev, null, { product_id: 'x', category_id: null, sub_category_id: null, ancestry: [] }, '2026-12-10T00:00:00.000Z'),
    { rule: null, services: true }
  );
  assert.equal(eventFallbackFor([], off, null, { product_id: 'x', category_id: null, sub_category_id: null, ancestry: [] }, '2026-12-10T00:00:00.000Z'), null);
});

/** Security review (2026-12-05): an event perk never lifts an admin's restriction. */
const RESTRICTED = (flags: string[]) =>
  ({ tier: 'free', active: false, expires_at: null, pending_launch: null, gated_benefits: flags, paused: null }) as never;
const TARGET = { product_id: 'p_a1', category_id: 'we_printers', sub_category_id: 'we_bambu', ancestry: [] };
const RULE_ROW = {
  id: 'r_pro', tier: 'pro', benefit_type: 'product_discount', scope: 'category', category_id: 'we_printers', sub_category_id: null,
  product_id: null, discount_mode: 'percent', percent: 10, fixed_iqd: null, max_discount_iqd: 100_000, cap_scope: 'per_unit',
  max_quantity: null, min_subtotal_iqd: null, free_shipping_threshold_iqd: null, shipping_methods: null, max_shipping_subsidy_iqd: null,
  cod_tax_exempt: null, enabled: true, priority: 0, valid_from: null, valid_until: null, label: 'PRO printers',
};
test('a restricted account during the event: no services discount and no event rule discount', () => {
  const ev = activeEventFrom(EVENT_ON, '2026-12-10T00:00:00.000Z');
  const now = '2026-12-10T00:00:00.000Z';
  // The control: an unrestricted non-member gets both halves.
  const open = eventFallbackFor([RULE_ROW as never], ev, RESTRICTED([]), TARGET, now);
  assert.equal(open?.rule?.id, 'r_pro', 'control: the rule reaches an unrestricted non-member');
  assert.equal(open?.services, true, 'control: so does the services discount');
  // Each case a real PRO member would be held back by holds the event back too.
  for (const flag of ['proServicesDiscount', 'proPricing', 'noPreorderCommission']) {
    assert.equal(eventFallbackFor([RULE_ROW as never], ev, RESTRICTED([flag]), TARGET, now)?.services, false, `${flag} gates the services discount`);
  }
  assert.equal(eventFallbackFor([RULE_ROW as never], ev, RESTRICTED(['proPricing']), TARGET, now)?.rule, null, 'proPricing gates the event rule');
  const all = eventFallbackFor([RULE_ROW as never], ev, RESTRICTED(['proPricing', 'proServicesDiscount']), TARGET, now);
  assert.deepEqual(all, { rule: null, services: false });
  // An unrelated case does not take the event away.
  assert.equal(eventFallbackFor([RULE_ROW as never], ev, RESTRICTED(['bnpl']), TARGET, now)?.services, true);
});

test('every event grant names the member entitlement a restriction case gates', () => {
  for (const [grant, names] of Object.entries(EVENT_GRANT_GATES) as [keyof typeof EVENT_GRANT_GATES, readonly string[]][]) {
    assert.equal(eventGrantAllowed(null, grant), true, `${grant}: a guest has no cases`);
    assert.equal(eventGrantAllowed(RESTRICTED([]) as never, grant), true, `${grant}: no case, granted`);
    for (const name of names) assert.equal(eventGrantAllowed(RESTRICTED([name]) as never, grant), false, `${grant}: ${name} withholds it`);
  }
  assert.deepEqual(EVENT_GRANT_GATES.freeHomeDelivery, ['freeDelivery']);
  assert.deepEqual(EVENT_GRANT_GATES.noCourierTax, ['codTaxExemption']);
  assert.deepEqual(EVENT_GRANT_GATES.freeReturn14, ['proFreeReturn14']);
  assert.deepEqual(EVENT_GRANT_GATES.priority, ['priorityService']);
});

test('the return terms: the order\'s own stamp gives 14 fee-free days, named as the event\'s', () => {
  const stamp = JSON.stringify({ tier: 'free', winter_event: { membership_free_for_all: true, free_return_14: true } });
  assert.equal(boughtUnderWinterEvent(stamp), true);
  assert.deepEqual(returnTermsFor('free', stamp), { window_days: 14, free_return: true, winter_event: true });
  assert.deepEqual(returnTermsFor('free', null), { window_days: 7, free_return: false });
  assert.deepEqual(returnTermsFor('free', '{not json winter_event'), { window_days: 7, free_return: false }, 'unreadable = no');
  assert.deepEqual(returnTermsFor('free', JSON.stringify({ winter_event: { free_return_14: 'yes' } })), { window_days: 7, free_return: false });
  assert.deepEqual(returnTermsFor('pro', stamp), { window_days: 14, free_return: true }, 'a PRO order is PRO\'s, not the event\'s');
  assert.deepEqual(returnTermsFor('pro'), { window_days: 14, free_return: true }, 'one-argument callers are unchanged');
});

/* ------------------------------------------------------------ through the doors */

test('a non-member during the event: the product page, the cart, the quote and the order all charge the PRO rule price', async () => {
  const { raw, db } = setup();
  const ruleId = await withRule(db);
  setEvent(raw, db, EVENT_ON);

  const page = await json(await send(appAs(db, 'plain'), 'GET', '/api/products/we-a1'));
  assert.equal(page.success ?? true, true, JSON.stringify(page).slice(0, 300));
  const product = page.product ?? page;
  assert.equal(product.display_price_iqd, 1_750_000, 'the product page quotes the event price');
  assert.ok(!product.display_pro_iqd || product.display_pro_iqd === 1_750_000, 'no PRO teaser below the event price');

  cartLine(raw, 'ci_1', 'plain', 'p_a1', 1);
  const plain = appAs(db, 'plain');
  const cart = await json(await send(plain, 'GET', '/api/cart'));
  assert.equal(cart.success, true);
  assert.equal(cart.items[0].unit_price_iqd, 1_750_000, 'the cart charges what the page said');
  assert.equal(cart.membership.winter_event, true, 'the saving is named as the event\'s');
  assert.equal(cart.membership.discount_total_iqd, 100_000);
  assert.equal(cart.membership.lines[0].rule_id, ruleId);

  const quote = await json(await send(plain, 'POST', '/api/orders/quote', checkoutBody('a_plain')));
  assert.equal(quote.success, true, JSON.stringify(quote).slice(0, 400));
  assert.equal(quote.quote.subtotal_iqd, 1_750_000);
  assert.equal(quote.quote.membership_benefits.winter_event, true);
  assert.equal(quote.quote.membership_benefits.discount_total_iqd, 100_000);
  assert.equal(quote.quote.tier.tier, 'free', 'the customer is NOT made PRO anywhere');

  const placed = await json(await send(plain, 'POST', '/api/orders', orderBody('a_plain')));
  assert.equal(placed.success, true, JSON.stringify(placed).slice(0, 400));
  await Promise.all(pending.splice(0));
  const order = raw.prepare('SELECT * FROM orders WHERE id = ?').get(placed.order.id) as Record<string, unknown>;
  assert.equal(order.membership_tier_snapshot, 'free', 'the tier on the order is still the real one');
  assert.equal(order.membership_discount_iqd, 100_000);
  assert.equal(order.priority, 1, 'the priority lane');
  assert.equal(order.fulfillment_service, 'pro_priority', 'the priority lane — not the 12-hour SLA');
  const snap = JSON.parse(String(order.benefit_snapshot));
  assert.equal(snap.winter_event.free_return_14, true);
  assert.equal(snap.lines[0].rule_id, ruleId);
  const item = raw.prepare('SELECT * FROM order_items WHERE order_id = ?').get(placed.order.id) as Record<string, unknown>;
  assert.equal(item.membership_rule_id, ruleId);

  // The returns door answers with the order's own fourteen days — after the event has ended, too.
  setEvent(raw, db, null);
  const returns = await json(await send(plain, 'GET', `/api/returns?orderId=${encodeURIComponent(String(placed.order.id))}`));
  assert.equal(returns.success, true, JSON.stringify(returns).slice(0, 300));
  assert.deepEqual(returns.terms, { window_days: 14, free_return: true, winter_event: true });
});

test('a restricted account during the event pays the regular price and keeps seven days and the standard lane', async () => {
  const { raw, db } = setup();
  await withRule(db);
  setEvent(raw, db, EVENT_ON);
  raw.exec(`INSERT INTO restriction_cases (id,user_id,kind,state,reason,benefit_flags) VALUES
    ('rc1','plain','fraud','active','test','["proPricing","proServicesDiscount","proFreeReturn14","priorityService"]')`);
  cartLine(raw, 'ci_r', 'plain', 'p_a1', 1);
  const plain = appAs(db, 'plain');
  const cart = await json(await send(plain, 'GET', '/api/cart'));
  assert.equal(cart.success, true);
  assert.equal(cart.items[0].unit_price_iqd, 1_850_000, 'the event rule does not lift a proPricing case');
  const quote = await json(await send(plain, 'POST', '/api/orders/quote', checkoutBody('a_plain')));
  assert.equal(quote.success, true, JSON.stringify(quote).slice(0, 400));
  assert.equal(quote.quote.subtotal_iqd, 1_850_000);
  const placed = await json(await send(plain, 'POST', '/api/orders', orderBody('a_plain')));
  assert.equal(placed.success, true, JSON.stringify(placed).slice(0, 400));
  await Promise.all(pending.splice(0));
  const order = raw.prepare('SELECT * FROM orders WHERE id = ?').get(placed.order.id) as Record<string, unknown>;
  assert.equal(order.membership_discount_iqd, 0);
  assert.equal(order.priority, 0, 'a priorityService case keeps the standard lane');
  const snap = JSON.parse(String(order.benefit_snapshot));
  assert.equal(snap.winter_event?.free_return_14 ?? false, false, 'a proFreeReturn14 case is not stamped 14 days');
  const returns = await json(await send(plain, 'GET', `/api/returns?orderId=${encodeURIComponent(String(placed.order.id))}`));
  assert.equal(returns.success, true, JSON.stringify(returns).slice(0, 300));
  assert.deepEqual(returns.terms, { window_days: 7, free_return: false });
});

test('a guest sees the event price too, and the event never reaches a typed PRO price', async () => {
  const { raw, db } = setup();
  await withRule(db);
  setEvent(raw, db, EVENT_ON);

  const guestPage = await json(await send(appAs(db, null), 'GET', '/api/products/we-a1'));
  assert.equal((guestPage.product ?? guestPage).display_price_iqd, 1_750_000);

  // A typed pro_price_iqd of 300,000 is PRO's alone (it needs the approved-address check): no rule covers it.
  cartLine(raw, 'ci_t', 'plain', 'p_typed', 1);
  const cart = await json(await send(appAs(db, 'plain'), 'GET', '/api/cart'));
  assert.equal(cart.items[0].unit_price_iqd, 500_000, 'the regular price: no typed PRO number for the event');
});

test('without the event a non-member pays the regular price and keeps seven days and the standard lane', async () => {
  const { raw, db } = setup();
  await withRule(db);
  setEvent(raw, db, { ...EVENT_ON, perks: { ...EVENT_ON.perks, membershipFreeForAll: false } });

  cartLine(raw, 'ci_1', 'plain', 'p_a1', 1);
  const plain = appAs(db, 'plain');
  const cart = await json(await send(plain, 'GET', '/api/cart'));
  assert.equal(cart.items[0].unit_price_iqd, 1_850_000);
  assert.equal(cart.membership.winter_event, undefined);

  const placed = await json(await send(plain, 'POST', '/api/orders', orderBody('a_plain')));
  assert.equal(placed.success, true, JSON.stringify(placed).slice(0, 400));
  await Promise.all(pending.splice(0));
  const order = raw.prepare('SELECT * FROM orders WHERE id = ?').get(placed.order.id) as Record<string, unknown>;
  assert.equal(order.priority, 0);
  assert.equal(order.fulfillment_service, 'standard');
  assert.equal(JSON.parse(String(order.benefit_snapshot)).winter_event, undefined);
  const returns = await json(await send(plain, 'GET', `/api/returns?orderId=${encodeURIComponent(String(placed.order.id))}`));
  assert.deepEqual(returns.terms, { window_days: 7, free_return: false });
});

test('an active PRO during the event is priced and labelled as their own PRO, never twice', async () => {
  const { raw, db } = setup();
  await withRule(db);
  setEvent(raw, db, EVENT_ON);

  cartLine(raw, 'ci_p', 'promem', 'p_a1', 1);
  const pro = appAs(db, 'promem');
  const cart = await json(await send(pro, 'GET', '/api/cart'));
  assert.equal(cart.items[0].unit_price_iqd, 1_750_000, 'one discount — the event does not stack on PRO');
  assert.equal(cart.membership.winter_event, undefined, 'their own PRO, by name');
  const quote = await json(await send(pro, 'POST', '/api/orders/quote', checkoutBody('a_pro')));
  assert.equal(quote.quote.membership_benefits.winter_event, undefined);
  assert.equal(quote.quote.membership_benefits.discount_total_iqd, 100_000);
});
