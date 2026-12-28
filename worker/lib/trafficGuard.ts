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
import { sha256Hex } from './crypto';
import { LOCAL_LIMITS, StandbyCounters, WorkSlots } from './localAdmission';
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
  if (method === 'POST' && (path === '/api/search/visual/colour' || path === '/api/search/visual/barcode')) return 'search';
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

// Provider failures use bounded, in-memory counters for the affected tier.
// Successful checks keep using the distributed service. Never re-evaluate
// a native refusal with a more permissive local allowance.
const standby = new StandbyCounters();
const assistantSlots = new WorkSlots(8);
const photoSlots = new WorkSlots(3);
const searchSlots = new WorkSlots(16);

function refusal(c: Context<AppContext>, seconds: number) {
  const error = tooMany();
  return c.json({ success: false, error: error.message, code: error.code }, 429, {
    'Retry-After': String(seconds),
    'Cache-Control': 'private, no-store',
  });
}

export async function trafficGuard(c: Context<AppContext>, next: Next) {
  const { SHOP_BURST, SHOP_SUSTAINED, SHOP_PRESSURE } = c.env;
  // Unbound local tools have no peer metadata. A live Cloudflare request
  // still has local protection even if all three bindings are missing.
  if (!SHOP_BURST && !SHOP_SUSTAINED && !SHOP_PRESSURE && !(c.req.raw as Request & { cf?: unknown }).cf) return next();

  const kind = trafficClass(c.req.method, c.req.path, c.req.url);
  const network = networkOf(c.req.header('CF-Connecting-IP'));
  const weight = WEIGHT[kind];
  const key = kind + '|' + network;
  let digest: string | undefined;
  async function allowed(tier: keyof typeof LOCAL_LIMITS): Promise<boolean> {
    const binding = c.env[tier];
    const shared = tier === 'SHOP_PRESSURE';
    if (binding) {
      try {
        const decision = await binding.limit({ key: shared ? kind : key, delta: weight });
        if (typeof decision?.success === 'boolean') return decision.success;
      } catch {
        // No retry storm, remote error payload, or extra D1 event on refusal.
      }
    }
    if (!shared && network && !digest) digest = (await sha256Hex(network)).slice(0, 24);
    return standby.admit(tier, kind, digest ?? '', weight, Date.now());
  }

  // Network denials don't consume the capacity of unrelated customers.
  if (network && !await allowed('SHOP_BURST')) return refusal(c, LOCAL_LIMITS.SHOP_BURST.period);
  if (network && !await allowed('SHOP_SUSTAINED')) return refusal(c, LOCAL_LIMITS.SHOP_SUSTAINED.period);
  if (!await allowed('SHOP_PRESSURE')) return refusal(c, LOCAL_LIMITS.SHOP_PRESSURE.period);

  // Reserve slots only for known costly JSON handlers. Never pool checkout,
  // identity, admin modules, uploads, sockets, webhooks or streaming responses.
  const slots = c.req.method === 'POST' && kind === 'photo' ? photoSlots
    : c.req.method === 'POST' && kind === 'assistant' ? assistantSlots
    : kind === 'search' && (c.req.method === 'GET' || c.req.method === 'POST')
      && c.req.path !== '/api/search/trending' && c.req.path !== '/api/search/visual/status' ? searchSlots
    : null;
  if (!slots) return next();
  const release = slots.acquire(Date.now());
  if (!release) return refusal(c, 3);
  try {
    await next();
  } finally {
    release();
  }
}
