/**
 * THE STORE'S INBOX — /api/merchant/inbox.
 *
 *   GET /?cursor=&q=&kind=&unread=1&limit=   the store's conversations, most
 *                                            recent activity first
 *   GET /unread-count                        conversations and messages unread
 *
 * WHICH THREADS. A thread the STORE owns (`chats.store_id`, written when the
 * thread is opened — worker/routes/chats.ts: a direct message to the store,
 * a store order's thread, a request's thread) AND in which the caller is a
 * participant. Both, always, in SQL: a thread stamped with this store that
 * the owner is somehow not a member of is not listed, and nobody's personal
 * conversations are (the owner's own purchases stay in /chats). There is no
 * id in the request to swap — the store comes from the session.
 *
 *   kind   direct (a customer wrote to the store) · order (a store order's
 *          thread) · request (a custom request's thread) · omitted = all
 *   q      searched on the server: the customer's name or username, the order
 *          or request id, and the text of the thread's messages
 *   unread 1 = only threads with a message from the other side the owner has
 *          not read
 *
 * Paging is by cursor (`<last activity>|<id>`), so a page boundary never
 * drops or repeats a thread that shares a timestamp. The thread itself is
 * read and written through /api/chats/:id — attachments exactly as today.
 */
import { Hono } from 'hono';
import { sameAccount } from '../lib/chatAccount';
import type { AppContext } from '../lib/types';
import { requireAuth, str, int, badRequest } from '../lib/http';
import { requireStoreOwner } from '../lib/merchantAuth';
import { likePattern, sqlLikeClause } from '../lib/sqlLike';
import { rateLimit } from '../lib/ratelimit';
import { lastKindOf, withUnsend } from '../lib/chatMessages';

export const merchantInboxRoutes = new Hono<AppContext>();
merchantInboxRoutes.use('*', sameAccount, requireAuth);

/** The query names, and the `chats.context_type` each one is. */
export const INBOX_KINDS = { direct: 'store', order: 'store_order', request: 'request' } as const;
export type InboxKind = keyof typeof INBOX_KINDS;
const KIND_OF_CONTEXT: Record<string, InboxKind> = { store: 'direct', store_order: 'order', request: 'request' };

/** Messages from the other side the caller has not read (`?1` = the caller). */
// `COALESCE`, not `IS NULL OR`: the count walks the index after `last_read_at`, not the whole conversation.
const unreadSql = (live: string) => `(SELECT COUNT(*) FROM chat_messages m
                      WHERE m.chat_id = ch.id AND m.created_at > COALESCE(cp.last_read_at, '')
                        AND m.sender_id <> ?1 AND ${live})`;

