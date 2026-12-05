/**
 * «مهرجان الشتاء» — NO FILAMENT LIMIT WHILE THE EVENT RUNS (owner 2026-12-05; DECISIONS row 386).
 *
 * The same doors tests/filamentLimits.test.ts walks (the order door, the quote,
 * the cart, the product page's note), with the event's `noFilamentLimit` perk on:
 * nothing is limited. Then the event ends (its `ends_at` passes) and the very same
 * cart meets the limit again.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { freshDb, asD1, stubApp, post, json, row } from './fixtures/app';
import { orderRoutes } from '../worker/routes/orders';
import { cartRoutes } from '../worker/routes/cart';
import { acceptedPolicies } from './lib/policies';
import { checkFilamentLimits, normalizeFilamentLimits } from '../worker/lib/filamentLimits';
import { activeEventFrom } from '../worker/lib/winterEvent';

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

function world(): DatabaseSync {
  const raw = freshDb();
  raw.exec(`
    INSERT INTO users (id,name,email,password_hash,role) VALUES ('buyer','Sara','s@x.co','h','customer');
    INSERT INTO addresses (id,user_id,label,name,phone,address,landmark,is_default) VALUES
      ('addr','buyer','Home','Sara','+9647701234567','Baghdad, Karrada 12','',1);
    INSERT INTO products (id,slug,name,name_ar,price_iqd,status,stock,options,colors,selling_type,sale_types,preorder_transports,images,category_id,sub_category_id) VALUES
      ('p_pla','pla-matte','PLA Matte','PLA مطفي',1000,'active',1000,'[]','[]','direct_sale','["direct_sale"]','[]','[]','cat_materials','cat_materials_fdm');
    INSERT INTO product_catalogs (product_id,catalog_id,position) VALUES ('p_pla','cat_materials_fdm',0);
  `);
  return raw;
}

function setEvent(raw: DatabaseSync, value: Record<string, unknown>) {
  raw
    .prepare(`INSERT INTO admin_settings (key,value) VALUES ('winterEvent', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
    .run(JSON.stringify(value));
}
const running = { enabled: true, starts_at: iso(Date.now() - 2 * DAY), ends_at: null };

let line = 0;
const cart = (raw: DatabaseSync, productId: string, qty: number) =>
  raw
    .prepare(
      `INSERT INTO cart_items (id,user_id,product_id,option_id,option_value_ids,color_id,shipping_method_id,transport_method,warranty_plan_id,qty)
       VALUES (?,'buyer',?,'','[]','','','','',?)`
    )
    .run(`ci_wf_${++line}`, productId, qty);
const appFor = (raw: DatabaseSync) =>
  stubApp(asD1(raw), { id: 'buyer', role: 'customer', email: 'buyer@x.co' }, (a) => {
    a.route('/api/orders', orderRoutes);
    a.route('/api/cart', cartRoutes);
  });
let key = 0;
const body = () => ({
  addressId: 'addr',
  deliveryMethodId: 'standard',
  paymentMethodId: 'cash',
  useWallet: false,
  usePoints: false,
  itemIds: [],
  idempotencyKey: `winter-filament-${++key}`,
  policyAcceptance: acceptedPolicies(),
});

test('during the event: 120 of one kind is ordered by a free account (limit 50), the cart and the note do not limit', async () => {
  const raw = world();
  setEvent(raw, running);
  cart(raw, 'p_pla', 120);
  const quote = await json(await post(appFor(raw), '/api/orders/quote', body()));
  assert.equal(quote.success, true, JSON.stringify(quote));
  assert.ok(!quote.quote.blockers.includes('FILAMENT_LIMIT'), 'no blocker');
  assert.equal(quote.quote.filament_limit, null);
  const placed = await json(await post(appFor(raw), '/api/orders', body()));
  assert.equal(placed.success, true, JSON.stringify(placed));

  const add = await json(await post(appFor(raw), '/api/cart/items', { productId: 'p_pla', qty: 200 }));
  assert.equal(add.success, true, JSON.stringify(add));
  const note = await json(await appFor(raw).request('/api/cart/filament-limit?productId=p_pla'));
  assert.equal(note.applies, false, 'the product page states no limit while none is enforced');
});

test('the event over (ends_at passed): the same cart meets the limit again', async () => {
  const raw = world();
  setEvent(raw, { enabled: true, starts_at: iso(Date.now() - 10 * DAY), ends_at: iso(Date.now() - DAY) });
  cart(raw, 'p_pla', 120);
  const refused = await json(await post(appFor(raw), '/api/orders', body()));
  assert.equal(refused.code ?? refused.error?.code, 'FILAMENT_LIMIT', JSON.stringify(refused));
  assert.equal(row<{ n: number }>(raw, "SELECT COUNT(*) AS n FROM orders")!.n, 0);
  const note = await json(await appFor(raw).request('/api/cart/filament-limit?productId=p_pla'));
  assert.equal(note.applies, true);
});

test('checkFilamentLimits: the perk short-circuits before any query; the perk switched off does not', async () => {
  const config = normalizeFilamentLimits(undefined);
  const throwing = { prepare() { throw new Error('queried'); } } as unknown as D1Database;
  const input = { config, user: { id: 'u' }, tierStatus: { tier: 'free', active: false }, lines: [{ product_id: 'p', qty: 999 }] };
  const on = activeEventFrom({ enabled: true, starts_at: iso(Date.now() - DAY), ends_at: null }, Date.now());
  assert.equal(await checkFilamentLimits(throwing, { ...input, event: on }), null);
  const perkOff = activeEventFrom({ enabled: true, starts_at: iso(Date.now() - DAY), ends_at: null, perks: { noFilamentLimit: false } }, Date.now());
  await assert.rejects(checkFilamentLimits(throwing, { ...input, event: perkOff }), /queried/, 'with the perk off the limit is read as always');
});
