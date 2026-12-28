import { timingSafeEqual } from '../lib/crypto';

export interface CpuEnv {
  VISUAL_TOKEN: string;
  MATCHERS: DurableObjectNamespace;
  VISUAL_KEEP_WARM?: string;
}

const encoder = new TextEncoder();
const reject = (status = 503) => new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });
const MiB = 1024 * 1024;

// Both entry points check the service secret before selecting or starting an
// instance. Neither endpoint accepts a URL, filename, browser cookie or ID.
export function allow(request: Request, token: string): boolean {
  const url = new URL(request.url);
  if (url.origin !== 'https://visual-cpu.invalid' || url.search || url.hash ||
      typeof token !== 'string' || !/^[\x21-\x7e]{32,256}$/.test(token) ||
      !timingSafeEqual(encoder.encode(request.headers.get('authorization') ?? ''), encoder.encode('Bearer ' + token)) ||
      request.headers.has('content-encoding')) return false;
  if (request.method === 'GET') return url.pathname === '/ready' && !request.body;
  if (request.method !== 'POST' || !request.body) return false;
  const match = /^\/v1\/(index|search)\/[A-Za-z0-9_-]{1,80}$/.exec(url.pathname);
  const kind = match?.[1] ?? (url.pathname === '/v1/features' ? 'features' : '');
  const type = request.headers.get('content-type');
  const size = Number(request.headers.get('content-length') ?? 0);
  if (!Number.isSafeInteger(size) || size < 0 || size > 8 * MiB) return false;
  if (kind === 'index') return type === 'application/json';
  if (kind === 'features') return type === 'image/webp';
  return kind === 'search' && size <= 2 * MiB && ['image/webp','image/png','image/jpeg'].includes(type ?? '');
}

export async function routeCpu(request: Request, env: CpuEnv) {
  if (!allow(request, env.VISUAL_TOKEN)) return reject(404);
  try {
    // One catalog owner, shared by publication, rollback and queries.
    return await env.MATCHERS.getByName('levonis-catalogue').fetch(request);
  } catch {
    return reject();
  }
}

type Runtime = Pick<Container, 'running'|'start'|'getTcpPort'|'setInactivityTimeout'>;

export class CpuBridge {
  private starting?: Promise<void>;
  private ready = false;
  constructor(private runtime: Runtime, private token: string, private keepWarm: boolean) {}

  private async boot() {
    const container = this.runtime;
    this.ready = false;
    if (!container.running) {
      container.start({
        enableInternet: false,
        env: {
          VISUAL_HOST: '0.0.0.0', VISUAL_PORT: '8099', VISUAL_TOKEN: this.token,
          VISUAL_CONCURRENCY: '2', VISUAL_BUILD_TIMEOUT: '60',
        },
      });
    }
    // The public Worker imposes a separate deadline and may abort the first
    // request. A shared startup must never hold that request or its body.
    await container.setInactivityTimeout(this.keepWarm ? 20 * 60_000 : 5 * 60_000);
    const port = container.getTcpPort(8099);
    const end = Date.now() + 10_000;
    for (let i = 0; i < 40 && Date.now() < end; i++) {
      try {
        const result = await port.fetch('http://container/ready', {
          headers: { Authorization:'Bearer ' + this.token }, redirect:'manual', signal:AbortSignal.timeout(900),
        });
        await result.body?.cancel();
        if (result.status === 200) {
          this.ready = true;
          return;
        }
        if (result.status === 401) break;
      } catch { /* booting */ }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    throw new Error('cpu_not_ready');
  }

  async fetch(request: Request): Promise<Response> {
    if (!allow(request, this.token)) return reject(404);
    try {
      if (!this.runtime.running || !this.ready) {
        this.starting ??= this.boot().finally(() => { this.starting = undefined; });
        await this.starting;
      }
      if (request.signal.aborted) return reject();
      const url = new URL(request.url);
      // Keep browser headers, cookies, customer IP and Cloudflare attributes
      // out of the native process. No redirects or replay of the image.
      const response = await this.runtime.getTcpPort(8099).fetch('http://container' + url.pathname, {
        method: request.method, body: request.body, signal: request.signal, redirect:'manual',
        headers: { Authorization: 'Bearer ' + this.token,
          'Content-Type': request.headers.get('content-type') ?? 'application/json', 'Cache-Control': 'no-store' },
      });
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel();
        return reject();
      }
      return new Response(response.body, {status: response.status, headers: {
        'Content-Type': response.headers.get('content-type') ?? 'application/octet-stream',
        'Cache-Control':'no-store',
      }});
    } catch {
      this.ready = false;
      return reject();
    }
  }
}
