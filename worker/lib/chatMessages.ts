/**
 * ONE MESSAGE, AS EVERY CHAT SCREEN READS IT — the thread, `/sync`, the answer
 * to a send and the live event all go through `chatMessagePublic`, so a reader
 * can never be pushed what their own read would not give them (row 390).
 */
import {
  CHAT_EDIT_WINDOW_MS,
  CHAT_REACTIONS,
  CHAT_UNSEND_WINDOW_MS,
} from '../../packages/contracts/src/chatLive';
import type { Env } from './types';
import { linkFromSnapshot } from './linkCards';
import { cardPublic, currentCardStates, isCardType, type CardCurrent, type StoreOpen } from './chatCards';
import { storeThreadOf, type StoreThread } from './chatThread';
import { storeById } from './merchantAuth';
import { storeTakesOrders } from './storeOrderOps';
import { isSchemaMissing } from './membershipBenefits';

export type ChatRow = Record<string, unknown>;

/** What a chat attachment IS — the four the conversation can carry. */
export type ChatAttachmentKind = 'image' | 'video' | 'audio' | 'file';

/**
 * WHAT A STORED ATTACHMENT IS, read from WHERE THE UPLOAD ROUTE FILED IT.
 *
 * `uploads.ts` sniffs the bytes and files them `chat/<chatId>/<folder>/…` —
 * `attachments` for a picture, `video`, `audio`, `files` for a PDF — so the
 * folder is the server's own record of what was sniffed, and a client's
 * `kind` is never the answer. Keys written before the folders existed fall
 * back to the extension, which is how a clip stored as `kind='image'` (the only
 * home 0001's CHECK allowed it) is finally drawn as a video.
 */
export function chatAttachmentKind(fileKey: unknown): ChatAttachmentKind | null {
  if (typeof fileKey !== 'string' || !fileKey) return null;
  const folder = fileKey.split('/')[2] ?? '';
  if (folder === 'video') return 'video';
  if (folder === 'audio') return 'audio';
  if (folder === 'files') return 'file';
  const ext = (fileKey.split('.').pop() ?? '').toLowerCase();
  if (ext === 'pdf') return 'file';
  if (ext === 'mp4' || ext === 'webm') return 'video';
  if (ext === 'mp3' || ext === 'ogg') return 'audio';
  return 'image';
}

const attachmentOf = (m: ChatRow): ChatAttachmentKind | null =>
  (typeof m.attachment_kind === 'string' && m.attachment_kind ? (m.attachment_kind as ChatAttachmentKind) : null) ??
  chatAttachmentKind(m.file_key);

export const isUnsent = (m: ChatRow): boolean => typeof m.deleted_at === 'string' && m.deleted_at !== '';
const isSystem = (m: ChatRow): boolean => Number(m.is_system ?? 0) === 1;
const isLink = (m: ChatRow): boolean => !isCardType(m.card_type) && !!linkFromSnapshot(m.card_snapshot);
/** Written by a database that has 0260: a `SELECT *` row carries the column even when it is NULL. */
export const hasInteractions = (m: ChatRow): boolean => 'changed_at' in m;

const within = (m: ChatRow, windowMs: number, now: number): boolean => {
  const at = Date.parse(String(m.created_at ?? ''));
  return Number.isFinite(at) && now >= at && now - at < windowMs;
};

/** A plain line or an attachment's caption: not a card, not a link, not the server's own. The window is asked apart. */
export const editableKind = (m: ChatRow): boolean => !isSystem(m) && !isCardType(m.card_type) && !isLink(m);
/** Anything a person sent but a card: a card is a record of business and stays. */
export const unsendableKind = (m: ChatRow): boolean => !isSystem(m) && !isCardType(m.card_type);
export const answerable = (m: ChatRow): boolean => !isSystem(m) && !isUnsent(m);
export const editOpen = (m: ChatRow, now = Date.now()): boolean => within(m, CHAT_EDIT_WINDOW_MS, now);
export const unsendOpen = (m: ChatRow, now = Date.now()): boolean => within(m, CHAT_UNSEND_WINDOW_MS, now);

/**
 * AN UNSENT LINE IS NOT FOUND, QUOTED OR COUNTED — for every list and search
 * that reads `chat_messages` outside the thread itself. `run` builds its SQL
 * with `live(alias)`, which is the condition on a database that has 0260 and
 * nothing on one that has not (where no line was ever unsent); `unsent(alias)`
 * is the opposite question, for a preview's CASE.
 */
