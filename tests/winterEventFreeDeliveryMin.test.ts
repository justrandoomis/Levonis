/**
 * «مهرجان الشتاء» — THE FREE-DELIVERY MINIMUM (owner, 2026-12-05; DECISIONS row 386).
 *
 * The event's free home delivery applies ONLY when the items subtotal (after sale prices and discounts,
 * before delivery, VIP and the courier tax) reaches `freeDeliveryMinIqd` — 100,000 by default, edited on the
 * Winter Event admin card. Below it the normal fee is charged. The courier-tax exemption has NO minimum.
 * Run through the real quote route on real migrations, then the pure model and the admin validator.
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
import { resetPolicyCorpusMemo } from '../worker/lib/policySync';
import { autoPublishFromEnv } from './fixtures/autoPublish';
import { activeEventFrom, eventFreeDeliveryCovers, normalizeWinterEvent } from '../packages/pricing/src/winterEvent';
import { validateWinterEvent, WINTER_EVENT_TEXT, withFreeDeliveryMin } from '../packages/pricing/src/winterEventText';
import { winterEventFacts } from '../worker/lib/assist/ai/claude';

const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
const PERKS = { freeHomeDelivery: true, noCourierTax: true, noPrinterAdvance: true, noFilamentLimit: false, pauseMemberships: false, winterFilamentPack: false };

function setup(event: Record<string, unknown> | null) {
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
    INSERT INTO products (id,slug,name,name_ar,price_iqd,status,stock,options,colors,selling_type,sale_types,preorder_transports,direct_surcharge_iqd,images) VALUES
      ('p_99','tool-99','Tool A','أداة أ',99000,'active',50,'[]','[]','direct_sale','["direct_sale"]','[]',NULL,'[]'),
      ('p_100','tool-100','Tool B','أداة ب',100000,'active',50,'[]','[]','direct_sale','["direct_sale"]','[]',NULL,'[]');
  `);
  if (event) raw.prepare(`INSERT OR REPLACE INTO admin_settings (key, value) VALUES ('winterEvent', ?)`).run(JSON.stringify(event));
  raw.prepare(
    `INSERT INTO cart_items (id,user_id,product_id,option_id,option_value_ids,color_id,shipping_method_id,transport_method,warranty_plan_id,qty)
     VALUES ('c1','buyer','p_99','','[]','','','','',1)`
  ).run();
  return { raw, db: new SqliteD1(raw) as unknown as D1Database };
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
  a.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ success: false, error: err.message, code: err.code }, err.status as 400);
    throw err;
  });
  return a;
}

const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function quote(db: D1Database, over: Record<string, unknown> = {}): Promise<Record<string, any>> {
  const res = await app(db).request(
    '/api/orders/quote',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ addressId: 'addr_b', deliveryMethodId: 'standard', paymentMethodId: 'cash', useWallet: false, usePoints: false, itemIds: [], ...over }),
    },
    undefined,
    ctx
  );
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(body.success, true, JSON.stringify(body).slice(0, 300));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return body.quote as Record<string, any>;
}

const running = (over: Record<string, unknown> = {}) => ({ enabled: true, starts_at: iso(Date.now() - 24 * HOUR), ends_at: null, perks: PERKS, ...over });

// The shop rounds its prices, so the route is driven just under the line at 99,000; the exact edge (99,999 vs
// 100,000) is the pure comparison's, below.
test('under the minimum (99,000) pays the normal delivery fee, and the quote says how far the minimum is', async () => {
  const { db, raw } = setup(running());
  const q = await quote(db);
  assert.ok(q.shipping.total_iqd > 0, 'below the minimum the fee stands');
  assert.notEqual(q.shipping.waiver_source, 'promotion');
  assert.equal(q.winter_event.free_delivery_min_iqd, 100_000);
  assert.equal(q.winter_event.free_delivery_basis_iqd, 99_000);
  assert.equal(q.winter_event.free_delivery_applies, false);
  assert.equal(q.winter_event.free_delivery_short_iqd, 1_000);
  const card = q.delivery_method_fees.find((f: { id: string }) => f.id === 'standard');
  assert.equal(card.fee_iqd, q.shipping.total_iqd, 'the card and the summary agree');
  assert.equal(q.delivery_method_fees.find((f: { id: string }) => f.id === 'vip').fee_iqd, card.fee_iqd + 8_000, 'below the minimum VIP is normal + 8,000');
  raw.close();
});

test('100,000 is free (the engine\u2019s promotion waiver), on the card too', async () => {
  const { db, raw } = setup(running());
  raw.exec(`UPDATE cart_items SET product_id = 'p_100' WHERE id = 'c1'`);
  const q = await quote(db);
  assert.equal(q.shipping.total_iqd, 0);
  assert.equal(q.shipping.waiver_source, 'promotion');
  assert.equal(q.winter_event.free_delivery_applies, true);
  assert.equal(q.winter_event.free_delivery_short_iqd, 0);
  assert.equal(q.delivery_method_fees.find((f: { id: string }) => f.id === 'standard').fee_iqd, 0);
  assert.equal(q.delivery_method_fees.find((f: { id: string }) => f.id === 'vip').fee_iqd, 8_000, 'VIP: the normal part is free, the 8,000 extra is paid');
  raw.close();
});

test('an edited minimum moves the line: 150,000 makes a 100,000 order pay, 50,000 makes a 99,000 order free', async () => {
  {
    const { db, raw } = setup(running({ freeDeliveryMinIqd: 150_000 }));
    raw.exec(`UPDATE cart_items SET product_id = 'p_100' WHERE id = 'c1'`);
    const q = await quote(db);
    assert.ok(q.shipping.total_iqd > 0);
    assert.equal(q.winter_event.free_delivery_short_iqd, 50_000);
    raw.close();
  }
  {
    const { db, raw } = setup(running({ freeDeliveryMinIqd: 50_000 }));
    const q = await quote(db);
    assert.equal(q.shipping.total_iqd, 0);
    raw.close();
  }
});

test('with the event off, 100,000 pays and no minimum is reported', async () => {
  for (const event of [null, running({ enabled: false })]) {
    const { db, raw } = setup(event);
    raw.exec(`UPDATE cart_items SET product_id = 'p_100' WHERE id = 'c1'`);
    const q = await quote(db);
    assert.ok(q.shipping.total_iqd > 0);
    assert.equal(q.winter_event, null);
    raw.close();
  }
});

test('the model: default 100,000, the served value, the one comparison, and the strict admin validator', () => {
  assert.equal(normalizeWinterEvent(null).freeDeliveryMinIqd, 100_000);
  assert.equal(normalizeWinterEvent({ freeDeliveryMinIqd: 'x' }).freeDeliveryMinIqd, 100_000);
  assert.equal(normalizeWinterEvent({ freeDeliveryMinIqd: 1.5 }).freeDeliveryMinIqd, 100_000);
  const ev = activeEventFrom(running({ freeDeliveryMinIqd: 120_000 }), Date.now())!;
  assert.equal(ev.freeDeliveryMinIqd, 120_000);
  assert.equal(eventFreeDeliveryCovers(ev, 119_999), false);
  const dflt = activeEventFrom(running(), Date.now())!;
  assert.equal(eventFreeDeliveryCovers(dflt, 99_999), false, '99,999 pays');
  assert.equal(eventFreeDeliveryCovers(dflt, 100_000), true, '100,000 is free');
  assert.equal(eventFreeDeliveryCovers(ev, 120_000), true);
  assert.equal(eventFreeDeliveryCovers(null, 1_000_000), false);
  const base = { enabled: true, starts_at: iso(Date.now()), ends_at: null, perks: {} };
  const ok = validateWinterEvent({ ...base, freeDeliveryMinIqd: 75_000 });
  assert.ok(ok.ok && ok.value.freeDeliveryMinIqd === 75_000);
  const absent = validateWinterEvent(base);
  assert.ok(absent.ok && absent.value.freeDeliveryMinIqd === undefined, 'absent = keep the stored one');
  for (const bad of [-1, 1.5, '100000', 100_000_001]) {
    const r = validateWinterEvent({ ...base, freeDeliveryMinIqd: bad });
    assert.equal(r.ok, false, String(bad));
    if (!r.ok) {
      assert.equal(r.field, 'freeDeliveryMinIqd');
      assert.notEqual(r.error.ckb, r.error.ar);
    }
  }
});

test('the AI prompt states the served minimum and keeps VIP paid', () => {
  const ev = activeEventFrom(running({ freeDeliveryMinIqd: 120_000 }), Date.now())!;
  const text = winterEventFacts(ev).join('\n');
  assert.match(text, /120,000 IQD or more/);
  assert.match(text, /VIP delivery .* is the normal delivery plus a fixed VIP extra/);
  assert.match(text, /when the normal part is free, the VIP extra is still paid/);
  assert.match(text, /courier tax/, 'the courier-tax line stays');
});

test('the membership message names the minimum, and the served one when the owner edits it', () => {
  for (const l of ['ar', 'en', 'ckb'] as const) {
    assert.match(WINTER_EVENT_TEXT.overlayMessage[l], /100,000/, l);
    assert.match(withFreeDeliveryMin(WINTER_EVENT_TEXT.overlayMessage[l], 150_000), /150,000/, l);
    assert.doesNotMatch(withFreeDeliveryMin(WINTER_EVENT_TEXT.overlayMessage[l], 150_000), /100,000/, l);
    assert.equal(withFreeDeliveryMin(WINTER_EVENT_TEXT.overlayMessage[l], undefined), WINTER_EVENT_TEXT.overlayMessage[l]);
  }
});
