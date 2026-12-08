/**
 * WHAT IS ON ITS WAY TO A SUPPORT THREAD (DECISIONS row 390): the chat's own
 * outbox (./chatOutbox.ts — in order, retried by itself, kept over a reload,
 * never another account's) with a ticket's or a complaint's routes behind it.
 *
 * ONE LINE, ONCE. Those routes take no `client_id`, so a POST whose answer was
 * lost cannot simply be repeated: it may have been stored. Before any try that
 * may be a second one, the thread is read again, and a line of this side with
 * the same words (or the same file), newer than the newest line known when it
 * was written, IS that line. Only when there is none does it leave again. Both
 * facts this needs are in the line's own name, so they survive a reload:
 * `<when written>~<newest line then>~<a number>`.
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

let counter = 0;
export const lineName = (newestKnown: string, now = Date.now()): string => `${now}~${newestKnown}~${(counter += 1)}${Math.random().toString(36).slice(2, 6)}`;

/** A first try leaves within this of being written. Later than that, it may be a second one. */
const FIRST_TRY_MS = 1_500;
export function maySecond(r: Pick<SendRequest, 'clientId' | 'attempt' | 'fileKey'>, tried: ReadonlySet<string>, now = Date.now()): boolean {
  if (r.attempt > 1 || tried.has(r.clientId)) return true;
  // A file's key is new with every upload, and a file does not outlive the page.
  return !r.fileKey && now - Number(r.clientId.split('~')[0]) > FIRST_TRY_MS;
}

/** The stored line this one became, if it was stored after all. `taken`: lines that others already became. */
export function findStored(
  r: Pick<SendRequest, 'clientId' | 'body' | 'fileKey'>,
  stored: readonly SupportLine[],
  staff: boolean,
  taken: ReadonlySet<string>
): SupportLine | null {
  const after = r.clientId.split('~')[1] ?? '';
  return (
    stored.find((m) => {
      if (m.is_staff !== staff || taken.has(m.id)) return false;
      if (r.fileKey) return m.file_url === `/files/${r.fileKey}`;
      return (m.kind ?? 'text') === 'text' && m.created_at > after && m.body === r.body;
    }) ?? null
  );
}

let owner: string | null = null;
const tried = new Set<string>();
const taken = new Set<string>();
const answers = new Map<string, Reply & { message: SupportLine }>();
/** A stored line's id → the name its bubble already had: it neither remounts nor animates twice. */
export const bubbleKeys = new Map<string, string>();

const became = (clientId: string, m: SupportLine) => {
  taken.add(m.id);
  bubbleKeys.set(m.id, clientId);
};

async function send(r: SendRequest): Promise<{ id: string; message: ChatLine }> {
  const { read, write, staff } = pathsOf(r.chatId);
  // Signed out, or another account in this tab: the line waits for its own writer.
  const tab = tabOwner();
  if (tab !== null && tab !== owner) throw new ApiError(0, '', 'ABORTED');
  let reply: Reply | null = null;
  if (maySecond(r, tried)) {
    // `headers` opts out of sharing a GET that may have left before the first try did.
    const d = await api.get<{ messages?: SupportLine[] }>(read, { mascot: 'silent', headers: {} });
    const hit = findStored(r, d.messages ?? [], staff, taken);
    if (hit) reply = { message: hit };
  }
  tried.add(r.clientId);
  reply ??= (await api.post<Reply>(write, r.fileKey ? { fileKey: r.fileKey, ...(r.body ? { body: r.body } : {}) } : { body: r.body }, r.attempt > 1 ? { mascot: 'silent' } : undefined)) ?? {};
  // A Worker that predates the row-returning answer still ACCEPTED the line.
  const m: SupportLine = reply.message ?? {
    id: r.clientId,
    body: r.body,
    is_staff: staff,
    created_at: new Date().toISOString(),
    kind: r.kind === 'file' ? 'image' : r.kind,
    file_url: r.fileKey ? `/files/${r.fileKey}` : null,
  };
  became(r.clientId, m);
  answers.set(r.clientId, { ...reply, message: m });
  return { id: m.id, message: { id: m.id, sender_id: '', mine: true, kind: m.kind ?? 'text', body: m.body, fileUrl: m.file_url ?? null, created_at: m.created_at } };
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
  return supportOut.onSent((chatId, _line, entry) => {
    if (chatId !== box) return;
    const reply = answers.get(entry.clientId);
    answers.delete(entry.clientId);
    letGo(entry);
    if (reply) fn(reply);
  });
}

/**
 * A read of the thread brought these. The news of my own line can arrive
 * before the answer to its POST does; whatever of mine is among them has
 * arrived, and its waiting copy goes in the same turn.
 */
export function settleFrom(box: string, stored: readonly SupportLine[]): void {
  const { staff } = pathsOf(box);
  const done = supportOut.of(box).flatMap((e) => {
    const hit = tried.has(e.clientId) ? findStored(e, stored, staff, taken) : null;
    if (!hit) return [];
    became(e.clientId, hit);
    return [{ id: hit.id, client_id: e.clientId } as ChatLine];
  });
  if (done.length) supportOut.confirm(box, done);
}