export async function withUnsend<T>(
  run: (q: { live: (alias: string) => string; unsent: (alias: string) => string }) => Promise<T>
): Promise<T> {
  try {
    return await run({ live: (a) => `${a}.deleted_at IS NULL`, unsent: (a) => `${a}.deleted_at IS NOT NULL` });
  } catch (e) {
    if (!isSchemaMissing(e)) throw e;
    return run({ live: () => '1 = 1', unsent: () => '1 = 0' });
  }
}

/** What a list says its last line IS: the attachment's kind, a card, an unsent line, or text. */
export type LastKind = 'text' | ChatAttachmentKind | 'card' | 'deleted';
export function lastKindOf(m: { deleted: unknown; card_type?: unknown; attachment_kind?: unknown; file_key?: unknown }): LastKind {
  if (Number(m.deleted) === 1) return 'deleted';
  if (m.card_type) return 'card';
  return attachmentOf(m as ChatRow) ?? 'text';
}

export interface ReactionRow {
  message_id: string;
  user_id: string;
  emoji: string;
}

/** What a line said before one of its edits, and when it stopped saying it (0260 `chat_message_edits`). */
export interface EarlierText {
  body: string;
  replaced_at: string;
}

export interface LineView {
  /** A card's state now, for this reader (worker/lib/chatCards.ts). */
  current?: CardCurrent;
  /** The line this one answers, or null when it is gone. */
  reply?: ChatRow | null;
  reactions?: ReactionRow[];
  /** May this reader write in the thread at all (`writeRefusal`)? */
  mayWrite?: boolean;
  /** Staff reading a store thread read-only: an unsent line's content is evidence and is shown to them alone. */
  evidence?: boolean;
  /** Read for `evidence` alone: the texts its edits replaced, oldest first. */
  earlier?: EarlierText[];
  now?: number;
}

const QUOTE_MAX = 140;

function quoteOf(target: ChatRow, viewerId: string) {
  const gone = isUnsent(target);
  const attachment = attachmentOf(target);
  const card = isCardType(target.card_type) ? cardPublic(target, undefined) : null;
  return {
    id: target.id,
    // Who wrote it, as every line says: staff are several people on one side.
    sender_id: target.sender_id,
    mine: target.sender_id === viewerId,
    kind: gone ? 'text' : card ? card.kind : attachment ?? target.kind,
    // By character, not by UTF-16 unit: a cut emoji is a broken one.
    body: gone || attachment ? '' : [...String(target.body ?? '')].slice(0, QUOTE_MAX).join(''),
    deleted: gone,
  };
}

/** One entry per emoji in the picker's own order, so a count going up never moves the row. */
function reactionsOf(rows: ReactionRow[] | undefined, viewerId: string) {
  if (!rows?.length) return [];
  return CHAT_REACTIONS.flatMap((emoji) => {
    const who = rows.filter((r) => r.emoji === emoji);
    return who.length ? [{ emoji: emoji as string, count: who.length, mine: who.some((r) => r.user_id === viewerId) }] : [];
  });
}

/**
 * `kind` is the attachment's real kind when there is one (`attachment_kind`,
 * migration 0110, else the key), so a screen draws <img>, <video>, <audio> or
 * a document link from one field. `fileUrl` is composed here and the key
 * never leaves the server.
 *
 * AN UNSENT LINE (0260) keeps its place and loses everything it said: no text,
 * no file, not even what kind of file it was.
 */
