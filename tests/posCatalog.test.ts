import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PosProduct, PosLineInput, PosPrinterChoice } from '@levonis/contracts/pos';
import { description, posPrinterFee, posPrinterLabel } from '../src/components/adminOrders/posCart';
import { parsePosServices, resolvePosLines, searchPosCatalog } from '../worker/lib/posCatalog';
import type { Env } from '../worker/lib/types';
import { pricingWorld } from './fixtures/procurementPricing';
import { seedOptionless, writeV2 } from './fixtures/pricingV2';
import { legacyProductId } from './fixtures/legacyCatalogue';
import { liveConfig, setConfig, setup } from './fixtures/printerOffers';
import { publishSeededV2 } from './fixtures/autoPublish';

function line(p: PosProduct, index = 0, qty = 1): PosLineInput {
  const { color_id, option_value_ids, unit_price_iqd } = p.variants[index]!;
  return { product_id: p.id, option_value_ids, color_id, unit_price_iqd, qty, serials: [] };
}

test('BASE reads real published prices, counts shared reservations and guards the sale batch', async () => {
  const { db, raw } = pricingWorld();
  const env = { DB: db } as Env;
  seedOptionless(raw, 'p_pos', { colours: 2 });
  await writeV2(db, 'p_pos', { method: 'usd', points: [{ scope: 'product', scope_id: '', kind: 'fixed', usd: '20' }] });
  raw.exec("UPDATE products SET stock_reserved=2, sku='POS123' WHERE id='p_pos'");
  const [p] = await searchPosCatalog(env, 'pos123', 'ckb');
  assert.ok(p);
  assert.equal(p.name, 'بەرهەم');
  assert.equal(p.variants.length, 2);
  assert.equal(p.variants[0]!.available, 3);
  assert.equal(p.variants[0]!.unit_price_iqd, 32_000);
  assert.equal(p.variants[0]!.stock_key, p.variants[1]!.stock_key);
  assert.doesNotMatch(JSON.stringify(p), /cost_iqd|pricing_snapshot|ops_policy|sku_prices/);
  await assert.rejects(resolvePosLines(env, [line(p, 0, 2), line(p, 1, 2)]), { code: 'POS_STOCK_CHANGED' });
  await assert.rejects(resolvePosLines(env, [{ ...line(p), unit_price_iqd: 1 }]), { code: 'POS_PRICE_CHANGED' });
  await assert.rejects(resolvePosLines(env, [{ ...line(p), color_id: 'missing' }]), { code: 'POS_ITEM_UNAVAILABLE' });
  const [resolved] = await resolvePosLines(env, [line(p)]);
  assert.ok(resolved);
  await db.batch(resolved.guards);
  await writeV2(db, 'p_pos', { method: 'usd', points: [{ scope: 'product', scope_id: '', kind: 'fixed', usd: '21' }] });
  await assert.rejects(db.batch(resolved.guards));
  raw.close();
});

test('live COLOR stock uses reserved counts and only the requested colour counter', async () => {
  const { raw, env } = setup();
  await publishSeededV2(raw);
  raw.exec("UPDATE product_colors SET reserved=2 WHERE id='c_red'");
  const [p] = await searchPosCatalog(env, 'PETG');
  assert.ok(p);
  assert.deepEqual(p.variants.map(v => v.available), [1, 10, 10]);
  assert.equal(p.variants[0]!.color_label, 'أحمر');
  const [red, black] = await resolvePosLines(env, [line(p), line(p, 1, 10)]);
  assert.equal(red?.targets[0]?.scope_id, 'c_red');
  assert.equal(black?.targets[0]?.scope_id, 'c_black');
  raw.close();
});

