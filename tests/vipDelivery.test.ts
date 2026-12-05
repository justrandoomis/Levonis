/**
 * «توصيل VIP» (owner, 2026-12-05; DECISIONS row 386) — the paid upgrade that replaces the paused Personal
 * delivery, permanently and on every order. It is an EXTRA on top of the normal delivery (owner's corrected
 * ruling, 2026-12-05): the order is priced as standard delivery would price it (per governorate, a printer's
 * own Economy fee, every waiver standard earns), then the method's own `price_iqd` (8,000 shipped) is added.
 * NOTHING takes anything off the extra — not the Winter Event's free home delivery, not a membership rule,
 * not the wallet rule, not a delivery code. The pure engine first, then the real quote and order doors.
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
import { orderRoutes } from '../worker/routes/orders';
import { cartRoutes } from '../worker/routes/cart';
import { acceptedPolicies } from './lib/policies';
import { resetPolicyCorpusMemo } from '../worker/lib/policySync';
import { PRINTER_STANDARD_DELIVERY_POLICY } from '../packages/shipping/src/printerDeliveryPolicy';
import { autoPublishFromEnv } from './fixtures/autoPublish';
import { couponDeliveryBase, quoteShipping, type ShippingConfig } from '../packages/shipping/src/shipping';
import { SETTING_DEFAULTS, withVipDelivery, type DeliveryMethod } from '../worker/lib/settings';
import { servicesForMethod } from '../worker/lib/printerServices';

/* ------------------------------------------------------------------ the engine */

const CONFIG: ShippingConfig = {
  ordinary_iqd: 8_000,
  pro_threshold_iqd: 75_000,
  prime_threshold_iqd: 150_000,
  printer_small_iqd: 25_000,
  printer_large_iqd: 50_000,
  pro_waiver_covers: 'all',
  prime_waiver_covers: 'ordinary_only',
  carton_threshold_spools: 3,
  carton_fee_iqd: 5_000,
  printer_advance_required: true,
  protected_iqd: 4_000,
} as ShippingConfig;

const PLAIN = [{ product_id: 'p_pla', qty: 1, size_class: 'ordinary' as const }];
const PRINTER_D3 = [{
  product_id: 'p_x1', qty: 1, is_printer: true, size_class: 'printer_large' as const,
  printer_service: { delivery: 'economy' as const, delivery_class: 'd3', economy_iqd: 15_000, personal_iqd: 25_000 },
}];
const quoteOf = (method: 'standard' | 'vip', over: Partial<Parameters<typeof quoteShipping>[0]> = {}) =>
  quoteShipping({
    items: PLAIN, deliveryMethod: method, merchandiseIqd: 50_000, tier: 'free', tierActive: false,
    atApprovedDefaultAddress: false, config: { ...CONFIG, ordinary_iqd: 5_000 }, vipExtraIqd: 8_000, ...over,
  });

test('VIP = the normal delivery + 8,000: standard 5,000 → VIP 13,000, printer d3 Economy 15,000 → VIP 23,000', () => {
  assert.equal(quoteOf('standard').total_iqd, 5_000);
  const plain = quoteOf('vip', { protectedDelivery: true });
  assert.equal(plain.total_iqd, 13_000);
  assert.equal(plain.total_before_waiver_iqd, 13_000);
  assert.deepEqual(plain.components.map((c) => [c.kind, c.fee_iqd, c.waived]), [['ordinary', 5_000, false], ['vip', 8_000, false]], 'two lines: the normal part and the extra; no protected add-on');
  assert.equal(quoteOf('standard', { items: PRINTER_D3 }).total_iqd, 15_000);
  const printer = quoteOf('vip', { items: PRINTER_D3, merchandiseIqd: 900_000 });
  assert.equal(printer.total_iqd, 23_000, 'the printer keeps its own Economy fee');
  assert.deepEqual(printer.components.map((c) => [c.kind, c.fee_iqd]), [['printer_service', 15_000], ['vip', 8_000]]);
  assert.equal(quoteOf('vip', { vipExtraIqd: 12_000 }).total_iqd, 17_000, 'the owner’s edited extra');
});

