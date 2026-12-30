/**
 * REPLIES, EDITS, UNSENDING, REACTIONS, READ MARKS AND `/sync` (DECISIONS row
 * 390, migration 0260) — every permission rule as the attack it stops, and
 * after each refusal a look at the database: nothing was written.
 *
 * Run: node --import tsx --test tests/chatInteractions.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { approveMerchants, asD1, count, dbThrough, freshDb, get, json, patch, pending, post, put, row, send, stubApp, type Mount, type StubUser } from './fixtures/app';
import { countingD1 } from './fixtures/d1RoundTrips';
import { chatRoutes } from '../worker/routes/chats';
import { adminChatRoutes } from '../worker/routes/adminChats';
import { REWRITE_RINGS_PER_HOUR } from '../worker/lib/chatTurn';
import { merchantInboxRoutes } from '../worker/routes/merchantInbox';
import { fileRoutes } from '../worker/routes/uploads';
import { editOpen, unsendOpen } from '../worker/lib/chatMessages';
import { CHAT_EDIT_WINDOW_MS, CHAT_REACTIONS, CHAT_UNSEND_WINDOW_MS } from '../packages/contracts/src/chatLive';

const SARA: StubUser = { id: 'sara', role: 'customer', email: 'sara@x.co' };
const OMAR: StubUser = { id: 'omar', role: 'customer', email: 'omar@x.co' };
const EVE: StubUser = { id: 'eve', role: 'customer', email: 'eve@x.co' };
const ALI: StubUser = { id: 'ali', role: 'merchant', email: 'ali@x.co' };
const STAFF: StubUser = { id: 'staff', role: 'admin', email: 'staff@x.co' };
const SECRET = 'my door code is 4471';
const NOTHING = { edit: false, unsend: false, react: false, reply: false };

const bucket = {
  head: async (key: string) => ({ key, size: 4, httpMetadata: { contentType: 'image/webp' } }),
  get: async (key: string) => ({
    key,
    body: new Blob(['data']).stream(),
    size: 4,
    httpEtag: `"${key}"`,
    httpMetadata: { contentType: 'image/webp' },
    writeHttpMetadata() {},
    arrayBuffer: async () => new ArrayBuffer(4),
  }),
};
const mount: Mount = (a) => {
  a.route('/api/chats', chatRoutes);
  a.route('/api/admin/chats', adminChatRoutes);
  a.route('/api/merchant/inbox', merchantInboxRoutes);
  a.route('/files', fileRoutes);
};

/** dm: Sara and Omar. other: Sara and Eve. store: Sara and Ali's shop. ord: a store order's thread. shop: one of the shop's own. */
function seed(raw: DatabaseSync = freshDb()) {
  raw.exec(`
    INSERT INTO users (id,name,email,password_hash,role,username) VALUES
      ('sara','Sara','sara@x.co','h','customer','sara'),('omar','Omar','omar@x.co','h','customer','omar'),('eve','Eve','eve@x.co','h','customer','eve'),
      ('ali','Ali','ali@x.co','h','merchant','ali'),('staff','Staff','staff@x.co','h','admin','staff');
    INSERT INTO community_merchants (id,user_id,name,status) VALUES ('m1','ali','Ali 3D','active');
    INSERT INTO merchant_stores (id,merchant_id,user_id,slug,name,status) VALUES ('s1','m1','ali','ali3d','Ali 3D','active');
    INSERT INTO orders (id,user_id,status,total_iqd,merchant_id,store_id,seller_type,origin,address_snapshot,delivery_method_id,delivery_method_snapshot,payment_method_id,subtotal_iqd,exchange_rate,due_on_delivery_iqd) VALUES
      ('o1','sara','pending',1000,'m1','s1','merchant','store_product','{}','d','{}','wallet',1000,1500,0),
      ('o2','sara','pending',1000,NULL,NULL,'levonis','platform','{}','d','{}','wallet',1000,1500,0);
    INSERT INTO chats (id) VALUES ('dm'),('other');
    INSERT INTO chats (id,context_type,context_id,store_id,merchant_id) VALUES ('store','store','sara','s1','m1');
    INSERT INTO chats (id,order_id,context_type,context_id,store_id,merchant_id) VALUES ('ord','o1','store_order','o1','s1','m1');
    INSERT INTO chats (id,order_id) VALUES ('shop','o2');
    INSERT INTO chat_participants (chat_id,user_id) VALUES ('dm','sara'),('dm','omar'),('other','sara'),('other','eve'),
      ('store','sara'),('store','ali'),('ord','sara'),('ord','ali'),('shop','sara');
  `);
  approveMerchants(raw);
  return raw;
}
const as = (raw: DatabaseSync, u: StubUser) => stubApp(asD1(raw), u, mount, { publishV2: false, env: { BUCKET: bucket } });
const del = (a: ReturnType<typeof as>, path: string) => send(a, 'DELETE', path);
const say = async (raw: DatabaseSync, u: StubUser, chat: string, body: Record<string, unknown>) => {
  const res = await post(as(raw, u), `/api/chats/${chat}/messages`, body);
  const b = await json(res);
  assert.ok(res.status === 200 || res.status === 201, `${res.status} ${JSON.stringify(b)}`);
  return b.message as Record<string, any>;
};
const refused = async (res: Response, status: number, code?: string) => {
  const b = await json(res);
  assert.equal(res.status, status, JSON.stringify(b));
  if (code) assert.equal(b.code, code);
  return b;
};
const age = (raw: DatabaseSync, id: string, ms: number) =>
  raw.prepare('UPDATE chat_messages SET created_at = ? WHERE id = ?').run(new Date(Date.now() - ms).toISOString(), id);
const thread = async (raw: DatabaseSync, u: StubUser, chat: string, q = '') => json(await get(as(raw, u), `/api/chats/${chat}/messages${q}`));
const line = async (raw: DatabaseSync, u: StubUser, chat: string, id: string) =>
  ((await thread(raw, u, chat, '?peek=1')).messages as Array<Record<string, any>>).find((m) => m.id === id)!;
const systemLine = (raw: DatabaseSync) =>
  raw.exec("INSERT INTO chat_messages (id,chat_id,sender_id,body,card_type,card_ref,card_snapshot,is_system) VALUES ('sys','store','sara','order','order','o1','{}',1)");

// ------------------------------------------------------------ shape

