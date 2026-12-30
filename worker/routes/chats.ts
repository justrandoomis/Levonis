import { CHAT_TYPING_TTL_MS, remoteChatTyping, remoteTypingStatement, setChatTyping, typingFrom, typingStatements } from '../lib/chatPresence';
import { Hono } from 'hono';
import { assertSameAccount, sameAccount } from '../lib/chatAccount';
import type { Context } from 'hono';
import type { AppContext, Env } from '../lib/types';
import { requireAuth, badRequest, notFound, forbidden, str, int, HttpError, isPlatformAdmin } from '../lib/http';
import { newId } from '../lib/crypto';
import { rateLimit } from '../lib/ratelimit';
import { headMediaObject } from '../lib/mediaStorage';
import { isSchemaMissing } from '../lib/membershipBenefits';
import { audit } from '../lib/audit';
import { notify, notifyGrouped, peopleAr, stampGroupedCkb } from '../lib/notifications';
import { newMessageNotice, notifyMerchant } from '../lib/merchantNotify';
import { linkSnapshot, resolveLinkCard } from '../lib/linkCards';
import { announceCustomerChatMessage } from './adminChats';
import { spokeBeforeStatement, startsTurn, type SpokeBefore } from '../lib/chatTurn';
import { blockedThreadSql, inThreadSql, personalChatSql, readDoor, readDoorWith, seenAtSql, storeOrderThread, threadRole, writeRefusal, type StoreThread, type ThreadDoor } from '../lib/chatThread';
import {
  answerable,
  chatAttachmentKind,
  chatMessagePublic,
  editOpen,
  editableKind,
  hasInteractions,
  isUnsent,
  keepEarlierTextSql,
  lastKindOf,
  publicPage,
  quotedStatement,
  reactionsByLine,
  reactionsStatement,
  unsendOpen,
  unsentFileStatement,
  unsendableKind,
  type ChatAttachmentKind,
  type ChatRow,
  type ReactionRow,
} from '../lib/chatMessages';
import { afterResponse, openLiveSocket, publishLine, publishRead, publishTyping } from '../lib/chatPublish';
import { requestFileKind } from '../../packages/contracts/src/requestFiles';
import { CHAT_EDIT_WINDOW_MS, CHAT_REACTIONS, CHAT_UNSEND_WINDOW_MS } from '../../packages/contracts/src/chatLive';
import {
  SENDABLE_CARDS,
  boardQuoteSnapshotSql,
  cardInsertStatement,
  clientIdFrom,
  isCardType,
  resolveSendableCard,
  stampActivityStatement,
  stampThreadActivity,
  type ResolvedCard,
} from '../lib/chatCards';
import { requireOfferPrivileges, storeById } from '../lib/merchantAuth';
import { getTierStatus, benefits } from '../lib/entitlements';
import { assertMayOffer } from '../lib/printMatchingStore';
import { approvedAtSql, merchantApproved, merchantIsPublic, publicStoreUnavailable, storeIsPublic, withApprovalSchema } from '../lib/merchantApproval';
import { storeTakesOrders } from '../lib/storeOrderOps';
import { merchantTakesNewWork } from '../lib/communityRequests';
import { blockedEither } from './communityPosts';
import { communityMayEnter, readCommunityGate } from '../lib/communityGate';
import { isDemoId } from '../../packages/contracts/src/demoData';
import { likePattern, sqlLikeClause } from '../lib/sqlLike';
import { safeParse } from '../lib/types';

/**
 * Direct chats. Only participants can read or write a conversation; there is
 * no moderator backdoor by default.
 *
 * THE ONE STAFF EXCEPTION, AND HOW IT IS BOUNDED (audit 04 B6, DECISIONS.md).
 * A merchant-store order's thread belongs to the customer and the seller. An
 * admin handling a dispute or a complaint about that order may READ it — and
 * only read it: they are never added as a participant (so nobody's list, typing
 * dots or unread counts change), they cannot write into it, and every look is
 * an audit row (`admin.chat_read`, one per admin per thread per hour). The
 * shop's OWN order threads are different — there the admin IS the other party,
 * the support desk (worker/routes/adminChats.ts), and joins as before.
 */
export const chatRoutes = new Hono<AppContext>();
chatRoutes.use('*', sameAccount, requireAuth);

export { chatAttachmentKind, chatMessagePublic, publicPage };
export type { ChatAttachmentKind };

/**
 * THE LIVE CONNECTION (row 390): news of every conversation this account is
 * in, until it closes. Who may open it, from where and why is
 * `openLiveSocket`. Registered before `/:id`, which would otherwise take
 * «live» for a conversation's id.
 */
chatRoutes.get('/live', (c) => openLiveSocket(c, 'me'));

async function assertParticipant(db: D1Database, chatId: string, userId: string): Promise<void> {
  const row = await db
    .prepare(`SELECT 1 AS x FROM chat_participants WHERE chat_id = ?1 AND user_id = ?2 AND ${inThreadSql('?1', '?2')}`)
    .bind(chatId, userId)
    .first();
  if (!row) throw forbidden('You are not part of this conversation');
}

/**
 * MAY THIS ACCOUNT WRITE IN THIS THREAD — send a message, attach a file, or
 * show «يكتب…»? The ONE rule every write door asks (review S3).
 *
 * A participant, always; and on a merchant-store order's thread only its
 * customer and its seller. An admin a pre-0118 thread silently joined is still
 * a participant row: the message door refused them CHAT_READ_ONLY while the
 * typing indicator and the upload door asked participation alone, so staff
 * could still drive «يكتب…» on both sides and store files under a thread they
 * may only read. Migration 0119 removes those rows; this refuses them even
 * where one survives.
 */
export async function assertMayWriteInThread(db: D1Database, chatId: string, userId: string): Promise<void> {
  // A BLOCK CLOSES A DIRECT MESSAGE THAT ALREADY EXISTS (0154). POST /open
  // refuses to start one across a block; a pair that had exchanged one line
  // before the block must not keep the thread as a side door. Only the
  // GENERAL chat between two people — an order's or a store's thread is the
  // order's business, not the pair's, and stays as it was. A database behind
  // 0154 has no blocks to enforce (worker/lib/chatThread.ts).
  const refusal = writeRefusal(await readDoor(db, chatId, userId), userId);
  if (refusal) throw refusal;
}

/** The same rule, for a route that also needs the thread's facts. */
async function mayWrite(db: D1Database, chatId: string, userId: string): Promise<ThreadDoor> {
  const door = await readDoor(db, chatId, userId);
  const refusal = writeRefusal(door, userId);
  if (refusal) throw refusal;
  return door;
}

/**
 * The staff read of a merchant↔customer thread, recorded — once per admin per
 * thread per hour, because the thread screen re-reads every few seconds and an
 * audit row per poll would bury the one fact that matters: WHO looked, WHEN.
 * The dedupe is the rate limiter's own fixed-window row (`rate_limits`, keyed
 * by its primary key), so it costs one indexed upsert, not an audit-log scan.
 */
async function auditStaffRead(c: Context<AppContext>, chatId: string, orderId: string): Promise<void> {
  const admin = c.get('user')!;
  const now = Math.floor(Date.now() / 1000);
  const hour = now - (now % 3600);
  const seen = await c.env.DB.prepare(
    `INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, 1)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN window_start = ?2 THEN count + 1 ELSE 1 END,
       window_start = ?2
     RETURNING count`
  )
    .bind(`chat-staff-read:${admin.id}:${chatId}`, hour)
    .first<{ count: number }>();
  if (Number(seen?.count) === 1) {
    await audit(c.env.DB, admin.id, 'admin.chat_read', chatId, { order: orderId, read_only: true });
  }
}

/**
 * A FILE FROM A STORE THREAD, OPENED BY STAFF WHO ONLY READ IT (audit 04 #11).
 *
 * `/files/chat/<chat id>/…` serves a non-participant admin the file
 * (worker/routes/uploads.ts) — the same read-only access the thread itself
 * gives staff — and that access is recorded the same way: one `admin.chat_read`
 * row per admin, thread and hour, shared with the thread read. The shop's own
 * threads are the support desk's work, not a merchant↔customer conversation,
 * so nothing is written for them.
 */
export async function recordStaffChatFileRead(c: Context<AppContext>, chatId: string): Promise<void> {
  const thread = await storeOrderThread(c.env.DB, chatId);
  if (thread) await auditStaffRead(c, chatId, thread.order_id);
}

// The thread's parties (StoreThread, storeThreadOf) live in worker/lib/chatThread.ts.

/**
 * WHO EACH MEMBER IS (chat_participants.role, migration 0124) — written after
 * the membership rows, and best-effort: membership is the access rule, the
 * role only names the sides, so a database a migration behind still opens
 * every thread.
 */
async function setRoles(db: D1Database, chatId: string, roles: Array<[string, 'customer' | 'merchant' | 'support']>): Promise<void> {
  try {
    await db.batch(
      roles.map(([userId, role]) =>
        db.prepare("UPDATE chat_participants SET role = ? WHERE chat_id = ? AND user_id = ? AND role = ''").bind(role, chatId, userId)
      )
    );
  } catch (e) {
    if (!isSchemaMissing(e)) console.error('chat roles not written', chatId, e instanceof Error ? e.message : String(e));
  }
}

/**
 * «رسالة جديدة» TO THE OTHER SIDE of one of a store's threads (audit 04 B10).
 *
 * Once per TURN, not per line: a customer typing four lines in a row is one
 * question waiting, so a line whose predecessor was the same sender's says
 * nothing new — the same rule the shop desk's announce follows. The event key
 * is the message id, so a retried send cannot notify twice. The seller hears
 * it as the STORE's `new_message`, opening the thread in the workspace inbox
 * (worker/lib/merchantNotify.ts: always in-app, outside channels per their
 * `new_messages` switch); the customer as their own `chat_message`.
 */
/**
 * THE CARDS THAT WAIT ON THE OTHER SIDE (docs/COMMUNITY_COMMERCE_CHAT.md §8):
 * a print request waits on the store's quote; a quote and a private product
 * wait on the customer. Each is one notice keyed on its own message, even
 * mid-turn — an updated quote is a new card and a new notice — while every
 * other card and line keeps the turn rule, so a store sending five product
 * cards in a row is still one «new message».
 */
const ASKS_OF: Partial<Record<string, 'seller' | 'customer'>> = {
  print_request: 'seller',
  quote: 'customer',
  custom_product: 'customer',
};

/** «وصلك عرض سعر» — what a card from the store says on the customer's lock screen. */
function customerCardWords(card: ResolvedCard, title: string) {
  const s = card.snapshot;
  const figure = (iqd: unknown) => Math.max(0, Math.trunc(Number(iqd) || 0)).toLocaleString('en-US');
  const nameAr = String(s.name_ar || s.name || title);
  const nameEn = String(s.name || s.name_ar || title);
  switch (card.type) {
    case 'quote':
      return {
        title: Number(s.revision) > 1
          ? { ar: 'عدّل المتجر عرض السعر', en: 'The store updated its quote' }
          : { ar: 'وصلك عرض سعر من المتجر', en: 'The store sent you a quote' },
        body: { ar: `${title} — ${figure(s.price_iqd)} د.ع`, en: `${title} — IQD ${figure(s.price_iqd)}` },
      };
    case 'custom_product':
      return {
        title: { ar: 'أعدّ لك المتجر منتجًا خاصًا', en: 'The store made a private product for you' },
        body: { ar: `${nameAr} — ${figure(s.price_iqd)} د.ع`, en: `${nameEn} — IQD ${figure(s.price_iqd)}` },
      };
    case 'product':
      return { title: { ar: 'أرسل لك المتجر منتجًا', en: 'The store sent you a product' }, body: { ar: nameAr, en: nameEn } };
    default:
      return null;
  }
}

