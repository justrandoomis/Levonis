/**
 * THE BROWSER'S SIDE OF THE LIVE CHAT (DECISIONS row 390, src/lib/chatLive.ts):
 * when it opens, when it tries again and how soon, and when it gives up, over
 * a fake socket and a fake clock.
 *
 * Run: node --import tsx --test tests/chatLiveClient.test.ts
 */
import { beforeEach, test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { backoffMs, HIDDEN_CLOSE_MS, LiveConnection } from '../src/lib/chatLive';
import { CHAT_CLOSE_RENEW, CHAT_CLOSE_SIGNED_OUT, CHAT_PING, CHAT_PING_MS, CHAT_PONG, type ChatLiveEvent } from '../packages/contracts/src/chatLive';

class Page extends EventTarget { hidden = false; }
let page: Page;
let win: EventTarget;

class Socket {
  readyState = 0;
  sent: string[] = [];
  closedByUs = false;
  onopen: ((e: Event) => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onclose: ((e: CloseEvent) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  send(s: string) { this.sent.push(s); }
  close() { this.closedByUs = true; this.readyState = 2; }
  accept() { this.readyState = 1; this.onopen?.({} as Event); }
  say(data: unknown) { this.onmessage?.({ data: typeof data === 'string' ? data : JSON.stringify(data) } as MessageEvent); }
  end(code: number) { this.readyState = 3; this.onclose?.({ code } as CloseEvent); }
}

function start() {
  const sockets: Socket[] = [];
  const conn = new LiveConnection(() => 'wss://x/live', () => {
    const s = new Socket();
    sockets.push(s);
    return s as never;
  });
  const heard: ChatLiveEvent[] = [];
  const stop = conn.listen((e) => heard.push(e));
  return { sockets, conn, heard, stop, last: () => sockets.at(-1)! };
}
const look = (hidden: boolean) => { page.hidden = hidden; page.dispatchEvent(new Event('visibilitychange')); };

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_800_000_000_000 });
  page = new Page();
  win = new EventTarget();
  Object.assign(globalThis, { document: page, window: win });
});

test('the waits: half a second, doubling to thirty, each between half and all of itself', () => {
  assert.deepEqual([1, 2, 3, 6, 7, 50].map((n) => backoffMs(n, 1)), [500, 1000, 2000, 16_000, 30_000, 30_000]);
  assert.equal(backoffMs(3, 0), 1000);
  assert.equal(backoffMs(0, 1), 500);
});

test('it opens with the first listener, shares one socket, and closes a moment after the last leaves', () => {
  const t = start();
  const leave = t.conn.listen(() => {});
  assert.equal(t.sockets.length, 1);
  assert.equal(t.conn.getStatus(), 'connecting');
  t.last().accept();
  assert.equal(t.conn.getStatus(), 'live');
  t.stop();
  leave();
  mock.timers.tick(2_000);
  const back = t.conn.listen(() => {});
  mock.timers.tick(10_000);
  assert.deepEqual([t.sockets.length, t.last().closedByUs], [1, false], 'a page change keeps it');
  back();
  mock.timers.tick(3_001);
  assert.deepEqual([t.last().closedByUs, t.conn.getStatus()], [true, 'idle']);
  mock.timers.tick(120_000);
  assert.equal(t.sockets.length, 1);
});

test('events reach every listener; noise, and a listener that throws, stop nobody', () => {
  const t = start();
  const quiet = mock.method(console, 'error', () => {});
  t.conn.listen(() => { throw new Error('bad screen'); });
  const second: unknown[] = [];
  t.conn.listen((e) => second.push(e));
  t.last().accept();
  for (const noise of [CHAT_PONG, 'not json', 'null', '{}', '{"type":5}']) t.last().say(noise);
  t.last().say({ type: 'hello', at: 'now' });
  assert.deepEqual([t.heard.length, second.length], [1, 1]);
  quiet.mock.restore();
});

test('a drop is retried later and later; a connection that held starts the waits again', () => {
  const t = start();
  const random = mock.method(Math, 'random', () => 1);
  for (const wait of [500, 1000, 2000]) {
    t.last().end(1006);
    assert.equal(t.conn.getStatus(), 'down');
    const n = t.sockets.length;
    mock.timers.tick(wait - 1);
    assert.equal(t.sockets.length, n, `not before ${wait}`);
    mock.timers.tick(1);
    assert.equal(t.sockets.length, n + 1);
  }
  t.last().accept();
  mock.timers.tick(11_000);
  t.last().end(1006);
  const n = t.sockets.length;
  mock.timers.tick(500);
  assert.equal(t.sockets.length, n + 1);
  random.mock.restore();
});