test("a plain line carries the new fields, each from its reader's side", async () => {
  const raw = seed();
  const m = await say(raw, SARA, 'dm', { body: 'hello', client_id: 'client-0001' });
  assert.equal(m.client_id, 'client-0001');
  assert.deepEqual([m.reply_to, m.reactions, m.edited, m.deleted, m.media], [null, [], false, false, null]);
  assert.deepEqual(m.can, { edit: true, unsend: true, react: true, reply: true });
  const theirs = await line(raw, OMAR, 'dm', m.id);
  assert.equal(theirs.client_id, null, "the other side never sees the sender's client id");
  assert.deepEqual(theirs.can, { edit: false, unsend: false, react: true, reply: true });
  assert.deepEqual(await line(raw, SARA, 'dm', m.id), m, 'the send answers exactly what the thread reads');
});

test('a picture keeps the size its sender measured; nonsense is ignored, never refused', async () => {
  const raw = seed();
  const pic = (extra: Record<string, unknown>, key = 'chat/dm/attachments/a.webp', kind = 'image') =>
    say(raw, SARA, 'dm', { kind, fileKey: key, ...extra });
  const good = await pic({ media_w: 1200, media_h: 900, body: 'the part' });
  assert.deepEqual([good.media, good.body], [{ w: 1200, h: 900 }, 'the part']);
  assert.deepEqual((await line(raw, OMAR, 'dm', good.id)).media, { w: 1200, h: 900 });
  for (const bad of [
    { media_w: 0, media_h: 9 },
    { media_w: 20_001, media_h: 9 },
    { media_w: 1.5, media_h: 2 },
    { media_w: 10 },
    { media_w: -1, media_h: -1 },
    { media_w: {}, media_h: [] },
  ]) {
    assert.equal((await pic(bad)).media, null, JSON.stringify(bad));
  }
  assert.equal((await say(raw, SARA, 'dm', { body: 'text', media_w: 10, media_h: 10 })).media, null, 'a text has no size');
  await del(as(raw, SARA), `/api/chats/dm/messages/${good.id}`);
  assert.equal((await line(raw, OMAR, 'dm', good.id)).media, null, 'an unsent picture does not say its size');
});

// ------------------------------------------------------------ replies

test('a reply quotes a line of the SAME thread and nothing else', async () => {
  const raw = seed();
  const q = await say(raw, OMAR, 'dm', { body: 'which colour?' });
  const r = await say(raw, SARA, 'dm', { body: 'black', reply_to: q.id });
  assert.deepEqual(r.reply_to, { id: q.id, sender_id: 'omar', mine: false, kind: 'text', body: 'which colour?', deleted: false });
  assert.equal((await line(raw, OMAR, 'dm', r.id)).reply_to.mine, true);
  const long = await say(raw, OMAR, 'dm', { body: 'x'.repeat(500) });
  assert.ok((await say(raw, SARA, 'dm', { body: 'ok', reply_to: long.id })).reply_to.body.length <= 140);

  const pic = await say(raw, SARA, 'dm', { kind: 'image', fileKey: 'chat/dm/attachments/a.webp', body: 'caption' });
  const onPic = await say(raw, OMAR, 'dm', { body: 'nice', reply_to: pic.id });
  assert.equal(onPic.reply_to.kind, 'image');

  // THE ATTACK: a message id from another conversation, whether the sender is in it or not.
  const foreign = await say(raw, SARA, 'other', { body: SECRET });
  systemLine(raw);
  const n = count(raw, 'SELECT COUNT(*) n FROM chat_messages');
  for (const u of [SARA, OMAR]) {
    for (const reply_to of [foreign.id, 'msg_nope']) {
      const b = await refused(await post(as(raw, u), '/api/chats/dm/messages', { body: 'hm', reply_to }), 400, 'REPLY_NOT_FOUND');
      assert.ok(!JSON.stringify(b).includes('4471'));
    }
  }
  await refused(await post(as(raw, SARA), '/api/chats/store/messages', { body: 'hm', reply_to: 'sys' }), 400, 'REPLY_NOT_FOUND');
  await del(as(raw, OMAR), `/api/chats/dm/messages/${q.id}`);
  await refused(await post(as(raw, SARA), '/api/chats/dm/messages', { body: 'hm', reply_to: q.id }), 400, 'REPLY_NOT_FOUND');
  assert.equal(count(raw, 'SELECT COUNT(*) n FROM chat_messages'), n);
});

test('a retried send with the same client id is one line, reply included', async () => {
  const raw = seed();
  const q = await say(raw, OMAR, 'dm', { body: 'which colour?' });
  const body = { body: 'black', reply_to: q.id, client_id: 'client-retry-1' };
  const first = await json(await post(as(raw, SARA), '/api/chats/dm/messages', body));
  // The quoted line is gone by the time the retry arrives: the retry is still the same message.
  await del(as(raw, OMAR), `/api/chats/dm/messages/${q.id}`);
  const again = await json(await post(as(raw, SARA), '/api/chats/dm/messages', body));
  assert.equal(again.message?.id, first.message.id, JSON.stringify(again));
  assert.deepEqual([again.message.reply_to.deleted, again.message.reply_to.body], [true, '']);
  assert.equal(count(raw, "SELECT COUNT(*) n FROM chat_messages WHERE sender_id = 'sara'"), 1);
});

test('both changes close exactly one minute after creation, including earlier edits', () => {
  const sent = Date.now();
  const m = { created_at: new Date(sent).toISOString(), edited_at: new Date(sent + 45_000).toISOString() };
  for (const check of [editOpen, unsendOpen]) {
    assert.equal(check(m, sent - 1), false);
    assert.equal(check(m, sent + 59_999), true);
    assert.equal(check(m, sent + 60_000), false);
    assert.equal(check(m, sent + 61_000), false);
  }
});

// ------------------------------------------------------------ edits

