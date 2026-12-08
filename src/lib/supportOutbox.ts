/**
 * WHAT IS ON ITS WAY TO A SUPPORT THREAD (DECISIONS row 390): the chat's own
 * outbox (./chatOutbox.ts — in order, retried by itself, kept over a reload,
 * never another account's) with a ticket's or a complaint's routes behind it.
 *
 * ONE LINE, ONCE. Every try of a line carries the same `client_id`, and the
 * server answers a repeat with the line it already stored (0260). So a POST
 * whose answer was lost is simply sent again, and it does not matter whether
 * this outbox repeated it or the browser did.
 */
import { api, ApiError, uploadFile } from './api';
import { tabOwner } from './assistOwner';
import { liveConnection } from './chatLive';
import { Outbox, type OutEntry, type SendRequest } from './chatOutbox';
import type { ChatLine } from './chatThread';

export interface SupportLine {
  id: string;
  body: string;
  is_staff: boolean;
  created_at: string;
  /** 'text' on every message written before migration 0107. */
  kind?: 'text' | 'image' | 'video' | 'audio';
  /** `/files/<key>`, composed by the server. Null for a typed message. */
  file_url?: string | null;
  /** The sender's own name for it, on the reader's own lines only. */
  client_id?: string | null;
}

export interface SupportPaths {
  read: string;
  write: string;
  purpose: 'support' | 'complaint';
  id: string;
}

/** The server's answer to a send: the stored line, and the state the thread moved to. */
export interface Reply {
  message?: SupportLine;
  [more: string]: unknown;
}

export type Side = 'own' | 'staff';

/** The outbox's name for a thread: which door, which side, which one. */
export const boxId = (side: Side, purpose: SupportPaths['purpose'], id: string): string => `${side}:${purpose}:${id}`;

export function pathsOf(box: string): SupportPaths & { staff: boolean } {
  const [side, purpose, ...rest] = box.split(':');
  const id = rest.join(':');
  const staff = side === 'staff';
  const base = purpose === 'complaint' ? `/api/marketplace/complaints/${id}` : staff ? `/api/support/admin/tickets/${id}` : `/api/support/tickets/${id}`;
  return { read: base, write: `${base}/messages`, purpose: purpose === 'complaint' ? 'complaint' : 'support', id, staff };
}

let owner: string | null = null;
/** A stored line with the server's whole answer to the send that made it. */
type Answered = ChatLine & { reply?: Reply & { message: SupportLine } };

async function send(r: SendRequest): Promise<{ id: string; message: ChatLine }> {
  const { write, staff } = pathsOf(r.chatId);
  // Signed out, or another account in this tab: the line waits for its own writer.
  const tab = tabOwner();
  if (tab !== null && tab !== owner) throw new ApiError(0, '', 'ABORTED');
  const line = r.fileKey ? { fileKey: r.fileKey, ...(r.body ? { body: r.body } : {}) } : { body: r.body };
  const reply = (await api.post<Reply>(write, { ...line, client_id: r.clientId }, r.attempt > 1 ? { mascot: 'silent' } : undefined)) ?? {};
  const m: SupportLine = {
    // A Worker that predates the row-returning answer still ACCEPTED the line.
    ...(reply.message ?? {
      id: r.clientId,
      body: r.body,
      is_staff: staff,
      created_at: new Date().toISOString(),
      kind: r.kind === 'file' ? 'image' : r.kind,
      file_url: r.fileKey ? `/files/${r.fileKey}` : null,
    }),
    client_id: r.clientId,
  };
  const message: Answered = { id: m.id, sender_id: '', mine: true, kind: m.kind ?? 'text', body: m.body, fileUrl: m.file_url ?? null, created_at: m.created_at, client_id: r.clientId, reply: { ...reply, message: m } };
  return { id: m.id, message };
}

/** The chat's storage under this outbox's own name, so neither restores the other's lines. */
const CHAT = 'levonis.chat.';
const SUPPORT = 'levonis.support.';
const toOurs = (k: string) => (k.startsWith(CHAT) ? SUPPORT + k.slice(CHAT.length) : k);
function storage() {
  try {
    const s = localStorage;
    return {
      get length() {
        return s.length;
      },
      key: (i: number) => {
        const k = s.key(i);
        return k?.startsWith(SUPPORT) ? CHAT + k.slice(SUPPORT.length) : null;
      },
      getItem: (k: string) => s.getItem(toOurs(k)),
      setItem: (k: string, v: string) => s.setItem(toOurs(k), v),
      removeItem: (k: string) => s.removeItem(toOurs(k)),
    };
  } catch {
    return null;
  }
}

export const supportOut = new Outbox({
  send,
  upload: async (file, box) => {
    const { purpose, id } = pathsOf(box);
    return uploadFile(file, purpose, id);
  },
  storage,
  objectUrl: { create: (f) => URL.createObjectURL(f), revoke: (u) => URL.revokeObjectURL(u) },
});

let started = false;
export function adoptSupportUser(uid: string): void {
  owner = uid;
  if (!started) {
    started = true;
    window.addEventListener('online', supportOut.kick);
    window.addEventListener('storage', (e) => supportOut.onStorage(e.key?.startsWith(SUPPORT) ? CHAT + e.key.slice(SUPPORT.length) : null, e.newValue));
    for (const channel of ['me', 'desk'] as const) {
      const live = liveConnection(channel);
      live.watch(() => {
        if (live.getStatus() === 'live') supportOut.kick();
      });
    }
  }
  supportOut.setUser(uid);
}

const letGo = (e: OutEntry) => {
  // The server's picture takes over; the local one goes once that has had time to load.
  if (e.localUrl) setTimeout(() => URL.revokeObjectURL(e.localUrl!), 30_000);
};

/** Every stored line of one thread, with the server's whole answer. */
export function onStored(box: string, fn: (reply: Reply & { message: SupportLine }) => void): () => void {
  return supportOut.onSent((chatId, line: Answered, entry) => {
    if (chatId !== box) return;
    letGo(entry);
    if (line.reply) fn(line.reply);
  });
}

/**
 * A read of the thread brought these. The news of my own line can arrive
 * before the answer to its POST does; whatever of mine is among them has
 * arrived, and its waiting copy goes in the same turn.
 */
export function settleFrom(box: string, stored: readonly SupportLine[]): void {
  supportOut.confirm(
    box,
    stored.flatMap((m) => (m.client_id ? [{ id: m.id, client_id: m.client_id } as ChatLine] : []))
  );
}
