/**
 * THE CHAT'S LIVE WIRE — what travels from the server to an open chat screen
 * (DECISIONS row 390; the owner approved the Durable Object on 2026-12-08).
 *
 * One socket per signed-in tab, `GET /api/chats/live`: everything that happens
 * in any conversation the account is part of. Staff on the support desk open
 * `GET /api/admin/chats/live` as well. The socket only CARRIES news: every
 * write is still an ordinary POST with its own checks, the database is still
 * the truth, and a screen that missed something asks `/sync`. So losing an
 * event is never losing a message, and a site with no socket still works.
 */

/** Seen on the wire; a screen ignores a `type` it does not know. */
export type ChatLiveEvent =
  /** The first frame after a connection: everything before it may have been missed, so re-sync. */
  | { type: 'hello'; at: string }
  /** A line was written. `message` is the reader's own view of it (`mine`…), or null when its
   *  card must be read with its current state: then ask `/sync`. */
  | { type: 'message'; chat_id: string; message_id: string; message: unknown | null; at: string }
  /** A line already on screen changed: edited, unsent, its reactions, or the line it quotes was edited or
   *  unsent. `message` null: ask `/sync`. */
  | { type: 'change'; chat_id: string; message_id: string; message: unknown | null; at: string }
  /** `user_id` has read everything up to `read_at`. On the desk channel it is «seen» only when `user_id` is the
   *  order's customer; a colleague's read only clears the team's unread count. */
  | { type: 'read'; chat_id: string; user_id: string; read_at: string; at: string }
  /** `typing:false` clears it at once; `typing:true` expires after `ttl_ms` with no further news. */
  | { type: 'typing'; chat_id: string; typing: boolean; ttl_ms: number; at: string }
  /** A support ticket or complaint thread has news: re-read that thread. Never its text. */
  | { type: 'ticket'; kind: 'ticket' | 'complaint'; id: string; at: string };

/** Sent as text every `CHAT_PING_MS`; the Durable Object answers without waking up. */
export const CHAT_PING = 'ping';
export const CHAT_PONG = 'pong';
export const CHAT_PING_MS = 25_000;

/** A socket older than this is closed before the next event: the client reconnects, which checks the session again. */
export const CHAT_SOCKET_MAX_AGE_MS = 30 * 60_000;

/** The session ended (sign-out, password change, suspension). The client does not reconnect. */
export const CHAT_CLOSE_SIGNED_OUT = 4401;
/** The socket reached its age limit: reconnect at once. */
export const CHAT_CLOSE_RENEW = 4408;

/** The reactions a line can carry; one per person per line, a second tap takes it back. */
export const CHAT_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'] as const;
export type ChatReaction = (typeof CHAT_REACTIONS)[number];

/** How long after sending a line its writer may still change it. */
export const CHAT_EDIT_WINDOW_MS = 60_000;
/** How long after sending a line its writer may still unsend it for both sides. */
export const CHAT_UNSEND_WINDOW_MS = CHAT_EDIT_WINDOW_MS;

/** Request header: the id of the user the SCREEN was drawn for. A writing door answers 409 `CHAT_ACCOUNT_CHANGED` when the
 *  session is another account's (a sign-in in another tab). It only refuses; it is never an identity. */
export const CHAT_ACCOUNT_HEADER = 'X-Chat-Account';
export const CHAT_ACCOUNT_CHANGED = 'ACCOUNT_CHANGED';
