/**
 * WHAT I WROTE AND THE SERVER HAS NOT CONFIRMED (DECISIONS row 390).
 *
 * A line is in the outbox from the tap until the server answers with the
 * stored line. It is on screen the whole time, and nothing but the writer's
 * own «delete» takes it away: a failed send used to remove the bubble and put
 * the words back in the box, over whatever was being typed next.
 *
 *   ONE NAME PER LINE. Every try carries the same `client_id`, so an answer
 *   lost on the way back (the server stored it, the phone never heard) becomes
 *   the same line on the next try, never a second one.
 *
 *   IN ORDER. A conversation's text leaves one line at a time, in the order it
 *   was written. Files have their own lane: they upload up to three at once
 *   and are posted in the order they were picked, so a photo on a slow network
 *   never holds the words after it.
 *
 *   IT TRIES AGAIN BY ITSELF when trying again can help: no connection, a time
 *   out, 408, 429, 5xx. At 1, 2, 4, 8, 16, then every 30 s, spread a little,
 *   and at once when the network or the live connection comes back. Without a
 *   connection it never gives up. A server that keeps failing is given up on
 *   after `MAX_TRIES`, and any other refusal at once: the bubble then says
 *   «not sent» and offers to try again or to delete it.
 *
 *   TEXT SURVIVES A RELOAD. Each line is its own localStorage entry under the
 *   account that wrote it, so two tabs never overwrite each other, and the
 *   same line sent from both is still one line. One found after a day waits
 *   for a tap: nobody expects yesterday's «are you there?» to leave on its
 *   own. Files are not kept; a browser does not hand them back.
 *
 * Everything outside (the request, the upload, storage, time) is passed in, so
 * the rules are tested without a browser: tests/chatOutbox.test.ts.
 */
import { wordless } from './chatCache';
import type { ChatLine, ReplyPreview } from './chatThread';

export type OutKind = 'text' | 'image' | 'video' | 'audio' | 'file';
export type OutState = 'queued' | 'uploading' | 'sending' | 'waiting' | 'failed';

export interface OutEntry {
  clientId: string;
  chatId: string;
  kind: OutKind;
  body: string;
  replyTo: ReplyPreview | null;
  createdAt: string;
  state: OutState;
  tries: number;
  /** 0 to 1, while a file is on its way up. */
  progress: number;
  /** Why it was given up on; the bubble says it in the reader's words. */
  error?: unknown;
  file?: File;
  /** The file on this device, drawn until the stored one has loaded. */
  localUrl?: string;
  fileKey?: string;
  fileUrl?: string;
  media?: { w: number; h: number } | null;
}

export interface SendRequest {
  chatId: string;
  clientId: string;
  kind: OutKind;
  body: string;
  replyTo: string | null;
  fileKey?: string;
  media?: { w: number; h: number } | null;
  /** 1 for the first try. */
  attempt: number;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

export interface OutboxDeps {
  send: (r: SendRequest) => Promise<{ id: string; message?: ChatLine | null }>;
  upload: (
    file: File,
    chatId: string,
    opts: { onProgress: (share: number) => void; signal: AbortSignal }
  ) => Promise<{ key: string; url: string; width?: number | null; height?: number | null }>;
  storage: () => StorageLike | null;
  now?: () => number;
  random?: () => number;
  objectUrl?: { create: (f: File) => string; revoke: (url: string) => void };
}

export const MAX_TRIES = 6;
export const MAX_UPLOADS = 3;
/** A stored line older than this comes back as «not sent» and waits for a tap. */
export const STALE_MS = 24 * 3600_000;
export const OUT_PREFIX = 'levonis.chat.out.';

const LADDER = [1, 2, 4, 8, 16, 30];
export function retryMs(tries: number, random = Math.random()): number {
  return Math.round(LADDER[Math.min(LADDER.length, Math.max(1, tries)) - 1] * 1000 * (0.8 + 0.4 * random));
}

/** `forever`: nothing reached the server. `some`: it answered, and may do better. `never`: it said no. */
export function retryPolicy(error: unknown): 'forever' | 'some' | 'never' {
  const e = error as { status?: unknown } | null;
  const status = typeof e?.status === 'number' ? e.status : -1;
  // A cancelled request counts too: the writer's own cancel has already taken the line out of here.
  if (status === 0) return 'forever';
  return status === 408 || status === 429 || status >= 500 ? 'some' : 'never';
}

const EMPTY: OutEntry[] = [];
type Sent = (chatId: string, line: ChatLine, entry: OutEntry) => void;

export class Outbox {
  private uid: string | null = null;
  private entries: OutEntry[] = [];
  private views = new Map<string, OutEntry[]>();
  private watchers = new Set<() => void>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private aborts = new Map<string, AbortController>();
  private sentListeners = new Set<Sent>();