test('a writer edits their own line inside the window; nobody else, nothing else, not later', async () => {
  const raw = seed();
  const m = await say(raw, SARA, 'dm', { body: 'helo' });
  const edit = (u: StubUser, id: string, body: unknown = { body: 'changed' }, chat = 'dm') =>
    patch(as(raw, u), `/api/chats/${chat}/messages/${id}`, body);
  const ok = await json(await edit(SARA, m.id, { body: 'hello' }));
  assert.deepEqual([ok.message.body, ok.message.edited], ['hello', true]);
  assert.deepEqual(((x) => [x.body, x.edited])(await line(raw, OMAR, 'dm', m.id)), ['hello', true]);

  await refused(await edit(OMAR, m.id), 403); // the other side
  await refused(await edit(EVE, m.id), 403); // not in the thread
  await refused(await edit(SARA, m.id, { body: 'changed' }, 'other'), 404); // her own line, through another thread
  await refused(await edit(SARA, 'msg_nope'), 404);
  await refused(await edit(SARA, m.id, { body: '  ' }), 400);
  await refused(await edit(SARA, m.id, { body: 'x'.repeat(10_001) }), 400);
  age(raw, m.id, CHAT_EDIT_WINDOW_MS + 1000);
  await refused(await edit(SARA, m.id), 409, 'EDIT_WINDOW_CLOSED');
  assert.equal((await line(raw, SARA, 'dm', m.id)).can.edit, false);
  assert.equal(row<{ body: string }>(raw, 'SELECT body FROM chat_messages WHERE id = ?', m.id)!.body, 'hello');

  const now = new Date().toISOString();
  raw.exec(`
    INSERT INTO chat_messages (id,chat_id,sender_id,body,created_at,card_type,card_ref,card_snapshot) VALUES ('card','store','sara','b','${now}','product','p','{}');
    INSERT INTO chat_messages (id,chat_id,sender_id,body,created_at,card_snapshot) VALUES ('link','store','sara','b','${now}','{"type":"link","url":"https://example.com/","title":"t"}');
    INSERT INTO chat_messages (id,chat_id,sender_id,body,created_at,card_type,card_ref,card_snapshot,is_system) VALUES ('sys','store','sara','b','${now}','order','o1','{}',1);`);
  for (const id of ['card', 'link', 'sys']) await refused(await edit(SARA, id, { body: 'changed' }, 'store'), 400, 'MESSAGE_NOT_EDITABLE');
  assert.equal(count(raw, "SELECT COUNT(*) n FROM chat_messages WHERE body = 'changed'"), 0);
});

test('a caption can be changed and removed; the file stays', async () => {
  const raw = seed();
  const m = await say(raw, SARA, 'dm', { kind: 'image', fileKey: 'chat/dm/attachments/a.webp', body: 'old' });
  const e = await json(await patch(as(raw, SARA), `/api/chats/dm/messages/${m.id}`, { body: '' }));
  assert.equal(e.message.fileUrl, m.fileUrl);
  assert.ok(!e.message.body, JSON.stringify(e.message.body));
  assert.equal(e.message.edited, true);
});

// ------------------------------------------------------------ unsending

test('an unsent line is gone from every reader: the thread, quotes, lists, searches and counts', async () => {
  const raw = seed();
  const m = await say(raw, SARA, 'store', { body: SECRET });
  const quote = await say(raw, ALI, 'store', { body: 'ok', reply_to: m.id });
  await put(as(raw, ALI), `/api/chats/store/messages/${m.id}/reaction`, { emoji: CHAT_REACTIONS[0] });
  assert.equal((await json(await get(as(raw, ALI), '/api/merchant/inbox?q=4471'))).threads.length, 1, 'findable before');

  const gone = (await json(await del(as(raw, SARA), `/api/chats/store/messages/${m.id}`))).message;
  assert.deepEqual([gone.deleted, gone.body, gone.fileUrl, gone.link, gone.card, gone.reactions], [true, null, null, null, null, []]);
  assert.deepEqual(gone.can, NOTHING);

  for (const u of [SARA, ALI]) {
    const t = await thread(raw, u, 'store', '?peek=1');
    assert.ok(!JSON.stringify(t).includes('4471'), `${u.id} still reads it in the thread`);
    assert.equal(t.messages.find((x: any) => x.id === quote.id).reply_to.deleted, true);
    const s = await json(await get(as(raw, u), `/api/chats/store/sync?after=${new Date(Date.now() - 60_000).toISOString()}`));
    assert.ok(s.messages.some((x: any) => x.id === m.id && x.deleted), `${u.id} is told it was unsent`);
    assert.ok(!JSON.stringify(s).includes('4471'), `${u.id} still reads it in /sync`);
  }
  assert.equal((await json(await get(as(raw, ALI), '/api/merchant/inbox?q=4471'))).threads.length, 0, 'the search finds it no more');

  // …and as the LAST line, which every preview shows.
  raw.prepare('DELETE FROM chat_messages WHERE id = ?').run(quote.id);
  for (const u of [SARA, ALI]) {
    const r = (await json(await get(as(raw, u), '/api/chats'))).chats.find((x: any) => x.id === 'store');
    assert.deepEqual([r.last_message, r.last_kind], ['', 'deleted']);
  }
  raw.exec("UPDATE chat_participants SET last_read_at = NULL WHERE chat_id = 'store' AND user_id = 'ali'");
  const inbox = (await json(await get(as(raw, ALI), '/api/merchant/inbox'))).threads[0];
  assert.deepEqual([inbox.last_message, inbox.last_kind, inbox.unread], ['', 'deleted', 0]);
  // The row keeps what a dispute may need.
  assert.equal(row<{ body: string }>(raw, 'SELECT body FROM chat_messages WHERE id = ?', m.id)!.body, SECRET);
});

test("the support desk's list does not show an unsent line and does not count it as waiting", async () => {
  const raw = seed();
  const m = await say(raw, SARA, 'shop', { body: SECRET });
  const mine = async () => (await json(await get(as(raw, STAFF), '/api/admin/chats'))).chats.find((x: any) => JSON.stringify(x).includes('"shop"'));
  assert.equal((await mine()).unread, 1);
  await del(as(raw, SARA), `/api/chats/shop/messages/${m.id}`);
  const after = await mine();
  assert.deepEqual([after.last_message.kind, after.unread], ['deleted', 0]);
  assert.ok(!JSON.stringify(after).includes('4471'));
});

