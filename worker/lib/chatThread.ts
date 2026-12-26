/**
 * WHO A CONVERSATION IS BETWEEN — read once, from the database, for every door
 * that needs to know: the chat routes, the card resolver and the system cards
 * posted after a money move (worker/lib/chatCards.ts). Moved out of
 * worker/routes/chats.ts so a library can ask the question without importing
 * a router.
 *
 * Nothing here trusts the request: the store, its merchant, its seller and its
 * customer all come from the thread's own row (migration 0124 stamps them when
 * the thread is opened) and the entity it is about.
 */

import { HttpError, forbidden } from './http';
import { isSchemaMissing } from './membershipBenefits';
import { blockedEither } from './userBlocks';

/** The order a thread is about, when it is a MERCHANT-STORE order's thread. */
export interface StoreOrderThread {
  order_id: string;
  customer_id: string;
  seller_id: string;
}

export async function storeOrderThread(db: D1Database, chatId: string): Promise<StoreOrderThread | null> {
  const row = await db
    .prepare(
      `SELECT o.id AS order_id, o.user_id AS customer_id, m.user_id AS seller_id
         FROM chats ch
         JOIN orders o ON o.id = ch.order_id
         JOIN community_merchants m ON m.id = o.merchant_id
        WHERE ch.id = ?`
    )
    .bind(chatId)
    .first<StoreOrderThread>();
  return row ?? null;
}

/**
 * A THREAD THE STORE OWNS (migration 0124): a customer's direct message to the
 * store (`store`), a store order's thread (`store_order`), or a custom
 * request's thread (`request`) — with who its customer and its seller are.
 * A store order's thread opened before 0124 stamped its context is found
 * through the order, exactly as before.
 */
export interface StoreThread {
  store_id: string;
  /** The store's merchant (community_merchants.id). */
  merchant_id: string;
  context_type: 'store' | 'store_order' | 'request';
  context_id: string;
  customer_id: string;
  seller_id: string;
}

export async function storeThreadOf(db: D1Database, chatId: string): Promise<StoreThread | null> {
  const row = await db
    .prepare(
      `SELECT ch.store_id, s.merchant_id, ch.context_type, ch.context_id, s.user_id AS seller_id,
              CASE ch.context_type
                WHEN 'store' THEN ch.context_id
                WHEN 'store_order' THEN (SELECT o.user_id FROM orders o WHERE o.id = ch.context_id)
                WHEN 'request' THEN (SELECT r.customer_id FROM community_requests r WHERE r.id = ch.context_id)
              END AS customer_id
         FROM chats ch
         JOIN merchant_stores s ON s.id = ch.store_id
        WHERE ch.id = ? AND ch.context_type IN ('store', 'store_order', 'request')`
    )
    .bind(chatId)
    .first<StoreThread>()
    .catch(() => null);
  if (row?.customer_id) return row;
  const legacy = await storeOrderThread(db, chatId);
  if (!legacy) return null;
  const store = await db
    .prepare('SELECT s.id, s.merchant_id FROM orders o JOIN merchant_stores s ON s.merchant_id = o.merchant_id WHERE o.id = ?')
    .bind(legacy.order_id)
    .first<{ id: string; merchant_id: string }>();
  return store
    ? {
        store_id: store.id,
        merchant_id: store.merchant_id,
        context_type: 'store_order',
        context_id: legacy.order_id,
        customer_id: legacy.customer_id,
        seller_id: legacy.seller_id,
      }
    : null;
}

/** Which side of a store thread an account is on, or null for neither. */
export function threadRole(thread: StoreThread, userId: string): 'customer' | 'merchant' | null {
  if (userId === thread.seller_id) return 'merchant';
  if (userId === thread.customer_id) return 'customer';
  return null;
}

// ------------------------------------------------------------ the door

