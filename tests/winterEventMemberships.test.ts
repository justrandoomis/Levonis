/**
 * «مهرجان الشتاء» — THE MEMBERSHIPS PAUSED (owner 2026-12-05; DECISIONS row 386).
 *
 * What is proven here:
 *   - while the event pauses the memberships no card of any tier is quoted,
 *     bought or granted (MEMBERSHIPS_PAUSED_WINTER_EVENT), nothing written, and
 *     /plans says so (every plan unpurchasable, `winter_event`);
 *   - every running card is frozen as of the event's START on its account's
 *     next read — one whose expiry fell inside the event is held, not ended, and
 *     one that began during the event is frozen as of its own start;
 *   - a frozen member keeps their own tier (PRO stays PRO, badge included) —
 *     only the days stop; under the PRO pause too, a frozen PRO acts as PREMIUM;
 *   - the thaw gives back exactly the time held: by `ends_at` when it passes, or
 *     by the moment the owner switches the event off (PUT, owner only);
 *   - a row the PRO pause froze is never touched by the event.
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
import { getTierStatus, membershipBadges } from '../worker/lib/entitlements';
import { forgetPricingInputs } from '../worker/lib/membershipBenefits';

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const OWNER = 'owner@x.co';

function setup() {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');
  for (const f of readdirSync(join(ROOT, 'migrations')).filter((f) => f.endsWith('.sql')).sort()) {
    raw.exec(readFileSync(join(ROOT, 'migrations', f), 'utf8'));
  }
  raw.exec(`
    INSERT INTO users (id,name,email,password_hash) VALUES
      ('u1','Sara','s@x.co','h'), ('u2','Omar','o@x.co','h'), ('u3','Lana','l@x.co','h'), ('boss','Owner','${OWNER}','h');
    INSERT OR REPLACE INTO admin_settings (key,value) VALUES ('launchConfig','{"activated":true}');
    INSERT OR REPLACE INTO admin_settings (key,value) VALUES ('proPause','{"paused":false,"since":null}');
  `);
  const db = new SqliteD1(raw) as unknown as D1Database;
  forgetPricingInputs(db);
  return { raw, db };
}

function setEvent(raw: DatabaseSync, db: D1Database, value: Record<string, unknown>) {
  raw
    .prepare(`INSERT INTO admin_settings (key,value) VALUES ('winterEvent', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
    .run(JSON.stringify(value));
  forgetPricingInputs(db);
}

function addMembership(raw: DatabaseSync, id: string, user: string, tier: 'plus' | 'prime' | 'pro', startsAt: string, expiresAt: string, pausedAt: string | null = null) {
  const plan = tier === 'pro' ? 'pro_12mo' : tier === 'prime' ? 'prime_12mo' : 'plus_12mo';
  raw
    .prepare(
      `INSERT INTO memberships (id, user_id, plan_id, tier, state, duration_months, price_paid_iqd, starts_at, expires_at, source, paused_at)
       VALUES (?, ?, ?, ?, 'active', 12, 0, ?, ?, 'admin', ?)`
    )
    .run(id, user, plan, tier, startsAt, expiresAt, pausedAt);
}
const membership = (raw: DatabaseSync, id: string) =>
  raw.prepare('SELECT * FROM memberships WHERE id = ?').get(id) as Record<string, string | null>;

function app(db: D1Database, user: Record<string, unknown> | null) {
  const a = new Hono<AppContext>();
  a.use('*', async (c, next) => {
    if (user) c.set('user', { created_at: new Date().toISOString(), ...user } as never);
    c.set('host', classifyHost('levonis-iq.com', 'levonis-iq.com'));
    c.env = { DB: db, INITIAL_ADMIN_EMAIL: OWNER } as never;
    await next();
  });
  a.route('/api/memberships', membershipsRoutes);
  a.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ success: false, error: err.message, code: err.code }, err.status as 400);
    throw err;
  });
  return a;
}
const send = (a: ReturnType<typeof app>, method: string, path: string, body: Record<string, unknown>) =>
  a.request(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const json = async (r: Response) => (await r.json()) as Record<string, any>;
const owner = { id: 'boss', role: 'admin', email: OWNER, email_verified_at: '2026-01-01T00:00:00.000Z' };

test('while the event pauses the memberships nothing is quoted, bought or granted — and /plans says so', async () => {
  const { raw, db } = setup();
  setEvent(raw, db, { enabled: true, starts_at: iso(Date.now() - DAY), ends_at: null });
  raw
    .prepare(
      `INSERT INTO wallet_transactions (id, user_id, type, currency, amount, status, note, created_by, decided_at)
       VALUES ('seed', 'u1', 'deposit', 'USD', 1000000, 'approved', 'seed', 'admin', strftime('%Y-%m-%dT%H:%M:%fZ','now'))`
    )
    .run();
  const customer = app(db, { id: 'u1', role: 'customer' });
  for (const planId of ['plus_12mo', 'prime_1mo', 'pro_12mo']) {
    const quote = (await json(await customer.request(`/api/memberships/quote?planId=${planId}`))).quote;
    assert.equal(quote.ok, false, planId);
    assert.equal(quote.code, 'MEMBERSHIPS_PAUSED_WINTER_EVENT', planId);
  }
  const bought = await send(customer, 'POST', '/api/memberships/subscribe', { planId: 'plus_12mo', idempotencyKey: 'winter-buy-1' });
  assert.equal(bought.status, 409);
  assert.equal((await json(bought)).code, 'MEMBERSHIPS_PAUSED_WINTER_EVENT');
  const granted = await send(app(db, { id: 'boss', role: 'admin' }), 'POST', '/api/memberships/admin/grant', {
    userId: 'u2', planId: 'plus_12mo', reason: 'a comped card', idempotencyKey: 'winter-grant-1',
  });
  assert.equal((await json(granted)).code, 'MEMBERSHIPS_PAUSED_WINTER_EVENT');
  assert.equal((raw.prepare('SELECT COUNT(*) AS n FROM memberships').get() as { n: number }).n, 0, 'no membership written');
  assert.equal((raw.prepare("SELECT COUNT(*) AS n FROM wallet_transactions WHERE type = 'withdrawal'").get() as { n: number }).n, 0, 'no wallet charged');

  const plans = await json(await app(db, null).request('/api/memberships/plans'));
  assert.equal(plans.winter_event.memberships_paused, true);
  assert.equal('membership_free_for_all' in plans.winter_event, false, 'the event gives no membership benefit (owner, 2026-12-05)');
  assert.ok(plans.plans.length > 0 && plans.plans.every((p: { purchasable: boolean }) => p.purchasable === false));
  assert.equal(plans.filament_limits.enabled, false, 'no filament limit is stated during the event');

  // The pause perk off: the sale is open again.
  setEvent(raw, db, { enabled: true, starts_at: iso(Date.now() - DAY), ends_at: null, perks: { pauseMemberships: false } });
  const open = (await json(await customer.request('/api/memberships/quote?planId=plus_12mo'))).quote;
  assert.equal(open.ok, true, JSON.stringify(open));
});

test('a running card is frozen as of the start on its next read; its tier and benefits stay; the days come back by ends_at', async () => {
  const { raw, db } = setup();
  const start = Date.now() - 10 * DAY;
  const end = Date.now() - DAY;
  const stamp = iso(start);
  setEvent(raw, db, { enabled: true, starts_at: stamp, ends_at: null });
  const longAgo = iso(Date.now() - 200 * DAY);
  addMembership(raw, 'pro1', 'u1', 'pro', longAgo, iso(start + 40 * DAY)); // one clock read: a tick between two made it 41
  addMembership(raw, 'plus_lapsed', 'u2', 'plus', longAgo, iso(Date.now() - 2 * DAY)); // its end fell inside the event
  addMembership(raw, 'prime_new', 'u3', 'prime', iso(start + 7 * DAY), iso(start + 37 * DAY)); // began during the event

  const pro = await getTierStatus(db, 'u1');
  assert.equal(pro.tier, 'pro', 'a frozen PRO keeps PRO — the event stops the days, not the card');
  assert.equal(pro.active, true);
  assert.equal(pro.expires_at, null, 'a frozen clock has no end date');
  assert.equal(pro.paused?.reason, 'winter_event');
  assert.equal(pro.paused?.remaining_days, 40, 'the 30 days left plus the 10 already inside the event');
  assert.equal(membership(raw, 'pro1').paused_at, stamp);

  const lapsed = await getTierStatus(db, 'u2');
  assert.equal(lapsed.tier, 'plus', 'held, not ended');
  assert.equal(membership(raw, 'plus_lapsed').state, 'active');

  await getTierStatus(db, 'u3');
  const late = membership(raw, 'prime_new');
  assert.equal(late.paused_at, stamp);
  assert.equal(late.expires_at, iso(start + 30 * DAY), 'frozen as of its OWN start: moved back by the 7 days between the two starts');

  const badges = await membershipBadges(db, ['u1']);
  assert.ok(badges.pro.has('u1'), 'the PRO badge stays');

  // The event ends by its own date: each row comes back by exactly the time it was held.
  setEvent(raw, db, { enabled: true, starts_at: stamp, ends_at: iso(end) });
  const before = membership(raw, 'pro1').expires_at!;
  const thawed = await getTierStatus(db, 'u1');
  assert.equal(thawed.paused, null);
  assert.equal(membership(raw, 'pro1').paused_at, null);
  assert.equal(membership(raw, 'pro1').expires_at, iso(Date.parse(before) + (end - start)), 'exactly the 9 days the event held it');
  assert.equal(thawed.expires_at, membership(raw, 'pro1').expires_at);
  await getTierStatus(db, 'u3');
  assert.equal(membership(raw, 'prime_new').expires_at, iso(start + 30 * DAY + (end - start)), 'the late starter: its own 30 days from the event end');
});

test('the owner switches the event off: every row it froze is thawed by the time held; a PRO-pause row is untouched', async () => {
  const { raw, db } = setup();
  const start = Date.now() - 5 * DAY;
  const stamp = iso(start);
  const owners = app(db, owner);
  // Switched on through the owner's door (the start already passed: running rows are frozen at once).
  const on = await json(await send(owners, 'PUT', '/api/memberships/admin/winter-event', { enabled: true, starts_at: stamp, ends_at: null }));
  assert.equal(on.success, true, JSON.stringify(on));
  // A row the PRO pause froze long ago, and two running rows.
  const proPausedAt = iso(Date.now() - 50 * DAY);
  addMembership(raw, 'pro_paused', 'u3', 'pro', iso(Date.now() - 200 * DAY), iso(Date.now() + 20 * DAY), proPausedAt);
  addMembership(raw, 'plus1', 'u1', 'plus', iso(Date.now() - 100 * DAY), iso(Date.now() + 10 * DAY));
  addMembership(raw, 'prime1', 'u2', 'prime', iso(Date.now() - 100 * DAY), iso(Date.now() + 60 * DAY));
  const read = await json(await owners.request('/api/memberships/admin/winter-event'));
  assert.equal(read.state, 'running');
  assert.equal(read.memberships_frozen, 2, 'the bulk settle froze both running rows');
  const plusExpiry = membership(raw, 'plus1').expires_at!;

  const offAt = Date.now();
  const off = await json(await send(owners, 'PUT', '/api/memberships/admin/winter-event', { enabled: false, starts_at: stamp, ends_at: null }));
  assert.equal(off.success, true, JSON.stringify(off));
  assert.equal(off.moved.thawed, 2);
  assert.ok(off.config.ended_at, 'the switch-off moment is recorded');
  const plus = membership(raw, 'plus1');
  assert.equal(plus.paused_at, null);
  const credited = Date.parse(plus.expires_at!) - Date.parse(plusExpiry);
  assert.ok(credited >= offAt - start && credited <= Date.now() - start, `credited ${credited} ms ≈ the 5 days held`);
  assert.equal(membership(raw, 'pro_paused').paused_at, proPausedAt, 'the PRO pause row keeps its own freeze');
  assert.equal(membership(raw, 'pro_paused').expires_at, iso(Date.parse(membership(raw, 'pro_paused').expires_at!)));

  // Not the owner: refused.
  const assistant = await send(app(db, { id: 'u2', role: 'admin', email: 'helper@x.co' }), 'PUT', '/api/memberships/admin/winter-event', { enabled: true, starts_at: stamp });
  assert.equal(assistant.status, 403);
});

test('both pauses at once: an event-frozen PRO card acts as PREMIUM while the PRO pause is on, and PRO cannot be resumed mid-event', async () => {
  const { raw, db } = setup();
  setEvent(raw, db, { enabled: true, starts_at: iso(Date.now() - 3 * DAY), ends_at: null });
  raw.exec(`UPDATE admin_settings SET value = '{"paused":true,"since":"2026-01-01T00:00:00.000Z"}' WHERE key = 'proPause'`);
  addMembership(raw, 'pro1', 'u1', 'pro', iso(Date.now() - 100 * DAY), iso(Date.now() + 30 * DAY));
  const status = await getTierStatus(db, 'u1');
  assert.equal(status.tier, 'prime', 'the PRO pause still decides what a PRO card acts as');
  assert.equal(status.paused?.reason, 'pro_pause');
  const resume = await send(app(db, { id: 'boss', role: 'admin' }), 'POST', '/api/memberships/admin/pro-pause', { paused: false, confirm: 'RESUME' });
  assert.equal(resume.status, 409);
  assert.equal((await json(resume)).code, 'WINTER_EVENT_PAUSE_ACTIVE');
});
