/**
 * TELLING OPEN CHAT SCREENS WHAT HAPPENED (DECISIONS row 390) — the one place
 * that decides who hears an event, and the one place that closes the sockets
 * of a session that ended.
 *
 *   • WHO is read from D1 at that moment (`threadAudience`): a hub belongs to
 *     an account, never to a conversation, so an account removed from a thread
 *     hears nothing more of it without anybody telling a socket.
 *   • AFTER the answer (`afterResponse`), and it never throws: an event that
 *     could not be delivered is read by the next `/sync`.
 *   • WITHOUT the binding (tests, env.dark, a rollback by configuration) every
 *     function returns before it reads anything.
 */
import type { Context } from 'hono';
import { selectHub, type HubNamespaceLike } from '@levonis/platform-kit/realtime';
import { CHAT_CLOSE_RENEW, type ChatLiveEvent } from '../../packages/contracts/src/chatLive';
import type { AppContext, Env } from './types';
import type { KickOrder } from './chatHub';
import { connectToHub } from './chatHub';
import { inThreadSql } from './chatThread';
import { waitUntilFrom } from './eventBus';
import { adminAllowedOn } from './hosts';
import { HttpError, requestHost, socketOriginAllowed, unauthorized } from './http';
import { rateLimit } from './ratelimit';

export const userChannel = (userId: string): string => `user:${userId}`;
export const DESK_CHANNEL = 'desk';

/** A publish with no request to outlive is waited for, but never longer than this. */
const PUBLISH_WAIT_MS = 1_500;

const hubNamespace = (env: Env): DurableObjectNamespace | undefined => env?.CHAT_HUB;
export const chatLiveOn = (env: Env): boolean => !!hubNamespace(env);

/**
 * Runs `work` after the answer when the request has an execution context, and
 * before it when there is none. Never throws, either way.
 */
export async function afterResponse(c: unknown, label: string, work: () => Promise<unknown>): Promise<void> {
  const run = (async () => {
    try {
      await work();
    } catch (e) {
      console.error(`${label} failed`, e instanceof Error ? e.message : String(e));
    }
  })();
  const waitUntil = waitUntilFrom(c);
  if (waitUntil) waitUntil(run);
  else await run;
}

const bounded = (p: Promise<unknown>): Promise<unknown> => {
  let stop = () => {};
  const late = new Promise((resolve) => {
    const timer = setTimeout(resolve, PUBLISH_WAIT_MS);
    stop = () => clearTimeout(timer);
  });
  return Promise.race([p, late]).finally(() => stop());
};

/** Sends each event to its hub, all at once. A hub that fails costs only its own news. */
async function deliver(env: Env, out: Array<{ channel: string; event: ChatLiveEvent }>): Promise<void> {
  const ns = hubNamespace(env);
  if (!ns || !out.length) return;
  const hub = selectHub(ns as unknown as HubNamespaceLike);
  const results = await Promise.allSettled(out.map((o) => hub.publish(o.channel, o.event)));
  const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed) console.error('chat event not delivered', failed.reason instanceof Error ? failed.reason.message : String(failed.reason));
}

// ------------------------------------------------------------ conversations

export interface ThreadAudience {
  members: string[];
  /** The customer, when this is one of the SHOP's own order threads: the support desk hears those. */
  deskCustomer: string | null;
}

export async function threadAudience(db: D1Database, chatId: string): Promise<ThreadAudience> {
  const { results } = await db
    .prepare(
      `SELECT p.user_id, CASE WHEN o.id IS NOT NULL AND o.merchant_id IS NULL THEN o.user_id END AS desk_customer
         FROM chat_participants p
         JOIN chats ch ON ch.id = p.chat_id
         LEFT JOIN orders o ON o.id = ch.order_id
        WHERE p.chat_id = ? AND ${inThreadSql('p.chat_id', 'p.user_id')}`
    )
    .bind(chatId)
    .all<{ user_id: string; desk_customer: string | null }>();
  return {
    members: (results ?? []).map((r) => String(r.user_id)),
    deskCustomer: results?.[0]?.desk_customer ?? null,
  };
}