test('the Winter Event: items ≥ the minimum → the normal part is free and only the 8,000 is paid; below → normal + 8,000', () => {
  const free = quoteOf('vip', { independentFreeDelivery: true, merchandiseIqd: 150_000 });
  assert.equal(free.total_iqd, 8_000);
  assert.equal(free.total_before_waiver_iqd, 13_000);
  assert.equal(free.waiver_source, 'promotion');
  assert.equal(free.components.find((c) => c.kind === 'vip')!.waived, false);
  assert.equal(free.components.find((c) => c.kind === 'ordinary')!.waived, true);
  // Below the minimum the caller passes no event waiver (orders.ts judges the items against `freeDeliveryMinIqd`).
  assert.equal(quoteOf('vip', { merchandiseIqd: 99_000 }).total_iqd, 13_000);
});

test('nothing takes anything off the extra: a PRO rule, PREMIUM, the wallet rule, a delivery code', () => {
  const eligible = { applied: true, eligible: true, reason: 'applied', rule_id: 'r1', threshold_iqd: 0, basis_iqd: 2_000_000, max_subsidy_iqd: null } as never;
  for (const over of [
    { tier: 'pro' as const, tierActive: true, proShippingEntitled: true, atApprovedDefaultAddress: true, membershipShipping: eligible },
    { tier: 'prime' as const, tierActive: true, premiumShippingEntitled: true, membershipShipping: eligible },
    { walletFreeDelivery: true },
  ]) {
    const q = quoteOf('vip', { merchandiseIqd: 2_000_000, ...over });
    assert.ok(q.total_iqd >= 8_000, JSON.stringify(Object.keys(over)));
    assert.equal(q.components.find((c) => c.kind === 'vip')!.waived, false);
    assert.equal(q.components.find((c) => c.kind === 'vip')!.fee_iqd, 8_000);
  }
  const wallet = quoteOf('vip', { walletFreeDelivery: true, merchandiseIqd: 150_000 });
  assert.equal(wallet.total_iqd, 8_000, 'the wallet rule frees the normal part only');
  assert.equal(wallet.wallet_waiver_iqd, 5_000);
  assert.equal(couponDeliveryBase(quoteOf('vip')), 5_000, 'a delivery code reaches the normal part, never the extra');
  assert.equal(couponDeliveryBase(quoteOf('vip', { independentFreeDelivery: true })), 0, 'a free normal part leaves a code nothing');
});

test('VIP keeps the delivery policy doors: a stopped governorate is not served', () => {
  const policy = { ...(SETTING_DEFAULTS as Record<string, unknown>).deliveryPolicy as object, governorates: { basra: { stopped: true } } } as never;
  const q = quoteOf('vip', { deliveryPolicy: policy, governorate: 'basra' });
  assert.equal(q.delivery_unavailable, 'governorate_stopped');
  assert.ok(q.needs_config.some((n) => n.endsWith(':stopped')));
});

/* ------------------------------------------------------------------ the method list */

