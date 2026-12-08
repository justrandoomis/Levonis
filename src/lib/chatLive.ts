/**
 * ONE LIVE CONNECTION PER TAB (DECISIONS row 390; packages/contracts/src/chatLive.ts).
 *
 * Every chat screen in the tab shares one socket per channel: `me` (the
 * account's own conversations) and `desk` (the support desk, staff only). It
 * opens with the first listener and closes after the last one leaves. It
 * carries news only; sending stays a POST, and the database stays the truth.
 *
 *   • a drop reconnects at 0.5 s, doubling to 30 s, with jitter so a restart
 *     of the server is not met by every phone at the same instant; the network
 *     coming back, or the tab being looked at again, tries at once;
 *   • a connection that dies silently (a phone changing from Wi-Fi to 4G) is
 *     found by the ping and replaced, and so is a handshake nobody answers;
 *   • every (re)connection starts with the server's `hello`, and a screen
 *     answers it by asking `/sync`: what was missed is read, never guessed;
 *   • with no connection the screens poll (`useLiveSync`), so a blocked
 *     socket costs seconds, not messages.
 */
import { askAccount, ASK_EVERY_MS, useScreenAccount } from './chatAccount';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import {
  CHAT_CLOSE_RENEW,
  CHAT_CLOSE_SIGNED_OUT,
  CHAT_PING,
  CHAT_PING_MS,
  CHAT_PONG,
  type ChatLiveEvent,
} from '../../packages/contracts/src/chatLive';

export type LiveChannel = 'me' | 'desk';
export type LiveStatus = 'idle' | 'connecting' | 'live' | 'down';

const PATHS: Record<LiveChannel, string> = { me: '/api/chats/live', desk: '/api/admin/chats/live' };
const PONG_WAIT_MS = 10_000;
/** A handshake with no answer by then (a captive portal, a dead network) is given up and tried again. */
const OPEN_WAIT_MS = 15_000;
/** A connection must hold this long before a drop is treated as new rather than as one more failure. */
const STABLE_MS = 10_000;
/** A tab nobody looks at keeps its socket this long, then lets it go. */
export const HIDDEN_CLOSE_MS = 5 * 60_000;
/** A listener leaving and another arriving within this (a page change) keeps the socket. */
const LINGER_MS = 3_000;

/** 0.5 s, 1, 2, 4 … 30 s, each between half and all of itself. */
export function backoffMs(failures: number, random = Math.random()): number {
  const full = Math.min(30_000, 500 * 2 ** Math.min(10, Math.max(0, failures - 1)));
  return Math.round(full / 2 + (full / 2) * random);
}

type SocketLike = Pick<WebSocket, 'send' | 'close' | 'readyState'> & {
  onopen: ((e: Event) => void) | null;
  onmessage: ((e: MessageEvent) => void) | null;
  onclose: ((e: CloseEvent) => void) | null;
  onerror: ((e: Event) => void) | null;
};

const openSocket = (url: string): SocketLike => new WebSocket(url) as unknown as SocketLike;

