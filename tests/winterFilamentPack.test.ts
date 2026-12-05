/**
 * «مهرجان الشتاء» — THE WINTER FILAMENT PACK (owner, 2026-12-05, round 2; DECISIONS row 386):
 * with any enrolled printer, eSUN PLA+ 1 kg spools as a pack of 1 or 4 at a FIXED 21,000 a spool
 * (24,000 struck), a colour per spool among the colours in stock; it replaces the owner's kits while
 * the event and its perk are on, and the owner's kits come back unchanged after.
 *
 * Fixture: tests/fixtures/printerOffers.ts (a real SQLite with every migration, the real routes),
 * plus the catalogue's eSUN PLA+ (slug esun-pla-plus) and the event switch.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { addPrinter, appAs, attachedRows, get, json, orderBody, post, printerId, put, setup, smart, type Json } from './fixtures/printerOffers';
import { printerPackingNote } from '../worker/routes/orders';
import { createInvoiceForOrder } from '../worker/lib/invoices';
import {
  spoolKey, winterPackId, winterPackItems, winterPackLinesMatch, winterPackSize, WINTER_PACK_BEFORE_UNIT_IQD, WINTER_PACK_UNIT_IQD,
} from '../packages/pricing/src/winterFilamentPack';
import { withWinterPacks } from '../worker/lib/winterFilamentPack';
import { applyPrinterDiscount, printerLineDiscount } from '../worker/lib/printerOffers';
import type { ResolvedPrice } from '../worker/lib/pricing';

/** eSUN PLA+ colours: red 3 on the shelf, black 10, white sold out, blue 10. */
function seedEsun(raw: DatabaseSync, priceIqd = 24_750) {
  raw.prepare(
    `INSERT INTO products (id,slug,name,name_ar,price_iqd,status,stock,options,colors,selling_type,sale_types,warranty_plans,ops_policy,images,inventory_mode)
     VALUES ('p_esun','esun-pla-plus','eSUN PLA+ 1kg','eSUN PLA+ ‏1 كغم',?,'active',0,'[]','[]','direct_sale','["direct_sale"]','[]','{}','[]','COLOR')`
  ).run(priceIqd);
  raw.exec(`
    INSERT INTO product_colors (id,product_id,name_en,name_ar,hex,sort,active,stock) VALUES
      ('e_red','p_esun','Red','أحمر','#FF0000',0,1,3),
      ('e_black','p_esun','Black','أسود','#000000',1,1,10),
      ('e_white','p_esun','White','أبيض','#FFFFFF',2,1,0),
      ('e_blue','p_esun','Blue','أزرق','#0000FF',3,1,10);
    INSERT INTO product_catalogs (product_id, catalog_id, position) VALUES ('p_esun','cat_f',9);
  `);
}

const ALL_OFF = { freeHomeDelivery: false, noCourierTax: false, noPrinterAdvance: false, noFilamentLimit: false, pauseMemberships: false };

function setEvent(raw: DatabaseSync, on: boolean, pack = true) {
  raw.prepare('INSERT INTO admin_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    'winterEvent',
    JSON.stringify({ enabled: on, starts_at: '2026-01-01T00:00:00.000Z', ends_at: null, perks: { ...ALL_OFF, winterFilamentPack: pack } })
  );
}

function winterSetup(opts: { on?: boolean; pack?: boolean; esunPrice?: number } = {}) {
  const s = setup();
  seedEsun(s.raw, opts.esunPrice);
  setEvent(s.raw, opts.on ?? true, opts.pack ?? true);
  return s;
}

const kitsOf = async (db: D1Database, query = 'qty=1&fulfillmentType=direct_sale') => json(await get(appAs(db, null), `/api/products/a1-printer/kits?${query}`));
const cartOf = async (a: ReturnType<typeof appAs>) => json(await get(a, '/api/cart'));
const esunRows = (raw: DatabaseSync) => attachedRows(raw).filter((r) => r.product_id === 'p_esun').map((r) => [r.color_id, r.qty, r.kit_unit_qty, r.kit_id]);
const add = (a: ReturnType<typeof appAs>, extras: Record<string, unknown>, qty = 1) => post(a, '/api/cart/items', { productId: 'p_a1', qty, services: smart(), ...extras });

