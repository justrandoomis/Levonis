/**
 * «مهرجان الشتاء» — THE DELIVERY PERKS, END TO END (owner, 2026-12-05; DECISIONS row 386).
 *
 *   freeHomeDelivery  the home delivery fee is 0 (the engine's `independentFreeDelivery`, waiver 'promotion')
 *   noCourierTax      no courier (cash-on-delivery) tax: recorded as a full exemption, source 'winter_event'
 *   noPrinterAdvance  no 50,000 printer advance: no note, nothing required from the wallet
 *
 * Run through the REAL quote and checkout routes against real migrations (the pattern of
 * tests/checkoutPayment.test.ts), and checked again before the start, after `ends_at`, and with the
 * switch off — where everything must be exactly as it was. Only the three delivery perks are switched
 * on here, so the membership perks (another fork's) cannot move a figure this file asserts.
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
import { orderRoutes } from '../worker/routes/orders';
import { cartRoutes } from '../worker/routes/cart';
import { acceptedPolicies } from './lib/policies';
import { resetPolicyCorpusMemo } from '../worker/lib/policySync';
import { PRINTER_STANDARD_DELIVERY_POLICY } from '../packages/shipping/src/printerDeliveryPolicy';
import { autoPublishFromEnv } from './fixtures/autoPublish';
import { deliveryFee, type ServicesOffer } from '../src/components/product/printerServicesModel';
import { systemPrompt, winterEventFacts } from '../worker/lib/assist/ai/claude';
import { activeEventFrom } from '../packages/pricing/src/winterEvent';

const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

/** Only the delivery perks: the event this file is about. */
const DELIVERY_PERKS = {
  freeHomeDelivery: true,
  noCourierTax: true,
  noPrinterAdvance: true,
  noFilamentLimit: false,
  pauseMemberships: false,
};

type EventState = 'none' | 'active' | 'before_start' | 'after_end' | 'disabled';

function eventValue(state: EventState): string | null {
  const now = Date.now();
  switch (state) {
    case 'none':
      return null;
    case 'active':
      return JSON.stringify({ enabled: true, starts_at: iso(now - 24 * HOUR), ends_at: null, perks: DELIVERY_PERKS });
    case 'before_start':
      return JSON.stringify({ enabled: true, starts_at: iso(now + 24 * HOUR), ends_at: null, perks: DELIVERY_PERKS });
    case 'after_end':
      return JSON.stringify({ enabled: true, starts_at: iso(now - 48 * HOUR), ends_at: iso(now - HOUR), perks: DELIVERY_PERKS });
    case 'disabled':
      return JSON.stringify({ enabled: false, starts_at: iso(now - 24 * HOUR), ends_at: null, perks: DELIVERY_PERKS });
  }
}

function setup(state: EventState) {
  resetPolicyCorpusMemo();
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');
  const dir = join(ROOT, 'migrations');
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) raw.exec(readFileSync(join(dir, f), 'utf8'));
  raw.exec(`UPDATE admin_settings SET value = '{"paused":false,"since":null}' WHERE key = 'proPause'`);
  raw.exec(`
    INSERT INTO users (id,name,email,password_hash,role) VALUES
      ('buyer','Sara','s@x.co','h','customer'),
      ('poor','Zaid','z@x.co','h','customer');
    INSERT INTO addresses (id,user_id,label,name,phone,address,landmark,is_default) VALUES
      ('addr_b','buyer','Home','Sara','+9647701234567','Baghdad, Karrada 12','',1),
      ('addr_z','poor','Home','Zaid','+9647705556667','Najaf, Kufa 2','',1);
    -- 'buyer' holds $1,000 (1,500,000 IQD at the official 1,500); 'poor' holds nothing at all.
    INSERT INTO wallet_transactions (id,user_id,type,currency,amount,status) VALUES
      ('dep_b','buyer','deposit','USD',100000,'approved');
  `);
  raw.exec(`
    INSERT INTO products (id,slug,name,name_ar,price_iqd,status,stock,options,colors,selling_type,sale_types,preorder_transports,direct_surcharge_iqd,images) VALUES
      ('p_x1','x1-printer','Printer X1','طابعة X1',899000,'active',5,'[]','[]','direct_sale','["direct_sale"]','[]',NULL,'[]'),
      ('p_pla','pla-basic','PLA Basic','PLA أساسي',25000,'active',50,'[]','[]','direct_sale','["direct_sale"]','[]',NULL,'[]');
    INSERT INTO product_catalogs (product_id, catalog_id, position) VALUES ('p_x1','cat_printers_fdm',0);
  `);
  const value = eventValue(state);
  if (value !== null) raw.prepare(`INSERT OR REPLACE INTO admin_settings (key, value) VALUES ('winterEvent', ?)`).run(value);
  return { raw, db: new SqliteD1(raw) as unknown as D1Database };
}

