/**
 * THE USERS SCREEN'S SERVER (admin redesign, 2026-12-14; DECISIONS row 403).
 *
 *   1. GET /api/admin/users — the filters, the phone and id search, the total
 *      that counts what MATCHES, real paging past 100, the live membership on
 *      each row (not the `membership_tier` cache) and the money gate on the
 *      «has a balance» filter. Backward compatible: the old query still
 *      answers the old row fields.
 *   2. GET /api/admin/users/:id/activity — the audit trail of one member, with
 *      staff-safe fields only: no money row and no amount for an assistant,
 *      never an email or an idempotency key.
 *   3. PATCH /api/admin/users/:id — customer ↔ merchant is the owner's or a
 *      full admin's (owner decision 2026-12-14), and the reason is audited.
 *
 * Run: TZ=UTC node --import tsx --test tests/adminUsersList.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, asD1, stubApp, get, patch, json, row, all } from './fixtures/app';
import { adminRoutes } from '../worker/routes/admin';

const DAY = 86_400_000;
const iso = (d: number) => new Date(Date.now() + d * DAY).toISOString();

function build(actor: 'asst' | 'full' | 'boss') {
  const raw = freshDb();
  raw.exec(`
    INSERT INTO users (id,name,email,username,password_hash,role,admin_scope,membership_tier,phone_e164,email_verified_at,is_investor,created_at) VALUES
      ('asst','Assistant','asst@x.co','asst','h','admin','assistant','free',NULL,'2026-01-01T00:00:00.000Z',0,'2026-01-01T09:00:00.000Z'),
      ('full','Finance','full@x.co','full','h','admin','full','free',NULL,'2026-01-01T00:00:00.000Z',0,'2026-01-02T09:00:00.000Z'),
      ('boss','Owner','boss@x.co','boss','h','admin',NULL,'free',NULL,'2026-01-01T00:00:00.000Z',0,'2026-01-03T09:00:00.000Z'),
      ('mem','Member Pro','mem@x.co','mem','h','customer',NULL,'free','+9647701234567','2026-02-01T00:00:00.000Z',1,'2026-03-10T22:30:00.000Z'),
      ('shop','Shop Owner','shop@x.co','shop','h','merchant',NULL,'pro','+9647509876543',NULL,0,'2026-04-01T09:00:00.000Z'),
      ('old','Lapsed Plus','old@x.co','old','h','customer',NULL,'plus',NULL,NULL,0,'2026-05-01T09:00:00.000Z');
    INSERT INTO membership_plans (id,tier,duration_months,price_iqd) VALUES ('p-pro','pro',12,100000), ('p-plus','plus',1,10000);
    INSERT INTO memberships (id,user_id,plan_id,tier,state,duration_months,expires_at,created_at)
      VALUES ('m1','mem','p-pro','pro','active',12,'${iso(20)}','2026-03-11T00:00:00.000Z'),
             ('m2','old','p-plus','plus','expired',1,'${iso(-40)}','2026-05-01T00:00:00.000Z');
    INSERT INTO restriction_cases (id,user_id,kind,state,reason) VALUES ('r1','shop','debt','active','unpaid balance');
    INSERT INTO wallet_transactions (id,user_id,type,currency,amount,status) VALUES
      ('w1','mem','deposit','USD',424242,'approved'),
      ('w2','old','deposit','USD',5000,'pending');
    INSERT INTO sessions (id,user_id,expires_at,created_at) VALUES ('s1','mem','2099-01-01T00:00:00.000Z','2026-12-01T10:00:00.000Z');
  `);
  const scope = actor === 'asst' ? 'assistant' : actor === 'full' ? 'full' : null;
  const app = stubApp(
    asD1(raw),
    { id: actor, role: 'admin', email: `${actor}@x.co`, admin_scope: scope },
    (a) => a.route('/api/admin', adminRoutes),
    { env: { INITIAL_ADMIN_EMAIL: 'boss@x.co' } }
  );
  return { app, raw };
}

const ids = (body: Record<string, any>) => (body.users as Array<{ id: string }>).map((u) => u.id).sort();

// =========================================================================
// 1. the list
// =========================================================================

test('the old query still answers every old field, and the total is every account', async () => {
  const { app } = build('full');
  const body = await json(await get(app, '/api/admin/users?limit=100'));
  assert.equal(body.total, 6);
  assert.equal(body.total_all, 6);
  assert.equal(body.has_more, false);
  const m = (body.users as Array<Record<string, unknown>>).find((u) => u.id === 'mem')!;
  for (const k of ['id', 'email', 'username', 'name', 'role', 'is_investor', 'membership_tier', 'admin_scope', 'subscription_plan', 'subscription_expiry', 'created_at', 'is_owner']) {
    assert.ok(k in m, `the row still carries ${k}`);
  }
  // The live membership, not the cache: the cache says 'free', the ledger says PRO.
  assert.equal(m.membership_tier, 'free');
  assert.deepEqual((m.membership as Record<string, unknown>).tier, 'pro');
  assert.equal((m.membership as Record<string, unknown>).state, 'active');
  assert.equal(m.email_verified, true);
  assert.equal(m.phone_e164, '+9647701234567');
  assert.equal(m.last_seen_at, '2026-12-01T10:00:00.000Z');
  const shop = (body.users as Array<Record<string, unknown>>).find((u) => u.id === 'shop')!;
  assert.equal(shop.membership, null, 'a cached PRO with no membership row is not PRO');
  assert.equal(shop.active_restrictions, 1);
  const boss = (body.users as Array<Record<string, unknown>>).find((u) => u.id === 'boss')!;
  assert.equal(boss.is_owner, true);
});

test('the total counts what matches, and paging continues past the page', async () => {
  const { app } = build('full');
  const one = await json(await get(app, '/api/admin/users?role=customer&limit=1'));
  assert.equal(one.total, 2, 'two customers match');
  assert.equal(one.total_all, 6, 'six accounts in all');
  assert.equal(one.users.length, 1);
  assert.equal(one.has_more, true);
  const two = await json(await get(app, '/api/admin/users?role=customer&limit=1&offset=1'));
  assert.equal(two.has_more, false);
  assert.notEqual(one.users[0].id, two.users[0].id);
});

test('search finds a phone by its digits (leading 0, Arabic digits) and an exact id', async () => {
  const { app } = build('full');
  assert.deepEqual(ids(await json(await get(app, `/api/admin/users?search=${encodeURIComponent('07701234567')}`))), ['mem']);
  assert.deepEqual(ids(await json(await get(app, `/api/admin/users?search=${encodeURIComponent('٠٧٥٠٩٨٧٦٥٤٣')}`))), ['shop']);
  assert.deepEqual(ids(await json(await get(app, '/api/admin/users?search=shop'))), ['shop']);
  assert.deepEqual(ids(await json(await get(app, '/api/admin/users?search=old'))), ['old']);
  // Three digits are not a phone search (too many accidental matches).
  assert.deepEqual(ids(await json(await get(app, '/api/admin/users?search=770'))), []);
});

test('role, tier, membership, verified, restricted, investor and joined-range filters', async () => {
  const { app } = build('boss');
  const q = async (qs: string) => ids(await json(await get(app, `/api/admin/users?${qs}`)));
  assert.deepEqual(await q('role=merchant'), ['shop']);
  assert.deepEqual(await q('role=assistant'), ['asst']);
  assert.deepEqual(await q('role=full'), ['boss', 'full']);
  assert.deepEqual(await q('tier=pro'), ['mem']);
  assert.deepEqual(await q('tier=free'), ['asst', 'boss', 'full', 'old', 'shop']);
  assert.deepEqual(await q('membership=active'), ['mem']);
  assert.deepEqual(await q('membership=expired'), ['old']);
  assert.deepEqual(await q('membership=expiring&expiry_days=30'), ['mem']);
  assert.deepEqual(await q('membership=expiring&expiry_days=10'), []);
  assert.deepEqual(await q('verified=no'), ['old', 'shop']);
  assert.deepEqual(await q('restricted=yes'), ['shop']);
  assert.deepEqual(await q('investor=yes'), ['mem']);
  // 2026-03-10T22:30Z is 01:30 on 11 March in Baghdad: the day is Baghdad's.
  assert.deepEqual(await q('joined_from=2026-03-11&joined_to=2026-03-11'), ['mem']);
  assert.deepEqual(await q('joined_to=2026-03-10'), ['asst', 'boss', 'full']);
  const sorted = await json(await get(app, '/api/admin/users?sort=name'));
  assert.deepEqual((sorted.users as Array<{ name: string }>).map((u) => u.name), ['Assistant', 'Finance', 'Lapsed Plus', 'Member Pro', 'Owner', 'Shop Owner']);
  const oldest = await json(await get(app, '/api/admin/users?sort=old&limit=1'));
  assert.equal(oldest.users[0].id, 'asst');
  assert.equal((await get(app, '/api/admin/users?role=god')).status, 400);
  assert.equal((await get(app, '/api/admin/users?joined_from=yesterday')).status, 400);
});

test('«has a balance» is money: a full admin filters by it, an assistant is refused and learns nothing', async () => {
  const full = build('full');
  const body = await json(await get(full.app, '/api/admin/users?has_balance=yes'));
  assert.deepEqual(ids(body), ['mem'], 'a pending deposit is not a balance');
  assert.equal(body.can_filter_balance, true);
  const text = await (await get(full.app, '/api/admin/users')).text();
  assert.equal(text.includes('424242'), false, 'the list never carries the balance itself');

  const asst = build('asst');
  const refused = await get(asst.app, '/api/admin/users?has_balance=yes');
  assert.equal(refused.status, 403);
  assert.equal((await json(refused)).code, 'FINANCIAL_SCOPE_REQUIRED');
  assert.equal((await json(await get(asst.app, '/api/admin/users'))).can_filter_balance, false);
});

// =========================================================================
// 2. the activity trail
// =========================================================================

function seedTrail(raw: ReturnType<typeof freshDb>) {
  raw.exec(`
    INSERT INTO audit_log (actor_id,action,target,detail,created_at) VALUES
      ('boss','admin.user_update','mem','{"fields":["role"],"role":"merchant","reason":"opened a shop","secret":"x"}','2026-12-01T10:00:00.000Z'),
      ('full','wallet.manual_adjust','mem','{"user_id":"mem","kind":"balance","direction":"credit","amount_iqd":777001,"reason":"goodwill","before":1,"after":777002,"idempotency_key":"idem-zzz","tx_ids":["t1"]}','2026-12-02T10:00:00.000Z'),
      ('boss','admin.membership_granted','m1','{"user":"mem","plan":"p-pro","tier":"pro","reason":"partner"}','2026-12-03T10:00:00.000Z'),
      ('boss','restriction.open','r9','{"user_id":"mem","case_type":"debt","decision":"pause","flags":["bnpl"],"reason":"late"}','2026-12-04T10:00:00.000Z'),
      ('mem','auth.login','mem','{"ip":"1.2.3.4","email":"mem@x.co"}','2026-12-05T10:00:00.000Z'),
      ('boss','admin.user_update','shop','{"fields":["role"]}','2026-12-06T10:00:00.000Z');
    INSERT INTO restriction_cases (id,user_id,kind,state,reason) VALUES ('r9','mem','debt','resolved','late');
  `);
}

test('the trail reads the member, their memberships and their restriction cases — newest first, staff-safe', async () => {
  const { app, raw } = build('full');
  seedTrail(raw);
  const res = await get(app, '/api/admin/users/mem/activity');
  assert.equal(res.status, 200);
  const text = await res.text();
  const body = JSON.parse(text) as { events: Array<Record<string, any>>; next_before: number | null };
  assert.deepEqual(
    body.events.map((e) => e.action),
    ['auth.login', 'restriction.open', 'admin.membership_granted', 'wallet.manual_adjust', 'admin.user_update']
  );
  const role = body.events.find((e) => e.action === 'admin.user_update')!;
  assert.deepEqual(role.detail, { fields: ['role'], role: 'merchant', reason: 'opened a shop' });
  assert.deepEqual(role.actor, { name: 'Owner', is_member: false });
  // A full admin sees the amount of a wallet adjustment…
  const wallet = body.events.find((e) => e.action === 'wallet.manual_adjust')!;
  assert.equal(wallet.detail.amount_iqd, 777001);
  // …but never the idempotency key, the ledger ids, an IP or an email.
  for (const leak of ['idem-zzz', 'tx_ids', '1.2.3.4', 'mem@x.co', 'secret', 'boss@x.co']) {
    assert.equal(text.includes(leak), false, `${leak} reached the trail`);
  }
  assert.equal(body.events.find((e) => e.action === 'auth.login')!.actor.is_member, true);
  assert.equal(body.next_before, null);
});

test('an assistant gets no money row and no amount in the trail', async () => {
  const { app, raw } = build('asst');
  seedTrail(raw);
  const text = await (await get(app, '/api/admin/users/mem/activity')).text();
  const body = JSON.parse(text) as { events: Array<{ action: string }> };
  assert.equal(body.events.some((e) => e.action.startsWith('wallet.')), false);
  assert.equal(text.includes('777001'), false);
  assert.equal(text.includes('goodwill'), false);
  assert.ok(body.events.some((e) => e.action === 'admin.user_update'), 'the operational trail is still there');
});

test('the trail pages by id and refuses an unknown member', async () => {
  const { app, raw } = build('boss');
  seedTrail(raw);
  const first = await json(await get(app, '/api/admin/users/mem/activity?limit=2'));
  assert.equal(first.events.length, 2);
  assert.ok(first.next_before);
  const rest = await json(await get(app, `/api/admin/users/mem/activity?limit=10&before=${first.next_before}`));
  assert.equal(rest.events.length, 3);
  assert.equal((await get(app, '/api/admin/users/nobody/activity')).status, 404);
});

// =========================================================================
// 3. the merchant rule and the reason
// =========================================================================

const stored = (raw: ReturnType<typeof freshDb>, id: string) => row<{ role: string }>(raw, 'SELECT role FROM users WHERE id = ?', id)!.role;

test('an assistant cannot make a customer a merchant, nor take it away — and writes nothing', async () => {
  const { app, raw } = build('asst');
  const up = await patch(app, '/api/admin/users/mem', { role: 'merchant', reason: 'asked nicely' });
  assert.equal(up.status, 403);
  assert.equal((await json(up)).code, 'MERCHANT_ROLE_DENIED');
  assert.equal(stored(raw, 'mem'), 'customer');
  const down = await patch(app, '/api/admin/users/shop', { role: 'customer', reason: 'closing the shop' });
  assert.equal(down.status, 403);
  assert.equal(stored(raw, 'shop'), 'merchant');
});

test('a full admin and the owner may, and the reason lands in the audit row', async () => {
  for (const actor of ['full', 'boss'] as const) {
    const { app, raw } = build(actor);
    const res = await patch(app, '/api/admin/users/mem', { role: 'merchant', reason: 'approved by phone' });
    assert.equal(res.status, 200, actor);
    assert.equal(stored(raw, 'mem'), 'merchant');
    const [audit] = all<{ detail: string }>(raw, "SELECT detail FROM audit_log WHERE action='admin.user_update' AND target='mem'");
    const detail = JSON.parse(audit.detail) as Record<string, unknown>;
    assert.equal(detail.reason, 'approved by phone');
    assert.equal(detail.role, 'merchant');
  }
});

test('the reason is optional on the wire (an older caller still works) and capped', async () => {
  const { app, raw } = build('boss');
  assert.equal((await patch(app, '/api/admin/users/mem', { role: 'merchant' })).status, 200);
  assert.equal(stored(raw, 'mem'), 'merchant');
  assert.equal((await patch(app, '/api/admin/users/mem', { role: 'customer', reason: 'x'.repeat(301) })).status, 400);
  assert.equal(stored(raw, 'mem'), 'merchant', 'a refused body writes nothing');
});
