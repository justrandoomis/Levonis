/**
 * THE LIVE DESK (DECISIONS row 390): the queue does not move under a pointer,
 * the people waiting come first, and the words around it are right.
 *
 * Run: TZ=UTC node --import tsx --test tests/deskLive.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './fixtures/d1';
import { heldRows, waitingFirst } from '../src/components/adminSupport/deskList';
import { tabStopId } from '../src/components/adminSupport/DeskSplit';
import { CONSOLE_STRINGS } from '../src/components/adminSupport/strings';
import { ticketSubject } from '../src/lib/ticketSubject';

const code = (p: string) => readFileSync(join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const row = (id: string, unread = 0) => ({ id, unread });
const waits = (r: { unread: number }) => r.unread > 0;

test('HELD — a burst changes the counts in place, moves no row, and says how many wait', () => {
  const shown = [row('a', 1), row('b'), row('c'), row('d')];
  const next = [row('d', 2), row('c', 1), row('new', 1), row('a', 3), row('b')];
  const held = heldRows(shown, next, true, waits);
  assert.deepEqual(held.rows.map((r) => r.id), ['a', 'b', 'c', 'd']);
  assert.deepEqual(held.rows.map((r) => r.unread), [3, 0, 1, 2], 'the data in the rows is the newest');
  assert.equal(held.news, 3, 'd, c and the new one; a was already waiting on top');
  assert.deepEqual(heldRows(shown, next, false, waits), { rows: next, news: 0 });
});

test('HELD — a row that was read and left «غير المقروءة» stays until the order is let go', () => {
  const shown = [row('a', 1), row('b', 1)];
  assert.deepEqual(heldRows(shown, [row('b', 1)], true, waits).rows.map((r) => r.id), ['a', 'b']);
});

test('WAITING FIRST keeps the order the server gave inside each half', () => {
  assert.deepEqual(waitingFirst([row('pro'), row('old', 1), row('x'), row('new', 1)], waits).map((r) => r.id), ['old', 'new', 'pro', 'x']);
});

test('KEYBOARD — one Tab stop: the open row, else the first', () => {
  assert.equal(tabStopId(['a', 'b'], 'b'), 'b');
  assert.equal(tabStopId(['a', 'b'], 'gone'), 'a');
  assert.equal(tabStopId([], null), null);
  const split = code('src/components/adminSupport/DeskSplit.tsx');
  // A dialog's keys, a used key and a word still being composed never move the desk.
  assert.match(split, /e\.defaultPrevented \|\| e\.nativeEvent\.isComposing \|\| !e\.currentTarget\.contains\(target\)/);
  for (const l of ['ar', 'en', 'ckb'] as const) assert.match(CONSOLE_STRINGS[l].keysHint, /Enter[\s\S]*Esc[\s\S]*Alt\+↓/);
});

test('LIVE — both queues and both threads follow the socket, with a timer only as the fallback', () => {
  for (const p of ['src/components/adminSupport/MessagesDesk.tsx', 'src/components/adminSupport/TicketsDesk.tsx']) {
    assert.match(code(p), /useDeskNews\(/, p);
    assert.doesNotMatch(code(p), /setInterval|pollWhileVisible/, p);
  }
  const news = code('src/components/adminSupport/useDeskNews.ts');
  assert.match(news, /useLiveEvents\([\s\S]*'desk'\s*\)/);
  assert.match(news, /useLiveSync\([\s\S]*channel: 'desk'/);
});

test('SORANI — no console label is the Arabic one', () => {
  const same = (Object.keys(CONSOLE_STRINGS.ar) as Array<keyof typeof CONSOLE_STRINGS.ar>).filter((k) => {
    const ar = CONSOLE_STRINGS.ar[k];
    const ckb = CONSOLE_STRINGS.ckb[k];
    return typeof ar === 'function' ? (ar as (n: number) => string)(3) === (ckb as (n: number) => string)(3) : ar === ckb;
  });
  assert.deepEqual(same, []);
});

test('SUBJECT — optional: the start of the message, cut between words, inside the server’s limits', () => {
  assert.equal(ticketSubject('  عنوان ', 'نص الرسالة'), 'عنوان');
  assert.equal(ticketSubject('', '  الطابعة\nما تسحب  '), 'الطابعة ما تسحب');
  const long = ticketSubject('', 'كلمة '.repeat(60));
  assert.ok([...long].length <= 61 && long.endsWith('…') && !long.includes(' …'));
  assert.ok([...ticketSubject('', 'x'.repeat(300))].length <= 61, 'one long word is cut');
  assert.ok(!ticketSubject('', '😀'.repeat(80)).includes('\ufffd') && !/[\ud800-\udbff]…$/.test(ticketSubject('', '😀'.repeat(80))));
  // The shortest message the server takes is five characters; its subject is at least three.
  assert.ok(ticketSubject('', 'a   b').length >= 3);
});