function cartLine(raw: DatabaseSync, id: string, user: string, productId: string, qty = 1) {
  raw
    .prepare(
      `INSERT INTO cart_items (id,user_id,product_id,option_id,option_value_ids,color_id,shipping_method_id,transport_method,warranty_plan_id,qty)
       VALUES (?,?,?,'','[]','','','','',?)`
    )
    .run(id, user, productId, qty);
}

function appAs(db: D1Database, userId: string) {
  const a = new Hono<AppContext>();
  a.use('*', async (c, next) => {
    c.set('user', { id: userId, role: 'customer', email: `${userId}@x.co`, username: userId } as never);
    c.env = { DB: db } as never;
    await next();
  });
  a.use('*', autoPublishFromEnv);
  a.route('/api/orders', orderRoutes);
  a.route('/api/cart', cartRoutes);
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
const post = (a: ReturnType<typeof appAs>, path: string, body: unknown) =>
  a.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, undefined, ctx);
const quoteBody = (addressId: string, paymentMethodId: string, over: Record<string, unknown> = {}) => ({
  addressId,
  deliveryMethodId: 'standard',
  paymentMethodId,
  useWallet: false,
  usePoints: false,
  itemIds: [],
  ...over,
});
let seq = 0;
const orderBody = (addressId: string, paymentMethodId: string, over: Record<string, unknown> = {}) => ({
  ...quoteBody(addressId, paymentMethodId, over),
  idempotencyKey: `winter-${Date.now()}-${++seq}`,
  policyAcceptance: acceptedPolicies(),
  printerStandardDeliveryAcceptance: { version: PRINTER_STANDARD_DELIVERY_POLICY.version, accepted: true },
});

/** A printer, home delivery, cash at the door — the order every one of the three perks touches. */
async function printerCashQuote(state: EventState) {
  const { db, raw } = setup(state);
  cartLine(raw, 'ci1', 'buyer', 'p_x1');
  return (await json(await post(appAs(db, 'buyer'), '/api/orders/quote', quoteBody('addr_b', 'cash')))).quote;
}

/** Today's behaviour (tests/checkoutPayment.test.ts): 10,000 printer delivery, 3,000 courier tax, 50,000 advance. */
function assertNormal(q: Record<string, any>, label: string) {
  assert.equal(q.winter_event, null, `${label}: no event on the quote`);
  assert.equal(q.shipping.total_iqd, 10_000, `${label}: the printer's delivery fee`);
  assert.notEqual(q.shipping.waiver_source, 'promotion', `${label}: nothing waived by a promotion`);
  assert.equal(q.cod_tax_iqd, 3_000, `${label}: the courier tax`);
  assert.equal(q.cod_tax_exemption_iqd, 0, `${label}: no exemption`);
  assert.equal(q.notes.printer_home_delivery_iqd, 50_000, `${label}: the advance note`);
  assert.equal(q.wallet.required_advance_iqd, 50_000, `${label}: the advance is required`);
  assert.equal(q.total_iqd, 899_000 + 10_000 + 3_000, label);
}

// ------------------------------------------------------------- event on

test('during the event: a printer home delivery costs 0, no courier tax, no advance — and the quote says why', async () => {
  const q = await printerCashQuote('active');
  assert.equal(q.winter_event?.active, true);
  assert.equal(q.winter_event.perks.freeHomeDelivery, true);
  assert.equal(q.shipping.total_iqd, 0, 'the delivery fee is waived');
  assert.equal(q.shipping.total_before_waiver_iqd, 10_000, 'the fee it waived is still on the quote');
  assert.equal(q.shipping.waiver_source, 'promotion', '«توصيل مجاني — مهرجان الشتاء»');
  assert.equal(q.cod_tax_iqd, 0, 'no courier tax at the door');
  assert.equal(q.cod_tax_before_exemption_iqd, 3_000, 'the courier sheet still reconciles: the tax, then its exemption');
  assert.equal(q.cod_tax_exemption_iqd, 3_000);
  assert.equal(q.membership_benefits?.cod_tax?.exemption_source, 'winter_event', 'never misattributed to a membership');
  assert.equal(q.notes.printer_home_delivery_iqd, null, 'no advance note');
  assert.equal(q.wallet.required_advance_iqd, 0, 'no advance required');
  assert.equal(q.total_iqd, 899_000);
  assert.ok(!q.blockers.includes('ADVANCE_NOT_COVERED'));
  await Promise.allSettled(pending);
});