export function chatMessagePublic(m: ChatRow, viewerId: string, view: LineView = {}) {
  const now = view.now ?? Date.now();
  const deleted = isUnsent(m);
  const hidden = deleted && !view.evidence;
  const mine = m.sender_id === viewerId;
  const attachment = hidden ? null : attachmentOf(m);
  // A CARD (0150): its kind (`product_card`, `quote_card`…), what it was sent
  // as and what it is now for THIS reader (worker/lib/chatCards.ts). `body`
  // stays the plain fallback an older client shows.
  const card = deleted ? null : cardPublic(m, view.current);
  const w = Number(m.media_w);
  const h = Number(m.media_h);
  const sized = !deleted && (attachment === 'image' || attachment === 'video') && w > 0 && h > 0;
  const may = hasInteractions(m) && view.mayWrite === true && !deleted;
  return {
    id: m.id,
    sender_id: m.sender_id,
    mine,
    kind: hidden ? 'text' : card ? card.kind : attachment ?? m.kind,
    attachment_kind: attachment,
    body: hidden ? null : m.body,
    fileUrl: m.file_key && !hidden ? `/files/${m.file_key}` : null,
    /** The sender's browser measured it: a layout hint, never a fact about the file. */
    media: sized ? { w, h } : null,
    card,
    /**
     * A LINK CARD (0158, docs/COMMUNITY_ECOSYSTEM.md §9.4): an ordinary line
     * whose body is the URL and whose `card_snapshot` is `{type:'link', …}` —
     * 0150's `card_type` CHECK does not admit 'link'. `kind` stays 'text' so
     * an older screen draws the address; a newer one draws this.
     */
    link: card || deleted ? null : linkFromSnapshot(m.card_snapshot),
    /** Written by the server about an event — drawn centred, never as a bubble. */
    system: isSystem(m),
    /** Only on the reader's own lines: it matches their pending bubble to what was stored. */
    client_id: mine && typeof m.client_id === 'string' ? m.client_id : null,
    reply_to: view.reply && !hidden ? quoteOf(view.reply, viewerId) : null,
    reactions: deleted ? [] : reactionsOf(view.reactions, viewerId),
    edited: !hidden && typeof m.edited_at === 'string' && m.edited_at !== '',
    deleted,
    // The key itself is only in the staff evidence view: nobody in the conversation is told there is such a thing.
    ...(view.evidence ? { earlier_texts: view.earlier ?? [] } : {}),
    can: {
      edit: may && mine && editableKind(m) && editOpen(m, now),
      unsend: may && mine && unsendableKind(m) && unsendOpen(m, now),
      react: may && answerable(m),
      reply: may && answerable(m),
    },
    created_at: m.created_at,
  };
}

// ------------------------------------------------------------ what a line needs read beside it

export const quotedStatement = (db: D1Database, chatId: string, ids: string[]): D1PreparedStatement =>
  db
    .prepare('SELECT * FROM chat_messages WHERE chat_id = ?1 AND id IN (SELECT value FROM json_each(?2))')
    .bind(chatId, JSON.stringify(ids));

export const reactionsStatement = (db: D1Database, ids: string[]): D1PreparedStatement =>
  db
    .prepare(
      'SELECT message_id, user_id, emoji FROM chat_reactions WHERE message_id IN (SELECT value FROM json_each(?)) ORDER BY created_at'
    )
    .bind(JSON.stringify(ids));

const earlierStatement = (db: D1Database, ids: string[]): D1PreparedStatement =>
  db
    .prepare('SELECT message_id, body, replaced_at FROM chat_message_edits WHERE message_id IN (SELECT value FROM json_each(?)) ORDER BY id')
    .bind(JSON.stringify(ids));

/**
 * An edit keeps the text it replaces: the statement that goes BEFORE the edit's
 * UPDATE in one batch, under the same condition (`where`, over `?3`-`?6`), so
 * an edit that changes nothing or fails stores nothing.
 */
export const keepEarlierTextSql = (where: string): string =>
  `INSERT INTO chat_message_edits (message_id, body, replaced_at) SELECT id, body, ?2 FROM chat_messages WHERE ${where}`;

export interface LineExtras {
  quoted: Map<string, ChatRow>;
  reactions: Map<string, ReactionRow[]>;
  earlier: Map<string, EarlierText[]>;
}

export function reactionsByLine(rows: unknown[] | undefined): Map<string, ReactionRow[]> {
  const out = new Map<string, ReactionRow[]>();
  for (const r of (rows ?? []) as ReactionRow[]) out.set(r.message_id, [...(out.get(r.message_id) ?? []), r]);
  return out;
}

/**
 * The quoted lines and the reactions of a page, in one trip — and none at all
 * for a page with neither. A reaction stamps its line's `changed_at`, so a line
 * that never changed cannot have one. `evidence` adds the edited lines' earlier
 * texts, for the one reader who may see them.
 */
