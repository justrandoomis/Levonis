/**
 * THE CHAT'S LIVE CONNECTIONS (DECISIONS row 390; the owner approved this
 * Durable Object on 2026-12-08). One object per signed-in account, named
 * `user:<id>`, and one named `desk` for the support desk.
 *
 * IT CARRIES NEWS AND KNOWS NOTHING. No storage, no database, no idea what a
 * conversation is: the Worker decides who may hear an event (reading
 * membership from D1 at that moment, worker/lib/chatPublish.ts) and this
 * object hands it to the sockets that account has open. Losing it loses no
 * message: every connection starts with `hello`, and a screen answers it by
 * asking `/sync`.
 *
 * WHO CAN REACH IT. Only this Worker, through the `CHAT_HUB` binding. A Durable
 * Object has no address of its own, and no public route passes a caller's path
 * on: the two `/live` doors build a fresh request (`connectToHub` below) after
 * the session, the host and the Origin were checked.
 *
 * HIBERNATION. `acceptWebSocket` lets Cloudflare keep the sockets while the
 * object sleeps, and the ping is answered without waking it
 * (`setWebSocketAutoResponse`). So nothing may live in a field: what a socket
 * is (session, account, when it opened) is its attachment, which survives.
 *
 * A plain class, with no import from `cloudflare:workers`: Node's test runner
 * loads this file too (through worker/index.ts).
 */
import {
  CHAT_CLOSE_RENEW,
  CHAT_CLOSE_SIGNED_OUT,
  CHAT_PING,
  CHAT_PONG,
  CHAT_SOCKET_MAX_AGE_MS,
} from '../../packages/contracts/src/chatLive';

/** The sockets one account may hold in one hub; the oldest is closed for a new one. */
export const HUB_SOCKETS_PER_ACCOUNT = 12;
/** …and the support desk's whole team together. */
export const HUB_SOCKETS_MAX = 100;
/** «Too many connections»: the browser waits and tries again. Never RENEW, which reconnects at once and would push out the next one. */
const CLOSE_TOO_MANY = 1013;

interface SocketFacts {
  /** The session row's id (already a hash; the cookie's token never reaches this object). */
  s: string;
  /** The account. */
  u: string;
  /** When it opened, ms. */
  t: number;
  /** Desk sockets only: may this person see complaints (staffCapabilities `canHandleDisputes`)? */
  d: 0 | 1;
}

/** Which sockets to close: each field given narrows it. */
export interface KickOrder {
  user?: string;
  session?: string;
  /** Every session but this one. */
  except?: string;
  code?: number;
}

const factsOf = (ws: WebSocket): SocketFacts | null => {
  try {
    const f = ws.deserializeAttachment() as SocketFacts | null;
    return f && typeof f.s === 'string' && typeof f.t === 'number' ? f : null;
  } catch {
    return null;
  }
};

const close = (ws: WebSocket, code: number, reason: string): void => {
  try {
    ws.close(code, reason);
  } catch {
    /* already closing */
  }
};

