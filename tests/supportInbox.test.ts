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
import { asD1, count, freshDb, get, json, patch, post, stubApp, type StubUser } from './fixtures/app';
import { supportRoutes } from '../worker/routes/support';
import { adminChatRoutes } from '../worker/routes/adminChats';
import { chatRoutes } from '../worker/routes/chats';
import { ASSIST_AI_SETTING_KEY } from '../worker/lib/assist/ai/settings';
import { supportAiTransport } from '../worker/lib/assist/ai/claude';
import { draftLangOf, draftTranscript } from '../worker/lib/assist/ai/staffDraft';
import { readFileSync } from 'node:fs';
import { waitTone, waitWords } from '../src/components/adminSupport/waitTime';
import { readDeskAddress } from '../src/components/adminSupport/supportNav';

const BOSS: StubUser = { id: 'boss', role: 'admin', email: 'boss@x.co' };
const ZAID: StubUser = { id: 'boss2', role: 'admin', email: 'boss2@x.co' };
const SARA: StubUser = { id: 'buyer', role: 'customer', email: 'b@x.co' };
const KEY = 'test-worker-secret-key-0000000000-ABCDEFGHIJ-xx';

function world() {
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
  const app = (user: StubUser | null) =>
    stubApp(
      asD1(raw),
      user,
      (a) => {
        a.route('/api/support', supportRoutes);
        a.route('/api/admin/chats', adminChatRoutes);
        a.route('/api/chats', chatRoutes);
      },
      { env }
    );
  return { raw, app };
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
  assert.match(extras, /o\.onChange\(now \?/);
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
