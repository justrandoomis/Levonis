/**
 * WHAT IS ON ITS WAY TO A SUPPORT THREAD (DECISIONS row 390).
 *
 * A line typed into a ticket or a complaint is on screen in the same frame and
 * stays there: sending, then sent, or «لم تُرسل» with a way to try again. It is
 * kept apart from the lines the server holds and joined to them only when they
 * are drawn, so a re-read of the thread can neither drop it nor show it twice.
 *
 * ONE LINE, ONCE. The ticket and complaint routes take no `client_id` (the
 * order chat's do), so a POST whose answer was lost cannot simply be repeated:
 * it may have been stored. Before every repeat the thread is read again, and a
 * line of this side with the same words (or the same file), newer than the
 * newest line known when it was written, IS that line. Only when there is none
 * is it sent again.
 *
 * Texts leave one at a time, in the order they were written. Files upload
 * beside them, three at once, and hold nothing back. A failure that another
 * try can mend — no network, a timeout, 408, 429, 5xx — is retried after 1, 2,
 * 4, 8, 16, 30 s and at once when the network returns; a refusal is not.
 * Waiting texts are kept in localStorage under the account, so a reload does
 * not lose them. Files are not: the browser gives them back only in memory.
 *
 * The store lives outside React: leaving the thread does not stop a send.
 */
import { api, ApiError, uploadFile } from './api';
import { tabOwner } from './assistOwner';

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

export interface OutLine {
  /** Its name in this browser; the bubble keeps it as its React key after it is stored. */
  key: string;
  body: string;
  kind: 'text' | 'image' | 'video';
  created_at: string;
  state: 'sending' | 'failed';
  error?: string;
  /** A local picture of the file until the server's own has loaded. */
  preview?: string;
  file?: File;
  fileKey?: string;
  /** `created_at` of the newest stored line when this one was written: the server's clock, not this one's. */
  after: string;
  /** A request left and nobody knows whether it was stored. */
  unsure?: boolean;
  tries: number;
}

export interface SupportPaths {
  read: string;
  write: string;
  purpose: 'support' | 'complaint';
  id: string;
}

export const RETRY_STEPS_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000] as const;

/** Between 80% and 120% of the step, so a shop's phones do not all ask at one instant. */
export function retryDelay(tries: number, random = Math.random()): number {
  return Math.round(RETRY_STEPS_MS[Math.min(RETRY_STEPS_MS.length, Math.max(1, tries)) - 1] * (0.8 + 0.4 * random));
}

/** Another try may work. Anything else is the server's decision, and repeating it changes nothing. */
export function worthRetrying(e: unknown): boolean {
  if (!(e instanceof ApiError)) return e instanceof TypeError;
  if (e.code === 'ABORTED') return false;
  return e.status === 0 || e.status === 408 || e.status === 429 || e.status >= 500;
}

/** The stored line this one became, if it was stored after all. `taken` are ids other lines already became. */
export function findStored(line: OutLine, stored: readonly SupportLine[], staff: boolean, taken: ReadonlySet<string>): SupportLine | null {
  return (
    stored.find((m) => {
      if (m.is_staff !== staff || taken.has(m.id)) return false;
      if (line.fileKey) return m.file_url === `/files/${line.fileKey}`;
      return (m.kind ?? 'text') === 'text' && m.created_at > line.after && m.body === line.body;
    }) ?? null
  );
}

const STORE = 'levonis-support-outbox:';
const UPLOADS_AT_ONCE = 3;
let uploading = 0;
const uploadQueue: Array<() => void> = [];
async function uploadTurn<T>(run: () => Promise<T>): Promise<T> {
  if (uploading >= UPLOADS_AT_ONCE) await new Promise<void>((go) => uploadQueue.push(go));
  uploading += 1;
  try {
    return await run();
  } finally {
    uploading -= 1;
    uploadQueue.shift()?.();
  }
}

export interface Reply {
  message?: SupportLine;
  [more: string]: unknown;
}

let counter = 0;
const newKey = () => `out-${Date.now().toString(36)}-${(counter += 1)}`;