/**
 * A line was written (`message`) or changed (`change`). `view` gives each
 * member their OWN reading of it (`mine`, `can`, their reaction); without one,
 * or when it answers null, the screen asks `/sync` — a card is only true with
 * its state now. The desk is always told to ask.
 */
export async function publishLine(
  env: Env,
  type: 'message' | 'change',
  chatId: string,
  messageId: string,
  view?: (viewerId: string) => unknown | null
): Promise<void> {
  if (!chatLiveOn(env)) return;
  const at = new Date().toISOString();
  const { members, deskCustomer } = await threadAudience(env.DB, chatId);
  const event = (message: unknown | null): ChatLiveEvent => ({ type, chat_id: chatId, message_id: messageId, message, at });
  await deliver(env, [
    ...members.map((u) => ({ channel: userChannel(u), event: event(view?.(u) ?? null) })),
    ...(deskCustomer ? [{ channel: DESK_CHANNEL, event: event(null) }] : []),
  ]);
}

/** The same for a writer with no request in hand (a system card after a money move): bounded, never throws. */
export async function publishLineQuietly(env: Env, chatId: string, messageId: string): Promise<void> {
  if (!chatLiveOn(env)) return;
  await bounded(publishLine(env, 'message', chatId, messageId).catch((e) => {
    console.error('chat event not delivered', e instanceof Error ? e.message : String(e));
  }));
}

/**
 * `readerId` has read up to `readAt`: the other side hears it. In the shop's own
 * order thread the staff are one side (chatThread.ts `seenAtSql`), so a staff
 * read goes to the customer alone, never to a colleague's own channel. The desk
 * hears every read there, because any staff read clears the team's unread
 * count; `user_id` tells the customer's («seen») from a colleague's.
 */
export async function publishRead(env: Env, chatId: string, readerId: string, readAt: string): Promise<void> {
  if (!chatLiveOn(env)) return;
  const { members, deskCustomer } = await threadAudience(env.DB, chatId);
  const event: ChatLiveEvent = { type: 'read', chat_id: chatId, user_id: readerId, read_at: readAt, at: new Date().toISOString() };
  const staffRead = deskCustomer !== null && readerId !== deskCustomer;
  await deliver(env, [
    ...members.filter((u) => (staffRead ? u === deskCustomer : u !== readerId)).map((u) => ({ channel: userChannel(u), event })),
    ...(deskCustomer ? [{ channel: DESK_CHANNEL, event }] : []),
  ]);
}

/**
 * «يكتب…» — to the others. The desk hears only the CUSTOMER typing: the event
 * names nobody, so a colleague's own typing would come back to them there.
 */
export async function publishTyping(env: Env, chatId: string, typistId: string, typing: boolean, ttlMs: number): Promise<void> {
  if (!chatLiveOn(env)) return;
  const { members, deskCustomer } = await threadAudience(env.DB, chatId);
  const event: ChatLiveEvent = { type: 'typing', chat_id: chatId, typing, ttl_ms: typing ? ttlMs : 0, at: new Date().toISOString() };
  await deliver(env, [
    ...members.filter((u) => u !== typistId).map((u) => ({ channel: userChannel(u), event })),
    ...(deskCustomer === typistId ? [{ channel: DESK_CHANNEL, event }] : []),
  ]);
}

// ------------------------------------------------------------ the support desk

/**
 * A ticket or a complaint has news. Never its text: the screen re-reads the
 * thread through its own door. `ownerId` null for an internal note, which the
 * person it is about must not even hear of.
 */
export async function publishTicket(env: Env, kind: 'ticket' | 'complaint', id: string, ownerId: string | null): Promise<void> {
  const event: ChatLiveEvent = { type: 'ticket', kind, id, at: new Date().toISOString() };
  await deliver(env, [
    { channel: DESK_CHANNEL, event },
    ...(ownerId ? [{ channel: userChannel(ownerId), event }] : []),
  ]);
}

// ------------------------------------------------------------ ended sessions

async function kick(env: Env, channel: string, order: KickOrder): Promise<void> {
  const ns = hubNamespace(env);
  if (!ns) return;
  await ns.get(ns.idFromName(channel)).fetch('https://do/kick', { method: 'POST', body: JSON.stringify(order) });
}

