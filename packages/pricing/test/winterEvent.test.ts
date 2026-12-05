/**
 * «مهرجان الشتاء» — THE ONE QUESTION, `activeEventFrom` (owner 2026-12-05; DECISIONS row 386):
 * off before `starts_at`, on while it runs, off at and after `ends_at`, off whenever the
 * master switch is off; and the thaw point (`eventEndIso`) the frozen memberships are
 * given back their days by.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activeEventFrom, eventEndIso, eventPerk, freezeStampOf, normalizeWinterEvent } from '../src/winterEvent';
import { validateWinterEvent } from '../src/winterEventText';

const START = '2026-12-06T21:00:00.000Z';
const END = '2026-12-20T21:00:00.000Z';
const t = (iso: string, deltaMs = 0) => Date.parse(iso) + deltaMs;
const on = { enabled: true, starts_at: START, ends_at: END };

test('before the start: no event', () => {
  assert.equal(activeEventFrom(on, t(START, -1)), null);
});

test('from the start until the end: the event, every perk on by default', () => {
  const ev = activeEventFrom(on, t(START));
  assert.ok(ev);
  assert.equal(ev.starts_at, START);
  assert.equal(ev.ends_at, END);
  for (const perk of ['freeHomeDelivery', 'noCourierTax', 'noPrinterAdvance', 'noFilamentLimit', 'pauseMemberships', 'winterFilamentPack'] as const) assert.equal(eventPerk(ev, perk), true, perk);
  assert.ok(activeEventFrom(on, t(END, -1)));
  assert.ok(activeEventFrom(JSON.stringify(on), t(START, 1)), 'the raw stored string is read too');
});

test('at and after ends_at: no event; with no ends_at it runs on', () => {
  assert.equal(activeEventFrom(on, t(END)), null);
  assert.equal(activeEventFrom(on, t(END, 86_400_000)), null);
  assert.ok(activeEventFrom({ ...on, ends_at: null }, t(END, 86_400_000 * 300)));
});

test('the master switch off, or an unreadable row: no event; a perk switched off is off', () => {
  assert.equal(activeEventFrom({ ...on, enabled: false }, t(START, 1000)), null);
  assert.equal(activeEventFrom('not json', t(START, 1000)), null);
  assert.equal(activeEventFrom(null, t(START, 1000)), null);
  const ev = activeEventFrom({ ...on, perks: { noFilamentLimit: false } }, t(START, 1000));
  assert.equal(eventPerk(ev, 'noFilamentLimit'), false);
  assert.equal(eventPerk(ev, 'pauseMemberships'), true);
  assert.equal(eventPerk(null, 'pauseMemberships'), false);
});

test('the thaw point: ends_at once passed, else the owner switch-off moment, never before the start', () => {
  const cfg = normalizeWinterEvent(on);
  assert.equal(eventEndIso(cfg, t(START, 1000)), null, 'still running');
  assert.equal(eventEndIso(cfg, t(END, 5000)), END);
  const off = normalizeWinterEvent({ enabled: false, starts_at: START, ends_at: null, ended_at: '2026-12-10T00:00:00.000Z' });
  assert.equal(eventEndIso(off, t(END)), '2026-12-10T00:00:00.000Z');
  const offEarly = normalizeWinterEvent({ enabled: false, starts_at: START, ends_at: null, ended_at: '2026-12-01T00:00:00.000Z' });
  assert.equal(eventEndIso(offEarly, t(END)), START, 'switched off before it began: nothing was held');
  assert.equal(freezeStampOf({ starts_at: '2026-12-06T21:00:00Z' }), START);
});

test('the admin write is strict: an end before the start and an unknown perk are refused', () => {
  assert.equal(validateWinterEvent({ enabled: true, starts_at: END, ends_at: START }).ok, false);
  assert.equal(validateWinterEvent({ enabled: true, starts_at: START, perks: { freePizza: true } }).ok, false);
  assert.equal(validateWinterEvent({ enabled: true, starts_at: START, ends_at: null }).ok, true);
});