/**
 * EVERYTHING A CHAT DOOR ASKS ABOUT A THREAD AND ONE ACCOUNT, IN ONE READ
 * (row 390). Sending a line asked these one after another — are you in it, is
 * it a store order's, is the pair blocked, whose store is it — and each was a
 * full trip to the database before the line was even written.
 */
/**
 * WHO HAS «SEEN» A LINE, as SQL: the latest read in `chat` by the other side of
 * `reader`. Normally that is anybody else in the thread. In one of the SHOP's
 * own order threads the staff are one side together, so for a reader who is not
 * the order's customer only the CUSTOMER's read counts: a colleague opening the
 * thread must not turn a staff line to «seen». The same test decides who is the
 * desk's customer in worker/lib/chatPublish.ts (`threadAudience`).
 */
export const seenAtSql = (chat: string, reader: string): string =>
  `(SELECT MAX(p.last_read_at) FROM chat_participants p
     WHERE p.chat_id = ${chat} AND p.user_id <> ${reader}
       AND NOT EXISTS (SELECT 1 FROM chats sc JOIN orders so ON so.id = sc.order_id
                        WHERE sc.id = p.chat_id AND so.merchant_id IS NULL AND so.user_id NOT IN (${reader}, p.user_id)))`;

/**
 * DOES A MEMBERSHIP ROW STILL COUNT? — as SQL, beside every read of
 * `chat_participants` that lets somebody in or tells them something. Staff join
 * the SHOP's own order threads by opening them, and the row outlives the role:
 * there, only the order's customer and whoever is an admin TODAY are in the
 * thread. No row is deleted, so a role given back opens them again. Every other
 * thread goes by the row alone.
 */
export const inThreadSql = (chat: string, user: string): string =>
  `NOT EXISTS (SELECT 1 FROM chats ic JOIN orders io ON io.id = ic.order_id
                WHERE ic.id = ${chat} AND io.merchant_id IS NULL AND io.user_id IS NOT ${user}
                  AND NOT EXISTS (SELECT 1 FROM users iu WHERE iu.id = ${user} AND iu.role = 'admin'))`;

/**
 * A participant's personal inbox, live feed and file notices. Opening an
 * order for support grants thread access, but only the buyer and seller own
 * that conversation. Use the order itself even for old, unlabelled joins.
 */
export const personalChatSql = (ch: string, user: string): string =>
  `(${ch}.order_id IS NULL OR EXISTS (
      SELECT 1 FROM orders po LEFT JOIN community_merchants pm ON pm.id = po.merchant_id
       WHERE po.id = ${ch}.order_id AND (po.user_id = ${user} OR pm.user_id = ${user})))`;

/**
 * A GENERAL thread across a block (0154), either way, as SQL over a `chats`
 * alias. Nothing is sent in it, and neither side learns when the other reads.
 */
export const blockedThreadSql = (ch: string, me: string): string =>
  `(${ch}.order_id IS NULL AND ${ch}.context_type = '' AND EXISTS (
     SELECT 1 FROM chat_participants x
      WHERE x.chat_id = ${ch}.id AND x.user_id <> ${me}
        AND (EXISTS (SELECT 1 FROM user_blocks b WHERE b.user_id = ${me} AND b.blocked_id = x.user_id)
          OR EXISTS (SELECT 1 FROM user_blocks b WHERE b.user_id = x.user_id AND b.blocked_id = ${me}))))`;

export interface ThreadDoor {
  member: boolean;
  /** This account's own `last_read_at`, as it stood before the request. */
  lastReadAt: string | null;
  orderId: string | null;
  contextType: string;
  contextId: string;
  storeOrder: StoreOrderThread | null;
  store: StoreThread | null;
  /** The order behind the thread, whoever sells it. */
  order: { id: string; customer_id: string; merchant_id: string | null } | null;
  /** A GENERAL thread whose other side is blocked, either way (0154). */
  blocked: boolean;
}