// ------------------------------------------------------------------ the pure rules

test('pack ids, colour groups and the line match', () => {
  assert.deepEqual([winterPackSize('winter-pack-1'), winterPackSize('winter-pack-4'), winterPackSize('winter-pack-2'), winterPackSize('winter-pack-04'), winterPackSize('a1-starter'), winterPackSize(null)], [1, 4, null, null, null, null]);
  assert.deepEqual([winterPackId(4), spoolKey(3)], ['winter-pack-4', 'spool3']);
  assert.deepEqual(winterPackItems('p', ['r', 'r', 'b', 'w']).map((i) => [i.color_id, i.qty, i.color_mode]), [['r', 2, 'fixed'], ['b', 1, 'fixed'], ['w', 1, 'fixed']]);
  const l = (color_id: string, qty: number, product_id = 'p') => ({ product_id, option_value_ids: [] as string[], color_id, qty });
  assert.equal(winterPackLinesMatch(4, 'p', 2, [l('r', 4), l('b', 2), l('w', 2)]), true);
  assert.equal(winterPackLinesMatch(4, 'p', 2, [l('r', 4), l('b', 2)]), false, 'three spools, not four');
  assert.equal(winterPackLinesMatch(4, 'p', 2, [l('r', 5), l('b', 3)]), false, 'not a whole spool per printer');
  assert.equal(winterPackLinesMatch(1, 'p', 1, [l('r', 1, 'other')]), false, 'another product');
  assert.equal(winterPackLinesMatch(1, 'p', 1, []), false);
  assert.equal(winterPackLinesMatch(1, 'p', 1, [{ ...l('r', 1), option_value_ids: ['x'] }]), false);
});

test('the price is fixed: 21,000 a spool struck at 24,000, whatever the product costs or its offer', () => {
  const row = { kit_parent_id: 'ci_p', kit_id: 'winter-pack-4', kit_unit_qty: 2 };
  const d = printerLineDiscount(null, row);
  assert.ok(d);
  for (const own of [15_000, 24_750, 40_000]) {
    const resolved = { errors: [], regular_iqd: own + 2_000, applied_iqd: own, unit_subtotal_iqd: own + 500, offer_before_iqd: own + 1_000, applied_usd_cents: 1, unit_subtotal_usd_cents: 1 } as unknown as ResolvedPrice;
    const out: { resolved: ResolvedPrice; applied: ReturnType<typeof applyPrinterDiscount>['applied'] } = applyPrinterDiscount(resolved, d);
    const { resolved: r, applied } = out;
    assert.deepEqual([r.applied_iqd, r.unit_subtotal_iqd, r.offer_before_iqd], [WINTER_PACK_UNIT_IQD, WINTER_PACK_UNIT_IQD + 500, WINTER_PACK_BEFORE_UNIT_IQD], `own price ${own}`);
    assert.equal('applied_usd_cents' in r, false);
    assert.deepEqual([applied?.before_unit_iqd, applied?.discount_unit_iqd, applied?.fixed_price], [24_000, 3_000, true]);
  }
  // Another kit's line is untouched by the pack's rule.
  assert.equal(printerLineDiscount(null, { kit_parent_id: 'ci_p', kit_id: 'a1-starter' }), null);
});

test('the printer offer lists the two packs in place of the owner kits only while the pack is offered', () => {
  const offer = { kits: [{ id: 'a1-starter', title: { ar: 'a', en: 'a', ckb: 'a' } }], other: 1 };
  assert.deepEqual(withWinterPacks(offer, true).kits.map((k) => k.id), ['winter-pack-1', 'winter-pack-4']);
  assert.equal(withWinterPacks(offer, true).kits[1].title.ckb.includes('4'), true);
  assert.equal(withWinterPacks(offer, false), offer);
  assert.equal(withWinterPacks(offer, undefined), offer);
});

// ------------------------------------------------------------------ the kits endpoint