test('a printer needs one serial per unit and defaults to the published Smart package', async () => {
  const { raw, db, env } = setup();
  await publishSeededV2(raw);
  const [printer] = await searchPosCatalog(env, 'طابعة');
  assert.ok(printer);
  assert.deepEqual(printer.variants[0]!.serial_labels, ['S/N']);
  assert.equal(printer.variants[0]!.unit_price_iqd, 884_000);
  assert.equal(printer.variants[0]!.printer_base_iqd, 840_000);
  assert.match(description(printer.variants[0]!), /الاختيار الذكي.*Levo Care/);
  assert.doesNotMatch(JSON.stringify(printer), /labor_iqd|membership_tier|store_bundles|live_whatsapp|kits|addons/);
  assert.match(description(printer.variants[0]!), /12/);
  const input = line(printer, 0, 2);
  await assert.rejects(resolvePosLines(env, [{ ...input, serials: ['ONE'] }]), { code: 'POS_SERIAL_COUNT' });
  const [sale] = await resolvePosLines(env, [{ ...input, serials: ['ONE', 'TWO'] }]);
  assert.ok(sale?.services_snapshot);
  assert.match(sale.services_snapshot, /w12/);
  assert.equal(JSON.parse(sale.services_snapshot).selection.package, 'smart');
  assert.equal(JSON.parse(sale.services_snapshot).care_months, 12);
  await db.batch(sale.guards);
  raw.close();
});

test('anchored Smart, customised and bare printers share one SKU but keep independent prices and coverage', async () => {
  const config = liveConfig({ price_anchor: 'smart' });
  const { raw, db, env } = setup({ config });
  await publishSeededV2(raw);
  const [p] = await searchPosCatalog(env, 'p_a1', 'en');
  assert.ok(p);
  const v = p.variants[0]!;
  assert.ok(v.services && v.services_offer);
  assert.equal(v.services.package, 'smart');
  assert.match(description(v, 'en'), /Smart Choice/);
  assert.equal(v.unit_price_iqd, 840_000);
  assert.equal(v.printer_base_iqd, 796_000);
  const services_revision = v.services_offer.revision;
  const custom: PosPrinterChoice = { ...v.services, package: 'custom', warranty: 'w24', care: 'none', packaging: 'extra' };
  const just: PosPrinterChoice = {
    ...v.services, package: 'just', warranty: 'none', ack_no_warranty: true, care: 'none', packaging: 'standard',
  };
  const item = (choice: PosPrinterChoice, sn: string) => ({
    ...line(p), serials: [sn], services: choice, services_revision,
    unit_price_iqd: v.printer_base_iqd! + posPrinterFee(v.services_offer!, choice)!,
  });
  const items = [item(v.services, 'ONE'), item(custom, 'TWO'), item(just, 'THREE')];
  const sales = await resolvePosLines(env, items);
  assert.deepEqual(sales.map(s => s.unit_price_iqd), [840_000, 903_000, 796_000]);
  const snapshots = sales.map(s => JSON.parse(s.services_snapshot!));
  assert.deepEqual(snapshots.map(s => s.selection.package), ['smart', 'custom', 'just']);
  assert.deepEqual(snapshots.map(s => s.warranty_months), [12, 24, 0]);
  assert.deepEqual(snapshots.map(s => s.care_months), [12, 0, 0]);
  assert.ok(snapshots.every(s => s.selection.delivery === 'pickup' && s.delivery_fee_iqd == null));
  assert.equal(sales[1]!.option_label, v.option_label);
  assert.match(posPrinterLabel(custom), /24.*حماية إضافية/);
  assert.match(posPrinterLabel(just), /بلا ضمان/);
  await assert.rejects(resolvePosLines(env, [...items, { ...items[1]!, qty: 3, serials: ['FOUR', 'FIVE', 'SIX'] }]),
    { code: 'POS_STOCK_CHANGED' });
  await assert.rejects(resolvePosLines(env, [{ ...items[1]!, unit_price_iqd: 840_000 }]), { code: 'POS_PRICE_CHANGED' });
  await assert.rejects(resolvePosLines(env, [{ ...items[0]!, services: { ...custom, package: 'smart' } }]),
    { code: 'POS_SERVICES_CHANGED' });
  for (const change of [{ inspection: 'full' }, { academy: 'live_whatsapp' }, { package: 'complete' },
    { delivery: 'economy' }, { fee_iqd: 0 }, { confirmed: false }, { ack_no_warranty: false }]) {
    assert.throws(() => parsePosServices({ ...just, ...change }, services_revision), { code: 'POS_INVALID_SERVICES' });
  }
  assert.throws(() => parsePosServices(custom, undefined), { code: 'POS_INVALID_SERVICES' });
  const [filament] = await searchPosCatalog(env, 'p_pla');
  assert.ok(filament);
  await assert.rejects(resolvePosLines(env, [{ ...line(filament), services: custom, services_revision }]),
    { code: 'POS_SERVICES_CHANGED' });
  setConfig(raw, { ...config, revision: services_revision + 1 });
  await assert.rejects(db.batch(sales[0]!.guards));
  await assert.rejects(resolvePosLines(env, items), { code: 'POS_SERVICES_CHANGED' });
  raw.close();
});

