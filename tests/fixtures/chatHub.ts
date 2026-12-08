/**
 * THE CHAT'S DURABLE OBJECT, WITHOUT A CLOUDFLARE (DECISIONS row 390).
 *
 * `FakeHubs` is a `CHAT_HUB` namespace whose objects are the REAL `ChatHub`
 * class over a fake state: sockets are kept the way hibernation keeps them
 * (an attachment, and nothing in a field), so a test sees what a browser would
 * receive. Node has neither `WebSocketPair` nor a Response of status 101;
 * `installWorkersGlobals` stands in for both. The real runtime is proven
 * apart, under `wrangler dev`.
 */
import { ChatHub } from '../../worker/lib/chatHub';

export class FakeSocket {
  sent: string[] = [];
  closed: { code: number; reason: string } | null = null;
  private attachment: string | null = null;
  send(data: string) {
    if (this.closed) throw new Error('socket is closed');
    this.sent.push(data);
  }
  close(code = 1000, reason = '') {
    if (!this.closed) this.closed = { code, reason };
  }
  serializeAttachment(v: unknown) {
    this.attachment = JSON.stringify(v);
  }
  deserializeAttachment() {
    return this.attachment === null ? null : JSON.parse(this.attachment);
  }
  /** Everything received, parsed. */
  get events(): Array<Record<string, any>> {
    return this.sent.map((s) => JSON.parse(s));
  }
  /** Events after the `hello`. */
  get news(): Array<Record<string, any>> {
    return this.events.filter((e) => e.type !== 'hello');
  }
}

export class FakeHubState {
  sockets: FakeSocket[] = [];
  autoResponse: { request: string; response: string } | null = null;
  acceptWebSocket(ws: FakeSocket) {
    this.sockets.push(ws);
  }
  getWebSockets() {
    return this.sockets.filter((s) => !s.closed);
  }
  setWebSocketAutoResponse(pair: { request: string; response: string }) {
    this.autoResponse = pair;
  }
}

class UpgradeResponse {
  headers = new Headers();
  body = null;
  readonly status = 101;
  readonly ok = false;
  constructor(public readonly webSocket: unknown) {}
}

export function installWorkersGlobals(): () => void {
  const g = globalThis as Record<string, any>;
  const before = { pair: g.WebSocketPair, auto: g.WebSocketRequestResponsePair, res: g.Response };
  g.WebSocketPair = class {
    0 = { client: true };
    1 = new FakeSocket();
  };
  g.WebSocketRequestResponsePair = class {
    constructor(public request: string, public response: string) {}
  };
  g.Response = new Proxy(before.res, {
    construct(target, [body, init]) {
      return init?.status === 101 && init.webSocket ? new UpgradeResponse(init.webSocket) : Reflect.construct(target, [body, init]);
    },
  });
  return () => {
    g.WebSocketPair = before.pair;
    g.WebSocketRequestResponsePair = before.auto;
    g.Response = before.res;
  };
}

export class FakeHubs {
  states = new Map<string, FakeHubState>();
  calls: Array<{ channel: string; path: string; body: any }> = [];
  failing = false;
  idFromName(name: string) {
    return name;
  }
  get(id: unknown) {
    const name = String(id);
    let state = this.states.get(name);
    if (!state) this.states.set(name, (state = new FakeHubState()));
    return {
      fetch: async (input: string | Request, init?: RequestInit) => {
        if (this.failing) throw new Error('the hub is down');
        const req = typeof input === 'string' ? new Request(input, init) : input;
        const text = req.method === 'POST' ? await req.clone().text() : '';
        this.calls.push({ channel: name, path: new URL(req.url).pathname, body: text ? JSON.parse(text) : null });
        // A NEW instance every time: whatever the class kept in a field is lost, as after hibernation.
        return new ChatHub(state as never, {} as never).fetch(req);
      },
    };
  }
  /** A socket already open in `channel`, as if its browser had connected. */
  connect(channel: string, who: { session?: string; user?: string; openedAt?: number; disputes?: 0 | 1 } = {}): FakeSocket {
    this.get(channel);
    const ws = new FakeSocket();
    const user = who.user ?? channel.replace(/^user:/, '');
    ws.serializeAttachment({ s: who.session ?? `stub-session-${user}`, u: user, t: who.openedAt ?? Date.now(), d: who.disputes ?? 1 });
    this.states.get(channel)!.acceptWebSocket(ws);
    return ws;
  }
  published(channel: string) {
    return this.calls.filter((x) => x.path === '/publish' && x.channel === channel).map((x) => x.body);
  }
  kicked() {
    return this.calls.filter((x) => x.path === '/kick').map((x) => ({ channel: x.channel, ...x.body }));
  }
}
