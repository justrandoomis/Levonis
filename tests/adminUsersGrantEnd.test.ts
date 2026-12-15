/**
 * THE GRANT'S END DAY ON THE USERS SCREEN (owner decision 2026-12-15, admin redesign round 2).
 *
 * The form prefills the plan's own end and lets the granter pick any other day. What it shows
 * must be what the server writes: the same month arithmetic (month-end clamped), the same Baghdad
 * day, the same five-year ceiling. And an untouched form must send no day at all.
 *
 * Run: TZ=UTC node --import tsx --test tests/adminUsersGrantEnd.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './fixtures/d1';
import {
  GRANT_END_MAX_MONTHS as CLIENT_MAX,
  baghdadDayOf,
  endOfBaghdadDay,
  grantEndBounds,
  grantEndProblem,
  grantEndsAt,
} from '../src/components/adminUsers/MembershipGrant';
import { GRANT_END_MAX_MONTHS as SERVER_MAX, addMonths, grantEnd } from '../worker/lib/membershipOps';
import { COST_REFUSALS } from '../packages/contracts/src/costRefusals';

const NOW = Date.parse('2027-01-31T22:30:00.000Z'); // 01:30 on 1 Feb in Baghdad

test('the default end the form shows is the server\'s own (month-end clamped)', () => {
  for (const iso of ['2027-01-31T10:00:00.000Z', '2027-08-31T23:00:00.000Z', '2028-02-29T12:00:00.000Z', '2026-12-15T08:00:00.000Z']) {
    for (const m of [1, 3, 6, 12, 60]) {
      assert.equal(grantEndsAt(Date.parse(iso), m).toISOString(), addMonths(iso, m), `${iso} + ${m}`);
    }
  }
});

test('the day field speaks Baghdad days, and a chosen day ends where the server ends it', () => {
  assert.equal(baghdadDayOf(NOW), '2027-02-01');
  const r = grantEnd(new Date(NOW).toISOString(), 1, '2027-06-15');
  assert.ok(r.ok);
  assert.equal(new Date(endOfBaghdadDay('2027-06-15')).toISOString(), r.ok ? r.expiresAt : '');
  assert.equal(r.ok && r.custom, true);
});

test('the bounds are the server\'s: tomorrow … five years; the ceiling is one number on both sides', () => {
  assert.equal(CLIENT_MAX, SERVER_MAX);
  const { min, max } = grantEndBounds(NOW);
  assert.equal(min, '2027-02-02');
  const iso = new Date(NOW).toISOString();
  assert.equal(grantEndProblem(min, NOW), null);
  assert.equal(grantEnd(iso, 1, min).ok, true);
  assert.equal(grantEndProblem(max, NOW), null);
  assert.equal(grantEnd(iso, 1, max).ok, true);
  assert.equal(grantEndProblem('2027-02-01', NOW), 'past');
  assert.deepEqual(grantEnd(iso, 1, '2027-02-01'), { ok: false, code: 'MEMBERSHIP_END_PAST' });
  const over = new Date(Date.parse(`${max}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10);
  assert.equal(grantEndProblem(over, NOW), 'far');
  assert.deepEqual(grantEnd(iso, 1, over), { ok: false, code: 'MEMBERSHIP_END_TOO_FAR' });
  assert.equal(grantEndProblem('2027-02-30', NOW), 'invalid');
  assert.deepEqual(grantEnd(iso, 1, '2027-02-30'), { ok: false, code: 'MEMBERSHIP_END_INVALID' });
});

test('the form sends a day only when the granter changed it, and says the end in words on the confirm', () => {
  const src = readFileSync(join(ROOT, 'src/components/adminUsers/MembershipGrant.tsx'), 'utf8');
  assert.match(src, /\.\.\.\(custom \? \{ endsOn: day \} : \{\}\)/);
  assert.match(src, /w\.longDate\(endMs/);
  // No raw server text: errors go through ChangeConfirm's refusalWords.
  assert.doesNotMatch(src, /err(or)?\.message/);
});

test('every end-day refusal is said in three languages, Sorani its own', () => {
  for (const code of ['MEMBERSHIP_END_INVALID', 'MEMBERSHIP_END_PAST', 'MEMBERSHIP_END_TOO_FAR', 'MEMBERSHIP_END_NEEDS_LAUNCH'] as const) {
    const r = COST_REFUSALS[code];
    assert.ok(r.ar && r.en && r.ckb, code);
    assert.notEqual(r.ckb, r.ar, code);
  }
});