test('during the event: an account whose case gates freeDelivery / codTaxExemption pays both, as a member with that case would', async () => {
  const { db, raw } = setup('active');
  raw.exec(`INSERT INTO restriction_cases (id,user_id,kind,state,reason,benefit_flags) VALUES
    ('rc1','buyer','fraud','active','test','["freeDelivery","codTaxExemption"]')`);
  cartLine(raw, 'ci1', 'buyer', 'p_x1');
  const q = (await json(await post(appAs(db, 'buyer'), '/api/orders/quote', quoteBody('addr_b', 'cash')))).quote;
  assert.equal(q.winter_event?.active, true, 'the event is on');
  assert.equal(q.shipping.total_iqd, 10_000, 'a freeDelivery case is not waived by the event');
  assert.notEqual(q.shipping.waiver_source, 'promotion');
  assert.equal(q.cod_tax_iqd, 3_000, 'a codTaxExemption case still pays the courier tax');
  assert.equal(q.cod_tax_exemption_iqd, 0);
  assert.equal(q.wallet.required_advance_iqd, 0, 'the advance is not a membership benefit: no case names it');
  await Promise.allSettled(pending);
});

// The free-delivery MINIMUM (owner, 2026-12-05): 100,000 by default — four PLA spools reach it, one does not.
test('during the event: an ordinary (non-printer) home delivery is free too, from the 100,000 minimum', async () => {
  for (const [state, qty, fee] of [['none', 4, 5_000], ['active', 4, 0], ['active', 1, 5_000]] as const) {
    const { db, raw } = setup(state);
    cartLine(raw, 'ci1', 'buyer', 'p_pla', qty);
    const q = (await json(await post(appAs(db, 'buyer'), '/api/orders/quote', quoteBody('addr_b', 'cash')))).quote;
    assert.equal(q.shipping.total_iqd, fee, `${state} × ${qty}`);
  }
});

test('during the event: a customer with an EMPTY wallet can order a printer cash on delivery; before it, the advance refuses them', async () => {
  // Normal: 50,000 advance and an empty wallet — the quote blocks and the order door refuses.
  {
    const { db, raw } = setup('none');
    cartLine(raw, 'ci1', 'poor', 'p_x1');
    const a = appAs(db, 'poor');
    const q = (await json(await post(a, '/api/orders/quote', quoteBody('addr_z', 'cash')))).quote;
    assert.ok(q.blockers.includes('ADVANCE_NOT_COVERED'), JSON.stringify(q.blockers));
    const placed = await post(a, '/api/orders', orderBody('addr_z', 'cash'));
    assert.notEqual(placed.status, 200, 'refused without the advance');
  }
  // The event: no advance, so nothing to cover — the order is placed with 0 delivery and 0 courier tax.
  {
    const { db, raw } = setup('active');
    cartLine(raw, 'ci1', 'poor', 'p_x1');
    const a = appAs(db, 'poor');
    const q = (await json(await post(a, '/api/orders/quote', quoteBody('addr_z', 'cash')))).quote;
    assert.ok(!q.blockers.includes('ADVANCE_NOT_COVERED'), JSON.stringify(q.blockers));
    const placed = await json(await post(a, '/api/orders', orderBody('addr_z', 'cash')));
    assert.equal(placed.success, true, JSON.stringify(placed));
    assert.equal(placed.order.cod_tax_iqd, 0);
    assert.equal(placed.order.total_iqd, 899_000);
    const row = raw
      .prepare('SELECT shipping_iqd, cod_tax_iqd, cod_tax_before_exemption_iqd, cod_tax_exemption_iqd, referral_delivery_waived, benefit_snapshot FROM orders WHERE id = ?')
      .get(placed.order.id) as Record<string, any>;
    assert.equal(row.shipping_iqd, 0);
    assert.equal(row.cod_tax_iqd, 0);
    assert.equal(row.cod_tax_before_exemption_iqd, 3_000);
    assert.equal(row.cod_tax_exemption_iqd, 3_000);
    assert.equal(row.referral_delivery_waived, 1, "the engine's 'promotion' waiver, as recorded for any promotion");
    const snap = JSON.parse(row.benefit_snapshot);
    assert.equal(snap.shipping?.promotion, 'winter_event', 'the order says which promotion waived its delivery');
    assert.equal(snap.cod_tax?.exemption_source, 'winter_event');
  }
  await Promise.allSettled(pending);
});