export class ChatHub {
  constructor(private readonly state: DurableObjectState, _env?: unknown) {
    this.state.setWebSocketAutoResponse(new WebSocketRequestResponsePair(CHAT_PING, CHAT_PONG));
  }

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === '/connect') return this.connect(request);
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    const body = await request.text();
    if (path === '/publish') return Response.json({ delivered: this.publish(body) });
    if (path === '/kick') return Response.json({ closed: this.kick(JSON.parse(body) as KickOrder) });
    return new Response(null, { status: 404 });
  }

  private connect(request: Request): Response {
    if ((request.headers.get('Upgrade') ?? '').toLowerCase() !== 'websocket') return new Response(null, { status: 426 });
    const s = request.headers.get('X-Chat-Session') ?? '';
    const u = request.headers.get('X-Chat-User') ?? '';
    if (!s || !u) return new Response(null, { status: 400 });
    this.makeRoom(u);
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    const facts: SocketFacts = { s, u, t: Date.now(), d: request.headers.get('X-Chat-Disputes') === '0' ? 0 : 1 };
    this.state.acceptWebSocket(server);
    server.serializeAttachment(facts);
    server.send(JSON.stringify({ type: 'hello', at: new Date(facts.t).toISOString() }));
    return new Response(null, { status: 101, webSocket: client });
  }

  /** Closes the oldest sockets so that one more fits the account's limit and the hub's. */
  private makeRoom(user: string): void {
    const open = this.state
      .getWebSockets()
      .map((ws) => ({ ws, f: factsOf(ws) }))
      .sort((a, b) => (a.f?.t ?? 0) - (b.f?.t ?? 0));
    const mine = open.filter((x) => x.f?.u === user);
    const gone = new Set(mine.slice(0, Math.max(0, mine.length - HUB_SOCKETS_PER_ACCOUNT + 1)));
    const left = open.filter((x) => !gone.has(x));
    for (const x of left.slice(0, Math.max(0, left.length - HUB_SOCKETS_MAX + 1))) gone.add(x);
    for (const x of gone) close(x.ws, CLOSE_TOO_MANY, 'too many connections');
  }

  /**
   * Hands one event to every socket still entitled to it. A socket past its
   * age is closed instead of fed: the browser reconnects, which checks the
   * session again, and its `hello` makes the screen read what it missed.
   */
  private publish(event: string): number {
    const now = Date.now();
    let complaint = false;
    try {
      const e = JSON.parse(event) as { type?: unknown; kind?: unknown };
      complaint = e.type === 'ticket' && e.kind === 'complaint';
    } catch {
      return 0;
    }
    let delivered = 0;
    for (const ws of this.state.getWebSockets()) {
      const f = factsOf(ws);
      if (!f || now - f.t > CHAT_SOCKET_MAX_AGE_MS) {
        close(ws, CHAT_CLOSE_RENEW, 'renew');
        continue;
      }
      if (complaint && !f.d) continue;
      try {
        ws.send(event);
        delivered += 1;
      } catch {
        /* closing: its next connection re-syncs */
      }
    }
    return delivered;
  }

  private kick(order: KickOrder): number {
    let closed = 0;
    for (const ws of this.state.getWebSockets()) {
      const f = factsOf(ws);
      if (f) {
        if (order.user !== undefined && f.u !== order.user) continue;
        if (order.session !== undefined && f.s !== order.session) continue;
        if (order.except !== undefined && f.s === order.except) continue;
      }
      close(ws, order.code ?? CHAT_CLOSE_SIGNED_OUT, order.code === CHAT_CLOSE_RENEW ? 'renew' : 'signed out');
      closed += 1;
    }
    return closed;
  }

  /** The socket is one-way. The ping is answered by the runtime; anything else a client sends is ignored. */
  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    if (message === CHAT_PING) ws.send(CHAT_PONG);
  }

  webSocketClose(ws: WebSocket): void {
    close(ws, 1000, '');
  }

  webSocketError(ws: WebSocket): void {
    close(ws, 1011, '');
  }
}

/** Opens a socket in `channel`'s hub for a caller the route has already checked. Null when there is no hub to open it in. */
export async function connectToHub(
  ns: DurableObjectNamespace | undefined,
  channel: string,
  who: { sessionId: string; userId: string; disputes?: boolean }
): Promise<Response | null> {
  if (!ns) return null;
  // Built here, never forwarded: the caller's path, cookies and headers stop at the Worker.
  const res = await ns.get(ns.idFromName(channel)).fetch('https://do/connect', {
    headers: {
      Upgrade: 'websocket',
      'X-Chat-Session': who.sessionId,
      'X-Chat-User': who.userId,
      'X-Chat-Disputes': who.disputes === false ? '0' : '1',
    },
  });
  return res.status === 101 ? res : null;
}
