/**
 * ONE OPEN CONVERSATION, OUTSIDE REACT (DECISIONS row 390).
 *
 * It holds what the server has said about the thread, whichever road it came
 * by (the newest page, an older page, `/sync`, the live socket, the answer to
 * a send), and gives the screen one immutable snapshot. It outlives the page,
 * so leaving a thread and coming back starts from it.
 *
 * THE SERVER'S ANSWER CAN BE OLDER THAN WHAT IS ON SCREEN. A `/sync` asked
 * before an edit can arrive after the edit's own event. Every change that did
 * not come from a read is stamped, and a read that started before the stamp
 * leaves that line alone; the next one brings whatever is then true.
 *
 * My own edit, unsend and reaction show at once and are taken back if the
 * server refuses. The read mark only ever moves forward.
 */
import type { ChatLiveEvent } from '../../packages/contracts/src/chatLive';
import type { ChatThreadInfo } from './chatCards';
import { before, foldLines, mergeNewestPage } from './chatPaging';
import type { CachedThread } from './chatCache';
import { MAX_LINES } from './chatCache';
import { trueQuotes, unsentLine, writtenFor, type ChatLine, type DividerAt, type LineReaction } from './chatThread';

/** Lines per page; the screen asks for the next older one long before its top is reached. */
export const PAGE_LINES = 40;
export const READ_DEBOUNCE_MS = 500;
/** A page read ahead of the opening is good this long; older, the opening asks again. */
const AHEAD_MS = 30_000;

interface ReadState {
  others_read_at: string | null;
}
interface HeadAnswer {
  messages: ChatLine[];
  older_cursor?: string | null;
  read_only?: boolean;
  read_state?: ReadState;
  cursor?: string;
  unread_before?: string | null;
}
interface SyncAnswer {
  messages: ChatLine[];
  read_state?: ReadState;
  typing?: { typing: boolean; remainingMs: number };
  cursor: string;
  reset?: boolean;
}

export interface ThreadApi {
  get: <T>(path: string) => Promise<T>;
  send: <T>(method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown) => Promise<T>;
}

/** `loading`: nothing to show yet. `ready`. `gone`: 403/404. `signedOut`: 401. `failed`: nothing to show and no answer. */
export type ThreadStatus = 'loading' | 'ready' | 'gone' | 'signedOut' | 'failed';

export interface ThreadState {
  status: ThreadStatus;
  lines: ChatLine[];
  /** The server has answered since the thread was opened; before that the lines are the remembered ones. */
  fresh: boolean;
  hasOlder: boolean;
  loadingOlder: boolean;
  olderFailed: boolean;
  othersReadAt: string | null;
  /** What this reader has had in view, as far as this tab knows. */
  readUpTo: string;
  divider: DividerAt | null;
  readOnly: boolean;
  info: ChatThreadInfo | null;
}

const statusOf = (e: unknown): number => {
  const s = (e as { status?: unknown } | null)?.status;
  return typeof s === 'number' ? s : -1;
};

/** Mine on or off, the count following; one reaction per person, so a new one replaces the old. */
export function withReaction(reactions: LineReaction[] | undefined, emoji: string | null): LineReaction[] {
  const rest = (reactions ?? [])
    .map((r) => (r.mine ? { ...r, count: r.count - 1, mine: false } : r))
    .filter((r) => r.count > 0);
  if (!emoji) return rest;
  return rest.some((r) => r.emoji === emoji)
    ? rest.map((r) => (r.emoji === emoji ? { ...r, count: r.count + 1, mine: true } : r))
    : [...rest, { emoji, count: 1, mine: true }];
}

const FIRST: ThreadState = {
  status: 'loading', lines: [], fresh: false, hasOlder: false, loadingOlder: false, olderFailed: false,
  othersReadAt: null, readUpTo: '', divider: null, readOnly: false, info: null,
};

export class ThreadStore {
  private state: ThreadState;
  private watchers = new Set<() => void>();
  private olderCursor: string | null = null;
  private pagedBack = false;
  private cursor = '';
  /** The lines from before the newest page have not been asked about since `cursor`. */
  private behind = false;
  /** Too much changed to be told line by line: the next page is the whole list. */
  private restart = false;
  private step = 0;
  private touched = new Map<string, number>();
  /** Lines the server has called unsent. That is final: what was on its way before it is corrected when it comes. */
  private gone = new Set<string>();
  private head: Promise<void> | null = null;
  private readTimer: ReturnType<typeof setTimeout> | undefined;
  private readSent = '';
  private ahead = false;
  private headAt = 0;
  private early: ChatLine[] = [];
  private syncing: Promise<void> | null = null;
  private syncAgain = false;
  onLines: ((lines: ChatLine[]) => void) | null = null;
  /** A line of the other side arrived while the thread was known (never the first answer's). */
  onArrival: ((lines: ChatLine[]) => void) | null = null;
  onTyping: ((typing: boolean, ms: number) => void) | null = null;