export async function notifyStoreThread(
  env: Env,
  thread: StoreThread,
  chatId: string,
  senderId: string,
  messageId: string,
  card: ResolvedCard | null = null,
  /** Who spoke before this line, when the caller read it with the write; asked otherwise (worker/lib/chatTurn.ts). */
  before?: SpokeBefore
): Promise<void> {
  const toSeller = senderId !== thread.seller_id;
  const recipient = toSeller ? thread.seller_id : thread.customer_id;
  if (!recipient || recipient === senderId) return;
  // A card that waits on the other side's decision is news whoever spoke last.
  const waitsOnThem = !!card && ASKS_OF[card.type] === (toSeller ? 'seller' : 'customer');
  if (!waitsOnThem && !(await startsTurn(env.DB, chatId, senderId, messageId, before))) return;
  const cardTitle = card ? String(card.snapshot.title ?? card.snapshot.name ?? '') : '';
  if (toSeller) {
    await notifyMerchant(
      env,
      { storeId: thread.store_id },
      newMessageNotice(chatId, messageId, { type: thread.context_type, id: thread.context_id }, card ? { type: card.type, title: cardTitle } : null)
    );
    return;
  }
  const words = card ? customerCardWords(card, cardTitle) : null;
  const about =
    words?.body ??
    (thread.context_type === 'store_order'
      ? { ar: `بخصوص الطلب ${thread.context_id}`, en: `About order ${thread.context_id}` }
      : { ar: 'افتح المحادثة لقراءته.', en: 'Open the conversation to read it.' });
  await notify(env.DB, {
    userId: recipient,
    kind: 'chat_message',
    title_ar: words?.title.ar ?? 'ردّ المتجر على رسالتك',
    title_en: words?.title.en ?? 'The store replied to your message',
    body_ar: about.ar,
    body_en: about.en,
    link: `/chat/${chatId}`,
    entity_type: 'chat',
    entity_id: chatId,
    eventKey: `chat_msg:${messageId}`,
  });
}

/**
 * THE CONVERSATION LIST. Every page change asks it (the bottom bar's badge), so
 * it is one statement that reads each thread's LAST LINE once — not once for
 * its text and again for its time — counts unread only for the hundred threads
 * it returns, and counts them over the index range after `last_read_at` rather
 * than the whole conversation (`COALESCE`, because an `IS NULL OR` cannot use
 * the range).
 *
 * `schema`: a Worker that ships ahead of a migration (the incident
 * tests/deployAheadOfMigrations.test.ts records) would 500 the whole list on a
 * missing column, so it asks again for less: without 0260 nothing is unsent;
 * without 0110/0150/0154 an attachment is 📷 whatever it is, and no block hides
 * a thread.
 */
function chatListSql(schema: 'full' | 'no-unsend' | 'oldest'): string {
  const unsend = schema === 'full';
  const newer = schema !== 'oldest';
  const kindCases = newer
    ? `WHEN lm.attachment_kind = 'audio' THEN '🎤'
                 WHEN lm.attachment_kind = 'file' THEN '📄'
                 WHEN lm.attachment_kind = 'video' THEN '🎬'
                 `
    : '';
  return `WITH mine AS (
       SELECT cp.chat_id, cp.last_read_at,
              (SELECT m.rowid FROM chat_messages m WHERE m.chat_id = cp.chat_id
                ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1) AS last_row
         FROM chat_participants cp
         JOIN chats ch ON ch.id = cp.chat_id
        WHERE cp.user_id = ?1 AND ${personalChatSql('ch', '?1')}
      -- A general thread with someone this reader BLOCKED leaves their inbox
      -- (0154); the other side's list is not consulted, so nothing there says
      -- a block happened. Order and store threads stay whatever the pair did.
      ${newer ? `AND NOT (ch.order_id IS NULL AND ch.context_type = '' AND EXISTS (
              SELECT 1 FROM chat_participants o JOIN user_blocks b ON b.user_id = ?1 AND b.blocked_id = o.user_id
               WHERE o.chat_id = ch.id AND o.user_id <> ?1))` : ''}
     ), shown AS (
       SELECT mine.*, lm.created_at AS last_at
         FROM mine LEFT JOIN chat_messages lm ON lm.rowid = mine.last_row
        ORDER BY last_at DESC NULLS LAST
        LIMIT 100
     )
     SELECT ch.id,
            ch.order_id,
            -- An attachment-only message has an empty body; the list shows
            -- what it IS instead of a blank line (a voice note reads 🎤).
            CASE WHEN lm.rowid IS NULL THEN NULL
                 ${unsend ? "WHEN lm.deleted_at IS NOT NULL THEN ''" : ''}
                 WHEN lm.body <> '' THEN lm.body
                 ${kindCases}WHEN lm.file_key IS NOT NULL THEN '📷'
                 ELSE '' END AS last_message,
            shown.last_at,
            (SELECT COUNT(*) FROM chat_messages m
               WHERE m.chat_id = ch.id AND m.created_at > COALESCE(shown.last_read_at, '')
                 AND m.sender_id <> ?1${unsend ? ' AND m.deleted_at IS NULL' : ''}) AS unread,
            u.username AS other_username,
            u.name AS other_name,
            -- A STORE'S thread (0031/0124) is named by the store to its
            -- customer — never by the owner's personal name.
            ch.context_type,
            s.name AS store_name,
            s.logo_key AS store_logo_key,
            CASE WHEN s.user_id = ?1 THEN 1 ELSE 0 END AS is_seller,
            lm.sender_id AS lm_sender_id,
            lm.file_key AS lm_file_key,
            ${newer ? 'lm.attachment_kind' : 'NULL'} AS lm_attachment_kind,
            ${newer ? 'lm.card_type' : 'NULL'} AS lm_card_type,
            ${unsend ? 'lm.deleted_at IS NOT NULL' : '0'} AS lm_deleted,
            CASE WHEN lm.sender_id = ?1${newer ? ` AND NOT ${blockedThreadSql('ch', '?1')}` : ''} THEN ${seenAtSql('ch.id', '?1')} END AS others_read_at
       FROM shown
       JOIN chats ch ON ch.id = shown.chat_id
       LEFT JOIN chat_messages lm ON lm.rowid = shown.last_row
       LEFT JOIN merchant_stores s ON s.id = ch.store_id AND ch.context_type IN ('store','store_order','request')
       LEFT JOIN users u ON u.id = (SELECT p2.user_id FROM chat_participants p2
                                     WHERE p2.chat_id = ch.id AND p2.user_id <> ?1
                                       AND ${inThreadSql('p2.chat_id', 'p2.user_id')} LIMIT 1)
      ORDER BY shown.last_at DESC NULLS LAST`;
}

