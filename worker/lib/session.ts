import type { Context } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { AppContext, SessionUser } from './types';
import { randomToken, sha256Hex } from './crypto';
import { rootDomainFrom, sessionCookieDomain } from './hosts';
import { PRIVATE_DELEGATION_ENABLED, isOwner, normalizeAdminScope } from './adminScope';
import { loadPrivateGrants } from './costAccess';
import { isCapabilityGrant } from './merchantApproval';
import { HttpError } from './http';
import { afterResponse, closeSessionSockets, renewSessionSockets } from './chatPublish';
import { serverMessage } from '../../packages/contracts/src/costRefusals';
import { isDemoId } from '../../packages/contracts/src/demoData';

/** The session cookie's name. Exported because the caching rule of §14 has to
 *  ask "does this request carry a session?" BEFORE the session is resolved —
 *  a shared cache entry written for a signed-in member would be served to
 *  strangers, and a second literal of this name would drift from this one. */
export const SESSION_COOKIE_NAME = 'levonis_session';
const COOKIE_NAME = SESSION_COOKIE_NAME;
const SESSION_TTL_DAYS = 14;

/**
 * Does this request CARRY the session cookie at all — valid or not?
 *
 * The edge-cache rule (worker/lib/edgePolicy.ts) asks this before the session
 * is resolved and again when it never will be (the session-free GETs below):
 * a shared cache entry is written only for a request that could not possibly
 * be somebody's. The presence of the cookie is enough to refuse; whether it
 * still names a live session is the database's question, not the cache's.
 * Same predicate as the gateway's (services/gateway/src/cache.ts).
 */
export function hasSessionCookie(cookieHeader: string | null | undefined): boolean {
  if (!cookieHeader) return false;
  return cookieHeader.split(';').some((part) => part.trim().startsWith(`${COOKIE_NAME}=`));
}

/**
 * THE PUBLIC GETs THAT NEVER READ `user` — so the request pipeline
 * (worker/index.ts) does not pay the `sessions` x `users` JOIN for them.
 *
 * Every path here answers the same bytes to a signed-in customer and to a
 * guest, and its anonymous variant is what the edge cache stores (P2a, plan
 * §B.1 #4). That is a property of the HANDLERS, pinned by
 * tests/edgeCachePolicy.test.ts (the storefront router's only `c.get('user')`
 * is `/:slug/delivery`, which is excluded here by name), not a hope: a route
 * added to this list must not read the session, because on this path
 * `c.get('user')` is `undefined` for everyone.
 *
 *   /api/settings/public                 the public settings, no viewer
 *   /api/storefront/**                   a shopfront is the same for every
 *                                        visitor since «التوصيل إلى محافظتك»
 *                                        moved to /:slug/delivery — the one
 *                                        storefront path that stays out
 *   /api/print-quote/materials           the material list, no economics
 *   /api/print-quote/accessories         the accessory catalogue
 *   /api/marketplace/print/catalog       the request wizard's vocabulary
 *   /api/link-cards?url=                 a stored link card: the same body for
 *                                        every reader (linkCardPublic has no
 *                                        per-viewer field), so a member's feed
 *                                        hits the colo entry as a guest's does
 *
 * NOT here, although cached for guests: /api/home, /api/home/sections,
 * /api/products and /api/products/:slug price per membership, and
 * /api/community/access and /api/print-quote/printers answer per viewer —
 * their session variants must keep loading the session.
 */
export function sessionFreePublicGet(method: string, path: string): boolean {
  if (method !== 'GET') return false;
  if (path === '/api/settings/public') return true;
  if (path === '/api/print-quote/materials' || path === '/api/print-quote/accessories') return true;
  if (path === '/api/marketplace/print/catalog') return true;
  if (path === '/api/link-cards' || path === '/api/link-cards/') return true;
  if (path === '/api/storefront' || path === '/api/storefront/') return false;
  if (path.startsWith('/api/storefront/')) {
    // `/api/storefront/<slug>/delivery` answers for the viewer's own address.
    return !/^\/api\/storefront\/[^/]+\/delivery\/?$/.test(path);
  }
  return false;
}

