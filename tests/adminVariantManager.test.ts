import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  combinationKey, deriveInventoryMode, emptyFulfillment, emptyPrices, emptyRelations, relationsToWire,
  type FormColor, type FormValue, type RelationsState,
} from '../src/components/adminProducts/form/model';
import {
  copyOption, inventoryRows, linkColors, newVariant, refusalKey, statusOf, tabFor,
} from '../src/components/adminProducts/form/variants/variantState';

const product = { name: 'PLA', direct: true, stock: 20, reserved: 2, low_stock_threshold: 3, update: () => {} };
function option(id: string, direct = true): FormValue {
  return {
    ...emptyPrices(), id, active: true, name_en: id, sort: 0, sku_part: id, image: '', stock: 9, reserved: 2,
    low_stock_threshold: 3, variant_label: '', variant_key: id, availability_type: '',
    lead_time_text: '', lead_time_min_days: null, lead_time_max_days: null,
    fulfillments: [emptyFulfillment('direct_sale', direct), emptyFulfillment('pre_order', !direct)],
  };
}
const color = (id: string): FormColor => ({
  ...emptyPrices(), id, active: true, name_en: id, sort: 0, sku_part: '', hex: '#111', image: '',
  stock: null, reserved: 0, low_stock_threshold: null, option_value_ids: [],
});
const fixture = (): RelationsState => ({
  ...emptyRelations(), inventory_mode: 'OPTION',
  groups: [{ id: 'g', name_en: 'Printer', active: true, sort: 0, values: [option('a'), option('b'), option('pre', false)] }],
  colors: [color('red'), color('blue')],
});

test('simple product, pre-orders, reservations and low stock use the existing dashboard rules', () => {
  const simple = inventoryRows(emptyRelations(), product);
  assert.equal(simple.length, 1);
  assert.equal(simple[0].source, product);
  assert.deepEqual(statusOf(simple[0].source), { key: 'in', available: 18 });
  assert.equal(statusOf({ ...product, stock: 5 }).key, 'low');
  assert.equal(statusOf({ ...product, stock: 2 }).key, 'out');
  assert.deepEqual(inventoryRows(emptyRelations(), { ...product, direct: false }), []);
  assert.deepEqual(inventoryRows(fixture(), product).map(r => r.key), ['option:a','option:b']);
});

test('relinking and visibility never copy or lose an existing shelf or a legacy colour counter', () => {
  const rel = fixture();
  rel.inventory_mode = 'VARIANT_COMBINATION';
  rel.colors[0].stock = 51;
  const saved = { ...newVariant({ option_value_ids: ['a'], color_id: 'red' }), stock: 17, reserved: 3, sku: 'saved' };
  rel.variants.push(saved);
  const moved = linkColors(rel, new Set(['red']), ['b']);
  assert.equal(moved.variants.find(r => r.id === saved.id), saved);
  assert.equal(inventoryRows(moved, product).find(r => r.key === 'o:b|c:red')?.source.stock, null);
  assert.ok(!inventoryRows(moved, product).some(r => r.variant === saved));
  const back = linkColors(moved, new Set(['red']), ['a']);
  back.colors[1].active = false;
  const found = inventoryRows(back, product).find(r => r.variant === saved);
  assert.equal(found?.source.stock, 17);
  assert.equal(found?.source.reserved, 3);
  const wire = relationsToWire(back, rel);
  assert.equal(wire.variants.find(v => v.id === saved.id)?.stock, 17);
  assert.equal(wire.stock_baseline?.variant[0].stock, 17);
  assert.equal(wire.colors[0].stock, 51);
  assert.equal(new Set(wire.variants.map(combinationKey)).size, wire.variants.length);
});

test('bulk links use OR inside a group and AND across groups with global colours and mixed stock', () => {
  const rel = fixture();
  rel.groups.push({ id: 'size', name_en: 'Size', sort: 1, active: true, values: [option('s', false), option('l', false)] });
  rel.colors = Array.from({ length: 34 }, (_, i) => color('c' + i));
  const ids = new Set(rel.colors.slice(0, 33).map(c => c.id));
  const linked = linkColors(rel, ids, ['a','b','s']);
  const rows = inventoryRows(linked, product);
  assert.equal(rows.length, 33 * 2 + 4);
  assert.equal(rows.filter(r => r.combo.color_id === 'c1').length, 2);
  assert.equal(rows.filter(r => r.combo.option_value_ids.includes('l')).length, 2);
  assert.equal(rows.filter(r => r.combo.option_value_ids.includes('pre')).length, 0);
  assert.ok(rows.every(r => r.source.stock === null));
  assert.ok(relationsToWire(linked).variants.every(r => r.stock === 0));
  const mixed = linkColors(fixture(), new Set(['red','blue']), ['a']);
  assert.equal(inventoryRows(mixed, product).find(r => r.key === 'o:b')?.source.stock, 9);
  assert.equal(relationsToWire(mixed).inventory_mode, 'VARIANT_COMBINATION');
});

test('legacy colour quantities stay on their original rows, copies never carry holds', () => {
  const rel = emptyRelations();
  rel.colors = [{ ...color('green'), stock: 19, reserved: 4 }];
  rel.inventory_mode = deriveInventoryMode(rel);
  assert.equal(inventoryRows(rel, product)[0].source, rel.colors[0]);
  const source = option('a');
  source.fulfillments[1].capacity_reserved = 2;
  source.fulfillments[1].transports[0].capacity = 7;
  const copy = copyOption(source, 'copy');
  assert.equal(copy.stock, null);
  assert.equal(copy.reserved, 0);
  assert.equal(copy.sku_part, '');
  assert.equal(copy.fulfillments[1].capacity_reserved, 0);
  assert.equal(copy.fulfillments[1].transports[0].capacity, null);
  assert.equal(source.fulfillments[1].capacity_reserved, 2);
});

test('validation points to the correct tab and the stable ID from the submitted order', () => {
  const rel = fixture();
  assert.equal(refusalKey(rel, {}, ['colors[1].hex invalid']), 'color_hex:blue');
  assert.equal(refusalKey(rel, {}, ['groups[0].values[0].stock invalid']), 'option_stock:a');
  assert.equal(refusalKey(rel, {}, ['Printer[1].name_en']), 'value:b');
  assert.equal(refusalKey(rel, {}, ['fulfillment.a.pre_order']), 'value_availability:a');
  assert.equal(tabFor('color_hex:blue'), 'colors');
  assert.equal(tabFor('option_stock:a'), 'inventory');
  assert.equal(tabFor('value_availability:pre'), 'options');
  assert.equal(tabFor('variant:abc'), 'inventory');
  assert.equal(tabFor('warranty'), undefined);
});
