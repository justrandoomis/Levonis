/** A ticket's line is stored once: every try carries the same client_id (DECISIONS row 390, src/lib/supportOutbox.ts). */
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

const { boxId, onStored, pathsOf, settleFrom, supportOut } = await import('../src/lib/supportOutbox');
const { drawnLines } = await import('../src/lib/useSupportThread');
const { newClientId } = await import('../src/lib/chatCards');
type Line = { id: string; body: string; is_staff: boolean; created_at: string; kind?: 'text' | 'image'; file_url?: string | null; client_id: string | null };

let made = 0;
/** The ticket's routes: one line per client_id, and a repeat is answered with it, as on the real server. `lost`: stored, and the answer never arrives. */
function server(script: Array<'lost' | 'down' | 502> = []) {
  const lines: Line[] = [];
  const log: string[] = [];
  const names: string[] = [];
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const s = script.shift();
    if (s === 'down') throw new TypeError('offline');
    log.push(method);
    if (method === 'GET') return answer(200, { messages: lines });
    const body = JSON.parse(String(init?.body)) as { body?: string; fileKey?: string; client_id: string };
    assert.match(body.client_id, /^[A-Za-z0-9_-]{8,64}$/, 'a name the server takes');
    names.push(body.client_id);
    const had = lines.find((l) => l.client_id === body.client_id);
    const line: Line = had ?? { id: `m${(made += 1)}`, client_id: body.client_id, body: body.body ?? '', is_staff: String(url).includes('/admin/'), created_at: new Date().toISOString(), kind: 'text', file_url: null };
    if (!had) lines.push(line);
    if (s === 'lost') throw new TypeError('reset');
    if (s === 502) return answer(502, { error: 'x' });
    return answer(200, { message: line, ticket_state: 'waiting_staff', ...(had ? { replayed: true } : {}) });
  }) as typeof fetch;
  return { lines, log, names };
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

test('stored with the answer lost, it is sent again under the same name and is still one line', async () => {
  for (const fault of ['lost', 502] as const) {
    const s = server([fault]);
    const box = boxId('own', 'support', `lost${fault}`);
    supportOut.setUser('u1');
    const heard: string[] = [];
    const off = onStored(box, (r) => heard.push(r.message.id));
    supportOut.text(box, newClientId(), 'my printer stopped');
    await until(() => heard.length === 1);
    assert.equal(s.lines.length, 1);
    assert.deepEqual(s.log, ['POST', 'POST'], 'the thread is not read first');
    assert.equal(new Set(s.names).size, 1);
    assert.deepEqual(supportOut.of(box), []);
    off();
  }
});

test('never stored, it leaves again by itself, once', async () => {
  const s = server(['down']);
  const box = boxId('staff', 'support', 'down');
  supportOut.text(box, newClientId(), 'we are looking at it');
  await until(() => s.lines.length === 1 && supportOut.of(box).length === 0);
  assert.deepEqual(s.log, ['POST']);
});

test('the same words twice are two lines', async () => {
  const s = server(['lost']);
  const box = boxId('own', 'support', 'twice');
  supportOut.text(box, newClientId(), 'ok');
  supportOut.text(box, newClientId(), 'ok');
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
  supportOut.text(box, newClientId(), 'first');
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
  supportOut.text(box, newClientId(), 'kept words');
  assert.ok([...kept.keys()].every((k) => k.startsWith('levonis.support.out.u1.')), [...kept.keys()].join());
  assert.equal(kept.size, 1);
  supportOut.setUser('u2');
  assert.deepEqual(supportOut.of(box), []);
  supportOut.setUser('u1');
  assert.equal(supportOut.of(box)[0]?.body, 'kept words');
  await until(() => supportOut.of(box).length === 0);
  assert.equal(kept.size, 0);
});

test('«try again» on a refused line keeps its name, and its bubble keeps its key once stored', async () => {
  const s = server();
  const real = globalThis.fetch;
  const names: string[] = [];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    names.push((JSON.parse(String(init?.body)) as { client_id: string }).client_id);
    return new Response(JSON.stringify({ error: 'no' }), { status: 400, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const box = boxId('staff', 'support', 'again');
  supportOut.text(box, newClientId(), 'refused once');
  await until(() => supportOut.of(box)[0]?.state === 'failed');
  const [before] = drawnLines([], supportOut.of(box), true);
  globalThis.fetch = real;
  supportOut.retry(before.key);
  await until(() => supportOut.of(box).length === 0);
  assert.deepEqual(s.names, names);
  assert.equal(drawnLines(s.lines, [], true)[0].key, before.key);
});