/**
 * Where the session cookie is valid.
 *
 * ONE Levonis identity, everywhere (§8). A customer signed in on
 * levonis-iq.com must already be signed in when they open
 * ali3d.levonis-iq.com — so in production the cookie is scoped to the parent
 * domain and every storefront shares it. There is no second account system
 * and no token in JavaScript: the cookie stays HttpOnly.
 *
 * Environment-aware because it has to be. `localhost` has no dot and
 * `*.workers.dev` is a public suffix, so a browser SILENTLY DISCARDS a
 * Set-Cookie naming either as Domain. No error is raised anywhere; sign-in
 * just never sticks. `sessionCookieDomain` returns null for those, and
 * omitting Domain gives a host-only cookie that works.
 *
 * Every write and every delete goes through this one function, because a
 * cookie deleted with different Domain/Path attributes than it was created
 * with is not deleted at all — the browser keeps offering the old one and
 * "log out" becomes a lie.
 */
function cookieOptions(c: Context<AppContext>) {
  const domain = sessionCookieDomain(c.req.header('Host'), rootDomainFrom(c.env));
  return {
    httpOnly: true,
    secure: true,
    // Lax, not None. The cookie must survive a top-level navigation from the
    // main site to a storefront, which Lax allows; it must NOT ride along on
    // a cross-site POST, which is the protection §53 says not to weaken.
    sameSite: 'Lax' as const,
    path: '/',
    ...(domain ? { domain } : {}),
  };
}

/**
 * A condition the session's own INSERT re-reads: the way in that a sign-in
 * just checked is still on the row (`EXISTS (SELECT 1 FROM users WHERE id = ?
 * AND password_hash = ?)`). `sql` uses plain `?` placeholders only, bound by
 * `binds` in order.
 */
export interface SessionCondition {
  sql: string;
  binds: unknown[];
}

/**
 * Opens a session for `userId` and sets its cookie.
 *
 * `stillHolds` — WHEN A SIGN-IN CHECKED A CREDENTIAL FIRST. A sign-in reads
 * the row, checks the password (or the Google account, the Telegram link, the
 * phone) and only then opens the session; in between, the first proof of the
 * owner's address can end that very way into the row
 * (worker/lib/emailStamp.ts). A session opened after that, on the strength
 * of a check made before it, would hand the squatter the row the proof just
 * took back — with cost. So the INSERT carries the check again in its own
 * WHERE, read in the same write: when the way in is gone, no session is
 * written and the sign-in is refused (REAUTH_REQUIRED) instead.
 */
export async function createSession(c: Context<AppContext>, userId: string, stillHolds?: SessionCondition): Promise<void> {
  // A COMMUNITY DEMO ACCOUNT IS NEVER SIGNED IN TO (worker/lib/communityDemo.ts):
  // it has no password, no Google subject and no phone, and should a way in
  // ever be found, no session is opened for it.
  if (isDemoId(userId)) throw new HttpError(403, 'هذا حساب تجريبي / This is a demo account and cannot be signed in to', 'DEMO_ACCOUNT');
  const token = randomToken(32);
  const id = await sha256Hex(token);
  const expires = new Date(Date.now() + SESSION_TTL_DAYS * 86_400_000);
  const values = [id, userId, expires.toISOString(), (c.req.header('User-Agent') || '').slice(0, 255)];
  const res = stillHolds
    ? await c.env.DB.prepare(
        `INSERT INTO sessions (id, user_id, expires_at, user_agent) SELECT ?, ?, ?, ? WHERE ${stillHolds.sql}`
      )
        .bind(...values, ...stillHolds.binds)
        .run()
    : await c.env.DB.prepare('INSERT INTO sessions (id, user_id, expires_at, user_agent) VALUES (?, ?, ?, ?)')
        .bind(...values)
        .run();
  if (stillHolds && Number(res.meta?.changes ?? 0) === 0) {
    throw new HttpError(401, serverMessage('REAUTH_REQUIRED'), 'REAUTH_REQUIRED');
  }
  setCookie(c, COOKIE_NAME, token, { ...cookieOptions(c), expires });
}