  constructor(private readonly deps: OutboxDeps) {}

  private now = () => (this.deps.now ?? Date.now)();

  subscribe = (fn: () => void): (() => void) => {
    this.watchers.add(fn);
    return () => this.watchers.delete(fn);
  };

  /** Hears every confirmed line in the same turn its entry leaves, so the bubble is never drawn twice or not at all. */
  onSent(fn: Sent): () => void {
    this.sentListeners.add(fn);
    return () => this.sentListeners.delete(fn);
  }

  /** The conversation's unconfirmed lines, oldest first. The same array until one of them changes. */
  of = (chatId: string): OutEntry[] => {
    let view = this.views.get(chatId);
    if (!view) {
      const found = this.entries.filter((e) => e.chatId === chatId);
      this.views.set(chatId, (view = found.length ? found : EMPTY));
    }
    return view;
  };

  private changed(chatId?: string): void {
    if (chatId) this.views.delete(chatId);
    else this.views.clear();
    for (const w of [...this.watchers]) w();
  }

  // ---------------------------------------------------------------- whose

  /** The signed-in account. Another one finds an empty outbox; its own unsent text comes back from storage. */
  setUser(uid: string | null): void {
    if (uid === this.uid) return;
    for (const e of this.entries) this.drop(e);
    this.entries = [];
    this.uid = uid;
    if (uid) this.restore(uid);
    this.changed();
    for (const chatId of new Set(this.entries.map((e) => e.chatId))) this.pump(chatId);
  }

  private keyOf = (clientId: string) => `${OUT_PREFIX}${this.uid}.${clientId}`;

  private restore(uid: string): void {
    const storage = this.deps.storage();
    if (!storage) return;
    const prefix = `${OUT_PREFIX}${uid}.`;
    const found: OutEntry[] = [];
    const read = (key: string): Partial<OutEntry> | null => {
      try {
        return JSON.parse(storage.getItem(key) ?? 'null') as Partial<OutEntry> | null;
      } catch {
        return null; // one broken entry is no reason to lose the others
      }
    };
    try {
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (!key?.startsWith(prefix)) continue;
        const e = read(key);
        if (!e || typeof e.chatId !== 'string' || typeof e.body !== 'string' || typeof e.createdAt !== 'string') continue;
        const stale = !(this.now() - Date.parse(e.createdAt) < STALE_MS);
        found.push({
          clientId: key.slice(prefix.length), chatId: e.chatId, kind: 'text', body: e.body, replyTo: e.replyTo ?? null,
          createdAt: e.createdAt, state: stale || e.state === 'failed' ? 'failed' : 'queued', tries: 0, progress: 0,
        });
      }
    } catch {
      /* storage refused: what was read is kept */
    }
    this.entries = found.sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  }

  private persist(e: OutEntry): void {
    if (e.kind !== 'text' || !this.uid) return;
    try {
      this.deps.storage()?.setItem(
        this.keyOf(e.clientId),
        JSON.stringify({ chatId: e.chatId, body: e.body, replyTo: e.replyTo && wordless(e.replyTo), createdAt: e.createdAt, state: e.state === 'failed' ? 'failed' : 'queued' })
      );
    } catch {
      /* storage full or refused: the line still goes, it just does not survive a reload */
    }
  }

  private forget(e: OutEntry): void {
    try {
      this.deps.storage()?.removeItem(this.keyOf(e.clientId));
    } catch {
      /* nothing was kept */
    }
  }

  // ---------------------------------------------------------------- writing

  private add(e: Omit<OutEntry, 'state' | 'tries' | 'progress' | 'createdAt'>): OutEntry {
    // Two lines written in the same millisecond keep the order they were written in.
    const last = this.entries.reduce((t, x) => Math.max(t, Date.parse(x.createdAt)), 0);
    const entry: OutEntry = { ...e, state: 'queued', tries: 0, progress: 0, createdAt: new Date(Math.max(this.now(), last + 1)).toISOString() };
    this.entries = [...this.entries, entry];
    this.persist(entry);
    return entry;
  }

  text(chatId: string, clientId: string, body: string, replyTo: ReplyPreview | null = null): void {
    this.add({ clientId, chatId, kind: 'text', body, replyTo });
    this.changed(chatId);
    this.pump(chatId);
  }

