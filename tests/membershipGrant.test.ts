/**
 * Granting a membership without a payment.
 *
 * `memberships.source` has allowed `'admin'` since 0001 and nothing ever
 * wrote one, so the only way to hold PLUS was to buy it. The tests here pin
 * the three things that make an entitlement grant safe to have at all:
 *
 *   IT IS NOT A TRANSACTION. No wallet row, no ledger movement, price 0.
 *   That is what lets it stand up a merchant on a live deployment without a
 *   financial movement — and what would make it dangerous if it quietly
 *   became one.
 *
 *   IT GRANTS ONCE. The row id is derived from the caller's idempotency key,
 *   so a double-tapped button is one membership, not two.
 *
 *   IT RESPECTS THE LAUNCH GATE, exactly as a purchase does. Before launch a
 *   grant is `prepaid_pending_launch`, not a pretend-active membership.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { ROOT, SqliteD1 } from './fixtures/d1';
import type { AppContext } from '../worker/lib/types';
import { HttpError } from '../worker/lib/http';
import { classifyHost } from '../worker/lib/hosts';
import { membershipsRoutes } from '../worker/routes/memberships';

function setup(launched = true) {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');
  const dir = join(ROOT, 'migrations');
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
    raw.exec(readFileSync(join(dir, f), 'utf8'));
  }
  raw.exec(`
    INSERT INTO users (id,name,email,password_hash) VALUES
      ('u1','Sara','s@x.co','h'), ('boss','Admin','ad@x.co','h');
  `);
  raw.exec(
    `INSERT OR REPLACE INTO admin_settings (key,value) VALUES ('launchConfig','${
      launched ? '{"activated":true}' : '{"activated":false}'
    }')`
  );
  // Grant mechanics with PRO on sale; 0145's pause refuses a PRO grant, which
  // tests/proPause.test.ts proves.
  raw.exec(`UPDATE admin_settings SET value = '{"paused":false,"since":null}' WHERE key = 'proPause'`);
  return { raw, db: new SqliteD1(raw) as unknown as D1Database };
}

function app(db: D1Database, role = 'admin') {
  const a = new Hono<AppContext>();
  a.use('*', async (c, next) => {
    c.set('user', { id: 'boss', role } as never);
    // The admin routes are main-host only (worker/index.ts sets this per request).
    c.set('host', classifyHost('levonis-iq.com', 'levonis-iq.com'));
    c.env = { DB: db } as never;
    await next();
  });
  a.route('/api/memberships', membershipsRoutes);
  a.onError((err, c) => {
    if (err instanceof HttpError) {
      // Mirrors worker/index.ts: a refusal's machine-readable context travels with it.
      return c.json(
        { success: false, error: err.message, code: err.code, ...(err.details ? { details: err.details } : {}) },
        err.status as 400
      );
    }
    throw err;
  });
  return a;
}

const grant = (a: ReturnType<typeof app>, body: Record<string, unknown>) =>
  a.request('/api/memberships/admin/grant', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

const ok = { userId: 'u1', planId: 'plus_1mo', reason: 'comped after a failed payment', idempotencyKey: 'grantkey1' };

// ------------------------------------------------------------- the grant

test('an admin can grant PLUS, and the account may then operate a store', async () => {
  const { db, raw } = setup();
  const res = await grant(app(db), ok);
  assert.equal(res.status, 200);
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(body.replayed, false);
  assert.equal(body.tier, 'plus');
  assert.equal(body.active, true);

  const m = raw.prepare('SELECT * FROM memberships WHERE user_id = ?').get('u1') as Record<string, string | number>;
  assert.equal(m.tier, 'plus');
  assert.equal(m.state, 'active');
  assert.equal(m.source, 'admin');
  // The cached tier on the user row is refreshed immediately, so the very
  // next request from that account already sees what it may do.
  const u = raw.prepare('SELECT membership_tier FROM users WHERE id = ?').get('u1') as { membership_tier: string };
  assert.equal(u.membership_tier, 'plus');
});

test('NO MONEY MOVES — that is the whole point', async () => {
  const { db, raw } = setup();
  await grant(app(db), ok);

  const m = raw.prepare('SELECT price_paid_iqd, wallet_tx_id, credit_basis_iqd FROM memberships WHERE user_id = ?').get('u1') as
    { price_paid_iqd: number; wallet_tx_id: string | null; credit_basis_iqd: number };
  assert.equal(Number(m.price_paid_iqd), 0);
  assert.equal(m.wallet_tx_id, null);
  assert.equal(Number(m.credit_basis_iqd), 0, 'a grant is worth nothing toward a later paid upgrade');

  const wallet = raw.prepare('SELECT COUNT(*) AS n FROM wallet_transactions').get() as { n: number };
  assert.equal(Number(wallet.n), 0, 'a grant wrote a wallet transaction');
  const holds = raw.prepare('SELECT COUNT(*) AS n FROM wallet_holds').get() as { n: number };
  assert.equal(Number(holds.n), 0);
});

test('the reason is recorded, because a grant nobody can explain gets reversed', async () => {
  const { db, raw } = setup();
  await grant(app(db), ok);
  const m = raw.prepare('SELECT source_ref FROM memberships WHERE user_id = ?').get('u1') as { source_ref: string };
  assert.match(m.source_ref, /^admin:boss:/);
  assert.match(m.source_ref, /failed payment/);

  const a = raw.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'admin.membership_granted'").get() as
    { n: number };
  assert.equal(Number(a.n), 1);
});

test('a reason is required', async () => {
  const { db } = setup();
  const res = await grant(app(db), { ...ok, reason: '' });
  assert.equal(res.status, 400);
});

// -------------------------------------------------------------- retries

test('a double-tapped grant produces ONE membership', async () => {
  const { db, raw } = setup();
  const a = app(db);
  const first = await grant(a, ok);
  const second = await grant(a, ok);

  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(((await second.json()) as Record<string, unknown>).replayed, true);

  const n = raw.prepare('SELECT COUNT(*) AS n FROM memberships WHERE user_id = ?').get('u1') as { n: number };
  assert.equal(Number(n.n), 1);
});

test('a DIFFERENT key is a different, deliberate grant — once the account holds no live membership', async () => {
  const { db, raw } = setup();
  const a = app(db);
  await grant(a, ok);
  // ONE MEMBERSHIP AT A TIME applies to grants too: while the first is live,
  // a second is refused rather than stacked (migration 0052's index would
  // refuse the row anyway; the route says why first).
  const stacked = await grant(a, { ...ok, idempotencyKey: 'grantkey2', reason: 'extended by another month' });
  assert.equal(stacked.status, 409);
  const body = (await stacked.json()) as Record<string, unknown>;
  assert.equal(body.code, 'ALREADY_SUBSCRIBED');
  assert.match(String(body.error), /cancel it first/i);
  assert.equal(Number((raw.prepare('SELECT COUNT(*) AS n FROM memberships WHERE user_id = ?').get('u1') as { n: number }).n), 1);

  // After the first is cancelled, the second key is a new, deliberate grant.
  raw.exec("UPDATE memberships SET state = 'cancelled' WHERE user_id = 'u1'");
  const second = await grant(a, { ...ok, idempotencyKey: 'grantkey2', reason: 'extended by another month' });
  assert.equal(second.status, 200);
  const n = raw.prepare('SELECT COUNT(*) AS n FROM memberships WHERE user_id = ?').get('u1') as { n: number };
  assert.equal(Number(n.n), 2);
  assert.equal(Number((raw.prepare("SELECT COUNT(*) AS n FROM memberships WHERE user_id = 'u1' AND state = 'active'").get() as { n: number }).n), 1);
});

test('a grant over a paid membership is refused — the customer is not silently double-covered', async () => {
  const { db, raw } = setup();
  raw.exec(`
    INSERT INTO memberships (id, user_id, plan_id, tier, state, duration_months, price_paid_iqd, starts_at, expires_at)
    VALUES ('paid', 'u1', 'prime_12mo', 'prime', 'active', 12, 99000, '2026-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z');
  `);
  const res = await grant(app(db), { ...ok, planId: 'pro_12mo' });
  assert.equal(res.status, 409);
  const body = (await res.json()) as Record<string, unknown>;
  assert.match(String(body.error), /PREMIUM/);
  assert.deepEqual(body.details, { membership_id: 'paid', tier: 'prime', state: 'active' });
  // A replay of an EARLIER grant is still a replay, whatever the account holds now.
  raw.exec("INSERT INTO memberships (id, user_id, plan_id, tier, state, duration_months) VALUES ('mem_grant_grantkey1', 'u1', 'plus_1mo', 'plus', 'expired', 1)");
  const replay = await grant(app(db), ok);
  assert.equal(replay.status, 200);
  assert.equal(((await replay.json()) as Record<string, unknown>).replayed, true);
});

test('before launch a grant is refused while a reservation is waiting, with the prepaid code', async () => {
  const { db, raw } = setup(false);
  raw.exec(`
    INSERT INTO memberships (id, user_id, plan_id, tier, state, duration_months, price_paid_iqd)
    VALUES ('res', 'u1', 'plus_12mo', 'plus', 'prepaid_pending_launch', 12, 29000);
  `);
  const res = await grant(app(db), ok);
  assert.equal(res.status, 409);
  assert.equal(((await res.json()) as Record<string, unknown>).code, 'ALREADY_PREPAID');
});

// ---------------------------------------------------------- the launch gate

test('before launch a grant is prepaid, not a pretend-active membership', async () => {
  const { db, raw } = setup(false);
  const res = await grant(app(db), ok);
  assert.equal(res.status, 200);
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(body.active, false);

  const m = raw.prepare('SELECT state, starts_at, expires_at FROM memberships WHERE user_id = ?').get('u1') as
    { state: string; starts_at: string | null; expires_at: string | null };
  assert.equal(m.state, 'prepaid_pending_launch');
  assert.equal(m.starts_at, null);
  assert.equal(m.expires_at, null);
  // And it says so, rather than letting an admin believe the account is live.
  assert.match(String(body.note), /not active yet/i);
});

// ------------------------------------------------------------ refusals

test('a non-admin cannot grant anything', async () => {
  const { db } = setup();
  const res = await grant(app(db, 'customer'), ok);
  assert.equal(res.status, 403);
});

test('an unknown user or plan is refused rather than half-written', async () => {
  const { db, raw } = setup();
  const a = app(db);
  assert.equal((await grant(a, { ...ok, userId: 'nobody' })).status, 404);
  assert.equal((await grant(a, { ...ok, planId: 'no_such_plan' })).status, 404);
  const n = raw.prepare('SELECT COUNT(*) AS n FROM memberships').get() as { n: number };
  assert.equal(Number(n.n), 0);
});

// ------------------------------------------- any end day (owner decision 2026-12-15, round 2)
//
// The granter may pick ANY Baghdad day instead of the plan's term: after today, at most five
// years ahead. Untouched (no `endsOn`), the grant is exactly what it was. The chosen day is in
// the audit row, with whether it was chosen.

const bagDay = (ms: number) => new Date(ms + 3 * 3_600_000).toISOString().slice(0, 10);
const DAY_MS = 86_400_000;
const auditOf = (raw: DatabaseSync) =>
  JSON.parse(
    (raw.prepare("SELECT detail FROM audit_log WHERE action = 'admin.membership_granted' ORDER BY id DESC LIMIT 1").get() as { detail: string }).detail
  ) as Record<string, unknown>;

test('a chosen end day is accepted, stored as the end of that Baghdad day, and audited as custom', async () => {
  const { db, raw } = setup();
  const day = bagDay(Date.now() + 200 * DAY_MS);
  const res = await grant(app(db), { ...ok, endsOn: day });
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(body.custom_end, true);
  assert.equal(body.active, true);

  const m = raw.prepare('SELECT state, expires_at, duration_months, plan_id, price_paid_iqd FROM memberships WHERE user_id = ?').get('u1') as
    { state: string; expires_at: string; duration_months: number; plan_id: string; price_paid_iqd: number };
  assert.equal(m.state, 'active');
  // 23:59:59.999 in Baghdad (UTC+3) = 20:59:59.999Z on the same date.
  assert.equal(m.expires_at, `${day}T20:59:59.999Z`);
  assert.equal(m.plan_id, 'plus_1mo', 'the plan stays the one chosen');
  // duration_months says the whole months the term covers, rounded up: 200 days → 7.
  assert.equal(Number(m.duration_months), 7);
  assert.equal(Number(m.price_paid_iqd), 0, 'still no money');
  assert.equal(body.expires_at, m.expires_at, 'tier status reads the chosen end');

  const a = auditOf(raw);
  assert.equal(a.custom_end, true);
  assert.equal(a.ends_at, m.expires_at);
  assert.equal(a.plan_months, 1);
  assert.equal(a.reason, ok.reason);
});

test('no end day → the plan term, byte-for-byte as before, audited as not custom', async () => {
  const { db, raw } = setup();
  const before = Date.now();
  const res = await grant(app(db), { ...ok, planId: 'plus_3mo' });
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as Record<string, unknown>).custom_end, false);
  const m = raw.prepare('SELECT starts_at, expires_at, duration_months FROM memberships WHERE user_id = ?').get('u1') as
    { starts_at: string; expires_at: string; duration_months: number };
  assert.equal(Number(m.duration_months), 3);
  // expires = addMonths(starts, 3): same time of day, three calendar months on.
  assert.equal(m.expires_at.slice(10), m.starts_at.slice(10));
  const s = new Date(m.starts_at), e = new Date(m.expires_at);
  assert.equal((e.getUTCFullYear() - s.getUTCFullYear()) * 12 + e.getUTCMonth() - s.getUTCMonth(), 3);
  assert.ok(Date.parse(m.starts_at) >= before - 1000);
  const a = auditOf(raw);
  assert.equal(a.custom_end, false);
  assert.equal(a.ends_at, m.expires_at);
});

test('the plan term’s own day sent back is not a custom end (an untouched date field)', async () => {
  const { db, raw } = setup();
  // plus_1mo from now: the Baghdad day one calendar month on (a client that sends the prefilled day).
  const d = new Date();
  const day = d.getUTCDate();
  const t = new Date(d.getTime()); t.setUTCDate(1); t.setUTCMonth(t.getUTCMonth() + 1);
  t.setUTCDate(Math.min(day, new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate()));
  const res = await grant(app(db), { ...ok, endsOn: bagDay(t.getTime()) });
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as Record<string, unknown>).custom_end, false);
  const m = raw.prepare('SELECT duration_months FROM memberships WHERE user_id = ?').get('u1') as { duration_months: number };
  assert.equal(Number(m.duration_months), 1);
});

test('an end day today or in the past is refused, and nothing is written', async () => {
  const { db, raw } = setup();
  const a = app(db);
  for (const [i, day] of [bagDay(Date.now()), bagDay(Date.now() - DAY_MS), '2020-01-01'].entries()) {
    const res = await grant(a, { ...ok, idempotencyKey: `pastkey${i}x`, endsOn: day });
    assert.equal(res.status, 400, day);
    assert.equal(((await res.json()) as Record<string, unknown>).code, 'MEMBERSHIP_END_PAST', day);
  }
  // Tomorrow is the first day allowed.
  assert.equal((await grant(a, { ...ok, idempotencyKey: 'tomorrowkey', endsOn: bagDay(Date.now() + DAY_MS) })).status, 200);
  assert.equal(Number((raw.prepare('SELECT COUNT(*) AS n FROM memberships').get() as { n: number }).n), 1);
});

test('an end day over five years ahead is refused; five years is allowed', async () => {
  const { db, raw } = setup();
  const a = app(db);
  const far = await grant(a, { ...ok, idempotencyKey: 'farkey001', endsOn: bagDay(Date.now() + (5 * 366 + 2) * DAY_MS) });
  assert.equal(far.status, 400);
  assert.equal(((await far.json()) as Record<string, unknown>).code, 'MEMBERSHIP_END_TOO_FAR');
  assert.equal(Number((raw.prepare('SELECT COUNT(*) AS n FROM memberships').get() as { n: number }).n), 0);

  const edge = await grant(a, { ...ok, idempotencyKey: 'edgekey01', endsOn: bagDay(Date.now() + (5 * 365 - 3) * DAY_MS) });
  assert.equal(edge.status, 200);
  const m = raw.prepare('SELECT duration_months FROM memberships WHERE user_id = ?').get('u1') as { duration_months: number };
  assert.ok(Number(m.duration_months) >= 59 && Number(m.duration_months) <= 60);
});

test('a malformed end day is refused by code, never half-written', async () => {
  const { db, raw } = setup();
  const a = app(db);
  for (const [i, endsOn] of (['2027-02-30', '15/03/2027', '2027-3-1', 20270301, { d: 1 }] as unknown[]).entries()) {
    const res = await grant(a, { ...ok, idempotencyKey: `badkey00${i}`, endsOn });
    assert.equal(res.status, 400, String(endsOn));
    assert.equal(((await res.json()) as Record<string, unknown>).code, 'MEMBERSHIP_END_INVALID', String(endsOn));
  }
  assert.equal(Number((raw.prepare('SELECT COUNT(*) AS n FROM memberships').get() as { n: number }).n), 0);
});

test('before launch a chosen end day is refused (the term starts with the launch); the plan term still grants', async () => {
  const { db, raw } = setup(false);
  const a = app(db);
  const res = await grant(a, { ...ok, endsOn: bagDay(Date.now() + 90 * DAY_MS) });
  assert.equal(res.status, 409);
  assert.equal(((await res.json()) as Record<string, unknown>).code, 'MEMBERSHIP_END_NEEDS_LAUNCH');
  assert.equal(Number((raw.prepare('SELECT COUNT(*) AS n FROM memberships').get() as { n: number }).n), 0);
  assert.equal((await grant(a, { ...ok, idempotencyKey: 'prelaunch2' })).status, 200);
});

test('a chosen end day does not open the door to an assistant', async () => {
  const { db, raw } = setup();
  const asst = new Hono<AppContext>();
  asst.use('*', async (c, next) => {
    c.set('user', { id: 'boss', role: 'admin', admin_scope: 'assistant' } as never);
    c.set('host', classifyHost('levonis-iq.com', 'levonis-iq.com'));
    c.env = { DB: db } as never;
    await next();
  });
  asst.route('/api/memberships', membershipsRoutes);
  asst.onError((err, c) => (err instanceof HttpError ? c.json({ code: err.code }, err.status as 400) : c.json({}, 500)));
  for (const endsOn of [bagDay(Date.now() + 40 * DAY_MS), '2020-01-01']) {
    const res = await asst.request('/api/memberships/admin/grant', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...ok, endsOn }),
    });
    assert.equal(res.status, 403, endsOn);
    assert.equal(((await res.json()) as Record<string, unknown>).code, 'FINANCIAL_SCOPE_REQUIRED', 'the money check comes before the date');
  }
  assert.equal(Number((raw.prepare('SELECT COUNT(*) AS n FROM memberships').get() as { n: number }).n), 0);
});

test('a custom-end grant expires on its own day: tier status and the expiry sweep read expires_at', async () => {
  const { db, raw } = setup();
  const day = bagDay(Date.now() + 10 * DAY_MS);
  assert.equal((await grant(app(db), { ...ok, planId: 'plus_12mo', endsOn: day })).status, 200);
  const { getTierStatus } = await import('../worker/lib/entitlements');
  const live = await getTierStatus(db, 'u1');
  assert.equal(live.active, true);
  assert.equal(live.expires_at, `${day}T20:59:59.999Z`, 'not twelve months on');
  // Move the clock past the chosen day by moving the row: it lapses like any other.
  raw.exec(`UPDATE memberships SET expires_at = '${new Date(Date.now() - 1000).toISOString()}' WHERE user_id = 'u1'`);
  const lapsed = await getTierStatus(db, 'u1');
  assert.equal(lapsed.active, false);
  assert.equal((raw.prepare("SELECT state FROM memberships WHERE user_id = 'u1'").get() as { state: string }).state, 'expired');
});