async function lineExtras(db: D1Database, chatId: string, rows: ChatRow[], evidence: boolean): Promise<LineExtras> {
  const quotedIds = [...new Set(rows.filter((m) => m.reply_to_id).map((m) => String(m.reply_to_id)))];
  const touched = rows.filter((m) => m.changed_at && !isUnsent(m)).map((m) => String(m.id));
  const edited = evidence ? rows.filter((m) => m.edited_at).map((m) => String(m.id)) : [];
  const out: LineExtras = { quoted: new Map(), reactions: new Map(), earlier: new Map() };
  if (!quotedIds.length && !touched.length && !edited.length) return out;
  const res = await db.batch<ChatRow>([
    ...(quotedIds.length ? [quotedStatement(db, chatId, quotedIds)] : []),
    ...(touched.length ? [reactionsStatement(db, touched)] : []),
    ...(edited.length ? [earlierStatement(db, edited)] : []),
  ]);
  if (quotedIds.length) for (const q of res.shift()?.results ?? []) out.quoted.set(String(q.id), q);
  if (touched.length) out.reactions = reactionsByLine(res.shift()?.results);
  if (edited.length) {
    for (const e of res.shift()?.results ?? []) {
      const id = String(e.message_id);
      out.earlier.set(id, [...(out.earlier.get(id) ?? []), { body: String(e.body), replaced_at: String(e.replaced_at) }]);
    }
  }
  return out;
}

/** Whether each store on a page may take an order right now — asked once per store per read. */
function storeOpenMemo(env: Env): StoreOpen {
  const seen = new Map<string, Promise<boolean>>();
  return (storeId: string) => {
    let hit = seen.get(storeId);
    if (!hit) {
      hit = (async () => {
        const ctx = await storeById(env.DB, storeId);
        if (!ctx) return false;
        return (await storeTakesOrders(env.DB, ctx)).ok;
      })().catch(() => false);
      seen.set(storeId, hit);
    }
    return hit;
  };
}

/**
 * THE MESSAGES OF A PAGE, WITH THEIR CARDS' CURRENT STATE — one read per card
 * type on the page, never one per card, and none at all for a page of plain
 * messages. Staff reading a store thread see every card and may act on none.
 *
 * `mayWrite` defaults to «not staff»: every other caller answers a write it
 * has just allowed. `thread` saves the read when the caller already has it.
 */
export async function publicPage(
  env: Env,
  chatId: string,
  rows: ChatRow[],
  viewerId: string,
  staff: boolean,
  opts: { mayWrite?: boolean; thread?: StoreThread | null } = {}
) {
  const hasCards = rows.some((m) => typeof m.card_type === 'string' && m.card_type);
  const cards = async () =>
    hasCards
      ? currentCardStates(env, rows, opts.thread !== undefined ? opts.thread : await storeThreadOf(env.DB, chatId), viewerId, staff, storeOpenMemo(env))
      : new Map<string, CardCurrent>();
  const [current, extras] = await Promise.all([cards(), lineExtras(env.DB, chatId, rows, staff)]);
  const now = Date.now();
  return rows.map((m) =>
    chatMessagePublic(m, viewerId, {
      current: current.get(String(m.id)),
      reply: m.reply_to_id ? extras.quoted.get(String(m.reply_to_id)) ?? null : null,
      reactions: extras.reactions.get(String(m.id)),
      mayWrite: opts.mayWrite ?? !staff,
      evidence: staff,
      earlier: extras.earlier.get(String(m.id)),
      now,
    })
  );
}

/**
 * WAS THIS FILE UNSENT? Yes when a line that carried it was taken back and no
 * line still carries it. Starts from the partial index of unsent attachments
 * (0260), so the answer for an ordinary picture is one index miss.
 */
export const unsentFileStatement = (db: D1Database, chatId: string, fileKey: string): D1PreparedStatement =>
  db
    .prepare(
      `SELECT d.id FROM chat_messages d
        WHERE d.file_key = ?2 AND d.file_key IS NOT NULL AND d.deleted_at IS NOT NULL AND d.chat_id = ?1
          AND NOT EXISTS (SELECT 1 FROM chat_messages l WHERE l.chat_id = ?1 AND l.file_key = ?2 AND l.deleted_at IS NULL)
        LIMIT 1`
    )
    .bind(chatId, fileKey);

/** The same question for the file door. No file was ever unsent in a database without 0260. */
export async function chatFileUnsent(db: D1Database, chatId: string, fileKey: string): Promise<boolean> {
  try {
    return !!(await unsentFileStatement(db, chatId, fileKey).first());
  } catch (e) {
    if (isSchemaMissing(e)) return false;
    throw e;
  }
}

/** A thread staff may read: an order's, the shop's own or a store's. Never two people's direct messages. */
export const isOrderThread = async (db: D1Database, chatId: string): Promise<boolean> =>
  !!(await db.prepare('SELECT 1 AS x FROM chats WHERE id = ? AND order_id IS NOT NULL').bind(chatId).first());