  files(chatId: string, files: Array<{ clientId: string; file: File; kind: OutKind; media?: { w: number; h: number } | null }>, body = '', replyTo: ReplyPreview | null = null): void {
    files.forEach((f, i) => {
      // One caption, one quote: they belong to the first of the files that left together.
      this.add({ ...f, chatId, body: i === 0 ? body : '', replyTo: i === 0 ? replyTo : null, localUrl: this.deps.objectUrl?.create(f.file) });
    });
    this.changed(chatId);
    this.pump(chatId);
  }

  /** A file the resumable session has already stored: only its line is left to write. */
  stored(chatId: string, clientId: string, kind: OutKind, file: { key: string; url: string }, body = '', replyTo: ReplyPreview | null = null): void {
    this.add({ clientId, chatId, kind, body, replyTo, fileKey: file.key, fileUrl: file.url });
    this.changed(chatId);
    this.pump(chatId);
  }

  /** The writer asked again: it starts counting from the first try. */
  retry(clientId: string): void {
    const e = this.entries.find((x) => x.clientId === clientId);
    if (!e || (e.state !== 'failed' && e.state !== 'waiting')) return;
    this.patch(e, { state: 'queued', tries: 0, error: undefined });
    this.pump(e.chatId);
  }

  /** The writer took it back before it was sent; a running upload is cut. */
  remove(clientId: string): void {
    const e = this.entries.find((x) => x.clientId === clientId);
    if (!e || e.state === 'sending') return;
    this.forget(e);
    this.drop(e);
    this.entries = this.entries.filter((x) => x.clientId !== clientId);
    this.changed(e.chatId);
    this.pump(e.chatId);
  }

  /** The stored line was seen (the socket, a sync, another tab's send): nothing is left to do here. */
  confirm(chatId: string, lines: ChatLine[]): void {
    if (!this.of(chatId).length) return;
    const names = new Set(lines.map((l) => l.client_id).filter(Boolean));
    const done = this.entries.filter((e) => e.chatId === chatId && names.has(e.clientId));
    if (!done.length) return;
    for (const e of done) {
      this.forget(e);
      this.drop(e, true);
    }
    this.entries = this.entries.filter((e) => !done.includes(e));
    for (const e of done) for (const fn of [...this.sentListeners]) fn(chatId, lines.find((l) => l.client_id === e.clientId)!, e);
    this.changed(chatId);
    this.pump(chatId);
  }

  /** The conversation's lines changed: what waits here quotes them as they are now. */
  requote(chatId: string, now: (q: ReplyPreview) => ReplyPreview): void {
    for (const e of this.of(chatId)) {
      const replyTo = e.replyTo && now(e.replyTo);
      if (replyTo !== e.replyTo) this.patch(e, { replyTo });
    }
  }

  /** The way to the server is open again: what waits for its turn goes now. */
  kick = (): void => {
    const waiting = this.entries.filter((e) => e.state === 'waiting');
    for (const e of waiting) this.patch(e, { state: 'queued' });
    for (const chatId of new Set(this.entries.map((e) => e.chatId))) this.pump(chatId);
  };

  /** Another tab of the same account sent it or deleted it. */
  onStorage(key: string | null, value: string | null): void {
    if (!this.uid || !key?.startsWith(`${OUT_PREFIX}${this.uid}.`) || value !== null) return;
    const clientId = key.slice(`${OUT_PREFIX}${this.uid}.`.length);
    const e = this.entries.find((x) => x.clientId === clientId);
    if (!e || e.state === 'sending') return;
    this.drop(e);
    this.entries = this.entries.filter((x) => x !== e);
    this.changed(e.chatId);
    this.pump(e.chatId);
  }

  // ---------------------------------------------------------------- sending

  private drop(e: OutEntry, keepUrl = false): void {
    clearTimeout(this.timers.get(e.clientId));
    this.timers.delete(e.clientId);
    this.aborts.get(e.clientId)?.abort();
    this.aborts.delete(e.clientId);
    if (!keepUrl && e.localUrl) this.deps.objectUrl?.revoke(e.localUrl);
  }

  private patch(e: OutEntry, p: Partial<OutEntry>): OutEntry {
    const next = { ...e, ...p };
    this.entries = this.entries.map((x) => (x.clientId === e.clientId ? next : x));
    if (next.state !== 'waiting') {
      clearTimeout(this.timers.get(e.clientId));
      this.timers.delete(e.clientId);
    }
    if (p.state && (p.state === 'failed') !== (e.state === 'failed')) this.persist(next);
    this.changed(e.chatId);
    return next;
  }

