/** A screen drawn for one account never writes as another (DECISIONS row 390): src/lib/chatAccount.ts. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

class Store {
  map = new Map<string, string>();
  get length() { return this.map.size; }
  key(i: number) { return [...this.map.keys()][i] ?? null; }
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { this.map.set(k, v); }
  removeItem(k: string) { this.map.delete(k); }
}

/** One browser with one cookie. The server refuses a write that names another account, and stores the rest. */
let cookie = 'sara';
const stored: string[] = [];
const asked: Array<[string, string | null]> = [];
function answer(path: string, named: string | null): { status: number; body: unknown } {
  if (path === '/api/auth/me') return { status: 200, body: { success: true, user: { id: cookie } } };
  if (path.includes('/messages?')) {
    const m = (who: string, n: number) => ({ id: `m${n}`, sender_id: who, mine: who === cookie, kind: 'text', body: `t${n}`, fileUrl: null, created_at: new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString() });
    return { status: 200, body: { success: true, messages: [m('sara', 1), m('ali', 2)], older_cursor: null, cursor: new Date(Date.UTC(2026, 0, 2)).toISOString() } };
  }
  asked.push([path, named]);
  if (named && named !== cookie) return { status: 409, body: { success: false, error: 'x', code: 'ACCOUNT_CHANGED' } };
  stored.push(`${cookie} ${path}`);
  return { status: 200, body: { success: true, id: 'm1', key: 'k', url: '/files/k' } };
}
class Xhr {
  status = 0;
  responseText = '';
  upload = {};
  named: string | null = null;
  onload?: () => void;
  open() {}
  abort() {}
  setRequestHeader(k: string, v: string) { if (k === 'X-Chat-Account') this.named = v; }
  send() {
    const r = answer('/api/uploads', this.named);
    Object.assign(this, { status: r.status, responseText: JSON.stringify(r.body) });
    queueMicrotask(() => this.onload?.());
  }
}
let reloads = 0;
const style = { visibility: '' };
const page = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
Object.assign(globalThis, {
  localStorage: new Store(), sessionStorage: new Store(), window: page, WebSocket: class {}, XMLHttpRequest: Xhr,
  location: { origin: 'http://x', protocol: 'http:', host: 'x', reload: () => void reloads++ },
  document: Object.assign(new EventTarget(), { hidden: false, documentElement: { style } }),
  fetch: async (path: string, init?: RequestInit) => {
    const r = answer(path, new Headers(init?.headers).get('X-Chat-Account'));
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
  },
});
const rest = (ms = 60) => new Promise((ok) => setTimeout(ok, ms));
/** The module's «already leaving» is for one page; every case here is a page of its own. */
const fresh = async () => {
  reloads = 0;
  style.visibility = '';
  stored.length = asked.length = 0;
  cookie = 'sara';
  return (await import(`../src/lib/chatAccount?${Math.random()}`)) as typeof import('../src/lib/chatAccount');
};

test('a line, a file and a ticket line typed on Sara’s screen are not stored as Ali’s, and are not tried again', async () => {
  const { adoptAssistOwner } = await import('../src/lib/assistOwner');
  const { adoptChatUser, outbox } = await import('../src/lib/chatRuntime');
  const { adoptSupportUser, boxId, supportOut } = await import('../src/lib/supportOutbox');
  adoptAssistOwner('sara');
  adoptChatUser('sara');
  adoptSupportUser('sara');
  outbox.text('c1', 'before-change', 'as herself');
  await rest();
  assert.deepEqual(stored, ['sara /api/chats/c1/messages']);

  cookie = 'ali'; // in another tab; nothing told this one
  const file = new File(['x'], 'a.pdf', { type: 'application/pdf' });
  outbox.text('c1', 'after-change1', 'typed on the old screen');
  outbox.files('c1', [{ clientId: 'after-change2', file, kind: 'file' }]);
  supportOut.text(boxId('own', 'support', 't1'), 'after-change3', 'typed on the old screen');
  await rest(300);
  assert.equal(stored.length, 1, stored.join());
  const refused = asked.length;
  assert.ok(asked.every(([, named]) => named === 'sara'));
  assert.equal(reloads, 1, 'the tab goes to the account of now, once');
  assert.equal(style.visibility, 'hidden');
  page.dispatchEvent(new Event('online'));
  await rest(300);
  assert.equal(asked.length, refused, 'a refusal is final');
  adoptChatUser(null);
  supportOut.setUser(null);
});