test('kits endpoint while the event runs: the two packs only, fixed figures, a colour picker per spool', async () => {
  const { db } = winterSetup();
  const body = await kitsOf(db, 'qty=1&fulfillmentType=direct_sale&colors=spool1:e_red,spool2:e_red,spool3:e_red');
  assert.deepEqual(body.kits.map((k: Json) => k.id), ['winter-pack-1', 'winter-pack-4'], 'the owner kits are replaced');
  assert.ok(body.addons.length > 0, 'the add-ons stay');
  const one = body.kits[0];
  assert.deepEqual([one.available, one.price_per_printer_iqd, one.before_per_printer_iqd, one.total_iqd, one.items.length], [true, 21_000, 24_000, 21_000, 1]);
  const four = body.kits[1];
  assert.deepEqual([four.price_per_printer_iqd, four.before_per_printer_iqd, four.discount_iqd, four.items.length], [84_000, 96_000, 12_000, 4]);
  assert.deepEqual(four.items.map((i: Json) => i.colour_key), ['spool1', 'spool2', 'spool3', 'spool4']);
  // Red has 3: the three spools that chose it hold them, so spool 4 cannot take red; white is sold out everywhere.
  const avail = (i: Json) => Object.fromEntries(i.colors.map((x: Json) => [x.id, x.available]));
  assert.deepEqual(avail(four.items[0]), { e_red: true, e_black: true, e_white: false, e_blue: true });
  assert.deepEqual(avail(four.items[3]), { e_red: false, e_black: true, e_white: false, e_blue: true });
  assert.deepEqual([four.items[3].chosen, four.items[3].color_id], ['random', 'e_black'], 'random takes the colour with the most room');
  assert.deepEqual([four.items[0].unit_price_iqd, four.items[0].before_unit_price_iqd], [21_000, 24_000]);
  // A sold-out colour: that pack cannot be added, and says why.
  const white = (await kitsOf(db, 'qty=1&fulfillmentType=direct_sale&colors=spool1:e_white')).kits[0];
  assert.deepEqual([white.available, white.items[0].reason], [false, 'KIT_COLOR_UNAVAILABLE']);
});

test('event off (or its perk off): the owner kits come back unchanged and no pack is listed', async () => {
  for (const s of [winterSetup({ on: false }), winterSetup({ on: true, pack: false })]) {
    const body = await kitsOf(s.db);
    assert.deepEqual(body.kits.map((k: Json) => k.id), ['a1-starter', 'a1-colour']);
  }
});

// ------------------------------------------------------------------ the cart and the checkout

test('1× pack: one eSUN line in the chosen colour, a kit line of the printer, at 21,000 in the cart and the quote', async () => {
  const { db, raw } = winterSetup();
  const a = appAs(db, 'buyer');
  await addPrinter(a, { kitId: 'winter-pack-1', kitColors: { spool1: 'e_blue' } });
  assert.deepEqual(esunRows(raw), [['e_blue', 1, 1, 'winter-pack-1']]);
  const cart = await cartOf(a);
  const printer = cart.items.find((i: Json) => i.productId === 'p_a1');
  assert.deepEqual([printer.kit.kit_id, printer.kit.current, printer.kit.total_iqd, printer.kit.before_iqd], ['winter-pack-1', true, 21_000, 24_000]);
  assert.equal(printer.kit.title.ar.includes('eSUN'), true);
  const line = cart.items.find((i: Json) => i.productId === 'p_esun');
  assert.equal(line.unit_price_iqd, 21_000);
  const q = await json(await post(a, '/api/orders/quote', orderBody()));
  assert.equal(q.success, true, JSON.stringify(q));
  const esun = q.quote.lines.filter((l: Json) => l.product_id === 'p_esun');
  assert.deepEqual(esun.map((l: Json) => [l.qty, l.unit_price_iqd, l.kit_line.kit_id]), [[1, 21_000, 'winter-pack-1']]);
});

