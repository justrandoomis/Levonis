/**
 * «الرسائل» — the customer conversations the shop has to answer, for staff.
 * /api/admin/chats/*
 *
 * WHAT WAS MISSING. A customer looking at an order is offered «محادثة حول هذا
 * الطلب — محادثة مباشرة مع الفريق» (src/components/orders/SupportActions.tsx).
 * Pressing it opens the order's own thread with the customer as its ONLY
 * participant: staff joined a thread only when somebody happened to open that
 * one order's chat tab in the order modal. Nothing listed these threads,
 * nothing counted them, and sending into one told nobody — so «محادثة مباشرة
 * مع الفريق» was a conversation with an empty room until an admin stumbled on
 * it. The owner's words for the result: there is no page in the admin to
 * answer users' messages.
 *
 * WHAT THIS IS, AND WHAT IT IS NOT.
 *   • It LISTS order threads and says which are waiting. The thread itself is
 *     opened in the support console through the same `OrderChatPanel` the
 *     order modal uses, which joins the admin as a participant through
 *     `/api/chats/open` (worker/routes/chats.ts) — there is one way to write
 *     into an order thread, not two.
 *   • It is NOT a way to read people's direct messages. General chats between
 *     two users, and a merchant-store order's thread with its seller, stay the
 *     business of their participants (chats.ts: "no moderator backdoor"). Only
 *     threads about the SHOP's own orders — `orders.merchant_id IS NULL`, the
 *     orders whose "team" is this shop — appear here.
 *
 * «غير مقروءة» — WHAT UNREAD MEANS FOR A TEAM. `chat_participants.last_read_at`
 * is per person, and the queue is not: when one agent has read a thread it is
 * not waiting for the next one. So a customer message is unread by STAFF while
 * it is newer than both the last message anybody but the customer wrote and
 * the latest moment any non-customer participant read the thread. Replying
 * clears it; so does opening it (the messages GET stamps `last_read_at`).
 */

import { Hono } from 'hono';
import type { AppContext, Env } from '../lib/types';
import { int, notFound, requireAdmin, str } from '../lib/http';
import { announceAfterResponse } from '../lib/adminTopicRouting';
import { chatAttachmentKind, withUnsend } from '../lib/chatMessages';
import { openLiveSocket } from '../lib/chatPublish';
import { startsTurn, type SpokeBefore } from '../lib/chatTurn';
import { canHandleDisputes } from '../lib/staffCapabilities';
import { likePattern, sqlLikeClause } from '../lib/sqlLike';
import { DRAFT_LINES_MAX, draftAnswer, draftStaffReply } from '../lib/assist/ai/staffDraft';

export const adminChatRoutes = new Hono<AppContext>();
adminChatRoutes.use('*', requireAdmin);

/**
 * THE DESK'S LIVE CONNECTION (row 390): news of the shop's own order threads
 * and of every ticket — and of complaints only for somebody whose scope opens
 * that desk (`canHandleDisputes`), the rule the badge below follows.
 */
adminChatRoutes.get('/live', async (c) =>
  openLiveSocket(c, 'desk', { disputes: await canHandleDisputes(c.env, c.get('user')) })
);

type UnsendSql = Parameters<Parameters<typeof withUnsend>[0]>[0];

/**
 * One row per order thread that has at least one message, with the team's
 * unread count computed in SQL. `MAX(a, b)` is SQLite's scalar max, which is
 * NULL when either side is — hence the COALESCE to '' on both, so a thread no
 * staff member has ever touched counts every customer line as unread.
 */