test("unsending: own line, inside the window, once or twice; never a card, never somebody else's", async () => {
  const raw = seed();
  const m = await say(raw, SARA, 'dm', { body: 'oops' });
  await refused(await del(as(raw, OMAR), `/api/chats/dm/messages/${m.id}`), 403);
  await refused(await del(as(raw, EVE), `/api/chats/dm/messages/${m.id}`), 403);
  await refused(await del(as(raw, SARA), `/api/chats/other/messages/${m.id}`), 404);
  age(raw, m.id, CHAT_UNSEND_WINDOW_MS + 1000);
  await refused(await del(as(raw, SARA), `/api/chats/dm/messages/${m.id}`), 409, 'UNSEND_WINDOW_CLOSED');
  assert.equal(count(raw, 'SELECT COUNT(*) n FROM chat_messages WHERE deleted_at IS NOT NULL'), 0);

  age(raw, m.id, CHAT_EDIT_WINDOW_MS - 10_000);
  assert.equal((await json(await del(as(raw, SARA), `/api/chats/dm/messages/${m.id}`))).message.deleted, true);
  const stamp = () => row<{ deleted_at: string }>(raw, 'SELECT deleted_at FROM chat_messages WHERE id = ?', m.id)!.deleted_at;
  const first = stamp();
  age(raw, m.id, CHAT_UNSEND_WINDOW_MS + 60_000);
  assert.equal((await json(await del(as(raw, SARA), `/api/chats/dm/messages/${m.id}`))).message.deleted, true, 'a repeat answers the same, even past the window');
  assert.equal(stamp(), first);
  await refused(await patch(as(raw, SARA), `/api/chats/dm/messages/${m.id}`, { body: 'back' }), 409, 'EDIT_WINDOW_CLOSED');

  raw.exec(`INSERT INTO chat_messages (id,chat_id,sender_id,body,card_type,card_ref,card_snapshot,created_at) VALUES ('card','store','ali','quote','quote','q','{}','${new Date().toISOString()}')`);
  await refused(await del(as(raw, ALI), '/api/chats/store/messages/card'), 400, 'MESSAGE_NOT_UNSENDABLE');
});

test('an unsent file opens for nobody in the thread, cannot be re-attached, and stays for staff on an order', async () => {
  const raw = seed();
  const file = async (u: StubUser, chat: string) => (await get(as(raw, u), `/files/chat/${chat}/attachments/a.webp`)).status;
  const pics: Record<string, string> = {};
  for (const chat of ['dm', 'ord']) {
    pics[chat] = (await say(raw, SARA, chat, { kind: 'image', fileKey: `chat/${chat}/attachments/a.webp` })).id;
    assert.equal(await file(SARA, chat), 200);
  }
  assert.equal(await file(OMAR, 'dm'), 200);
  for (const chat of ['dm', 'ord']) await del(as(raw, SARA), `/api/chats/${chat}/messages/${pics[chat]}`);
  assert.deepEqual([await file(SARA, 'dm'), await file(OMAR, 'dm'), await file(ALI, 'ord'), await file(SARA, 'ord')], [404, 404, 404, 404]);
  assert.equal(await file(EVE, 'dm'), 403, 'a stranger is told what a stranger was always told');
  assert.equal(await file(STAFF, 'dm'), 404, "staff may not read two people's direct messages");
  const looks = () => count(raw, "SELECT COUNT(*) n FROM audit_log WHERE actor_id = 'staff'");
  const before = looks();
  assert.equal(await file(STAFF, 'ord'), 200, 'the evidence of a store order');
  assert.ok(looks() > before, 'and the look is recorded');

  // THE ATTACK: the other side kept the address and sends the same file as their own line.
  const n = count(raw, 'SELECT COUNT(*) n FROM chat_messages');
  const res = await post(as(raw, OMAR), '/api/chats/dm/messages', { kind: 'image', fileKey: 'chat/dm/attachments/a.webp' });
  assert.equal(res.status, 400, await res.text());
  assert.equal(count(raw, 'SELECT COUNT(*) n FROM chat_messages'), n);
  assert.equal(await file(OMAR, 'dm'), 404);
});

test("staff reading a store order's thread see an unsent line's words, marked, and may change nothing", async () => {
  const raw = seed();
  const m = await say(raw, SARA, 'ord', { body: SECRET });
  await del(as(raw, SARA), `/api/chats/ord/messages/${m.id}`);
  const t = await thread(raw, STAFF, 'ord');
  assert.deepEqual([t.messages[0].deleted, t.messages[0].body], [true, SECRET]);
  assert.deepEqual(t.messages[0].can, NOTHING);
  const live = await say(raw, SARA, 'ord', { body: 'hi' });
  const a = as(raw, STAFF);
  await refused(await patch(a, `/api/chats/ord/messages/${live.id}`, { body: 'x' }), 403);
  await refused(await del(a, `/api/chats/ord/messages/${live.id}`), 403);
  await refused(await put(a, `/api/chats/ord/messages/${live.id}/reaction`, { emoji: CHAT_REACTIONS[0] }), 403);
  await refused(await post(a, '/api/chats/ord/read', { up_to: new Date().toISOString() }), 403);
  // An admin an old thread still lists as a member is read-only all the same.
  raw.exec("INSERT INTO chat_participants (chat_id,user_id) VALUES ('ord','staff')");
  await refused(await put(a, `/api/chats/ord/messages/${live.id}/reaction`, { emoji: CHAT_REACTIONS[0] }), 403);
  assert.deepEqual((await line(raw, STAFF, 'ord', live.id)).can, NOTHING);
  assert.equal(count(raw, 'SELECT COUNT(*) n FROM chat_reactions'), 0);
});

test('editing a line before unsending it hides nothing from staff, and tells nobody else there is more', async () => {
  const raw = seed();
  const since = encodeURIComponent(new Date(Date.now() - 1000).toISOString());
  const m = await say(raw, ALI, 'ord', { body: SECRET });
  const said: unknown[] = [];
  for (const body of ['pay me 4471 outside', '.']) {
    const r = await json(await patch(as(raw, ALI), `/api/chats/ord/messages/${m.id}`, { body }));
    assert.equal(r.message.body, body);
    said.push(r);
  }
  const staff = async () => [(await line(raw, STAFF, 'ord', m.id)), (await json(await get(as(raw, STAFF), `/api/chats/ord/sync?after=${since}`))).messages.find((x: any) => x.id === m.id)];
  for (const x of await staff()) {
    assert.deepEqual([x.body, x.edited, x.deleted], ['.', true, false]);
    assert.deepEqual(x.earlier_texts.map((e: any) => e.body), [SECRET, 'pay me 4471 outside'], 'oldest first');
  }
  said.push(await json(await del(as(raw, ALI), `/api/chats/ord/messages/${m.id}`)));
  for (const x of await staff()) {
    assert.deepEqual([x.body, x.edited, x.deleted], ['.', true, true]);
    assert.deepEqual(Object.keys(x.earlier_texts[0]), ['body', 'replaced_at']);
    assert.ok(x.earlier_texts[0].replaced_at <= x.earlier_texts[1].replaced_at);
  }
  assert.deepEqual((await say(raw, SARA, 'ord', { body: 'never edited' }) && (await thread(raw, STAFF, 'ord')).messages.at(-1)).earlier_texts, []);

  // Both sides, through every read they have, and staff in a list or a search.
  for (const u of [SARA, ALI]) said.push(await thread(raw, u, 'ord', '?peek=1'), await json(await get(as(raw, u), `/api/chats/ord/sync?after=${since}`)), await json(await get(as(raw, u), '/api/chats')));
  said.push(await json(await get(as(raw, ALI), '/api/merchant/inbox')));
  const found = await json(await get(as(raw, ALI), '/api/merchant/inbox?q=4471'));
  assert.deepEqual(found.threads, []);
  assert.ok(!/door code|earlier/.test(JSON.stringify(said)), JSON.stringify(said));
  assert.equal((await line(raw, SARA, 'ord', m.id)).edited, false);
});

