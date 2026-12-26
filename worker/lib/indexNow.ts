import type { Context } from 'hono';
import type { AppContext } from './types';
import { visibleProductBySlug } from './listing';

// The verification file is public by design. Only enable for the confirmed live origin.
const origin = 'https://levonis-iq.com';
export function indexKey(c: Context<AppContext>) {
  const key = c.env.INDEXNOW_KEY;
  return c.env.APP_ORIGIN?.replace(/\/$/, '') === origin && key && /^[A-Za-z0-9-]{8,128}$/.test(key) ? key : null;
}
export function indexVerification(c: Context<AppContext>) {
  const key = indexKey(c);
  if (!key || c.get('host').kind !== 'main' || new URL(c.req.url).origin !== origin) return new Response(null, { status: 404 });
  return new Response(key, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Robots-Tag': 'noindex' } });
}

const sent = new Map<string, number>();
export async function notifyIndexNow(key: string, urls: string[], send: typeof fetch = fetch, now = Date.now()) {
  const unique = [...new Set(urls)].filter((u) => u.startsWith(origin + '/product/') && (sent.get(u) ?? 0) <= now).slice(0, 50);
  if (!unique.length) return;
  while (sent.size > 2000) sent.delete(sent.keys().next().value!);
  for (const u of unique) sent.set(u, now + 60_000);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await send('https://api.indexnow.org/indexnow', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(3000),
        body: JSON.stringify({ host: 'levonis-iq.com', key, keyLocation: origin + '/indexnow.txt', urlList: unique }),
      });
      if (response.ok) return;
      if (response.status < 500) break;
    } catch {
      /* bounded retry for transport failure */
    }
    if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 300));
  }
  console.warn('IndexNow submission unavailable');
}

export async function changedPublicProduct(c: Context<AppContext>, slug: string) {
  const key = indexKey(c);
  if (!key || !slug || c.get('host').kind !== 'main') return;
  const row = await visibleProductBySlug(c.env.DB, slug);
  if (row && !row.composition) await notifyIndexNow(key, [origin + '/product/' + encodeURIComponent(slug)]);
}