test('VIP replaces Personal in the shipped method list and on a configured shop', () => {
  const shipped = SETTING_DEFAULTS.checkoutDeliveryMethods as DeliveryMethod[];
  assert.deepEqual(shipped.map((m) => m.id), ['standard', 'vip', 'pickup']);
  const vip = shipped.find((m) => m.id === 'vip')!;
  assert.equal(vip.price_iqd, 8_000);
  assert.equal(vip.titleAr, 'توصيل VIP');
  assert.equal(vip.titleCkb, 'گەیاندنی VIP');
  assert.equal(vip.descAr, 'إضافة فوق سعر التوصيل العادي: حماية كاملة للطرد الخارجي وعناية إضافية');
  assert.equal(vip.descEn, 'Added on top of the normal delivery fee: full outer-package protection and extra care');
  assert.notEqual(vip.descCkb, vip.descAr, 'Sorani is its own sentence');

  const stored = [
    { id: 'standard', price_iqd: 5000 },
    { id: 'personal', price_iqd: 10000 },
    { id: 'pickup', price_iqd: 0 },
  ];
  const read = withVipDelivery(stored) as Array<{ id: string; price_iqd: number }>;
  assert.deepEqual(read.map((m) => m.id), ['standard', 'vip', 'pickup'], 'Personal leaves, VIP comes in after standard');
  const edited = withVipDelivery([{ id: 'standard', price_iqd: 5000 }, { id: 'vip', price_iqd: 9000 }]) as Array<{ id: string; price_iqd: number }>;
  assert.equal(edited.find((m) => m.id === 'vip')!.price_iqd, 9000, 'the owner’s own VIP price is kept');
  assert.equal(withVipDelivery('junk'), 'junk');
  const broken = withVipDelivery([{ id: 'vip', price_iqd: -5 }, { id: 'standard', price_iqd: 5000 }]) as Array<{ id: string; price_iqd: number }>;
  assert.equal(broken.find((m) => m.id === 'vip')!.price_iqd, 8_000, 'an unusable VIP price reads as the shipped 8,000');
});

test('a serviced printer on VIP keeps its Economy delivery and fee (the extra is a separate line)', () => {
  const services = { fee_iqd: 50_000, delivery_fee_iqd: 10_000, selection: { delivery: 'economy', warranty: 'w12' } } as never;
  assert.equal(servicesForMethod(services, 'vip'), services);
  assert.equal(servicesForMethod(services, 'standard'), services);
  const pickup = servicesForMethod(services, 'pickup') as Record<string, unknown> & { selection: { delivery: string } };
  assert.equal('delivery_fee_iqd' in pickup, false);
  assert.equal(pickup.selection.delivery, 'pickup');
  assert.equal(servicesForMethod(services, 'personal'), null, 'the old Personal method is not a printer method');
});

/* ------------------------------------------------------------------ through the doors */

const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

function setup(opts: { event?: boolean; pro?: boolean } = {}) {
  resetPolicyCorpusMemo();
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');
  const dir = join(ROOT, 'migrations');
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) raw.exec(readFileSync(join(dir, f), 'utf8'));
  raw.exec(`UPDATE admin_settings SET value = '{"paused":false,"since":null}' WHERE key = 'proPause'`);
  raw.exec(`
    INSERT INTO users (id,name,email,password_hash,role) VALUES ('buyer','Sara','s@x.co','h','customer');
    INSERT INTO addresses (id,user_id,label,name,phone,address,landmark,is_default) VALUES
      ('addr_b','buyer','Home','Sara','+9647701234567','Baghdad, Karrada 12','',1);
    INSERT INTO wallet_transactions (id,user_id,type,currency,amount,status) VALUES ('dep_b','buyer','deposit','USD',200000,'approved');
    INSERT INTO products (id,slug,name,name_ar,price_iqd,status,stock,options,colors,selling_type,sale_types,preorder_transports,direct_surcharge_iqd,images) VALUES
      ('p_x1','x1-printer','Printer X1','طابعة X1',899000,'active',5,'[]','[]','direct_sale','["direct_sale"]','[]',NULL,'[]'),
      ('p_pla','pla-basic','PLA Basic','PLA أساسي',25000,'active',50,'[]','[]','direct_sale','["direct_sale"]','[]',NULL,'[]');
    INSERT INTO product_catalogs (product_id, catalog_id, position) VALUES ('p_x1','cat_printers_fdm',0);
  `);
  if (opts.pro) {
    raw.exec(`
      INSERT INTO approved_addresses (id,user_id,version,name,phone_e164,address,landmark,state)
        VALUES ('ap1','buyer',1,'Sara','+9647701234567','Baghdad, Karrada 12','','approved');
      INSERT INTO memberships (id,user_id,plan_id,tier,state,duration_months,price_paid_iqd,starts_at,expires_at) VALUES
        ('m_pro','buyer','pro_12mo','pro','active',12,499000,'2026-01-01T00:00:00.000Z','2099-01-01T00:00:00.000Z');
    `);
  }
  if (opts.event) {
    raw.prepare(`INSERT OR REPLACE INTO admin_settings (key, value) VALUES ('winterEvent', ?)`).run(
      JSON.stringify({ enabled: true, starts_at: iso(Date.now() - 24 * HOUR), ends_at: null, perks: { freeHomeDelivery: true, noCourierTax: true, noPrinterAdvance: true, noFilamentLimit: false, pauseMemberships: false } })
    );
  }
  return { raw, db: new SqliteD1(raw) as unknown as D1Database };
}

