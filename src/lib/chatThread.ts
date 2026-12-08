/**
 * THE CONVERSATION AS THE SCREEN READS IT (DECISIONS row 390): the shape of a
 * line, the rows it becomes (day headers, the «new messages» divider, groups),
 * what counts as read, and how a time is written. Nothing here touches React
 * or the network, so every rule has a plain test (tests/chatThread.test.ts).
 */
import type { ChatCard } from './chatCards';
import type { ChatLink } from '../components/community/links/api';
import { CKB_MONTHS } from '../components/orders/format';
import { wordless } from './chatCache';

export interface ReplyPreview {
  id: string;
  /** Who wrote the quoted line; absent from a server before it was added. */
  sender_id?: string;
  mine: boolean;
  kind: string;
  body: string;
  deleted: boolean;
}

export interface LineReaction {
  emoji: string;
  count: number;
  mine: boolean;
}

/**
 * One line, as `chatMessagePublic` answers it (worker/routes/chats.ts,
 * CONTRACT.md). Everything after `created_at` is optional: a screen open
 * during a release may still be answered by the server before this round.
 */
export interface ChatLine {
  id: string;
  sender_id: string;
  mine: boolean;
  /** 'text', the attachment's real kind, or a card's kind (`product_card`…). */
  kind: string;
  body: string | null;
  fileUrl: string | null;
  created_at: string;
  card?: ChatCard | null;
  link?: ChatLink | null;
  /** Written by the server about an event; drawn centred. */
  system?: boolean;
  client_id?: string | null;
  reply_to?: ReplyPreview | null;
  reactions?: LineReaction[];
  edited?: boolean;
  deleted?: boolean;
  can?: { edit: boolean; unsend: boolean; react: boolean; reply: boolean };
  media?: { w: number; h: number } | null;
  /** What an edited line said before, oldest first. Only staff reading a store order's thread are told. */
  earlier_texts?: Array<{ body: string; replaced_at: string }>;
}

/** A line says both who wrote it and whether the reader did, so an answer shows whose view it is. */
export const writtenFor = (lines: ReadonlyArray<{ sender_id?: string; mine?: boolean }>, who: string | null): boolean =>
  !who || lines.every((m) => !m.sender_id || typeof m.mine !== 'boolean' || m.mine === (m.sender_id === who));

/** A line of the same person this close to the one before it belongs to the same group. */
export const GROUP_MS = 5 * 60_000;

export type Row =
  | { type: 'day'; key: string; at: string }
  | { type: 'new'; key: string }
  | { type: 'line'; key: string; line: ChatLine; first: boolean; last: boolean };

const dayKey = (iso: string): string => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
};

/**
 * THE «NEW MESSAGES» DIVIDER IS FROZEN when the thread opens: it stands before
 * the first line of the other side written after `unreadBefore` (what this
 * reader had read by then) and no later than `openedAt`. Reading does not move
 * it, and neither do lines that arrive while the thread is open.
 */
export interface DividerAt {
  unreadBefore: string | null;
  openedAt: string;
}

export function firstUnread(lines: ChatLine[], divider: DividerAt | null): number {
  if (!divider) return -1;
  const from = divider.unreadBefore ?? '';
  return lines.findIndex((m) => !m.mine && m.created_at > from && m.created_at <= divider.openedAt);
}

/** A line's place on the screen: the sender's own name for it, so a sent bubble becomes the stored line in place. */
export const lineKey = (m: ChatLine): string => m.client_id || m.id;

export function buildRows(lines: ChatLine[], divider: DividerAt | null): Row[] {
  const rows: Row[] = [];
  const unread = firstUnread(lines, divider);
  let prev: ChatLine | null = null;
  let prevDay = '';
  let open: Extract<Row, { type: 'line' }> | null = null;
  lines.forEach((line, i) => {
    const day = dayKey(line.created_at);
    if (day !== prevDay) {
      rows.push({ type: 'day', key: `day-${day}`, at: line.created_at });
      open = null;
    }
    if (i === unread) {
      rows.push({ type: 'new', key: 'new' });
      open = null;
    }
    const joins: boolean =
      !!open && !!prev && !line.system && !prev.system && prev.sender_id === line.sender_id &&
      Date.parse(line.created_at) - Date.parse(prev.created_at) < GROUP_MS;
    if (joins && open) open.last = false;
    const row: Extract<Row, { type: 'line' }> = { type: 'line', key: lineKey(line), line, first: !joins, last: true };
    rows.push(row);
    open = row;
    prev = line;
    prevDay = day;
  });
  return rows;
}