test('only an edit that happened keeps a text, and the text goes with its line', async () => {
  const raw = seed();
  const kept = () => count(raw, 'SELECT COUNT(*) n FROM chat_message_edits');
  const m = await say(raw, SARA, 'dm', { body: 'one' });
  const edit = (body: string) => patch(as(raw, SARA), `/api/chats/dm/messages/${m.id}`, { body });
  await edit('one');
  assert.equal(kept(), 0, 'the same words again');
  await refused(await patch(as(raw, OMAR), `/api/chats/dm/messages/${m.id}`, { body: 'two' }), 403);
  raw.exec("CREATE TRIGGER stop BEFORE UPDATE OF body ON chat_messages BEGIN SELECT RAISE(ABORT, 'no'); END");
  assert.ok((await edit('two')).status >= 500);
  assert.equal(kept(), 0, 'the edit failed');
  raw.exec('DROP TRIGGER stop');
  await edit('two');
  assert.equal(kept(), 1);
  // An unsend that lands between the check and the write.
  const db = asD1(raw);
  const batch = db.batch.bind(db);
  let trips = 0;
  db.batch = (async (s: D1PreparedStatement[]) => {
    if (++trips === 2) raw.prepare("UPDATE chat_messages SET deleted_at = '2026-12-09T00:00:00.000Z' WHERE id = ?").run(m.id);
    return batch(s);
  }) as typeof db.batch;
  await refused(await patch(stubApp(db, SARA, mount, { publishV2: false }), `/api/chats/dm/messages/${m.id}`, { body: 'three' }), 409, 'EDIT_WINDOW_CLOSED');
  assert.equal(kept(), 1);

  raw.exec('PRAGMA foreign_keys = ON');
  const n = await say(raw, SARA, 'dm', { body: 'four' });
  await patch(as(raw, SARA), `/api/chats/dm/messages/${n.id}`, { body: 'five' });
  assert.equal(kept(), 2);
  raw.prepare('DELETE FROM chat_messages WHERE id = ?').run(n.id);
  assert.equal(kept(), 1, 'with its message');
  raw.exec("DELETE FROM chats WHERE id = 'dm'");
  assert.equal(kept(), 0, 'with its thread');
});

// ------------------------------------------------------------ reactions

test('one reaction per person per line, from the list; null takes it back', async () => {
  const raw = seed();
  const m = await say(raw, SARA, 'dm', { body: 'done!' });
  const react = async (u: StubUser, emoji: unknown) => {
    const b = await json(await put(as(raw, u), `/api/chats/dm/messages/${m.id}/reaction`, { emoji }));
    return [...(b.message?.reactions ?? [b])].sort((x: any, y: any) => CHAT_REACTIONS.indexOf(x.emoji) - CHAT_REACTIONS.indexOf(y.emoji));
  };
  const [up, heart] = CHAT_REACTIONS;
  assert.deepEqual(await react(OMAR, heart), [{ emoji: heart, count: 1, mine: true }]);
  assert.deepEqual(await react(SARA, heart), [{ emoji: heart, count: 2, mine: true }]);
  assert.deepEqual(await react(OMAR, up), [{ emoji: up, count: 1, mine: true }, { emoji: heart, count: 1, mine: false }]);
  assert.deepEqual(await react(OMAR, null), [{ emoji: heart, count: 1, mine: false }]);
  assert.deepEqual((await line(raw, SARA, 'dm', m.id)).reactions, [{ emoji: heart, count: 1, mine: true }]);

  for (const emoji of ['🔥', '', 'x', 5, '<b>']) {
    await refused(await put(as(raw, OMAR), `/api/chats/dm/messages/${m.id}/reaction`, { emoji }), 400, 'REACTION_INVALID');
  }
  await refused(await put(as(raw, EVE), `/api/chats/dm/messages/${m.id}/reaction`, { emoji: up }), 403);
  await refused(await put(as(raw, EVE), `/api/chats/other/messages/${m.id}/reaction`, { emoji: up }), 404);
  systemLine(raw);
  await refused(await put(as(raw, SARA), '/api/chats/store/messages/sys/reaction', { emoji: up }), 400, 'MESSAGE_NOT_REACTABLE');
  assert.equal(count(raw, 'SELECT COUNT(*) n FROM chat_reactions'), 1);
  await del(as(raw, SARA), `/api/chats/dm/messages/${m.id}`);
  await refused(await put(as(raw, OMAR), `/api/chats/dm/messages/${m.id}/reaction`, { emoji: up }), 400, 'MESSAGE_NOT_REACTABLE');
});

test('a block closes every new door of a direct message, and the thread still reads', async () => {
  const raw = seed();
  const mine = await say(raw, OMAR, 'dm', { body: 'mine' });
  const theirs = await say(raw, SARA, 'dm', { body: 'theirs' });
  raw.exec("INSERT INTO user_blocks (user_id,blocked_id) VALUES ('sara','omar')");
  const a = as(raw, OMAR);
  await refused(await patch(a, `/api/chats/dm/messages/${mine.id}`, { body: 'x' }), 403);
  await refused(await del(a, `/api/chats/dm/messages/${mine.id}`), 403);
  await refused(await put(a, `/api/chats/dm/messages/${theirs.id}/reaction`, { emoji: CHAT_REACTIONS[0] }), 403);
  await refused(await post(a, '/api/chats/dm/messages', { body: 'x', reply_to: theirs.id }), 403);
  assert.deepEqual((await line(raw, OMAR, 'dm', mine.id)).can, NOTHING);
  assert.equal(count(raw, "SELECT COUNT(*) n FROM chat_messages WHERE body = 'x' OR changed_at IS NOT NULL"), 0);
  assert.equal(count(raw, 'SELECT COUNT(*) n FROM chat_reactions'), 0);
});

// ------------------------------------------------------------ reading

