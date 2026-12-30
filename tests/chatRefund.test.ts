import assert from 'node:assert/strict';
import test from 'node:test';
import { refundText } from '../src/components/chat/cards/cardWords';

const money = (amount: number) => `[${amount}]`;
const ar = (arabic: string) => arabic;
const en = (_: string, english: string) => english;

test('chat shows the net wallet refund and fee on full and half plans, including odd dinars', () => {
  for (const [plan, net, fee] of [['full', 39321, 680], ['half', 19661, 340]] as const) {
    for (const loc of [ar, en]) {
      const message = refundText(40001, plan, money, loc);
      assert.deepEqual(message.match(/\[\d+\]/g), [money(net), money(fee)]);
      assert.ok(message.includes('1.7'));
    }
  }
});

test('customer sees only the refund against the selected advance, quarter or delivery fee', () => {
  for (const [plan, net, fee] of [['quarter', 9831, 170], ['delivery', 4915, 85], ['fixed', 11796, 204]] as const) {
    const message = refundText(40001, plan, money, en, false, { fixedIqd: 12000, deliveryIqd: 5000 });
    assert.deepEqual(message.match(/\[\d+\]/g), [money(net), money(fee)]);
  }
});

test('chat shows no refund for direct payment and marks product-only estimates', () => {
  const direct = refundText(40001, 'direct', money, en);
  assert.match(direct, /No fee or refund/);
  assert.doesNotMatch(direct, /\d/);
  assert.match(refundText(40001, 'half', money, en, true), /excluding delivery charges/);
  assert.equal(refundText(0, 'half', money, ar), '');
  assert.equal(refundText(NaN, 'full', money, ar), '');
});