/**
 * AN ORDER'S CARD ONCE (docs/COMMUNITY_COMMERCE_CHAT.md D8): each event of an
 * order is a line of the history, and only the newest carries the order's card
 * with its next step. Three «confirm receipt» buttons would be three questions
 * with one answer.
 */
export function newestEvents(lines: ChatLine[]): Set<string> {
  const seen = new Set<string>();
  const out = new Set<string>();
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i];
    if (!m.system || !m.card) continue;
    const key = `${m.card.type}:${m.card.ref}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.add(m.id);
  }
  return out;
}

/** An unsent line as the people of the thread have it. */
export const unsentLine = (m: ChatLine): ChatLine => ({
  ...m, body: null, fileUrl: null, card: null, link: null, media: null, reactions: [], deleted: true, can: { edit: false, unsend: false, react: false, reply: false },
});

const FILES = new Set(['image', 'video', 'audio', 'file']);
/** A line as another line quotes it: the server's own rule (worker/lib/chatMessages.ts `quoteOf`). */
export const quoteOf = (m: ChatLine): ReplyPreview => ({
  id: m.id,
  sender_id: m.sender_id,
  mine: m.mine,
  kind: m.deleted ? 'text' : m.kind,
  body: m.deleted || FILES.has(m.kind) ? '' : [...(m.body ?? '')].slice(0, 140).join(''),
  deleted: !!m.deleted,
});
function requote(q: ReplyPreview, m: ChatLine): ReplyPreview {
  const { kind, body, deleted } = quoteOf(m);
  return q.kind === kind && q.body === body && q.deleted === deleted ? q : { ...q, kind, body, deleted };
}

/**
 * A QUOTE SAYS WHAT ITS LINE SAYS NOW. The server sends the line that was
 * edited or unsent, never the lines that quote it, and «deleted for everyone»
 * must hold in the quotes too. `said` is what an answer brought, for a quoted
 * line that is not in the list, and `gone` the lines known to be unsent: an
 * answer sent just before the unsend can be delivered after it.
 */
export function trueQuotes(lines: ChatLine[], said: ChatLine[] = [], gone?: ReadonlySet<string>): ChatLine[] {
  if (!lines.some((m) => m.reply_to)) return lines;
  const byId = new Map([...said, ...lines].map((m) => [m.id, m] as const));
  let next: ChatLine[] | null = null;
  lines.forEach((m, i) => {
    if (!m.reply_to) return;
    const target = byId.get(m.reply_to.id);
    if (!target && !gone?.has(m.reply_to.id)) return;
    const q = target ? requote(m.reply_to, target) : m.reply_to.deleted ? m.reply_to : { ...m.reply_to, kind: 'text', body: '', deleted: true };
    if (q !== m.reply_to) (next ??= lines.slice())[i] = { ...m, reply_to: q };
  });
  return next ?? lines;
}

/** The quote of an answer that is not sent yet. No news comes of a line that is not loaded, so its words are not shown. */
export function quoteNow(q: ReplyPreview, lines: ChatLine[]): ReplyPreview {
  const target = lines.find((m) => m.id === q.id);
  return target ? requote(q, target) : wordless(q);
}

/**
 * WHERE THE BLOCKS OF LINES BEGIN. The browser skips a block that is out of
 * view as one thing, which is what keeps a thread of a thousand lines light:
 * skipped one by one, watching them costs more than drawing them. A line never
 * changes blocks, because that would build it anew under the reader. So each
 * page that arrives above starts a block, the last block grows until it is
 * full, and `starts` remembers.
 */
export function markBlocks(keys: string[], starts: Set<string>, size = 40): void {
  if (keys.length) starts.add(keys[0]);
  let n = 0;
  for (const key of keys) {
    if (starts.has(key)) n = 0;
    if (n === size) {
      starts.add(key);
      n = 0;
    }
    n++;
  }
}

/**
 * WHAT COUNTS AS READ: the newest line of the other side whose BOTTOM EDGE is
 * in view, wherever in the thread the reader is. `bottomOf(i)` is asked for as
 * few lines as a binary search needs, because each answer can cost a layout.
 * Lines below the view are unread even if they arrived long ago.
 */
export function newestSeen(lines: ChatLine[], bottomOf: (index: number) => number, viewBottom: number): string | null {
  let lo = 0;
  let hi = lines.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bottomOf(mid) <= viewBottom + 1) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  for (let i = found; i >= 0; i--) if (!lines[i].mine) return lines[i].created_at;
  return null;
}

/** Lines of the other side the reader has not had in view. */
export function unseenCount(lines: ChatLine[], readUpTo: string): number {
  let n = 0;
  for (let i = lines.length - 1; i >= 0 && lines[i].created_at > readUpTo; i--) if (!lines[i].mine && !lines[i].deleted) n++;
  return n;
}

// ------------------------------------------------------------ times and days

/**
 * Latin digits in every language, as on the order screens beside these
 * (src/components/orders/format.ts). Sorani is written by hand: no browser
 * carries its locale, and asking for it answers in the phone's own language.
 */
const CKB_DAYS = ['یەکشەممە', 'دووشەممە', 'سێشەممە', 'چوارشەممە', 'پێنجشەممە', 'هەینی', 'شەممە'];
const locale = (lang: string) => (lang === 'en' ? 'en-US' : 'ar-IQ-u-nu-latn');
const formats = new Map<string, Intl.DateTimeFormat>();
/** Making a formatter costs more than using it a hundred times, and every bubble has a time. */
function format(lang: string, name: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${lang}:${name}`;
  let f = formats.get(key);
  if (!f) formats.set(key, (f = new Intl.DateTimeFormat(locale(lang), options)));
  return f;
}

