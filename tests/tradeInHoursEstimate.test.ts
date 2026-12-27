import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blankInputs } from '../packages/pricing/src/tradeIn';
import { json, post, send } from './fixtures/app';
import { customerApp, CUSTOMER, restoreFetch, seed } from './sv2_tradein_fixture';

test.after(restoreFetch);

const path = '/api/trade-in/hours-estimate';
const unit = { order_item_id: 'oi_a1', unit_index: 1, scope: 'whole' };
const drafts = '/api/trade-in/requests';
const other = { ...CUSTOMER, id: 'staff' };

test('a delivered printer can be valued by meter alone before a draft, without taking a claim or using a full preview', async () => {
  const raw = seed({ paid: 850_000, deliveredDaysAgo: 188 });
  const app = customerApp(raw);
  const quick = async (hours: number | string) => {
    const res = await post(app, path, { ...unit, hours });
    assert.equal(res.status, 200, await res.clone().text());
    assert.match(res.headers.get('cache-control') ?? '', /no-store/);
    return (await json(res)).estimate;
  };
  const zero = await quick(0);
  const lower = await quick('٢٣٩');
  const current = await quick('۲۴۰');
  assert.ok(zero.offer_iqd > lower.offer_iqd && lower.offer_iqd > current.offer_iqd);
  assert.deepEqual(current, { hours: 240, offer_iqd: 528_977, now_price_iqd: 850_000, basis_iqd: 850_000, no_offer_reason: null });
  for (const table of ['trade_in_requests', 'trade_in_claims', 'trade_in_events']) {
    assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM ' + table).get()!.n, 0);
  }

  const id = (await json(await post(app, drafts, unit))).request.id;
  const reqPath = drafts + '/' + id;
  const answers = { ...blankInputs('fdm'), hours: 600, scratches: 2, observations: ['shutdown'] };
  const saved = await send(app, 'PATCH', reqPath, {
    components: { device: answers },
    target: { product_id: 'p_p1s', option_value_ids: [], color_id: null },
  });
  assert.equal(saved.status, 200, await saved.clone().text());
  const snapshot = () => ['trade_in_requests', 'trade_in_components', 'trade_in_events', 'trade_in_claims']
    .map((table) => raw.prepare('SELECT * FROM ' + table).all());
  const before = snapshot();
  const fromDraft = await json(await post(app, path, { request_id: id, hours: 240 }));
  assert.deepEqual(fromDraft.estimate, current);
  assert.deepEqual(snapshot(), before);
  assert.equal((await post(customerApp(raw, other), path, { request_id: id, hours: 240 })).status, 404);
  assert.ok((await post(app, path, { ...unit, hours: 240 })).status >= 400, 'a held device needs its own draft');

  // A saved target must pick up a later price change even when the wizard posts {}.
  raw.prepare('UPDATE trade_in_requests SET target_price_iqd = 1445000 WHERE id = ?').run(id);
  const actual = (await json(await post(app, reqPath + '/preview', {}))).offer;
  assert.ok(actual.offer_iqd < current.offer_iqd);
  assert.equal(actual.target_price_iqd, 1_500_000);
  assert.equal(actual.difference_iqd, 1_500_000 - actual.offer_iqd);
  const normal = (await json(await post(app, reqPath + '/preview', { components: { device: { ...blankInputs('fdm'), hours: 240 } } }))).offer;
  assert.equal(normal.offer_iqd, current.offer_iqd);
  assert.equal(normal.basis_iqd, current.basis_iqd);
});

test('actual order discounts lower the entire basis, even after expiry and even if no price ceiling binds', async () => {
  const raw = seed({ paid: 1_699_000, a1Now: 1_699_000, deliveredDaysAgo: 188 });
  const app = customerApp(raw);
  const quote = async () => (await json(await post(app, path, { ...unit, hours: 240 }))).estimate;
  const full = await quote();
  raw.exec(`UPDATE orders SET coupon_snapshot = '{"coupon_id":"old","code":"SAVE100","discount_iqd":100000}',
    coupon_code = 'SAVE100', coupon_discount_iqd = 100000, total_iqd = 1599000 WHERE id = 'ORD-OLD'`);
  const discounted = await quote();
  assert.equal(full.basis_iqd, 1_699_000);
  assert.ok(full.offer_iqd > discounted.offer_iqd);
  assert.deepEqual(discounted, { hours: 240, offer_iqd: 1_017_411, now_price_iqd: 1_699_000, basis_iqd: 1_599_000, no_offer_reason: null });
  const samePrice = seed({ paid: 1_599_000, a1Now: 1_599_000, deliveredDaysAgo: 188 });
  const matching = (await json(await post(customerApp(samePrice), path, { ...unit, hours: 240 }))).estimate;
  assert.equal(matching.now_price_iqd, 1_599_000);
  assert.equal(matching.offer_iqd, discounted.offer_iqd, 'do not deduct the same savings twice');
});

test('strict meter and binding, ownership, unsupported scopes and independent account quota', async () => {
  const raw = seed();
  const app = customerApp(raw);
  for (const hours of [null, undefined, '', ' ', -1, '+1', '١٢٫٥', 1.5, '2e2', 100_001, false, [123]]) {
    assert.equal((await post(app, path, { ...unit, hours })).status, 400, JSON.stringify(hours));
  }
  for (const extra of [{ paid_iqd: 1000 }, { components: {} }, { scope: 'ams_only' }, { request_id: 'bad' }, { unit_index: 0 }]) {
    assert.equal((await post(app, path, { ...unit, hours: 50, ...extra })).status, 400);
  }
  assert.equal((await post(customerApp(raw, other), path, { ...unit, hours: 10 })).status, 404);
  assert.equal((await post(app, path, { ...unit, unit_index: 2, hours: 10 })).status, 404);
  assert.equal((await post(app, path, { ...unit, hours: 100_000 })).status, 200);
  raw.exec("UPDATE rate_limits SET count = 60 WHERE key = 'trade_in_hours:u:cust'");
  assert.equal((await post(app, path, { ...unit, hours: 10 })).status, 429);
  assert.equal((await post(app, drafts, unit)).status, 201);
});

test('below the minimum there is no payable quick offer, even for a valid meter', async () => {
  const raw = seed({ paid: 300_000, a1Now: 300_000 });
  const result = await json(await post(customerApp(raw), path, { ...unit, hours: 100_000 }));
  assert.equal(result.estimate?.offer_iqd, null, JSON.stringify(result));
  assert.equal(result.estimate.no_offer_reason, 'below_minimum');
});
