import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PosProduct, PosLineInput } from '@levonis/contracts/pos';
import { resolvePosLines, searchPosCatalog } from '../worker/lib/posCatalog';
import type { Env } from '../worker/lib/types';
import { pricingWorld } from './fixtures/procurementPricing';
import { seedOptionless, writeV2 } from './fixtures/pricingV2';
import { legacyProductId } from './fixtures/legacyCatalogue';
import { setup } from './fixtures/printerOffers';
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

test('a printer needs one serial per unit and freezes only warranty coverage', async () => {
  const { raw, db, env } = setup();
  await publishSeededV2(raw);
  const [printer] = await searchPosCatalog(env, 'طابعة');
  assert.ok(printer);
  assert.deepEqual(printer.variants[0]!.serial_labels, ['S/N']);
  assert.match(printer.variants[0]!.option_label ?? '', /12/);
  const input = line(printer, 0, 2);
  await assert.rejects(resolvePosLines(env, [{ ...input, serials: ['ONE'] }]), { code: 'POS_SERIAL_COUNT' });
  const [sale] = await resolvePosLines(env, [{ ...input, serials: ['ONE', 'TWO'] }]);
  assert.ok(sale?.services_snapshot);
  assert.match(sale.services_snapshot, /w12/);
  await db.batch(sale.guards);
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
