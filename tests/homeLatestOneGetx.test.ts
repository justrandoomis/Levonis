/**
 * ONE GETX ON «أحدث المنتجات» (owner, 2026-12-05, DECISIONS row 388: «on
 * Latest product make the getex 2kv only [other getx do not show on Latest
 * product]»; worker/routes/products.ts HOME_LATEST_ONLY_OF_BRAND).
 *
 * Through the real Worker as a signed-out shopper: of the GETX brand only the
 * 2 kVA online unit (GXT-2000-CON) reaches the home latest shelf; the other
 * GETX products stay out of it but are still listed; other brands and
 * unbranded products are untouched.
 *
 * Run: node --import tsx --test tests/homeLatestOneGetx.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { json } from './fixtures/app';
import { seedProduct, world } from './fixtures/completeness';
import { HOME_LATEST_ONLY_OF_BRAND } from '../worker/routes/products';

const GETX = 'brd_48a5c3371229413989e3';
const KEEP = 'prd_getx92202a19gxt2000c';

test('the GETX brand keeps only its 2 kVA online unit on the home latest shelf', async () => {
  assert.equal(HOME_LATEST_ONLY_OF_BRAND[GETX], KEEP, 'the owner’s pick: GXT-2000-CON, 2000VA (2kVA) online');

  const w = world();
  w.raw.exec(`INSERT INTO brands (id, slug, name_ar, name_en, name_ckb, active) VALUES ('${GETX}', 'getx', 'GETX', 'GETX', 'GETX', 1)`);
  w.raw.exec("INSERT INTO brands (id, slug, name_ar, name_en, name_ckb, active) VALUES ('brd_other', 'other', 'أخرى', 'Other', 'تر', 1)");
  seedProduct(w.raw, { id: KEEP, slug: 'getx-2kva-online', name: 'GETX 2000VA (2kVA) Online UPS – GXT-2000-CON' });
  seedProduct(w.raw, { id: 'prd_getx140723f4gx2000c', slug: 'getx-2kva-offline', name: 'GETX 2000VA (2kVA) Offline UPS – GX-2000-C' });
  seedProduct(w.raw, { id: 'prd_getx463fa2degxk113rt', slug: 'getx-3kva-rack', name: 'GETX 3kVA Online UPS – GXK-1-1-3-RTO' });
  seedProduct(w.raw, { id: 'p_other', slug: 'other-brand', name: 'Other Brand Printer' });
  w.raw.exec(`UPDATE products SET brand_id = '${GETX}' WHERE id LIKE 'prd_getx%'`);
  w.raw.exec("UPDATE products SET brand_id = 'brd_other' WHERE id = 'p_other'");

  const res = await w.guest('/api/home');
  assert.equal(res.status, 200, await res.clone().text());
  const latest = ((await json(res)).latest as Array<{ slug: string }>).map((p) => p.slug);
  assert.ok(latest.includes('getx-2kva-online'), `the chosen GETX stays: ${latest.join(', ')}`);
  assert.ok(!latest.includes('getx-2kva-offline'), 'another 2 kVA GETX is off the shelf');
  assert.ok(!latest.includes('getx-3kva-rack'), 'every other GETX is off the shelf');
  assert.ok(latest.includes('other-brand'), 'another brand is untouched');
  assert.ok(latest.includes('full-printer'), 'an unbranded product is untouched');

  const list = await w.guest('/api/products');
  assert.equal(list.status, 200);
  const listed = ((await json(list)).products as Array<{ slug: string }>).map((p) => p.slug);
  assert.ok(listed.includes('getx-3kva-rack'), 'the shop listing still shows every GETX');
});
