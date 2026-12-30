/**
 * THE LIST OF CONVERSATIONS AND THE THREAD'S SMALL RULES (DECISIONS row 390):
 * what a live event does to a row, what a row says, the subject of a support
 * message, the swipe, the picture viewer, the keyboard, and the languages.
 * Run: TZ=UTC node --import tsx --test tests/chatList.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { ChatLiveEvent } from '../packages/contracts/src/chatLive';
import { applyListEvent, findChats, listPreview, subjectOf, type ChatListRow } from '../src/lib/chatList';
import type { ChatLine } from '../src/lib/chatThread';
import { SWIPE_COMMIT, SWIPE_MAX, swipeOffset } from '../src/components/chat/thread/useBubbleGestures';
import { panLimit, viewerStep } from '../src/components/chat/thread/PhotoViewer';
import { keyboardFit } from '../src/components/chat/thread/useKeyboardFit';
import { CHAT_WORDS } from '../src/components/chat/thread/words';
import { withFreshPage } from '../src/components/merchant/inbox/MerchantInbox';
import type { InboxThread } from '../src/components/merchant/inbox/merchantInboxApi';

const at = (m: number) => new Date(Date.UTC(2026, 11, 8, 10, m)).toISOString();
const row = (id: string, m: number | null, extra: Partial<ChatListRow> = {}): ChatListRow => ({
  id, last_message: 'x', last_at: m === null ? null : at(m), unread: 0, other_username: null, other_name: id, last_kind: 'text', last_mine: false, last_read: false, ...extra,
});
const line = (m: number, extra: Partial<ChatLine> = {}): ChatLine => ({
  id: `m${m}`, sender_id: 'u', mine: false, kind: 'text', body: 'hello', fileUrl: null, created_at: at(m), ...extra,
});
const event = (type: 'message' | 'change', chat: string, m: ChatLine | null): ChatLiveEvent => ({ type, chat_id: chat, message_id: m?.id ?? 'm', message: m, at: at(59) });

test('a line moves its conversation to the top and counts once', () => {
  const rows = [row('a', 5), row('b', 3), row('c', null)];
  const first = applyListEvent(rows, event('message', 'b', line(6)));
  assert.deepEqual(first.rows.map((r) => r.id), ['b', 'a', 'c']);
  assert.equal(first.rows[0].unread, 1);
  assert.equal(first.ask, false);
  // The same news again, or a list that was read with the line already in it.
  const again = applyListEvent(first.rows, event('message', 'b', line(6)));
  assert.equal(again.rows, first.rows, 'nothing changed, so nothing is drawn again');
  assert.deepEqual(rows.map((r) => r.id), ['a', 'b', 'c'], 'the rows given are not touched');
});

test('my own line is not unread, and is seen when the other side reads that far', () => {
  const sent = applyListEvent([row('a', 1, { unread: 2 })], event('message', 'a', line(4, { mine: true }))).rows;
  assert.equal(sent[0].unread, 2);
  assert.equal(sent[0].last_mine, true);
  const read = (m: number): ChatLiveEvent => ({ type: 'read', chat_id: 'a', user_id: 'u', read_at: at(m), at: at(m) });
  assert.equal(applyListEvent(sent, read(3)).rows, sent, 'read up to an earlier line');
  assert.equal(applyListEvent(sent, read(4)).rows[0].last_read, true);
});

test('what an event cannot say is asked of the server', () => {
  const rows = [row('a', 5, { unread: 1 })];
  assert.equal(applyListEvent(rows, event('message', 'new', line(6))).ask, true, 'a conversation not in the list');
  assert.equal(applyListEvent(rows, event('message', 'a', null)).ask, true, 'a card, sent without its content');
  assert.equal(applyListEvent(rows, event('change', 'a', line(2, { deleted: true, body: null }))).ask, true, 'an unsent line the count may hold');
  const withdrawn = applyListEvent(rows, event('change', 'a', line(5, { deleted: true, body: null })));
  assert.equal(withdrawn.ask, true);
  assert.equal(withdrawn.rows[0].last_message, '', 'the preview is hidden even before the unread recount returns');
  assert.equal(applyListEvent(rows, { type: 'typing', chat_id: 'a', typing: true, ttl_ms: 6000, at: at(1) }).rows, rows);
});

test('an edit changes the row only when it is the last line', () => {
  const rows = [row('a', 5)];
  assert.equal(applyListEvent(rows, event('change', 'a', line(5, { body: 'fixed' }))).rows[0].last_message, 'fixed');
  assert.equal(applyListEvent(rows, event('change', 'a', line(4, { body: 'old' }))).rows, rows);
  assert.equal(applyListEvent(rows, event('change', 'a', line(5, { deleted: true, body: null }))).rows[0].last_kind, 'deleted');
});

test('a row names an attachment in words and keeps its caption', () => {
  assert.deepEqual(listPreview(row('a', 1, { last_kind: 'image', last_message: '📷' })), { what: 'image', text: '' });
  assert.deepEqual(listPreview(row('a', 1, { last_kind: 'image', last_message: 'the corner' })), { what: 'image', text: 'the corner' });
  assert.deepEqual(listPreview(row('a', 1, { last_message: '📷' })), { what: '', text: '📷' }, 'an emoji somebody wrote is what they wrote');
  assert.equal(listPreview(row('a', 1, { last_kind: 'deleted', last_message: '' })).what, 'deleted');
  assert.equal(listPreview(row('a', null, { last_kind: null, last_message: null })).what, 'empty');
  assert.deepEqual(listPreview(row('a', 1, { last_kind: undefined, last_message: '🎤' })), { what: '', text: '🎤' }, 'an older server');
});

test('one user can buy, sell, contact the team and keep a personal thread apart', () => {
  const store = { name: 'متجر أحمد', mine: false, logoUrl: null };
  const buyer = row('purchase', 9, { store, order_id: 'ORD-123', unread: 1, context_type: 'store_order' });
  const seller = row('sale', 7, { store: { ...store, mine: true }, other_username: 'moh', context_type: 'request' });
  const dm = row('personal', 5, { last_message: 'متـى التّسليم؟', unread: 2 });
  const team = row('platform', 2, { order_id: 'ORD-98', context_type: '' });
  const list = [buyer, seller, dm, team];
  assert.deepEqual(findChats(list, 'buying', 'احمد'), [buyer]);
  assert.deepEqual(findChats(list, 'selling', '@MOH'), [seller]);
  assert.deepEqual(findChats(list, 'selling', 'ORD-123'), []);
  assert.deepEqual(findChats(list, 'orders', ''), [buyer, team]);
  assert.deepEqual(findChats(list, 'orders', '#ord-١٢٣'), [buyer]);
  assert.deepEqual(findChats(list, 'direct', ''), [dm]);
  assert.deepEqual(findChats(list, 'unread', ''), [buyer, dm]);
  assert.deepEqual(findChats(list, 'all', 'متى التسليم'), [dm]);
  assert.deepEqual(findChats(list, 'unread', 'ORD-98'), []);
  assert.deepEqual(findChats(list, 'all', ' '), list);
});

test('quick replies fill the draft and require the send button', () => {
  const widget = readFileSync('src/components/chat/thread/Composer.tsx', 'utf8');
  const section = widget.slice(widget.indexOf('data-chat-suggestions'), widget.indexOf('data-chat-reply='));
  assert.match(section, /change\(s\)/);
  assert.doesNotMatch(section, /onSend\(/);
});

test('a support message names itself', () => {
  assert.equal(subjectOf('  الطابعة لا تعمل \n رقم الطلب 12'), 'الطابعة لا تعمل');
  assert.equal(subjectOf('hi\nmy printer is broken'), 'hi my printer is broken', 'a first line too short for the API takes the next');
  const long = subjectOf('one two three four five six seven eight nine ten eleven twelve thirteen fourteen');
  assert.ok(Array.from(long).length <= 61 && long.endsWith('…') && !/\s…$/.test(long), long);
  assert.ok(subjectOf('a b c').length >= 3);
});

test('the swipe follows the finger, resists past the point of no return, and stops', () => {
  assert.equal(swipeOffset(-30), 0, 'the other direction does nothing');
  assert.equal(swipeOffset(30), 30);
  assert.equal(swipeOffset(SWIPE_COMMIT), SWIPE_COMMIT);
  assert.ok(swipeOffset(60) > SWIPE_COMMIT && swipeOffset(60) < 60);
  assert.equal(swipeOffset(500), SWIPE_MAX);
});

test('the viewer turns like a page in both directions of reading, and a zoomed picture keeps its edges', () => {
  assert.equal(viewerStep(-80, false), 1);
  assert.equal(viewerStep(80, true), 1);
  assert.equal(viewerStep(-80, true), -1);
  assert.equal(viewerStep(20, true), 0);
  assert.equal(panLimit(300, 400, 1), 0);
  assert.equal(panLimit(300, 400, 2), 100);
});

test('the keyboard is told from a toolbar and from a zoom', () => {
  assert.deepEqual(keyboardFit(844, { height: 508, offsetTop: 120, scale: 1 }), { height: 508, top: 120 });
  assert.equal(keyboardFit(844, { height: 790, offsetTop: 0, scale: 1 }), null, 'a browser bar');
  assert.equal(keyboardFit(844, { height: 420, offsetTop: 0, scale: 2 }), null, 'pinched in');
  assert.equal(keyboardFit(844, { height: 0, offsetTop: 0, scale: 1 }), null, 'transient zero size');
  assert.deepEqual(keyboardFit(812, { height: 409.8, offsetTop: -3, scale: 1 }), { height: 410, top: 0 }, 'elastic overscroll');
});

test('the inbox keeps the pages below a fresh first page, with nothing twice', () => {
  const t = (id: string, m: number) => ({ id, last_message_at: at(m) }) as InboxThread;
  const prev = [t('a', 9), t('b', 8), t('c', 7), t('d', 6)];
  assert.deepEqual(withFreshPage(prev, [t('d', 10), t('a', 9)], true).map((x) => x.id), ['d', 'a', 'b', 'c']);
  assert.deepEqual(withFreshPage(prev, [t('a', 9)], false).map((x) => x.id), ['a'], 'the server says that is all');
});

test('every word of the conversation is written in all three languages, and no Sorani slot carries the Arabic', () => {
  const same = new Set(['reply']);
  for (const [key, ar] of Object.entries(CHAT_WORDS.ar)) {
    const en = CHAT_WORDS.en[key as keyof typeof CHAT_WORDS.en];
    const ckb = CHAT_WORDS.ckb[key as keyof typeof CHAT_WORDS.ckb];
    assert.ok(en && ckb, key);
    if (!same.has(key)) assert.notDeepEqual(String(ckb), String(ar), `${key}: the Arabic in the Sorani slot`);
  }
});

test('the list keeps its permanent support entries and never files a second ticket', () => {
  const page = readFileSync('src/pages/Chats.tsx', 'utf8');
  const entries = ['sellers', 'contact', 'assistant'].map(key => page.indexOf(`data-testid="chats-${key}"`));
  assert.ok(entries[0] > 0 && entries[0] < entries[1] && entries[1] < entries[2] && entries[2] < page.indexOf('{listBody}'),
    'sellers, support and bot stay above every list state');
  const sheet = readFileSync('src/components/chat/list/SupportSheet.tsx', 'utf8');
  assert.match(sheet, /find\(\(t\) => t\.state !== 'resolved'\)/, 'the open ticket is reused');
  assert.match(sheet, /if \(lock\.current\) return;/, 'a double tap is one message');
  assert.match(sheet, /\/support\?tab=tickets&ticket=\$\{encodeURIComponent\(id\)\}/, 'sending lands in that conversation');
});