interface DoorRow {
  member: number;
  last_read_at: string | null;
  order_id: string | null;
  context_type: string | null;
  context_id: string | null;
  store_id: string | null;
  store_merchant_id: string | null;
  store_seller_id: string | null;
  store_customer_id: string | null;
  o_id: string | null;
  o_customer_id: string | null;
  o_merchant_id: string | null;
  o_seller_id: string | null;
  o_store_id: string | null;
  blocked: number;
}

export function doorStatement(db: D1Database, chatId: string, userId: string): D1PreparedStatement {
  return db
    .prepare(
      `SELECT me.user_id IS NOT NULL AS member, me.last_read_at,
              ch.order_id, ch.context_type, ch.context_id, ch.store_id,
              s.merchant_id AS store_merchant_id, s.user_id AS store_seller_id,
              CASE ch.context_type
                WHEN 'store' THEN ch.context_id
                WHEN 'store_order' THEN (SELECT co.user_id FROM orders co WHERE co.id = ch.context_id)
                WHEN 'request' THEN (SELECT r.customer_id FROM community_requests r WHERE r.id = ch.context_id)
              END AS store_customer_id,
              o.id AS o_id, o.user_id AS o_customer_id, o.merchant_id AS o_merchant_id,
              om.user_id AS o_seller_id, os.id AS o_store_id,
              ${blockedThreadSql('ch', '?2')} AS blocked
         FROM chats ch
         LEFT JOIN chat_participants me ON me.chat_id = ch.id AND me.user_id = ?2 AND ${inThreadSql('ch.id', '?2')}
         LEFT JOIN merchant_stores s ON s.id = ch.store_id AND ch.context_type IN ('store', 'store_order', 'request')
         LEFT JOIN orders o ON o.id = ch.order_id
         LEFT JOIN community_merchants om ON om.id = o.merchant_id
         LEFT JOIN merchant_stores os ON os.merchant_id = om.id
        WHERE ch.id = ?1`
    )
    .bind(chatId, userId);
}

const NO_DOOR: ThreadDoor = {
  member: false, lastReadAt: null, orderId: null, contextType: '', contextId: '', storeOrder: null, store: null, order: null, blocked: false,
};

export function doorFrom(raw: unknown): ThreadDoor {
  const r = raw as DoorRow | null | undefined;
  if (!r) return NO_DOOR;
  const storeOrder = r.o_id && r.o_seller_id ? { order_id: r.o_id, customer_id: r.o_customer_id ?? '', seller_id: r.o_seller_id } : null;
  let store: StoreThread | null = null;
  if (r.store_id && r.store_seller_id && r.store_merchant_id && r.store_customer_id) {
    store = {
      store_id: r.store_id,
      merchant_id: r.store_merchant_id,
      context_type: r.context_type as StoreThread['context_type'],
      context_id: r.context_id ?? '',
      customer_id: r.store_customer_id,
      seller_id: r.store_seller_id,
    };
  } else if (storeOrder && r.o_store_id && r.o_merchant_id) {
    // Opened before 0124 stamped its context: found through the order, as `storeThreadOf` does.
    store = {
      store_id: r.o_store_id,
      merchant_id: r.o_merchant_id,
      context_type: 'store_order',
      context_id: storeOrder.order_id,
      customer_id: storeOrder.customer_id,
      seller_id: storeOrder.seller_id,
    };
  }
  return {
    member: Number(r.member) === 1,
    lastReadAt: r.last_read_at ?? null,
    orderId: r.order_id ?? null,
    contextType: r.context_type ?? '',
    contextId: r.context_id ?? '',
    storeOrder,
    store,
    order: r.o_id ? { id: r.o_id, customer_id: r.o_customer_id ?? '', merchant_id: r.o_merchant_id ?? null } : null,
    blocked: Number(r.blocked) === 1,
  };
}

