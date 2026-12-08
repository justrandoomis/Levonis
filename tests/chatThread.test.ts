/**
 * The conversation screen's plain rules (DECISIONS row 390): what a line's
 * text becomes, how lines become rows, what counts as read, and how pages,
 * syncs and live events fold into one list.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emojiOnly, parseText, safeHref } from '../src/lib/chatText';
import { foldLines, mergeNewestPage } from '../src/lib/chatPaging';
import { buildRows, clockText, dayText, firstUnread, listTime, markBlocks, newestEvents, quoteNow, quoteOf, trueQuotes, newestSeen, unseenCount, type ChatLine, type Row } from '../src/lib/chatThread';

const kinds = (s: string) => parseText(s).filter((p) => p.t !== 'text');

test('addresses, phones and order ids become links, and the sentence around them stays text', () => {
  const p = parseText('شوف https://levonis-iq.com/products?a=1، والرقم 0783 845 5220. الطلب ord-7f3a21!');
  assert.deepEqual(p.map((x) => x.t), ['text', 'url', 'text', 'phone', 'text', 'order', 'text']);
  assert.equal(p[1].t === 'url' && p[1].href, 'https://levonis-iq.com/products?a=1');
  assert.equal(p[3].t === 'phone' && p[3].href, 'tel:+9647838455220');
  assert.equal(p[5].t === 'order' && p[5].id, 'ORD-7F3A21');
  // Nothing is lost or added: the pieces are the text.
  assert.equal(p.map((x) => x.v).join(''), 'شوف https://levonis-iq.com/products?a=1، والرقم 0783 845 5220. الطلب ord-7f3a21!');
});

test('only http and https, and never an address that hides its host', () => {
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'https://bank.com@evil.site', 'http://localhost', 'ftp://a.b']) assert.equal(safeHref(bad), null, bad);
  assert.equal(kinds('javascript:alert(1) data:text/html,<b>x</b>').length, 0);
  assert.equal(kinds('see www.example.com/a.')[0]?.v, 'www.example.com/a');
  assert.equal(kinds('(https://en.wikipedia.org/wiki/A_(b))')[0]?.v, 'https://en.wikipedia.org/wiki/A_(b)');
});

test('a price, a size or a long code is not a phone number', () => {
  for (const s of ['12,000 دينار', '120 80 60', '2026-12-08', '1234567890123', 'SN0783845522012345', 'xORD-7F3A21', '00000000000']) assert.deepEqual(kinds(s), [], s);
  assert.equal(kinds('٠٧٨٣٨٤٥٥٢٢٠')[0]?.t, 'phone');
  assert.equal(kinds('+49 170 1234567')[0]?.t, 'phone');
});

test('one to three emoji alone are drawn large', () => {
  assert.equal(emojiOnly('🔥'), 1);
  assert.equal(emojiOnly('👍🏽 ❤️'), 2);
  assert.equal(emojiOnly('👨‍👩‍👧‍👦🇮🇶😀'), 3);
  for (const s of ['😀😀😀😀', 'ok 👍', '3', '12', '', null]) assert.equal(emojiOnly(s), 0, String(s));
});

// ------------------------------------------------------------ rows

const T0 = new Date(2026, 11, 8, 12, 0, 0).getTime();
const line = (id: string, min: number, mine = false, more: Partial<ChatLine> = {}): ChatLine => ({
  id, sender_id: mine ? 'me' : 'them', mine, kind: 'text', body: id, fileUrl: null, created_at: new Date(T0 + min * 60_000).toISOString(), ...more,
});
const shape = (rows: Row[]) => rows.map((r) => (r.type === 'line' ? `${r.line.id}${r.first ? '^' : ''}${r.last ? '$' : ''}` : r.type));

test('lines of one person within five minutes are one group with one tail', () => {
  const rows = buildRows([line('a', 0), line('b', 2), line('c', 8), line('d', 9, true), line('s', 9.5, true, { system: true }), line('e', 10, true)], null);
  assert.deepEqual(shape(rows), ['day', 'a^', 'b$', 'c^$', 'd^$', 's^$', 'e^$']);
});

test('the divider stands before the first unread line of the other side and does not move', () => {
  const at = { unreadBefore: line('x', 1).created_at, openedAt: line('x', 5).created_at };
  const lines = [line('a', 0), line('b', 2, true), line('c', 3), line('d', 4)];
  assert.deepEqual(shape(buildRows(lines, at)), ['day', 'a^$', 'b^$', 'new', 'c^', 'd$']);
  // A line that arrives while the thread is open is not «new messages».
  assert.equal(firstUnread([line('a', 0), line('z', 9)], at), -1);
  assert.equal(firstUnread(lines, null), -1);
  // Never read at all: everything of theirs is new.
  assert.equal(firstUnread(lines, { ...at, unreadBefore: null }), 0);
});

test('a new day has its header and starts a new group; the row keeps the name it was sent under', () => {
  const rows = buildRows([line('a', 0), line('b', 60 * 24 - 719, true, { client_id: 'mine1' }), line('c', 60 * 24 - 718, true)], null);
  assert.deepEqual(shape(rows), ['day', 'a^$', 'day', 'b^', 'c$']);
  assert.equal(rows[3].key, 'mine1');
});

test('only the newest event of an order carries its card', () => {
  const card = (ref: string) => ({ system: true, card: { type: 'order', kind: 'order_card', ref, original: {}, current: { status: '', actions: [] } } as ChatLine['card'] });
  assert.deepEqual([...newestEvents([line('a', 0, false, card('1')), line('b', 1, false, card('2')), line('c', 2, false, card('1'))])].sort(), ['b', 'c']);
});

test('read is the newest of their lines whose bottom edge is in view, found without measuring every line', () => {
  const lines = Array.from({ length: 1000 }, (_, i) => line(String(i), i, i % 2 === 1));
  let asked = 0;
  const bottom = (i: number) => (asked++, (i + 1) * 50);
  assert.equal(newestSeen(lines, bottom, 505), lines[8].created_at); // 0..9 are in view; 9 is mine
  assert.ok(asked <= 11, `${asked} measurements`);
  assert.equal(newestSeen(lines, bottom, 40), null);
  assert.equal(unseenCount(lines.slice(0, 10), lines[4].created_at), 2);
});

// ------------------------------------------------------------ folding

test('a change replaces its line in place; untouched lines and lists keep their identity', () => {
  const now = [line('a', 0), line('b', 1), line('c', 2)];
  assert.equal(foldLines(now, [{ ...now[1] }], true), now);
  const edited = foldLines(now, [{ ...now[1], body: 'new', edited: true }], true);
  assert.equal(edited[1].body, 'new');
  assert.equal(edited[0], now[0]);
  assert.equal(edited[2], now[2]);
});

test('lines land in the server order whichever road they came by, and an old line does not appear without its neighbours', () => {
  const now = [line('b', 1), line('d', 3)];
  assert.deepEqual(foldLines(now, [line('e', 4), line('c', 2), line('e', 4)], true).map((m) => m.id), ['b', 'c', 'd', 'e']);
  assert.equal(foldLines(now, [line('a', 0)], true), now);
  assert.deepEqual(foldLines(now, [line('a', 0)], false).map((m) => m.id), ['a', 'b', 'd']);
});

test('an answer without the sender name keeps the one on screen', () => {
  const now = [line('a', 0, true, { client_id: 'k' })];
  assert.equal(foldLines(now, [line('a', 0, true)], false), now);
  assert.equal(foldLines(now, [line('a', 0, true, { body: 'x' })], false)[0].client_id, 'k');
});

test('after a gap the list restarts from the page and keeps what came live after it', () => {
  const r = mergeNewestPage([line('a', 0), line('z', 99)], [line('x', 50), line('y', 51)], true);
  assert.deepEqual([r.reset, r.messages.map((m) => m.id)], [true, ['x', 'y', 'z']]);
});

test('one line that came by itself does not bridge a hole: the list and the page meet at the page\'s oldest line', () => {
  const known = [line('a', 0), line('b', 1), line('z', 60)];
  const page = [line('x', 50), line('y', 51), line('z', 60)];
  const r = mergeNewestPage(known, page, true);
  assert.deepEqual([r.reset, r.messages.map((m) => m.id)], [true, ['x', 'y', 'z']]);
  // Its oldest line is here, but came over the socket after the last moment the list was known to be whole.
  assert.equal(mergeNewestPage([line('a', 0), line('x', 50)], page, true, line('b', 1).created_at).reset, true);
  assert.equal(mergeNewestPage([line('a', 0), line('x', 50)], page, true, line('x', 50).created_at).reset, false);
});

// ------------------------------------------------------------ quotes

test('a quote says what its line says now, whether the line is loaded or only came by', () => {
  const said = line('a', 0);
  const answer = line('b', 1, true, { reply_to: quoteOf({ ...said, body: 'secret' }) });
  const gone = { ...said, body: null, deleted: true };
  for (const lines of [trueQuotes([gone, answer]), trueQuotes([answer], [gone])]) {
    const q = lines[lines.length - 1].reply_to!;
    assert.deepEqual([q.deleted, q.body, q.id], [true, '', 'a']);
  }
  const edited = trueQuotes([{ ...said, body: 'x'.repeat(139) + '👍👍', edited: true }, answer]);
  assert.equal(edited[1].reply_to!.body, 'x'.repeat(139) + '👍', 'cut by character, as the server does');
  assert.equal(trueQuotes(edited), edited, 'nothing to correct is nothing to draw');
  assert.equal(quoteOf(line('p', 2, false, { kind: 'image', body: 'a caption' })).body, '');
  // An answer not sent yet: the words only while the line is loaded.
  assert.equal(quoteNow(answer.reply_to!, [gone]).deleted, true);
  assert.equal(quoteNow(answer.reply_to!, []).body, '');
});

// ------------------------------------------------------------ times

test('times and days: Latin digits everywhere, Sorani never in Arabic', () => {
  const at = (d: number, h = 21) => new Date(2026, 11, 8 + d, h, 6).toISOString();
  assert.equal(clockText(at(0), 'ckb'), '21:06');
  assert.match(clockText(at(0), 'en'), /^9:06\sPM$/);
  assert.match(clockText(at(0), 'ar'), /^9:06/);
  assert.deepEqual(['ar', 'en', 'ckb'].map((l) => dayText(at(0), l, T0)), ['اليوم', 'Today', 'ئەمڕۆ']);
  assert.deepEqual(['ar', 'en', 'ckb'].map((l) => dayText(at(-1), l, T0)), ['أمس', 'Yesterday', 'دوێنێ']);
  assert.deepEqual([dayText(at(-3), 'en', T0), dayText(at(-3), 'ckb', T0)], ['Saturday', 'شەممە']);
  assert.equal(dayText(at(-30), 'ckb', T0), '8ی تشرینی دووەم');
  assert.match(dayText(at(-400), 'en', T0), /2025/);
  assert.equal(listTime(at(-1), 'en', T0), 'Yesterday');
  assert.equal(listTime(null, 'en', T0), '');
});

test('a line never changes blocks: pages above start their own, and the last one grows until it is full', () => {
  const starts = new Set<string>();
  const keys = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `m${from + i}`);
  const blocks = (all: string[]) => {
    markBlocks(all, starts);
    let at = '';
    return new Map(all.map((k) => [k, (at = starts.has(k) ? k : at)]));
  };
  let shown = keys(100, 140);
  let before = blocks(shown);
  assert.equal(new Set(before.values()).size, 1);
  for (const next of [keys(100, 141), keys(60, 141), keys(60, 185), keys(20, 190), keys(0, 260)]) {
    const after = blocks(next);
    for (const [k, b] of before) assert.equal(after.get(k), b, `${k} moved`);
    before = after;
    shown = next;
  }
  const sizes = [...new Set(before.values())].map((b) => shown.filter((k) => before.get(k) === b).length);
  assert.ok(Math.max(...sizes) <= 40, sizes.join());
});
