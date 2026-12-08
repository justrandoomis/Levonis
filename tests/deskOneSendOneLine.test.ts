/**
 * ONE SEND, ONE LINE, on support tickets and complaints (DECISIONS row 390,
 * 0260): a POST the browser repeated, even while the first copy is still being
 * written, stores one line, tells people once and answers both with that line.
 *
 * Run: node --import tsx --test tests/deskOneSendOneLine.test.ts
 */
import { after, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { all, asD1, count, dbThrough, freshDb, get, json, pending, post, row, stubApp, type Mount, type StubUser } from './fixtures/app';
import { FakeHubs, installWorkersGlobals } from './fixtures/chatHub';
import { supportRoutes } from '../worker/routes/support';
import { marketplaceRoutes } from '../worker/routes/marketplace';
import { adminCommunityRoutes } from '../worker/routes/adminCommunity';

const restoreGlobals = installWorkersGlobals();
after(() => restoreGlobals());

const SARA: StubUser = { id: 'sara', role: 'customer', email: 'sara@x.co' };
const BOSS: StubUser = { id: 'usr_owner', role: 'admin', email: 'boss@x.co' };
const ZAIN: StubUser = { id: 'zain', role: 'admin', email: 'zain@x.co' };
const mount: Mount = (a) => {
  a.route('/api/support', supportRoutes);
  a.route('/api/marketplace', marketplaceRoutes);
  a.route('/api/admin/community', adminCommunityRoutes);
};

function world(raw: DatabaseSync = freshDb()) {
  raw.exec(`
    INSERT INTO users (id,name,email,password_hash,role,username) VALUES ('sara','Sara','sara@x.co','h','customer','sara'),
      ('usr_owner','Boss','boss@x.co','h','admin','boss'),('zain','Zain','zain@x.co','h','admin','zain');
    INSERT INTO support_tickets (id,user_id,subject,state) VALUES ('t1','sara','Printer','resolved'),('t2','sara','Other','open');
    INSERT INTO community_complaints (id,reporter_id,category,description,status) VALUES ('c1','sara','order','the part broke','waiting_customer');`);
  // D1 runs one batch after another; the double would nest two transactions.
  const db = asD1(raw);
  const batch = db.batch.bind(db);
  let tail: Promise<unknown> = Promise.resolve();
  db.batch = ((s: D1PreparedStatement[]) => {
    const mine = tail.then(() => batch(s));
    tail = mine.catch(() => undefined);
    return mine;
  }) as typeof db.batch;
  const hubs = new FakeHubs();
  const as = (u: StubUser) => stubApp(db, u, mount, { publishV2: false, env: { CHAT_HUB: hubs } });
  return { raw, hubs, as };
}

const DOORS = [
  { name: 'a customer on a ticket', who: SARA, path: '/api/support/tickets/t1/messages', table: 'support_ticket_messages', announces: true },
  { name: 'staff on a ticket', who: BOSS, path: '/api/support/admin/tickets/t1/messages', table: 'support_ticket_messages', announces: false },
  { name: 'a customer on a complaint', who: SARA, path: '/api/marketplace/complaints/c1/messages', table: 'community_complaint_messages', announces: true },
  { name: 'staff on a complaint', who: BOSS, path: '/api/admin/community/complaints/c1/messages', table: 'community_complaint_messages', announces: false },
];

for (const d of DOORS) {
  test(`${d.name}: copies sent together, and one sent later, are one line and one piece of news`, async () => {
    const w = world();
    const log = mock.method(console, 'error', () => {});
    const a = w.as(d.who);
    const body = { body: 'the nozzle is blocked', client_id: 'client-desk-0001' };
    const answers = await Promise.all([1, 2, 3, 4].map(() => post(a, d.path, body)));
    await Promise.all(pending);
    const later = await post(a, d.path, body);
    await Promise.all(pending);
    const announced = log.mock.calls.filter((c) => String(c.arguments[0]).includes('telegram_admin_routing_error')).length;
    log.mock.restore();

    const got = await Promise.all([...answers, later].map(json));
    assert.deepEqual([...answers, later].map((r) => r.status), [200, 200, 200, 200, 200], JSON.stringify(got));
    assert.equal(count(w.raw, `SELECT COUNT(*) n FROM ${d.table}`), 1);
    assert.equal(got.filter((b) => !b.replayed).length, 1, 'one copy wrote it');
    const first = got.find((b) => !b.replayed)!;
    for (const b of got) {
      assert.deepEqual({ ...b, replayed: true }, { ...first, replayed: true }, 'a repeat answers exactly what the first did');
      assert.equal(b.message.client_id, 'client-desk-0001');
    }
    assert.equal(w.hubs.published('desk').length, 1, 'one live event');
    assert.equal(announced, d.announces ? 1 : 0, 'one announcement to the group');
    if (!d.announces) assert.equal(count(w.raw, "SELECT COUNT(*) n FROM user_notifications WHERE user_id = 'sara'"), 1, 'one notice');
    assert.ok(count(w.raw, "SELECT COUNT(*) n FROM audit_log WHERE action LIKE '%complaint_message' OR action = 'support.ticket.reply'") <= 1);
  });
}

test('the id is the sender\'s, in one thread: another person, thread or id is another line', async () => {
  const w = world();
  const id = { client_id: 'client-desk-0002' };
  const say = async (u: StubUser, path: string, body: Record<string, unknown>) => json(await post(w.as(u), path, body));
  const lines = [
    await say(SARA, '/api/support/tickets/t1/messages', { body: 'one', ...id }),
    await say(SARA, '/api/support/tickets/t2/messages', { body: 'two', ...id }),
    await say(BOSS, '/api/support/admin/tickets/t1/messages', { body: 'three', ...id }),
    await say(ZAIN, '/api/support/admin/tickets/t1/messages', { body: 'four', ...id }),
    await say(SARA, '/api/support/tickets/t1/messages', { body: 'one', client_id: 'client-desk-0003' }),
    await say(SARA, '/api/support/tickets/t1/messages', { body: 'one' }),
    await say(SARA, '/api/support/tickets/t1/messages', { body: 'one' }),
  ];
  assert.ok(lines.every((l) => l.success && !l.replayed), JSON.stringify(lines));
  assert.equal(count(w.raw, 'SELECT COUNT(*) n FROM support_ticket_messages'), 7, 'and a page with no client_id sends as before');

  // Each reader sees the ids of their own lines only.
  const ids = async (u: StubUser, path: string) =>
    (await json(await get(w.as(u), path))).messages.filter((m: { client_id: string | null }) => m.client_id).map((m: { body: string }) => m.body).sort();
  assert.deepEqual(await ids(SARA, '/api/support/tickets/t1'), ['one', 'one']);
  assert.deepEqual(await ids(BOSS, '/api/support/admin/tickets/t1'), ['three']);
  await say(SARA, '/api/marketplace/complaints/c1/messages', { body: 'mine', ...id });
  await say(BOSS, '/api/admin/community/complaints/c1/messages', { body: 'theirs', ...id });
  assert.deepEqual(await ids(SARA, '/api/marketplace/complaints/c1'), ['mine']);
  assert.deepEqual(await ids(BOSS, '/api/admin/community/complaints/c1'), ['theirs']);
  for (const bad of ['short', 'has space in it', 5, {}]) {
    const res = await post(w.as(SARA), '/api/support/tickets/t1/messages', { body: 'x', client_id: bad });
    assert.deepEqual([res.status, (await json(res)).code], [400, 'CLIENT_ID_INVALID']);
  }
});

test('a late repeat moves nothing: the ticket stays where staff have since put it', async () => {
  const w = world();
  const body = { body: 'still broken', client_id: 'client-desk-0004' };
  await post(w.as(SARA), '/api/support/tickets/t1/messages', body);
  w.raw.exec("UPDATE support_tickets SET state = 'resolved', updated_at = '2026-12-08T10:00:00.000Z' WHERE id = 't1'");
  const again = await json(await post(w.as(SARA), '/api/support/tickets/t1/messages', body));
  assert.deepEqual([again.replayed, again.ticket_state, again.updated_at], [true, 'resolved', '2026-12-08T10:00:00.000Z']);
  assert.equal(row<{ state: string }>(w.raw, "SELECT state FROM support_tickets WHERE id = 't1'")!.state, 'resolved');
});

test('opening a ticket twice at once, with its idempotencyKey, is one ticket and one announcement', async () => {
  const w = world();
  const log = mock.method(console, 'error', () => {});
  const a = w.as(SARA);
  const body = { confirm: true, subject: 'Printer stopped', body: 'It stopped at layer 40', idempotencyKey: 'key-ticket-0001' };
  const got = await Promise.all((await Promise.all([1, 2, 3].map(() => post(a, '/api/support/tickets', body)))).map(json));
  await Promise.all(pending);
  const announced = log.mock.calls.filter((c) => String(c.arguments[0]).includes('telegram_admin_routing_error')).length;
  log.mock.restore();
  assert.equal(new Set(got.map((b) => b.ticket?.id)).size, 1, JSON.stringify(got));
  assert.equal(got.filter((b) => b.replay).length, 2);
  assert.equal(all(w.raw, 'SELECT id FROM support_ticket_messages WHERE ticket_id = ?', got[0].ticket.id).length, 1);
  assert.deepEqual([announced, w.hubs.published('desk').length], [1, 1]);
});

test('a database without 0260 stores the line and answers as before', async () => {
  const w = world(dbThrough('0250'));
  for (const d of DOORS) {
    const res = await post(w.as(d.who), d.path, { body: 'hello', client_id: 'client-desk-0005' });
    assert.equal(res.status, 200, `${d.name}: ${await res.clone().text()}`);
  }
  assert.equal(count(w.raw, 'SELECT COUNT(*) n FROM support_ticket_messages'), 2);
  assert.equal(count(w.raw, 'SELECT COUNT(*) n FROM community_complaint_messages'), 2);
  assert.equal((await json(await get(w.as(SARA), '/api/support/tickets/t1'))).messages.length, 2);
});
