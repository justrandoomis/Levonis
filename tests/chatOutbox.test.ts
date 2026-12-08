/** The outbox's promises (DECISIONS row 390, src/lib/chatOutbox.ts). */
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_TRIES, Outbox, OUT_PREFIX, retryMs, retryPolicy, STALE_MS, type SendRequest } from '../src/lib/chatOutbox';
import type { ChatLine } from '../src/lib/chatThread';

class Store {
  map = new Map<string, string>();
  get length() { return this.map.size; }
  key(i: number) { return [...this.map.keys()][i] ?? null; }
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { this.map.set(k, v); }
  removeItem(k: string) { this.map.delete(k); }
}
const err = (status: number, code?: string) => Object.assign(new Error('x'), { status, code });
const tick = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

/** A server that stores each name once, and answers as `script` says before that. */
function rig(script: Array<Error | 'lost'> = [], storage = new Store()) {
  const calls: SendRequest[] = [];
  const stored: string[] = [];
  const uploads: Array<{ name: string; done: (e?: Error) => void; progress: (n: number) => void; signal: AbortSignal }> = [];
  let hold: Promise<void> | null = null;
  const box = new Outbox({
    storage: () => storage,
    random: () => 0.5,
    send: async (r) => {
      calls.push(r);
      if (hold) await hold;
      const s = script.shift();
      if (s instanceof Error) throw s;
      if (!stored.includes(r.clientId)) stored.push(r.clientId);
      if (s === 'lost') throw err(0, 'NETWORK');
      return { id: `m_${r.clientId}`, message: { id: `m_${r.clientId}`, client_id: r.clientId, sender_id: 'u', mine: true, kind: r.kind, body: r.body, fileUrl: null, created_at: 'z' } as ChatLine };
    },
    upload: (file, _chat, o) => new Promise((ok, no) => {
      uploads.push({ name: file.name, signal: o.signal, progress: o.onProgress, done: (e) => (e ? no(e) : ok({ key: `k/${file.name}`, url: `/files/k/${file.name}`, width: 4, height: 3 })) });
      o.signal.addEventListener('abort', () => no(err(0, 'ABORTED')));
    }),
  });
  box.setUser('u');
  return { box, calls, stored, uploads, storage, hold: (p: Promise<void> | null) => { hold = p; } };
}
const states = (b: Outbox, chat = 'c') => b.of(chat).map((e) => `${e.clientId}:${e.state}`);

test('lines leave one at a time, in the order they were written', async () => {
  const r = rig();
  let open!: () => void;
  r.hold(new Promise((ok) => (open = ok)));
  r.box.text('c', 'a', '1');
  r.box.text('c', 'b', '2');
  r.box.text('c', 'd', '3');
  await tick();
  assert.deepEqual(r.calls.map((c) => c.clientId), ['a']);
  assert.deepEqual(states(r.box), ['a:sending', 'b:queued', 'd:queued']);
  open();
  await tick();
  assert.deepEqual(r.stored, ['a', 'b', 'd']);
  assert.deepEqual(r.box.of('c'), []);
  assert.equal(r.storage.map.size, 0);
});

test('an answer lost on the way back is the same line on the next try, and the line behind it waits its turn', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const r = rig(['lost']);
    r.box.text('c', 'a', '1');
    r.box.text('c', 'b', '2');
    await tick();
    assert.deepEqual(states(r.box), ['a:waiting', 'b:queued']);
    mock.timers.tick(1000);
    await tick();
    assert.deepEqual(r.calls.map((c) => [c.clientId, c.attempt]), [['a', 1], ['a', 2], ['b', 1]]);
    assert.deepEqual(r.stored, ['a', 'b']);
  } finally {
    mock.timers.reset();
  }
});

test('a failing server is given up on after its tries; no connection never is, and its return sends at once', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const bad = rig(Array.from({ length: 20 }, () => err(500)));
    bad.box.text('c', 'a', '1');
    for (let i = 0; i < 20; i++) { await tick(); mock.timers.tick(40_000); }
    await tick();
    assert.equal(bad.calls.length, MAX_TRIES);
    assert.deepEqual(states(bad.box), ['a:failed']);
    const off = rig(Array.from({ length: 12 }, () => err(0, 'NETWORK')));
    off.box.text('c', 'a', '1');
    for (let i = 0; i < 11; i++) { await tick(); mock.timers.tick(40_000); }
    await tick();
    assert.deepEqual(states(off.box), ['a:waiting']);
    off.box.kick();
    await tick();
    assert.deepEqual(off.stored, ['a']);
  } finally {
    mock.timers.reset();
  }
});

test('a refusal stays on screen with its words, lets the next line pass, and can be tried again or deleted', async () => {
  const r = rig([err(400, 'BAD_REQUEST')]);
  r.box.text('c', 'a', 'no');
  r.box.text('c', 'b', 'yes');
  await tick();
  assert.deepEqual(states(r.box), ['a:failed']);
  assert.equal(r.box.of('c')[0].body, 'no');
  assert.deepEqual(r.stored, ['b']);
  r.box.retry('a');
  await tick();
  assert.deepEqual(r.stored, ['b', 'a']);
  const x = rig([err(403)]);
  x.box.text('c', 'a', 'no');
  await tick();
  x.box.remove('a');
  assert.deepEqual([x.box.of('c').length, x.storage.map.size], [0, 0]);
});