merchantInboxRoutes.get('/', async (c) => {
  const ctx = await requireStoreOwner(c);
  const me = c.get('user')!.id;
  const q = c.req.query();
  const limit = int(q.limit, 'limit', { min: 1, max: 50, def: 30 });
  const kindRaw = str(q.kind, 'kind', { max: 20, required: false });
  if (kindRaw && !(kindRaw in INBOX_KINDS)) throw badRequest('kind must be direct, order or request', 'BAD_KIND');
  const search = str(q.q, 'q', { max: 100, required: false });
  if (search) await rateLimit(c, 'merchant-inbox-search', 60, 60);
  const pattern = likePattern(search);
  const cursorRaw = str(q.cursor, 'cursor', { max: 120, required: false });
  const bar = cursorRaw.lastIndexOf('|');
  const cursor = bar === -1 ? null : { at: cursorRaw.slice(0, bar), id: cursorRaw.slice(bar + 1) };

  const { results } = await withUnsend((unsend) => {
    const where = ['ch.store_id = ?2'];
    const binds: unknown[] = [me, ctx.store.id];
    let n = binds.length;
    const param = (v: unknown) => {
      binds.push(v);
      return `?${++n}`;
    };
    if (kindRaw) where.push(`ch.context_type = ${param(INBOX_KINDS[kindRaw as InboxKind])}`);
    else where.push(`ch.context_type IN ('store','store_order','request')`);
    if (q.unread === '1') where.push(`${unreadSql(unsend.live('m'))} > 0`);
    if (cursor) {
      const at = param(cursor.at);
      const id = param(cursor.id);
      where.push(`(COALESCE(ch.last_message_at, '') < ${at} OR (COALESCE(ch.last_message_at, '') = ${at} AND ch.id < ${id}))`);
    }
    if (pattern) {
      const p = param(pattern);
      where.push(`(
        ${sqlLikeClause(['ch.context_id'], p)}
        OR EXISTS (SELECT 1 FROM chat_participants o JOIN users u ON u.id = o.user_id
                    WHERE o.chat_id = ch.id AND o.user_id <> ?1 AND (${sqlLikeClause(['u.name', 'u.username'], p)}))
        OR EXISTS (SELECT 1 FROM chat_messages sm WHERE sm.chat_id = ch.id AND ${unsend.live('sm')} AND (${sqlLikeClause(['sm.body'], p)}))
      )`);
    }
    const lim = param(limit + 1);

    return c.env.DB.prepare(
      `SELECT ch.id, ch.context_type, ch.context_id, ch.order_id, ch.last_message_at,
              ${unreadSql(unsend.live('m'))} AS unread,
              CASE WHEN ${unsend.unsent('m')} THEN ''
                        WHEN m.body <> '' THEN substr(m.body, 1, 140)
                        WHEN m.attachment_kind = 'audio' THEN '🎤'
                        WHEN m.attachment_kind = 'file' THEN '📄'
                        WHEN m.attachment_kind = 'video' THEN '🎬'
                        WHEN m.file_key IS NOT NULL THEN '📷'
                        ELSE '' END AS last_message,
              m.sender_id = ?1 AS last_is_mine,
              ${unsend.unsent('m')} AS last_deleted, m.card_type AS last_card_type,
              m.attachment_kind AS last_attachment_kind, m.file_key AS last_file_key,
              (SELECT o.user_id FROM chat_participants o WHERE o.chat_id = ch.id AND o.user_id <> ?1
                ORDER BY CASE o.role WHEN 'customer' THEN 0 ELSE 1 END LIMIT 1) AS customer_id
         FROM chats ch
         JOIN chat_participants cp ON cp.chat_id = ch.id AND cp.user_id = ?1
         LEFT JOIN chat_messages m ON m.rowid = (SELECT x.rowid FROM chat_messages x WHERE x.chat_id = ch.id
                                                  ORDER BY x.created_at DESC, x.id DESC LIMIT 1)
        WHERE ${where.join(' AND ')}
        ORDER BY COALESCE(ch.last_message_at, '') DESC, ch.id DESC
        LIMIT ${lim}`
    )
      .bind(...binds)
      .all<{
        id: string;
        context_type: string;
        context_id: string;
        order_id: string | null;
        last_message_at: string | null;
        unread: number;
        last_message: string | null;
        last_is_mine: number | null;
        last_deleted: number;
        last_card_type: string | null;
        last_attachment_kind: string | null;
        last_file_key: string | null;
        customer_id: string | null;
      }>();
  });

  const rows = (results ?? []).slice(0, limit);
  // The customers' display names in ONE read (json_each: no bound-parameter ceiling).
  const ids = [...new Set(rows.map((r) => r.customer_id).filter((v): v is string => !!v))];
  const names = new Map<string, { name: string; username: string }>();
  if (ids.length) {
    const { results: people } = await c.env.DB.prepare(
      'SELECT id, name, username FROM users WHERE id IN (SELECT value FROM json_each(?))'
    )
      .bind(JSON.stringify(ids))
      .all<{ id: string; name: string | null; username: string | null }>();
    for (const u of people ?? []) names.set(u.id, { name: String(u.name ?? ''), username: String(u.username ?? '') });
  }
  const last = rows[rows.length - 1];
  c.header('Cache-Control', 'private, no-store');
  return c.json({
    success: true,
    threads: rows.map((r) => ({
      id: r.id,
      kind: KIND_OF_CONTEXT[r.context_type] ?? 'direct',
      context_id: r.context_id,
      order_id: r.order_id,
      customer: r.customer_id ? names.get(r.customer_id) ?? { name: '', username: '' } : null,
      last_message: r.last_message ?? '',
      // As the customer's list says it (row 390): 'deleted' for a line its writer took back.
      last_kind: r.last_is_mine === null
        ? null
        : lastKindOf({ deleted: r.last_deleted, card_type: r.last_card_type, attachment_kind: r.last_attachment_kind, file_key: r.last_file_key }),
      last_message_at: r.last_message_at,
      last_from: r.last_is_mine === null ? null : Number(r.last_is_mine) ? 'store' : 'customer',
      unread: Number(r.unread) || 0,
    })),
    next_cursor: (results ?? []).length > limit && last ? `${last.last_message_at ?? ''}|${last.id}` : null,
  });
});

/**
 * Conversations and messages from the other side the owner has not read, in
 * the store's own threads — the badge of the inbox, and one line of the
 * workspace's «what needs me now» (worker/routes/merchantWorkspace.ts), which
 * calls this rather than the route. Scoped by BOTH the store and the caller's
 * membership in each thread, like the list.
 */
export async function inboxUnreadCounts(db: D1Database, userId: string, storeId: string): Promise<{ threads: number; messages: number }> {
  const row = await withUnsend(({ live }) => db.prepare(
    `SELECT COUNT(*) AS threads, COALESCE(SUM(u.n), 0) AS messages FROM (
       SELECT ${unreadSql(live('m'))} AS n
         FROM chats ch
         JOIN chat_participants cp ON cp.chat_id = ch.id AND cp.user_id = ?1
        WHERE ch.store_id = ?2 AND ch.context_type IN ('store','store_order','request')
          AND (cp.last_read_at IS NULL OR COALESCE(ch.last_message_at, '') > cp.last_read_at)
     ) u WHERE u.n > 0`
  )
    .bind(userId, storeId)
    .first<{ threads: number; messages: number }>());
  return { threads: Number(row?.threads ?? 0), messages: Number(row?.messages ?? 0) };
}

merchantInboxRoutes.get('/unread-count', async (c) => {
  const ctx = await requireStoreOwner(c);
  const counts = await inboxUnreadCounts(c.env.DB, c.get('user')!.id, ctx.store.id);
  c.header('Cache-Control', 'private, no-store');
  return c.json({ success: true, threads: counts.threads, messages: counts.messages });
});
