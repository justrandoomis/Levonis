/**
 * «مهرجان الشتاء» (DECISIONS row 386): the storefront's hook judges the event
 * with a few lines of its own (it rides on the product page's measured opening),
 * so it is held here to EXACTLY the server's answer, `activeEventFrom`, on every
 * shape a stored value can take — as the Worker serves it, normalised by
 * `getSettings` (missing → the default, which is off).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activeEventFrom, normalizeWinterEvent } from '../packages/pricing/src/winterEvent';
import { judgeWinterEvent } from '../src/hooks/useWinterEvent';

const START = '2026-12-06T21:00:00.000Z';
const at = (iso: string) => Date.parse(iso);
const cases: Array<[string, unknown]> = [
  ['missing', null],
  ['junk string', '{not json'],
  ['array', []],
  ['off', { enabled: false, starts_at: START, ends_at: null, perks: {} }],
  ['on, open-ended', { enabled: true, starts_at: START, ends_at: null, perks: {} }],
  ['on, with an end', { enabled: true, starts_at: START, ends_at: '2027-01-01T00:00:00.000Z', perks: { noCourierTax: false } }],
  ['end before start is ignored', { enabled: true, starts_at: START, ends_at: '2026-12-01T00:00:00.000Z', perks: {} }],
  ['no start → the first start', { enabled: true, perks: { freeHomeDelivery: 'yes' } }],
  ['stored as a JSON string', JSON.stringify({ enabled: true, starts_at: '2026-12-06T21:00:00Z', ends_at: null, perks: { pauseMemberships: false } })],
  ['enabled not exactly true', { enabled: 'true', starts_at: START }],
  // The free-delivery minimum (owner, 2026-12-05): served as edited, or as the 100,000 default when absent/broken.
  ['an edited free-delivery minimum', { enabled: true, starts_at: START, ends_at: null, perks: {}, freeDeliveryMinIqd: 150_000 }],
  ['a broken minimum reads as the default', { enabled: true, starts_at: START, ends_at: null, perks: {}, freeDeliveryMinIqd: -1 }],
];
const instants = ['2026-12-06T20:59:59.999Z', START, '2026-12-20T10:00:00.000Z', '2027-01-01T00:00:00.000Z', '2027-06-01T00:00:00.000Z'];

test('the storefront hook and the server agree on every stored shape and every instant', () => {
  for (const [name, raw] of cases) {
    for (const iso of instants) {
      const served = normalizeWinterEvent(raw);
      assert.deepEqual(judgeWinterEvent(served, at(iso)), activeEventFrom(raw, at(iso)), `${name} @ ${iso}`);
    }
  }
});

test('before the settings arrive there is no event', () => {
  assert.equal(judgeWinterEvent(undefined, at(START)), null);
  assert.equal(judgeWinterEvent(null, at(START)), null);
});

test('the window: before the start nothing, from the start everything, at the end nothing', () => {
  const v = normalizeWinterEvent({ enabled: true, starts_at: START, ends_at: '2027-01-01T00:00:00.000Z', perks: {} });
  assert.equal(judgeWinterEvent(v, at('2026-12-06T20:59:59.999Z')), null);
  assert.equal(judgeWinterEvent(v, at(START))?.perks.freeHomeDelivery, true);
  assert.equal(judgeWinterEvent(v, at(START))?.freeDeliveryMinIqd, 100_000, 'the threshold is the served value');
  assert.equal(judgeWinterEvent(v, at('2027-01-01T00:00:00.000Z')), null);
});