  constructor(
    readonly chatId: string,
    private readonly api: ThreadApi,
    cached: CachedThread | null = null
  ) {
    this.state = cached
      ? { ...FIRST, status: 'ready', lines: cached.lines, info: cached.info, othersReadAt: cached.othersReadAt, readOnly: cached.readOnly }
      : FIRST;
    this.cursor = cached?.cursor ?? '';
  }

  get = (): ThreadState => this.state;
  subscribe = (fn: () => void): (() => void) => {
    this.watchers.add(fn);
    return () => this.watchers.delete(fn);
  };
  get watched(): boolean {
    return this.watchers.size > 0;
  }

  private set(p: Partial<ThreadState>): void {
    const keys = Object.keys(p) as Array<keyof ThreadState>;
    if (keys.every((k) => this.state[k] === p[k])) return;
    const before = this.state.lines;
    this.state = { ...this.state, ...p };
    if (p.lines && p.lines !== before) this.onLines?.(p.lines);
    for (const w of [...this.watchers]) w();
  }

  private path = (rest = '') => `/api/chats/${encodeURIComponent(this.chatId)}${rest}`;

  // ---------------------------------------------------------------- opening

  /**
   * The screen opened the thread. The lines it left are drawn at once; the
   * divider and «what is new» are decided again by this opening's answer.
   */
  async open(): Promise<void> {
    // A read asked for on pointer-down is still on its way, or has only just landed: this opening takes it.
    const taken = this.ahead && (!!this.head || (this.state.fresh && Date.now() - this.headAt < AHEAD_MS));
    this.ahead = false;
    if (!taken) this.renew();
    if (!this.state.info || this.state.info.context?.type === 'request') void this.loadInfo();
    if (taken && !this.head) return this.sync();
    await this.loadHead();
    if (this.behind) await this.sync();
  }

  /**
   * Nothing was heard of the thread while it was closed, so what is kept of it
   * is the last lines only, and everything before the newest page is asked for
   * again: by `/sync` from where the last answer stood, and page by page.
   */
  private renew(): void {
    const { lines, hasOlder } = this.state;
    const cut = lines.length > MAX_LINES;
    this.olderCursor = null;
    this.pagedBack = false;
    this.set({
      lines: cut ? lines.slice(-MAX_LINES) : lines, hasOlder: cut || hasOlder,
      divider: null, fresh: false, status: lines.length ? 'ready' : 'loading',
    });
  }

  /** Ahead of the opening (pointer-down in the list, or a quiet moment). Never marks anything read. */
  prefetch(): void {
    if (this.watched || this.head || (this.ahead && Date.now() - this.headAt < AHEAD_MS)) return;
    this.ahead = true;
    this.renew();
    this.loadHead().catch(() => {});
    if (!this.state.info) void this.loadInfo();
  }

  async loadInfo(): Promise<void> {
    try {
      const r = await this.api.get<{ chat: ChatThreadInfo }>(this.path());
      this.set({ info: r.chat });
    } catch {
      /* the header says «chat» until the next opening */
    }
  }

  loadHead(): Promise<void> {
    this.head ??= this.readHead().finally(() => {
      this.head = null;
    });
    return this.head;
  }