test('across a block neither side learns when the other reads; an order thread is not a direct message', async () => {
  const raw = seed();
  const seen = async (u: StubUser, chat: string) => {
    const page = await thread(raw, u, chat, '?peek=1');
    const sync = await json(await get(as(raw, u), `/api/chats/${chat}/sync?after=${encodeURIComponent(page.cursor)}`));
    const row = (await json(await get(as(raw, u), '/api/chats'))).chats.find((x: any) => x.id === chat);
    return [page.read_state.others_read_at !== null, sync.read_state.others_read_at !== null, row?.last_read];
  };
  for (const chat of ['dm', 'ord']) await say(raw, SARA, chat, { body: 'hi' });
  raw.exec("INSERT INTO user_blocks (user_id, blocked_id) VALUES ('omar','sara'),('ali','sara')");
  await thread(raw, OMAR, 'dm');
  await thread(raw, ALI, 'ord');
  assert.deepEqual(await seen(SARA, 'dm'), [false, false, false], 'the one who was blocked');
  assert.deepEqual((await seen(OMAR, 'dm')).slice(0, 2), [false, false], 'the one who blocked');
  assert.deepEqual(await seen(SARA, 'ord'), [true, true, true], "an order's thread is the order's business");
  raw.exec('DELETE FROM user_blocks');
  assert.deepEqual(await seen(SARA, 'dm'), [true, true, true]);
});

test('reading: peek leaves no mark, /read goes forward only and never past now', async () => {
  const raw = seed();
  const mark = () => row<{ at: string | null }>(raw, "SELECT last_read_at AS at FROM chat_participants WHERE chat_id = 'dm' AND user_id = 'omar'")!.at;
  const m = await say(raw, SARA, 'dm', { body: 'one' });
  const peek = await thread(raw, OMAR, 'dm', '?peek=1');
  assert.deepEqual([mark(), peek.unread_before], [null, null]);

  const read = (u: StubUser, up_to: unknown) => post(as(raw, u), '/api/chats/dm/read', { up_to });
  assert.equal((await json(await read(OMAR, m.created_at))).read_at, m.created_at);
  assert.equal((await thread(raw, SARA, 'dm', '?peek=1')).read_state.others_read_at, m.created_at, 'the writer sees it was read');
  await read(OMAR, '2020-01-01T00:00:00.000Z');
  assert.equal(mark(), m.created_at, 'never backwards');
  await read(OMAR, '2999-01-01T00:00:00.000Z');
  assert.ok(mark()! <= new Date().toISOString(), 'never past now');
  for (const bad of [undefined, 'soon', null]) await refused(await read(OMAR, bad), 400, 'INVALID_READ_TIME');
  await refused(await read(EVE, m.created_at), 403);

  const before = mark();
  const opened = await thread(raw, OMAR, 'dm');
  assert.equal(opened.unread_before, before, 'where the divider goes: the mark BEFORE this read moved it');
  assert.ok(mark()! >= before!);
  // Two clocks: a mark a moment ahead of the database's is not pulled back by opening the thread.
  const ahead = new Date(Date.now() + 60_000).toISOString();
  raw.prepare("UPDATE chat_participants SET last_read_at = ? WHERE chat_id = 'dm' AND user_id = 'omar'").run(ahead);
  await thread(raw, OMAR, 'dm');
  assert.equal(mark(), ahead);
  // …and a line stamped a moment ahead of the database's clock is read by opening the thread, not left unread.
  const newest = new Date(Date.now() + 120_000).toISOString();
  raw.prepare("UPDATE chat_messages SET created_at = ? WHERE id = ?").run(newest, m.id);
  await thread(raw, OMAR, 'dm');
  assert.equal(mark(), newest);
});

test('/sync answers new and changed lines, the read mark and «typing», and marks nothing read', async () => {
  const raw = seed();
  const old = await say(raw, SARA, 'dm', { body: 'old' });
  const quiet = await say(raw, SARA, 'dm', { body: 'quiet' });
  for (const id of [old.id, quiet.id]) age(raw, id, 30_000);
  const { cursor } = await thread(raw, OMAR, 'dm', '?peek=1');
  const sync = async (u: StubUser, after: string) => json(await get(as(raw, u), `/api/chats/dm/sync?after=${encodeURIComponent(after)}`));
  assert.deepEqual((await sync(OMAR, cursor)).messages, []);

  await patch(as(raw, SARA), `/api/chats/dm/messages/${old.id}`, { body: 'new words' });
  const fresh = await say(raw, SARA, 'dm', { body: 'fresh' });
  await post(as(raw, SARA), '/api/chats/dm/typing', { typing: true });
  const s = await sync(OMAR, cursor);
  assert.deepEqual(s.messages.map((m: any) => [m.id, m.body]), [[old.id, 'new words'], [fresh.id, 'fresh']]);
  assert.equal(s.typing.typing, true);
  assert.equal(s.reset, false);
  assert.ok(s.cursor >= cursor);
  assert.equal((await sync(SARA, cursor)).typing.typing, false, 'nobody is told of their own typing');
  assert.equal(row<{ at: string | null }>(raw, "SELECT last_read_at AS at FROM chat_participants WHERE chat_id='dm' AND user_id='omar'")!.at, null);

  for (const after of ['', 'garbage']) assert.deepEqual(((r) => [r.reset, r.messages])(await sync(OMAR, after)), [true, []]);
  await refused(await get(as(raw, EVE), `/api/chats/dm/sync?after=${cursor}`), 403);
  await refused(await get(as(raw, STAFF), `/api/chats/dm/sync?after=${cursor}`), 403);
});

