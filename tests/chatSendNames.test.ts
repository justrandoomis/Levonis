/** One intention is one send (DECISIONS row 390): src/lib/sendNames.ts, and whose session a waiting line leaves under. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SendNames, supportMessages } from '../src/lib/sendNames';

const err = (status: number) => Object.assign(new Error('x'), { status });

/** Stores each name once, as the real routes do. `lost`: stored, and the answer never arrives. */
function server(script: Array<'lost' | number>) {
  const stored: string[] = [];
  return {
    stored,
    go: async (name: string) => {
      const s = script.shift();
      if (typeof s === 'number') throw err(s);
      if (!stored.includes(name)) stored.push(name);
      if (s === 'lost') throw err(0);
      return name;
    },
  };
}

test('a tap repeated after a lost answer is one card; two cards that were meant are two', async () => {
  const s = server(['lost']);
  const names = new SendNames();
  await assert.rejects(names.send('product p1', s.go));
  await names.send('product p1', s.go);
  assert.equal(s.stored.length, 1);
  await names.send('product p1', s.go);
  assert.equal(s.stored.length, 2, 'answered, so the next one is meant');
});

test('a refusal, another card and a long pause each end the old name', async () => {
  let now = 0;
  const names = new SendNames(1000, () => now);
  const used: string[] = [];
  const go = (status: number) => (name: string) => (used.push(name), Promise.reject(err(status)));
  for (const [what, status] of [['a', 400], ['a', 500], ['b', 500], ['a', 500]] as const) await names.send(what, go(status)).catch(() => {});
  now = 5000;
  await names.send('a', go(500)).catch(() => {});
  const [first, second, other, again, late] = used;
  assert.equal(again, second);
  assert.equal(new Set([first, second, other, late]).size, 4);
});

test('duplicate support submissions share one request before the ticket exists', async () => {
  let calls = 0;
  const send = supportMessages(async () => {
    calls++;
    return { ticket: { id: 'new-ticket' } } as never;
  }, body => body);
  assert.deepEqual(await Promise.all([send('Where is my order?', null), send('Where is my order?', null)]), ['new-ticket', 'new-ticket']);
  assert.equal(calls, 1);
  await send('Where is my order?', 'new-ticket');
  assert.equal(calls, 2);
});

test('a message to support is stored once, at the door it first went to', async () => {
  const tickets = new Map<string, string[]>(); // ticket → the names of its lines
  let lose = 1;
  const post = async (path: string, data: unknown) => {
    const b = data as { idempotencyKey?: string; client_id?: string };
    const id = b.idempotencyKey ? `t_${b.idempotencyKey}` : path.split('/')[4];
    const name = b.idempotencyKey ?? b.client_id;
    assert.match(String(name), /^[A-Za-z0-9_-]{8,64}$/);
    const lines = tickets.get(id) ?? [];
    tickets.set(id, lines.includes(name!) ? lines : [...lines, name!]);
    if (lose-- > 0) throw err(0);
    return { ticket: { id } } as never;
  };
  const send = supportMessages(post, (b) => b);
  await assert.rejects(send('the printer stops', null));
  // The sheet was opened again meanwhile and found the ticket the lost answer had made.
  const id = await send('the printer stops', [...tickets.keys()][0]);
  assert.deepEqual([...tickets].map(([t, lines]) => [t, lines.length]), [[id, 1]]);
  lose = 1;
  await assert.rejects(send('and it smells', id));
  await send('and it smells', id);
  assert.equal(tickets.get(id)!.length, 2);
  await send('and it smells', id);
  assert.equal(tickets.get(id)!.length, 3, 'said again on purpose');
});

// ------------------------------------------------------------ whose session

class Store {
  map = new Map<string, string>();
  get length() { return this.map.size; }
  key(i: number) { return [...this.map.keys()][i] ?? null; }
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { this.map.set(k, v); }
  removeItem(k: string) { this.map.delete(k); }
}

test('what account A left waiting never leaves under the session of B: not its words, not its file, in chat or support', async (t) => {
  let cookie = 'A';
  let online = false;
  const sent: string[] = [];
  const out = (path: string) => {
    if (!online) throw new TypeError('offline');
    sent.push(`${cookie} ${path}`);
  };
  class Xhr {
    status = 200;
    responseText = JSON.stringify({ key: 'k', url: '/files/k' });
    upload = {};
    onload?: () => void;
    onerror?: () => void;
    open() {}
    setRequestHeader() {}
    abort() {}
    send() {
      try {
        out('/api/uploads');
        queueMicrotask(() => this.onload?.());
      } catch {
        queueMicrotask(() => this.onerror?.());
      }
    }
  }
  const page = Object.assign(new EventTarget(), { setTimeout, clearTimeout, location: { origin: 'http://x', protocol: 'http:', host: 'x' } });
  Object.assign(globalThis, {
    localStorage: new Store(), sessionStorage: new Store(), window: page, WebSocket: class {}, XMLHttpRequest: Xhr,
    document: Object.assign(new EventTarget(), { hidden: false }),
    fetch: async (path: string) => {
      out(path);
      return new Response(JSON.stringify({ success: true, id: 'm1' }), { headers: { 'content-type': 'application/json' } });
    },
  });
  const { adoptChatUser, outbox } = await import('../src/lib/chatRuntime');
  const { adoptSupportUser, boxId, supportOut } = await import('../src/lib/supportOutbox');
  const { adoptAssistOwner } = await import('../src/lib/assistOwner');
  t.after(() => {
    adoptChatUser(null);
    supportOut.setUser(null);
  });
  const file = () => new File(['x'], 'a.pdf', { type: 'application/pdf' });
  const ticket = boxId('own', 'support', 't1');
  const rest = () => new Promise((ok) => setTimeout(ok, 60));

  adoptAssistOwner('A');
  adoptChatUser('A');
  adoptSupportUser('A');
  outbox.text('c1', 'chat-text-1', 'words of A');
  outbox.files('c1', [{ clientId: 'chat-file-1', file: file(), kind: 'file' }]);
  supportOut.text(ticket, 'help-text-1', 'words of A');
  supportOut.files(ticket, [{ clientId: 'help-file-1', file: file(), kind: 'image' }]);
  await rest();
  assert.deepEqual([...outbox.of('c1'), ...supportOut.of(ticket)].map((e) => e.state), Array(4).fill('waiting'));

  online = true;
  for (const who of ['', 'B']) {
    cookie = who;
    adoptAssistOwner(who || null);
    page.dispatchEvent(new Event('online')); // every waiting line tries at once
    await rest();
    assert.deepEqual(sent, [], `signed in as «${who}»`);
  }
  assert.equal(outbox.of('c1').length + supportOut.of(ticket).length, 4, 'they wait for their writer');

  cookie = 'A';
  adoptAssistOwner('A');
  page.dispatchEvent(new Event('online'));
  for (let i = 0; i < 20 && (outbox.of('c1').length || supportOut.of(ticket).length); i++) await rest();
  assert.equal(sent.length, 6, sent.join());
  assert.ok(sent.every((s) => s.startsWith('A ')));
});
