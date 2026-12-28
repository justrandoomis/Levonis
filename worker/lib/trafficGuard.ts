/**
 * Coarse, per-Cloudflare-location admission BEFORE session lookup, body parsing
 * and D1-backed quotas. Keep the existing route/account/destination limits:
 * these fast counters are approximate and can't authorize a request.
 *
 * Carriers share IPv4 addresses. Give a network room for several shoppers,
 * separate media from APIs, and never combine sign-in with account polling.
 * Each finite class has an independent pressure ceiling across networks.
 */
import type { Context, Next } from 'hono';
import type { AppContext } from './types';
import { tooMany } from './http';
import { SEARCHED_LISTS } from './searchedListLimit';

// One unit per image, more for work involving a write, scan, AI or credential.
// Never use raw URLs, query terms, session IDs or customer input as buckets.
const WEIGHT = {
  media: 1, document: 3, read: 3, adminRead: 3, adminWrite: 5, adminUi: 2,
  write: 6, checkout: 6, message: 10, assistant: 20, photo: 20,
  signIn: 20, signOut: 6, search: 6, telemetry: 6, integration: 3,
} as const;
type TrafficClass = keyof typeof WEIGHT;

export function trafficClass(method: string, path: string, url: string): TrafficClass {
  const read = method === 'GET' || method === 'HEAD';
  if (read && (path.startsWith('/files/') || path.startsWith('/store-icon/'))) return 'media';
  if (!path.startsWith('/api/')) return read ? 'document' : 'write';
  if (path.startsWith('/api/admin/')) {
    if (read && path.startsWith('/api/admin/ui/')) return 'adminUi';
    return read ? 'adminRead' : 'adminWrite';
  }
  if (path.startsWith('/api/telegram/') || path.startsWith('/api/print-cloud/v1/agent/')) return 'integration';
  if (read) {
    if (path.startsWith('/api/search/') || path === '/api/community/search') return 'search';
    const term = (path === '/api/products' || path === '/api/products/') ? 'search' :
      Object.prototype.hasOwnProperty.call(SEARCHED_LISTS, path) ? SEARCHED_LISTS[path] : undefined;
    if (term && new URL(url).searchParams.has(term)) return 'search';
    return 'read';
  }
  if (path === '/api/auth/logout') return 'signOut';
  if (path.startsWith('/api/auth/')) return 'signIn';
  if (path === '/api/search/image' || path === '/api/search/visual/product') return 'photo';
  if (path === '/api/support/assistant') return 'assistant';
  if (/^\/api\/(?:support|chats|community|price-reports|price-requests)(?:\/|$)/.test(path)) return 'message';
  if (/^\/api\/(?:orders|cart)(?:\/|$)/.test(path)) return 'checkout';
  if (path === '/api/meta-events') return 'telemetry';
  return 'write';
}

/** Cloudflare supplies the peer address. No client-provided forwarded chain.
 * Group IPv6 privacy addresses on a single /64. Internal requests (refreshes,
 * test harnesses) may have no peer: still charge the shared class ceiling. */
export function networkOf(ip: string | undefined): string | null {
  if (!ip || ip.length > 45) return null;
  if (!ip.includes(':')) return ip;
  const [before, after] = ip.toLowerCase().split('::');
  const left = before ? before.split(':') : [];
  const right = after ? after.split(':') : [];
  const parts = [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return parts.slice(0, 4).map((part: string) => part.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

// A provider outage should not lock the whole store. Leave the other bindings
// and exact route limits in force. No additional database traffic for logging.
async function allowed(binding: RateLimit | undefined, key: string, delta: number): Promise<boolean> {
  if (!binding) return true;
  try {
    return (await binding.limit({ key, delta })).success;
  } catch {
    return true;
  }
}

export async function trafficGuard(c: Context<AppContext>, next: Next) {
  const { SHOP_BURST, SHOP_SUSTAINED, SHOP_PRESSURE } = c.env;
  if (!SHOP_BURST && !SHOP_SUSTAINED && !SHOP_PRESSURE) return next();
  const kind = trafficClass(c.req.method, c.req.path, c.req.url);
  const network = networkOf(c.req.header('CF-Connecting-IP'));
  const weight = WEIGHT[kind];
  const key = kind + '|' + network;
  // Refused bursts never spend the other customers' pool. Stop immediately,
  // without querying a session, running a route or writing a security event.
  let retry = 0;
  if (network && !await allowed(SHOP_BURST, key, weight)) retry = 10;
  else if (network && !await allowed(SHOP_SUSTAINED, key, weight)) retry = 60;
  else if (!await allowed(SHOP_PRESSURE, kind, weight)) retry = 10;
  if (!retry) return next();
  const error = tooMany();
  return c.json({ success: false, error: error.message, code: error.code }, 429, {
    'Retry-After': String(retry),
    'Cache-Control': 'private, no-store',
  });
}