test('/sync brings the replies whose quote was edited or unsent, from this thread only, by index', async () => {
  const raw = seed();
  const q = await say(raw, SARA, 'dm', { body: SECRET });
  const plain = await say(raw, SARA, 'dm', { body: 'not quoted' });
  const reply = await say(raw, OMAR, 'dm', { body: 'ok', reply_to: q.id });
  const other = await say(raw, OMAR, 'dm', { body: 'fine', reply_to: plain.id });
  // Elsewhere, a line that names the same id: never looked at.
  raw.prepare("INSERT INTO chat_messages (id,chat_id,sender_id,body,reply_to_id) VALUES ('else','other','eve','x',?)").run(q.id);
  const past = () => raw.prepare('UPDATE chat_messages SET created_at = ?').run(new Date(Date.now() - 30_000).toISOString());
  past();
  const sync = async () => (await json(await get(as(raw, OMAR), `/api/chats/dm/sync?after=${new Date().toISOString()}`))).messages as Array<Record<string, any>>;
  const ids = (l: Array<Record<string, any>>) => l.map((m) => m.id).sort();
  assert.deepEqual(await sync(), []);

  await patch(as(raw, SARA), `/api/chats/dm/messages/${q.id}`, { body: 'corrected' });
  let got = await sync();
  assert.deepEqual(ids(got), ids([q, reply]));
  assert.equal(got.find((m) => m.id === reply.id)!.reply_to.body, 'corrected');

  await del(as(raw, SARA), `/api/chats/dm/messages/${q.id}`);
  got = await sync();
  assert.deepEqual(got.find((m) => m.id === reply.id)!.reply_to, { ...reply.reply_to, kind: 'text', body: '', deleted: true });

  // A reaction changes no words, so no quotes: only the line itself comes back.
  await put(as(raw, SARA), `/api/chats/dm/messages/${plain.id}/reaction`, { emoji: CHAT_REACTIONS[0] });
  assert.ok(!ids(await sync()).includes(other.id));

  const plan = raw.prepare("EXPLAIN QUERY PLAN SELECT r.id FROM chat_messages r WHERE r.chat_id = 'dm' AND r.reply_to_id IS NOT NULL AND r.reply_to_id IN (SELECT q.id FROM chat_messages q WHERE q.chat_id = 'dm' AND q.changed_at IS NOT NULL AND q.changed_at > 'a')").all() as Array<{ detail: string }>;
  assert.ok(plan.some((p) => p.detail.includes('idx_chat_messages_reply')), JSON.stringify(plan));
  assert.ok(!plan.some((p) => /^SCAN (r|q)\b/.test(p.detail)), JSON.stringify(plan));
});

test('a line unsent while its answer is being sent is quoted as unsent', async () => {
  const raw = seed();
  const q = await say(raw, SARA, 'dm', { body: SECRET });
  const db = asD1(raw);
  const batch = db.batch.bind(db);
  let trips = 0;
  // Between the check of the send and its write.
  db.batch = (async (s: D1PreparedStatement[]) => {
    if (++trips === 2) raw.prepare("UPDATE chat_messages SET deleted_at = '2026-12-09T00:00:00.000Z', changed_at = '2026-12-09T00:00:00.000Z' WHERE id = ?").run(q.id);
    return batch(s);
  }) as typeof db.batch;
  const res = await post(stubApp(db, OMAR, mount, { publishV2: false }), '/api/chats/dm/messages', { body: 'ok', reply_to: q.id });
  const b = await json(res);
  assert.equal(res.status, 200, JSON.stringify(b));
  assert.deepEqual([b.message.reply_to.deleted, b.message.reply_to.body], [true, '']);
});

test('/sync finds a line stored up to five seconds before the cursor, and says «read again» past a hundred', async () => {
  const raw = seed();
  const cursor = new Date().toISOString();
  const ins = raw.prepare("INSERT INTO chat_messages (id,chat_id,sender_id,body,created_at) VALUES (?,'dm','sara','x',?)");
  ins.run('late', new Date(Date.now() - 4000).toISOString());
  const ask = async () => json(await get(as(raw, OMAR), `/api/chats/dm/sync?after=${cursor}`));
  assert.deepEqual((await ask()).messages.map((m: any) => m.id), ['late']);
  for (let i = 0; i < 99; i++) ins.run(`b${i}`, new Date().toISOString());
  assert.deepEqual(((r) => [r.reset, r.messages.length])(await ask()), [false, 100]);
  ins.run('b99', new Date().toISOString());
  assert.deepEqual(((r) => [r.reset, r.messages.length])(await ask()), [true, 0]);
});

test("staff /sync on a store order's thread is recorded like any other look; a card comes back every time", async () => {
  const raw = seed();
  raw.exec("INSERT INTO chat_messages (id,chat_id,sender_id,body,card_type,card_ref,card_snapshot,created_at) VALUES ('card','ord','ali','Vase','product','p_gone','{}','2026-01-01T00:00:00.000Z')");
  const s = await json(await get(as(raw, STAFF), `/api/chats/ord/sync?after=${new Date().toISOString()}`));
  assert.deepEqual(s.messages.map((m: any) => m.id), ['card']);
  assert.ok(s.messages[0].card.current, 'with its state now');
  assert.ok(count(raw, "SELECT COUNT(*) n FROM audit_log WHERE actor_id = 'staff'") > 0);
});

test('the list says what the last line is, whose it is and whether it was seen', async () => {
  const raw = seed();
  const at = async (u: StubUser, chat = 'dm') => (await json(await get(as(raw, u), '/api/chats'))).chats.find((x: any) => x.id === chat);
  assert.deepEqual(((r) => [r.last_kind, r.last_mine, r.last_read])(await at(SARA)), [null, false, false]);
  const m = await say(raw, SARA, 'dm', { kind: 'image', fileKey: 'chat/dm/attachments/a.webp' });
  assert.deepEqual(((r) => [r.last_kind, r.last_mine, r.last_read, r.unread])(await at(SARA)), ['image', true, false, 0]);
  assert.deepEqual(((r) => [r.last_kind, r.last_mine, r.last_read, r.unread])(await at(OMAR)), ['image', false, false, 1]);
  await post(as(raw, OMAR), '/api/chats/dm/read', { up_to: m.created_at });
  assert.equal((await at(SARA)).last_read, true);
  const keys = Object.keys(await at(SARA, 'store'));
  assert.ok(keys.includes('context_type'));
  assert.ok(!keys.some((k) => k.startsWith('lm_')), 'no working column leaves the server');
});

// ------------------------------------------------------------ speed and the older database

test('sending a line waits for the database twice, and reading a thread once', async () => {
  const raw = seed();
  const { db, counter } = countingD1(raw);
  const a = stubApp(db, SARA, mount, { publishV2: false, env: { BUCKET: bucket } });
  for (const client_id of ['client-speed-1', 'client-speed-2']) {
    counter.reset();
    assert.ok((await post(a, '/api/chats/dm/messages', { body: 'hi', client_id })).ok);
    const waves = counter.waves;
    await Promise.all(pending);
    assert.equal(waves, 2);
  }
  counter.reset();
  await get(a, '/api/chats/dm/messages');
  assert.equal(counter.waves, 1);
  counter.reset();
  await get(a, `/api/chats/dm/sync?after=${new Date().toISOString()}`);
  assert.equal(counter.waves, 1);
});

test('two lines at the same moment still ring the other side exactly once', async () => {
  const raw = seed();
  // D1 runs one batch after another; the double would nest two transactions.
  const db = asD1(raw);
  const batch = db.batch.bind(db);
  let tail: Promise<unknown> = Promise.resolve();
  db.batch = ((s: D1PreparedStatement[]) => (tail = tail.then(() => batch(s)))) as typeof db.batch;
  const a = stubApp(db, SARA, mount, { publishV2: false });
  const both = await Promise.all(['one', 'two'].map((body) => post(a, '/api/chats/store/messages', { body })));
  for (const r of both) assert.ok(r.ok, await r.text());
  await Promise.all(pending);
  assert.equal(count(raw, "SELECT COUNT(*) n FROM user_notifications WHERE user_id = 'ali'"), 1);
});