/** One thread's waiting lines. `staff`: which side this account writes on. */
export class SupportOutbox {
  private lines: readonly OutLine[] = [];
  private listeners = new Set<() => void>();
  private heard = new Set<(reply: Reply, line: OutLine) => void>();
  private sendingText = false;
  private wake = new Map<string, () => void>();
  private taken = new Set<string>();
  /** A stored line's id → the key its bubble already had: it neither remounts nor animates twice. */
  readonly keys = new Map<string, string>();

  constructor(
    private readonly userId: string,
    private readonly paths: SupportPaths,
    private readonly staff: boolean,
    private readonly lateRefusal: () => string
  ) {
    this.restore();
    if (typeof window !== 'undefined') window.addEventListener('online', this.onOnline);
  }

  get = (): readonly OutLine[] => this.lines;
  watch = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  /** A line was stored: the server's answer, for the header and the list. */
  onStored(l: (reply: Reply, line: OutLine) => void): () => void {
    this.heard.add(l);
    return () => this.heard.delete(l);
  }

  addText(body: string, after: string): void {
    this.put([...this.lines, { key: newKey(), body, kind: 'text', created_at: new Date().toISOString(), state: 'sending', after, tries: 0 }]);
    void this.pumpText();
  }

  /** The bubble is there with the local picture before a byte is uploaded. */
  addFile(file: File, caption: string, after: string): void {
    const line: OutLine = {
      key: newKey(),
      body: caption,
      kind: file.type.startsWith('video/') ? 'video' : 'image',
      created_at: new Date().toISOString(),
      state: 'sending',
      preview: URL.createObjectURL(file),
      file,
      after,
      tries: 0,
    };
    this.put([...this.lines, line]);
    void this.deliver(line.key);
  }

  retry(key: string): void {
    const line = this.lines.find((l) => l.key === key);
    if (!line || line.state !== 'failed') return;
    this.patch(key, { state: 'sending', error: undefined, tries: 0 });
    if (line.kind === 'text') void this.pumpText();
    else void this.deliver(key);
  }

  discard(key: string): void {
    const line = this.lines.find((l) => l.key === key);
    if (!line || line.state !== 'failed') return;
    if (line.preview) URL.revokeObjectURL(line.preview);
    this.put(this.lines.filter((l) => l.key !== key));
  }

  /** A re-read of the thread brought these: whatever of ours is among them has arrived. */
  settleFrom(stored: readonly SupportLine[]): void {
    for (const line of this.lines) {
      if (!line.unsure && !line.fileKey) continue;
      const hit = findStored(line, stored, this.staff, this.taken);
      if (hit) this.settle(line, { message: hit });
    }
  }

  private onOnline = () => {
    for (const go of [...this.wake.values()]) go();
  };

  private async pumpText(): Promise<void> {
    if (this.sendingText) return;
    this.sendingText = true;
    try {
      for (;;) {
        const next = this.lines.find((l) => l.kind === 'text' && l.state === 'sending');
        if (!next) return;
        await this.deliver(next.key);
      }
    } finally {
      this.sendingText = false;
    }
  }

  private async deliver(key: string): Promise<void> {
    for (;;) {
      const line = this.lines.find((l) => l.key === key);
      if (!line || line.state !== 'sending') return;
      // Signed out, or another account: the line waits for its own writer.
      const owner = tabOwner();
      if (owner !== null && owner !== this.userId) {
        this.patch(key, { state: 'failed', error: undefined });
        return;
      }
      try {
        if (line.unsure) {
          // `headers` opts out of sharing a GET that may have left before the line was written.
          const d = await api.get<{ messages?: SupportLine[] }>(this.paths.read, { mascot: 'silent', headers: {} });
          const hit = findStored(line, d.messages ?? [], this.staff, this.taken);
          if (hit) return this.settle(line, { message: hit });
          this.patch(key, { unsure: false });
        }
        let fileKey = line.fileKey;
        if (line.file && !fileKey) {
          fileKey = (await uploadTurn(() => uploadFile(line.file!, this.paths.purpose, this.paths.id))).key;
          this.patch(key, { fileKey });
        }
        this.patch(key, { unsure: true });
        const reply = await api.post<Reply>(this.paths.write, fileKey ? { fileKey, ...(line.body ? { body: line.body } : {}) } : { body: line.body });
        return this.settle(line, reply ?? {});
      } catch (e) {
        const now = this.lines.find((l) => l.key === key);
        if (!now) return;
        if (!worthRetrying(e)) {
          this.patch(key, { state: 'failed', unsure: false, error: e instanceof Error && e.message ? e.message : this.lateRefusal() });
          return;
        }
        const tries = now.tries + 1;
        const mended = tries <= RETRY_STEPS_MS.length;
        this.patch(key, mended ? { tries } : { tries, state: 'failed', error: undefined });
        if (!mended) return;
        await this.pause(key, retryDelay(tries));
      }
    }
  }

