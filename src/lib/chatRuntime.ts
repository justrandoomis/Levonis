/**
 * THE TAB'S CHAT, WIRED TO THE REAL WORLD (DECISIONS row 390): one outbox and
 * the threads opened so far, for the signed-in account. The rules live in the
 * modules this puts together (chatOutbox, chatThreadStore, chatCache); here
 * are only the request, the events that mean «try now», and the account.
 *
 * Imported by the lazy chat screens only, never by the entry.
 */
import { api } from './api';
import { liveConnection } from './chatLive';
import { MAX_THREADS, readThread } from './chatCache';
import { Outbox } from './chatOutbox';
import { ThreadStore, type ThreadApi } from './chatThreadStore';
import { apiAs } from './chatAccount';
import { quoteNow, type ChatLine } from './chatThread';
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
  get: (path) => api.get(path, { mascot: 'silent' }),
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
