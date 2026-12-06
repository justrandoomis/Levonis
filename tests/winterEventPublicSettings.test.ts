/**
 * worker/lib/settings.ts projectPublicSettings — the Winter Event card is public
 * (the storefront needs the switch, window, perks and minimum), but who last
 * moved it is internal: the admin id and its timestamp never reach a visitor.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectPublicSettings } from '../worker/lib/settings';

test('winterEvent reaches visitors without the admin id behind it', () => {
  const out = projectPublicSettings({
    winterEvent: {
      enabled: true, starts_at: '2026-12-06T21:00:00.000Z', ends_at: null, ended_at: null,
      perks: { freeHomeDelivery: true }, freeDeliveryMinIqd: 100000,
      updated_by: 'usr_admin_1', updated_at: '2026-12-06T01:00:00.000Z',
    },
    printServicePricing: { margin: 1 },
  });
  const w = out.winterEvent as Record<string, unknown>;
  assert.equal(w.updated_by, undefined);
  assert.equal(w.updated_at, undefined);
  assert.equal(w.enabled, true);
  assert.equal(w.starts_at, '2026-12-06T21:00:00.000Z');
  assert.equal(w.ended_at, null);
  assert.equal(w.freeDeliveryMinIqd, 100000);
  assert.deepEqual(w.perks, { freeHomeDelivery: true });
  assert.equal(out.printServicePricing, undefined);
});

test('a missing or broken winterEvent passes through untouched', () => {
  assert.deepEqual(projectPublicSettings({ a: 1 }), { a: 1 });
  assert.deepEqual(projectPublicSettings({ winterEvent: null }), { winterEvent: null });
});