test('4× pack, mixed colours, two printers: one line per colour following the printer, 84,000 a printer; the order holds them', async () => {
  const { db, raw } = winterSetup();
  const a = appAs(db, 'buyer');
  await addPrinter(a, { kitId: 'winter-pack-4', kitColors: { spool1: 'e_black', spool2: 'e_black', spool3: 'e_blue', spool4: 'e_red' } }, 2);
  assert.deepEqual(esunRows(raw).sort(), [['e_black', 4, 2, 'winter-pack-4'], ['e_blue', 2, 1, 'winter-pack-4'], ['e_red', 2, 1, 'winter-pack-4']].sort());
  const printer = (await cartOf(a)).items.find((i: Json) => i.productId === 'p_a1');
  assert.deepEqual([printer.kit.current, printer.kit.total_iqd, printer.kit.before_iqd], [true, 168_000, 192_000]);
  const q = await json(await post(a, '/api/orders/quote', orderBody()));
  assert.equal(q.success, true, JSON.stringify(q));
  const total = q.quote.lines.filter((l: Json) => l.product_id === 'p_esun').reduce((s: number, l: Json) => s + l.unit_price_iqd * l.qty, 0);
  assert.equal(total, 168_000);
  const placed = await json(await post(a, '/api/orders', orderBody()));
  assert.equal(placed.success, true, JSON.stringify(placed));
  const lines = raw.prepare("SELECT color_id, qty, unit_price_iqd, kit_id, kit_parent_item_id FROM order_items WHERE order_id = ? AND kit_id IS NOT NULL ORDER BY color_id").all(placed.order.id) as Array<Record<string, unknown>>;
  assert.deepEqual(lines.map((l) => [l.color_id, l.qty, l.unit_price_iqd, l.kit_id, !!l.kit_parent_item_id]), [
    ['e_black', 4, 21_000, 'winter-pack-4', true], ['e_blue', 2, 21_000, 'winter-pack-4', true], ['e_red', 2, 21_000, 'winter-pack-4', true],
  ]);
  const stock = raw.prepare("SELECT id, stock FROM product_colors WHERE product_id = 'p_esun' ORDER BY sort").all() as Array<{ id: string; stock: number }>;
  assert.equal(typeof stock[0].stock, 'number');
});

test('a sold-out, an unknown or an over-picked colour is refused, nothing written', async () => {
  const { db, raw } = winterSetup();
  const a = appAs(db, 'buyer');
  const white = await json(await add(a, { kitId: 'winter-pack-1', kitColors: { spool1: 'e_white' } }));
  assert.deepEqual([white.code, white.details.kit_id, white.details.color_id, white.details.reason], ['KIT_COLOR_UNAVAILABLE', 'winter-pack-1', 'e_white', 'SOLD_OUT']);
  const unknown = await json(await add(a, { kitId: 'winter-pack-1', kitColors: { spool1: 'c_red' } }));
  assert.deepEqual([unknown.code, unknown.details.reason], ['KIT_COLOR_UNAVAILABLE', 'NOT_A_COLOUR']);
  // Red has 3 on the shelf: four red spools do not fit.
  const tooMany = await json(await add(a, { kitId: 'winter-pack-4', kitColors: { spool1: 'e_red', spool2: 'e_red', spool3: 'e_red', spool4: 'e_red' } }));
  assert.deepEqual([tooMany.code, tooMany.details.color_id, tooMany.details.reason], ['KIT_COLOR_UNAVAILABLE', 'e_red', 'SOLD_OUT']);
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM cart_items WHERE user_id = 'buyer'").get()!.n, 0);
  // Spools left on «random» take colours with room.
  await addPrinter(a, { kitId: 'winter-pack-4', kitColors: { spool1: 'e_red', spool2: 'e_red', spool3: 'e_red' } });
  assert.deepEqual(esunRows(raw).sort(), [['e_black', 1, 1, 'winter-pack-4'], ['e_red', 3, 3, 'winter-pack-4']].sort());
});

test('the price never follows the eSUN product: cheaper or dearer, the cart and the quote say 21,000', async () => {
  for (const price of [15_000, 39_000]) {
    const { db, raw } = winterSetup({ esunPrice: price });
    const a = appAs(db, 'buyer');
    await addPrinter(a, { kitId: 'winter-pack-1', kitColors: { spool1: 'e_black' } });
    assert.equal((await cartOf(a)).items.find((i: Json) => i.productId === 'p_esun').unit_price_iqd, 21_000);
    assert.equal(esunRows(raw).length, 1);
    const q = await json(await post(a, '/api/orders/quote', orderBody()));
    assert.equal(q.success, true, JSON.stringify(q));
    assert.equal(q.quote.lines.find((l: Json) => l.product_id === 'p_esun').unit_price_iqd, 21_000);
  }
});