test('a printer falls back to labelled custom warranty if Smart requires a pre-dispatch inspection', async () => {
  const config = liveConfig();
  config.packages = { ...config.packages, smart: { ...config.packages.smart, inspection: 'full' } };
  const { raw, env } = setup({ config });
  await publishSeededV2(raw);
  const [p] = await searchPosCatalog(env, 'p_a1');
  assert.ok(p);
  const v = p.variants[0]!;
  assert.equal(v.services?.package, 'custom');
  assert.equal(v.services?.inspection, 'none');
  assert.equal(v.services_offer?.packages.smart, null);
  assert.equal(v.unit_price_iqd, 865_000);
  assert.match(description(v), /مخصص/);
  const [sale] = await resolvePosLines(env, [{ ...line(p), serials: ['ONE'] }]);
  assert.equal(JSON.parse(sale!.services_snapshot!).selection.package, 'custom');
  raw.close();
});

test('filament variant sales resolve exactly one combination and reject unavailable models', async () => {
  const { db, raw } = pricingWorld();
  const env = { DB: db } as Env;
  const id = legacyProductId('bambu-lab-pla-basic-filament');
  await writeV2(db, id, { method: 'usd', points: [{ scope: 'product', scope_id: '', kind: 'fixed', usd: '25' }] });
  raw.prepare('UPDATE product_variants SET reserved=1 WHERE id=?').run(`${id}_v0`);
  const [p] = await searchPosCatalog(env, 'pla basic');
  assert.ok(p);
  assert.equal(p.variants.length, 60);
  const idx = p.variants.findIndex(v => v.option_value_ids[0] === `${id}_o0` && v.color_id === `${id}_c0`);
  assert.equal(p.variants[idx]?.available, 4);
  const input = line(p, idx, 4);
  const [sale] = await resolvePosLines(env, [input]);
  assert.equal(sale?.targets[0]?.scope_id, `${id}_v0`);
  raw.prepare('UPDATE product_variants SET stock=1 WHERE id=?').run(`${id}_v0`);
  await assert.rejects(resolvePosLines(env, [input]), { code: 'POS_ITEM_UNAVAILABLE' });
  raw.close();
});

test('option stock is separate from base quantity and pre-order only products are excluded', async () => {
  const { db, raw } = pricingWorld();
  const env = { DB: db } as Env;
  const id = 'p_option';
  seedOptionless(raw, id);
  raw.exec(`
    UPDATE products SET inventory_mode='OPTION',stock=0 WHERE id='p_option';
    INSERT INTO product_option_groups (id,product_id,name_en,active) VALUES ('po_g','p_option','Size',1);
    INSERT INTO product_option_values (id,product_id,group_id,name_en,stock,reserved,active)
      VALUES ('po01','p_option','po_g','Small',15,5,1), ('po02','p_option','po_g','Large',0,0,1);
  `);
  await writeV2(db, id, { method: 'usd', points: [{ scope: 'product', scope_id: '', kind: 'fixed', usd: '22' }] });
  const [p] = await searchPosCatalog(env, id);
  assert.ok(p);
  assert.equal(p.variants.length, 1);
  assert.equal(p.variants[0]?.available, 10);
  const [sale] = await resolvePosLines(env, [line(p, 0, 10)]);
  assert.equal(sale?.targets[0]?.scope_id, 'po01');
  seedOptionless(raw, 'p_pre', { saleTypes: ['pre_order'] });
  await writeV2(db, 'p_pre', { method: 'usd', points: [{ scope: 'product', scope_id: '', kind: 'fixed', usd: '20' }] });
  assert.deepEqual(await searchPosCatalog(env, 'p_pre'), []);
  raw.close();
});
