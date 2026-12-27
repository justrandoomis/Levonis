import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { PosPrinterChoice, PosProduct, PosVariant } from '@levonis/contracts/pos';
import { checkCart, cleanBuyerName, configurePrinter, newSelection, parseQuantity, quantity, remaining, salePayload, sameModel, total } from '../src/components/adminOrders/posCart';

function shade(id: string, available: number): PosVariant {
  return {
    option_value_ids: ['spool', id], option_key: 'spool', option_label: 'Spool', color_id: null,
    color_label: id, color_hex: null, image: null, unit_price_iqd: 21000,
    stock_key: id, available, stock_targets: [{ key: 'spool', available: 25 }, { key: id, available }], serial_labels: [],
  };
}

const green = shade('green', 24);
const white = shade('white', 8);
const filament: PosProduct = { id: 'f', name: 'Filament', variants: [green, white], image: null };
const english = (_ar: string, en: string) => en;

test('Warehouse selection remains independent until added and shared counters include all colours', () => {
  const first = { ...newSelection(filament), qty: parseQuantity('١٠') };
  const rows = [first];
  const second = { ...newSelection(filament, white), qty: parseQuantity('۸') };
  assert.equal(total(rows), 210000);
  assert.equal(quantity(rows), 10);
  assert.equal(remaining(green, rows), 14);
  assert.equal(remaining(white, rows), 8);
  assert.equal(checkCart([...rows, second], english), '');
  assert.equal(checkCart([], english), 'Add a product first.');
  const over = [{ ...first, qty: 19 }, second];
  assert.equal(remaining(white, over), -2);
  assert.match(checkCart(over, english), /stock/);
  assert.equal(checkCart([{ ...first, qty: 0 }], english), 'Enter a whole quantity.');
  assert.equal(parseQuantity('1.5'), 0);
});

test('Warehouse sale uses one reviewed price per line and never sends customer identity or costs', () => {
  const line = { ...newSelection(filament), qty: 10 };
  const request = salePayload('one-operation', cleanBuyerName('   '), [line]);
  assert.deepEqual(request, {
    idempotency_key: 'one-operation', payment_method_id: 'cash', customer_name: '',
    lines: [{ product_id: 'f', option_value_ids: ['spool', 'green'], color_id: null, qty: 10, unit_price_iqd: 21000, serials: [] }],
  });
  assert.equal(cleanBuyerName('  أحمد\nعلي  '), 'أحمد علي');
  assert.equal(cleanBuyerName('a'.repeat(100)).length, 70);
});

test('Warehouse sale requires one distinct code per unit and component, including across lines', () => {
  const item = newSelection({ ...filament, variants: [{ ...green, serial_labels: ['Printer', 'AMS'] }] });
  const complete = { ...item, serials: ['000-abc', '001abc'] };
  assert.match(checkCart([item], english), /serial/);
  assert.match(checkCart([complete, { ...complete, serials: ['000abc', '002abc'] }], english), /Duplicate/);
  assert.match(checkCart([{ ...complete, qty: 2 }], english), /serial/);
  assert.equal(checkCart([complete], english), '');
  assert.deepEqual(salePayload('key', '', [complete]).lines[0].serials, ['000-abc', '001abc']);
  assert.match(checkCart(Array(26).fill(complete), english), /Maximum/);
});

test('changing the printer package preserves the model, serials and Smart default for the next sale', () => {
  const smart: PosPrinterChoice = {
    v: 1, package: 'smart', confirmed: true, ack_no_warranty: false, delivery: null, inspection: 'none',
    academy: 'recorded', warranty: 'w12', care: 'c12', packaging: 'standard',
  };
  const variant: PosVariant = {
    ...green, serial_labels: ['S/N'], model_label: 'Combo', services: smart, printer_base_iqd: 800000, unit_price_iqd: 850000,
    services_offer: {
      revision: 6, warranty: { w12: 20000, w24: 40000 }, care: { c12: 30000 },
      packaging: { standard: 0, extra: 5000 }, academy: { recorded: 0 },
      packages: { smart: { price_iqd: 50000, includes: { warranty: 'w12', care: 'c12', packaging: 'standard', inspection: 'none' } } },
    },
  };
  const product = { ...filament, id: 'printer', variants: [variant] };
  const original = { ...newSelection(product), serials: ['ONE'] };
  const choice: PosPrinterChoice = { ...smart, package: 'custom', warranty: 'w24', care: 'none', packaging: 'extra' };
  const custom = configurePrinter(original.variant, choice, 'ar');
  assert.ok(custom);
  assert.match(custom.option_label!, /Combo.*مخصص.*24.*حماية إضافية/);
  assert.equal(sameModel(variant, custom), true);
  assert.equal(sameModel(white, custom), false);
  const rows = [{ ...original, variant: custom }, { ...newSelection(product), serials: ['TWO'] }];
  assert.equal(rows[1]!.variant.services?.package, 'smart');
  assert.equal(remaining(variant, rows), variant.available - 2);
  assert.equal(total(rows), 845000 + 850000);
  const body = salePayload('two-printers', '', rows);
  assert.deepEqual(body.lines.map(l => [l.serials, l.services, l.services_revision]), [[['ONE'], choice, 6], [['TWO'], smart, 6]]);
  assert.ok(!JSON.stringify(body).includes('services_offer'));
  assert.equal(configurePrinter(custom, smart, 'ar')?.unit_price_iqd, 850000);
  assert.equal(configurePrinter({ ...variant, services_offer: { ...variant.services_offer!, packaging: null } }, choice, 'ar'), null);
});