export function clockText(iso: string, lang: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  if (lang === 'ckb') return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return format(lang, 'clock', { hour: 'numeric', minute: '2-digit' }).format(d);
}

/** Whole calendar days from `iso` to `now`, in the reader's own time zone. */
export function daysAgo(iso: string, now = Date.now()): number {
  const d = new Date(iso);
  const n = new Date(now);
  return Math.round((Date.UTC(n.getFullYear(), n.getMonth(), n.getDate()) - Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())) / 86_400_000);
}

const DAY_WORDS = { ar: ['اليوم', 'أمس'], en: ['Today', 'Yesterday'], ckb: ['ئەمڕۆ', 'دوێنێ'] } as const;

/** Today, yesterday, the weekday for the last week, then the date (with its year once it is another year's). */
export function dayText(iso: string, lang: string, now = Date.now()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const ago = daysAgo(iso, now);
  const words = DAY_WORDS[lang as keyof typeof DAY_WORDS] ?? DAY_WORDS.ar;
  if (ago === 0 || ago === 1) return words[ago];
  const near = ago > 1 && ago < 7;
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  if (lang === 'ckb') return near ? CKB_DAYS[d.getDay()] : `${d.getDate()}ی ${CKB_MONTHS[d.getMonth()]}${sameYear ? '' : ` ${d.getFullYear()}`}`;
  if (near) return format(lang, 'weekday', { weekday: 'long' }).format(d);
  return sameYear
    ? format(lang, 'date', { day: 'numeric', month: 'long' }).format(d)
    : format(lang, 'year', { day: 'numeric', month: 'long', year: 'numeric' }).format(d);
}

/** The list's time: the clock today, then the day in the same words as the thread. */
export function listTime(iso: string | null, lang: string, now = Date.now()): string {
  if (!iso) return '';
  return daysAgo(iso, now) === 0 ? clockText(iso, lang) : dayText(iso, lang, now);
}

/** 0:07, 1:05. */
export function duration(seconds: number): string {
  const s = Number.isFinite(seconds) ? Math.max(0, Math.round(seconds)) : 0;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