const orderThreadsSql = ({ live, unsent }: UnsendSql) => `
  SELECT ch.id AS id,
         ch.order_id AS order_id,
         o.status AS order_status,
         o.user_id AS customer_id,
         u.name AS customer_name,
         u.username AS customer_username,
         u.email AS customer_email,
         u.phone_e164 AS customer_phone,
         CASE WHEN ${unsent('lm')} THEN '' ELSE lm.body END AS last_body,
         ${unsent('lm')} AS last_deleted,
         lm.kind AS last_kind,
         lm.attachment_kind AS last_attachment_kind,
         lm.file_key AS last_file_key,
         lm.created_at AS last_at,
         CASE WHEN lm.sender_id = o.user_id THEN 1 ELSE 0 END AS last_from_customer,
         (SELECT COUNT(*) FROM chat_messages m WHERE m.chat_id = ch.id) AS message_count,
         (SELECT COUNT(*) FROM chat_messages m
           WHERE m.chat_id = ch.id AND m.sender_id = o.user_id AND ${live('m')}
             AND m.created_at > MAX(
               COALESCE((SELECT MAX(s.created_at) FROM chat_messages s
                          WHERE s.chat_id = ch.id AND s.sender_id <> o.user_id), ''),
               COALESCE((SELECT MAX(p.last_read_at) FROM chat_participants p
                          WHERE p.chat_id = ch.id AND p.user_id <> o.user_id), ''))) AS unread
    FROM chats ch
    JOIN orders o ON o.id = ch.order_id
    JOIN users u ON u.id = o.user_id
    JOIN chat_messages lm ON lm.id = (
      SELECT m2.id FROM chat_messages m2 WHERE m2.chat_id = ch.id
       ORDER BY m2.created_at DESC, m2.rowid DESC LIMIT 1)
   WHERE o.merchant_id IS NULL`;

/**
 * «الشكاوى» — IS THE BALL ON THE DESK? One SQL condition over a complaint
 * aliased `ct`, used by the counts below and by each row of the admin's
 * complaint list (worker/routes/adminCommunity.ts), so the badge and the
 * marker on the row can never disagree.
 *
 * It reads the THREAD, not only the status. Counting `submitted` and
 * `under_review` alone meant an admin's answer never cleared the badge (the
 * reply route deliberately leaves the status alone) and a reporter answering
 * back on a complaint already `under_review` never raised it. So: a complaint
 * that is still open waits on the desk when its latest PUBLIC message is from
 * the reporter or the merchant; when nobody has written in it yet, the status
 * decides, as before. Internal notes are the desk talking to itself and do
 * not count as an answer.
 */
export const COMPLAINT_AWAITS_DESK_SQL = `(ct.status NOT IN ('resolved','rejected','closed') AND COALESCE(
    (SELECT CASE WHEN lm.sender_role = 'admin' THEN 0 ELSE 1 END
       FROM community_complaint_messages lm
      WHERE lm.complaint_id = ct.id AND lm.internal = 0
      ORDER BY lm.created_at DESC, lm.rowid DESC LIMIT 1),
    CASE WHEN ct.status IN ('submitted','under_review') THEN 1 ELSE 0 END) = 1)`;

export interface SupportInboxCounts {
  /** Tickets whose ball is on this side of the desk: `open` + `waiting_staff`. */
  tickets_waiting: number;
  /** Order threads holding at least one customer line staff have not seen. */
  chats_unread: number;
  /** Open complaints waiting on the desk (`COMPLAINT_AWAITS_DESK_SQL`): never
   *  answered, or the reporter / merchant wrote last. */
  complaints_open: number;
}

/**
 * THE THREE QUEUES IN ONE READ — the numbers the sidebar badge, the console's
 * tabs and the dashboard tile all show, from one function so the three can
 * never disagree about how many people are waiting.
 *
 * `complaints` is the caller's disputes scope (P1-02, DECISIONS row 261): an
 * assistant without the owner's DISPUTES grant has no complaints desk, so its
 * badge counts none rather than people it cannot open.
 */