test('a reply to a line that was deleted meanwhile still goes, without the quote', async () => {
  const r = rig([err(400, 'REPLY_NOT_FOUND')]);
  r.box.text('c', 'a', 'hi', { id: 'gone', mine: false, kind: 'text', body: 'x', deleted: false });
  await tick();
  assert.deepEqual(r.calls.map((c) => c.replyTo), ['gone', null]);
  assert.deepEqual(r.stored, ['a']);
});

test('unsent text survives a reload under its account; a day later it waits for a tap', async () => {
  const storage = new Store();
  const first = rig([err(0, 'NETWORK')], storage);
  first.box.text('c', 'a', 'kept');
  await tick();
  first.box.setUser(null);
  assert.equal(storage.map.size, 1);
  storage.setItem(`${OUT_PREFIX}u.old`, JSON.stringify({ chatId: 'c', body: 'yesterday', replyTo: null, createdAt: new Date(Date.now() - STALE_MS - 1).toISOString() }));
  storage.setItem(`${OUT_PREFIX}other.z`, JSON.stringify({ chatId: 'c', body: 'not mine', replyTo: null, createdAt: new Date().toISOString() }));
  const again = rig([], storage);
  await tick();
  assert.deepEqual(again.stored, ['a']);
  assert.deepEqual(states(again.box), ['old:failed']);
  assert.ok(storage.map.has(`${OUT_PREFIX}other.z`));
});

test('the stored line seen first (the socket, another tab) settles it', async () => {
  const r = rig([err(0, 'NETWORK')]);
  const sent: string[] = [];
  r.box.onSent((_c, l) => sent.push(l.id));
  r.box.text('c', 'a', '1');
  await tick();
  r.box.confirm('c', [{ id: 'm9', client_id: 'a', mine: true } as ChatLine]);
  assert.deepEqual([r.box.of('c').length, sent, r.storage.map.size], [0, ['m9'], 0]);
  r.box.setUser(null);
});

test('files: three uploads at once, posted in the order picked, and text does not wait for them', async () => {
  const r = rig();
  const pick = (n: string) => ({ clientId: n, kind: 'image' as const, file: { name: n } as File });
  r.box.files('c', ['f1', 'f2', 'f3', 'f4'].map(pick), 'caption');
  r.box.text('c', 't', 'hello');
  await tick();
  assert.deepEqual(r.uploads.map((u) => u.name), ['f1', 'f2', 'f3']);
  assert.deepEqual(r.stored, ['t']);
  r.uploads[1].done();
  await tick();
  assert.deepEqual(r.stored, ['t'], 'the second waits for the first');
  assert.equal(r.uploads.length, 4);
  r.uploads[0].progress(0.5);
  assert.equal(r.box.of('c')[0].progress, 0.5);
  r.uploads[0].done();
  await tick();
  assert.deepEqual(r.stored, ['t', 'f1', 'f2']);
  assert.deepEqual(r.calls.filter((c) => c.kind === 'image').map((c) => [c.body, c.media]), [['caption', { w: 4, h: 3 }], ['', { w: 4, h: 3 }]]);
  // Cancelling cuts the upload, and the one behind it goes.
  r.box.remove('f3');
  assert.equal(r.uploads[2].signal.aborted, true);
  r.uploads[3].done();
  await tick();
  assert.deepEqual(r.stored, ['t', 'f1', 'f2', 'f4']);
  assert.deepEqual(r.box.of('c'), []);
});

test('the waits are 1, 2, 4, 8, 16, 30 s, spread; what may be tried again', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 9].map((n) => retryMs(n, 0.5)), [1000, 2000, 4000, 8000, 16000, 30000, 30000]);
  assert.deepEqual([retryMs(1, 0), retryMs(1, 1)], [800, 1200]);
  assert.deepEqual([0, 408, 429, 500, 503, 400, 401, 403, 404, 409, 413].map((s) => retryPolicy(err(s))), ['forever', 'some', 'some', 'some', 'some', 'never', 'never', 'never', 'never', 'never', 'never']);
  assert.equal(retryPolicy(new TypeError('decode')), 'never');
});

test('one broken entry does not keep the others from coming back', () => {
  const storage = new Store();
  storage.setItem(`${OUT_PREFIX}u.bad`, '{');
  storage.setItem(`${OUT_PREFIX}u.good`, JSON.stringify({ chatId: 'c', body: 'hi', replyTo: null, createdAt: new Date().toISOString() }));
  assert.deepEqual(rig([], storage).box.of('c').map((e) => e.clientId), ['good']);
});

test('a waiting line quotes as the thread is now, and its stored copy has none of the quoted words', async () => {
  const r = rig();
  r.hold(new Promise(() => {}));
  r.box.text('c', 'a', 'yes', { id: 'm1', mine: false, kind: 'text', body: 'secret', deleted: false });
  await tick();
  assert.ok(![...r.storage.map.values()].join().includes('secret'));
  r.box.requote('c', (q) => ({ ...q, body: '', deleted: true }));
  assert.deepEqual([r.box.of('c')[0].replyTo?.deleted, r.box.of('c')[0].replyTo?.id], [true, 'm1']);
});