test('while the pack is offered the owner kits cannot be chosen; event off: no pack accepted, a pack in the cart is refused at checkout', async () => {
  const on = winterSetup();
  const a = appAs(on.db, 'buyer');
  assert.equal((await json(await add(a, { kitId: 'a1-starter' }))).code, 'KIT_NOT_OFFERED');
  await addPrinter(a, { kitId: 'winter-pack-1', kitColors: { spool1: 'e_blue' } });
  setEvent(on.raw, false);
  const q = await json(await post(a, '/api/orders/quote', orderBody()));
  assert.deepEqual([q.code, q.details?.cart_item_id], ['KIT_CHANGED', printerId(on.raw)]);

  const off = winterSetup({ on: false });
  const b = appAs(off.db, 'buyer');
  assert.equal((await json(await add(b, { kitId: 'winter-pack-1', kitColors: { spool1: 'e_blue' } }))).code, 'KIT_NOT_OFFERED');
  await addPrinter(b, { kitId: 'a1-starter' });
  assert.equal((await json(await post(b, '/api/orders/quote', orderBody()))).success, true, 'the owner kit sells as before');
});

// ------------------------------------------------------------------ coordinator rulings (round 2 follow-ups)

function proWithRule(raw: DatabaseSync, percent: number) {
  raw.exec(`UPDATE admin_settings SET value = '{"paused":false,"since":null}' WHERE key = 'proPause'`);
  raw.exec(`
    INSERT INTO approved_addresses (id,user_id,version,name,phone_e164,address,landmark,state)
      VALUES ('ap_b','buyer',1,'Sara','+9647701234567','Baghdad, Karrada 12','','approved');
    INSERT INTO memberships (id,user_id,plan_id,tier,state,duration_months,price_paid_iqd,starts_at,expires_at)
      VALUES ('m_b','buyer','pro_12mo','pro','active',12,499000,'2026-01-01T00:00:00.000Z','2099-01-01T00:00:00.000Z');
    INSERT INTO membership_benefit_rules (id,tier,benefit_type,scope,discount_mode,percent,max_quantity,enabled)
      VALUES ('r_all','pro','product_discount','global','percent',${percent},50,1);
  `);
}

test('a PRO rule of 20% never touches the pack: 21,000 flat in the cart, the quote and the order, no membership saving on its lines', async () => {
  const { db, raw } = winterSetup();
  proWithRule(raw, 20);
  const a = appAs(db, 'buyer');
  await addPrinter(a, { kitId: 'winter-pack-4', kitColors: { spool1: 'e_black', spool2: 'e_blue', spool3: 'e_black', spool4: 'e_red' } });
  // A plain filament beside it: the same rule saves there (the rule is live).
  assert.equal((await post(a, '/api/cart/items', { productId: 'p_pla', qty: 1 })).status, 200);
  const cart = await cartOf(a);
  for (const l of cart.items.filter((i: Json) => i.productId === 'p_esun')) assert.equal(l.unit_price_iqd, 21_000);
  const memberLines = (cart.membership?.lines ?? []) as Json[];
  assert.ok(memberLines.some((l) => l.product_id === 'p_pla' && l.total_iqd > 0), JSON.stringify(cart.membership));
  assert.deepEqual(memberLines.filter((l) => l.product_id === 'p_esun').map((l) => l.total_iqd), [0, 0, 0]);
  const q = await json(await post(a, '/api/orders/quote', orderBody()));
  assert.equal(q.success, true, JSON.stringify(q));
  const esun = q.quote.lines.filter((l: Json) => l.product_id === 'p_esun');
  assert.equal(esun.reduce((s: number, l: Json) => s + l.unit_price_iqd * l.qty, 0), 84_000);
  const placed = await json(await post(a, '/api/orders', orderBody()));
  assert.equal(placed.success, true, JSON.stringify(placed));
  const rows = raw.prepare("SELECT product_id, unit_price_iqd, qty, membership_discount_iqd FROM order_items WHERE order_id = ? AND product_id IN ('p_esun','p_pla')").all(placed.order.id) as Array<Record<string, number | string>>;
  const pack = rows.filter((r) => r.product_id === 'p_esun');
  assert.deepEqual([pack.reduce((s, r) => s + Number(r.unit_price_iqd) * Number(r.qty), 0), pack.every((r) => !Number(r.membership_discount_iqd))], [84_000, true]);
  assert.ok(Number(rows.find((r) => r.product_id === 'p_pla')!.membership_discount_iqd) > 0, 'the plain filament keeps its saving');
});