/** The same facts one question at a time, for a database behind the columns `doorStatement` names. */
async function doorPiecemeal(db: D1Database, chatId: string, userId: string): Promise<ThreadDoor> {
  const orElse = <T>(p: Promise<T>, missing: T): Promise<T> =>
    p.catch((e: unknown) => {
      if (isSchemaMissing(e)) return missing;
      throw e;
    });
  const me = await db
    .prepare(`SELECT * FROM chat_participants WHERE chat_id = ?1 AND user_id = ?2 AND ${inThreadSql('?1', '?2')}`)
    .bind(chatId, userId)
    .first<{ last_read_at?: string | null }>();
  if (!me) return { ...NO_DOOR, storeOrder: await storeOrderThread(db, chatId) };
  const storeOrder = await storeOrderThread(db, chatId);
  const other = await orElse(
    db
      .prepare(
        `SELECT cp.user_id FROM chat_participants cp
           JOIN chats ch ON ch.id = cp.chat_id AND ch.order_id IS NULL AND ch.context_type = ''
          WHERE cp.chat_id = ? AND cp.user_id <> ? LIMIT 1`
      )
      .bind(chatId, userId)
      .first<{ user_id: string }>(),
    null
  );
  const chat = (await db.prepare('SELECT * FROM chats WHERE id = ?').bind(chatId).first<Record<string, unknown>>()) ?? {};
  const orderId = chat.order_id ? String(chat.order_id) : null;
  return {
    member: true,
    lastReadAt: me.last_read_at ?? null,
    orderId,
    contextType: String(chat.context_type ?? ''),
    contextId: String(chat.context_id ?? ''),
    storeOrder,
    store: await orElse(storeThreadOf(db, chatId), null),
    order: orderId
      ? await orElse(
          db.prepare('SELECT id, user_id AS customer_id, merchant_id FROM orders WHERE id = ?').bind(orderId)
            .first<{ id: string; customer_id: string; merchant_id: string | null }>(),
          null
        )
      : null,
    blocked: !!other && (await orElse(blockedEither(db, userId, other.user_id), false)),
  };
}

/**
 * The door and whatever else the caller wants to read with it, in ONE trip.
 * On a database behind the code the door is asked piecemeal and each extra on
 * its own: `null` for one whose table or column is not there yet.
 */
export async function readDoorWith(
  db: D1Database,
  chatId: string,
  userId: string,
  extras: D1PreparedStatement[] = []
): Promise<{ door: ThreadDoor; extras: Array<D1Result<Record<string, unknown>> | null> }> {
  try {
    const [door, ...rest] = await db.batch<Record<string, unknown>>([doorStatement(db, chatId, userId), ...extras]);
    return { door: doorFrom(door?.results?.[0]), extras: rest };
  } catch (e) {
    if (!isSchemaMissing(e)) throw e;
  }
  const door = await doorPiecemeal(db, chatId, userId);
  const out: Array<D1Result<Record<string, unknown>> | null> = [];
  for (const s of extras) {
    out.push(
      await db.batch<Record<string, unknown>>([s]).then(
        (r) => r[0] ?? null,
        (e: unknown) => {
          if (isSchemaMissing(e)) return null;
          throw e;
        }
      )
    );
  }
  return { door, extras: out };
}

export const readDoor = async (db: D1Database, chatId: string, userId: string): Promise<ThreadDoor> =>
  (await readDoorWith(db, chatId, userId)).door;

/** Why this account may not write here, or null. The rule's reasons are with `assertMayWriteInThread` (routes/chats.ts). */
export function writeRefusal(door: ThreadDoor, userId: string): HttpError | null {
  if (!door.member) return forbidden('You are not part of this conversation');
  if (door.storeOrder && userId !== door.storeOrder.customer_id && userId !== door.storeOrder.seller_id) {
    return new HttpError(403, 'Staff can read this conversation but not write in it', 'CHAT_READ_ONLY');
  }
  if (door.blocked) return new HttpError(403, 'You cannot message this account', 'BLOCKED');
  return null;
}
