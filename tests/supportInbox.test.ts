/**
 * THE SUPPORT INBOX'S SERVER HALF (admin redesign, 2026-12-14).
 *
 *   · one ticket list that answers «Waiting», «Mine», «All open», «Closed»,
 *     a search (name, phone, order id, any line) and pages — while the old
 *     console's `?state=` reads exactly as before;
 *   · assignment on the column 0010 made and nothing wrote, only to a person
 *     on the team, audited;
 *   · the customer beside the thread (latest shop orders, other tickets);
 *   · the order-thread inbox's search, pages and waiting time;
 *   · «مسودة Claude»: the owner's switch, the Sorani switch, the budget, and a
 *     draft that is only ever handed back.
 *
 * Run: TZ=UTC node --import tsx --test tests/supportInbox.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asD1, count, failingD1, freshDb, get, json, patch, post, stubApp, type FailingD1, type StubUser } from './fixtures/app';
import { supportRoutes } from '../worker/routes/support';
import { adminChatRoutes } from '../worker/routes/adminChats';
import { chatRoutes } from '../worker/routes/chats';
import { ASSIST_AI_SETTING_KEY } from '../worker/lib/assist/ai/settings';
import { supportAiTransport } from '../worker/lib/assist/ai/claude';
import { draftLangOf, draftTranscript } from '../worker/lib/assist/ai/staffDraft';
import { readFileSync } from 'node:fs';
import { waitTone, waitWords } from '../src/components/adminSupport/waitTime';
import { readDeskAddress } from '../src/components/adminSupport/supportNav';
import { adminDate, adminShortDate } from '../src/components/adminKit/dates';
import { dayOf } from '../src/components/adminSupport/CustomerContext';
import { CONSOLE_STRINGS } from '../src/components/adminSupport/strings';

const BOSS: StubUser = { id: 'boss', role: 'admin', email: 'boss@x.co' };
const ZAID: StubUser = { id: 'boss2', role: 'admin', email: 'boss2@x.co' };
const SARA: StubUser = { id: 'buyer', role: 'customer', email: 'b@x.co' };
const KEY = 'test-worker-secret-key-0000000000-ABCDEFGHIJ-xx';

function world(opts: { failing?: boolean } = {}) {
  const raw = freshDb();
  raw.exec(`
    INSERT INTO users (id,name,email,password_hash,role,phone_e164) VALUES
      ('boss','Ali','boss@x.co','h','admin',NULL),
      ('boss2','Zaid','boss2@x.co','h','admin',NULL),
      ('buyer','Sara Hamid','b@x.co','h','customer','+9647830001122'),
      ('other','Omar','o@x.co','h','customer','+9647701234567');
  `);
  const order = (id: string, user: string, merchant: string | null, at: string) =>
    raw
      .prepare(
        `INSERT INTO orders (id,user_id,status,address_snapshot,delivery_method_id,delivery_method_snapshot,payment_method_id,
                             subtotal_iqd,shipping_iqd,exchange_rate,total_iqd,due_on_delivery_iqd,merchant_id,created_at)
         VALUES (?,?, 'pending','{}','standard','{}','cash',1000,0,1400,1000,1000,?,?)`
      )
      .run(id, user, merchant, at);
  order('ORD-A', 'buyer', null, '2026-12-01T10:00:00.000Z');
  order('ORD-B', 'buyer', null, '2026-12-02T10:00:00.000Z');
  order('ORD-O', 'other', null, '2026-12-03T10:00:00.000Z');
  raw.exec(`
    INSERT INTO support_tickets (id,user_id,subject,state,priority,order_id,created_at,last_customer_msg_at) VALUES
      ('t_old','buyer','Nozzle clog','waiting_staff',0,'ORD-A','2026-12-01T00:00:00.000Z','2026-12-10T09:00:00.000Z'),
      ('t_new','other','Where is my order','open',0,'ORD-O','2026-12-09T00:00:00.000Z','2026-12-09T00:00:00.000Z'),
      ('t_pro','other','Bed noise','open',1,NULL,'2026-12-11T00:00:00.000Z','2026-12-11T00:00:00.000Z'),
      ('t_cust','buyer','Thanks','waiting_customer',0,NULL,'2026-12-05T00:00:00.000Z','2026-12-05T00:00:00.000Z'),
      ('t_done','buyer','Old question','resolved',0,NULL,'2026-11-01T00:00:00.000Z','2026-11-01T00:00:00.000Z');
    INSERT INTO support_ticket_messages (id,ticket_id,sender_id,is_staff,body,created_at) VALUES
      ('m1','t_old','buyer',0,'The nozzle is clogged after the filament swap','2026-12-01T00:00:00.000Z'),
      ('m2','t_old','boss',1,'Try a cold pull','2026-12-02T00:00:00.000Z'),
      ('m3','t_old','buyer',0,'Still clogged, serial QX77','2026-12-10T09:00:00.000Z'),
      ('m4','t_new','other',0,'Where is ORD-O?','2026-12-09T00:00:00.000Z');
  `);
  const env = { ANTHROPIC_API_KEY: KEY };
  // `failing`: the real adapter with a hook before each batch (a colleague writing at the same moment).
  const hooked = opts.failing ? failingD1(raw) : null;
  const failing: FailingD1 | null = hooked?.failing ?? null;
  const db = hooked?.db ?? asD1(raw);
  const app = (user: StubUser | null) =>
    stubApp(
      db,
      user,
      (a) => {
        a.route('/api/support', supportRoutes);
        a.route('/api/admin/chats', adminChatRoutes);
        a.route('/api/chats', chatRoutes);
      },
      { env }
    );
  return { raw, app, failing };
}

const ids = async (res: Response) => ((await json(res)).tickets as Array<{ id: string }>).map((t) => t.id);

// ------------------------------------------------------------- the ticket list

test('LIST — no new parameter reads as the old console did: unresolved, PRO first, then oldest', async () => {
  const w = world();
  assert.deepEqual(await ids(await get(w.app(BOSS), '/api/support/admin/tickets')), ['t_pro', 't_old', 't_cust', 't_new']);
  assert.deepEqual(await ids(await get(w.app(BOSS), '/api/support/admin/tickets?state=resolved')), ['t_done']);
  assert.equal((await ids(await get(w.app(BOSS), '/api/support/admin/tickets?state=all'))).length, 5);
  assert.equal((await get(w.app(SARA), '/api/support/admin/tickets')).status, 403);
});

test('LIST — «Waiting» is the ball on the desk, longest-waiting customer line first (PRO still first)', async () => {
  const w = world();
  const res = await json(await get(w.app(BOSS), '/api/support/admin/tickets?state=waiting&sort=waiting'));
  assert.deepEqual(res.tickets.map((t: { id: string }) => t.id), ['t_pro', 't_new', 't_old'], 't_old was opened first but its customer wrote last');
  const row = res.tickets.find((t: { id: string }) => t.id === 't_old');
  assert.equal(row.customer_name, 'Sara Hamid');
  assert.deepEqual(row.last_line, { body: 'Still clogged, serial QX77', kind: 'text', is_staff: false });
  assert.equal(row.assigned_name, null);
  assert.equal(res.has_more, false);
  assert.deepEqual(res.counts, { waiting: 3, mine: 0, open: 4 });
  assert.deepEqual(await ids(await get(w.app(BOSS), '/api/support/admin/tickets?state=all&source=manual')), []);
  assert.equal((await ids(await get(w.app(BOSS), '/api/support/admin/tickets?state=all&source=assistant'))).length, 5);
});

test('LIST — «Closed» reads the last changed first (sort=recent)', async () => {
  const w = world();
  w.raw.exec(`INSERT INTO support_tickets (id,user_id,subject,state,priority,created_at,updated_at) VALUES ('t_done2','other','Fan noise','resolved',1,'2026-10-01T00:00:00.000Z','2026-12-12T00:00:00.000Z')`);
  w.raw.exec(`UPDATE support_tickets SET updated_at = '2026-11-02T00:00:00.000Z' WHERE id = 't_done'`);
  assert.deepEqual(await ids(await get(w.app(BOSS), '/api/support/admin/tickets?state=resolved&sort=recent')), ['t_done2', 't_done'], 'PRO does not jump the closed list');
});

test('LIST — search by name, phone (07… as typed), order id, ticket id and any line of the thread', async () => {
  const w = world();
  const q = async (term: string) => (await ids(await get(w.app(BOSS), `/api/support/admin/tickets?state=all&q=${encodeURIComponent(term)}`))).sort();
  assert.deepEqual(await q('sara'), ['t_cust', 't_done', 't_old']);
  assert.deepEqual(await q('07830001122'), ['t_cust', 't_done', 't_old']);
  assert.deepEqual(await q('ORD-O'), ['t_new']);
  assert.deepEqual(await q('t_pro'), ['t_pro']);
  assert.deepEqual(await q('QX77'), ['t_old'], 'a line of the thread');
  assert.deepEqual(await q('100%_'), [], 'wildcards are text');
});

test('LIST — pages: limit + offset with has_more, and one customer’s tickets for the context panel', async () => {
  const w = world();
  const first = await json(await get(w.app(BOSS), '/api/support/admin/tickets?state=all&limit=2'));
  assert.equal(first.tickets.length, 2);
  assert.equal(first.has_more, true);
  const rest = await json(await get(w.app(BOSS), '/api/support/admin/tickets?state=all&limit=2&offset=4'));
  assert.equal(rest.tickets.length, 1);
  assert.equal(rest.has_more, false);
  assert.deepEqual((await ids(await get(w.app(BOSS), '/api/support/admin/tickets?state=all&user_id=other'))).sort(), ['t_new', 't_pro']);
});

// ------------------------------------------------------------- assignment

test('ASSIGN — to me, to a colleague, never to a customer; «Mine» and «unassigned» follow; every change audited', async () => {
  const w = world();
  const boss = w.app(BOSS);
  let res = await patch(boss, '/api/support/admin/tickets/t_old', { assigned_staff: 'me' });
  assert.equal(res.status, 200);
  const { updated_at: _at, ...took } = (await json(res)).ticket;
  assert.deepEqual(took, { id: 't_old', state: 'waiting_staff', assigned_staff: 'boss', assigned_name: 'Ali' });
  assert.equal(_at, (w.raw.prepare("SELECT updated_at FROM support_tickets WHERE id = 't_old'").get() as { updated_at: string }).updated_at, 'taking a ticket is not news for its age');
  assert.deepEqual(await ids(await get(boss, '/api/support/admin/tickets?assigned=me')), ['t_old']);
  assert.deepEqual(await ids(await get(w.app(ZAID), '/api/support/admin/tickets?assigned=me')), []);

  res = await patch(boss, '/api/support/admin/tickets/t_new', { assigned_staff: 'boss2' });
  assert.equal((await json(res)).ticket.assigned_name, 'Zaid');
  assert.deepEqual(await ids(await get(w.app(ZAID), '/api/support/admin/tickets?assigned=me')), ['t_new']);

  res = await patch(boss, '/api/support/admin/tickets/t_pro', { assigned_staff: 'buyer' });
  assert.equal(res.status, 400);
  assert.equal((await json(res)).code, 'ASSIGNEE_NOT_STAFF');

  assert.equal((await patch(boss, '/api/support/admin/tickets/t_new', { assigned_staff: null })).status, 200);
  assert.deepEqual((await ids(await get(boss, '/api/support/admin/tickets?assigned=none'))).sort(), ['t_cust', 't_new', 't_pro']);
  assert.equal(count(w.raw, "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'support.ticket.assign'"), 3);
  // The same holder again is not a change.
  await patch(boss, '/api/support/admin/tickets/t_old', { assigned_staff: 'me' });
  assert.equal(count(w.raw, "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'support.ticket.assign'"), 3);
});

test('ASSIGN — state and holder in one press; a body naming neither is refused as before; customers are refused', async () => {
  const w = world();
  const res = await patch(w.app(BOSS), '/api/support/admin/tickets/t_pro', { state: 'resolved', assigned_staff: 'me' });
  assert.equal(res.status, 200);
  const t = w.raw.prepare("SELECT state, assigned_staff, resolved_by FROM support_tickets WHERE id = 't_pro'").get() as Record<string, string>;
  assert.deepEqual({ ...t }, { state: 'resolved', assigned_staff: 'boss', resolved_by: 'boss' });
  assert.equal((await patch(w.app(BOSS), '/api/support/admin/tickets/t_pro', {})).status, 400);
  assert.equal((await patch(w.app(SARA), '/api/support/admin/tickets/t_pro', { assigned_staff: 'me' })).status, 403);
  assert.equal((await patch(w.app(BOSS), '/api/support/admin/tickets/nope', { assigned_staff: 'me' })).status, 404);
});

// ---------------------------------------------- the first staff reply takes it

const reply = (a: ReturnType<ReturnType<typeof world>['app']>, id: string, body: string, client_id?: string) =>
  post(a, `/api/support/admin/tickets/${id}/messages`, { body, ...(client_id ? { client_id } : {}) });
const holderOf = (w: ReturnType<typeof world>, id: string) =>
  (w.raw.prepare('SELECT assigned_staff FROM support_tickets WHERE id = ?').get(id) as { assigned_staff: string | null }).assigned_staff;
const assignAudits = (w: ReturnType<typeof world>) =>
  (w.raw.prepare("SELECT actor_id, target, detail FROM audit_log WHERE action = 'support.ticket.assign' ORDER BY rowid").all() as Array<Record<string, string>>).map(
    (r) => ({ actor: r.actor_id, target: r.target, ...JSON.parse(r.detail) })
  );

test('FIRST REPLY — a staff reply on a ticket nobody holds makes the sender its holder, audited like «خذ التذكرة»; «Mine» follows', async () => {
  const w = world();
  const boss = w.app(BOSS);
  const res = await reply(boss, 't_new', 'Your order left Baghdad today');
  assert.equal(res.status, 200);
  const out = await json(res);
  assert.equal(out.assigned_staff, 'boss');
  assert.equal(out.assigned_name, 'Ali');
  assert.equal(out.ticket_state, 'waiting_customer', 'the reply answers as before');
  assert.equal(out.message.body, 'Your order left Baghdad today');
  assert.equal(holderOf(w, 't_new'), 'boss');
  assert.deepEqual(assignAudits(w), [{ actor: 'boss', target: 't_new', from: null, to: 'boss', via: 'first_reply' }]);
  assert.equal(count(w.raw, "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'support.ticket.reply'"), 1, 'the reply is audited as before');
  const mine = await json(await get(boss, '/api/support/admin/tickets?assigned=me'));
  assert.deepEqual(mine.tickets.map((t: { id: string }) => t.id), ['t_new']);
  assert.equal(mine.counts.mine, 1);
  assert.equal(mine.tickets[0].assigned_name, 'Ali');

  // A second reply by the holder is not a new assignment.
  const again = await json(await reply(boss, 't_new', 'Tracking: 123'));
  assert.equal(again.assigned_staff, 'boss');
  assert.equal(assignAudits(w).length, 1);
});

test('FIRST REPLY — a ticket someone already holds is never moved by a colleague’s reply', async () => {
  const w = world();
  assert.equal((await patch(w.app(BOSS), '/api/support/admin/tickets/t_pro', { assigned_staff: 'me' })).status, 200);
  const out = await json(await reply(w.app(ZAID), 't_pro', 'I can help with the bed noise'));
  assert.equal(out.assigned_staff, 'boss', 'the answer names the real holder');
  assert.equal(out.assigned_name, 'Ali');
  assert.equal(holderOf(w, 't_pro'), 'boss');
  assert.equal(assignAudits(w).length, 1, 'only the manual assignment');
  // Released on purpose, then answered: the one who answers takes it.
  assert.equal((await patch(w.app(BOSS), '/api/support/admin/tickets/t_pro', { assigned_staff: null })).status, 200);
  assert.equal((await json(await reply(w.app(ZAID), 't_pro', 'Following up'))).assigned_staff, 'boss2');
  assert.equal(holderOf(w, 't_pro'), 'boss2');
});

test('FIRST REPLY — race-safe: the take is a conditional write in the reply’s own batch; a colleague who got there first keeps it', async () => {
  const w = world({ failing: true });
  const failing = w.failing!;
  let raced = false;
  // Zaid's take lands after Ali's request read the ticket as free, before Ali's batch runs.
  failing.beforeBatch = (stmts) => {
    if (raced || !stmts.some((s) => /INSERT INTO support_ticket_messages/.test(s.sql))) return;
    raced = true;
    w.raw.prepare("UPDATE support_tickets SET assigned_staff = 'boss2' WHERE id = 't_new'").run();
  };
  const out = await json(await reply(w.app(BOSS), 't_new', 'On it'));
  assert.equal(raced, true);
  assert.equal(out.assigned_staff, 'boss2');
  assert.equal(out.assigned_name, 'Zaid');
  assert.equal(holderOf(w, 't_new'), 'boss2', 'the first one stays');
  assert.equal(assignAudits(w).length, 0, 'nothing taken, nothing audited');
  // The write itself: line, state and the conditional take are ONE batch.
  const batch = failing.batches.find((b) => b.some((sql) => sql.startsWith('INSERT INTO support_ticket_messages')))!;
  assert.equal(batch.length, 3);
  assert.match(batch[2], /^UPDATE support_tickets SET assigned_staff = \? WHERE id = \? AND assigned_staff IS NULL/);
});

test('FIRST REPLY — a refused or repeated send takes nothing', async () => {
  const w = world({ failing: true });
  w.failing!.failWhen = (stmts) => stmts.some((s) => /INSERT INTO support_ticket_messages/.test(s.sql));
  assert.equal((await reply(w.app(BOSS), 't_new', 'lost')).status, 500);
  assert.equal(holderOf(w, 't_new'), null, 'the batch rolled back the take with the line');
  w.failing!.failWhen = null;
  const first = await json(await reply(w.app(BOSS), 't_new', 'hello', 'cid-first-1'));
  assert.equal(first.assigned_staff, 'boss');
  const replay = await json(await reply(w.app(BOSS), 't_new', 'hello', 'cid-first-1'));
  assert.equal(replay.replayed, true);
  assert.deepEqual([replay.assigned_staff, replay.assigned_name], ['boss', 'Ali'], 'a retry names the holder as the first answer did');
  await patch(w.app(BOSS), '/api/support/admin/tickets/t_new', { assigned_staff: null });
  const repeat = await reply(w.app(BOSS), 't_new', 'hello', 'cid-first-1');
  assert.equal(repeat.status, 200);
  assert.equal(holderOf(w, 't_new'), null, 'a retried send is answered and nothing else');
  assert.equal(assignAudits(w).filter((a) => a.via === 'first_reply').length, 1);
});

test('STAFF — the colleague picker lists the team by name, and only the team', async () => {
  const w = world();
  const res = await json(await get(w.app(BOSS), '/api/support/admin/staff'));
  assert.deepEqual(res.staff, [
    { id: 'boss', name: 'Ali', me: true },
    { id: 'boss2', name: 'Zaid', me: false },
  ]);
  assert.equal((await get(w.app(SARA), '/api/support/admin/staff')).status, 403);
});

test('CONTEXT — the customer’s latest shop orders (no money) and their other tickets', async () => {
  const w = world();
  const res = await json(await get(w.app(BOSS), '/api/support/admin/customers/buyer/recent'));
  assert.deepEqual(res.orders.map((o: { id: string }) => o.id), ['ORD-B', 'ORD-A']);
  assert.deepEqual(Object.keys(res.orders[0]).sort(), ['created_at', 'id', 'status']);
  assert.deepEqual(res.tickets.map((t: { id: string }) => t.id), ['t_cust', 't_old', 't_done']);
  assert.equal(res.orders_total, 2);
  assert.equal(res.tickets_total, 3);
  assert.equal((await get(w.app(SARA), '/api/support/admin/customers/buyer/recent')).status, 403);
});

// ------------------------------------------------------------- the order threads

test('MESSAGES — search by phone and by a line, pages, and when the customer last wrote', async () => {
  const w = world();
  const sara = w.app(SARA);
  const open = async (orderId: string) => (await json(await post(sara, '/api/chats/open', { orderId }))).chatId as string;
  const a = await open('ORD-A');
  const b = await open('ORD-B');
  assert.equal((await post(sara, `/api/chats/${a}/messages`, { kind: 'text', body: 'the spool arrived wet' })).status, 200);
  assert.equal((await post(sara, `/api/chats/${b}/messages`, { kind: 'text', body: 'thanks' })).status, 200);
  const boss = w.app(BOSS);
  const list = await json(await get(boss, '/api/admin/chats'));
  assert.equal(list.chats.length, 2);
  assert.equal(list.has_more, false);
  assert.ok(list.chats.every((c: { last_customer_at: string | null }) => typeof c.last_customer_at === 'string'));
  const q = async (term: string) => ((await json(await get(boss, `/api/admin/chats?q=${encodeURIComponent(term)}`))).chats as Array<{ id: string }>).map((c) => c.id);
  assert.deepEqual(await q('wet'), [a]);
  assert.equal((await q('07830001122')).length, 2);
  assert.deepEqual(await q('ORD-B'), [b]);
  assert.deepEqual(await q('nobody'), []);
  const page = await json(await get(boss, '/api/admin/chats?limit=1'));
  assert.equal(page.chats.length, 1);
  assert.equal(page.has_more, true);
});

test('MESSAGES — a line the customer took back is gone for the desk: its text finds nothing and it does not move the waiting timer', async () => {
  const w = world();
  const sara = w.app(SARA);
  const chatId = (await json(await post(sara, '/api/chats/open', { orderId: 'ORD-A' }))).chatId as string;
  assert.equal((await post(sara, `/api/chats/${chatId}/messages`, { kind: 'text', body: 'hello there' })).status, 200);
  await new Promise((r) => setTimeout(r, 5));
  const sent = await json(await post(sara, `/api/chats/${chatId}/messages`, { kind: 'text', body: 'my secret address 12 Karrada' }));
  const mid = (sent.message?.id ?? sent.id) as string;
  assert.ok(mid, JSON.stringify(sent));
  const del = await sara.request(`/api/chats/${chatId}/messages/${mid}`, { method: 'DELETE', headers: { 'CF-Connecting-IP': '1.2.3.4' } }, undefined, undefined);
  assert.equal(del.status, 200, await del.clone().text());
  const boss = w.app(BOSS);
  const found = (await json(await get(boss, `/api/admin/chats?q=${encodeURIComponent('Karrada')}`))).chats as unknown[];
  assert.deepEqual(found, [], 'the unsent text is not searchable');
  assert.equal(((await json(await get(boss, '/api/admin/chats?q=hello'))).chats as unknown[]).length, 1, 'a live line still is');
  const row = ((await json(await get(boss, '/api/admin/chats'))).chats as Array<{ last_customer_at: string }>)[0];
  const first = (w.raw.prepare("SELECT created_at FROM chat_messages WHERE chat_id = ? AND body = 'hello there'").get(chatId) as { created_at: string }).created_at;
  assert.equal(row.last_customer_at, first, 'the timer runs from the last line the customer kept');
});

// ------------------------------------------------------------- «مسودة Claude»

function provider(reply: string | null) {
  const sent: Array<Record<string, unknown>> = [];
  supportAiTransport.fetchImpl = (async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    if (reply === null) return new Response('{}', { status: 500 });
    return new Response(JSON.stringify({ stop_reason: 'end_turn', usage: { input_tokens: 9, output_tokens: 4 }, content: [{ type: 'text', text: reply }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return sent;
}
const done = () => {
  supportAiTransport.fetchImpl = undefined;
  supportAiTransport.sleep = undefined;
  supportAiTransport.timeoutMs = undefined;
};
const switchOn = (raw: ReturnType<typeof world>['raw'], extra: Record<string, unknown> = {}) =>
  raw.prepare('INSERT OR REPLACE INTO admin_settings (key, value) VALUES (?, ?)').run(ASSIST_AI_SETTING_KEY, JSON.stringify({ enabled: true, model: 'test-model-1', ...extra }));

test('DRAFT — off by the owner’s switch: a coded refusal and no provider call', async () => {
  const sent = provider('x');
  try {
    const w = world();
    assert.deepEqual(await json(await get(w.app(BOSS), '/api/support/admin/draft-status')), { success: true, enabled: false, ckb: false });
    const res = await post(w.app(BOSS), '/api/support/admin/tickets/t_old/draft');
    assert.equal(res.status, 409);
    assert.equal((await json(res)).code, 'AI_OFF');
    assert.equal(sent.length, 0);
  } finally {
    done();
  }
});

test('DRAFT — on: the thread goes in as a transcript, the draft comes back, nothing is stored or sent', async () => {
  const sent = provider('**نعتذر عن التأخير استاذ،** جرّب [الخطوة].');
  try {
    const w = world();
    switchOn(w.raw);
    const before = count(w.raw, 'SELECT COUNT(*) AS n FROM support_ticket_messages');
    const res = await post(w.app(BOSS), '/api/support/admin/tickets/t_old/draft');
    assert.equal(res.status, 200, await res.clone().text());
    const body = await json(res);
    assert.equal(body.draft, 'نعتذر عن التأخير استاذ، جرّب [الخطوة].', 'markdown stripped');
    assert.equal(body.lang, 'en', 'the customer last wrote in English');
    assert.equal(count(w.raw, 'SELECT COUNT(*) AS n FROM support_ticket_messages'), before, 'nothing written to the thread');
    assert.equal(sent.length, 1);
    const user = (sent[0].messages as Array<{ content: string }>)[0].content;
    assert.match(user, /Customer: The nozzle is clogged[\s\S]*Team: Try a cold pull[\s\S]*Customer: Still clogged, serial QX77/);
    assert.equal(sent[0].tools, undefined, 'no tool: the model reads nothing of the shop');
    assert.equal((await post(w.app(SARA), '/api/support/admin/tickets/t_old/draft')).status, 403);
  } finally {
    done();
  }
});

test('DRAFT — one Arabic customer line, only that model’s advertised effort, and no new message', async () => {
  const sent = provider('المخزن في بابل، الحلة، حي الأمير.');
  try {
    const w = world();
    switchOn(w.raw);
    w.raw.exec("UPDATE support_ticket_messages SET body = 'وين عنوانكم' WHERE id = 'm4'");
    const capabilities = { model: 'test-model-1', effort: true, effort_levels: ['low', 'high'] };
    w.raw.prepare("INSERT OR REPLACE INTO creative_provider_settings (id,model,capabilities_json) VALUES ('anthropic',?,?)")
      .run(capabilities.model, JSON.stringify(capabilities));
    const path = '/api/support/admin/tickets/t_new/draft';
    const res = await post(w.app(BOSS), path);
    assert.equal(res.status, 200);
    assert.equal((await json(res)).lang, 'ar');
    assert.deepEqual(sent[0].output_config, { effort: 'low' });
    assert.match(JSON.stringify(sent[0].messages), /Customer: وين عنوانكم/);
    switchOn(w.raw, { model: 'test-model-2' });
    assert.equal((await post(w.app(BOSS), path)).status, 200);
    assert.equal(sent[1].model, 'test-model-2');
    assert.equal(sent[1].output_config, undefined);
    assert.equal(count(w.raw, "SELECT COUNT(*) AS n FROM support_ticket_messages WHERE ticket_id = 't_new'"), 1);
  } finally {
    done();
  }
});

test('DRAFT — provider errors and incomplete replies never fill the box or retry past the deadline', async () => {
  const w = world();
  switchOn(w.raw);
  const draft = () => post(w.app(BOSS), '/api/support/admin/tickets/t_new/draft');
  try {
    for (const status of [401, 404]) {
      supportAiTransport.fetchImpl = async () => new Response('secret provider detail', { status });
      const res = await draft();
      assert.equal(res.status, 503);
      assert.equal((await json(res)).code, 'AI_UNAVAILABLE');
    }
    for (const stop_reason of ['max_tokens', 'refusal']) {
      supportAiTransport.fetchImpl = async () => Response.json({ stop_reason, content: [{ type: 'text', text: 'partial' }] });
      const res = await draft();
      assert.equal(res.status, 502);
      assert.equal((await json(res)).code, 'AI_FAILED');
    }
    let calls = 0;
    supportAiTransport.timeoutMs = 1_000;
    supportAiTransport.sleep = async () => {};
    supportAiTransport.fetchImpl = async () => {
      calls++;
      return new Response('{}', { status: 429, headers: { 'retry-after': '4' } });
    };
    assert.equal((await json(await draft())).code, 'AI_BUSY');
    assert.equal(calls, 1);
    supportAiTransport.fetchImpl = async () => {
      calls++;
      throw new DOMException('timeout', 'TimeoutError');
    };
    const timeout = await draft();
    assert.equal(timeout.status, 504);
    assert.equal((await json(timeout)).code, 'TIMEOUT');
    assert.equal(calls, 2);
  } finally {
    done();
  }
});

test('DRAFT — a Sorani conversation needs the owner’s Sorani switch; a failure is a coded 502', async () => {
  const sent = provider(null);
  try {
    const w = world();
    switchOn(w.raw);
    w.raw.exec("INSERT INTO support_ticket_messages (id,ticket_id,sender_id,is_staff,body,created_at) VALUES ('m5','t_new','other',0,'سڵاو، داواکارییەکەم کەی دەگات؟','2026-12-12T00:00:00.000Z');");
    let res = await post(w.app(BOSS), '/api/support/admin/tickets/t_new/draft');
    assert.equal((await json(res)).code, 'CKB_OFF');
    assert.equal(sent.length, 0);
    switchOn(w.raw, { ckb: true });
    res = await post(w.app(BOSS), '/api/support/admin/tickets/t_new/draft');
    assert.equal(res.status, 502);
    assert.equal((await json(res)).code, 'AI_FAILED');
  } finally {
    done();
  }
});

test('DRAFT — an order thread of the shop gets one too; the day’s budget is the owner’s', async () => {
  const sent = provider('Sorry, it will be dry-boxed: [details]');
  try {
    const w = world();
    switchOn(w.raw, { daily_turns: 1 });
    const chatId = (await json(await post(w.app(SARA), '/api/chats/open', { orderId: 'ORD-A' }))).chatId as string;
    await post(w.app(SARA), `/api/chats/${chatId}/messages`, { kind: 'text', body: 'the spool arrived wet' });
    const res = await post(w.app(BOSS), `/api/admin/chats/${chatId}/draft`);
    assert.equal(res.status, 200, await res.clone().text());
    assert.equal((await json(res)).draft, 'Sorry, it will be dry-boxed: [details]');
    const again = await post(w.app(BOSS), `/api/admin/chats/${chatId}/draft`);
    assert.equal(again.status, 429);
    assert.equal((await json(again)).code, 'AI_BUSY');
    assert.equal(sent.length, 1);
    assert.equal((await post(w.app(BOSS), '/api/admin/chats/nope/draft')).status, 404);
  } finally {
    done();
  }
});

test('DRAFT — the language is the customer’s latest line; the transcript keeps the last lines only', () => {
  assert.equal(draftLangOf('سڵاو، چۆنی؟'), 'ckb');
  assert.equal(draftLangOf('شلونكم'), 'ar');
  assert.equal(draftLangOf('hello'), 'en');
  const many = Array.from({ length: 30 }, (_, i) => ({ from: i % 2 ? ('staff' as const) : ('customer' as const), text: `line ${i}` }));
  const t = draftTranscript(many);
  assert.ok(!t.includes('line 13'));
  assert.ok(t.includes('line 14') && t.includes('line 29'));
});

// ------------------------------------------------------------- the screen (admin redesign, 2026-12-14)


test('WAIT — from the last customer line, in words, with Arabic duals and plurals; never 12m / 3h', () => {
  const now = Date.parse('2026-12-14T12:00:00Z');
  const at = (mins: number) => new Date(now - mins * 60_000).toISOString();
  assert.equal(waitWords(at(0), 'ar', now), 'الآن');
  assert.equal(waitWords(at(1), 'ar', now), 'دقيقة');
  assert.equal(waitWords(at(2), 'ar', now), 'دقيقتان');
  assert.equal(waitWords(at(7), 'ar', now), '7 دقائق');
  assert.equal(waitWords(at(38), 'ar', now), '38 دقيقة');
  assert.equal(waitWords(at(130), 'ar', now), 'ساعتان');
  assert.equal(waitWords(at(5 * 60), 'ar', now), '5 ساعات');
  assert.equal(waitWords(at(3 * 1440), 'ar', now), '3 أيام');
  assert.equal(waitWords(at(1), 'en', now), '1 min');
  assert.equal(waitWords(at(60), 'en', now), '1 hour');
  assert.equal(waitWords(at(47 * 60), 'en', now), '47 hours');
  assert.equal(waitWords(at(2 * 1440), 'en', now), '2 days');
  assert.equal(waitWords(at(38), 'ckb', now), '38 خولەک');
  assert.equal(waitWords(at(3 * 60), 'ckb', now), '3 کاتژمێر');
  assert.equal(waitWords(null, 'ar', now), '—');
  for (const lang of ['ar', 'en', 'ckb']) for (const m of [1, 5, 59, 61, 300, 3000]) assert.doesNotMatch(waitWords(at(m), lang, now), /^\d+[mhd]$/);
  assert.equal(waitTone(at(30), now), 'ok');
  assert.equal(waitTone(at(90), now), 'warn');
  assert.equal(waitTone(at(300), now), 'late');
});

test('ADDRESS — ?desk=…&ticket=…|chat=… names the thread to open; anything else is ignored', () => {
  assert.deepEqual(readDeskAddress('?tab=support&desk=messages&chat=ch_1'), { desk: 'messages', ticket: null, chat: 'ch_1' });
  assert.deepEqual(readDeskAddress('?tab=support&ticket=tk_9'), { desk: null, ticket: 'tk_9', chat: null });
  assert.deepEqual(readDeskAddress('?desk=nope&ticket=%3Cscript%3E'), { desk: null, ticket: null, chat: null });
});

test('SCREEN — one gold resolve with undo, the customer beside the thread, order ids that open the order, nothing that sends a draft', () => {
  const src = (p: string) => readFileSync(p, 'utf8');
  const tickets = src('src/components/adminSupport/TicketsDesk.tsx');
  assert.match(tickets, /className=\{resolved \? '' : 'adm-primary'\}/);
  assert.match(tickets, /toast\.success\(done, undo \? \{ action: \{ label: cs\.undo/);
  assert.match(tickets, /after=\{<StaffNotes subjectType="ticket" subjectId=\{shown\.id\} compact \/>\}/);
  assert.match(tickets, /useDeskExtrasFor\('ticket', id\)/);
  assert.match(tickets, /p\.set\('state', 'waiting'\)/);
  assert.match(tickets, /p\.set\('assigned', 'me'\)/);
  const messages = src('src/components/adminSupport/MessagesDesk.tsx');
  assert.match(messages, /after=\{<StaffNotes subjectType="chat" subjectId=\{open\.id\} compact \/>\}/);
  assert.match(messages, /useExtras=\{useExtras\}/);
  const extras = src('src/components/adminSupport/useDeskExtras.tsx');
  assert.match(extras, /const before = el\.value;[\s\S]*?const after = now \?[\s\S]*?o\.onChange\(after\)/, 'append to the live input, including changes during the request');
  assert.doesNotMatch(extras, /onSend|\.send\(|messages`/, 'the draft fills the box; a person sends it');
  const ctx = src('src/components/adminSupport/CustomerContext.tsx');
  for (const route of ['/api/admin/users/${id}/detail', '/api/support/admin/members/${id}', '/api/support/admin/customers/${id}/recent']) assert.ok(ctx.includes(route), route);
  assert.match(ctx, /nav\.openOrder\(e, o\.id\)/);
  assert.match(src('src/components/adminSupport/supportNav.ts'), /`\/admin\?tab=orders&order=\$\{encodeURIComponent\(orderId\)\}`/);
  const admin = src('src/pages/Admin.tsx');
  assert.match(admin, /DEEP_LINK_TABS[^;]*'support'/);
  assert.match(admin, /<SupportQueue onNavigateTab=\{\(tab\) => setActiveTab\(tab as AdminTab\)\} \/>/);
  const split = src('src/components/adminSupport/DeskSplit.tsx');
  assert.match(split, /openLayerCount\(\) > 0/, 'a letter never acts under a dialog');
  assert.match(split, /editable\(e\.target\)/, 'nor while typing');
});

test('FIRST REPLY (screen) — the row, «Mine» and its count follow the reply at once, with a line in three languages', () => {
  const tickets = readFileSync('src/components/adminSupport/TicketsDesk.tsx', 'utf8');
  assert.match(tickets, /const took = !before && typeof r\.assigned_staff === 'string' && r\.assigned_staff === userId;/, 'taken by this reply: free before, mine after');
  assert.match(tickets, /typeof r\.assigned_staff === 'string' \? \{ assigned_staff: r\.assigned_staff/);
  assert.match(tickets, /onChanged\(id, patch, took\);/, 'a take re-reads the queue (its «Mine» count) without a reload');
  assert.match(tickets, /if \(took\) toast\.success\(cs\.tookOnReply\);/);
  const words = [CONSOLE_STRINGS.ar.tookOnReply, CONSOLE_STRINGS.en.tookOnReply, CONSOLE_STRINGS.ckb.tookOnReply];
  for (const w of words) assert.ok(w && w.length > 5);
  assert.notEqual(CONSOLE_STRINGS.ckb.tookOnReply, CONSOLE_STRINGS.ar.tookOnReply, 'real Sorani');
});

test('DATES — the desk’s dates are the admin kit’s: Latin digits in Arabic, never English month names on a Sorani page, Baghdad’s day', () => {
  const iso = '2026-12-14T09:30:00.000Z';
  const ar = dayOf(iso, 'ar');
  assert.doesNotMatch(ar, /[٠-٩]/, 'no Arabic-Indic digits');
  assert.match(ar, /^14 .+ 2026$/);
  const ckb = dayOf(iso, 'ckb');
  assert.doesNotMatch(ckb, /[٠-٩]/);
  assert.doesNotMatch(ckb, /Dec|December/, 'Sorani never falls back to English');
  assert.match(ckb, /14.* 2026$/);
  assert.equal(ckb, '14 کانوونی یەکەم 2026', 'the Sorani month by name (orders/format CKB_MONTHS), not the Arabic calendar word');
  assert.equal(adminDate(iso, 'ckb', { time: true }), '14 کانوونی یەکەم 2026، 12:30');
  assert.equal(dayOf(iso, 'en'), '14 Dec 2026');
  assert.equal(dayOf(null, 'ar'), '—');
  assert.equal(dayOf('not a date', 'en'), '—');
  assert.equal(adminDate('2026-12-14T22:30:00.000Z', 'en'), '15 Dec 2026', 'Baghdad is UTC+3');
  assert.equal(adminShortDate(iso, 'ar'), '14/12/2026');
  assert.equal(adminShortDate(iso, 'ckb'), '14/12/2026');
  assert.match(adminDate(iso, 'ar', { time: true }), /12:30/);
  assert.doesNotMatch(adminDate(iso, 'ar', { time: true }), /[٠-٩]/);
  // Counts in the desk's own words are Latin too.
  assert.equal(CONSOLE_STRINGS.ar.unreadBadge(12), '12 غير مقروءة');
  for (const f of ['src/components/adminSupport/CustomerContext.tsx', 'src/components/adminKit/StaffNotes.tsx', 'src/components/adminSupport/strings.ts']) {
    const text = readFileSync(f, 'utf8');
    assert.doesNotMatch(text, /'ckb-IQ'|'ar-IQ'|toLocaleString\('ar'\)/, `${f}: one date rule, in adminKit/dates.ts`);
  }
});