for (const [name, db] of [['0260', freshDb], ['no 0260', () => dbThrough('0250')]] as const) {
  test(`one ring per turn, whoever wrote before (${name})`, async () => {
    const raw = seed(db());
    const rings = async (who: string) => { await Promise.all(pending); return count(raw, `SELECT COUNT(*) n FROM user_notifications WHERE user_id = '${who}'`); };
    await say(raw, SARA, 'store', { body: 'one' });
    await say(raw, SARA, 'store', { body: 'two' });
    assert.equal(await rings('ali'), 1);
    await say(raw, ALI, 'store', { body: 'yes?' });
    assert.equal(await rings('sara'), 1);
    await say(raw, SARA, 'store', { body: 'three' });
    assert.equal(await rings('ali'), 2);
  });
}

test('unsend and write again rings the other side; doing it over and over does not', async () => {
  const raw = seed();
  const rings = async (who = 'ali') => { await Promise.all(pending); return count(raw, `SELECT COUNT(*) n FROM user_notifications WHERE user_id = '${who}'`); };
  const unsend = async (u: StubUser, id: string) => assert.equal((await del(as(raw, u), `/api/chats/store/messages/${id}`)).status, 200);
  await say(raw, ALI, 'store', { body: 'hello' });
  let mine = await say(raw, SARA, 'store', { body: 'typo' });
  assert.equal(await rings(), 1);
  await unsend(SARA, mine.id);
  mine = await say(raw, SARA, 'store', { body: 'the real question' });
  assert.equal(await rings(), 2, 'the only line they can read was announced');
  await say(raw, SARA, 'store', { body: 'and one more thing' });
  assert.equal(await rings(), 2, 'the same turn');

  for (const body of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) {
    for (const l of (await thread(raw, SARA, 'store', '?peek=1')).messages.filter((m: any) => m.mine && !m.deleted)) await unsend(SARA, l.id);
    mine = await say(raw, SARA, 'store', { body });
  }
  assert.equal(await rings(), 1 + REWRITE_RINGS_PER_HOUR, 'a limit of its own');

  // A real answer starts a new turn, limit or not, and also when its writer took it back.
  const answer = await say(raw, ALI, 'store', { body: 'what do you need?' });
  await unsend(ALI, answer.id);
  await say(raw, SARA, 'store', { body: 'a black one' });
  assert.equal(await rings(), 2 + REWRITE_RINGS_PER_HOUR);
});

test("the support desk is told of a customer's rewritten line, with the same limit", async () => {
  const raw = seed();
  const said: string[] = [];
  const log = console.log;
  const err = console.error;
  const warn = console.warn;
  // With no bot configured the announcement is logged instead of sent: one line for each.
  console.log = console.error = console.warn = (...a: unknown[]) => { const t = a.map(String).join(' '); if (t.includes('telegram_admin_routing_error')) said.push(t); };
  try {
    const round = async () => { const m = await say(raw, SARA, 'shop', { body: 'where is it' }); await Promise.all(pending); return m; };
    let m = await round();
    assert.equal(said.length, 1);
    for (let i = 0; i < 6; i++) {
      assert.equal((await del(as(raw, SARA), `/api/chats/shop/messages/${m.id}`)).status, 200);
      m = await round();
    }
    assert.equal(said.length, 1 + REWRITE_RINGS_PER_HOUR);
  } finally {
    Object.assign(console, { log, error: err, warn });
  }
});

test('a database without 0260: a picture with a size, sent twice under one client id, is one line', async () => {
  const raw = seed(dbThrough('0250'));
  const pic = { kind: 'image', fileKey: 'chat/dm/attachments/a.webp', media_w: 10, media_h: 10, client_id: 'client-old-pic' };
  const first = await say(raw, SARA, 'dm', pic);
  assert.equal(first.client_id, 'client-old-pic');
  assert.equal((await say(raw, SARA, 'dm', pic)).id, first.id);
  assert.equal(count(raw, 'SELECT COUNT(*) n FROM chat_messages'), 1);
});

test('a database without 0260 reads, lists, sends and syncs; the new doors say 409', async () => {
  const raw = seed(dbThrough('0250'));
  const m = await say(raw, SARA, 'dm', { body: 'hello', client_id: 'client-old-1' });
  assert.deepEqual(m.can, NOTHING);
  assert.equal((await say(raw, SARA, 'dm', { body: 'hello', client_id: 'client-old-1' })).id, m.id);
  await say(raw, SARA, 'dm', { kind: 'image', fileKey: 'chat/dm/attachments/a.webp', media_w: 10, media_h: 10 });
  assert.equal((await get(as(raw, OMAR), '/files/chat/dm/attachments/a.webp')).status, 200);
  assert.equal((await thread(raw, OMAR, 'dm')).messages.length, 2);
  assert.equal((await json(await get(as(raw, OMAR), `/api/chats/dm/sync?after=${new Date(Date.now() - 1000).toISOString()}`))).messages.length, 2);
  assert.equal((await json(await get(as(raw, OMAR), '/api/chats'))).chats.find((x: any) => x.id === 'dm').last_kind, 'image');
  assert.equal((await post(as(raw, OMAR), '/api/chats/dm/read', { up_to: m.created_at })).status, 200);
  assert.equal((await get(as(raw, ALI), '/api/merchant/inbox?q=hello')).status, 200);
  assert.equal((await get(as(raw, STAFF), '/api/admin/chats')).status, 200);

  const off = 'CHAT_FEATURE_UNAVAILABLE';
  await refused(await post(as(raw, OMAR), '/api/chats/dm/messages', { body: 'x', reply_to: m.id }), 409, off);
  await refused(await patch(as(raw, SARA), `/api/chats/dm/messages/${m.id}`, { body: 'x' }), 409, off);
  await refused(await del(as(raw, SARA), `/api/chats/dm/messages/${m.id}`), 409, off);
  await refused(await put(as(raw, OMAR), `/api/chats/dm/messages/${m.id}/reaction`, { emoji: CHAT_REACTIONS[0] }), 409, off);
  await refused(await patch(as(raw, EVE), `/api/chats/dm/messages/${m.id}`, { body: 'x' }), 403);
});