function cartLine(raw: DatabaseSync, id: string, productId: string, qty = 1) {
  raw
    .prepare(
      `INSERT INTO cart_items (id,user_id,product_id,option_id,option_value_ids,color_id,shipping_method_id,transport_method,warranty_plan_id,qty)
       VALUES (?,'buyer',?,'','[]','','','','',?)`
    )
    .run(id, productId, qty);
}

function app(db: D1Database) {
  const a = new Hono<AppContext>();
  a.use('*', async (c, next) => {
    c.set('user', { id: 'buyer', role: 'customer', email: 'buyer@x.co', username: 'buyer' } as never);
    c.env = { DB: db } as never;
    await next();
  });
  a.use('*', autoPublishFromEnv);
  a.route('/api/orders', orderRoutes);
  a.route('/api/cart', cartRoutes);
  a.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ success: false, error: err.message, code: err.code, details: err.details ?? null }, err.status as 400);
    throw err;
  });
  return a;
}

const pending: Promise<unknown>[] = [];
const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p.catch(() => undefined)); }, passThroughOnException() {} } as unknown as ExecutionContext;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (res: Response) => (await res.json()) as Record<string, any>;
const post = (a: Hono<AppContext>, path: string, body: unknown) =>
  a.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, undefined, ctx);
const body = (deliveryMethodId: string, over: Record<string, unknown> = {}) => ({
  addressId: 'addr_b', deliveryMethodId, paymentMethodId: 'wallet', useWallet: true, usePoints: false, itemIds: [], ...over,
});
let seq = 0;
const orderBody = (deliveryMethodId: string) => ({
  ...body(deliveryMethodId),
  idempotencyKey: `vip-${Date.now()}-${++seq}`,
  policyAcceptance: acceptedPolicies(),
  printerStandardDeliveryAcceptance: { version: PRINTER_STANDARD_DELIVERY_POLICY.version, accepted: true },
});

const feeOf = (q: { delivery_method_fees: Array<{ id: string; fee_iqd: number | null }> }, id: string) =>
  q.delivery_method_fees.find((f) => f.id === id)!.fee_iqd;

test('a plain cart and a printer cart: VIP quotes the standard figure + 8,000, the same on its card and in the summary', async () => {
  for (const [label, product, qty] of [['plain', 'p_pla', 3], ['printer', 'p_x1', 1]] as const) {
    const { db, raw } = setup();
    cartLine(raw, 'c1', product, qty);
    const res = await json(await post(app(db), '/api/orders/quote', body('vip', { protectedDelivery: true })));
    assert.equal(res.success, true, `${label}: ${JSON.stringify(res).slice(0, 300)}`);
    const q = res.quote;
    const standard = feeOf(q, 'standard')!;
    assert.ok(standard > 0, `${label}: the normal delivery is charged`);
    assert.equal(q.shipping.total_iqd, standard + 8_000, `${label}: normal + the VIP extra`);
    const kinds = q.shipping.components.map((c: { kind: string }) => c.kind);
    assert.equal(kinds[kinds.length - 1], 'vip', label);
    assert.ok(kinds.length >= 2, `${label}: the normal part and the extra are separate lines`);
    const vipLine = q.shipping.components.find((c: { kind: string }) => c.kind === 'vip');
    assert.equal(vipLine.fee_iqd, 8_000, label);
    assert.deepEqual({ fee: feeOf(q, 'vip'), available: q.delivery_method_fees.find((f: { id: string }) => f.id === 'vip').available }, { fee: standard + 8_000, available: true }, `${label}: the card agrees`);
    assert.equal(q.protected_delivery.available, false, `${label}: VIP includes protection — the add-on is withdrawn`);
    assert.equal(q.protected_delivery.selected, false, label);
  }
});

