/**
 * THE TAB'S CHAT, WIRED TO THE REAL WORLD (DECISIONS row 390): one outbox and
 * the threads opened so far, for the signed-in account. The rules live in the
 * modules this puts together (chatOutbox, chatThreadStore, chatCache); here
 * are only the request, the events that mean «try now», and the account.
 *
 * Imported by the lazy chat screens only, never by the entry.
 */
import { api, ApiError } from './api';
import { liveConnection } from './chatLive';
import type { ChatLiveEvent } from '../../packages/contracts/src/chatLive';
import { applyListEvent, type ChatListRow } from './chatList';
import { MAX_THREADS, dropThread, readList, readThread, writeList, writeThread } from './chatCache';
import { Outbox } from './chatOutbox';
import { ThreadStore, type ThreadApi } from './chatThreadStore';
import { apiAs, askAccount } from './chatAccount';
import { quoteNow, writtenFor, type ChatLine } from './chatThread';
import { holdForOwner, uploadChatFile } from './chatUpload';
import { SendNames } from './sendNames';

let owner: string | null = null;
const ownApi = apiAs(() => owner);

export const outbox = new Outbox({
  send: async (r) => {
    holdForOwner(owner);
    return ownApi.post<{ id: string; message?: ChatLine }>(
      `/api/chats/${encodeURIComponent(r.chatId)}/messages`,
      {
        kind: r.kind,
        client_id: r.clientId,
        ...(r.body ? { body: r.body } : {}),
        ...(r.replyTo ? { reply_to: r.replyTo } : {}),
        ...(r.fileKey ? { fileKey: r.fileKey } : {}),
        ...(r.media ? { media_w: r.media.w, media_h: r.media.h } : {}),
      },
      // The character reacts to a person's tap, not to each quiet retry after it.
      { timeoutMs: 15_000, ...(r.attempt > 1 ? { mascot: 'silent' as const } : {}) }
    );
  },
  upload: (file, chatId, opts) => uploadChatFile(file, chatId, { ...opts, owner }),
  storage: () => {
    try {
      return localStorage;
    } catch {
      return null;
    }
  },
  objectUrl: { create: (f) => URL.createObjectURL(f), revoke: (u) => URL.revokeObjectURL(u) },
});

const threadApi: ThreadApi = {
  get: async <T>(path: string) => {
    const answer = await api.get<T>(path, { mascot: 'silent' });
    const lines = (answer as { messages?: ChatLine[] } | null)?.messages ?? [];
    // Another account's view of this thread: not for this screen, nor for its stored copy.
    if (!writtenFor(lines, owner) && (await askAccount()) !== 'same') throw new ApiError(0, '', 'ABORTED');
    return answer;
  },
  send: (method, path, body) =>
    method === 'POST' ? ownApi.post(path, body, { mascot: 'silent' })
    : method === 'PATCH' ? ownApi.patch(path, body, { mascot: 'silent' })
    : method === 'PUT' ? ownApi.put(path, body, { mascot: 'silent' })
    : ownApi.delete(path, { mascot: 'silent' }),
};

/**
 * THE PICTURE I SENT, FROM THIS DEVICE, keyed by the line's own name: the
 * stored copy would be downloaded only to replace the same picture, with a
 * flash between the two. The newest forty; the rest are given back.
 */
const previews = new Map<string, string>();
export const localPreview = (m: { client_id?: string | null }): string | undefined => (m.client_id ? previews.get(m.client_id) : undefined);

/** Cards and links: a repeated tap after a lost answer is the same send, for ten minutes. After that it is meant. */
export const cardNames = new SendNames(10 * 60_000);

let started = false;
const threads = new Map<string, ThreadStore>();

export function adoptChatUser(uid: string | null): void {
  if (!started) {
    started = true;
    window.addEventListener('online', outbox.kick);
    window.addEventListener('storage', (e) => outbox.onStorage(e.key, e.newValue));
    const live = liveConnection('me');
    live.watch(() => {
      if (live.getStatus() === 'live') outbox.kick();
    });
    outbox.onSent((chatId, line, entry) => {
      if (entry.localUrl) {
        previews.set(entry.clientId, entry.localUrl);
        for (const [name, url] of previews) {
          if (previews.size <= 40) break;
          previews.delete(name);
          URL.revokeObjectURL(url);
        }
      }
      threads.get(chatId)?.apply(line);
    });
  }
  if (uid === owner) return;
  owner = uid;
  threads.clear();
  for (const url of previews.values()) URL.revokeObjectURL(url);
  previews.clear();
  cardNames.clear();
  outbox.setUser(uid);
}

// Update a previously opened thread even when the list or another chat is
// on screen. Do not open sockets, fetch other threads or advance read marks.
export function refreshChatCopies(uid: string, e: ChatLiveEvent) {
  if (e.type !== 'change' || !e.message || owner !== uid) return;
  const line = e.message as ChatLine;
  if ((!line.deleted && !line.edited) || !writtenFor([line], uid)) return;
  const list = readList<ChatListRow>(uid);
  if (list) {
    const next = applyListEvent(list, e);
    if (next.rows !== list) writeList(uid, next.rows);
  }
  const t = threads.get(e.chat_id);
  if (t?.watched) return;
  if (t?.get().fresh) {
    t.onEvent(e, uid);
    const updated = t.snapshot();
    if (updated) {
      writeThread(uid, e.chat_id, updated);
      return;
    }
  }
  threads.delete(e.chat_id);
  dropThread(uid, e.chat_id);
}

export function threadOf(uid: string, chatId: string): ThreadStore {
  adoptChatUser(uid);
  let t = threads.get(chatId);
  if (t) {
    threads.delete(chatId); // the most recently used goes to the end
  } else {
    t = new ThreadStore(chatId, threadApi, readThread(uid, chatId));
    t.onLines = (lines) => {
      outbox.confirm(chatId, lines);
      outbox.requote(chatId, (q) => quoteNow(q, lines));
    };
    outbox.requote(chatId, (q) => quoteNow(q, t!.get().lines));
  }
  threads.set(chatId, t);
  for (const [id, old] of threads) {
    if (threads.size <= MAX_THREADS) break;
    if (old !== t && !old.watched) threads.delete(id);
  }
  return t;
}