/**
 * The request's own session is still live — for a write that adds a way into
 * the signed-in account (a Google link, a password, a Telegram link, a phone).
 * Such a route checks the session when the request arrives and writes only
 * after reading its body and checking its inputs; the first proof of the
 * owner's address can end that session in between (worker/lib/emailStamp.ts),
 * and a write that lands afterwards would give whoever held it a way back in.
 * Put this in the write's own WHERE. `?` placeholders, bound by `binds`.
 */
export function liveSessionCondition(c: Context<AppContext>, userId: string): SessionCondition {
  return {
    sql: 'EXISTS (SELECT 1 FROM sessions WHERE id = ? AND user_id = ?)',
    binds: [c.get('sessionId') ?? '', userId],
  };
}

export async function loadSessionUser(c: Context<AppContext>): Promise<void> {
  c.set('user', null);
  c.set('sessionId', null);
  c.set('sessionCreatedAt', null);
  const token = getCookie(c, COOKIE_NAME);
  if (!token) return;
  const id = await sha256Hex(token);
  const row = await c.env.DB.prepare(
    `SELECT u.*, s.id AS session_id, s.expires_at AS session_expires, s.created_at AS session_created
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = ?`
  )
    .bind(id)
    .first<Record<string, unknown>>();
  if (!row) return;
  // …and a session row naming one is no session.
  if (isDemoId(row.id)) return;
  if (new Date(String(row.session_expires)).getTime() < Date.now()) {
    await c.env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(id).run();
    return;
  }
  /**
   * `google_sub` STAYS ON THE SERVER-SIDE USER, and removing it from this list
   * is the whole fix for «يظهر في الربط أن جوجل غير مرتبط».
   *
   * This destructure was written in the first worker commit as password_hash
   * hygiene, long before anything reported a Google link. `has_google` was
   * added to `publicUser` later (worker/lib/types.ts) and derived as
   * `!!u.google_sub` — from a column this line had already deleted.
   *
   * The result was a fact with two answers. Every route that RE-READS the row
   * — login, /auth/google, /auth/google/link, PATCH /profile — passes the real
   * column to `publicUser` and answers correctly. `GET /api/auth/me`
   * serializes THIS object, so it answered `has_google: false` for every
   * account that has ever existed. And `/auth/me` is the only one the Settings
   * page sees after a page load, so the badge could never read «مرتبط» no
   * matter who was signed in.
   *
   * Keeping the column here does not expose it. `publicUser` is the single
   * place a user becomes JSON and it emits only the boolean; no route spreads
   * this object into a response, and the signed-principal path builds from an
   * explicit column list, so the rule that a Google subject never leaves the
   * server is unchanged.
   */
  const { session_id, session_expires, session_created, password_hash, ...user } = row;
  /**
   * PRIVATE GRANTS ARE ALWAYS SET HERE, NEVER READ OFF THE ROW (0177, owner
   * decision 2). `u.*` cannot carry a `private_grants` column today, but if a
   * column of that name ever appeared it would reach the cost predicates
   * through this object; assigning it unconditionally closes that door. While
   * PRIVATE_DELEGATION_ENABLED is false the list is empty for everyone and the
   * grants table is never read.
   */
  (user as Record<string, unknown>).private_grants =
    PRIVATE_DELEGATION_ENABLED && user.role === 'admin' && !isOwner(c.env, user as unknown as SessionUser)
      ? await loadPrivateGrants(c.env.DB, String(user.id))
      : [];
  /**
   * CAPABILITY GRANTS (0204, owner decision C5), the same way: always set here,
   * never read off the row, and read from the table only for an ASSISTANT
   * admin — the one account a grant can change anything for (the owner and
   * full admins review by default). They feed one session hint only,
   * `can_review_merchants` (publicUser); every reviewer route re-reads the
   * grant table itself (`canReviewMerchants`).
   */
  (user as Record<string, unknown>).capability_grants =
    user.role === 'admin' &&
    normalizeAdminScope(user.admin_scope) === 'assistant' &&
    !isOwner(c.env, user as unknown as SessionUser)
      ? await loadCapabilityGrants(c.env.DB, String(user.id))
      : [];
  c.set('user', user as unknown as SessionUser);
  c.set('sessionId', String(session_id));
  c.set('sessionCreatedAt', session_created ? String(session_created) : null);
}