  private async readHead(): Promise<void> {
    const started = this.step;
    let data: HeadAnswer;
    try {
      data = await this.api.get<HeadAnswer>(this.path(`/messages?peek=1&limit=${PAGE_LINES}`));
    } catch (e) {
      const s = statusOf(e);
      if (s === 403 || s === 404) this.set({ status: 'gone', lines: [] });
      else if (s === 401) this.set({ status: 'signedOut' });
      else if (this.state.status === 'loading') this.set({ status: 'failed' });
      throw e;
    }
    const page = this.unstale(data.messages ?? [], started);
    const first = !this.state.fresh;
    const known = this.state.lines;
    const merged = mergeNewestPage(known, page, !!data.older_cursor, this.restart || (first && !this.cursor) ? null : this.cursor || undefined);
    this.restart = false;
    if (!this.pagedBack || merged.reset) {
      this.olderCursor = data.older_cursor ?? null;
      if (merged.reset) this.pagedBack = false;
    }
    this.headAt = Date.now();
    // The page says nothing of the lines before it: while there are any, the next /sync starts where they were last true.
    this.behind = !!this.cursor && !!data.cursor && !!page.length && before(merged.messages[0], page[0]);
    if (!this.behind) this.cursor = data.cursor ?? this.cursor;
    const unread = data.unread_before;
    this.set({
      status: 'ready',
      fresh: true,
      lines: trueQuotes(merged.messages, page, this.gone),
      hasOlder: !!this.olderCursor,
      readOnly: !!data.read_only,
      othersReadAt: later(this.state.othersReadAt, data.read_state?.others_read_at),
      ...(first
        ? {
            // Staff reading a thread they are not part of have no «read up to here» in it.
            divider: unread === undefined || data.read_only ? null : { unreadBefore: unread, openedAt: data.cursor ?? new Date().toISOString() },
            // A server from before this round has just marked everything read.
            readUpTo: later(this.state.readUpTo, unread === undefined ? page[page.length - 1]?.created_at : unread) ?? '',
          }
        : {}),
    });
    if (!first) this.arrived(known, merged.messages);
    // Lines that came over the socket while this page was being read may be newer than it.
    const early = this.early;
    this.early = [];
    if (early.length) this.fold(early);
  }

  async loadOlder(): Promise<void> {
    if (this.state.loadingOlder) return;
    const from = this.olderCursor;
    if (!from) return;
    const started = this.step;
    this.set({ loadingOlder: true, olderFailed: false });
    try {
      const data = await this.api.get<HeadAnswer>(this.path(`/messages?peek=1&limit=${PAGE_LINES}&before=${encodeURIComponent(from)}`));
      if (this.olderCursor !== from) return; // the list restarted meanwhile
      this.pagedBack = true;
      this.olderCursor = data.older_cursor ?? null;
      const page = this.unstale(data.messages ?? [], started);
      this.set({ lines: trueQuotes(foldLines(this.state.lines, page, false), page, this.gone), hasOlder: !!this.olderCursor });
    } catch {
      this.set({ olderFailed: true });
    } finally {
      this.set({ loadingOlder: false });
    }
  }

  // ---------------------------------------------------------------- staying true

  /**
   * What happened since the last answer: the one reader behind `hello`, the
   * safety timer, polling without a socket, and an event that carries no line.
   * Never two at once; news during a read is followed by another.
   */
  sync = (): Promise<void> => {
    if (this.syncing) {
      this.syncAgain = true;
      return this.syncing;
    }
    const run = async () => {
      do {
        this.syncAgain = false;
        await this.readSync();
      } while (this.syncAgain);
    };
    this.syncing = run().finally(() => {
      this.syncing = null;
    });
    return this.syncing;
  };

  private async readSync(): Promise<void> {
    if (this.state.status === 'gone' || this.state.status === 'signedOut') return;
    if (!this.cursor || !this.state.fresh) return this.loadHead();
    const started = this.step;
    let data: SyncAnswer;
    try {
      data = await this.api.get<SyncAnswer>(this.path(`/sync?after=${encodeURIComponent(this.cursor)}`));
    } catch (e) {
      const s = statusOf(e);
      // «No access» must come from the thread itself: a server without this route answers 404 for every thread.
      if (s === 403 || s === 404) return this.loadHead();
      if (s === 401) this.set({ status: 'signedOut' });
      throw e;
    }
    if (data.reset) {
      this.restart = true;
      return this.loadHead();
    }
    this.behind = false;
    this.cursor = data.cursor || this.cursor;
    this.fold(this.unstale(data.messages ?? [], started), { othersReadAt: later(this.state.othersReadAt, data.read_state?.others_read_at) });
    if (data.typing) this.onTyping?.(data.typing.typing === true, data.typing.remainingMs);
  }

  onEvent(e: ChatLiveEvent, myId: string): void {
    if (!('chat_id' in e) || e.chat_id !== this.chatId) return;
    if (e.type === 'read') {
      if (e.user_id === myId) this.set({ readUpTo: later(this.state.readUpTo, e.read_at) ?? '' });
      else this.set({ othersReadAt: later(this.state.othersReadAt, e.read_at) });
      return;
    }
    if (e.type !== 'message' && e.type !== 'change') return;
    const line = e.message as ChatLine | null;
    if (!line || typeof line.id !== 'string' || !writtenFor([line], myId)) {
      // Its card has to be read with its state of now, or it is somebody else's view of it. During the first read: right after it.
      (this.state.fresh ? this.sync() : this.loadHead().then(this.sync)).catch(() => {});
      return;
    }
    if (!this.state.fresh) {
      this.early.push(line);
      return;
    }
    this.touch(line.id);
    this.fold([line]);
  }

