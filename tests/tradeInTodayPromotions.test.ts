import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SNAPMAKER_U1, U1_CODE, U1_SAVING } from '@levonis/pricing/automaticCoupon';
import { componentNows } from '../worker/lib/tradeInOffer';
import { TodayReader } from '../worker/lib/tradeInToday';
import type { Env } from '../worker/lib/types';
import { tradeInRoutes } from '../worker/routes/tradeIn';
import { get, json, post, stubApp } from './fixtures/app';
import { BUYER, discountWorld, M1, M2, option, PID, seedPrinter } from './fixtures/productDiscount';
import { writeV2 } from './fixtures/pricingV2';

const selection = { productId: SNAPMAKER_U1, optionValueIds: ['u1'], colorId: null };
async function campaign() {
  const w = await discountWorld({ rate: '1000', costFirst: false });
  seedPrinter(w.raw, SNAPMAKER_U1, 'snapmaker-u1', [
    { id: 'u1', en: 'U1', ar: 'U1', ckb: 'U1' },
    { id: 'other', en: 'Other', ar: 'آخر', ckb: 'تر' },
  ], 1_699_000);
  await writeV2(w.db, SNAPMAKER_U1, { method: 'usd', points: [option('u1', '1699'), option('other', '1800')] });
  const targets = [{ product_id: SNAPMAKER_U1, option_value_ids: ['u1'], color_id: null }];
  w.raw.prepare("INSERT INTO coupons (id, code, kind, value, scope, product_ids) VALUES ('snap',?,'fixed_iqd',?,'selections',?)")
    .run(U1_CODE, U1_SAVING, JSON.stringify(targets));
  const env = { DB: w.db } as Env;
  return { w, env, reader: () => new TodayReader(env) };
}

test('trade-in uses the eligible public SNAPU1 price on the exact direct SKU once, with no redemption', async () => {
  const { w, env, reader } = await campaign();
  const item = { ...selection, optionId: 'u1', fulfillmentType: 'direct_sale', qty: 1 };
  const quote = await w.call(w.guest, 'POST', '/api/products/snapmaker-u1/quote', item);
  assert.equal(quote.body.quote.automatic_coupon.after_iqd, 1_599_000);
  const r = reader();
  const price = { iqd: 1_599_000, channel: 'direct_sale' };
  assert.deepEqual(await r.price(selection), price);
  assert.deepEqual(await r.lowest(SNAPMAKER_U1), price);
  assert.deepEqual(await r.price({ ...selection, optionValueIds: ['other'] }), { iqd: 1_800_000, channel: 'direct_sale' });
  assert.equal(await r.price({ ...selection, colorId: 'unknown' }), null);
  const nows = await componentNows(env, r, {
    product_id: SNAPMAKER_U1, is_combo: false,
    selection: { option_value_ids: ['u1'], color_id: null, combo_value_id: null, plain_value_id: null },
  }, { amsReferenceIqd: 0, refs: [] });
  assert.deepEqual(nows.device, { now_iqd: price.iqd, channel: price.channel, source: 'own_sku' });
  assert.equal((await w.addToCart(item)).status, 200);
  const checkout = (await w.quote()).body.quote;
  assert.equal(checkout.lines[0].unit_price_iqd - checkout.coupon.discount_iqd, price.iqd);
  assert.equal(w.raw.prepare('SELECT count(*) AS n FROM coupon_redemptions').get()?.n, 0);
});

test('the hours-only estimate values a delivered U1 against the price after SNAPU1 without creating a draft', async () => {
  const { w } = await campaign();
  w.raw.prepare("UPDATE products SET category_id='cat_printers', sub_category_id='cat_printers_fdm' WHERE id=?").run(SNAPMAKER_U1);
  // The customer paid full price before the public campaign started.
  w.raw.exec("UPDATE coupons SET active=0 WHERE id='snap'");
  assert.equal((await w.addToCart({ ...selection, optionId: 'u1', fulfillmentType: 'direct_sale', qty: 1 })).status, 200);
  const bought = await w.placeOrder();
  assert.ok(bought.status < 300, JSON.stringify(bought.body).slice(0, 300));
  w.raw.prepare("UPDATE orders SET status='delivered', stage='delivered', delivered_at=?").run(new Date().toISOString());
  w.raw.exec("UPDATE coupons SET active=1 WHERE id='snap'");
  const app = stubApp(w.db, BUYER, (a) => { a.route('/api/trade-in', tradeInRoutes); }, { publishV2: false });
  const { units } = await json(await get(app, '/api/trade-in/eligible'));
  assert.equal(units.length, 1);
  const estimate = async (hours: number) => {
    const response = await post(app, '/api/trade-in/hours-estimate', {
      order_item_id: units[0].order_item_id, unit_index: 1, scope: 'whole', hours,
    });
    assert.equal(response.status, 200, await response.clone().text());
    const body = await json(response);
    assert.equal(body.success, true);
    assert.equal(body.estimate.hours, hours);
    assert.equal(body.estimate.now_price_iqd, 1_599_000);
    assert.equal(body.estimate.basis_iqd, 1_599_000);
    assert.ok(body.estimate.offer_iqd > 0 && body.estimate.offer_iqd < 1_599_000);
    assert.doesNotMatch(JSON.stringify(body), /margin|resale_bp|handling_iqd|coupon_id|store_cap_iqd/);
    return body.estimate.offer_iqd;
  };
  assert.ok(await estimate(239) > await estimate(240));
  assert.equal(w.raw.prepare('SELECT count(*) AS n FROM coupon_redemptions').get()?.n, 0);
  assert.equal(w.raw.prepare('SELECT count(*) AS n FROM trade_in_requests').get()?.n, 0);
});