test('an owner kit already in the cart when the event starts: the cart flags it and the checkout asks for the winter pack', async () => {
  const { db, raw } = winterSetup({ on: false });
  const a = appAs(db, 'buyer');
  await addPrinter(a, { kitId: 'a1-starter' });
  setEvent(raw, true);
  const printer = (await cartOf(a)).items.find((i: Json) => i.productId === 'p_a1');
  assert.deepEqual([printer.kit.kit_id, printer.kit.current, printer.kit.winter_pack_only], ['a1-starter', false, true]);
  const q = await json(await post(a, '/api/orders/quote', orderBody()));
  assert.deepEqual([q.code, q.details?.cart_item_id, q.details?.kit_id], ['KIT_WINTER_PACK_ONLY', printerId(raw), 'a1-starter']);
  // Swapping to the pack clears it.
  assert.equal((await put(a, `/api/cart/items/${printerId(raw)}/extras`, { kitId: 'winter-pack-1', kitColors: { spool1: 'e_blue' } })).status, 200);
  assert.equal((await json(await post(a, '/api/orders/quote', orderBody()))).success, true);
});

test('a partial colour change keeps every spool it does not name', async () => {
  const { db, raw } = winterSetup();
  const a = appAs(db, 'buyer');
  await addPrinter(a, { kitId: 'winter-pack-4', kitColors: { spool1: 'e_black', spool2: 'e_blue', spool3: 'e_black', spool4: 'e_blue' } });
  const res = await put(a, `/api/cart/items/${printerId(raw)}/extras`, { kitColors: { spool4: 'e_red' } });
  assert.equal(res.status, 200, JSON.stringify(await json(res.clone())));
  const by = Object.fromEntries(esunRows(raw).map(([c, q]) => [String(c), Number(q)]));
  assert.deepEqual(by, { e_black: 2, e_blue: 1, e_red: 1 });
});

test('after ordering the pack is named, never its id: the order (customer and admin share it), the invoice and the packing note', async () => {
  const { db, raw } = winterSetup();
  const a = appAs(db, 'buyer');
  await addPrinter(a, { kitId: 'winter-pack-4', kitColors: { spool1: 'e_black', spool2: 'e_black', spool3: 'e_blue', spool4: 'e_red' } });
  const placed = await json(await post(a, '/api/orders', orderBody()));
  assert.equal(placed.success, true, JSON.stringify(placed));
  const detail = await json(await get(a, `/api/orders/${placed.order.id}`));
  const order = detail.order ?? detail;
  const kitItems = (order.items as Json[]).filter((i) => i.kit);
  assert.equal(kitItems.length, 3);
  for (const i of kitItems) assert.deepEqual(i.kit.title, { ar: 'باقة فلامنت الشتاء ×4', en: 'Winter filament pack ×4', ckb: 'پاکێجی فیلامێنتی زستان ×4' });
  const note = printerPackingNote(
    [
      { kit: { parent_cart_item_id: 'p1', kit_id: 'winter-pack-4', unit_qty: 2 }, name_ar: 'eSUN PLA+', name: 'eSUN PLA+', variant: 'أسود', qty: 2 },
      { kit: { parent_cart_item_id: 'p1', kit_id: 'winter-pack-4', unit_qty: 1 }, name_ar: 'eSUN PLA+', name: 'eSUN PLA+', variant: 'أزرق', qty: 1 },
    ] as unknown as Parameters<typeof printerPackingNote>[0],
    'p1'
  );
  assert.equal(note, 'يُغلَّف معها باقة فلامنت الشتاء ×4: eSUN PLA+ (أسود) ×2، eSUN PLA+ (أزرق) ×1');
  assert.equal(note.includes('winter-pack'), false);
  const inv = await createInvoiceForOrder({ DB: db } as unknown as Parameters<typeof createInvoiceForOrder>[0], placed.order.id).catch((e) => e as Error);
  if (inv && !(inv instanceof Error)) {
    const snap = JSON.parse((raw.prepare('SELECT snapshot FROM invoices WHERE order_id = ?').get(placed.order.id) as { snapshot: string }).snapshot);
    const lines = (snap.lines as Json[]).filter((l) => l.product_id === 'p_esun');
    assert.equal(lines.length, 3);
    // In the invoice's own language (the owner's), the pack's name before the colour.
    const names = ['باقة فلامنت الشتاء ×4', 'Winter filament pack ×4', 'پاکێجی فیلامێنتی زستان ×4'];
    for (const l of lines) assert.equal(names.some((x) => String(l.variant).startsWith(`${x} · `)), true, l.variant);
    assert.equal(JSON.stringify(snap).includes('winter-pack'), false);
  } else {
    assert.fail(`invoice not built: ${String(inv)}`);
  }
});