chatRoutes.get('/', async (c) => {
  const user = c.get('user')!;
  const list = (schema: Parameters<typeof chatListSql>[0]) =>
    c.env.DB.prepare(chatListSql(schema)).bind(user.id).all<ChatRow>();
  let results: ChatRow[] = [];
  for (const schema of ['full', 'no-unsend', 'oldest'] as const) {
    try {
      ({ results } = await list(schema));
      break;
    } catch (e) {
      if (!isSchemaMissing(e) || schema === 'oldest') throw e;
      console.error(`chat_messages is behind the deployment (asked: ${schema}): ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return c.json({
    success: true,
    chats: results.map((row) => {
      const {
        store_name, store_logo_key, is_seller, others_read_at,
        lm_sender_id, lm_file_key, lm_attachment_kind, lm_card_type, lm_deleted, ...r
      } = row;
      const asCustomer = typeof store_name === 'string' && store_name !== '' && !Number(is_seller);
      const lastMine = lm_sender_id === user.id;
      return {
        ...r,
        // Null in a thread nobody has written in.
        last_kind: lm_sender_id
          ? lastKindOf({ deleted: lm_deleted, card_type: lm_card_type, attachment_kind: lm_attachment_kind, file_key: lm_file_key })
          : null,
        last_mine: lastMine,
        // My last line was seen: the other side has read at least up to it (`seenAtSql`).
        last_read: lastMine && typeof others_read_at === 'string' && others_read_at >= String(r.last_at ?? ''),
        other_name: asCustomer ? store_name : r.other_name,
        other_username: asCustomer ? null : r.other_username,
        store: typeof store_name === 'string' && store_name
          ? { name: store_name, logoUrl: store_logo_key ? `/files/${String(store_logo_key)}` : null, mine: !!Number(is_seller) }
          : null,
      };
    }),
  });
});

/**
 * The store's one thread for this context (a customer, or a request), found or
 * created. ONE per (context, store, subject) — the unique index of 0124 — so
 * two first opens that race both end in the same thread. Both parties are
 * members from the start, and nobody else ever is.
 */
export async function openStoreThread(
  db: D1Database,
  t: { contextType: 'store' | 'request'; contextId: string; storeId: string; merchantId: string; customerId: string; sellerId: string }
): Promise<string> {
  const find = () =>
    db
      .prepare('SELECT id FROM chats WHERE context_type = ? AND store_id = ? AND context_id = ?')
      .bind(t.contextType, t.storeId, t.contextId)
      .first<{ id: string }>();
  const members = (chatId: string) =>
    [t.customerId, t.sellerId].map((u) =>
      db.prepare('INSERT OR IGNORE INTO chat_participants (chat_id, user_id) VALUES (?, ?)').bind(chatId, u)
    );
  let chatId = (await find())?.id ?? '';
  if (chatId) {
    await db.batch(members(chatId));
  } else {
    chatId = newId('chat');
    try {
      await db.batch([
        db
          .prepare('INSERT INTO chats (id, context_type, context_id, store_id, merchant_id) VALUES (?, ?, ?, ?, ?)')
          .bind(chatId, t.contextType, t.contextId, t.storeId, t.merchantId),
        ...members(chatId),
      ]);
    } catch (e) {
      const won = await find();
      if (!won) throw e;
      chatId = won.id;
      await db.batch(members(chatId));
    }
  }
  await setRoles(db, chatId, [[t.customerId, 'customer'], [t.sellerId, 'merchant']]);
  return chatId;
}

/**
 * HAS THIS CUSTOMER ALREADY GOT BUSINESS WITH THIS MERCHANT? (E12.) A
 * COMMERCE conversation both accounts are members of (the store's thread with
 * them, a request's, a store order's, or an order chat), a store order, or a
 * community order. The question a new thread to a merchant the public may not
 * see asks before refusing: existing work stays open.
 *
 * NOT a personal DM (`context_type = ''` and no `order_id`): `{userId}` opens
 * one with any account on demand, so counting it let a stranger open a DM
 * first and then the hidden store's thread (review finding 3).
 */
export async function customerKnowsMerchant(db: D1Database, customerId: string, merchantId: string, merchantUserId: string): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT
         EXISTS (SELECT 1 FROM chat_participants a JOIN chat_participants b ON b.chat_id = a.chat_id AND b.user_id = ?3
                   JOIN chats ch ON ch.id = a.chat_id AND (ch.context_type <> '' OR ch.order_id IS NOT NULL)
                  WHERE a.user_id = ?1) AS thread,
         EXISTS (SELECT 1 FROM orders o WHERE o.user_id = ?1 AND o.merchant_id = ?2) AS store_order,
         EXISTS (SELECT 1 FROM community_orders co WHERE co.customer_id = ?1 AND co.merchant_id = ?2) AS community_order`
    )
    .bind(customerId, merchantId, merchantUserId)
    .first<{ thread: number; store_order: number; community_order: number }>();
  return !!row && (Number(row.thread) === 1 || Number(row.store_order) === 1 || Number(row.community_order) === 1);
}

/**
 * Opens (or returns) a chat.
 *
 * TWO KINDS, and the difference matters. `{userId}` is the general direct
 * message — one per pair, exactly as before. `{orderId}` is a thread ABOUT
 * that order: it has a subject, it belongs on the order screen, and it is
 * deliberately NOT the same thread as the customer's general DM, so "which
 * colour did you mean?" does not end up buried in an unrelated conversation
 * six months later.
 *
 * An order thread may be opened by the order's OWNER or by an admin, and by
 * nobody else. The two participants are always the customer and whoever
 * opened it — an admin, in practice.
 */
chatRoutes.post('/open', async (c) => {
  await rateLimit(c, 'chat-open', 60, 3600);
  const user = c.get('user')!;
  const body = await c.req.json().catch(() => ({}));

  if (body.orderId !== undefined) {
    const orderId = str(body.orderId, 'orderId', { min: 1, max: 60 });
    const order = await c.env.DB.prepare(
      `SELECT o.id, o.user_id, o.merchant_id, m.user_id AS merchant_user_id
         FROM orders o LEFT JOIN community_merchants m ON m.id = o.merchant_id
        WHERE o.id = ?`
    )
      .bind(orderId)
      .first<{ id: string; user_id: string; merchant_id: string | null; merchant_user_id: string | null }>();
    if (!order) throw notFound('Order not found');
    const isAdmin = isPlatformAdmin(c);
    // The order's owner, an admin — or, for a merchant-store order, the
    // merchant who has to fulfil it. A seller who cannot ask "which colour
    // did you mean?" can only guess, and guessing ships the wrong thing.
    const isSeller = order.merchant_user_id !== null && order.merchant_user_id === user.id;
    const isCustomer = order.user_id === user.id;
    if (!isAdmin && !isSeller && !isCustomer) throw forbidden('This is not your order');

    const existing = await c.env.DB.prepare('SELECT id FROM chats WHERE order_id = ?')
      .bind(orderId)
      .first<{ id: string }>();

    /*
     * A MERCHANT-STORE ORDER'S THREAD IS THE CUSTOMER'S AND THE SELLER'S.
     *
     * Both are members from the moment it exists (audit 04 B10: a customer who
     * opened it first was alone in it, and the shop desk excludes store orders,
     * so the question reached nobody). An admin who is neither is answered
     * READ-ONLY and is never added — staff joining a private merchant thread
     * silently is exactly what B6 found. They get the thread to read (audited
     * on each read) or nothing, if none exists yet: an admin does not start
     * a conversation between two other people.
     */
    if (order.merchant_id && order.merchant_user_id) {
      if (!isCustomer && !isSeller) {
        return c.json({ success: true, chatId: existing?.id ?? null, orderId, readOnly: true });
      }
      const chatId = existing?.id ?? newId('chat');
      // The thread is the STORE's (migration 0124): its context is the order,
      // and the store and merchant come from the order row, never the caller.
      const stmts = existing
        ? []
        : [
            c.env.DB.prepare(
              `INSERT INTO chats (id, order_id, context_type, context_id, store_id, merchant_id)
               VALUES (?1, ?2, 'store_order', ?2, (SELECT id FROM merchant_stores WHERE merchant_id = ?3), ?3)`
            ).bind(chatId, orderId, order.merchant_id),
          ];
      for (const member of new Set([order.user_id, order.merchant_user_id])) {
        stmts.push(
          c.env.DB.prepare('INSERT OR IGNORE INTO chat_participants (chat_id, user_id) VALUES (?, ?)').bind(chatId, member)
        );
      }
      try {
        await c.env.DB.batch(stmts);
      } catch (e) {
        // Two first opens raced (UNIQUE on chats.order_id): the other one made
        // the thread — use it.
        const won = await c.env.DB.prepare('SELECT id FROM chats WHERE order_id = ?').bind(orderId).first<{ id: string }>();
        if (!won) throw e;
        await c.env.DB.batch(
          [...new Set([order.user_id, order.merchant_user_id])].map((member) =>
            c.env.DB.prepare('INSERT OR IGNORE INTO chat_participants (chat_id, user_id) VALUES (?, ?)').bind(won.id, member)
          )
        );
        await setRoles(c.env.DB, won.id, [[order.user_id, 'customer'], [order.merchant_user_id, 'merchant']]);
        return c.json({ success: true, chatId: won.id, orderId });
      }
      await setRoles(c.env.DB, chatId, [[order.user_id, 'customer'], [order.merchant_user_id, 'merchant']]);
      return c.json({ success: true, chatId, orderId });
    }

    // THE SHOP'S OWN ORDER: the admin is the other party (the support desk).
    if (existing) {
      // An admin opening an existing thread joins it — the first admin to
      // reply is rarely the one who reads it next, and a thread nobody else
      // can open is a thread that gets abandoned.
      if (isAdmin) {
        await c.env.DB
          .prepare('INSERT OR IGNORE INTO chat_participants (chat_id, user_id) VALUES (?, ?)')
          .bind(existing.id, user.id)
          .run();
      }
      return c.json({ success: true, chatId: existing.id, orderId, desk: !isCustomer });
    }

    const chatId = newId('chat');
    const stmts = [
      c.env.DB.prepare('INSERT INTO chats (id, order_id) VALUES (?, ?)').bind(chatId, orderId),
      c.env.DB
        .prepare('INSERT INTO chat_participants (chat_id, user_id) VALUES (?, ?)')
        .bind(chatId, order.user_id),
    ];
    if (user.id !== order.user_id) {
      stmts.push(
        c.env.DB.prepare('INSERT INTO chat_participants (chat_id, user_id) VALUES (?, ?)').bind(chatId, user.id)
      );
    }
    await c.env.DB.batch(stmts);
    await setRoles(c.env.DB, chatId, [[order.user_id, 'customer'], ...(user.id !== order.user_id ? [[user.id, 'support'] as [string, 'support']] : [])]);
    return c.json({ success: true, chatId, orderId, desk: !isCustomer });
  }

  /*
   * A request thread belongs to the customer and ONE merchant. Only an
   * eligible workshop may start a pre-offer inquiry on an open public post.
   * Other shoppers contact the merchant through its own storefront.
   */
  if (body.requestId !== undefined) {
    const requestId = str(body.requestId, 'requestId', { min: 1, max: 60 });
    const request = await c.env.DB.prepare('SELECT id, customer_id, state, visibility, expires_at FROM community_requests WHERE id = ?')
      .bind(requestId)
      .first<{ id: string; customer_id: string; state: string; visibility: string; expires_at: string | null }>();
    if (!request) throw notFound('Request not found');
    const isCustomer = request.customer_id === user.id;
    const merchantId = isCustomer ? str(body.merchantId, 'merchantId', { min: 1, max: 60 }) : '';
    let offer = await c.env.DB.prepare(
      `SELECT m.id AS merchant_id, m.user_id AS merchant_user_id, s.id AS store_id
         FROM community_offers o
         JOIN community_merchants m ON m.id = o.merchant_id
         JOIN merchant_stores s ON s.merchant_id = m.id
        WHERE o.request_id = ?1 AND o.state IN ('pending','accepted')
          AND ${isCustomer ? 'm.id = ?2' : 'm.user_id = ?2'}
        LIMIT 1`
    )
      .bind(requestId, isCustomer ? merchantId : user.id)
      .first<{ merchant_id: string; merchant_user_id: string; store_id: string }>();
    if (!offer && !isCustomer && body.inquire === true && request.visibility === 'public' &&
        ['open', 'receiving_offers'].includes(request.state) && (!request.expires_at || request.expires_at > new Date().toISOString())) {
      await rateLimit(c, 'chat-request-inquiry', 15, 3600);
      if (!communityMayEnter(await readCommunityGate(c.env.DB), user)) throw forbidden('Community unavailable');
      const ctx = await requireOfferPrivileges(c);
      if (!benefits.communityOffers(await getTierStatus(c.env.DB, user.id)) ||
          await blockedEither(c.env.DB, user.id, request.customer_id)) throw forbidden('Request inquiry unavailable');
      await assertMayOffer(c.env, requestId, ctx.merchant.id);
      offer = { merchant_id: ctx.merchant.id, merchant_user_id: user.id, store_id: ctx.store.id };
    }
    if (!offer || offer.merchant_user_id === request.customer_id) {
      throw new HttpError(403, 'Only the requester and a merchant with an offer on it can talk about this request', 'REQUEST_THREAD_NOT_ALLOWED');
    }
    const chatId = await openStoreThread(c.env.DB, {
      contextType: 'request',
      contextId: requestId,
      storeId: offer.store_id,
      merchantId: offer.merchant_id,
      customerId: request.customer_id,
      sellerId: offer.merchant_user_id,
    });
    return c.json({ success: true, chatId, requestId, context: 'request' });
  }

  // A storefront may open the conversation by MERCHANT id, so the public
  // store payload never has to carry the merchant's account id at all. With a
  // store, it is the STORE's thread with this customer — one per pair, listed
  // in the store's inbox — and not the two accounts' personal DM.
  let otherUserId: string;
  if (body.merchantId !== undefined && body.userId === undefined) {
    const merchantId = str(body.merchantId, 'merchantId', { min: 1, max: 60 });
    const m = await withApprovalSchema((schema) =>
      c.env.DB.prepare(
        `SELECT m.user_id, m.status, ${approvedAtSql('m', schema)} AS approved_at, s.id AS store_id, s.status AS store_status
           FROM community_merchants m LEFT JOIN merchant_stores s ON s.merchant_id = m.id WHERE m.id = ?`
      )
        .bind(merchantId)
        .first<{ user_id: string; status: string; approved_at: string | null; store_id: string | null; store_status: string | null }>()
    );
    if (!m) throw notFound('Store not found');
    if (m.user_id === user.id) throw badRequest('You cannot chat with yourself');
    // A demo shop (worker/lib/communityDemo.ts) is only for those who may enter
    // the closed community; anyone else gets the storefront's one refusal.
    if (isDemoId(merchantId) && !communityMayEnter(await readCommunityGate(c.env.DB), user)) throw publicStoreUnavailable();
    /*
     * E12 (Community V3 push 1.4): A NEW conversation by merchant id only with
     * a merchant the public may see — not suspended, approved, its store not
     * suspended. Anyone else answers the one generic refusal the storefront
     * gives (C9), UNLESS this customer already has business with them: an
     * order, or a conversation already open. Those go on — finishing existing
     * work is never closed.
     */
    const isPublic = merchantIsPublic(m) && (!m.store_id || storeIsPublic({ status: m.store_status }));
    if (!isPublic && !(await customerKnowsMerchant(c.env.DB, user.id, merchantId, m.user_id))) throw publicStoreUnavailable();
    if (m.store_id) {
      // A customer following the shortcut from a public request may have
      // blocked the store after the thread loaded. Check again at click time.
      if (body.fromRequest === true && await blockedEither(c.env.DB, user.id, m.user_id)) {
        throw new HttpError(403, 'You cannot message this account', 'BLOCKED');
      }
      const chatId = await openStoreThread(c.env.DB, {
        contextType: 'store',
        contextId: user.id,
        storeId: m.store_id,
        merchantId,
        customerId: user.id,
        sellerId: m.user_id,
      });
      return c.json({ success: true, chatId, context: 'store' });
    }
    otherUserId = m.user_id;
  } else {
    otherUserId = str(body.userId, 'userId', { min: 1, max: 60 });
  }
  if (otherUserId === user.id) throw badRequest('You cannot chat with yourself');
  const other = await c.env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(otherUserId).first();
  if (!other) throw notFound('User not found');
  // A block is mutual silence (0154): neither side opens a direct message to
  // the other. A database behind 0154 has no blocks to consult.
  const blocked = await blockedEither(c.env.DB, user.id, otherUserId).catch((e: unknown) => {
    if (isSchemaMissing(e)) return false;
    throw e;
  });
  if (blocked) throw new HttpError(403, 'You cannot message this account', 'BLOCKED');

  // Only a GENERAL chat is reused here — an order thread must never be
  // returned as if it were the pair's direct message.
  // …and never a STORE's thread either (0124): a store's conversation with a
  // customer, or a request's, has two members too, and returning it here put
  // a personal message into the store's inbox.
  const existing = await c.env.DB.prepare(
    `SELECT a.chat_id FROM chat_participants a
       JOIN chat_participants b ON b.chat_id = a.chat_id AND b.user_id = ?
       JOIN chats ch ON ch.id = a.chat_id AND ch.order_id IS NULL AND ch.context_type = ''
      WHERE a.user_id = ?`
  )
    .bind(otherUserId, user.id)
    .first<{ chat_id: string }>();
  if (existing) return c.json({ success: true, chatId: existing.chat_id });

  const chatId = newId('chat');
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO chats (id) VALUES (?)').bind(chatId),
    c.env.DB.prepare('INSERT INTO chat_participants (chat_id, user_id) VALUES (?, ?)').bind(chatId, user.id),
    c.env.DB.prepare('INSERT INTO chat_participants (chat_id, user_id) VALUES (?, ?)').bind(chatId, otherUserId),
  ]);
  return c.json({ success: true, chatId });
});

/**
 * WHO THIS CONVERSATION IS WITH, AND WHAT THIS READER MAY SEND IN IT.
 *
 * The thread screen's header used to be the other account's personal name,
 * found by scanning the whole conversation list — so a customer talking to a
 * shop read the owner's first name, never the shop's. Now the store is the
 * thread's identity (its name, its logo, whether it is open), the customer is
 * named to the store the way the inbox already names them, and `can` says
 * which cards this side may send here — the same rules the send door
 * enforces (worker/lib/chatCards.ts), so the menu never offers a refusal.
 *
 * Staff reading a merchant↔customer order thread get the same answer, read-only.
 * Nothing private crosses: no phone, no e-mail, no address.
 */
/** One request, one counterparty. Opening a conversation from a posted offer
 * exposes only that merchant's current terms to the two parties, without
 * inserting a message in the merchant's name.
 */
async function requestSummary(db: D1Database, thread: StoreThread) {
  const now = new Date().toISOString();
  const row = await db.prepare(
    `SELECT r.id, r.title, r.state, r.expires_at,
            (SELECT ch.id FROM chats ch
               JOIN chat_participants buyer ON buyer.chat_id = ch.id AND buyer.user_id = ?4
               JOIN chat_participants seller ON seller.chat_id = ch.id AND seller.user_id = ?6
              WHERE ch.context_type = 'store' AND ch.context_id = ?4 AND ch.store_id = ?5 AND ch.merchant_id = ?2
              LIMIT 1) AS store_chat_id,
            EXISTS (SELECT 1 FROM user_blocks b WHERE (b.user_id = ?4 AND b.blocked_id = ?6)
                                                    OR (b.user_id = ?6 AND b.blocked_id = ?4)) AS blocked,
            (SELECT v.hash FROM community_request_revisions v WHERE v.request_id = r.id AND v.revision = r.revision) AS hash,
            o.id AS offer_id,
            CASE WHEN o.state = 'pending' AND o.request_revision = r.revision
              AND (o.expires_at IS NULL OR o.expires_at = '' OR o.expires_at > ?1)
              THEN ${boardQuoteSnapshotSql} END AS snapshot
       FROM community_requests r LEFT JOIN community_offers o ON o.request_id = r.id
        AND o.merchant_id = ?2 AND o.state IN ('pending','superseded','accepted')
      WHERE r.id = ?3 AND r.customer_id = ?4 AND r.visibility = 'public' AND r.state <> 'draft' LIMIT 1`
  ).bind(now, thread.merchant_id, thread.context_id, thread.customer_id, thread.store_id, thread.seller_id)
    .first<{ id: string; title: string; state: string; hash: string | null; expires_at: string | null; offer_id: string | null; snapshot: string | null; store_chat_id: string | null; blocked: number }>()
    .catch((err: unknown) => {
      if (!isSchemaMissing(err)) throw err;
      return null;
    });
  if (!row) return null;
  const open = ['open', 'receiving_offers'].includes(row.state) && (!row.expires_at || row.expires_at > now);
  const offer = open && row.snapshot ? safeParse<Record<string, unknown> | null>(row.snapshot, null) : null;
  return {
    id: row.id, title: row.title, hash: row.hash, quote: open && !row.offer_id, offer,
    store_chat_id: row.blocked ? null : row.store_chat_id,
    store_merchant_id: row.blocked ? null : thread.merchant_id,
  };
}

chatRoutes.get('/:id', async (c) => {
  const user = c.get('user')!;
  const chatId = str(c.req.param('id'), 'chatId', { min: 1, max: 60 });
  const door = await readDoor(c.env.DB, chatId, user.id);
  const readOnly = !door.member;
  if (readOnly && !(isPlatformAdmin(c) && door.storeOrder)) throw forbidden('You are not part of this conversation');
  const thread = door.store;
  const role = readOnly ? 'staff' : thread ? (threadRole(thread, user.id) ?? 'member') : 'member';
  // Staff may be members of the shop's OWN order threads (the support desk).
  const writeBlocked = readOnly || (!!thread && thread.context_type === 'store_order' && role === 'member');

  let store: Record<string, unknown> | null = null;
  let customWork = false;
  if (thread) {
    const ctx = await storeById(c.env.DB, thread.store_id);
    if (ctx) {
      const open = (await storeTakesOrders(c.env.DB, ctx)).ok;
      // Custom work (a print request to this store) needs the store to take
      // custom requests AND new work — asked here so the menu never offers a
      // door the send would refuse (worker/routes/chatCommerce.ts).
      customWork =
        Number(ctx.store.accepts_custom_requests) === 1 &&
        (await merchantTakesNewWork(c.env.DB, {
          merchantStatus: ctx.merchant.status,
          storeStatus: ctx.store.status,
          merchantApproved: merchantApproved(ctx.merchant),
          ownerUserId: ctx.store.user_id,
        }));
      store = {
        id: ctx.store.id,
        name: ctx.store.name,
        slug: ctx.store.slug,
        logoUrl: ctx.store.logo_key ? `/files/${ctx.store.logo_key}` : null,
        url: `/community/store/${encodeURIComponent(ctx.store.slug)}`,
        // A suspended store is «غير متاح» to its customers — never why.
        open,
      };
    }
  }

  // The other side, by the name this reader should see it by.
  let other: { name: string; username: string } | null = null;
  if (thread && role === 'merchant') {
    const u = await c.env.DB.prepare('SELECT name, username FROM users WHERE id = ?')
      .bind(thread.customer_id)
      .first<{ name: string | null; username: string | null }>();
    other = { name: String(u?.name ?? ''), username: String(u?.username ?? '') };
  } else if (!thread) {
    const u = await c.env.DB.prepare(
      `SELECT u.name, u.username FROM chat_participants p JOIN users u ON u.id = p.user_id
        WHERE p.chat_id = ? AND p.user_id <> ? AND ${inThreadSql('p.chat_id', 'p.user_id')} LIMIT 1`
    )
      .bind(chatId, user.id)
      .first<{ name: string | null; username: string | null }>();
    other = u ? { name: String(u.name ?? ''), username: String(u.username ?? '') } : null;
  }
  // Staff read two people: which writer is the store and which the customer, so neither is drawn as the other.
  let sides: { store_user_id: string; customer_id: string; customer: { name: string; username: string } } | null = null;
  if (thread && role === 'staff') {
    const u = await c.env.DB.prepare('SELECT name, username FROM users WHERE id = ?')
      .bind(thread.customer_id)
      .first<{ name: string | null; username: string | null }>();
    sides = {
      store_user_id: String(thread.seller_id),
      customer_id: String(thread.customer_id),
      customer: { name: String(u?.name ?? ''), username: String(u?.username ?? '') },
    };
  }

  const party = role === 'customer' || role === 'merchant';
  // Starting custom work follows Levo Community's switch (D9).
  const communityOpen = party && communityMayEnter(await readCommunityGate(c.env.DB), user);
  const commerceThread = !!thread && thread.context_type === 'store' && !writeBlocked;
  const request = thread?.context_type === 'request' && party && !writeBlocked ? await requestSummary(c.env.DB, thread) : null;
  c.header('Cache-Control', 'private, no-store');
  return c.json({
    success: true,
    chat: {
      id: chatId,
      context: { type: thread ? thread.context_type : door.orderId ? 'order' : 'direct', id: thread ? thread.context_id : (door.orderId ?? '') },
      order_id: door.orderId,
      ...(request ? { request: {
        ...request, actions: !request.offer ? [] : role === 'customer' ? ['accept', 'decline'] : ['withdraw'],
      } } : {}),
      role,
      read_only: writeBlocked,
      store,
      other,
      ...(sides ? { sides } : {}),
      can: {
        product_card: !!thread && party && !writeBlocked,
        store_card: !!thread && party && !writeBlocked,
        print_request: commerceThread && role === 'customer' && communityOpen && customWork,
        quote: (commerceThread || request?.quote === true) && role === 'merchant' && communityOpen,
        // A private product is store commerce, sold through the store cart:
        // not gated by the community switch, gated by the store selling (D9).
        custom_product: commerceThread && role === 'merchant' && !!store?.open,
      },
    },
  });
});

/**
 * THE PRODUCT PICKER: this thread's store's products that a customer could buy
 * — published, not hidden, never another store's and never a private one. The
 * same rows either side sees; a card sent from here is re-checked by the send
 * door all the same. Newest first, `?q=` on the name, paged by `created_at|id`.
 */
chatRoutes.get('/:id/products', async (c) => {
  const user = c.get('user')!;
  const chatId = str(c.req.param('id'), 'chatId', { min: 1, max: 60 });
  const thread = (await mayWrite(c.env.DB, chatId, user.id)).store;
  if (!thread || !threadRole(thread, user.id)) throw badRequest('Products are sent in a conversation with a store', 'CARD_NOT_ALLOWED_HERE');
  const limit = int(c.req.query('limit'), 'limit', { min: 1, max: 40, def: 20 });
  const q = likePattern(c.req.query('q'));
  if (q) await rateLimit(c, 'chat-product-search', 60, 60);
  const beforeRaw = (c.req.query('cursor') ?? '').slice(0, 200);
  const bar = beforeRaw.lastIndexOf('|');
  const cursor = bar === -1 ? { at: '', id: '' } : { at: beforeRaw.slice(0, bar), id: beforeRaw.slice(bar + 1) };
  const { results } = await c.env.DB.prepare(
    `SELECT p.id, p.slug, p.name, p.name_ar, p.images, p.price_iqd, p.original_price_iqd, p.track_stock, p.stock,
            p.variant_mode, p.created_at,
            (SELECT MIN(COALESCE(v.price_iqd, p.price_iqd)) FROM community_product_variants v
              WHERE v.product_id = p.id AND v.active = 1) AS v_min,
            (SELECT MAX(COALESCE(v.price_iqd, p.price_iqd)) FROM community_product_variants v
              WHERE v.product_id = p.id AND v.active = 1) AS v_max
       FROM community_products p
      WHERE p.store_id = ?1 AND p.lifecycle = 'active' AND p.status = 'active'
        AND (?2 = '' OR ${sqlLikeClause(['p.name', 'p.name_ar'], '?2')})
        AND (?3 = '' OR p.created_at < ?3 OR (p.created_at = ?3 AND p.id < ?4))
      ORDER BY p.created_at DESC, p.id DESC LIMIT ?5`
  )
    .bind(thread.store_id, q, cursor.at, cursor.id, limit)
    .all<Record<string, unknown>>();
  const rows = results ?? [];
  const last = rows.length === limit ? rows[rows.length - 1] : null;
  c.header('Cache-Control', 'private, no-store');
  return c.json({
    success: true,
    products: rows.map((p) => {
      const variants = p.variant_mode === 'variants' && p.v_min !== null && p.v_min !== undefined;
      const lo = variants ? Number(p.v_min) : Number(p.price_iqd ?? 0);
      const hi = variants ? Number(p.v_max ?? lo) : lo;
      const images = safeParse<unknown[]>(p.images, []);
      const image = (Array.isArray(images) ? images : []).find((x): x is string => typeof x === 'string' && x.startsWith('/files/')) ?? null;
      return {
        id: p.id,
        name: p.name,
        name_ar: p.name_ar,
        image,
        price_iqd: lo,
        price_max_iqd: hi > lo ? hi : null,
        original_price_iqd: p.original_price_iqd ?? null,
        in_stock: !Number(p.track_stock) || Number(p.stock) > 0,
        variants: p.variant_mode === 'variants',
      };
    }),
    next_cursor: last ? `${String(last.created_at)}|${String(last.id)}` : null,
  });
});

// Presence inherits authentication and the app's CSRF/host checks. Both
// operations require membership; an admin is NOT implicitly a participant.
chatRoutes.get('/:id/typing', async (c) => {
  const chatId = str(c.req.param('id'), 'chatId', { min: 1, max: 60 });
  const user = c.get('user')!;
  await assertParticipant(c.env.DB, chatId, user.id);
  c.header('Cache-Control', 'private, no-store');
  return c.json({ success: true, ...await remoteChatTyping(c.env.DB, chatId, user.id) });
});
chatRoutes.post('/:id/typing', async (c) => {
  const chatId = str(c.req.param('id'), 'chatId', { min: 1, max: 60 });
  const user = c.get('user')!;
  // «يكتب…» is a write: only the parties to a store thread show it (review S3).
  const charged = rateLimit(c, 'chat-typing', 90, 60);
  charged.catch(() => {});
  await assertMayWriteInThread(c.env.DB, chatId, user.id);
  await charged;
  const body = await c.req.json().catch(() => ({}));
  if (typeof body.typing !== 'boolean') throw badRequest('typing must be a boolean');
  const typing: boolean = body.typing;
  await setChatTyping(c.env.DB, chatId, user.id, typing);
  await afterResponse(c, 'chat typing event', () => publishTyping(c.env, chatId, user.id, typing, CHAT_TYPING_TTL_MS));
  c.header('Cache-Control', 'private, no-store');
  return c.json({ success: true });
});

/**
 * A THREAD, NEWEST FIRST IN PAGES (audit 04 B5).
 *
 * This returned `ORDER BY created_at ASC LIMIT 500` — the OLDEST 500 — so on a
 * long thread every message after the 500th was invisible, including the one
 * that had just been sent. Now the default answer is the newest `limit`
 * messages (oldest→newest, the order a thread is drawn in), and `before` pages
 * backwards: `older_cursor` is `<created_at>|<id>` of the oldest message
 * returned, or null when there is nothing older. The id breaks ties, so a
 * page boundary never drops a message that shares its timestamp.
 *
 * Only the newest page marks the thread read: scrolling back through history
 * is not reading what just arrived. `?peek=1` never does: a screen that shows
 * the thread before the person looks at it says so itself, with POST /:id/read.
 *
 * ONE TRIP (row 390): who is asking, the page, how far the others have read
 * and the read mark travel together. The mark names this account's own member
 * row and asks whether it still counts (`inThreadSql`), so for anybody who is
 * not in the thread it changes nothing.
 */
const PAGE_DEFAULT = 60;
/** More new or changed lines than this and `/sync` says «read the thread again». */
const SYNC_MAX = 100;
/** `/sync` looks this far behind the cursor: a line is stamped a moment before it is stored, and two clocks differ. */
const SYNC_OVERLAP_MS = 5_000;
/** The cards whose state `/sync` reads again: those among the newest lines. */
const SYNC_CARD_LINES = 60;
const SYNC_CARDS = 20;

const othersReadStatement = (db: D1Database, chatId: string, userId: string) =>
  db.prepare(`SELECT ${seenAtSql('?1', '?2')} AS at`).bind(chatId, userId);
/** How far the others have read: withheld across a block, as the live `read` event is (`announceRead`). */
const readState = (door: ThreadDoor, at: unknown): { others_read_at: string | null } => ({
  others_read_at: !door.blocked && typeof at === 'string' ? at : null,
});

/**
 * Who reads this thread: a member, or staff reading a merchant↔customer order
 * thread — allowed, never joined, never able to write, always recorded.
 * Anything else is refused. Answers whether the read is the staff one.
 */
async function readerIsStaff(c: Context<AppContext>, chatId: string, door: ThreadDoor): Promise<boolean> {
  if (door.member) return false;
  if (!isPlatformAdmin(c) || !door.storeOrder) throw forbidden('You are not part of this conversation');
  await auditStaffRead(c, chatId, door.storeOrder.order_id);
  return true;
}

/** Reading revealed something to the writer: tell the others. Not across a block (0154), where the pair is silent. */
const announceRead = (c: Context<AppContext>, chatId: string, door: ThreadDoor, readerId: string, readAt: string) =>
  door.blocked ? Promise.resolve() : afterResponse(c, 'chat read event', () => publishRead(c.env, chatId, readerId, readAt));

chatRoutes.get('/:id/messages', async (c) => {
  const user = c.get('user')!;
  const chatId = str(c.req.param('id'), 'chatId', { min: 1, max: 60 });
  const limit = int(c.req.query('limit'), 'limit', { min: 1, max: 200, def: PAGE_DEFAULT });
  const beforeRaw = (c.req.query('before') ?? '').slice(0, 200);
  const bar = beforeRaw.lastIndexOf('|');
  const before = bar === -1 ? { at: beforeRaw, id: '' } : { at: beforeRaw.slice(0, bar), id: beforeRaw.slice(bar + 1) };

  const marks = !before.at && c.req.query('peek') !== '1';
  // A read that moves the read mark is a write: not for an account this screen was not drawn for.
  if (marks) assertSameAccount(c);
  const askedAt = new Date().toISOString();

  const db = c.env.DB;
  const { door, extras } = await readDoorWith(db, chatId, user.id, [
    db
      .prepare(
        `SELECT * FROM chat_messages
          WHERE chat_id = ?1
            AND (?2 = '' OR created_at < ?2 OR (created_at = ?2 AND id < ?3))
          ORDER BY created_at DESC, id DESC LIMIT ?4`
      )
      .bind(chatId, before.at, before.id, limit + 1),
    othersReadStatement(db, chatId, user.id),
    ...(marks
      ? [
          db
            // Forward only, and never short of the newest line this same batch read: lines and `/read` carry the
            // Worker's clock, which can be a moment ahead of the database's, and the thread would stay unread.
            .prepare(`UPDATE chat_participants SET last_read_at = MAX(COALESCE(last_read_at, ''), strftime('%Y-%m-%dT%H:%M:%fZ','now'),
                         COALESCE((SELECT MAX(m.created_at) FROM chat_messages m WHERE m.chat_id = ?1), ''))
                       WHERE chat_id = ?1 AND user_id = ?2 AND ${inThreadSql('?1', '?2')}`)
            .bind(chatId, user.id),
        ]
      : []),
  ]);
  const readOnly = await readerIsStaff(c, chatId, door);
  const results = extras[0]?.results ?? [];
  const hasMore = results.length > limit;
  const page = results.slice(0, limit).reverse();

  if (marks && !readOnly && page.some((m) => m.sender_id !== user.id && String(m.created_at) > (door.lastReadAt ?? ''))) {
    const newest = String(page[page.length - 1]!.created_at);
    await announceRead(c, chatId, door, user.id, newest > askedAt ? newest : askedAt);
  }
  const oldest = page[0];
  return c.json({
    success: true,
    messages: await publicPage(c.env, chatId, page, user.id, readOnly, {
      mayWrite: !readOnly && !writeRefusal(door, user.id),
      thread: door.store,
    }),
    has_more: hasMore,
    older_cursor: hasMore && oldest ? `${String(oldest.created_at)}|${String(oldest.id)}` : null,
    read_only: readOnly,
    read_state: readState(door, extras[1]?.results?.[0]?.at),
    cursor: askedAt,
    // Where the unread divider goes: how far this reader had read BEFORE this answer.
    unread_before: readOnly ? null : door.lastReadAt,
  });
});

/**
 * THE CHEAP QUESTION: WHAT DID I MISS? — GET /:id/sync?after=<cursor>.
 *
 * Lines written or changed (edited, unsent, reacted to) since the cursor a
 * read or an earlier sync answered, the lines that quote an edited or unsent
 * one (a screen can hold the reply without the line it quotes), how far the others have read, and whether
 * somebody is typing. It is what a screen asks on every `hello`, when its tab
 * is looked at again, and on a timer where there is no live connection. It
 * never marks the thread read. The client merges by id, so a line it already
 * has is harmless, and the overlap makes sure none is missed.
 *
 * THE CARDS COME BACK EVERY TIME. A quote expires, a product sells out, a
 * request is answered — none of that writes to the conversation, and the
 * screen used to learn it by re-reading the whole page. So the cards among
 * the newest lines are answered again with their state now; a thread with no
 * card pays nothing for it.
 */
chatRoutes.get('/:id/sync', async (c) => {
  const user = c.get('user')!;
  const chatId = str(c.req.param('id'), 'chatId', { min: 1, max: 60 });
  const after = Date.parse((c.req.query('after') ?? '').slice(0, 40));
  const now = Date.now();
  // A cursor nobody could have been given (absent, garbage) gets the same answer as one too old to catch up from.
  const since = Number.isFinite(after) ? new Date(Math.min(after, now) - SYNC_OVERLAP_MS).toISOString() : null;
  const db = c.env.DB;
  const from = since ?? new Date(now).toISOString();
  const fresh = `SELECT id FROM (SELECT id FROM chat_messages WHERE chat_id = ?1 AND created_at > ?2 ORDER BY created_at LIMIT ${SYNC_MAX + 1})`;
  const touched = `SELECT id FROM (SELECT id FROM chat_messages WHERE chat_id = ?1 AND changed_at IS NOT NULL AND changed_at > ?2 ORDER BY changed_at LIMIT ${SYNC_MAX + 1})`;
  // A quote is read with the line that carries it, so a reply changes when the line it quotes is edited or unsent.
  const requoted = `SELECT id FROM (SELECT r.id FROM chat_messages r WHERE r.chat_id = ?1 AND r.reply_to_id IS NOT NULL AND r.reply_to_id IN (
      SELECT q.id FROM chat_messages q WHERE q.chat_id = ?1 AND q.changed_at IS NOT NULL AND q.changed_at > ?2 AND (q.edited_at > ?2 OR q.deleted_at > ?2)
       ORDER BY q.changed_at LIMIT ${SYNC_MAX + 1}) LIMIT ${SYNC_MAX + 1})`;
  const lines = (ids: string) =>
    db.prepare(`SELECT * FROM chat_messages WHERE id IN (${ids}) ORDER BY created_at, id LIMIT ${SYNC_MAX + 1}`).bind(chatId, from);
  const { door, extras } = await readDoorWith(db, chatId, user.id, [
    lines(`${fresh} UNION ${touched} UNION ${requoted}`),
    othersReadStatement(db, chatId, user.id),
    remoteTypingStatement(db, chatId, user.id, now),
    db
      .prepare(
        `SELECT * FROM (SELECT * FROM chat_messages WHERE chat_id = ?1 ORDER BY created_at DESC, id DESC LIMIT ${SYNC_CARD_LINES})
          WHERE card_type IS NOT NULL LIMIT ${SYNC_CARDS}`
      )
      .bind(chatId),
  ]);
  const readOnly = await readerIsStaff(c, chatId, door);
  // Null: the database has no 0260, so nothing in it ever changed. Only the new lines, then.
  const found = extras[0]?.results ?? (await lines(fresh).all<ChatRow>()).results ?? [];
  const reset = since === null || found.length > SYNC_MAX;
  const rows = new Map<string, ChatRow>();
  if (!reset) for (const m of [...(extras[3]?.results ?? []), ...found]) rows.set(String(m.id), m);
  const page = [...rows.values()].sort((a, b) =>
    String(a.created_at) === String(b.created_at) ? (String(a.id) < String(b.id) ? -1 : 1) : String(a.created_at) < String(b.created_at) ? -1 : 1
  );
  c.header('Cache-Control', 'private, no-store');
  return c.json({
    success: true,
    messages: await publicPage(c.env, chatId, page, user.id, readOnly, {
      mayWrite: !readOnly && !writeRefusal(door, user.id),
      thread: door.store,
    }),
    read_state: readState(door, extras[1]?.results?.[0]?.at),
    // «يكتب…» is between the parties: staff who only read are not shown it, as GET /:id/typing refuses them.
    typing: readOnly ? { typing: false, remainingMs: 0 } : typingFrom(extras[2]?.results?.[0] as { expires: number | null } | undefined, now),
    cursor: new Date(now).toISOString(),
    reset,
  });
});

/**
 * «READ UP TO HERE» — POST /:id/read {up_to}. Said by a screen when the line is
 * really on it. Never backwards (an old tab cannot un-read a thread) and never
 * past now (a wrong clock cannot mark tomorrow's lines read). Members only:
 * staff who read a store thread read-only leave no mark in it.
 */
chatRoutes.post('/:id/read', async (c) => {
  const user = c.get('user')!;
  const chatId = str(c.req.param('id'), 'chatId', { min: 1, max: 60 });
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const at = typeof body.up_to === 'string' ? Date.parse(body.up_to.slice(0, 40)) : NaN;
  const upTo = Number.isFinite(at) ? new Date(Math.min(at, Date.now())).toISOString() : null;
  // The screen says it at most twice a second (READ_DEBOUNCE_MS), and the gateway's write class allows no more.
  await rateLimit(c, 'chat-read', 120, 60);
  const db = c.env.DB;
  const { door, extras } = await readDoorWith(
    db,
    chatId,
    user.id,
    upTo
      ? [
          db
            .prepare(`UPDATE chat_participants SET last_read_at = ?1
                       WHERE chat_id = ?2 AND user_id = ?3 AND (last_read_at IS NULL OR last_read_at < ?1) AND ${inThreadSql('?2', '?3')}`)
            .bind(upTo, chatId, user.id),
        ]
      : []
  );
  if (!door.member) throw forbidden('You are not part of this conversation');
  if (!upTo) throw badRequest('up_to must be the time of the last line read', 'INVALID_READ_TIME');
  const moved = Number(extras[0]?.meta?.changes ?? 0) > 0;
  if (moved) await announceRead(c, chatId, door, user.id, upTo);
  return c.json({ success: true, read_at: moved ? upTo : door.lastReadAt });
});

/**
 * A MESSAGE ALREADY STORED FOR THIS CLIENT SEND (0150 `client_id`) — the
 * answer to a retried send, in the read path's own shape. Null on a database
 * a migration behind (no client ids there to find).
 */
/** The message a sender already sent under this client id, in the read path's shape — a retry's answer. */
export async function storedClientMessage(env: Env, chatId: string, senderId: string, clientId: string | null) {
  if (!clientId) return null;
  const row = await clientMessageStatement(env.DB, chatId, senderId, clientId)
    .first<Record<string, unknown>>()
    .catch((e) => {
      if (isSchemaMissing(e)) return null;
      throw e;
    });
  if (!row) return null;
  const [message] = await publicPage(env, chatId, [row], senderId, false);
  return message;
}

const clientMessageStatement = (db: D1Database, chatId: string, senderId: string, clientId: string | null) =>
  db.prepare('SELECT * FROM chat_messages WHERE chat_id = ? AND sender_id = ? AND client_id = ?').bind(chatId, senderId, clientId);

export const isClientIdClash = (e: unknown) =>
  /UNIQUE/i.test(e instanceof Error ? e.message : String(e)) && /client_id/i.test(e instanceof Error ? e.message : String(e));

/**
 * A plain line or an attachment, written with the columns this database has.
 * `attachment_kind` (0110), `card_snapshot` and `client_id` (0150) and 0260's
 * are named only when there is something to put in them, and each is dropped —
 * newest first — when the Worker is ahead of the migration that made it: the
 * read path derives the attachment's kind from its key, and a line without its
 * client id is only a line a retry could repeat.
 */
async function insertPlainMessage(
  db: D1Database,
  base: { id: string; chatId: string; senderId: string; kind: string; body: string; fileKey: string | null; createdAt: string },
  // `card_snapshot` (0150) carries a LINK card's `{type:'link', …}`; dropped
  // with `client_id` on a database behind 0150, where the line is the URL.
  optional: PlainColumns
): Promise<void> {
  const extra = Object.entries(optional).filter(([, v]) => v !== undefined && v !== null) as Array<[string, string | number]>;
  for (;;) {
    try {
      await plainInsertStatement(db, base, extra).run();
      return;
    } catch (e) {
      if (!isSchemaMissing(e) || !extra.length) throw e;
      const dropped = extra.pop()!;
      console.error(`chat_messages is behind the deployment (no ${dropped[0]}): ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

/** Oldest migration first: the order they are dropped in is the reverse. */
interface PlainColumns {
  attachment_kind?: string | null;
  card_snapshot?: string | null;
  client_id?: string | null;
  reply_to_id?: string | null;
  media_w?: number | null;
  media_h?: number | null;
}

function plainInsertStatement(
  db: D1Database,
  base: { id: string; chatId: string; senderId: string; kind: string; body: string; fileKey: string | null; createdAt: string },
  extra: Array<[string, string | number | null]>
): D1PreparedStatement {
  const cols = ['id', 'chat_id', 'sender_id', 'kind', 'body', 'file_key', ...extra.map(([k]) => k), 'created_at'];
  const vals = [base.id, base.chatId, base.senderId, base.kind, base.body, base.fileKey, ...extra.map(([, v]) => v), base.createdAt];
  return db.prepare(`INSERT INTO chat_messages (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).bind(...vals);
}

const featureUnavailable = () =>
  new HttpError(409, 'This is not available in conversations yet', 'CHAT_FEATURE_UNAVAILABLE');
const replyNotFound = () => badRequest('The message you are answering is not in this conversation', 'REPLY_NOT_FOUND');

/**
 * EVERYTHING A SEND HAS TO KNOW, IN ONE TRIP: may this account write here, was
 * this very send already stored, which line does it answer, and was its file
 * unsent. They were seven questions asked one after the other.
 */
async function openSend(
  c: Context<AppContext>,
  chatId: string,
  ask: { clientId: string | null; replyTo?: unknown; fileKey?: string | null }
) {
  const user = c.get('user')!;
  const db = c.env.DB;
  const wantsReply = ask.replyTo !== undefined && ask.replyTo !== null && ask.replyTo !== '';
  const replyId = wantsReply && typeof ask.replyTo === 'string' && ask.replyTo.length <= 60 ? ask.replyTo : '';
  const { door, extras } = await readDoorWith(db, chatId, user.id, [
    // `client_id = NULL` matches no row: a send without one is never a replay.
    clientMessageStatement(db, chatId, user.id, ask.clientId),
    quotedStatement(db, chatId, replyId ? [replyId] : []),
    unsentFileStatement(db, chatId, ask.fileKey ?? ''),
    // R2 already contains the object during validation. The private ledger
    // row only becomes visible once the validated session is committed.
    ...(ask.fileKey && requestFileKind(ask.fileKey) === 'model' ? [db.prepare(
      `SELECT 1 FROM file_objects WHERE object_key = ?1 AND owner_id = ?2 AND entity_id = ?3
       AND domain = 'chat' AND purpose = 'chat' AND visibility = 'private' AND deleted_at IS NULL`
    ).bind(ask.fileKey, user.id, chatId)] : []),
  ]);
  const refusal = writeRefusal(door, user.id);
  if (refusal) throw refusal;
  const known = extras[0]?.results?.[0];
  const replay = known ? (await publicPage(c.env, chatId, [known], user.id, false, { thread: door.store }))[0]! : null;
  const target = extras[1]?.results?.[0] ?? null;
  return {
    door,
    replay,
    /** Asked for by the route once it knows this is not a replay. */
    reply: (): ChatRow | null => {
      if (!wantsReply) return null;
      if (!target) throw replyNotFound();
      if (!hasInteractions(target)) throw featureUnavailable();
      if (!answerable(target)) throw replyNotFound();
      return target;
    },
    fileUnsent: Number(extras[2]?.results?.length ?? 0) > 0,
    modelReady: !!extras[3]?.results?.length,
  };
}

interface NewLine {
  kind: 'text' | 'image';
  body: string;
  fileKey: string | null;
  clientId: string | null;
  columns?: PlainColumns;
  card?: ResolvedCard | null;
  reply?: ChatRow | null;
}

/**
 * THE LINE IS WRITTEN, WITH EVERYTHING THAT MUST BE TRUE THE MOMENT IT IS —
 * one batch, so one trip and one transaction: who spoke before it, the line,
 * the end of «يكتب…», the thread's activity stamp and the seller's membership
 * (a thread opened before 0118 may not have them, and a notice about a thread
 * they cannot open would be worse than none).
 *
 * WHAT WAITS UNTIL AFTER THE ANSWER: telling people. The live event, the
 * support desk's announce, the store's or customer's notice and the grouped
 * files notice were always best-effort (each swallowed its own failure); the
 * sender no longer waits for them. The one thing they decide by — who spoke
 * BEFORE this line, the once-per-turn rule — is read inside the batch: read
 * later, a second line sent meanwhile would look like the first one's
 * predecessor, each would silence the other, and nobody would be told.
 */
async function writeLine(c: Context<AppContext>, chatId: string, door: ThreadDoor, line: NewLine) {
  const user = c.get('user')!;
  const db = c.env.DB;
  const id = newId('msg');
  // The timestamp is bound, not defaulted, so the message this route answers
  // with carries the SAME value the thread will read back.
  const createdAt = new Date().toISOString();
  const { card = null, clientId } = line;
  let reply = line.reply ?? null;
  const base = { id, chatId, senderId: user.id, kind: line.kind, body: line.body, fileKey: line.fileKey, createdAt };
  // Written out in the order of `PlainColumns`: a spread put a picture's size before `client_id`, so a database
  // without 0260 dropped the client id first and a retried picture was stored twice.
  const columns: PlainColumns = {
    attachment_kind: line.columns?.attachment_kind ?? null,
    card_snapshot: line.columns?.card_snapshot ?? null,
    client_id: clientId,
    reply_to_id: reply ? String(reply.id) : null,
    media_w: line.columns?.media_w ?? null,
    media_h: line.columns?.media_h ?? null,
  };
  const cardInsert = () => cardInsertStatement(db, { id, chatId, senderId: user.id, card: card!, createdAt, clientId });
  const seller = door.store?.seller_id ?? null;
  const sellerJoins = () =>
    db
      .prepare('INSERT OR IGNORE INTO chat_participants (chat_id, user_id) SELECT ?1, id FROM users WHERE id = ?2')
      .bind(chatId, seller);

  let before: SpokeBefore | undefined;
  let interactions = true;
  try {
    try {
      const res = await db.batch<SpokeBefore>([
        spokeBeforeStatement(db, chatId, id),
        ...(card
          ? [cardInsert(), db.prepare('UPDATE chat_messages SET reply_to_id = ?1 WHERE id = ?2').bind(columns.reply_to_id, id)]
          : [plainInsertStatement(db, base, Object.entries(columns) as Array<[string, string | number | null]>)]),
        ...typingStatements(db, chatId, user.id, false),
        stampActivityStatement(db, chatId, createdAt),
        ...(seller ? [sellerJoins()] : []),
        // The quote as it stands with the write: the line may have been edited or unsent since it was checked.
        quotedStatement(db, chatId, reply ? [String(reply.id)] : []),
      ]);
      reply = (res[res.length - 1]?.results?.[0] as unknown as ChatRow | undefined) ?? reply;
      before = res[0]?.results?.[0] ?? { any: null, live: null };
    } catch (e) {
      if (!isSchemaMissing(e)) throw e;
      // A database behind the code: the batch wrote nothing. The line first, with the columns there are; the rest as it can.
      interactions = false;
      if (card) await cardInsert().run();
      else await insertPlainMessage(db, base, columns);
      await setChatTyping(db, chatId, user.id, false).catch(() => {});
      await stampThreadActivity(db, chatId, createdAt);
      if (seller) await sellerJoins().run().catch(() => {});
    }
  } catch (e) {
    if (clientId && isClientIdClash(e)) {
      const again = await storedClientMessage(c.env, chatId, user.id, clientId);
      if (again) return { message: again, replayed: true };
    }
    throw e;
  }

  const stored: ChatRow = {
    id, chat_id: chatId, sender_id: user.id, kind: line.kind, body: card ? card.body : line.body, file_key: line.fileKey,
    attachment_kind: columns.attachment_kind, client_id: clientId, is_system: 0, created_at: createdAt,
    card_type: card?.type ?? null, card_ref: card?.ref ?? null,
    card_snapshot: card ? JSON.stringify(card.snapshot) : columns.card_snapshot,
    ...(interactions
      ? { reply_to_id: columns.reply_to_id, media_w: columns.media_w, media_h: columns.media_h, edited_at: null, deleted_at: null, changed_at: null }
      : {}),
  };
  const view = lineViewer(stored, door, { reply });
  await afterResponse(c, 'chat message event', () => publishLine(c.env, 'message', chatId, id, view));
  await afterResponse(c, 'chat notices', async () => {
    // «محادثة مباشرة مع الفريق» has to reach the team: a customer line on one of
    // the shop's order threads is announced to «‼️ Support» (once per turn; total).
    await announceCustomerChatMessage(c, chatId, user.id, id, before && { order: door.order, before });
    // …and a line on one of a store's threads reaches its SELLER (or the
    // customer, when the seller answers).
    if (door.store) await notifyStoreThread(c.env, door.store, chatId, user.id, id, card, before).catch(() => {});
    // The line carried an attachment: the other side hears «أرسل … ملفات», grouped.
    if (line.fileKey) await notifyFilesAdded(db, chatId, user).catch(() => {});
  });
  // The stored message, in the read path's own shape (a card with its current
  // state), so a screen can append it instead of re-fetching the whole thread.
  const message = card
    ? (await publicPage(c.env, chatId, [stored], user.id, false, { thread: door.store }))[0]!
    : chatMessagePublic(stored, user.id, { reply, mayWrite: true });
  return { message, replayed: false };
}

/**
 * ONE LINE AS EACH MEMBER OF THE THREAD SEES IT, for a live event. Null for a
 * card: it is only true with its state now, so that reader asks `/sync`. A
 * member who may not write here (staff left in a store thread by a database
 * before 0119) is offered nothing.
 */
function lineViewer(row: ChatRow, door: ThreadDoor, extras: { reply?: ChatRow | null; reactions?: ReactionRow[] }) {
  return (viewerId: string) =>
    isCardType(row.card_type) && !isUnsent(row)
      ? null
      : chatMessagePublic(row, viewerId, {
          ...extras,
          mayWrite: !door.storeOrder || viewerId === door.storeOrder.customer_id || viewerId === door.storeOrder.seller_id,
        });
}

/** A picture's size as the sender's browser measured it: whole pixels, both or neither, and never a reason to refuse. */
function mediaSize(kind: ChatAttachmentKind | null, w: unknown, h: unknown): { media_w?: number; media_h?: number } {
  const ok = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 20_000;
  return (kind === 'image' || kind === 'video') && ok(w) && ok(h) ? { media_w: w, media_h: h } : {};
}

chatRoutes.post('/:id/messages', async (c) => {
  const user = c.get('user')!;
  const chatId = str(c.req.param('id'), 'chatId', { min: 1, max: 60 });
  const body = await c.req.json().catch(() => ({}));
  // A RETRIED SEND IS THE SAME MESSAGE (0150): the client names each send, and
  // a second POST of that name answers the message already stored — a double
  // tap or a lost response never puts the line (or the card) in twice.
  const clientId = clientIdFrom(body.client_id);
  // «كاميرا/ملف/بصمة صوتية». Any of the four attachment kinds means "this
  // message carries a file"; WHICH kind it is comes from where the upload route
  // filed it (`chatAttachmentKind`), never from this field.
  const attaching = body.card === undefined && (body.kind === 'image' || body.kind === 'video' || body.kind === 'audio' || body.kind === 'file');
  /**
   * ======================================================================
   *  THE KEY NAMES THE CONVERSATION, NOT THE SENDER.
   * ======================================================================
   * This line read `chat/${user.id}/` and had to be changed the day the
   * upload route re-filed chat attachments under the chat — «الثاني الاسهل
   * في فتح المحادثه», the owner's own reason. It was not changed, so EVERY
   * attachment has been refused since: `uploads.ts` builds
   * `chat/<chatId>/attachments/<id>.webp` (buildMediaKey, purpose='chat',
   * entityId = the chat), the bytes land in R2, and this check then rejects
   * the message the upload was for. The customer sees «تعذر إرسال الصورة»
   * and an orphan object stays in the bucket. Nobody could send a picture in
   * any conversation on this platform — the order chat included, which is
   * the screen this is being fixed for.
   *
   * AND THE NEW FORM IS THE STRONGER CHECK, not merely the matching one.
   * `openSend` establishes that this account is in THIS chat; pinning the
   * key's first segment to the same chat id is therefore the whole question —
   * a member cannot attach another conversation's file, which the
   * sender-scoped form never prevented. `uploads.ts` verifies participation
   * before it stores a byte, so the two halves ask the same question in the
   * same words.
   */
  const ownKey = attaching && typeof body.fileKey === 'string' && body.fileKey.startsWith(`chat/${chatId}/`) ? body.fileKey.trim().slice(0, 300) : null;
  // The three that depend on nothing but the request travel together; their
  // answers are taken in the order the refusals have always come in.
  const opening = openSend(c, chatId, { clientId, replyTo: body.reply_to, fileKey: ownKey });
  const heading = ownKey ? headMediaObject(c.env, 'private', ownKey) : Promise.resolve(null);
  opening.catch(() => {});
  heading.catch(() => {});
  await rateLimit(c, 'chat-send', 200, 3600);
  const { door, replay, reply, fileUnsent, modelReady } = await opening;
  if (replay) return c.json({ success: true, id: replay.id, message: replay, replayed: true });

  let written: Awaited<ReturnType<typeof writeLine>>;
  if (body.card !== undefined) {
    /*
     * A CARD — an id and a type, and nothing else from the client
     * (worker/lib/chatCards.ts): the server checks the entity belongs to THIS
     * thread's store (and customer), builds the snapshot and writes it once.
     */
    if (!door.store) throw badRequest('Cards are sent in a conversation with a store', 'CARD_NOT_ALLOWED_HERE');
    const raw = body.card && typeof body.card === 'object' ? (body.card as Record<string, unknown>) : {};
    if (!isCardType(raw.type) || !SENDABLE_CARDS.includes(raw.type)) {
      throw badRequest('That card cannot be sent this way', 'CARD_TYPE_UNSUPPORTED');
    }
    const ref = str(raw.ref, 'card.ref', { min: 1, max: 60 });
    const card = await resolveSendableCard(c.env, door.store, user.id, raw.type, ref);
    written = await writeLine(c, chatId, door, { kind: 'text', body: card.body, fileKey: null, clientId, card, reply: reply() });
  } else {
    const text = str(body.body, 'message', { max: 4000, required: !attaching });
    let fileKey: string | null = null;
    let attachmentKind: ChatAttachmentKind | null = null;
    if (attaching) {
      fileKey = str(body.fileKey, 'fileKey', { min: 5, max: 300 });
      if (fileKey !== ownKey) throw badRequest('Invalid attachment reference');
      // A file its sender took back stays taken back: naming its key in a new line must not open it again.
      if (fileUnsent || (requestFileKind(fileKey) === 'model' && !modelReady) || !(await heading)) throw badRequest('Attachment upload not found');
      attachmentKind = chatAttachmentKind(fileKey);
    }
    if (!attaching && !text) throw badRequest('Message cannot be empty');

    // `kind` keeps 0001's two values (its CHECK cannot widen without a table
    // rebuild): a picture or a clip is 'image', as legacy readers expect; a voice
    // note or a document is 'text' with an empty body, so a reader that knows
    // nothing of `attachment_kind` shows an empty bubble, never a broken image.
    const kind = attachmentKind === 'image' || attachmentKind === 'video' ? 'image' : 'text';
    written = await writeLine(c, chatId, door, {
      kind, body: text, fileKey, clientId, reply: reply(),
      columns: { attachment_kind: attachmentKind, ...mediaSize(attachmentKind, body.media_w, body.media_h) },
    });
  }
  return c.json({ success: true, id: written.message.id, message: written.message, ...(written.replayed ? { replayed: true } : {}) });
});

// ------------------------------------------------------------ changing a line already sent

/** The line a change names, in this thread, for somebody who may write here. Refusals in the send door's order. */
async function openLine(c: Context<AppContext>) {
  const user = c.get('user')!;
  const db = c.env.DB;
  const chatId = str(c.req.param('id'), 'chatId', { min: 1, max: 60 });
  const messageId = str(c.req.param('mid'), 'messageId', { min: 1, max: 60 });
  const opening = readDoorWith(db, chatId, user.id, [quotedStatement(db, chatId, [messageId])]);
  opening.catch(() => {});
  await rateLimit(c, 'chat-change', 600, 3600);
  const { door, extras } = await opening;
  const refusal = writeRefusal(door, user.id);
  if (refusal) throw refusal;
  const line = extras[0]?.results?.[0];
  if (!line) throw notFound('Message not found');
  if (!hasInteractions(line)) throw featureUnavailable();
  return { user, chatId, door, line, id: String(line.id) };
}

/** Writes the change and reads the line back in the same trip, then answers it and tells the thread — only if something moved. */
async function settleLine(
  c: Context<AppContext>,
  o: Awaited<ReturnType<typeof openLine>>,
  writes: D1PreparedStatement[],
  /** The line's own words change, so the quotes of it do too. */
  words = false
): Promise<{ row: ChatRow; message: ReturnType<typeof chatMessagePublic>; moved: boolean }> {
  const db = c.env.DB;
  const res = await db.batch<ChatRow>([
    ...writes,
    quotedStatement(db, o.chatId, [o.id]),
    quotedStatement(db, o.chatId, o.line.reply_to_id ? [String(o.line.reply_to_id)] : []),
    reactionsStatement(db, [o.id]),
    ...(words ? [db.prepare('SELECT id FROM chat_messages WHERE chat_id = ? AND reply_to_id IS NOT NULL AND reply_to_id = ? LIMIT 1').bind(o.chatId, o.id)] : []),
  ]);
  const moved = res.slice(0, writes.length).some((r) => Number(r.meta?.changes ?? 0) > 0);
  const [self, quoted, reacted, quoting] = res.slice(writes.length);
  const row = self?.results?.[0] ?? o.line;
  const extras = { reply: quoted?.results?.[0] ?? null, reactions: reactionsByLine(reacted?.results).get(o.id) };
  if (moved) {
    const replyId = quoting?.results?.[0]?.id;
    await afterResponse(c, 'chat change event', async () => {
      await publishLine(c.env, 'change', o.chatId, o.id, lineViewer(row, o.door, extras));
      // …and once more for the lines that quote it, however many: without a message, so the screen asks `/sync`, which has them all.
      if (replyId) await publishLine(c.env, 'change', o.chatId, String(replyId));
    });
  }
  const message = isCardType(row.card_type)
    ? (await publicPage(c.env, o.chatId, [row], o.user.id, false, { thread: o.door.store }))[0]!
    : chatMessagePublic(row, o.user.id, { ...extras, mayWrite: true });
  return { row, message, moved };
}

// The clock at the write also matters if the request was queued.
const withinWindow = (seconds: string) =>
  `created_at > strftime('%Y-%m-%dT%H:%M:%fZ','now',${seconds}) AND created_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')`;
const cutoff = (windowMs: number) => `-${windowMs / 1000} seconds`;

/**
 * EDIT — PATCH /:id/messages/:mid {body}. The writer's own plain line or a
 * file's caption, for CHAT_EDIT_WINDOW_MS. Not a card or a link (what was sent
 * is a record) and not the server's own lines. The window and «not unsent» are
 * in the UPDATE's own WHERE as well: an unsend that lands between the check
 * and the write wins. The replaced text is kept as evidence (0260
 * `chat_message_edits`), so editing a line before unsending it hides nothing
 * from the staff who may read a store order's thread.
 */
chatRoutes.patch('/:id/messages/:mid', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const o = await openLine(c);
  const closed = () => new HttpError(409, 'This message can no longer be edited', 'EDIT_WINDOW_CLOSED');
  if (o.line.sender_id !== o.user.id) throw forbidden('You can only edit your own messages');
  if (!editableKind(o.line)) throw badRequest('This message cannot be edited', 'MESSAGE_NOT_EDITABLE');
  if (isUnsent(o.line) || !editOpen(o.line)) throw closed();
  const text = str(body.body, 'message', { max: 4000, required: !o.line.file_key });
  if (!text && !o.line.file_key) throw badRequest('Message cannot be empty');
  const now = new Date().toISOString();
  const still = `id = ?3 AND chat_id = ?4 AND sender_id = ?5 AND deleted_at IS NULL AND ${withinWindow('?6')} AND body <> ?1`;
  const binds = [text, now, o.id, o.chatId, o.user.id, cutoff(CHAT_EDIT_WINDOW_MS)];
  const { row, message } = await settleLine(c, o, [
    c.env.DB.prepare(keepEarlierTextSql(still)).bind(...binds),
    c.env.DB.prepare(`UPDATE chat_messages SET body = ?1, edited_at = ?2, changed_at = ?2 WHERE ${still}`).bind(...binds),
  ], true);
  if (isUnsent(row) || row.body !== text) throw closed();
  return c.json({ success: true, message });
});

/**
 * UNSEND — DELETE /:id/messages/:mid. The writer's own line, for both sides,
 * for CHAT_UNSEND_WINDOW_MS. The row keeps its text and file (a dispute may
 * need them); every reader hides them. A second unsend answers the same.
 */
chatRoutes.delete('/:id/messages/:mid', async (c) => {
  const o = await openLine(c);
  const closed = () => new HttpError(409, 'This message can no longer be unsent', 'UNSEND_WINDOW_CLOSED');
  if (o.line.sender_id !== o.user.id) throw forbidden('You can only unsend your own messages');
  if (!unsendableKind(o.line)) throw badRequest('This message cannot be unsent', 'MESSAGE_NOT_UNSENDABLE');
  if (!isUnsent(o.line) && !unsendOpen(o.line)) throw closed();
  const now = new Date().toISOString();
  const { row, message } = await settleLine(c, o, isUnsent(o.line) ? [] : [
    c.env.DB.prepare(
      `UPDATE chat_messages SET deleted_at = ?1, changed_at = ?1
        WHERE id = ?2 AND chat_id = ?3 AND sender_id = ?4 AND deleted_at IS NULL AND ${withinWindow('?5')}`
    ).bind(now, o.id, o.chatId, o.user.id, cutoff(CHAT_UNSEND_WINDOW_MS)),
  ], true);
  if (!isUnsent(row)) throw closed();
  return c.json({ success: true, message });
});

/**
 * REACT — PUT /:id/messages/:mid/reaction {emoji|null}. One per person per
 * line; another replaces it, null takes it back. Not on an unsent line or one
 * of the server's. Nobody's bell rings for it.
 */
chatRoutes.put('/:id/messages/:mid/reaction', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const o = await openLine(c);
  const emoji = body.emoji === null ? null : CHAT_REACTIONS.find((e) => e === body.emoji);
  if (emoji === undefined) throw badRequest('That reaction is not available', 'REACTION_INVALID');
  const refused = () => badRequest('You cannot react to this message', 'MESSAGE_NOT_REACTABLE');
  if (!answerable(o.line)) throw refused();
  const db = c.env.DB;
  const now = new Date().toISOString();
  // The stamp first when taking one back: it lands only if there was one to take.
  const { row, message } = await settleLine(c, o, emoji === null
    ? [
        db.prepare('UPDATE chat_messages SET changed_at = ?1 WHERE id = ?2 AND EXISTS (SELECT 1 FROM chat_reactions WHERE message_id = ?2 AND user_id = ?3)')
          .bind(now, o.id, o.user.id),
        db.prepare('DELETE FROM chat_reactions WHERE message_id = ? AND user_id = ?').bind(o.id, o.user.id),
      ]
    : [
        db.prepare(
          `INSERT INTO chat_reactions (message_id, user_id, chat_id, emoji, created_at)
           SELECT id, ?2, chat_id, ?3, ?4 FROM chat_messages WHERE id = ?1 AND deleted_at IS NULL
           ON CONFLICT(message_id, user_id) DO UPDATE SET emoji = excluded.emoji, created_at = excluded.created_at`
        ).bind(o.id, o.user.id, emoji, now),
        db.prepare('UPDATE chat_messages SET changed_at = ?1 WHERE id = ?2 AND deleted_at IS NULL').bind(now, o.id),
      ]);
  if (isUnsent(row)) throw refused();
  return c.json({ success: true, message });
});

/**
 * «أرسل أحمد ملفات» — GROUPED FILE NOTIFICATIONS (0158, docs/COMMUNITY_ECOSYSTEM.md
 * §9.4). Ten photographs sent in a row are one row in the other side's bell
 * whose count is PEOPLE (`notifyGrouped`, key `files_added:<chatId>`): a
 * second attachment from the same sender leaves the row as it was, a file
 * from a THIRD participant raises it to «أرسل شخصان ملفات». The Sorani is
 * stamped into `meta` after the count is known, the merchant centre's trick.
 */
async function notifyFilesAdded(
  db: D1Database,
  chatId: string,
  actor: { id: string; name?: string | null; username?: string | null }
): Promise<void> {
  const { results } = await db
    .prepare(`SELECT p.user_id FROM chat_participants p JOIN chats ch ON ch.id = p.chat_id
               WHERE p.chat_id = ? AND p.user_id <> ? AND ${personalChatSql('ch', 'p.user_id')}`)
    .bind(chatId, actor.id)
    .all<{ user_id: string }>();
  const name = actor.name || actor.username || '';
  for (const r of results ?? []) {
    const written = await notifyGrouped(db, {
      userId: String(r.user_id),
      kind: 'files_added',
      groupKey: `files_added:${chatId}`,
      actor: { id: actor.id, name },
      title: (n, a) => ({
        ar: n === 1 ? `أرسل ${a} ملفات جديدة` : `أرسل ${peopleAr(n)} ملفات جديدة`,
        en: n === 1 ? `${a} sent new files` : `${n} people sent new files`,
      }),
      body: { ar: 'افتح المحادثة لرؤية الملفات.', en: 'Open the conversation to see the files.' },
      link: `/chat/${chatId}`,
      entity_type: 'chat',
      entity_id: chatId,
    });
    if (written) {
      await stampGroupedCkb(db, written.id, {
        title_ckb: written.count === 1 ? `${name} فایلی نوێی نارد` : `${written.count} کەس فایلی نوێیان نارد`,
        body_ckb: 'گفتوگۆکە بکەرەوە بۆ بینینی فایلەکان.',
      });
    }
  }
}

/**
 * A LINK CARD IN THE CONVERSATION — POST /:id/cards/link {url, client_id}
 * (0158, docs/COMMUNITY_ECOSYSTEM.md §9.4). The same door as a line: the
 * same participant check, the same replay by `client_id`, the same tail. The
 * address is resolved on the SERVER (worker/lib/linkCards.ts: the fetch
 * guard, the host allow-list, one fetch per URL per day) and what was learned
 * is frozen into `card_snapshot` as `{type:'link', …}`; the line's body is
 * the URL, so a screen that predates cards still shows a link. Rate limited
 * as a send AND as a link resolve — this door must not be a way round the
 * resolve door's fetch budget.
 */
chatRoutes.post('/:id/cards/link', async (c) => {
  await rateLimit(c, 'chat-send', 200, 3600);
  await rateLimit(c, 'link-card', 60, 3600);
  const chatId = str(c.req.param('id'), 'chatId', { min: 1, max: 60 });
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const clientId = clientIdFrom(body.client_id);
  const { door, replay } = await openSend(c, chatId, { clientId });
  if (replay) return c.json({ success: true, id: replay.id, message: replay, replayed: true });

  const card = await resolveLinkCard(c.env, body.url);
  const written = await writeLine(c, chatId, door, {
    kind: 'text', body: card.url, fileKey: null, clientId, columns: { card_snapshot: JSON.stringify(linkSnapshot(card)) },
  });
  if (written.replayed) return c.json({ success: true, id: written.message.id, message: written.message, replayed: true });
  const { message } = written;
  const id = message.id;
  return c.json({ success: true, id, message, card }, 201);
});