  private live = (clientId: string, uid: string | null) => (uid === this.uid ? this.entries.find((e) => e.clientId === clientId) : undefined);

  private pump(chatId: string): void {
    for (const isText of [true, false]) {
      // The head of the lane: what was given up on steps aside, what waits for its turn holds it.
      const head = this.entries.find((e) => e.chatId === chatId && (e.kind === 'text') === isText && e.state !== 'failed');
      if (head && head.state === 'queued' && (isText || head.fileKey)) void this.post(head);
    }
    let room = MAX_UPLOADS - this.entries.filter((e) => e.state === 'uploading').length;
    for (const e of [...this.entries]) {
      if (room <= 0) break;
      if (!e.file || e.fileKey || e.state !== 'queued') continue;
      room -= 1;
      void this.upload(e);
    }
  }

  private async upload(entry: OutEntry): Promise<void> {
    const uid = this.uid;
    const abort = new AbortController();
    this.aborts.set(entry.clientId, abort);
    this.patch(entry, { state: 'uploading', progress: 0 });
    try {
      const up = await this.deps.upload(entry.file!, entry.chatId, {
        signal: abort.signal,
        onProgress: (share) => {
          const e = this.live(entry.clientId, uid);
          // A step of two percent is as much as a ring can show.
          if (e && e.state === 'uploading' && (share >= 1 || share - e.progress >= 0.02)) this.patch(e, { progress: share });
        },
      });
      const e = this.live(entry.clientId, uid);
      if (!e) return;
      this.aborts.delete(entry.clientId);
      this.patch(e, {
        state: 'queued', tries: 0, progress: 1, fileKey: up.key, fileUrl: up.url,
        media: up.width && up.height ? { w: up.width, h: up.height } : e.media,
      });
    } catch (error) {
      const e = this.live(entry.clientId, uid);
      if (e) this.failed(e, error);
    }
    this.pump(entry.chatId);
  }

  private async post(entry: OutEntry): Promise<void> {
    const uid = this.uid;
    this.patch(entry, { state: 'sending' });
    try {
      const res = await this.deps.send({
        chatId: entry.chatId, clientId: entry.clientId, kind: entry.kind, body: entry.body, replyTo: entry.replyTo?.id ?? null,
        fileKey: entry.fileKey, media: entry.media, attempt: entry.tries + 1,
      });
      const e = this.live(entry.clientId, uid);
      if (!e) return;
      const line: ChatLine = res.message
        ? { ...res.message, client_id: res.message.client_id || e.clientId }
        // A server from before this round answers the id alone.
        : {
            id: res.id, sender_id: uid ?? '', mine: true, kind: e.kind, body: e.body, fileUrl: e.fileUrl ?? null,
            created_at: e.createdAt, client_id: e.clientId, reply_to: e.replyTo, media: e.media ?? null,
          };
      this.forget(e);
      this.drop(e, true);
      this.entries = this.entries.filter((x) => x.clientId !== e.clientId);
      for (const fn of [...this.sentListeners]) fn(e.chatId, line, e);
      this.changed(e.chatId);
    } catch (error) {
      const e = this.live(entry.clientId, uid);
      if (e) this.failed(e, error);
    }
    this.pump(entry.chatId);
  }

  private failed(e: OutEntry, error: unknown): void {
    this.aborts.delete(e.clientId);
    const tries = e.tries + 1;
    const policy = retryPolicy(error);
    if (e.replyTo && (error as { code?: unknown } | null)?.code === 'REPLY_NOT_FOUND') {
      // What it answers was deleted meanwhile. The words still stand, so they go without the quote.
      this.persist(this.patch(e, { state: 'queued', replyTo: null }));
      return;
    }
    if (policy === 'never' || (policy === 'some' && tries >= MAX_TRIES)) {
      this.patch(e, { state: 'failed', tries, error });
      return;
    }
    this.patch(e, { state: 'waiting', tries, error });
    this.timers.set(
      e.clientId,
      setTimeout(() => {
        const now = this.entries.find((x) => x.clientId === e.clientId);
        if (now?.state !== 'waiting') return;
        this.patch(now, { state: 'queued' });
        this.pump(e.chatId);
      }, retryMs(tries, (this.deps.random ?? Math.random)()))
    );
  }
}
