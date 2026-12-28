/**
 * WHOSE SUPPORT CONVERSATION THIS TAB HOLDS, and its one-use camera attachment.
 *
 * The auth layer (src/AuthContext.tsx) calls `adoptAssistOwner` on every
 * identity change through a dynamic import, so this module is a chunk of its
 * own, outside the entry: it imports nothing and holds only the owner stamp, the drop
 * and a transient reference to a photo. The conversation itself (load and save) stays in
 * src/lib/assistSession.ts, which only the lazy Support page imports.
 * tests/bundleBudget.test.ts measures the entry.
 */
/** The server context and the rest of the conversation (src/lib/assistSession.ts reads and writes them). */
export const ASSIST_CONTEXT_KEY = 'levonis.assist.v1';
export const ASSIST_STATE_KEY = 'levonis.assist.state.v1';
/** The signed-in id the conversation was held for, or '' for a guest. */
const OWNER_KEY = 'levonis.assist.owner.v1';
/** Who is signed in on this device, or an empty string: the note other tabs hear (src/lib/chatAccount.ts). */
export const ACCOUNT_NOTE_KEY = 'levonis.account.v1';
/** This tab left an old screen and is loading anew (src/lib/chatAccount.ts). */
export const ACCOUNT_LEFT_KEY = 'levonis.account.left.v1';
/** Dispatched on `window` when the stored conversation was dropped, so an open Support page resets too. */
export const ASSIST_CLEARED_EVENT = 'levonis:assist-cleared';

/** Drops the transcript, the draft, the attachment keys and the context, for this tab. */
export function clearAssistSession(): void {
  if (pending) clearTimeout(pending.expires);
  pending = null;
  try {
    sessionStorage.removeItem(ASSIST_CONTEXT_KEY);
    sessionStorage.removeItem(ASSIST_STATE_KEY);
  } catch {
    // Storage refused: nothing was kept to drop.
  }
  try {
    window.dispatchEvent(new Event(ASSIST_CLEARED_EVENT));
  } catch {
    // No window (a test or a worker): there is no page to reset.
  }
}

/**
 * THE CHAT SCREENS' COPIES FOLLOW THE SAME RULE (src/lib/chatCache.ts and
 * chatOutbox.ts, every key with the id of its account). Threads this
 * tab cached for anyone but the account now signed in go at once, so a
 * sign-out leaves none.
 * Unsent words (drafts, lines on their way) are kept while nobody is signed
 * in, because a session that merely expired must not cost the customer what
 * they wrote, and go when a different account signs in on the device. At that
 * moment and not at every load after it: a line refused on an old screen
 * (src/lib/chatAccount.ts) is kept for its writer.
 */
function dropOthersChat(next: string, changed: boolean): void {
  const sweep = (store: Storage, prefix: RegExp) => {
    for (let i = store.length - 1; i >= 0; i--) {
      const key = store.key(i) ?? '';
      const rest = key.replace(prefix, '');
      if (rest !== key && !(next && rest.startsWith(`${next}.`))) store.removeItem(key);
    }
  };
  try {
    sweep(sessionStorage, /^levonis\.chat\.v1\./);
    if (next && changed) sweep(localStorage, /^levonis\.(?:chat|support)\.(?:out|draft)\./);
  } catch {
    // Storage refused: nothing was kept for anyone.
  }
}

/**
 * A SIGNED-IN CONVERSATION NEVER PASSES TO ANOTHER IDENTITY.
 *
 * Signing out navigates inside the app, without a reload, and the storage of
 * this tab kept the transcript (order ids, order status, the masked device
 * names, the lines the customer typed), the ticket draft with its device,
 * the attachment keys and the server context: the next account, or a guest,
 * opening /support in the same tab got all of it back. So when the identity
 * changes AWAY from the signed-in user the conversation was held for (sign
 * out, another account, a session that expired before a reload), everything
 * is dropped. A guest who signs in keeps the conversation they started: that
 * is the trip to the sign-in page the draft is kept for. Stored state with no
 * owner on record (kept before this stamp existed) is not trusted either.
 */
export function adoptAssistOwner(userId: string | null): void {
  const next = userId ?? '';
  let changed = true;
  try {
    changed = localStorage.getItem(ACCOUNT_NOTE_KEY) !== next;
    localStorage.setItem(ACCOUNT_NOTE_KEY, next);
    // The sign-in may have been where this storage is not seen (a store subdomain): then this load is the first to note it.
    if (sessionStorage.getItem(ACCOUNT_LEFT_KEY)) changed = false;
    sessionStorage.removeItem(ACCOUNT_LEFT_KEY);
  } catch {
    // Storage refused: the other tabs learn it from the server.
  }
  dropOthersChat(next, changed);
  let stored: string | null = null;
  let held = false;
  try {
    stored = sessionStorage.getItem(OWNER_KEY);
    held = sessionStorage.getItem(ASSIST_CONTEXT_KEY) !== null || sessionStorage.getItem(ASSIST_STATE_KEY) !== null;
  } catch {
    return;
  }
  const leaving = stored === null ? held : stored !== '' && stored !== next;
  if (leaving) clearAssistSession();
  try {
    sessionStorage.setItem(OWNER_KEY, next);
  } catch {
    // Storage refused: nothing is kept for anyone.
  }
}

/**
 * Who this tab is signed in as, as the auth layer last said: '' for a guest,
 * null when nobody has said yet. A send that is waiting for the network asks
 * before it leaves, so the words of one account never go out under the
 * cookie of another (src/lib/supportOutbox.ts).
 */
export function tabOwner(): string | null {
  try {
    return sessionStorage.getItem(OWNER_KEY);
  } catch {
    return null;
  }
}

/**
 * A capture may be large and private. Route state holds only a one-use reference,
 * never a File, data URL or private upload key in browser history.
 */
let pending: { id: string; file: File; owner: string; expires: ReturnType<typeof setTimeout> } | null = null;

export function stageAssistPhoto(file: File, owner: string): string {
  const id = crypto.randomUUID();
  if (pending) clearTimeout(pending.expires);
  const expires = setTimeout(() => {
    if (pending?.id === id) pending = null;
  }, 60_000);
  pending = { id, file, owner, expires };
  return id;
}

export function takeAssistPhoto(id: unknown, owner: string): File | null {
  if (!pending || pending.id !== id) return null;
  const capture = pending;
  clearTimeout(capture.expires);
  pending = null;
  return capture.owner === owner ? capture.file : null;
}