test('signed out: no more tries, not by time, network or a look; a new listener later starts afresh', () => {
  const t = start();
  t.last().accept();
  t.last().end(CHAT_CLOSE_SIGNED_OUT);
  mock.timers.tick(600_000);
  win.dispatchEvent(new Event('online'));
  look(false);
  assert.deepEqual([t.sockets.length, t.conn.getStatus()], [1, 'down']);
  t.stop();
  t.conn.listen(() => {});
  assert.equal(t.sockets.length, 2);
});

test('renew reconnects at once; a server that renews again and again is met with waits, not a storm', () => {
  const t = start();
  t.last().accept();
  mock.timers.tick(60_000);
  t.last().say(CHAT_PONG);
  t.last().end(CHAT_CLOSE_RENEW);
  assert.equal(t.sockets.length, 2, 'at once');
  for (let i = 0; i < 20; i++) {
    const s = t.last();
    if (s.readyState === 0) { s.accept(); s.end(CHAT_CLOSE_RENEW); }
    mock.timers.tick(100);
  }
  assert.ok(t.sockets.length <= 6, `${t.sockets.length} sockets in two seconds`);
});

test('a connection that died silently is found by the ping and replaced', () => {
  const t = start();
  t.last().accept();
  mock.timers.tick(CHAT_PING_MS);
  assert.deepEqual(t.last().sent, [CHAT_PING]);
  t.last().say(CHAT_PONG);
  mock.timers.tick(CHAT_PING_MS);
  assert.equal(t.sockets.length, 1, 'answered: still the same');
  mock.timers.tick(10_000);
  assert.deepEqual([t.sockets[0].closedByUs, t.conn.getStatus()], [true, 'down']);
  mock.timers.tick(30_000);
  assert.equal(t.sockets.length, 2);
  t.sockets[0].say({ type: 'hello', at: 'late' });
  t.sockets[0].end(1006);
  assert.deepEqual([t.heard.length, t.sockets.length], [0, 2], 'the abandoned one is not listened to');
});

test('a handshake that never answers is given up', () => {
  const t = start();
  mock.timers.tick(15_000);
  assert.deepEqual([t.sockets[0].closedByUs, t.conn.getStatus()], [true, 'down']);
  mock.timers.tick(500);
  assert.equal(t.sockets.length, 2);
  t.last().accept();
  mock.timers.tick(15_000);
  assert.equal(t.last().closedByUs, false, 'one that answered is not');
});

test('a socket stuck in closing is replaced at the next ping', () => {
  const t = start();
  t.last().accept();
  t.last().readyState = 2;
  mock.timers.tick(CHAT_PING_MS);
  assert.equal(t.conn.getStatus(), 'down');
  mock.timers.tick(500);
  assert.equal(t.sockets.length, 2);
});

test('the network coming back checks an open connection at once instead of trusting it', () => {
  const t = start();
  t.last().accept();
  win.dispatchEvent(new Event('online'));
  assert.deepEqual(t.last().sent, [CHAT_PING]);
});

test('a hidden tab lets the socket go after five minutes and takes it back when looked at', () => {
  const t = start();
  t.last().accept();
  look(true);
  for (let gone = 0; gone < HIDDEN_CLOSE_MS - 5_000; gone += 5_000) {
    mock.timers.tick(5_000);
    t.last().say(CHAT_PONG);
  }
  assert.equal(t.last().closedByUs, false);
  mock.timers.tick(5_000);
  assert.equal(t.last().closedByUs, true);
  mock.timers.tick(600_000);
  assert.equal(t.sockets.length, 1, 'no retries nobody is looking at');
  look(false);
  assert.equal(t.sockets.length, 2);
});

test('with no WebSocket in the browser it says so and leaves the work to polling', () => {
  const g = globalThis as { WebSocket?: unknown };
  const had = g.WebSocket;
  delete g.WebSocket;
  const conn = new LiveConnection(() => 'wss://x/live');
  conn.listen(() => {});
  assert.equal(conn.getStatus(), 'down');
  g.WebSocket = had;
});
