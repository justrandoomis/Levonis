/** A ticket's line is stored once, although its route takes no client_id (DECISIONS row 390, src/lib/supportOutbox.ts). */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const kept = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    get length() { return kept.size; },
    key: (i: number) => [...kept.keys()][i] ?? null,
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  },
});

const { boxId, findStored, lineName, maySecond, onStored, pathsOf, settleFrom, supportOut } = await import('../src/lib/supportOutbox');
type Line = { id: string; body: string; is_staff: boolean; created_at: string; kind?: 'text' | 'image'; file_url?: string | null };

let made = 0;
/** The ticket's routes: every POST is a new line, as on the real server. `lost`: stored, and the answer never arrives. */
function server(script: Array<'lost' | 'down' | 502> = []) {
  const lines: Line[] = [];
  const log: string[] = [];
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    log.push(method);
    const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (method === 'GET') return answer(200, { messages: lines });
    const s = script.shift();
    if (s === 'down') throw new TypeError('offline');
    const body = JSON.parse(String(init?.body)) as { body?: string; fileKey?: string };
    const line: Line = { id: `m${(made += 1)}`, body: body.body ?? '', is_staff: String(url).includes('/admin/'), created_at: new Date().toISOString(), kind: 'text', file_url: null };
    lines.push(line);
    if (s === 'lost') throw new TypeError('reset');
    if (s === 502) return answer(502, { error: 'x' });
    return answer(200, { message: line, status: 'waiting_staff' });
  }) as typeof fetch;
  return { lines, log };
}
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(ok(), 'it never happened');
};

test('each door has its own routes, and the id may hold anything', () => {
  assert.equal(pathsOf(boxId('own', 'support', 't1')).write, '/api/support/tickets/t1/messages');
  assert.equal(pathsOf(boxId('staff', 'support', 't1')).write, '/api/support/admin/tickets/t1/messages');
  assert.equal(pathsOf(boxId('own', 'complaint', 'c:1')).read, '/api/marketplace/complaints/c:1');
});

test('only a line of this side, newer than what was known, with the same words is the same line', () => {
  const r = { clientId: '1~2026-12-08T10:00:00.000Z~1', body: 'hello' };
  const line = (p: Partial<Line>): Line => ({ id: 'a', body: 'hello', is_staff: false, created_at: '2026-12-08T10:00:05.000Z', ...p });
  assert.equal(findStored(r, [line({})], false, new Set())?.id, 'a');
  assert.equal(findStored(r, [line({ created_at: '2026-12-08T09:00:00.000Z' })], false, new Set()), null, 'said before: that was another time');
  assert.equal(findStored(r, [line({ is_staff: true })], false, new Set()), null, 'the team said it');
  assert.equal(findStored(r, [line({})], false, new Set(['a'])), null, 'already another line of mine');
  const file = { ...r, fileKey: 'k1' };
  assert.equal(findStored(file, [line({ file_url: '/files/k2' }), line({ id: 'b', file_url: '/files/k1' })], false, new Set())?.id, 'b');
});

test('the first try goes straight out; anything that may be a second one looks first', () => {
  const name = lineName('', 1_000_000);
  assert.equal(maySecond({ clientId: name, attempt: 1 }, new Set(), 1_000_100), false);
  assert.equal(maySecond({ clientId: name, attempt: 2 }, new Set(), 1_000_100), true);
  assert.equal(maySecond({ clientId: name, attempt: 1 }, new Set([name]), 1_000_100), true, 'a tap on «try again» counts from one');
  assert.equal(maySecond({ clientId: name, attempt: 1 }, new Set(), 1_060_000), true, 'restored after a reload');
});

test('stored with the answer lost, it is found and not sent again', async () => {
  for (const fault of ['lost', 502] as const) {
    const s = server([fault]);
    const box = boxId('own', 'support', `lost${fault}`);
    supportOut.setUser('u1');
    const heard: string[] = [];
    const off = onStored(box, (r) => heard.push(r.message.id));
    supportOut.text(box, lineName(''), 'my printer stopped');
    await until(() => heard.length === 1);
    assert.equal(s.lines.length, 1);
    assert.deepEqual(s.log, ['POST', 'GET']);
    assert.deepEqual(supportOut.of(box), []);
    off();
  }
});

test('never stored, it leaves again by itself, once', async () => {
  const s = server(['down']);
  const box = boxId('staff', 'support', 'down');
  supportOut.text(box, lineName(''), 'we are looking at it');
  await until(() => s.lines.length === 1 && supportOut.of(box).length === 0);
  assert.deepEqual(s.log, ['POST', 'GET', 'POST']);
});

test('the same words twice are two lines', async () => {
  const s = server(['lost']);
  const box = boxId('own', 'support', 'twice');
  supportOut.text(box, lineName(''), 'ok');
  supportOut.text(box, lineName(''), 'ok');
  await until(() => supportOut.of(box).length === 0);
  assert.equal(s.lines.length, 2);
});

test('news of my own line before its answer settles the waiting copy in the same turn', async () => {
  const s = server();
  const real = globalThis.fetch;
  let answer!: () => void;
  const held = new Promise<void>((ok) => (answer = ok));
  globalThis.fetch = (async (...a: Parameters<typeof fetch>) => {
    const r = await real(...a);
    await held;
    return r;
  }) as typeof fetch;
  const box = boxId('own', 'support', 'early');
  supportOut.text(box, lineName(''), 'first');
  await until(() => s.lines.length === 1);
  assert.equal(supportOut.of(box).length, 1);
  settleFrom(box, s.lines);
  assert.deepEqual(supportOut.of(box), []);
  answer();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(s.lines.length, 1);
});

test('unsent words wait under this outbox’s own name and their own account', async () => {
  server(['down']);
  const box = boxId('own', 'support', 'kept');
  supportOut.text(box, lineName(''), 'kept words');
  assert.ok([...kept.keys()].every((k) => k.startsWith('levonis.support.out.u1.')), [...kept.keys()].join());
  assert.equal(kept.size, 1);
  supportOut.setUser('u2');
  assert.deepEqual(supportOut.of(box), []);
  supportOut.setUser('u1');
  assert.equal(supportOut.of(box)[0]?.body, 'kept words');
  await until(() => supportOut.of(box).length === 0);
  assert.equal(kept.size, 0);
});
