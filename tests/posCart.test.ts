import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { PosProduct, PosVariant } from '@levonis/contracts/pos';
import { checkCart, cleanBuyerName, newSelection, parseQuantity, quantity, remaining, salePayload, total } from '../src/components/adminOrders/posCart';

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