test('the Winter Event with items ≥ 100,000: the normal part is free and VIP pays only its 8,000', async () => {
  const { db, raw } = setup({ event: true });
  cartLine(raw, 'c1', 'p_x1', 1);
  const q = (await json(await post(app(db), '/api/orders/quote', body('vip')))).quote;
  assert.equal(q.winter_event?.active, true);
  assert.equal(q.shipping.total_iqd, 8_000, 'only the extra is paid');
  assert.equal(q.shipping.waiver_source, 'promotion');
  assert.ok(q.shipping.total_before_waiver_iqd > 8_000, 'the waived normal part is still on the record');
  assert.equal(feeOf(q, 'standard'), 0, 'standard delivery is free');
});

test('the Winter Event with items < 100,000: VIP is the normal fee + 8,000', async () => {
  const { db, raw } = setup({ event: true });
  cartLine(raw, 'c1', 'p_pla', 1);
  const q = (await json(await post(app(db), '/api/orders/quote', body('vip')))).quote;
  const standard = feeOf(q, 'standard')!;
  assert.ok(standard > 0, 'below the minimum standard delivery is paid');
  assert.equal(q.shipping.total_iqd, standard + 8_000);
  assert.equal(q.winter_event.free_delivery_applies, false);
});

test('an eligible PRO member at the approved address: the rule may free the normal part, never the 8,000', async () => {
  const { db, raw } = setup({ pro: true });
  cartLine(raw, 'c1', 'p_pla', 4);
  const q = (await json(await post(app(db), '/api/orders/quote', body('vip')))).quote;
  assert.equal(q.shipping.total_iqd, feeOf(q, 'standard')! + 8_000, 'VIP = what standard costs this member + the extra');
  const vipLine = q.shipping.components.find((c: { kind: string }) => c.kind === 'vip');
  assert.deepEqual({ fee: vipLine.fee_iqd, waived: vipLine.waived }, { fee: 8_000, waived: false });
});

test('the order records VIP: its method, its snapshot titles and the normal fee + 8,000 it charged', async () => {
  const { db, raw } = setup();
  cartLine(raw, 'c1', 'p_pla', 2);
  const quoted = (await json(await post(app(db), '/api/orders/quote', body('vip')))).quote;
  const placed = await json(await post(app(db), '/api/orders', orderBody('vip')));
  assert.equal(placed.success, true, JSON.stringify(placed).slice(0, 400));
  await Promise.allSettled(pending);
  const order = raw.prepare('SELECT delivery_method_id, delivery_method_snapshot, shipping_iqd, delivery_waived FROM orders WHERE id = ?').get(placed.order.id) as Record<string, unknown>;
  assert.equal(order.delivery_method_id, 'vip');
  const snap = JSON.parse(String(order.delivery_method_snapshot));
  assert.equal(snap.titleAr, 'توصيل VIP');
  assert.equal(snap.titleEn, 'VIP Delivery');
  assert.equal(order.shipping_iqd, feeOf(quoted, 'standard')! + 8_000);
  assert.equal(order.shipping_iqd, quoted.shipping.total_iqd, 'the order charged what the checkout showed');
  assert.equal(order.delivery_waived, 0);
});

