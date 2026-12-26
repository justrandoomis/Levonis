/**
 * THE LIVE CHAT CONNECTION (DECISIONS row 390): the hub itself, the two doors
 * that open a socket, and who hears what.
 *
 * The doors are driven through the REAL Worker entry point with real session
 * rows and cookies, and the hub is the real class over a fake state
 * (tests/fixtures/chatHub.ts).
 *
 * Run: node --import tsx --test tests/chatLive.test.ts
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './fixtures/d1';
import { parseJsonc } from './lib/wrangler';
import { APEX, approveMerchants, asD1, count, ctx, freshDb, get, json, MERCHANT_HOST, patch, pending, post, put, send, stubApp, type Mount, type StubUser } from './fixtures/app';
import { FakeHubs, FakeHubState, FakeSocket, installWorkersGlobals } from './fixtures/chatHub';
import worker from '../worker/index';
import { ChatHub, connectToHub, HUB_SOCKETS_MAX, HUB_SOCKETS_PER_ACCOUNT } from '../worker/lib/chatHub';
import { sha256Hex } from '../worker/lib/crypto';
import { publishTicket } from '../worker/lib/chatPublish';
import { chatRoutes } from '../worker/routes/chats';
import { supportRoutes } from '../worker/routes/support';
import { fileRoutes } from '../worker/routes/uploads';
import { adminCommunityRoutes } from '../worker/routes/adminCommunity';
import type { Env } from '../worker/lib/types';
import { CHAT_CLOSE_RENEW, CHAT_CLOSE_SIGNED_OUT, CHAT_PING, CHAT_PONG, CHAT_REACTIONS, CHAT_SOCKET_MAX_AGE_MS } from '../packages/contracts/src/chatLive';

const restoreGlobals = installWorkersGlobals();
after(() => restoreGlobals());
const settle = async () => {
  for (let n = -1; n !== pending.length; ) {
    n = pending.length;
    await Promise.all(pending);
  }
};

// ------------------------------------------------------------ the hub

const EVENT = { type: 'message', chat_id: 'c', message_id: 'm', message: null, at: '2026-12-08T00:00:00.000Z' };
const hub = (hubs: FakeHubs, channel: string, path: string, body: unknown) =>
  hubs.get(channel).fetch(`https://do${path}`, { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json() as Promise<any>);

test('a connection is greeted, remembered by its attachment only, and hears what is published', async () => {
  const hubs = new FakeHubs();
  const res = await connectToHub(hubs as never, 'user:sara', { sessionId: 'sess1', userId: 'sara' });
  assert.equal(res?.status, 101);
  const state = hubs.states.get('user:sara')!;
  const ws = state.sockets[0];
  assert.equal(ws.events[0].type, 'hello');
  assert.deepEqual({ ...state.autoResponse }, { request: CHAT_PING, response: CHAT_PONG }, 'the ping is answered without waking the object');
  assert.equal((await hub(hubs, 'user:sara', '/publish', EVENT)).delivered, 1);
  assert.deepEqual(ws.news, [EVENT]);
  // What a client sends is ignored, except the ping.
  const object = new ChatHub(state as never);
  object.webSocketMessage(ws as never, JSON.stringify({ type: 'publish', to: 'user:omar' }));
  object.webSocketMessage(ws as never, new ArrayBuffer(8));
  assert.equal(ws.sent.length, 2);
  object.webSocketMessage(ws as never, CHAT_PING);
  assert.equal(ws.sent.at(-1), CHAT_PONG);
});

test('a socket past its age is closed INSTEAD of fed', async () => {
  const hubs = new FakeHubs();
  const old = hubs.connect('user:sara', { openedAt: Date.now() - CHAT_SOCKET_MAX_AGE_MS - 1000 });
  const young = hubs.connect('user:sara', { openedAt: Date.now() - CHAT_SOCKET_MAX_AGE_MS + 60_000 });
  const unknown = new FakeSocket();
  hubs.states.get('user:sara')!.acceptWebSocket(unknown);
  assert.equal((await hub(hubs, 'user:sara', '/publish', EVENT)).delivered, 1);
  assert.deepEqual([old.sent.length, old.closed?.code, young.news.length, young.closed], [0, CHAT_CLOSE_RENEW, 1, null]);
  assert.deepEqual([unknown.sent.length, unknown.closed?.code], [0, CHAT_CLOSE_RENEW], 'a socket that cannot say whose it is hears nothing');
});

test('one broken socket does not cost the others their news', async () => {
  const hubs = new FakeHubs();
  const bad = hubs.connect('user:sara');
  bad.send = () => { throw new Error('gone'); };
  const good = hubs.connect('user:sara');
  await hub(hubs, 'user:sara', '/publish', EVENT);
  assert.equal(good.news.length, 1);
});

test('kicking: one session, every session but one, or the whole account, and nobody else', async () => {
  const hubs = new FakeHubs();
  const s = (session: string, user = 'a') => hubs.connect('desk', { session, user });
  const [a1, a2, a3, b] = [s('a1'), s('a2'), s('a3'), s('b1', 'b')];
  await hub(hubs, 'desk', '/kick', { user: 'a', session: 'a1' });
  assert.deepEqual([a1, a2, a3, b].map((x) => x.closed?.code), [CHAT_CLOSE_SIGNED_OUT, undefined, undefined, undefined]);
  await hub(hubs, 'desk', '/kick', { user: 'a', except: 'a2' });
  assert.deepEqual([a2, a3, b].map((x) => x.closed?.code), [undefined, CHAT_CLOSE_SIGNED_OUT, undefined]);
  await hub(hubs, 'desk', '/kick', { user: 'a' });
  assert.deepEqual([a2, b].map((x) => x.closed?.code), [CHAT_CLOSE_SIGNED_OUT, undefined]);
});

test('the number of sockets is bounded, per account and per hub; the oldest goes, and it is told to wait', async () => {
  const hubs = new FakeHubs();
  const open = (u: string) => connectToHub(hubs as never, 'desk', { sessionId: `s-${u}`, userId: u });
  for (let i = 0; i < HUB_SOCKETS_PER_ACCOUNT + 3; i++) await open('a');
  await open('b');
  const state = hubs.states.get('desk')!;
  assert.equal(state.getWebSockets().length, HUB_SOCKETS_PER_ACCOUNT + 1);
  const closed = state.sockets.filter((s) => s.closed);
  assert.deepEqual(new Set(closed.map((s) => s.closed!.code)), new Set([1013]), 'never RENEW, which would reconnect at once and loop');
  assert.ok(closed.every((s) => s.deserializeAttachment().u === 'a'), "one account's tabs never push out another's");
  for (let i = 0; i < HUB_SOCKETS_MAX + 5; i++) await open(`u${i}`);
  assert.equal(state.getWebSockets().length, HUB_SOCKETS_MAX);
});

test('the hub answers only its own three paths, and refuses a connection that names nobody', async () => {
  const object = new ChatHub(new FakeHubState() as never);
  const ask = async (path: string, init?: RequestInit) => (await object.fetch(new Request(`https://do${path}`, init))).status;
  assert.equal(await ask('/connect'), 426);
  assert.equal(await ask('/connect', { headers: { Upgrade: 'websocket' } }), 400);
  assert.equal(await ask('/publish'), 405);
  assert.equal(await ask('/other', { method: 'POST', body: '{}' }), 404);
});

// ------------------------------------------------------------ the two doors

const TOKENS = { sara: 'tok-sara', admin: 'tok-admin', helper: 'tok-helper' };
async function doors() {
  const raw = freshDb();
  raw.exec(`INSERT INTO users (id,name,email,password_hash,role,username,admin_scope,email_verified_at) VALUES
    ('sara','Sara','sara@x.co','h','customer','sara',NULL,'2026-01-01'),
    ('admin','Boss','boss@x.co','h','admin','boss',NULL,'2026-01-01'),
    ('helper','Help','help@x.co','h','admin','help','assistant','2026-01-01')`);
  const ids: Record<string, string> = {};
  for (const [u, t] of Object.entries(TOKENS)) {
    ids[u] = await sha256Hex(t);
    raw.prepare('INSERT INTO sessions (id,user_id,expires_at) VALUES (?,?,?)').run(ids[u], u, new Date(Date.now() + 86_400_000).toISOString());
  }
  const hubs = new FakeHubs();
  const env: Record<string, unknown> = {
    DB: asD1(raw), STORE_ROOT_DOMAIN: APEX, APP_ORIGIN: `https://${APEX}`, INITIAL_ADMIN_EMAIL: 'boss@x.co', EXTRA_ALLOWED_ORIGINS: '',
    ASSETS: { fetch: async () => new Response('spa') }, CHAT_HUB: hubs,
  };
  const open = (path: string, o: { token?: string; origin?: string | null; host?: string; upgrade?: boolean } = {}) => {
    const host = o.host ?? APEX;
    const origin = o.origin === undefined ? `https://${host}` : o.origin;
    return worker.fetch(
      new Request(`https://${host}${path}`, {
        headers: {
          Host: host, 'CF-Connecting-IP': '9.9.9.9',
          ...(o.upgrade === false ? {} : { Upgrade: 'websocket' }),
          ...(origin === null ? {} : { Origin: origin }),
          ...(o.token ? { Cookie: `levonis_session=${o.token}` } : {}),
        },
      }),
      env as never,
      ctx
    );
  };
  const sockets = () => [...hubs.states.values()].reduce((n, s) => n + s.getWebSockets().length, 0);
  return { raw, env, hubs, ids, open, sockets };
}

test("the customer's door: a signed-in page of this site, and nobody else", async () => {
  const d = await doors();
  const path = '/api/chats/live';
  const ok = await d.open(path, { token: TOKENS.sara });
  assert.equal(ok.status, 101);
  assert.ok((ok as unknown as { webSocket: unknown }).webSocket, 'the socket survives every global middleware');
  const ws = d.hubs.states.get('user:sara')!.sockets[0];
  assert.equal(ws.deserializeAttachment().s, d.ids.sara);
  assert.ok(!JSON.stringify(ws.deserializeAttachment()).includes(TOKENS.sara), 'the cookie never reaches the hub');
  await settle();
  const open = d.sockets();

  const refused = async (want: number, code: string | undefined, o: Parameters<typeof d.open>[1]) => {
    const res = await d.open(path, o);
    const body = await json(res);
    assert.deepEqual([res.status, body.code], [want, code], JSON.stringify({ o, body }));
  };
  await refused(403, 'ORIGIN_NOT_ALLOWED', { token: TOKENS.sara, origin: 'https://evil.example' });
  await refused(403, 'ORIGIN_NOT_ALLOWED', { token: TOKENS.sara, origin: null });
  await refused(403, 'ORIGIN_NOT_ALLOWED', { token: TOKENS.sara, origin: 'null' });
  await refused(403, 'ORIGIN_NOT_ALLOWED', { token: TOKENS.sara, origin: `http://${APEX}` });
  await refused(403, 'ORIGIN_NOT_ALLOWED', { token: TOKENS.sara, origin: `https://${APEX}.evil.example` });
  // A store's page shares the cookie and is controlled by its merchant: neither its Origin nor its own host opens this.
  await refused(403, 'ORIGIN_NOT_ALLOWED', { token: TOKENS.sara, origin: `https://${MERCHANT_HOST}` });
  await refused(404, undefined, { token: TOKENS.sara, host: MERCHANT_HOST });
  await refused(426, 'UPGRADE_REQUIRED', { token: TOKENS.sara, upgrade: false });
  for (const token of [undefined, 'tok-nobody']) assert.equal((await d.open(path, { token })).status, 401);
  d.raw.prepare('DELETE FROM sessions WHERE id = ?').run(d.ids.sara);
  assert.equal((await d.open(path, { token: TOKENS.sara })).status, 401, 'a revoked session');
  assert.equal(d.sockets(), open, 'no refusal opened anything');
});

test('an Origin the configuration names is accepted, exactly', async () => {
  const d = await doors();
  d.env.EXTRA_ALLOWED_ORIGINS = 'https://app.example, https://two.example';
  assert.equal((await d.open('/api/chats/live', { token: TOKENS.sara, origin: 'https://two.example' })).status, 101);
  assert.equal((await d.open('/api/chats/live', { token: TOKENS.sara, origin: 'https://two.example.evil.example' })).status, 403);
  await settle();
});

test("the desk's door: admins on the platform's own host; complaints only for who handles them", async () => {
  const d = await doors();
  const path = '/api/admin/chats/live';
  assert.equal((await d.open(path, { token: TOKENS.sara })).status, 403);
  assert.equal((await d.open(path, {})).status, 401);
  assert.equal((await d.open(path, { token: TOKENS.admin, host: MERCHANT_HOST })).status, 404);
  assert.equal((await d.open(path, { token: TOKENS.admin, origin: 'https://evil.example' })).status, 403);
  assert.equal(d.sockets(), 0);
  assert.equal((await d.open(path, { token: TOKENS.admin })).status, 101);
  assert.equal((await d.open(path, { token: TOKENS.helper })).status, 101);
  await settle();
  const [boss, helper] = d.hubs.states.get('desk')!.sockets;
  await publishTicket(d.env as unknown as Env, 'complaint', 'cmp1', null);
  await publishTicket(d.env as unknown as Env, 'ticket', 'tkt1', null);
  assert.deepEqual(boss.news.map((e) => e.id), ['cmp1', 'tkt1']);
  assert.deepEqual(helper.news.map((e) => e.id), ['tkt1'], 'an assistant without the disputes grant never hears of a complaint');
});

test('no binding, or a hub that is down: 503 and the site polls', async () => {
  const d = await doors();
  d.hubs.failing = true;
  const down = await d.open('/api/chats/live', { token: TOKENS.sara });
  assert.deepEqual([down.status, (await json(down)).code], [503, 'REALTIME_UNAVAILABLE']);
  delete d.env.CHAT_HUB;
  const off = await d.open('/api/chats/live', { token: TOKENS.sara });
  assert.deepEqual([off.status, (await json(off)).code], [503, 'REALTIME_UNAVAILABLE']);
});

test('a sign-out that lands while the socket is opening leaves no socket behind', async () => {
  const d = await doors();
  const real = d.hubs.get.bind(d.hubs);
  d.hubs.get = ((id: unknown) => {
    const stub = real(id);
    return {
      fetch: async (url: string | Request, init?: RequestInit) => {
        // Between the session check and the hub's accept, the session row goes.
        if (String(url).endsWith('/connect')) d.raw.prepare('DELETE FROM sessions WHERE id = ?').run(d.ids.sara);
        return stub.fetch(url, init);
      },
    };
  }) as never;
  await d.open('/api/chats/live', { token: TOKENS.sara });
  await settle();
  assert.equal(d.hubs.states.get('user:sara')!.sockets[0].closed?.code, CHAT_CLOSE_SIGNED_OUT);
});

// ------------------------------------------------------------ who hears what

const SARA: StubUser = { id: 'sara', role: 'customer', email: 'sara@x.co' };
const OMAR: StubUser = { id: 'omar', role: 'customer', email: 'omar@x.co' };
const STAFF: StubUser = { id: 'usr_owner', role: 'admin', email: 'boss@x.co' };
const mount: Mount = (a) => {
  a.route('/api/chats', chatRoutes);
  a.route('/api/support', supportRoutes);
  a.route('/api/admin/community', adminCommunityRoutes);
};

function world() {
  const raw = freshDb();
  raw.exec(`
    INSERT INTO users (id,name,email,password_hash,role,username) VALUES
      ('sara','Sara','sara@x.co','h','customer','sara'),('omar','Omar','omar@x.co','h','customer','omar'),
      ('eve','Eve','eve@x.co','h','customer','eve'),('usr_owner','Boss','boss@x.co','h','admin','boss');
    INSERT INTO orders (id,user_id,status,total_iqd,seller_type,origin,address_snapshot,delivery_method_id,delivery_method_snapshot,payment_method_id,subtotal_iqd,exchange_rate,due_on_delivery_iqd)
      VALUES ('o2','sara','pending',1000,'levonis','platform','{}','d','{}','wallet',1000,1500,0);
    INSERT INTO chats (id) VALUES ('dm'); INSERT INTO chats (id,order_id) VALUES ('shop','o2');
    INSERT INTO chat_participants (chat_id,user_id) VALUES ('dm','sara'),('dm','omar'),('shop','sara');
    INSERT INTO community_complaints (id,reporter_id,category,description,status) VALUES ('cmp1','sara','order','the part broke','submitted');
  `);
  approveMerchants(raw);
  const hubs = new FakeHubs();
  const ears = { sara: hubs.connect('user:sara'), omar: hubs.connect('user:omar'), eve: hubs.connect('user:eve'), desk: hubs.connect('desk', { user: 'usr_owner' }) };
  const as = (u: StubUser) => stubApp(asD1(raw), u, mount, { publishV2: false, env: { CHAT_HUB: hubs } });
  const heard = async () => {
    await settle();
    const out = Object.fromEntries(Object.entries(ears).map(([k, s]) => [k, s.news]));
    for (const s of Object.values(ears)) s.sent = [];
    return out as Record<keyof typeof ears, Array<Record<string, any>>>;
  };
  return { raw, hubs, ears, as, heard };
}

test('a line reaches both sides, each in their own view, and no third person', async () => {
  const w = world();
  const sent = (await json(await post(w.as(SARA), '/api/chats/dm/messages', { body: 'hi', client_id: 'client-0001' }))).message;
  let h = await w.heard();
  assert.deepEqual([h.sara.length, h.omar.length, h.eve.length, h.desk.length], [1, 1, 0, 0]);
  assert.deepEqual(h.sara[0].message, sent, "the sender's other tabs get exactly the sent line");
  const theirs = h.omar[0].message;
  assert.deepEqual([h.omar[0].type, theirs.id, theirs.body, theirs.client_id, theirs.can.edit], ['message', sent.id, 'hi', null, false]);
  const page = await json(await get(w.as(OMAR), '/api/chats/dm/messages?peek=1'));
  assert.deepEqual(page.messages.at(-1), theirs, 'never more than the thread itself would give them');

  await patch(w.as(SARA), `/api/chats/dm/messages/${sent.id}`, { body: 'hello' });
  await put(w.as(OMAR), `/api/chats/dm/messages/${sent.id}/reaction`, { emoji: CHAT_REACTIONS[0] });
  h = await w.heard();
  assert.deepEqual(h.omar.map((e) => [e.type, e.message.body, e.message.reactions.length]), [['change', 'hello', 0], ['change', 'hello', 1]]);
  assert.deepEqual([h.sara.at(-1)!.message.reactions[0].mine, h.omar.at(-1)!.message.reactions[0].mine], [false, true]);

  await send(w.as(SARA), 'DELETE', `/api/chats/dm/messages/${sent.id}`);
  h = await w.heard();
  assert.ok(!JSON.stringify(h).includes('hello'), 'the event that says «unsent» does not carry the words');
  assert.equal(h.omar[0].message.deleted, true);
});

test('a quoted line that is edited or unsent also tells open screens to read its replies again', async () => {
  const w = world();
  const q = (await json(await post(w.as(SARA), '/api/chats/dm/messages', { body: 'it is 4471' }))).message;
  const edit = (body: string) => patch(w.as(SARA), `/api/chats/dm/messages/${q.id}`, { body });
  await w.heard();
  await edit('it is 4472');
  assert.equal((await w.heard()).omar.length, 1, 'nobody quotes it yet');
  const replies: string[] = [];
  for (const body of ['ok', 'thanks']) replies.push((await json(await post(w.as(OMAR), '/api/chats/dm/messages', { body, reply_to: q.id }))).message.id);
  await w.heard();
  for (const act of [() => edit('it is 4473'), () => send(w.as(SARA), 'DELETE', `/api/chats/dm/messages/${q.id}`)]) {
    assert.ok((await act()).ok);
    const h = await w.heard();
    for (const news of [h.omar, h.sara]) {
      assert.deepEqual(news.map((e) => [e.type, e.message?.id ?? null]), [['change', q.id], ['change', null]], 'one more event, however many replies');
      assert.ok(replies.includes(news[1].message_id));
    }
  }
  await put(w.as(OMAR), `/api/chats/dm/messages/${replies[0]}/reaction`, { emoji: CHAT_REACTIONS[0] });
  assert.equal((await w.heard()).sara.length, 1);
});

test('membership is read when the event is sent: a person removed from the thread hears nothing more', async () => {
  const w = world();
  w.raw.exec("DELETE FROM chat_participants WHERE chat_id = 'dm' AND user_id = 'omar'");
  await post(w.as(SARA), '/api/chats/dm/messages', { body: 'hi' });
  assert.equal((await w.heard()).omar.length, 0);
});

test('reading and typing reach the other side only', async () => {
  const w = world();
  const m = (await json(await post(w.as(SARA), '/api/chats/dm/messages', { body: 'hi' }))).message;
  await w.heard();
  await post(w.as(OMAR), '/api/chats/dm/read', { up_to: m.created_at });
  await post(w.as(OMAR), '/api/chats/dm/read', { up_to: m.created_at });
  await post(w.as(OMAR), '/api/chats/dm/typing', { typing: true });
  const h = await w.heard();
  assert.deepEqual(h.sara.map((e) => e.type), ['read', 'typing'], 'a repeated read is no news');
  assert.deepEqual([h.sara[0].user_id, h.sara[0].read_at, h.sara[1].typing], ['omar', m.created_at, true]);
  assert.deepEqual([h.omar.length, h.eve.length, h.desk.length], [0, 0, 0]);
});

test("in the shop's own order thread «seen» means the CUSTOMER read it, never a colleague", async () => {
  const w = world();
  const ZAIN: StubUser = { id: 'zain', role: 'admin', email: 'zain@x.co' };
  w.raw.exec(`INSERT INTO users (id,name,email,password_hash,role,username) VALUES ('zain','Zain','zain@x.co','h','admin','zain');
    INSERT INTO chat_participants (chat_id,user_id) VALUES ('shop','usr_owner'),('shop','zain')`);
  const zain = w.hubs.connect('user:zain');
  const boss = w.hubs.connect('user:usr_owner');
  const m = (await json(await post(w.as(STAFF), '/api/chats/shop/messages', { body: 'It ships today' }))).message;
  const sent = await w.heard();
  assert.deepEqual([boss.news, zain.news], [[], []], 'the team reply stays out of personal channels');
  assert.equal(sent.sara[0].message.body, 'It ships today');
  assert.equal(sent.desk[0].message, null);
  const seen = async (u: StubUser) => {
    const page = await json(await get(w.as(u), '/api/chats/shop/messages?peek=1'));
    const sync = await json(await get(w.as(u), `/api/chats/shop/sync?after=${encodeURIComponent(page.cursor)}`));
    const row = (await json(await get(w.as(u), '/api/chats'))).chats.find((x: { id: string }) => x.id === 'shop');
    if (u.id !== SARA.id) assert.equal(row, undefined, 'no staff row in the personal inbox');
    return [page.read_state.others_read_at, sync.read_state.others_read_at, row?.last_read];
  };

  // A colleague opens the thread.
  await post(w.as(ZAIN), '/api/chats/shop/read', { up_to: m.created_at });
  assert.deepEqual(await seen(STAFF), [null, null, undefined], 'not seen: only a colleague looked');
  let h = await w.heard();
  assert.deepEqual([boss.news.length, zain.news.length], [0, 0], "no colleague's own channel hears a staff read");
  assert.deepEqual(h.sara.map((e) => [e.type, e.user_id]), [['read', 'zain']], 'the customer does: the shop is the other side');
  assert.deepEqual(h.desk.map((e) => [e.type, e.user_id]), [['read', 'zain']], "the desk hears it to clear the team's unread count, with who read");

  // The customer reads.
  await post(w.as(SARA), '/api/chats/shop/read', { up_to: m.created_at });
  for (const u of [STAFF, ZAIN]) assert.deepEqual(await seen(u), [m.created_at, m.created_at, undefined]);
  h = await w.heard();
  assert.deepEqual([boss.news, zain.news], [[], []]);
  assert.deepEqual(h.desk.map((e) => [e.type, e.user_id]), [['read', 'sara']]);

  // The customer's own side is unchanged: any member of staff who read it has seen it.
  const q = (await json(await post(w.as(SARA), '/api/chats/shop/messages', { body: 'thanks' }))).message;
  await post(w.as(ZAIN), '/api/chats/shop/read', { up_to: q.created_at });
  assert.deepEqual(await seen(SARA), [q.created_at, q.created_at, true]);
});

test("a person who is no longer staff is out of the shop's order threads they had joined, and nothing is deleted", async () => {
  const w = world();
  const bucket = {
    head: async () => ({ size: 4, httpMetadata: { contentType: 'image/webp' } }),
    get: async (key: string) => ({ key, body: new Blob(['data']).stream(), size: 4, httpEtag: '"x"', httpMetadata: { contentType: 'image/webp' }, writeHttpMetadata() {}, arrayBuffer: async () => new ArrayBuffer(4) }),
  };
  const as = (u: StubUser) =>
    stubApp(asD1(w.raw), u, (a) => { mount(a); a.route('/files', fileRoutes); }, { publishV2: false, env: { CHAT_HUB: w.hubs, BUCKET: bucket } });
  w.raw.exec(`INSERT INTO users (id,name,email,password_hash,role,username) VALUES ('zain','Zain','zain@x.co','h','admin','zain');
    INSERT INTO chat_participants (chat_id,user_id) VALUES ('dm','zain')`);
  const ZAIN: StubUser = { id: 'zain', role: 'admin', email: 'zain@x.co' };
  const zain = w.hubs.connect('user:zain');
  const file = 'chat/shop/attachments/a.webp';
  const statuses = async (u: StubUser) => {
    const [open, sync, info, typing, read, write, typed, pic] = [
      await get(as(u), '/api/chats/shop/messages'), await get(as(u), `/api/chats/shop/sync?after=${new Date().toISOString()}`),
      await get(as(u), '/api/chats/shop'), await get(as(u), '/api/chats/shop/typing'),
      await post(as(u), '/api/chats/shop/read', { up_to: new Date().toISOString() }), await post(as(u), '/api/chats/shop/messages', { body: 'hi' }),
      await post(as(u), '/api/chats/shop/typing', { typing: false }), await get(as(u), `/files/${file}`),
    ];
    return [open, sync, info, typing, read, write, typed, pic].map((r) => r.status);
  };
  const row = () => w.raw.prepare("SELECT last_read_at FROM chat_participants WHERE chat_id = 'shop' AND user_id = 'zain'").get() as { last_read_at: string | null } | undefined;
  const listed = async (u: StubUser) => (await json(await get(as(u), '/api/chats'))).chats.map((x: { id: string }) => x.id).sort();

  assert.equal((await json(await post(as(ZAIN), '/api/chats/open', { orderId: 'o2' }))).desk, true);
  assert.deepEqual(await statuses(ZAIN), Array(8).fill(200), 'staff today: every door');
  assert.deepEqual(await listed(ZAIN), ['dm']);
  assert.ok((await post(as(SARA), '/api/chats/shop/messages', { kind: 'image', fileKey: file })).ok);
  await w.heard();
  assert.equal(count(w.raw, "SELECT COUNT(*) n FROM user_notifications WHERE user_id = 'zain'"), 0, 'no personal file notice for support work');

  w.raw.exec("UPDATE users SET role = 'customer' WHERE id = 'zain'");
  const EX: StubUser = { ...ZAIN, role: 'customer' };
  const mark = row()!.last_read_at;
  zain.sent = [];
  assert.ok((await post(as(SARA), '/api/chats/shop/messages', { body: 'my address is 4471' })).ok);
  assert.ok((await post(as(SARA), '/api/chats/shop/messages', { kind: 'image', fileKey: file })).ok);
  await w.heard();
  assert.deepEqual(zain.news, [], 'not one event');
  assert.equal(count(w.raw, "SELECT COUNT(*) n FROM user_notifications WHERE user_id = 'zain'"), 0, 'and no notice about the files');
  assert.deepEqual(await statuses(EX), Array(8).fill(403), 'no longer staff: no door');
  assert.equal(row()!.last_read_at, mark, "a refused look does not say «seen» to the customer or clear the team's count");
  assert.deepEqual(await listed(EX), ['dm'], 'only their own conversations are listed');
  assert.equal((await get(as(EX), '/api/chats/dm/messages')).status, 200, 'a direct message is theirs whatever their role');
  assert.equal((await json(await get(as(SARA), '/api/chats/shop'))).chat.other, null, 'and they do not name the thread to the customer');
  assert.deepEqual(await listed(SARA), ['dm', 'shop']);

  w.raw.exec("UPDATE users SET role = 'admin' WHERE id = 'zain'");
  assert.deepEqual(await statuses(ZAIN), Array(8).fill(200), 'the row was kept: the role opens it again');
});

test("the desk hears of the shop's own order threads, and is told to read them, never their text", async () => {
  const w = world();
  const personal = w.hubs.connect('user:usr_owner');
  assert.equal((await json(await post(w.as(STAFF), '/api/chats/open', { orderId: 'o2' }))).desk, true);
  assert.equal((await json(await post(w.as(SARA), '/api/chats/open', { orderId: 'o2' }))).desk, false);
  await post(w.as(SARA), '/api/chats/shop/messages', { body: 'where is my order' });
  await post(w.as(SARA), '/api/chats/shop/typing', { typing: true });
  const h = await w.heard();
  assert.deepEqual(personal.news, [], 'no customer text or typing on the personal connection');
  assert.deepEqual(h.desk.map((e) => [e.type, e.chat_id, e.message ?? null]), [['message', 'shop', null], ['typing', 'shop', null]]);
});

test('a ticket is announced to its owner and the desk by id; an internal note to the desk alone', async () => {
  const w = world();
  const opened = await post(w.as(SARA), '/api/support/tickets', { subject: 'Printer stopped', body: 'The secret is 4471, help', confirm: true });
  const ticket = (await json(opened)).ticket;
  assert.ok(ticket?.id, String(opened.status));
  await post(w.as(STAFF), `/api/support/admin/tickets/${ticket.id}/messages`, { body: 'We are looking at 4471' });
  await post(w.as(SARA), `/api/support/tickets/${ticket.id}/messages`, { body: 'thank you 4471' });
  let h = await w.heard();
  const want = Array(3).fill(['ticket', 'ticket', ticket.id]);
  assert.deepEqual(h.desk.map((e) => [e.type, e.kind, e.id]), want);
  assert.deepEqual(h.sara.map((e) => [e.type, e.kind, e.id]), want);
  assert.ok(!JSON.stringify(h).includes('4471'));

  const say = (internal: boolean) => post(w.as(STAFF), '/api/admin/community/complaints/cmp1/messages', { body: 'note', internal });
  assert.ok((await say(true)).ok);
  h = await w.heard();
  assert.deepEqual([h.desk.length, h.sara.length], [1, 0], 'the person an internal note is about does not even hear that it exists');
  await say(false);
  h = await w.heard();
  assert.deepEqual([h.desk.length, h.sara.length, h.omar.length], [1, 1, 0]);
});

test("a colleague's resolve or take reaches the desk at once (admin inbox, 2026-12-14); the customer hears only the state", async () => {
  const w = world();
  const opened = await post(w.as(SARA), '/api/support/tickets', { subject: 'Printer stopped', body: 'It stopped at layer 3', confirm: true });
  const ticket = (await json(opened)).ticket;
  await w.heard();
  assert.ok((await patch(w.as(STAFF), `/api/support/admin/tickets/${ticket.id}`, { assigned_staff: 'me' })).ok);
  let h = await w.heard();
  assert.deepEqual(h.desk.map((e) => [e.type, e.kind, e.id]), [['ticket', 'ticket', ticket.id]]);
  assert.equal(h.sara.length, 0, 'who holds a ticket is the desk\'s business');
  assert.ok((await patch(w.as(STAFF), `/api/support/admin/tickets/${ticket.id}`, { state: 'resolved' })).ok);
  h = await w.heard();
  assert.deepEqual(h.desk.map((e) => [e.type, e.kind, e.id]), [['ticket', 'ticket', ticket.id]]);
  assert.deepEqual(h.sara.map((e) => [e.type, e.kind, e.id]), [['ticket', 'ticket', ticket.id]]);
});

test('a hub that is down costs nobody a message', async () => {
  const w = world();
  w.hubs.failing = true;
  const res = await post(w.as(SARA), '/api/chats/dm/messages', { body: 'still sent' });
  assert.ok(res.ok);
  await settle();
  assert.equal((await json(await get(w.as(OMAR), '/api/chats/dm/messages'))).messages.at(-1).body, 'still sent');
});

// ------------------------------------------------------------ configuration

type Cfg = { durable_objects?: { bindings: Array<{ name: string; class_name: string }> }; migrations?: Array<Record<string, unknown>>; env: Record<string, Cfg> };
test('the live Worker has the binding, its class is exported, and it was created without stored data', () => {
  const cfg = parseJsonc(readFileSync(join(ROOT, 'wrangler.jsonc'), 'utf8')) as Cfg;
  const want = [{ name: 'CHAT_HUB', class_name: 'ChatHub' }];
  assert.deepEqual(cfg.env.staging.durable_objects?.bindings, want, 'env.staging is the live Worker, and wrangler does not inherit this key');
  assert.deepEqual(cfg.durable_objects?.bindings, want);
  assert.deepEqual(cfg.migrations, [{ tag: 'v1-chat-hub', new_sqlite_classes: ['ChatHub'] }]);
  const index = readFileSync(join(ROOT, 'worker/index.ts'), 'utf8');
  assert.match(index, /export \{[^}]*\bChatHub\b[^}]*\} from '\.\/lib\/chatHub'/);
  assert.match(readFileSync(join(ROOT, 'scripts/prepare-deploy-config.mjs'), 'utf8'), /'durable_objects',/);
  const src = readFileSync(join(ROOT, 'worker/lib/chatHub.ts'), 'utf8');
  assert.doesNotMatch(src, /\.storage\b/, 'the hub stores nothing');
  assert.doesNotMatch(src, /from 'cloudflare:/, "Node's test runner loads this file");
});