test('no coupon takes anything off the pack — not even a stacking code; the plain filament beside it takes the 10%', async () => {
  const { db, raw } = winterSetup();
  // stacks = 1: a code that joins other discounts — the pack's struck 24,000 must not let it in either.
  raw.exec(`INSERT INTO coupons (id,code,kind,value,min_total_iqd,active,stacks) VALUES ('cp_w','STACK10','percent',10,0,1,1)`);
  const a = appAs(db, 'buyer');
  await addPrinter(a, { kitId: 'winter-pack-4', kitColors: { spool1: 'e_black', spool2: 'e_blue', spool3: 'e_black', spool4: 'e_red' } });
  assert.equal((await post(a, '/api/cart/items', { productId: 'p_pla', qty: 1 })).status, 200);
  const q = await json(await post(a, '/api/orders/quote', orderBody({ couponCode: 'STACK10' })));
  assert.equal(q.success, true, JSON.stringify(q));
  const esun = q.quote.lines.filter((l: Json) => l.product_id === 'p_esun');
  assert.equal(esun.reduce((s: number, l: Json) => s + l.unit_price_iqd * l.qty, 0), 84_000);
  const placed = await json(await post(a, '/api/orders', orderBody({ couponCode: 'STACK10' })));
  assert.equal(placed.success, true, JSON.stringify(placed));
  const rows = raw.prepare("SELECT product_id, coupon_discount_iqd FROM order_items WHERE order_id = ? AND product_id IN ('p_esun','p_pla')").all(placed.order.id) as Array<Record<string, number | string>>;
  assert.deepEqual(rows.filter((r) => r.product_id === 'p_esun').map((r) => Number(r.coupon_discount_iqd) || 0), [0, 0, 0]);
  assert.ok(Number(rows.find((r) => r.product_id === 'p_pla')!.coupon_discount_iqd) > 0, 'the code is live on the plain filament');

  // A code naming ONLY the eSUN product finds nothing to discount: refused or worth nothing, never off the pack.
  raw.exec(`INSERT INTO coupons (id,code,kind,value,min_total_iqd,active,stacks,scope,product_id) VALUES ('cp_e','ESUN10','percent',10,0,1,1,'product','p_esun')`);
  const b = appAs(db, 'buyer');
  await addPrinter(b, { kitId: 'winter-pack-1', kitColors: { spool1: 'e_blue' } });
  const q2 = await json(await post(b, '/api/orders/quote', orderBody({ couponCode: 'ESUN10' })));
  const off = q2.success ? Number(q2.quote.coupon?.discount_iqd ?? 0) : 0;
  assert.equal(off, 0, JSON.stringify(q2.quote?.coupon ?? q2));
});