/**
 * A SESSION THAT ENDED HEARS NOTHING MORE. Called after the session rows are
 * gone: closes the account's matching sockets in its own hub and, because the
 * same person may sit at the support desk, in the desk's. `which` narrows it to
 * one session, or to every session but one; empty means all of them.
 */
export async function closeSessionSockets(env: Env, userId: string, which: Pick<KickOrder, 'session' | 'except'> = {}): Promise<void> {
  if (!chatLiveOn(env) || !userId) return;
  const order: KickOrder = { ...which, user: userId };
  await Promise.all([kick(env, userChannel(userId), order), kick(env, DESK_CHANNEL, order)]);
}

/** A person's place at the desk changed: `gone` closes it for good, otherwise it reconnects and is asked again what it may see. */
export async function closeDeskSockets(env: Env, userId: string, gone: boolean): Promise<void> {
  if (!chatLiveOn(env) || !userId) return;
  await kick(env, DESK_CHANNEL, gone ? { user: userId } : { user: userId, code: CHAT_CLOSE_RENEW });
}

/** This device keeps its account under a NEW session (a password change): its socket reconnects with the new cookie. */
export async function renewSessionSockets(env: Env, userId: string, sessionId: string): Promise<void> {
  if (!chatLiveOn(env) || !userId || !sessionId) return;
  const order: KickOrder = { user: userId, session: sessionId, code: CHAT_CLOSE_RENEW };
  await Promise.all([kick(env, userChannel(userId), order), kick(env, DESK_CHANNEL, order)]);
}

// ------------------------------------------------------------ the two live doors

/**
 * THE UPGRADE, for `GET /api/chats/live` and `GET /api/admin/chats/live`. The
 * route has established who is asking (requireAuth / requireAdmin).
 *
 *   • THE PLATFORM'S OWN HOST ONLY. The session cookie is shared with every
 *     merchant subdomain, whose pages a merchant controls; no page there draws
 *     a conversation, so none of them may open this. 404, as for the admin API.
 *   • ITS OWN ORIGIN CHECK. A WebSocket has no CORS and `originCheck()` skips
 *     GET: without this, any page a signed-in customer visits could open the
 *     socket with their cookie and read their conversations as they happen. A
 *     browser always sends Origin on a handshake, so a missing one is refused.
 *   • THE SESSION IS READ AGAIN ONCE THE SOCKET IS OPEN. A sign-out between the
 *     session check and the hub's accept would close nothing and leave this
 *     socket behind; the row is gone by then, so the second look finds it.
 */
export async function openLiveSocket(
  c: Context<AppContext>,
  channel: 'me' | 'desk',
  opts: { disputes?: boolean } = {}
): Promise<Response> {
  if (!adminAllowedOn(requestHost(c))) return c.json({ success: false, error: 'Not found' }, 404);
  if ((c.req.header('Upgrade') ?? '').toLowerCase() !== 'websocket') {
    throw new HttpError(426, 'This address is opened as a WebSocket', 'UPGRADE_REQUIRED');
  }
  if (!socketOriginAllowed(c)) throw new HttpError(403, 'Cross-origin request rejected', 'ORIGIN_NOT_ALLOWED');
  const unavailable = () => new HttpError(503, 'Live updates are not available right now', 'REALTIME_UNAVAILABLE');
  if (!chatLiveOn(c.env)) throw unavailable();
  const user = c.get('user')!;
  const sessionId = c.get('sessionId');
  if (!sessionId) throw unauthorized();
  await rateLimit(c, 'chat-live', 120, 600);
  const res = await connectToHub(hubNamespace(c.env), channel === 'desk' ? DESK_CHANNEL : userChannel(user.id), {
    sessionId,
    userId: user.id,
    disputes: opts.disputes,
  }).catch((e) => {
    console.error('chat hub refused a connection', e instanceof Error ? e.message : String(e));
    return null;
  });
  if (!res) throw unavailable();
  await afterResponse(c, 'chat live session check', async () => {
    const row = await c.env.DB.prepare('SELECT u.role FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?')
      .bind(sessionId)
      .first<{ role: string }>();
    if (!row) await closeSessionSockets(c.env, user.id, { session: sessionId });
    else if (channel === 'desk' && row.role !== 'admin') await closeDeskSockets(c.env, user.id, true);
  });
  return res;
}