test('no estimate from a personal, expired, out-of-scope or unavailable coupon, and no manual code assumed', async () => {
  const { w, reader } = await campaign();
  w.raw.exec("INSERT INTO coupons (id, code, kind, value) VALUES ('manual', 'MANUAL', 'fixed_iqd', 200000)");
  for (const [field, value] of [
    ['active', 0], ['assigned_user_id', 'u_buyer'], ['tier_required', 'pro'], ['min_total_iqd', 2_000_000],
    ['starts_at', '2099-01-01'], ['ends_at', '2020-01-01'], ['product_ids', '[]'], ['value', 90_000],
  ] as const) {
    w.raw.exec('SAVEPOINT inactive');
    w.raw.prepare(`UPDATE coupons SET ${field}=? WHERE id='snap'`).run(value);
    assert.equal((await reader().price(selection))?.iqd, 1_699_000, field);
    w.raw.exec('ROLLBACK TO inactive; RELEASE inactive');
  }
  w.raw.exec("UPDATE product_option_values SET stock=0 WHERE id='u1'");
  assert.equal((await reader().price(selection))?.iqd, 1_699_000, 'the catalogue reference remains, the direct coupon does not');
});

test('the coupon observes the stacking setting on a live sale', async () => {
  const { w, reader } = await campaign();
  const sale = await w.saveOffer(w.owner, { offer_price_mode: 'fixed_usd', offer_usd_prices: [{ model_id: 'u1', usd: '1649' }] }, SNAPMAKER_U1);
  assert.equal(sale.status, 200, JSON.stringify(sale.body).slice(0, 300));
  w.raw.exec("UPDATE coupons SET stacks=0 WHERE id='snap'");
  assert.equal((await reader().price(selection))?.iqd, 1_649_000);
  w.raw.exec("UPDATE coupons SET stacks=1 WHERE id='snap'");
  assert.equal((await reader().price(selection))?.iqd, 1_549_000);

  // The trade-in credit takes the coupon slot on a replacement device. Only
  // its product sale is stackable with that credit, even if SNAPU1 is live.
  w.raw.prepare("UPDATE products SET category_id='cat_printers', sub_category_id='cat_printers_fdm' WHERE id=?").run(SNAPMAKER_U1);
  const app = stubApp(w.db, BUYER, (a) => { a.route('/api/trade-in', tradeInRoutes); }, { publishV2: false });
  const list = await json(await get(app, '/api/trade-in/targets?product_id=' + SNAPMAKER_U1));
  assert.equal(list.targets[0]?.from_price_iqd, 1_649_000, JSON.stringify(list));
  const quote = (ids: string[]) => post(app, '/api/trade-in/target-quote', {
    target: { product_id: SNAPMAKER_U1, option_value_ids: ids, color_id: null },
  });
  assert.equal((await json(await quote(['u1']))).target.price_iqd, 1_649_000);
  assert.equal((await json(await quote(['other']))).target.price_iqd, 1_800_000);
  const unavailable = async (ids: string[]) => {
    const response = await quote(ids);
    assert.equal((await json(response)).code, 'TRADE_IN_TARGET_UNAVAILABLE');
  };
  await unavailable([]);
  w.raw.exec("UPDATE product_option_values SET stock=0 WHERE id='u1'");
  await unavailable(['u1']);
  const fromPrice = async () => (await json(await get(app, '/api/trade-in/targets?product_id=' + SNAPMAKER_U1))).targets[0]?.from_price_iqd;
  assert.equal(await fromPrice(), 1_800_000, 'the available selection sets the advertised starting price');
  w.raw.exec("UPDATE product_option_values SET stock=0 WHERE id='other'");
  assert.equal(await fromPrice(), 1_649_000, 'an out-of-stock model retains its catalogue reference');
  await unavailable(['other']);
  w.raw.exec("UPDATE product_option_values SET stock=5 WHERE id='other'");
  w.raw.prepare("INSERT INTO ops_guards (id, ok) VALUES ('engine-price:' || ?, 1)").run(SNAPMAKER_U1);
  w.raw.prepare('UPDATE products SET price_estimate=1 WHERE id=?').run(SNAPMAKER_U1);
  w.raw.prepare("DELETE FROM ops_guards WHERE id='engine-price:' || ?").run(SNAPMAKER_U1);
  await unavailable(['other']);
  const today = new TodayReader({ DB: w.db } as Env);
  assert.equal(await today.price({ ...selection, optionValueIds: ['other'] }), null);
});

test('model-specific shop sales apply before comparing channels and splitting a Combo', async () => {
  const w = await discountWorld({ costFirst: false });
  const env = { DB: w.db } as Env;
  const sale = await w.saveOffer(w.owner, {
    offer_price_mode: 'fixed_usd', offer_usd_prices: [{ model_id: M1, usd: '500' }, { model_id: M2, usd: '640' }],
  });
  assert.equal(sale.status, 200);
  const reader = new TodayReader(env);
  assert.deepEqual(await reader.lowest(PID), { iqd: 675_000, channel: 'pre_order_land' });
  const nows = await componentNows(env, reader, {
    product_id: PID, is_combo: true,
    selection: { option_value_ids: [M2], color_id: null, combo_value_id: M2, plain_value_id: M1 },
  }, { amsReferenceIqd: 0, refs: [] });
  assert.equal(nows.combo_now, 885_000);
  assert.equal(nows.device?.now_iqd, 675_000);
  assert.equal(nows.ams?.now_iqd, 210_000);
});