test('what was refused stays on the device for its writer, through the load that follows', async () => {
  const { adoptAssistOwner } = await import('../src/lib/assistOwner');
  const mine = () => [...(localStorage as unknown as Store).map].filter(([k]) => /^levonis\.(chat|support)\.out\.sara\./.test(k)).map(([, v]) => v).join();
  Object.assign(globalThis, { sessionStorage: new Store() }); // another tab
  adoptAssistOwner('ali'); // the other tab: Ali signs in, and everything waiting from before him goes
  assert.equal(mine(), '');
  localStorage.setItem('levonis.chat.out.sara.x', 'typed on the old screen');
  adoptAssistOwner('ali'); // this tab loads anew
  assert.equal(mine(), 'typed on the old screen');
  // The same when this tab is the first to hear of the new account: it left an old screen, so the words are kept once.
  const m = await fresh();
  m.leaveAccount();
  adoptAssistOwner('nadia');
  assert.equal(mine(), 'typed on the old screen');
  adoptAssistOwner('omar');
  assert.equal(mine(), '');
});

test('a read that comes back as another account’s view is not taken into the screen or its stored copy', async () => {
  const { adoptAssistOwner } = await import('../src/lib/assistOwner');
  const { adoptChatUser, threadOf } = await import('../src/lib/chatRuntime');
  cookie = 'sara';
  adoptAssistOwner('sara');
  adoptChatUser('sara');
  const right = threadOf('sara', 'c-right');
  await right.open();
  assert.deepEqual(right.get().lines.map((m) => m.mine), [true, false]);
  cookie = 'ali';
  const stale = threadOf('sara', 'c-stale');
  await stale.open().catch(() => {});
  assert.deepEqual([stale.get().lines, stale.snapshot()], [[], null]);
  right.onEvent({ type: 'message', chat_id: 'c-right', message_id: 'm3', at: '', message: { ...right.get().lines[0], id: 'm3', mine: false } }, 'sara');
  await rest();
  assert.equal(right.get().lines.length, 2, 'nor is an event');
  adoptChatUser(null);
});

test('asking who is signed in: another account leaves, the same one and no answer do not', async () => {
  const { adoptAssistOwner } = await import('../src/lib/assistOwner');
  const m = await fresh();
  adoptAssistOwner('sara');
  assert.deepEqual([await m.askAccount(), reloads], ['same', 0]);
  cookie = 'ali';
  assert.deepEqual([await m.askAccount(10_000), reloads], ['unknown', 0], 'asked a moment ago');
  assert.deepEqual([await m.askAccount(), reloads], ['other', 1]);
});

test('another tab’s sign-in takes the old screen away; a guest’s screen and the same account stay', async () => {
  const { ACCOUNT_NOTE_KEY, adoptAssistOwner } = await import('../src/lib/assistOwner');
  const storage = (key: string) => page.dispatchEvent(Object.assign(new Event('storage'), { key }));
  for (const [mine, note, goes] of [['sara', 'ali', 1], ['sara', '', 1], ['sara', 'sara', 0], [null, 'ali', 0]] as const) {
    const m = await fresh();
    adoptAssistOwner(mine);
    const stop = m.watchAccount();
    localStorage.setItem(ACCOUNT_NOTE_KEY, note);
    storage('something.else');
    assert.equal(reloads, 0);
    storage(ACCOUNT_NOTE_KEY);
    assert.equal(reloads, goes, `${mine} hears «${note}»`);
    stop();
  }
  // A phone that slept through the note looks when it is looked at.
  const m = await fresh();
  adoptAssistOwner('sara');
  const stop = m.watchAccount();
  localStorage.setItem(ACCOUNT_NOTE_KEY, 'ali');
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(reloads, 1);
  stop();
});

test('the parts of a large file name the account too', async () => {
  const m = await fresh();
  const { adoptAssistOwner } = await import('../src/lib/assistOwner');
  adoptAssistOwner('sara');
  cookie = 'ali';
  const res = await m.chatFetch('/api/uploads/sessions/s/parts/1', { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' } });
  assert.deepEqual([res.status, asked[0][1], reloads], [409, 'sara', 1]);
  assert.equal(((await res.json()) as { code: string }).code, 'ACCOUNT_CHANGED', 'the caller can still read the answer');
});

test('no write to a chat, a ticket or a complaint goes around the named door', () => {
  const root = join(import.meta.dirname, '..', 'src');
  const around = (readdirSync(root, { recursive: true }) as string[])
    .filter((f) => /\.tsx?$/.test(f))
    .filter((f) => /\bapi\s*\.(?:post|put|patch|delete)\b[^(]*\(\s*[`']\/api\/(?:chats|support|marketplace\/complaints|admin\/community\/complaints)\b/.test(readFileSync(join(root, f), 'utf8')));
  assert.deepEqual(around, []);
});
