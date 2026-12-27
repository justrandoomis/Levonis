import assert from 'node:assert/strict';
import test from 'node:test';
import { questionToSend, shoppingShortcuts, supportTeamRequested } from '../src/components/support/assistantActions';

test('direct team opens only for the explicit team link, never over a ticket or complaint', () => {
  assert.equal(supportTeamRequested('team', '', ''), true);
  for (const tab of ['tickets', 'assistant', null, '', 'human_handoff']) {
    assert.equal(supportTeamRequested(tab, '', ''), false);
  }
  assert.equal(supportTeamRequested('team', 'existing', ''), false);
  assert.equal(supportTeamRequested('team', '', 'existing'), false);
});

test('the shopping menu keeps its original localised choices, with no duplicate actions', () => {
  const choices = [
    { intent: 'order_status', label: 'حالة طلبي' },
    { intent: 'human_handoff', label: 'التحدث مع الفريق' },
    { intent: 'return_help', label: 'الإرجاع' },
    { intent: 'product_search', label: 'بحث عن منتج' },
    { intent: 'compare_products', label: 'مقارنة منتجين' },
    { intent: 'open_ticket', label: 'فتح تذكرة دعم' },
  ];
  const actions = shoppingShortcuts(choices, true);
  assert.deepEqual(actions.promoted, [choices[3], choices[4], choices[0], choices[2]]);
  assert.deepEqual(actions.remaining, [choices[1], choices[5]]);
  assert.equal(shoppingShortcuts(choices.slice(1, 2), true).promoted.length, 0);
});

test('a follow-up list can have many buttons with the same intent but different orders', () => {
  const choices = [
    { intent: 'order_status', label: 'First', params: { order_id: 'a' } },
    { intent: 'order_status', label: 'Second', params: { order_id: 'b' } },
  ];
  assert.deepEqual(shoppingShortcuts(choices, false), { promoted: [], remaining: choices });
});

test('Enter does not clear a question while the bot is busy or a word is being composed', () => {
  assert.equal(questionToSend(' هل متوفر؟ ', false, false), 'هل متوفر؟');
  assert.equal(questionToSend('   ', false, false), '');
  assert.equal(questionToSend('أي سعر؟', true, false), '');
  assert.equal(questionToSend('أي سعر؟', false, true), '');
});