  private pause(key: string, ms: number): Promise<void> {
    return new Promise((done) => {
      const go = () => {
        clearTimeout(timer);
        this.wake.delete(key);
        done();
      };
      const timer = setTimeout(go, ms);
      this.wake.set(key, go);
    });
  }

  private settle(line: OutLine, reply: Reply): void {
    if (!this.lines.some((l) => l.key === line.key)) return;
    // A Worker that predates the row-returning answer still ACCEPTED the line.
    const message: SupportLine = reply.message ?? {
      id: line.key,
      body: line.body,
      is_staff: this.staff,
      created_at: line.created_at,
      kind: line.kind,
      file_url: line.fileKey ? `/files/${line.fileKey}` : null,
    };
    this.taken.add(message.id);
    this.keys.set(message.id, line.key);
    for (const l of [...this.heard]) l({ ...reply, message }, line);
    this.put(this.lines.filter((l) => l.key !== line.key));
    // The server's picture takes over; the local one is let go once it has had time to load.
    if (line.preview) setTimeout(() => URL.revokeObjectURL(line.preview!), 30_000);
  }

  private patch(key: string, change: Partial<OutLine>): void {
    this.put(this.lines.map((l) => (l.key === key ? { ...l, ...change } : l)));
  }

  private put(next: readonly OutLine[]): void {
    this.lines = next;
    try {
      const texts = next.filter((l) => l.kind === 'text').map(({ key, body, created_at, after, state, unsure }) => ({ key, body, created_at, after, state, unsure }));
      const at = this.storeKey();
      if (texts.length) localStorage.setItem(at, JSON.stringify(texts));
      else localStorage.removeItem(at);
    } catch {
      /* storage is off: the lines live as long as the page */
    }
    for (const l of [...this.listeners]) l();
  }

  private storeKey = () => `${STORE}${this.userId}:${this.staff ? 'staff' : 'own'}:${this.paths.purpose}:${this.paths.id}`;

  private restore(): void {
    try {
      const raw: unknown = JSON.parse(localStorage.getItem(this.storeKey()) ?? '[]');
      if (!Array.isArray(raw)) return;
      this.lines = raw
        .filter((r): r is OutLine => !!r && typeof r.key === 'string' && typeof r.body === 'string' && typeof r.created_at === 'string' && typeof r.after === 'string')
        .map((r) => ({ key: r.key, body: r.body, kind: 'text', created_at: r.created_at, after: r.after, state: r.state === 'failed' ? 'failed' : 'sending', unsure: r.unsure === true, tries: 0 }));
      if (this.lines.length) void this.pumpText();
    } catch {
      /* unreadable or unavailable: nothing to restore */
    }
  }
}

const boxes = new Map<string, SupportOutbox>();
/** The same box for the same thread, wherever it is opened from. */
export function supportOutbox(userId: string, paths: SupportPaths, staff: boolean, lateRefusal: () => string): SupportOutbox {
  const at = `${userId}:${staff ? 'staff' : 'own'}:${paths.purpose}:${paths.id}`;
  let box = boxes.get(at);
  if (!box) boxes.set(at, (box = new SupportOutbox(userId, paths, staff, lateRefusal)));
  return box;
}
