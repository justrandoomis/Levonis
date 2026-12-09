/**
 * A TAB LEFT OPEN DOES NOT SPEAK FOR WHOEVER SIGNED IN LATER (DECISIONS row
 * 390, worker/lib/chatAccount.ts). Sara's thread is open in one tab; in another
 * she signs out and Ali signs in. The cookie is shared, so her tab now asks as
 * Ali. Its requests name the account it was drawn for, and every writing door
 * refuses before it touches the database.
 *
 * The doors are read from the routers: one added tomorrow is tested tomorrow.
 *
 * Run: node --import tsx --test tests/chatAccount.test.ts
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { APEX, approveMerchants, asD1, count, ctx, freshDb, get, json, pending, post, row, send, stubApp, type Mount, type StubUser } from './fixtures/app';
import { countingD1 } from './fixtures/d1RoundTrips';
import { installWorkersGlobals } from './fixtures/chatHub';
import worker from '../worker/index';
import { sha256Hex } from '../worker/lib/crypto';
import type { Env } from '../worker/lib/types';
import { chatRoutes } from '../worker/routes/chats';
import { chatCommerceRoutes } from '../worker/routes/chatCommerce';
import { merchantInboxRoutes } from '../worker/routes/merchantInbox';
import { uploadRoutes } from '../worker/routes/uploads';
import { uploadSessionRoutes } from '../worker/routes/uploadSessions';
import { supportRoutes } from '../worker/routes/support';
import { marketplaceRoutes } from '../worker/routes/marketplace';
import { adminCommunityRoutes } from '../worker/routes/adminCommunity';
import { cartRoutes } from '../worker/routes/cart';
import { orderRoutes } from '../worker/routes/orders';
import { CHAT_ACCOUNT_CHANGED, CHAT_ACCOUNT_HEADER } from '../packages/contracts/src/chatLive';

const restoreGlobals = installWorkersGlobals();
after(() => restoreGlobals());

const SARA: StubUser = { id: 'sara', role: 'customer', email: 'sara@x.co' };
const ALI: StubUser = { id: 'ali', role: 'customer', email: 'ali@x.co' };
const drawnFor = (id: string) => ({ [CHAT_ACCOUNT_HEADER]: id });

const ROUTERS = [
  ['/api/chats', chatRoutes], ['/api/chats', chatCommerceRoutes], ['/api/merchant/inbox', merchantInboxRoutes],
  ['/api/uploads', uploadRoutes], ['/api/uploads/sessions', uploadSessionRoutes], ['/api/support', supportRoutes],
  ['/api/marketplace', marketplaceRoutes], ['/api/admin/community', adminCommunityRoutes],
] as const;
const mount: Mount = (a) => { for (const [at, r] of ROUTERS) a.route(at, r); };
/** Every writing route of these routers; of the two big ones, the complaints and a chat card's steps only. */
const DOORS = [...new Set(ROUTERS.flatMap(([at, r]) =>
  r.routes
    .filter((x) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(x.method))
    .map((x) => `${x.method} ${at}${x.path === '/' ? '' : x.path}`.replace(/:[a-z]+/gi, 'x1'))
    .filter((d) => !/\/api\/(marketplace|admin\/community)\//.test(d) || d.includes('/complaints/') || /^POST \/api\/marketplace\/(offers|orders|requests)\/x1\//.test(d))
))];

function world() {
  const raw = freshDb();
  raw.exec(`
    INSERT INTO users (id,name,email,password_hash,role,username) VALUES ('sara','Sara','sara@x.co','h','customer','sara'),('ali','Ali','ali@x.co','h','customer','ali');
    INSERT INTO chats (id) VALUES ('dm');
    INSERT INTO chat_participants (chat_id,user_id) VALUES ('dm','sara'),('dm','ali');
    INSERT INTO chat_messages (id,chat_id,sender_id,body,created_at) VALUES ('m1','dm','sara','hi','2026-12-01T00:00:00.000Z');`);
  approveMerchants(raw);
  return raw;
}

test('the list of doors is the one in the contract', () => {
  for (const d of [
    'POST /api/chats/open', 'POST /api/chats/x1/messages', 'PATCH /api/chats/x1/messages/x1', 'DELETE /api/chats/x1/messages/x1',
    'PUT /api/chats/x1/messages/x1/reaction', 'POST /api/chats/x1/read', 'POST /api/chats/x1/typing', 'POST /api/chats/x1/cards/link',
    'POST /api/chats/x1/quotes', 'POST /api/chats/x1/print-requests', 'POST /api/chats/x1/custom-products',
    'POST /api/uploads', 'POST /api/uploads/sessions', 'PUT /api/uploads/sessions/x1/parts/x1', 'POST /api/uploads/sessions/x1/complete',
    'POST /api/support/tickets', 'POST /api/support/tickets/x1/messages', 'POST /api/support/admin/tickets/x1/messages',
    'POST /api/marketplace/complaints/x1/messages', 'POST /api/admin/community/complaints/x1/messages',
    // A chat card's steps (src/lib/chatCommerceApi.ts).
    'POST /api/marketplace/offers/x1/accept', 'POST /api/marketplace/offers/x1/decline', 'POST /api/marketplace/offers/x1/withdraw',
    'POST /api/marketplace/offers/x1/reconfirm', 'POST /api/marketplace/orders/x1/start', 'POST /api/marketplace/orders/x1/delivered',
    'POST /api/marketplace/orders/x1/confirm', 'POST /api/marketplace/requests/x1/cancel',
  ]) assert.ok(DOORS.includes(d), `${d} is not among\n${DOORS.join('\n')}`);
});

test('another account: every writing door says 409 and never touches the database', async () => {
  let touched = 0;
  const dead = new Proxy({}, { get: () => () => { touched++; throw new Error('the database was asked'); } });
  const a = stubApp(dead as never, ALI, mount, { publishV2: false });
  touched = 0;
  for (const d of DOORS) {
    const [method, path] = d.split(' ') as [string, string];
    const res = await send(a, method, path, { body: 'x' }, drawnFor('sara'));
    const b = await json(res);
    assert.deepEqual([d, res.status, b.code, b.success], [d, 409, CHAT_ACCOUNT_CHANGED, false]);
  }
  // Opening a thread without `peek` moves the read mark: a write in a GET.
  assert.equal((await get(a, '/api/chats/dm/messages', drawnFor('sara'))).status, 409);
  await Promise.all(pending);
  assert.equal(touched, 0, 'no line, no notice, no limit counted');
});

test("a chat card's cart and «استلمت طلبي» doors: another account is refused before the database, its own one is not", async () => {
  const both: Mount = (a) => { a.route('/api/cart', cartRoutes); a.route('/api/orders', orderRoutes); };
  const dead = new Proxy({}, { get: () => () => { throw new Error('the database was asked'); } });
  const ali = stubApp(dead as never, ALI, both, { publishV2: false });
  for (const path of ['/api/cart/merchant-items', '/api/orders/o1/confirm-receipt']) {
    const res = await post(ali, path, { productId: 'p1', qty: 1 }, drawnFor('sara'));
    assert.deepEqual([path, res.status, (await json(res)).code], [path, 409, CHAT_ACCOUNT_CHANGED]);
    const own = stubApp(asD1(world()), SARA, both, { publishV2: false });
    for (const headers of [drawnFor('sara'), {}]) {
      assert.notEqual((await json(await post(own, path, { productId: 'p1', qty: 1 }, headers))).code, CHAT_ACCOUNT_CHANGED, path);
    }
  }
  await Promise.all(pending);
});

test('the same account, an empty header or none: nothing is refused for it, and nothing is slower', async (t) => {
  t.mock.method(Math, 'random', () => 0.5); // the limiter's occasional clean-up is one more trip
  const a = stubApp(asD1(world()), SARA, mount, { publishV2: false });
  for (const d of DOORS) {
    const [method, path] = d.split(' ') as [string, string];
    assert.notEqual((await json(await send(a, method, path, { body: 'x' }, drawnFor('sara')))).code, CHAT_ACCOUNT_CHANGED, d);
  }
  const runs: unknown[] = [];
  for (const headers of [{}, drawnFor('sara'), drawnFor('')] as Array<Record<string, string>>) {
    const raw = world();
    const { db, counter } = countingD1(raw);
    const b = stubApp(db, SARA, mount, { publishV2: false });
    counter.reset();
    const res = await post(b, '/api/chats/dm/messages', { body: 'hello', client_id: 'client-acc-01' }, headers);
    await Promise.all(pending);
    const trips = counter.trips;
    const { id: _i, created_at: _c, ...message } = (await json(res)).message;
    runs.push({ status: res.status, trips, message, limits: count(raw, 'SELECT COALESCE(SUM(count), 0) n FROM rate_limits') });
  }
  assert.deepEqual(runs[1], runs[0]);
  assert.deepEqual(runs[2], runs[0]);
});

test('reading is not refused: a peek, an older page and /sync answer the session as before', async () => {
  const raw = world();
  const a = stubApp(asD1(raw), ALI, mount, { publishV2: false });
  for (const p of ['/messages?peek=1', '/messages?before=2027-01-01T00:00:00.000Z', `/sync?after=${new Date().toISOString()}`, '']) {
    assert.equal((await get(a, `/api/chats/dm${p}`, drawnFor('sara'))).status, 200, p);
  }
  assert.equal(count(raw, 'SELECT COUNT(*) n FROM chat_participants WHERE last_read_at IS NOT NULL'), 0);
});

test('through the whole Worker: the stale tab is refused, and the header never makes anybody somebody else', async () => {
  const raw = world();
  raw.exec(`INSERT INTO users (id,name,email,password_hash,role,username) VALUES ('eve','Eve','eve@x.co','h','customer','eve')`);
  for (const u of ['ali', 'eve']) {
    raw.prepare('INSERT INTO sessions (id,user_id,expires_at) VALUES (?,?,?)').run(await sha256Hex(`tok-${u}`), u, new Date(Date.now() + 3_600_000).toISOString());
  }
  const env = { DB: asD1(raw), INITIAL_ADMIN_EMAIL: 'boss@x.co', EXTRA_ALLOWED_ORIGINS: '', APP_ORIGIN: `https://${APEX}` } as unknown as Env;
  const say = (who: string | null, headers: Record<string, string>) =>
    worker.fetch(new Request(`https://${APEX}/api/chats/dm/messages`, {
      method: 'POST',
      headers: { Host: APEX, Origin: `https://${APEX}`, 'Content-Type': 'application/json', ...(who ? { Cookie: `levonis_session=tok-${who}` } : {}), ...headers },
      body: JSON.stringify({ body: 'typed by Sara' }),
    }) as never, env, ctx);
  const lines = () => count(raw, 'SELECT COUNT(*) n FROM chat_messages');

  const stale = await say('ali', drawnFor('sara'));
  assert.deepEqual([stale.status, (await json(stale)).code, lines()], [409, CHAT_ACCOUNT_CHANGED, 1]);
  assert.equal(count(raw, "SELECT COUNT(*) n FROM rate_limits WHERE key LIKE 'chat-send%'"), 0);
  // Signed out: the 401 of always. A stranger who names a member: refused; who names herself: still not in the thread.
  assert.equal((await say(null, drawnFor('sara'))).status, 401);
  assert.equal((await say('eve', drawnFor('sara'))).status, 409);
  assert.equal((await say('eve', drawnFor('eve'))).status, 403);
  assert.equal(lines(), 1);
  // An old tab names nobody, and the session is who writes.
  assert.equal((await say('ali', {})).status, 200);
  assert.equal(row(raw, "SELECT sender_id FROM chat_messages WHERE id <> 'm1'")!.sender_id, 'ali');
  await Promise.all(pending);
});