test('the wallet free-delivery rule treats VIP as standard: paid in full from the wallet, the normal part is free, the 8,000 is paid', async () => {
  const { db, raw } = setup();
  // The shipped wallet rule: standard delivery, filament from 0 IQD.
  raw.exec(`UPDATE products SET category_id = 'cat_materials', sub_category_id = 'cat_materials_fdm' WHERE id = 'p_pla'; INSERT OR IGNORE INTO product_catalogs (product_id, catalog_id, position) VALUES ('p_pla','cat_materials_fdm',0)`);
  cartLine(raw, 'c1', 'p_pla', 2);
  const standard = (await json(await post(app(db), '/api/orders/quote', body('standard')))).quote;
  assert.equal(standard.shipping.total_iqd, 0, JSON.stringify(standard.wallet_free_delivery));
  const q = (await json(await post(app(db), '/api/orders/quote', body('vip')))).quote;
  assert.equal(q.shipping.total_iqd, 8_000, 'only the VIP extra is paid');
  assert.ok(q.shipping.wallet_waiver_iqd > 0, 'the wallet rule freed the normal part');
  const vipLine = q.shipping.components.find((c: { kind: string }) => c.kind === 'vip');
  assert.deepEqual({ fee: vipLine.fee_iqd, waived: vipLine.waived }, { fee: 8_000, waived: false });
  // Not paid in full from the wallet: the rule does not apply, normal + 8,000.
  const cash = (await json(await post(app(db), '/api/orders/quote', body('vip', { paymentMethodId: 'cash', useWallet: false })))).quote;
  assert.equal(cash.shipping.total_iqd, feeOf(cash, 'standard')! + 8_000);
  assert.ok(feeOf(cash, 'standard')! > 0);
});

/* ------------------------------------------------------------------ the words */

test('every customer-facing Personal string now says VIP, in three languages, Sorani its own', async () => {
  const { PS_STRINGS } = await import('../src/components/product/printerServicesStrings');
  for (const lang of ['ar', 'en', 'ckb'] as const) {
    assert.equal(PS_STRINGS[lang].deliveryPersonal, 'VIP', lang);
  }
  assert.equal(PS_STRINGS.ar.deliveryPersonalSub, 'حماية كاملة للطرد الخارجي من أي ضرر');
  assert.equal(PS_STRINGS.en.deliveryPersonalSub, 'Full protection of the outer package from any damage');
  assert.notEqual(PS_STRINGS.ckb.deliveryPersonalSub, PS_STRINGS.ar.deliveryPersonalSub);
  const files = [
    'src/components/product/printerServicesStrings.ts',
    'src/components/orders/orderServicesStrings.ts',
    'src/components/adminPrinterServices/adminPrinterStrings.ts',
    'src/components/adminPrinterServices/SharedPriceListTab.tsx',
    'src/components/subscription/tierMeta.ts',
    'src/components/adminMemberships/strings.ts',
    'src/components/subscription/benefitLines.ts',
    'src/components/subscription/compareModel.ts',
  ];
  for (const f of files) {
    const text = readFileSync(join(ROOT, f), 'utf8');
    assert.doesNotMatch(text, /شخصي \(الوسيط\)|Personal \(Al-Waseet\)|تایبەت \(ئەلوەسیت\)|تایبەت \(الوسيط\)/, f);
    assert.doesNotMatch(text, /Personal delivery'|التوصيل الشخصي'|'Personal'/, `${f}: no Personal label left`);
  }
  const { PRINTER_PERSONAL_PAUSED_TEXT, SERVICES_DELIVERY_METHOD_TEXT } = await import('../worker/lib/printerServices');
  for (const lang of ['ar', 'en', 'ckb'] as const) {
    assert.match(PRINTER_PERSONAL_PAUSED_TEXT[lang], /VIP/, lang);
    assert.match(SERVICES_DELIVERY_METHOD_TEXT[lang], /VIP/, lang);
  }
});