test('store pickup during the event: nothing to waive, nothing invented', async () => {
  const { db, raw } = setup('active');
  cartLine(raw, 'ci1', 'buyer', 'p_x1');
  const q = (await json(await post(appAs(db, 'buyer'), '/api/orders/quote', quoteBody('addr_b', 'cash', { deliveryMethodId: 'pickup' })))).quote;
  assert.equal(q.shipping.total_iqd, 0);
  assert.equal(q.cod_tax_iqd, 0);
  assert.equal(q.notes.printer_home_delivery_iqd, null);
  assert.equal(q.wallet.required_advance_iqd, 0);
});

// ------------------------------------------------- event not in force

test('no event, before its start, after its ends_at, and switched off: everything as it always was', async () => {
  for (const state of ['none', 'before_start', 'after_end', 'disabled'] as const) {
    assertNormal(await printerCashQuote(state), state);
  }
  await Promise.allSettled(pending);
});

test('one perk at a time: each switch moves only its own figure', async () => {
  const only = async (perk: 'freeHomeDelivery' | 'noCourierTax' | 'noPrinterAdvance') => {
    const { db, raw } = setup('none');
    const perks = { ...DELIVERY_PERKS, freeHomeDelivery: false, noCourierTax: false, noPrinterAdvance: false, [perk]: true };
    raw
      .prepare(`INSERT OR REPLACE INTO admin_settings (key, value) VALUES ('winterEvent', ?)`)
      .run(JSON.stringify({ enabled: true, starts_at: iso(Date.now() - HOUR), ends_at: null, perks }));
    cartLine(raw, 'ci1', 'buyer', 'p_x1');
    return (await json(await post(appAs(db, 'buyer'), '/api/orders/quote', quoteBody('addr_b', 'cash')))).quote;
  };
  const delivery = await only('freeHomeDelivery');
  assert.equal(delivery.shipping.total_iqd, 0);
  assert.equal(delivery.cod_tax_iqd, 3_000);
  assert.equal(delivery.wallet.required_advance_iqd, 50_000);

  const tax = await only('noCourierTax');
  assert.equal(tax.shipping.total_iqd, 10_000);
  assert.equal(tax.cod_tax_iqd, 0);
  assert.equal(tax.wallet.required_advance_iqd, 50_000);

  const advance = await only('noPrinterAdvance');
  assert.equal(advance.shipping.total_iqd, 10_000);
  assert.equal(advance.cod_tax_iqd, 3_000);
  assert.equal(advance.wallet.required_advance_iqd, 0);
  assert.equal(advance.notes.printer_home_delivery_iqd, null);
});

// ------------------------------------------------------- the words around it

test('the product page: Economy reads free while the event waives it; Personal and pickup are untouched', () => {
  const offer = { delivery: { economy: 10_000, personal: 35_000 }, pickup: null } as unknown as ServicesOffer;
  assert.equal(deliveryFee(offer, 'economy'), 10_000);
  assert.equal(deliveryFee(offer, 'economy', true), 0);
  assert.equal(deliveryFee(offer, 'personal', true), 35_000, 'a premium no free-delivery rule takes off');
  const unpriced = { delivery: { economy: null, personal: 35_000 } } as unknown as ServicesOffer;
  assert.equal(deliveryFee(unpriced, 'economy', true), null, 'free never makes an unpriced Economy choosable');
});

test('the support chat prompt: the event overrides the fee facts only while it runs', () => {
  const now = Date.now();
  const on = activeEventFrom({ enabled: true, starts_at: iso(now - HOUR), ends_at: null, perks: DELIVERY_PERKS }, now);
  assert.ok(on);
  const facts = winterEventFacts(on).join('\n');
  assert.match(facts, /home delivery is free on orders whose items total 100,000 IQD or more/);
  assert.match(facts, /No cash-on-delivery collection fee/);
  assert.match(facts, /No deposit/);
  assert.ok(systemPrompt('ar', false, false, on).includes('# Winter Event (temporary)'));
  assert.equal(systemPrompt('ar', false, false, null), systemPrompt('ar', false, false), 'no event: the prompt (and its cache) unchanged');
  assert.deepEqual(winterEventFacts(null), []);
  const membershipOnly = activeEventFrom(
    { enabled: true, starts_at: iso(now - HOUR), ends_at: null, perks: { ...DELIVERY_PERKS, freeHomeDelivery: false, noCourierTax: false, noPrinterAdvance: false } },
    now
  );
  assert.deepEqual(winterEventFacts(membershipOnly), [], 'no delivery perk on: nothing to override');
});
