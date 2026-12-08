/**
 * WHOSE SCREEN THIS IS (DECISIONS row 390). The cookie belongs to the browser,
 * the screen to one tab: when one person signs out and another signs in in a
 * second tab, this one goes on showing the first person's conversation, and
 * whatever is typed into it would be stored as the second person's.
 *
 *   • every write of the chats, the tickets and the complaints names the
 *     account the screen was drawn for, and the server refuses it when the
 *     session is another's, before anything is stored. That is the guard;
 *   • the tab where the account changed leaves a note the other tabs hear, so
 *     the old screen is usually gone before anybody types.
 *
 * Both end the same way: nothing is sent again, the page goes out of sight and
 * is loaded anew, as the account that is signed in now.
 */
import { api, type RequestOptions } from './api';
import { ACCOUNT_NOTE_KEY, tabOwner } from './assistOwner';

/** The server's own names (packages/contracts/src/chatLive.ts). */
export const ACCOUNT_HEADER = 'X-Chat-Account';
const ACCOUNT_CHANGED = 'ACCOUNT_CHANGED';

let leaving = false;
export function leaveAccount(): void {
  if (leaving) return;
  leaving = true;
  document.documentElement.style.visibility = 'hidden';
  // «Leave this page?» would be asked on a page that shows nothing.
  window.addEventListener('beforeunload', (e) => e.stopImmediatePropagation(), true);
  location.reload();
}

/** Call with what a write threw. */
export function noteRefusal(error: unknown): void {
  if ((error as { code?: unknown } | null)?.code === ACCOUNT_CHANGED) leaveAccount();
}

export const accountHeaders = (who: string | null): Record<string, string> => (who ? { [ACCOUNT_HEADER]: who } : {});

/** `api` for the writes of one account's screen. */
export function apiAs(who: () => string | null) {
  const named = (o?: RequestOptions): RequestOptions => ({ ...o, headers: { ...o?.headers, ...accountHeaders(who()) } });
  const heard = async <T>(job: Promise<T>): Promise<T> => {
    try {
      return await job;
    } catch (e) {
      noteRefusal(e);
      throw e;
    }
  };
  return {
    post: <T>(path: string, body?: unknown, o?: RequestOptions) => heard(api.post<T>(path, body, named(o))),
    put: <T>(path: string, body?: unknown, o?: RequestOptions) => heard(api.put<T>(path, body, named(o))),
    patch: <T>(path: string, body?: unknown, o?: RequestOptions) => heard(api.patch<T>(path, body, named(o))),
    delete: <T>(path: string, o?: RequestOptions) => heard(api.delete<T>(path, named(o))),
  };
}

/** For the account this tab was last told it belongs to (src/AuthContext.tsx). */
export const chatApi = apiAs(tabOwner);

/** `fetch` for an upload in parts (src/lib/uploadSession.ts). */
export const chatFetch = async (input: string, init?: RequestInit): Promise<Response> => {
  const res = await fetch(input, { ...init, headers: { ...(init?.headers as Record<string, string> | undefined), ...accountHeaders(tabOwner()) } });
  if (res.status === 409) noteRefusal(await res.clone().json().catch(() => null));
  return res;
};

/**
 * While a conversation is on the screen: hears the other tabs, and looks again
 * when the tab is, because a phone does not wake a sleeping one for a note.
 * A guest's screen holds nobody's conversation and stays.
 */
export function watchAccount(): () => void {
  const look = () => {
    let note: string | null = null;
    try {
      note = localStorage.getItem(ACCOUNT_NOTE_KEY);
    } catch {
      return; // storage refused: the server's answer is the guard
    }
    const tab = tabOwner();
    if (note !== null && tab && note !== tab) leaveAccount();
  };
  const onStorage = (e: StorageEvent) => {
    if (e.key === ACCOUNT_NOTE_KEY) look();
  };
  const onVisible = () => {
    if (!document.hidden) look();
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener('pageshow', onVisible);
  document.addEventListener('visibilitychange', onVisible);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener('pageshow', onVisible);
    document.removeEventListener('visibilitychange', onVisible);
  };
}
