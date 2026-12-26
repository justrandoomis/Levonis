/**
 * WHAT A CHAT SCREEN SHOWS BEFORE THE SERVER ANSWERS (DECISIONS row 390): the
 * last lines of the threads this tab opened and the list as it last was, in
 * sessionStorage, so going back or reloading starts from the conversation and
 * not from grey boxes. Every screen still asks the server at once.
 *
 * Unsent words live in localStorage instead (a draft here, a line on its way
 * in src/lib/chatOutbox.ts), because they exist nowhere else.
 *
 * PRIVACY. Every key carries the account's id, so one account is never shown
 * another's; the tab's copy goes at sign-out, and the words another account
 * left on the device go when a different one signs in
 * (src/lib/assistOwner.ts `adoptAssistOwner`, which owns the same prefixes).
 */
import type { ChatThreadInfo } from './chatCards';
import type { ChatLine, ReplyPreview } from './chatThread';

/** Both are spelled again in src/lib/assistOwner.ts, which imports nothing; tests/chatThreadStore.test.ts holds them equal. */
export const CHAT_SESSION_PREFIX = 'levonis.chat.v1.';
export const CHAT_LOCAL_PREFIX = 'levonis.chat.';
const DRAFT_PREFIX = `${CHAT_LOCAL_PREFIX}draft.`;

export const MAX_THREADS = 20;
export const MAX_LINES = 60;

export interface CachedThread {
  lines: ChatLine[];
  info: ChatThreadInfo | null;
  othersReadAt: string | null;
  readOnly: boolean;
  /** How far these lines are true: what changed after it is asked for when the thread is opened again. */
  cursor?: string;
}

const read = <T>(kind: 'sessionStorage' | 'localStorage', key: string): T | null => {
  try {
    return JSON.parse(globalThis[kind].getItem(key) ?? 'null') as T | null;
  } catch {
    return null;
  }
};
const write = (kind: 'sessionStorage' | 'localStorage', key: string, value: unknown): boolean => {
  try {
    if (value === null) globalThis[kind].removeItem(key);
    else globalThis[kind].setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
};

const threadKey = (uid: string, chatId: string) => `${CHAT_SESSION_PREFIX}${uid}.t.${chatId}`;
const indexKey = (uid: string) => `${CHAT_SESSION_PREFIX}${uid}.index`;
// The old .list could include customer conversations opened at the support desk.
const listKey = (uid: string) => `${CHAT_SESSION_PREFIX}${uid}.personal`;

export function readThread(uid: string, chatId: string): CachedThread | null {
  const t = read<CachedThread>('sessionStorage', threadKey(uid, chatId));
  return t && Array.isArray(t.lines) ? t : null;
}

export function writeThread(uid: string, chatId: string, thread: CachedThread): void {
  const index = (read<string[]>('sessionStorage', indexKey(uid)) ?? []).filter((id) => id !== chatId);
  index.push(chatId);
  while (index.length > MAX_THREADS) write('sessionStorage', threadKey(uid, index.shift()!), null);
  const kept = { ...thread, lines: thread.lines.slice(-MAX_LINES) };
  // Full: the oldest threads make room rather than the newest one going without.
  while (!write('sessionStorage', threadKey(uid, chatId), kept) && index.length > 1) write('sessionStorage', threadKey(uid, index.shift()!), null);
  write('sessionStorage', indexKey(uid), index);
}

export const dropThread = (uid: string, chatId: string): void => void write('sessionStorage', threadKey(uid, chatId), null);

export const readList = <T>(uid: string): T[] | null => {
  const rows = read<T[]>('sessionStorage', listKey(uid));
  return Array.isArray(rows) ? rows : null;
};
export const writeList = (uid: string, rows: unknown[]): void => void write('sessionStorage', listKey(uid), rows.slice(0, 60));

// ------------------------------------------------------------ drafts

export interface Draft {
  text: string;
  replyTo: ReplyPreview | null;
}

/** How the quote of an answer that is not sent yet is kept on the device: which line, not what it said. The line may be unsent before the answer leaves. */
export const wordless = (q: ReplyPreview): ReplyPreview => (q.body ? { ...q, body: '' } : q);

const draftKey = (uid: string, chatId: string) => `${DRAFT_PREFIX}${uid}.${chatId}`;

export function readDraft(uid: string, chatId: string): Draft | null {
  const d = read<Draft>('localStorage', draftKey(uid, chatId));
  return d && typeof d.text === 'string' ? { text: d.text, replyTo: d.replyTo ?? null } : null;
}

/** An empty box with nothing quoted is no draft. */
export function writeDraft(uid: string, chatId: string, draft: Draft | null): void {
  write('localStorage', draftKey(uid, chatId), draft && (draft.text.trim() || draft.replyTo) ? { ...draft, replyTo: draft.replyTo && wordless(draft.replyTo) } : null);
}

/** Every draft of the account, for the list: chat id → text. */
export function readDrafts(uid: string): Record<string, string> {
  const out: Record<string, string> = {};
  const prefix = draftKey(uid, '');
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(prefix)) continue;
      const text = readDraft(uid, key.slice(prefix.length))?.text.trim();
      if (text) out[key.slice(prefix.length)] = text;
    }
  } catch {
    /* storage refused: no drafts were kept */
  }
  return out;
}