export async function supportInboxCounts(db: D1Database, complaints = true): Promise<SupportInboxCounts> {
  const row = await withUnsend((unsend) => db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM support_tickets WHERE state IN ('open','waiting_staff')) AS tickets_waiting,
         (SELECT COUNT(*) FROM (${orderThreadsSql(unsend)}) WHERE unread > 0) AS chats_unread,
         (SELECT COUNT(*) FROM community_complaints ct WHERE ${COMPLAINT_AWAITS_DESK_SQL}) AS complaints_open`
    )
    .first<SupportInboxCounts>());
  return {
    tickets_waiting: Number(row?.tickets_waiting) || 0,
    chats_unread: Number(row?.chats_unread) || 0,
    complaints_open: complaints ? Number(row?.complaints_open) || 0 : 0,
  };
}

adminChatRoutes.get('/summary', async (c) => {
  c.header('Cache-Control', 'private, no-store');
  const complaints = await canHandleDisputes(c.env, c.get('user'));
  return c.json({ success: true, ...(await supportInboxCounts(c.env.DB, complaints)) });
});

/**
 * The inbox: waiting threads first, then the most recently active. `filter=
 * unread` narrows to the waiting ones. The customer's identity is here because
 * this is the admin panel, where the person answering needs to know who they
 * are answering; the Telegram line (below) carries none of it.
 */
adminChatRoutes.get('/', async (c) => {
  const filter = str(c.req.query('filter'), 'filter', { max: 10, required: false });
  /**
   * THE INBOX'S QUESTIONS (admin redesign, 2026-12-14), optional so the old
   * console's request reads as before: `q` (customer name, username, email,
   * phone, order id, or any line of the thread) and pages (`limit`, `offset`,
   * `has_more`) so no thread is out of reach.
   */
  const q = str(c.req.query('q'), 'q', { max: 100, required: false }).trim();
  const limit = int(c.req.query('limit'), 'limit', { min: 1, max: 100, def: 100 });
  const offset = int(c.req.query('offset'), 'offset', { min: 0, max: 100_000, def: 0 });
  const params: unknown[] = [];
  const phoneOf = (digits: string) => (digits.length >= 4 ? likePattern(digits.startsWith('0') ? `964${digits.slice(1)}` : digits) : '');
  const text = q ? likePattern(q) : '';
  const phone = q ? phoneOf(q.replace(/\D/g, '')) : '';
  const cols = ['order_id', 'customer_name', 'customer_username', 'customer_email'];
  if (q) params.push(...cols.map(() => text), ...(phone ? [phone] : []), text);
  /**
   * A LINE ITS WRITER TOOK BACK is gone for the desk too: its text finds
   * nothing, and it does not move the waiting timer (`live`).
   */
  const whereOf = (live: (alias: string) => string): string => {
    const where: string[] = filter === 'unread' ? ['unread > 0'] : [];
    if (q) {
      where.push(
        `(${sqlLikeClause(cols)}${phone ? ` OR ${sqlLikeClause(['customer_phone'])}` : ''}
          OR EXISTS (SELECT 1 FROM chat_messages sm WHERE sm.chat_id = threads.id AND ${live('sm')} AND ${sqlLikeClause(['sm.body'])}))`
      );
    }
    return where.length ? `WHERE ${where.join(' AND ')}` : '';
  };
  const { results } = await withUnsend((unsend) => c.env.DB.prepare(
    `SELECT threads.*,
            (SELECT MAX(cm.created_at) FROM chat_messages cm WHERE cm.chat_id = threads.id AND cm.sender_id = threads.customer_id AND ${unsend.live('cm')}) AS last_customer_at
       FROM (${orderThreadsSql(unsend)}) AS threads ${whereOf(unsend.live)}
      ORDER BY CASE WHEN unread > 0 THEN 0 ELSE 1 END, last_at DESC
      LIMIT ? OFFSET ?`
  ).bind(...params, limit + 1, offset).all<Record<string, unknown>>());
  c.header('Cache-Control', 'private, no-store');
  return c.json({
    success: true,
    has_more: results.length > limit,
    chats: results.slice(0, limit).map((r) => ({
      id: r.id,
      order_id: r.order_id,
      order_status: r.order_status,
      customer: {
        id: r.customer_id,
        name: r.customer_name ?? null,
        username: r.customer_username ?? null,
        email: r.customer_email ?? null,
      },
      last_message: {
        body: typeof r.last_body === 'string' ? r.last_body.slice(0, 160) : '',
        // What the last message IS, read the way every chat screen reads it
        // (chats.ts `chatMessagePublic`): `chat_messages.kind` only holds
        // 'text' or 'image', so a clip previewed as «صورة» and a voice note
        // or a PDF as a blank line until this looked at the attachment.
        // A line its writer took back says only that (row 390).
        kind: Number(r.last_deleted) === 1 ? 'deleted' :
          (typeof r.last_attachment_kind === 'string' && r.last_attachment_kind
            ? r.last_attachment_kind
            : chatAttachmentKind(r.last_file_key)) ?? r.last_kind ?? 'text',
        at: r.last_at,
        from_customer: Number(r.last_from_customer) === 1,
      },
      message_count: Number(r.message_count) || 0,
      unread: Number(r.unread) || 0,
      // When the customer last wrote: the inbox's waiting timer.
      last_customer_at: (r.last_customer_at as string | null) ?? null,
    })),
  });
});

/**
 * «مسودة Claude» on an order thread (admin redesign, 2026-12-14): the same
 * staff-only draft as a ticket's (worker/lib/assist/ai/staffDraft.ts), for the
 * shop's own order threads only — a seller's thread is not the desk's to
 * answer. Lines their writer took back are not shown to the model.
 */
adminChatRoutes.post('/:id/draft', async (c) => {
  const admin = c.get('user')!;
  const thread = await c.env.DB.prepare(
    'SELECT ch.id, o.user_id AS customer_id FROM chats ch JOIN orders o ON o.id = ch.order_id WHERE ch.id = ? AND o.merchant_id IS NULL'
  )
    .bind(c.req.param('id'))
    .first<{ id: string; customer_id: string }>();
  if (!thread) throw notFound('Chat not found');
  const { results } = await withUnsend(({ live }) =>
    c.env.DB.prepare(
      `SELECT body, sender_id FROM (
         SELECT m.body, m.sender_id, m.created_at, m.rowid AS r FROM chat_messages m
          WHERE m.chat_id = ? AND ${live('m')} ORDER BY m.created_at DESC, m.rowid DESC LIMIT ${DRAFT_LINES_MAX}
       ) ORDER BY created_at ASC, r ASC`
    )
      .bind(thread.id)
      .all<{ body: string | null; sender_id: string }>()
  );
  const out = await draftStaffReply(
    c.env,
    admin.id,
    (results ?? []).map((m) => ({ from: m.sender_id === thread.customer_id ? ('customer' as const) : ('staff' as const), text: String(m.body ?? '') }))
  );
  return draftAnswer(c, out);
});

/**
 * THE DESK IS TOLD THAT A CUSTOMER WROTE — called by POST /api/chats/:id/messages
 * after the message is stored.
 *
 * Only for the shop's own order threads and only when the ORDER'S OWNER is the
 * sender: an admin's reply announcing itself to the admins would be noise, and
 * a merchant-store order's thread belongs to its seller. Only when the message
 * is news, too: the ticket rule (worker/routes/support.ts) — a customer typing
 * four lines in a row is one conversation waiting, not four, so a line whose
 * predecessor was also the customer's says nothing new and stays silent
 * (`startsTurn`, which also says what an unsent line counts for).
 *
 * No text, no name, no phone: this lands in a group chat that gets
 * screenshotted. The order id is what staff need to find the thread.
 *
 * TOTAL. It runs after the customer's message is committed; a failure here
 * must never turn a sent message into an error on their screen.
 */
export async function announceCustomerChatMessage(
  c: { env: Env },
  chatId: string,
  senderId: string,
  messageId: string,
  /** The order behind the thread and who spoke before this line, when the send read them with its write (row 390). */
  known?: { order: { id: string; customer_id: string; merchant_id: string | null } | null; before: SpokeBefore }
): Promise<void> {
  try {
    if (known && !known.order) return;
    const row = known?.order
      ? { order_id: known.order.id, user_id: known.order.customer_id, merchant_id: known.order.merchant_id }
      : await c.env.DB.prepare('SELECT o.id AS order_id, o.user_id, o.merchant_id FROM chats ch JOIN orders o ON o.id = ch.order_id WHERE ch.id = ?')
          .bind(chatId)
          .first<{ order_id: string; user_id: string; merchant_id: string | null }>();
    if (!row || row.merchant_id || row.user_id !== senderId) return;
    if (!(await startsTurn(c.env.DB, chatId, senderId, messageId, known?.before))) return;
    announceAfterResponse(c, 'support', `💬 Customer message on order ${row.order_id}\nAnswer it in Admin → Support → Messages`);
  } catch (e) {
    console.error('announceCustomerChatMessage failed for', chatId, e instanceof Error ? e.message : String(e));
  }
}