export class LiveConnection {
  private listeners = new Set<(e: ChatLiveEvent) => void>();
  private watchers = new Set<() => void>();
  private socket: SocketLike | null = null;
  private status: LiveStatus = 'idle';
  private failures = 0;
  private openedAt = 0;
  private signedOut = false;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private ping: ReturnType<typeof setInterval> | undefined;
  private pong: ReturnType<typeof setTimeout> | undefined;
  private opening: ReturnType<typeof setTimeout> | undefined;
  private linger: ReturnType<typeof setTimeout> | undefined;
  private hidden: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly url: () => string,
    private readonly open: (url: string) => SocketLike = openSocket
  ) {}

  getStatus = (): LiveStatus => this.status;

  watch = (fn: () => void): (() => void) => {
    this.watchers.add(fn);
    return () => this.watchers.delete(fn);
  };

  listen(fn: (e: ChatLiveEvent) => void): () => void {
    clearTimeout(this.linger);
    const first = this.listeners.size === 0;
    this.listeners.add(fn);
    if (first) {
      this.signedOut = false;
      document.addEventListener('visibilitychange', this.onVisibility);
      window.addEventListener('online', this.nudge);
      this.connect();
    }
    return () => {
      if (!this.listeners.delete(fn) || this.listeners.size) return;
      this.linger = setTimeout(() => {
        if (this.listeners.size) return;
        document.removeEventListener('visibilitychange', this.onVisibility);
        window.removeEventListener('online', this.nudge);
        this.drop('idle');
      }, LINGER_MS);
    };
  }

  /** Try now instead of at the end of the wait; a socket that looks open is asked whether it still is. */
  nudge = (): void => {
    if (this.socket) this.sendPing();
    else this.connect();
  };

  private onVisibility = (): void => {
    clearTimeout(this.hidden);
    if (document.hidden) {
      this.hidden = setTimeout(() => this.drop('down'), HIDDEN_CLOSE_MS);
      return;
    }
    this.nudge();
  };

  private set(status: LiveStatus): void {
    if (this.status === status) return;
    this.status = status;
    for (const w of [...this.watchers]) w();
  }

  private connect(): void {
    clearTimeout(this.retry);
    if (this.socket || !this.listeners.size || this.signedOut) return;
    if (this.open === openSocket && typeof WebSocket === 'undefined') return this.set('down');
    if (this.status !== 'down') this.set('connecting');
    let socket: SocketLike;
    try {
      socket = this.open(this.url());
    } catch {
      return this.failed();
    }
    this.socket = socket;
    this.opening = setTimeout(() => this.abandon(socket), OPEN_WAIT_MS);
    socket.onopen = () => {
      if (this.socket !== socket) return;
      clearTimeout(this.opening);
      this.openedAt = Date.now();
      this.set('live');
      clearInterval(this.ping);
      this.ping = setInterval(() => this.sendPing(), CHAT_PING_MS);
    };
    socket.onmessage = (e) => {
      if (this.socket !== socket) return;
      clearTimeout(this.pong);
      this.pong = undefined;
      if (e.data === CHAT_PONG || typeof e.data !== 'string') return;
      let event: ChatLiveEvent;
      try {
        event = JSON.parse(e.data) as ChatLiveEvent;
      } catch {
        return;
      }
      if (!event || typeof event.type !== 'string') return;
      for (const fn of [...this.listeners]) {
        try {
          fn(event);
        } catch (err) {
          console.error('chat live listener failed', err);
        }
      }
    };
    socket.onclose = (e) => {
      if (this.socket !== socket) return;
      this.forget();
      if (e.code === CHAT_CLOSE_SIGNED_OUT) {
        this.signedOut = true;
        return this.set('down');
      }
      // At once, but only after a connection that held: a server that renews every new one would be stormed.
      if (e.code === CHAT_CLOSE_RENEW && this.held()) {
        this.failures = 0;
        this.openedAt = 0;
        return this.connect();
      }
      this.failed();
    };
    socket.onerror = () => {
      /* `close` always follows, and it is where the retry is decided */
    };
  }

  private sendPing(): void {
    const socket = this.socket;
    if (!socket || socket.readyState === 0) return;
    // Closing, and the browser never said so: nothing more will arrive on it.
    if (socket.readyState !== 1) return this.abandon(socket);
    try {
      socket.send(CHAT_PING);
    } catch {
      /* the missing pong replaces it */
    }
    if (this.pong) return;
    this.pong = setTimeout(() => this.abandon(socket), PONG_WAIT_MS);
  }

  /** This socket stopped answering: leave it and open another. */
  private abandon(socket: SocketLike): void {
    if (this.socket !== socket) return;
    this.forget();
    try {
      socket.close();
    } catch {
      /* already gone */
    }
    this.failed();
  }

  private held(): boolean {
    return this.openedAt > 0 && Date.now() - this.openedAt > STABLE_MS;
  }

  private forget(): void {
    clearInterval(this.ping);
    clearTimeout(this.opening);
    clearTimeout(this.pong);
    this.pong = undefined;
    this.socket = null;
  }

  private failed(): void {
    this.failures = this.held() ? 1 : this.failures + 1;
    this.openedAt = 0;
    this.set('down');
    clearTimeout(this.retry);
    if (!this.listeners.size || document.hidden) return;
    this.retry = setTimeout(() => this.connect(), backoffMs(this.failures));
  }

  private drop(status: LiveStatus): void {
    const socket = this.socket;
    this.forget();
    clearTimeout(this.retry);
    clearTimeout(this.hidden);
    this.failures = 0;
    this.openedAt = 0;
    try {
      socket?.close(1000);
    } catch {
      /* already gone */
    }
    this.set(status);
  }
}

const connections = new Map<LiveChannel, LiveConnection>();
export function liveConnection(channel: LiveChannel = 'me'): LiveConnection {
  let c = connections.get(channel);
  if (!c) {
    c = new LiveConnection(() => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${PATHS[channel]}`);
    connections.set(channel, c);
  }
  return c;
}

export function useLiveStatus(channel: LiveChannel = 'me'): LiveStatus {
  const c = liveConnection(channel);
  return useSyncExternalStore(c.watch, c.getStatus, () => 'idle' as LiveStatus);
}

/** Hears every event of the channel while mounted and `enabled`. The handler may change between renders. */
export function useLiveEvents(onEvent: (e: ChatLiveEvent) => void, enabled = true, channel: LiveChannel = 'me'): void {
  const handler = useRef(onEvent);
  handler.current = onEvent;
  useEffect(() => {
    if (!enabled) return;
    return liveConnection(channel).listen((e) => handler.current(e));
  }, [enabled, channel]);
}

/** How often a screen re-reads: rarely behind a live socket, often without one. */
export const LIVE_SAFETY_MS = 45_000;

/**
 * KEEPS A SCREEN TRUE: `run` on every `hello`, when the tab is looked at
 * again, and on a timer that is a slow safety net while the socket is live and
 * the real transport while it is not (`pollMs`). Never in a hidden tab, and
 * never two at once: a slow answer delays the next question. `heard: false`:
 * the socket says nothing of what this screen shows (staff reading a store's
 * thread), so the timer is the transport whatever the socket's state.
 */
export function useLiveSync(run: () => unknown, opts: { enabled?: boolean; channel?: LiveChannel; pollMs?: number; heard?: boolean } = {}): void {
  const { enabled = true, channel = 'me', pollMs = 2_500, heard = true } = opts;
  const status = useLiveStatus(channel);
  const live = status === 'live' && heard;
  useScreenAccount(status);
  const job = useRef(run);
  job.current = run;
  const busy = useRef(false);
  const again = useRef(false);
  const go = useRef(async () => {
    if (document.hidden) return;
    if (busy.current) {
      again.current = true;
      return;
    }
    busy.current = true;
    try {
      do {
        again.current = false;
        await job.current();
      } while (again.current);
    } catch {
      /* the next tick asks again */
    } finally {
      busy.current = false;
    }
    void askAccount(ASK_EVERY_MS);
  });
  useLiveEvents((e) => { if (e.type === 'hello') void go.current(); }, enabled, channel);
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      timer = setTimeout(async () => {
        await go.current();
        if (!stopped) tick();
      }, live ? LIVE_SAFETY_MS : pollMs);
    };
    tick();
    const onVisible = () => { if (!document.hidden) void go.current(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled, live, pollMs]);
}
