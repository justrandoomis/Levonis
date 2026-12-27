import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AdminOrderRow } from '../src/lib/api';
import { confirmPickup, courierReceipt, pickupReceiptMessage } from '../src/components/adminOrders/cashHandoff';
import { click, installDom } from './fixtures/miniDom';

// Load the button spinner before miniDom, which has no stylesheet API.
await import('../src/components/ui/Spinner');
const dom = installDom();
Object.assign(globalThis, { localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
const { createElement: h, act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { LanguageProvider } = await import('../src/LanguageContext');
const { formatIqd } = await import('../src/lib/api');
const { default: CourierReceiptMatch } = await import('../src/components/adminOrders/CourierReceiptMatch');

const row = (changed: Partial<AdminOrderRow> = {}): AdminOrderRow => ({
  id: 'ORD-1', status: 'delivered', delivered_at: '2026-12-20', seller_type: 'levonis',
  address: {}, delivery_method: { id: 'standard' }, payment_method_id: 'cash', items: [],
  subtotal_iqd: 80000, total_iqd: 80000, shipping_iqd: 0, cod_tax_iqd: 0, points_discount_iqd: 0,
  wallet_applied_iqd: 50000, due_on_delivery_iqd: 30000, created_at: '', updated_at: '',
  customer_name: 'Private', customer_phone: '123456789', tracking_no: 'WAY-1',
  ...changed,
});

test('only platform courier receipts with an actual cash component are available for matching', () => {
  assert.equal(courierReceipt(row()), true);
  assert.equal(courierReceipt(row({ payment_method_id: 'gini', due_on_delivery_iqd: 5000 })), true);
  for (const changed of [
    { status: 'shipped' }, { status: 'cancelled' }, { delivery_method: { id: 'pickup' } },
    { delivery_method: { id: 'personal' } }, { seller_type: 'merchant' }, { seller_type: undefined },
    { bnpl_due_iqd: 20000 }, { due_on_delivery_iqd: 0 }, { due_on_delivery_iqd: -1 },
    { due_on_delivery_iqd: 50.5 }, { financial: { payment_state: 'paid' } as AdminOrderRow['financial'] },
  ] satisfies Partial<AdminOrderRow>[]) assert.equal(courierReceipt(row(changed)), false);
});

test('a refused cash-pickup confirmation stops delivery only, across stage and status actions', () => {
  const pickup = row({ status: 'shipped', delivered_at: null, delivery_method: { id: 'pickup' } });
  const message = pickupReceiptMessage(pickup, (ar) => ar);
  assert.ok(message?.includes('ORD-1') && message.includes('تحصيل'));
  const prompts: string[] = [];
  Object.assign(dom.window, { confirm(text: string) { prompts.push(text); return false; } });
  assert.equal(confirmPickup('shipped', message), true);
  assert.equal(confirmPickup('delivered', undefined), true);
  assert.equal(confirmPickup('delivered', message), false);
  assert.deepEqual(prompts, [message]);
  for (const changed of [
    { delivery_method: { id: 'standard' } }, { seller_type: 'merchant' }, { payment_method_id: 'gini' },
    { bnpl_due_iqd: 10000 }, { due_on_delivery_iqd: 0 }, { delivered_at: '2026-12-21' },
    { financial: { gini_paid_iqd: 50000 } as AdminOrderRow['financial'] },
  ]) assert.equal(pickupReceiptMessage({ ...pickup, ...changed }, (ar) => ar), undefined);
});

test('a page draft sums original door amounts, copies only unique IDs, and clears for fresh receipts', async () => {
  let copied = '';
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true, value: { clipboard: { writeText: async (text: string) => { copied = text; } } },
  });
  const container = dom.container();
  const root = createRoot(container as unknown as HTMLElement);
  const render = (orders: AdminOrderRow[]) => act(async () => {
    root.render(h(LanguageProvider, { children: h(CourierReceiptMatch, { orders }) }));
  });
  const tap = (selector: string) => act(async () => { click(container.querySelector(selector)!); });
  try {
    await render([row(), row(), row({ id: 'ORD-2', due_on_delivery_iqd: 5000 }), row({ id: 'ORD-3', status: 'cancelled' })]);
    assert.equal(container.querySelectorAll('[data-receipt]').length, 2);
    assert.doesNotMatch(container.textContent, /Private|123456789|ORD-3/);
    assert.equal(container.querySelector('[data-copy-button]'), null);
    await tap('[data-receipt]');
    assert.ok(container.querySelector('output')?.textContent.includes(formatIqd(30000)));
    await tap('[data-receipt-all]');
    assert.ok(container.querySelector('output')?.textContent.includes(formatIqd(35000)));
    await tap('[data-copy-button]');
    assert.equal(copied, 'ORD-1\nORD-2');
    await tap('[data-receipt-all]');
    assert.equal(container.querySelector('[data-copy-button]'), null);
    await tap('[data-receipt]');
    await render([row({ id: 'ORD-4' })]);
    assert.equal(container.querySelector('[data-copy-button]'), null);
    await render([row({ due_on_delivery_iqd: 0 })]);
    assert.equal(container.querySelector('details'), null);
  } finally {
    await act(async () => { root.unmount(); });
  }
});