  /** The answer to my own send, edit or reaction. */
  apply(line: ChatLine): void {
    this.show(this.final([line])[0]);
  }

  private show(line: ChatLine): void {
    this.touch(line.id);
    this.set({ lines: trueQuotes(foldLines(this.state.lines, [line], this.state.hasOlder), [line], this.gone) });
  }

  private final(lines: ChatLine[]): ChatLine[] {
    for (const m of lines) if (m.deleted) this.gone.add(m.id);
    return lines.map((m) => (this.gone.has(m.id) && !m.deleted ? unsentLine(m) : m));
  }

  private touch(id: string): void {
    this.touched.set(id, ++this.step);
    if (this.touched.size > 400) this.touched = new Map([...this.touched].slice(-200));
  }

  private unstale(lines: ChatLine[], started: number): ChatLine[] {
    const have = new Set(this.state.lines.map((m) => m.id));
    return this.final(lines).map((m) => ((this.touched.get(m.id) ?? 0) > started && have.has(m.id) ? this.state.lines.find((x) => x.id === m.id)! : m));
  }

  private fold(news: ChatLine[], more: Partial<ThreadState> = {}): void {
    const known = this.state.lines;
    const lines = this.final(news);
    const next = trueQuotes(foldLines(known, lines, this.state.hasOlder), lines, this.gone);
    this.set({ ...more, lines: next });
    this.arrived(known, next);
  }

  private arrived(known: ChatLine[], next: ChatLine[]): void {
    if (next === known || !this.onArrival) return;
    const ids = new Set(known.map((m) => m.id));
    const last = known[known.length - 1]?.created_at ?? '';
    const fresh = next.filter((m) => !m.mine && !ids.has(m.id) && m.created_at >= last);
    if (fresh.length) this.onArrival(fresh);
  }

  // ---------------------------------------------------------------- reading

  /** Everything up to `at` has been in view. The count drops now; the server hears the newest one half a second later. */
  seen(at: string): void {
    if (this.state.readOnly || at <= this.state.readUpTo) return;
    this.set({ readUpTo: at });
    clearTimeout(this.readTimer);
    this.readTimer = setTimeout(() => void this.flushRead(), READ_DEBOUNCE_MS);
  }

  async flushRead(): Promise<void> {
    clearTimeout(this.readTimer);
    const at = this.state.readUpTo;
    if (this.state.readOnly || !this.state.fresh || at <= this.readSent || at <= (this.state.divider?.unreadBefore ?? '')) return;
    const was = this.readSent;
    this.readSent = at;
    try {
      await this.api.send('POST', this.path('/read'), { up_to: at });
    } catch {
      // The next line that comes into view sends it again.
      if (this.readSent === at) this.readSent = was;
    }
  }

  // ---------------------------------------------------------------- changing a line

  private async change(id: string, guess: (m: ChatLine) => ChatLine, call: () => Promise<{ message?: ChatLine }>): Promise<void> {
    const was = this.state.lines.find((m) => m.id === id);
    if (!was) return;
    const shown = guess(was);
    this.show(shown); // a guess, so nothing is final yet
    try {
      const r = await call();
      if (r.message) this.apply(r.message);
    } catch (e) {
      // Back to what it was, unless something newer has been said about the line meanwhile.
      const now = this.state.lines.find((m) => m.id === id);
      const said = (m?: ChatLine) => JSON.stringify({ ...m, reply_to: null });
      if (said(now) === said(shown)) this.apply(was);
      throw e;
    }
  }

  edit(id: string, body: string): Promise<void> {
    return this.change(id, (m) => ({ ...m, body, edited: true }), () => this.api.send('PATCH', this.path(`/messages/${encodeURIComponent(id)}`), { body }));
  }
  unsend(id: string): Promise<void> {
    return this.change(id, unsentLine, () => this.api.send('DELETE', this.path(`/messages/${encodeURIComponent(id)}`)));
  }
  react(id: string, emoji: string | null): Promise<void> {
    return this.change(id, (m) => ({ ...m, reactions: withReaction(m.reactions, emoji) }), () => this.api.send('PUT', this.path(`/messages/${encodeURIComponent(id)}/reaction`), { emoji }));
  }

  snapshot(): CachedThread | null {
    const s = this.state;
    return s.status === 'ready' && s.fresh ? { lines: s.lines.slice(-MAX_LINES), info: s.info, othersReadAt: s.othersReadAt, readOnly: s.readOnly, cursor: this.cursor } : null;
  }
}

function later(a: string | null | undefined, b: string | null | undefined): string | null {
  return (a ?? '') >= (b ?? '') ? a ?? null : b ?? null;
}
