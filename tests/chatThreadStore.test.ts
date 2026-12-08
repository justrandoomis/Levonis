/** One open conversation and the copies it starts from (DECISIONS row 390). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ThreadStore, withReaction, type ThreadApi } from '../src/lib/chatThreadStore';
import { CHAT_LOCAL_PREFIX, CHAT_SESSION_PREFIX, MAX_LINES, MAX_THREADS, readDraft, readDrafts, readThread, writeDraft, writeThread } from '../src/lib/chatCache';
import { OUT_PREFIX } from '../src/lib/chatOutbox';
import { adoptAssistOwner } from '../src/lib/assistOwner';
import type { ChatLine } from '../src/lib/chatThread';

const at = (n: number) => `2026-12-08T10:${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}.000Z`;
const line = (n: number, mine = false, more: Partial<ChatLine> = {}): ChatLine => ({
  id: `m${String(n).padStart(4, '0')}`, sender_id: mine ? 'me' : 'them', mine, kind: 'text', body: `t${n}`, fileUrl: null, created_at: at(n), reactions: [], ...more,
});
const refusal = (status: number) => Object.assign(new Error(String(status)), { status });
const info = { id: 'c', role: 'member' };

/** A thread on the «server», answered the way CONTRACT.md says. `gate` holds reads so races can be staged. */
function rig(lines: ChatLine[], opts: { unread?: string | null; old?: boolean } = {}) {
  const calls: string[] = [];
  const fails = new Map<string, unknown>();
  const gates: Array<() => void> = [];
  let hold = false;
  const answer = async (key: string, make: () => unknown) => {
    calls.push(key);
    const body = make(); // as of NOW: the answer is made when the request reaches the server…
    if (hold) await new Promise<void>((ok) => gates.push(ok)); // …and may be read much later
    for (const [k, e] of fails) if (key.includes(k)) throw e;
    return body as never;
  };
  const api: ThreadApi = {
    get: (path) =>
      answer(`GET ${path}`, () => {
        if (path.endsWith('/c')) return { chat: info };
        const q = new URL(path, 'http://x').searchParams;
        if (path.includes('/sync')) {
          const rows = lines.filter((m) => m.created_at > q.get('after')! || m.edited);
          return { messages: rows.map((m) => ({ ...m })), cursor: at(3000), read_state: { others_read_at: null }, typing: { typing: false, remainingMs: 0 } };
        }
        const rows = lines.filter((m) => !q.get('before') || m.id < q.get('before')!);
        const page = rows.slice(-Number(q.get('limit')));
        const base = { messages: page.map((m) => ({ ...m })), older_cursor: rows.length > page.length ? page[0].id : null, read_only: false };
        return opts.old ? base : { ...base, cursor: at(2000), unread_before: opts.unread ?? null, read_state: { others_read_at: at(1) } };
      }),
    send: (method, path, body) => answer(`${method} ${path} ${JSON.stringify(body ?? null)}`, () => ({})),
  };
  return { calls, fails, api, store: new ThreadStore('c', api), hold: (v: boolean) => { hold = v; if (!v) gates.splice(0).forEach((g) => g()); } };
}
const ids = (s: ThreadStore) => s.get().lines.map((m) => Number(m.id.slice(1)));
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

test('opens with the newest 40, pages back, and a quiet sync changes nothing', async () => {
  const r = rig(range(1, 100).map((n) => line(n)), { unread: at(98) });
  await r.store.open();
  assert.deepEqual(ids(r.store), range(61, 100));
  assert.ok(r.calls.some((c) => c.includes('peek=1&limit=40')), 'reading the page never marks it read');
  assert.equal(r.store.get().divider?.unreadBefore, at(98));
  await r.store.loadOlder();
  await r.store.loadOlder();
  assert.deepEqual([ids(r.store).length, r.store.get().hasOlder], [100, false]);
  const was = r.store.get();
  await r.store.sync();
  assert.equal(r.store.get(), was);
});

