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
 *     the old screen is usually gone before anybody types;
 *   • reads are not refused, so the screen asks who is signed in when its live
 *     connection opens or ends and after it has read, and a thread's answer
 *     written for somebody else is never taken in (`writtenFor`, src/lib/chatThread.ts).
 *
 * All end the same way: nothing is sent again, the page goes out of sight and
 * is loaded anew, as the account that is signed in now. What was typed stays
 * on the device under its writer's id.
 */
import { useContext, useEffect, useLayoutEffect, useRef } from 'react';
import { CHAT_ACCOUNT_CHANGED, CHAT_ACCOUNT_HEADER } from '../../packages/contracts/src/chatLive';
import { AuthContext } from '../AuthContext';
import { api, type RequestOptions } from './api';
import { ACCOUNT_LEFT_KEY, ACCOUNT_NOTE_KEY, tabOwner } from './assistOwner';

let leaving = false;
export function leaveAccount(): void {
  if (leaving) return;
  leaving = true;
  try {
    sessionStorage.setItem(ACCOUNT_LEFT_KEY, '1');
  } catch {
    // Storage refused: nothing typed was kept either.
  }
  document.documentElement.style.visibility = 'hidden';
  // «Leave this page?» would be asked on a page that shows nothing.
  window.addEventListener('beforeunload', (e) => e.stopImmediatePropagation(), true);
  location.reload();
}

/** Call with what a write threw. */
export function noteRefusal(error: unknown): void {
  if ((error as { code?: unknown } | null)?.code === CHAT_ACCOUNT_CHANGED) leaveAccount();
}

export const accountHeaders = (who: string | null): Record<string, string> => (who ? { [CHAT_ACCOUNT_HEADER]: who } : {});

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

/** The account the conversation on the screen was mounted for, and how many parts of the screen say so. */
let drawn: string | null = null;
let parts = 0;
/** With no conversation on the screen (a button that opens one): the account this tab was last told it has. */
export const screenOwner = (): string | null => drawn ?? tabOwner();

export const chatApi = apiAs(screenOwner);

/** `fetch` for an upload in parts (src/lib/uploadSession.ts). */
export const chatFetch = async (input: string, init?: RequestInit): Promise<Response> => {
  const res = await fetch(input, { ...init, headers: { ...(init?.headers as Record<string, string> | undefined), ...accountHeaders(screenOwner()) } });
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
    const mine = screenOwner();
    if (note !== null && mine && note !== mine) leaveAccount();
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

export const ASK_EVERY_MS = 10_000;
let askedAt = 0;
/**
 * Who the cookie belongs to now. `other`: the page is leaving. No session at
 * all is not `other`: every screen has its own words for a sign-in that ended.
 */
export async function askAccount(everyMs = 0): Promise<'same' | 'other' | 'unknown'> {
  const mine = screenOwner();
  if (!mine || Date.now() - askedAt < everyMs) return 'unknown';
  askedAt = Date.now();
  try {
    // `headers` keeps it out of the GETs api.ts shares: an answer from before the change would be no answer.
    const { user } = await api.get<{ user: { id: string } | null }>('/api/auth/me', { mascot: 'silent', headers: {} });
    if (!user) return 'unknown';
    if (user.id === mine) return 'same';
    leaveAccount();
    return 'other';
  } catch {
    return 'unknown';
  }
}

/** Every screen with a conversation, a ticket or a list of them. `live`: its connection, when it has one. */
export function useScreenAccount(live?: string): void {
  const id = useContext(AuthContext)?.user?.id ?? null;
  const first = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!id) return;
    // This tab itself was told of another account with the screen still up: what is on it and in its boxes is the first one's.
    if (first.current && first.current !== id) return leaveAccount();
    first.current = id;
    drawn = id;
    parts++;
    return () => {
      if (--parts === 0) drawn = null;
    };
  }, [id]);
  useEffect(watchAccount, []);
  useEffect(() => {
    // Opened: perhaps with another cookie. Ended: perhaps because the session was.
    if (id && (live === 'live' || live === 'down')) void askAccount(1_000); // several parts of one screen ask together
  }, [id, live]);
}
