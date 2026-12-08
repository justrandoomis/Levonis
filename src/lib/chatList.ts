/**
 * THE LIST OF CONVERSATIONS, KEPT TRUE BY THE LIVE EVENTS (DECISIONS row 390).
 * Pure: the customer's list (src/pages/Chats.tsx) holds the rows and does the
 * asking. An event only ever moves a row forward; whatever it cannot say for
 * certain (a thread not in the list, a card, an unsent line the count may have
 * included) is answered by reading the list again.
 */
import type { ChatLiveEvent } from '../../packages/contracts/src/chatLive';
import type { ChatLine } from './chatThread';

export interface ChatListRow {
  id: string;
  last_message: string | null;
  last_at: string | null;
  unread: number;
  other_username: string | null;
  other_name: string | null;
  context_type?: string | null;
  store?: { name: string; logoUrl: string | null; mine: boolean } | null;
  /** Absent from a server older than row 390. */
  last_kind?: string | null;
  last_mine?: boolean;
  last_read?: boolean;
}

const MEDIA = new Set(['text', 'image', 'video', 'audio', 'file']);
const kindOf = (m: ChatLine) => (m.deleted ? 'deleted' : MEDIA.has(m.kind) ? m.kind : 'card');

/** Newest first; a thread nobody has written in yet is last. The order the server gives. */
export const byNewest = (a: ChatListRow, b: ChatListRow): number => {
  const [x, y] = [a.last_at ?? '', b.last_at ?? ''];
  return x < y ? 1 : x > y ? -1 : 0;
};

/** The rows after one event, the same array when nothing changed, and whether the server must be asked. */
export function applyListEvent(rows: ChatListRow[], e: ChatLiveEvent): { rows: ChatListRow[]; ask: boolean } {
  const same = { rows, ask: false };
  if (e.type !== 'message' && e.type !== 'change' && e.type !== 'read') return same;
  const row = rows.find((r) => r.id === e.chat_id);
  if (!row) return { rows, ask: e.type === 'message' };
  const put = (next: Partial<ChatListRow>) => ({ rows: rows.map((r) => (r === row ? { ...r, ...next } : r)), ask: false });

  if (e.type === 'read') return row.last_mine && !row.last_read && e.read_at >= (row.last_at ?? '') ? put({ last_read: true }) : same;

  const m = e.message as ChatLine | null;
  if (!m) return { rows, ask: true };
  if (e.type === 'change') {
    // A line of theirs was taken back: the unread count may have included it.
    if (m.deleted && !m.mine && row.unread > 0) return { rows, ask: true };
    return m.created_at === row.last_at ? put({ last_message: m.deleted ? '' : m.body ?? '', last_kind: kindOf(m) }) : same;
  }
  // The list read a moment ago may already hold this line.
  if (m.created_at <= (row.last_at ?? '')) return same;
  const next = put({
    last_message: m.body ?? '', last_at: m.created_at, last_kind: kindOf(m), last_mine: m.mine, last_read: false,
    unread: m.mine ? row.unread : row.unread + 1,
  });
  return { rows: next.rows.sort(byNewest), ask: false };
}

/** What an attachment without words is called by the server for the clients of before. */
const MARKS = new Set(['🎤', '📄', '🎬', '📷']);

/** The line under the name: `what` names an attachment or a card, `text` is what was written. */
export function listPreview(row: Pick<ChatListRow, 'last_message' | 'last_at' | 'last_kind'>): { what: 'deleted' | 'empty' | string; text: string } {
  const text = row.last_message ?? '';
  const kind = row.last_kind;
  if (kind === 'deleted') return { what: 'deleted', text: '' };
  if (!kind || kind === 'text') return text ? { what: '', text } : { what: row.last_at && kind ? '' : 'empty', text: '' };
  return { what: kind, text: MARKS.has(text.trim()) ? '' : text };
}

/** The subject a support message goes under, since nobody is asked for one: its first line, cut between words. */
export function subjectOf(message: string): string {
  const whole = message.trim().replace(/\s+/g, ' ');
  const first = message.trim().split('\n')[0].trim().replace(/\s+/g, ' ');
  const line = first.length >= 3 ? first : whole;
  const chars = Array.from(line);
  if (chars.length <= 60) return line;
  const cut = chars.slice(0, 60).join('');
  const space = cut.lastIndexOf(' ');
  return `${(space > 30 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