test('a line over the socket during the first read is kept, whichever of the two arrives first', async () => {
  const server = range(1, 3).map((n) => line(n));
  const r = rig(server);
  r.hold(true);
  const open = r.store.open();
  r.store.onEvent({ type: 'message', chat_id: 'c', message_id: 'm0004', message: line(4), at: '' }, 'me');
  r.store.onEvent({ type: 'message', chat_id: 'other', message_id: 'x', message: line(9), at: '' }, 'me');
  r.hold(false);
  await open;
  assert.deepEqual(ids(r.store), [1, 2, 3, 4]);
});

test('a read that started before a change does not undo it', async () => {
  const server = range(1, 3).map((n) => line(n));
  const r = rig(server);
  await r.store.open();
  r.hold(true);
  server[1] = { ...server[1], edited: true };
  const sync = r.store.sync();
  r.store.onEvent({ type: 'change', chat_id: 'c', message_id: 'm0002', message: { ...server[1], body: 'newest', edited: true }, at: '' }, 'me');
  r.hold(false);
  await sync;
  assert.equal(r.store.get().lines[1].body, 'newest');
});

test('an event without its line is read through /sync, and news during that read is followed by another', async () => {
  const r = rig([line(1)]);
  await r.store.open();
  const before = r.calls.length;
  r.hold(true);
  r.store.onEvent({ type: 'message', chat_id: 'c', message_id: 'a', message: null, at: '' }, 'me');
  r.store.onEvent({ type: 'message', chat_id: 'c', message_id: 'b', message: null, at: '' }, 'me');
  r.hold(false);
  await r.store.sync();
  const syncs = r.calls.slice(before).filter((c) => c.includes('/sync')).length;
  assert.ok(syncs >= 2 && syncs <= 3, String(syncs));
});

test('my edit, unsend and reaction show at once and are taken back when refused', async () => {
  const r = rig([line(1, true), line(2)]);
  await r.store.open();
  const edit = r.store.edit('m0001', 'better');
  assert.deepEqual([r.store.get().lines[0].body, r.store.get().lines[0].edited], ['better', true]);
  await edit;
  r.fails.set('reaction', refusal(400));
  const react = r.store.react('m0002', '👍');
  assert.deepEqual(r.store.get().lines[1].reactions, [{ emoji: '👍', count: 1, mine: true }]);
  await assert.rejects(react);
  assert.deepEqual(r.store.get().lines[1].reactions, []);
  r.fails.set('DELETE', refusal(409));
  const unsend = r.store.unsend('m0001');
  assert.deepEqual([r.store.get().lines[0].deleted, r.store.get().lines[0].body], [true, null]);
  await assert.rejects(unsend);
  assert.equal(r.store.get().lines[0].body, 'better');
});

test('one reaction per person', () => {
  const two = [{ emoji: '👍', count: 2, mine: true }];
  assert.deepEqual(withReaction(two, '❤️'), [{ emoji: '👍', count: 1, mine: false }, { emoji: '❤️', count: 1, mine: true }]);
  assert.deepEqual(withReaction(two, null), [{ emoji: '👍', count: 1, mine: false }]);
  assert.deepEqual(withReaction([{ emoji: '👍', count: 1, mine: false }], '👍'), [{ emoji: '👍', count: 2, mine: true }]);
});

test('read marks only move forward, reach the server once for a burst, and never from a read-only view', async () => {
  const r = rig(range(1, 5).map((n) => line(n)), { unread: at(2) });
  await r.store.open();
  assert.equal(r.store.get().readUpTo, at(2));
  for (const n of [3, 4, 3]) r.store.seen(at(n));
  assert.equal(r.store.get().readUpTo, at(4));
  await r.store.flushRead();
  await r.store.flushRead();
  assert.deepEqual(r.calls.filter((c) => c.includes('/read')), [`POST /api/chats/c/read {"up_to":"${at(4)}"}`]);
  r.store.onEvent({ type: 'read', chat_id: 'c', user_id: 'them', read_at: at(5), at: '' }, 'me');
  r.store.onEvent({ type: 'read', chat_id: 'c', user_id: 'them', read_at: at(3), at: '' }, 'me');
  assert.equal(r.store.get().othersReadAt, at(5));
});

