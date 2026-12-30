/**
 * THE CLIENT HALF OF THE SUPPORT CONSOLE — the part the owner actually sees.
 *
 * The recurring failure in this project is a server fix whose screen never
 * uses it. tests/supportConsole.test.ts proves the routes; this file proves
 * the screens are wired to them and keep the promises the owner asked for:
 *
 *   «شريط الكتابة غير ثابت في الأسفل»        → the composer is a sibling of the
 *                                              scrolling list, never inside it
 *   «عند الرد تحمل الصفحة ويظهر جاري التحميل» → replies append; threads refresh
 *                                              silently and merge by id
 *   «لا يمكن إرسال وسائط مثل صور أو فيديو»   → attach on every thread, preview
 *                                              BEFORE the upload, the whole
 *                                              photograph and a way to open it
 *   «لا يوجد صفحة للرد على رسائل المستخدمين ولا على الشكاوى ولا على التذاكر»
 *                                            → one console, three desks, a badge
 *
 * The merge rule is tested as behaviour (it is pure); the wiring is tested
 * against the source with comments stripped, so a commented-out line cannot
 * satisfy an assertion about a live one.
 *
 * Run: node --import tsx --test tests/supportConsoleClient.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ROOT } from './fixtures/d1';
import { mergeThread, settleThread, type ThreadRow } from '../src/lib/supportThread';
import MessageMedia from '../src/components/adminSupport/MessageMedia';

const code = (p: string) =>
  readFileSync(join(ROOT, p), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');

// ------------------------------------------------------- the merge rule

type Row = ThreadRow & { body: string };
const r = (id: string, created_at: string, extra: Partial<Row> = {}): Row => ({ id, created_at, body: id, ...extra });

test('MERGE — the server is the truth for what it returned, and a new reply from the other side appears', () => {
  const current = [r('a', '2026-09-23T10:00:00.000Z'), r('b', '2026-09-23T10:01:00.000Z')];
  const incoming = [...current, r('c', '2026-09-23T10:02:00.000Z', { body: 'staff answered' })];
  const next = mergeThread(current, incoming);
  assert.deepEqual(next.map((m) => m.id), ['a', 'b', 'c']);
});

test('MERGE — a poll that changes nothing returns the SAME array, so nothing re-renders or jumps', () => {
  const current = [r('a', '2026-09-23T10:00:00.000Z'), r('b', '2026-09-23T10:01:00.000Z')];
  const incoming = current.map((m) => ({ ...m }));
  assert.equal(mergeThread(current, incoming), current);
});

test('MERGE — a bubble being sent survives a poll that left before it was written', () => {
  const current = [r('a', '2026-09-23T10:00:00.000Z'), r('temp-1', '2026-09-23T10:05:00.000Z', { pending: true })];
  const next = mergeThread(current, [r('a', '2026-09-23T10:00:00.000Z')]);
  assert.deepEqual(next.map((m) => m.id), ['a', 'temp-1'], 'the pending bubble is not dropped');
});

test('MERGE — a reply that settled after the poll read the thread is not dropped by that stale answer', () => {
  const current = [r('a', '2026-09-23T10:00:00.000Z'), r('srv-2', '2026-09-23T10:05:00.000Z')];
  const next = mergeThread(current, [r('a', '2026-09-23T10:00:00.000Z')]);
  assert.deepEqual(next.map((m) => m.id), ['a', 'srv-2']);
});

test('SETTLE — the server row takes the bubble’s place; if a poll already brought it, the bubble just goes', () => {
  const pendingOnly = [r('a', '1'), r('temp-1', '2', { pending: true })];
  assert.deepEqual(settleThread(pendingOnly, 'temp-1', r('srv-1', '2')).map((m) => m.id), ['a', 'srv-1']);
  const both = [r('a', '1'), r('srv-1', '2'), r('temp-1', '2', { pending: true })];
  assert.deepEqual(settleThread(both, 'temp-1', r('srv-1', '2')).map((m) => m.id), ['a', 'srv-1'], 'never shown twice');
});

// ------------------------------------------------- the photograph, whole

test('MEDIA — an image is shown whole (not cropped) and opens full size; a clip streams on demand', () => {
  const img = renderToStaticMarkup(createElement(MessageMedia, { kind: 'image', url: '/files/support/t/attachments/x.webp', openLabel: 'open' }));
  assert.match(img, /<a href="\/files\/support\/t\/attachments\/x\.webp" target="_blank"/);
  assert.match(img, /object-contain/);
  assert.doesNotMatch(img, /object-cover/);
  const vid = renderToStaticMarkup(createElement(MessageMedia, { kind: 'video', url: '/files/support/t/video/x.mp4', openLabel: 'open' }));
  assert.match(vid, /<video[^>]*controls/);
  assert.match(vid, /preload="metadata"/);
  assert.equal(renderToStaticMarkup(createElement(MessageMedia, { kind: 'text', url: null, openLabel: 'open' })), '');
});

// ------------------------------------------------- the admin console

test('CONSOLE — one screen, three desks: tickets, order messages and complaints, each with its count', () => {
  const q = code('src/components/adminSupport/SupportQueue.tsx');
  for (const desk of ['tickets', 'messages', 'complaints']) assert.match(q, new RegExp(`id: '${desk}'`));
  assert.match(q, /counts\?\.tickets_waiting/);
  assert.match(q, /counts\?\.chats_unread/);
  assert.match(q, /counts\?\.complaints_open/);
  assert.match(q, /<TicketsDesk \/>/);
  assert.match(q, /<MessagesDesk \/>/);
  // The community panel's own complaint desk, not a copy of it.
  assert.match(q, /import\('\.\.\/adminCommunity\/AdminCommunity'\)\.then\(\(m\) => \(\{ default: m\.ComplaintsDesk \}\)\)/);
  assert.match(code('src/components/adminCommunity/AdminCommunity.tsx'), /export function ComplaintsDesk\(/);
});

test('CONSOLE — «الرسائل» lists the shop’s order threads and opens them in the order modal’s own panel', () => {
  const m = code('src/components/adminSupport/MessagesDesk.tsx');
  assert.match(m, /`\/api\/admin\/chats\$\{filter === 'unread' \? '\?filter=unread' : ''\}`/);
  assert.match(m, /<OrderChatPanel key=\{open\.order_id\} orderId=\{open\.order_id\} active /);
  assert.match(m, /import OrderChatPanel from '\.\.\/adminOrders\/OrderChatPanel'/);
});

const THREAD = 'src/components/support/SupportThread.tsx';
const TAB = 'src/components/support/TicketsTab.tsx';

test('THREAD — one conversation view for the customer and the desk, its composer pinned under a bounded, scrolling list', () => {
  const t = code(THREAD);
  const list = t.indexOf('data-support-thread-messages');
  const composer = t.lastIndexOf('<ThreadComposer');
  assert.ok(list > 0 && composer > list, 'the composer comes after the list, not inside it');
  assert.match(t, /ref=\{listRef\} className="lvc-list min-h-0 flex-1 overflow-y-auto/);
  // One look for a ticket and a chat: the chat's own stylesheet, never a second set of bubbles.
  assert.match(t, /<style>\{CHAT_CSS\}<\/style>/);
  assert.match(t, /className="lvc-in"/, 'a short thread rests on the composer');
  assert.doesNotMatch(t, /bg-surface-raised|rounded-xl/);
  assert.match(t, /className=\{`shrink-0 \$\{composerClassName\}`\}/);
  assert.match(t, /useThreadScroll\(listRef, /);
  assert.doesNotMatch(t, /scrollIntoView/, 'scrollIntoView would drag the admin page');
  assert.doesNotMatch(t.slice(t.indexOf('const Line'), t.indexOf('function Composer')), /object-cover/, 'evidence photos are not cropped');
  for (const path of ['src/components/adminSupport/TicketsDesk.tsx', TAB]) assert.match(code(path), /<SupportThread/, path);
  // The desk has a height to scroll within: the shell's own <main>, not a guessed calc() (admin redesign, 2026-12-14).
  const split = code('src/components/adminSupport/DeskSplit.tsx');
  assert.doesNotMatch(split, /100dvh/);
  assert.match(split, /className="adm-sup-split"/);
  const sheet = readFileSync(join(ROOT, 'src/components/adminKit/pages/support.css'), 'utf8');
  assert.match(sheet, /\.adm-main:has\(\.adm-sup\[data-fill\]\) \{ display: flex; flex-direction: column; \}/);
  assert.match(sheet, /\.adm-sup\[data-fill\] \.adm-sup-rows \{ flex: 1; min-block-size: 0; overflow-y: auto;/);
  assert.match(sheet, /\.adm-sup-thread \{ flex: 1; min-block-size: 0; display: flex; flex-direction: column;/);
  // The kit imports the support sheet before the generic flex: 1 pane rule.
  // An equal-specificity override here would silently lose the viewport height.
  assert.match(sheet, /\.adm-full > \.adm-sup-pane\[data-keys\],\s*\.adm-drawer > \.adm-sup-pane\[data-keys\] \{ flex: none;/);
});

test('SCROLL — the list is pinned with scrollTop, and re-pinned when a photo in it finishes loading', () => {
  // Measured at 360px: an evidence photo has no height until its bytes arrive,
  // so a thread scrolled once on open ended a photo's height above its newest
  // message. The hook listens for media loads in the capture phase.
  const h = code('src/lib/supportThread.ts');
  const hook = h.slice(h.indexOf('export function useThreadScroll'));
  assert.match(hook, /el\.scrollTop = el\.scrollHeight/);
  assert.match(hook, /addEventListener\('load', onMedia, true\)/);
  assert.match(hook, /addEventListener\('loadedmetadata', onMedia, true\)/);
  assert.doesNotMatch(hook, /scrollIntoView/);
  for (const path of [THREAD, 'src/components/adminCommunity/AdminCommunity.tsx']) {
    assert.match(code(path), /useThreadScroll\(listRef, /, path);
  }
});

test('THREAD — an open ticket follows the news silently, merged by id, and a reply never reloads it', () => {
  const h = code('src/lib/useSupportThread.ts');
  assert.match(h, /useLiveEvents\(\(e\) => void \(e\.type === 'ticket' && e\.id === id && load\(true\)\), true, channel\)/);
  assert.match(h, /useLiveSync\(\(\) => load\(true\), \{ channel, pollMs \}\)/, 'a timer only where there is no live connection');
  assert.match(h, /silent \? \{ mascot: 'silent'/);
  assert.match(h, /mergeThread\(prev, lines\)/);
  const desk = code('src/components/adminSupport/TicketsDesk.tsx');
  // Each side names itself; its routes and its live channel follow (tests/supportOutbox.test.ts pins the routes).
  assert.match(desk, /kind: 'ticket',\s*id,\s*side: 'staff'/);
  assert.match(code(TAB), /side: 'own'/);
  assert.match(h, /staff \? \('desk' as const\) : \('me' as const\)/);
});

test('COMPLAINTS — the desk can attach, the reply appends, the thread polls, every status has a chip', () => {
  const c = code('src/components/adminCommunity/AdminCommunity.tsx');
  assert.ok(c.includes("await uploadChatFile(file, id, { owner: screenOwner(), purpose: 'complaint' })"));
  assert.match(c, /adminCommunityApi\.replyToComplaint\(id, caption, asNote, nameOfSend\([^)]*\), uploaded\.key\)/);
  assert.match(c, /settleReply\(tempId, r\?\.message\)/);
  assert.match(c, /`\/api\/admin\/community\/complaints\/\$\{id\}`, \{ mascot: 'silent' \}/);
  assert.match(c, /<MessageMedia/);
  assert.match(c, /\['', 'submitted', 'under_review', 'waiting_customer', 'waiting_merchant', 'resolved', 'rejected', 'closed'\]/);
  const reply = code('src/lib/merchant.ts');
  assert.match(reply, /replyToComplaint: \(id: string, body: string, internal: boolean, clientId: string, fileKey\?: string\)/);
  // One name per send, kept while nobody has answered for it: the same words again are not a second line.
  assert.match(c, /replyToComplaint\(id, text, asNote, nameOfSend\(id, text, asNote\)\);\s*unanswered\.current = null;/);
  assert.match(reply, /client_id: clientId/);
  assert.match(code('src/lib/api.ts'), /purpose: 'receipt' \| 'avatar' \| 'chat' \| 'product' \| 'community' \| 'support' \| 'complaint'/);
});

test('SIDEBAR — «الدعم» carries a badge with the number of people waiting, and the layout draws it', () => {
  const admin = code('src/pages/Admin.tsx');
  assert.match(admin, /const supportWaiting = supportTotal\(useSupportCounts\(\)\);/);
  assert.match(admin, /id: 'support'[^\n]*badge: supportWaiting/);
  assert.match(code('src/components/adminShell/nav.ts'), /badge\?: number;/);
  const layout = code('src/components/adminShell/AdminShell.tsx');
  assert.ok((layout.match(/item\.badge/g) ?? []).length >= 4, 'the sidebar, the rail and the phone bar all show it');
  assert.ok((code('src/components/adminShell/MoreSheet.tsx').match(/item\.badge/g) ?? []).length >= 1, 'and «More»');
  const counts = code('src/components/adminSupport/supportCounts.ts');
  assert.match(counts, /api\s*\.get<SupportCounts>\('\/api\/admin\/chats\/summary', \{ mascot: 'silent' \}\)/);
});

// ------------------------------------------------------- the customer

test('«تذاكري» — the notification’s link opens the ticket or the complaint, on the tickets tab', () => {
  const s = code('src/pages/Support.tsx');
  assert.match(s, /const \[searchParams\] = useSearchParams\(\);/);
  assert.match(s, /searchParams\.get\('ticket'\)/);
  assert.match(s, /searchParams\.get\('complaint'\)/);
  assert.match(s, /useState<'assistant' \| 'tickets'>\(qTab === 'tickets' \|\| qTicket \|\| qComplaint \? 'tickets' : 'assistant'\)/);
  assert.match(s, /<TicketsTab s=\{s\} lang=\{lang\} refreshKey=\{ticketsRefresh\} target=\{threadTarget\} onTargetOpened=\{\(\) => setThreadTarget\(null\)\} \/>/);
  assert.match(code(TAB), /openThread\(target\.kind, target\.id\);/);
  // And the address the server writes is the address this page reads.
  const notify = readFileSync(join(ROOT, 'worker/lib/engagementNotify.ts'), 'utf8');
  assert.match(notify, /`\/support\?tab=tickets&ticket=\$\{encodeURIComponent\(ticketId\)\}`/);
  assert.match(notify, /`\/support\?tab=tickets&complaint=\$\{encodeURIComponent\(complaintId\)\}`/);
});

test('«تذاكري» — a ticket just sent opens as its own thread, and the tab is its own chunk', () => {
  const s = code('src/pages/Support.tsx');
  const created = s.slice(s.indexOf('const onTicketCreated'), s.indexOf('const latestAssistant'));
  assert.match(created, /setThreadTarget\(\(prev\) => \(\{ kind: 'ticket', id: t\.id, nonce: \(prev\?\.nonce \?\? 0\) \+ 1 \}\)\)/);
  assert.match(s, /lazy\(\(\) => import\('\.\.\/components\/support\/TicketsTab'\)\)/);
  assert.doesNotMatch(s, /^import (?!type )[^;]*from '\.\.\/components\/support\/(?:TicketsTab|SupportThread)';/m);
});

test('«شكاواي» — the reporter’s complaints are listed beside the tickets and answered through their own routes', () => {
  const s = code(TAB);
  assert.match(s, /api\.get<\{ complaints: Complaint\[\] \}>\('\/api\/marketplace\/complaints', how\)/);
  assert.match(code('src/lib/supportOutbox.ts'), /purpose === 'complaint' \? `\/api\/marketplace\/complaints\/\$\{id\}`/);
  assert.match(s, /openThread\('complaint', c\.id\)/);
});

test('TICKET FORM — one key per confirm step, sent with the ticket', () => {
  const s = code('src/pages/Support.tsx');
  const form = s.slice(s.indexOf('function TicketForm'), s.indexOf('interface StoredAssist'));
  const mint = form.indexOf('idemKey.current = newIdempotencyKey();');
  const confirm = form.indexOf("setStep('confirm');");
  assert.ok(mint > 0 && confirm > mint, 'minted as the confirm step opens');
  assert.match(form, /idempotencyKey: idemKey\.current \|\| undefined,/);
});

test('BELL — a row with nowhere to go opens in place instead of closing the panel on a clipped sentence', () => {
  const b = code('src/components/notifications/NotificationBell.tsx');
  assert.match(b, /if \(n\.link\) close\(false\);\s*else setExpandedId\(\(cur\) => \(cur === n\.id \? null : n\.id\)\);/);
  assert.match(b, /expanded \? 'whitespace-pre-wrap break-words' : 'line-clamp-2'/);
  assert.match(b, /expanded=\{expandedId === n\.id\}/);
});

// ------------------------------------------------------------ repair round

test('«الرسائل» — the open order thread refreshes itself silently, merged by id (OrderChatPanel)', () => {
  const p = code('src/components/adminOrders/OrderChatPanel.tsx');
  // Live events, and the same question on a timer without them; the store merges by id (tests/chatThreadStore.test.ts).
  assert.match(p, /channel: r\.desk \? 'desk' : 'me'/, 'support work uses the desk connection');
  assert.match(p, /useLiveEvents\(\(e\) => \{[\s\S]{0,260}store\.onEvent\(e, uid\);\s*\}, active, channel\);/, 'only while shown');
  assert.match(p, /useLiveSync\([\s\S]{0,260}store\.sync\(\)[\s\S]{0,260}\{ channel, enabled: active, pollMs: POLL_MS, heard: !readOnly \}/, 'a store thread sends staff no events: the timer stays short');
  assert.match(code('src/lib/chatRuntime.ts'), /await api\.get<T>\(path, \{ mascot: 'silent' \}\)/);
  // Every send has its name, so a retry is never stored twice.
  assert.match(p, /outbox\.text\(chatId, newClientId\(\), text, reply\)/);
  assert.match(p, /clientId: newClientId\(\), file: f\.file/);
  assert.doesNotMatch(p, /api\.post<[^>]*>\(`\/api\/chats\/\$\{chatId\}\/messages`/);
  // The console mounts that same panel for the open thread.
  assert.match(code('src/components/adminSupport/MessagesDesk.tsx'), /<OrderChatPanel key=\{open\.order_id\} orderId=\{open\.order_id\} active /);
});

test('«الرسائل» — an attachment-only last message is previewed by its real kind', async () => {
  const { previewLabel, CONSOLE_STRINGS } = await import('../src/components/adminSupport/strings');
  const cs = CONSOLE_STRINGS.ar;
  assert.equal(previewLabel('video', cs), 'فيديو');
  assert.equal(previewLabel('audio', cs), 'رسالة صوتية');
  assert.equal(previewLabel('file', cs), 'ملف');
  assert.equal(previewLabel('image', cs), 'صورة');
  assert.equal(previewLabel('text', cs), '');
  const d = code('src/components/adminSupport/MessagesDesk.tsx');
  assert.match(d, /const preview = k === 'deleted' \? cs\.deletedLine : r\.last_message\.body \|\| previewLabel\(k, cs\);/);
  assert.match(d, /k === 'audio' && <Mic/);
  assert.match(d, /k === 'file' && <FileText/);
});

test('«تذاكري» — tapping the same reply link again retargets: the effect runs on every navigation key', () => {
  const s = code('src/pages/Support.tsx');
  assert.match(s, /const \{ state, key: locationKey \} = useLocation\(\);/);
  assert.match(s, /\}, \[qTab, qTicket, qComplaint, locationKey\]\);/);
});

test('COMPLAINTS — a row the reporter answered is marked, and leaving a case re-reads the badge', () => {
  const a = code('src/components/adminCommunity/AdminCommunity.tsx');
  assert.match(a, /\{c\.awaiting_reply === 1 && \(\s*<span data-complaint-awaiting/);
  assert.match(a, /onBack=\{\(\) => \{ setOpen\(null\); load\(\); void refreshSupportCounts\(\); \}\}/);
});