/**
 * The live capability grants of one assistant admin, for the session hint.
 * Only known keys; any failure (a database without 0204, a transient D1
 * error) is [] — fails closed, the tab stays hidden and the routes decide.
 */
async function loadCapabilityGrants(db: D1Database, userId: string): Promise<string[]> {
  try {
    const { results } = await db
      .prepare('SELECT grant_key FROM admin_capability_grants WHERE user_id = ? AND revoked_at IS NULL')
      .bind(userId)
      .all<{ grant_key: string }>();
    // The allowlist (merchantApproval.ts CAPABILITY_GRANTS): MERCHANT_REVIEW, KYC_REVIEW, DISPUTES.
    return (results ?? []).map((r) => String(r.grant_key)).filter(isCapabilityGrant);
  } catch {
    return [];
  }
}

/** The window in which "you just signed in" still counts as proof of presence. */
export const FRESH_SESSION_SECONDS = 10 * 60;

/**
 * How old the current session is, in seconds; Infinity when unknown.
 *
 * A live session cookie proves the browser holds a session, not that the
 * person is present: a stolen cookie is exactly as live. Where an account has
 * no password to prove (Google/Telegram sign-ups), setting its FIRST password
 * or changing its email asks for a sign-in within the last few minutes
 * instead — a re-authentication the cookie's holder cannot perform.
 */
export function sessionAgeSeconds(c: Context<AppContext>): number {
  const created = c.get('sessionCreatedAt');
  if (!created) return Number.POSITIVE_INFINITY;
  const ms = Date.parse(created);
  if (!Number.isFinite(ms)) return Number.POSITIVE_INFINITY;
  return Math.max(0, (Date.now() - ms) / 1000);
}

/**
 * Deleting must mirror creating. `deleteCookie` sends an expired Set-Cookie,
 * and the browser only matches it to the stored cookie when Domain and Path
 * agree. Signing out on a storefront with a host-only delete would leave the
 * parent-domain cookie in place and the customer still signed in everywhere
 * else — so the same options are used here, minus the expiry.
 */
function clearCookie(c: Context<AppContext>): void {
  const { httpOnly, secure, sameSite, path, ...rest } = cookieOptions(c);
  const domain = (rest as { domain?: string }).domain;
  deleteCookie(c, COOKIE_NAME, {
    path,
    secure,
    sameSite,
    httpOnly,
    ...(domain ? { domain } : {}),
  });
}

/**
 * THE LIVE CHAT ENDS WITH THE SESSION. A socket was checked when it opened and
 * would otherwise keep receiving an account's messages after its session is
 * gone (worker/lib/chatHub.ts). EVERY place that deletes a session row for a
 * reason other than its age calls this, after the delete
 * (tests/chatLiveSessions.test.ts walks them); an expired one is covered by
 * the socket's own age limit.
 */
export async function endLiveSockets(
  c: Context<AppContext>,
  userId: string | null | undefined,
  which: { session?: string; except?: string } = {}
): Promise<void> {
  if (userId) await afterResponse(c, 'closing chat sockets', () => closeSessionSockets(c.env, userId, which));
}

export async function destroySession(c: Context<AppContext>): Promise<void> {
  const sessionId = c.get('sessionId');
  if (sessionId) {
    await c.env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(sessionId).run();
    await endLiveSockets(c, c.get('user')?.id, { session: sessionId });
  }
  clearCookie(c);
}

/**
 * `keepsDevice`: the caller opens a new session for this device at once (a
 * password change), so this device's socket reconnects with the new cookie
 * while every other device's is closed for good.
 */
export async function destroyAllSessions(c: Context<AppContext>, userId: string, opts: { keepsDevice?: boolean } = {}): Promise<void> {
  await c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId).run();
  const own = opts.keepsDevice ? c.get('sessionId') : null;
  await endLiveSockets(c, userId, own ? { except: own } : {});
  if (own) await afterResponse(c, 'renewing a chat socket', () => renewSessionSockets(c.env, userId, own));
  clearCookie(c);
}