test('403 and 404 close the thread, 401 asks for a sign-in, and no answer keeps what is on screen', async () => {
  for (const [status, want] of [[403, 'gone'], [404, 'gone'], [401, 'signedOut'], [500, 'failed'], [0, 'failed']] as const) {
    const r = rig([line(1)]);
    r.fails.set('/messages', refusal(status));
    await assert.rejects(r.store.open());
    assert.equal(r.store.get().status, want);
  }
  const r = rig([line(1)]);
  await r.store.open();
  r.fails.set('/messages', refusal(500));
  await assert.rejects(r.store.open());
  assert.deepEqual([r.store.get().status, ids(r.store)], ['ready', [1]]);
});

test('a server from before this round: no /sync, no unread_before, and the thread still works', async () => {
  const server = [line(1)];
  const r = rig(server, { old: true });
  r.fails.set('/sync', refusal(404));
  await r.store.open();
  assert.equal(r.store.get().divider, null);
  server.push(line(2));
  await r.store.sync();
  assert.deepEqual([ids(r.store), r.store.get().status], [[1, 2], 'ready']);
});

test('re-opened after a long scroll, it starts from the last lines and gives the rest back without asking', async () => {
  const r = rig(range(1, 200).map((n) => line(n)));
  await r.store.open();
  for (let i = 0; i < 4; i++) await r.store.loadOlder();
  assert.equal(ids(r.store).length, 200);
  await r.store.open();
  assert.equal(ids(r.store).length, MAX_LINES);
  const asked = r.calls.length;
  for (let i = 0; i < 4; i++) await r.store.loadOlder();
  assert.deepEqual([ids(r.store), r.calls.length], [range(1, 200), asked]);
});

test('what a pointer-down asked for is what the opening shows', async () => {
  const r = rig([line(1)], { unread: null });
  r.store.prefetch();
  await r.store.open();
  assert.equal(r.calls.filter((c) => c.includes('/messages')).length, 1);
  assert.ok(r.store.get().divider);
});

// ------------------------------------------------------------ the copies

class Store {
  map = new Map<string, string>();
  get length() { return this.map.size; }
  key(i: number) { return [...this.map.keys()][i] ?? null; }
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { this.map.set(k, v); }
  removeItem(k: string) { this.map.delete(k); }
}

test('twenty threads of sixty lines, per account; a sign-out leaves none, another account takes the words too', () => {
  const g = globalThis as unknown as { sessionStorage: Store; localStorage: Store };
  g.sessionStorage = new Store();
  g.localStorage = new Store();
  const t = { lines: range(1, 100).map((n) => line(n)), info: null, othersReadAt: null, readOnly: false };
  for (let i = 0; i < 25; i++) writeThread('u1', `c${i}`, t);
  assert.equal(readThread('u1', 'c4'), null);
  assert.equal(readThread('u1', 'c24')?.lines.length, MAX_LINES);
  assert.equal([...g.sessionStorage.map.keys()].filter((k) => k.includes('.t.')).length, MAX_THREADS);
  assert.equal(readThread('u2', 'c24'), null);
  writeDraft('u1', 'c1', { text: 'half a', replyTo: null });
  writeDraft('u1', 'c2', { text: '  ', replyTo: null });
  g.localStorage.setItem(`${OUT_PREFIX}u1.k`, '{}');
  assert.deepEqual(readDrafts('u1'), { c1: 'half a' });
  // The other module spells the prefixes itself; here they are held to the same keys.
  assert.ok([...g.sessionStorage.map.keys()].every((k) => k.startsWith(CHAT_SESSION_PREFIX)));
  assert.ok([...g.localStorage.map.keys()].every((k) => k.startsWith(CHAT_LOCAL_PREFIX)));
  adoptAssistOwner('u1');
  assert.ok(readThread('u1', 'c24'));
  adoptAssistOwner(null);
  assert.equal(readThread('u1', 'c24'), null);
  assert.equal(readDraft('u1', 'c1')?.text, 'half a');
  adoptAssistOwner('u2');
  assert.equal(readDraft('u1', 'c1'), null);
  assert.equal(g.localStorage.map.size, 0);
});
