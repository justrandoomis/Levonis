/**
 * WHAT A SEARCH ENGINE IS TOLD ABOUT THIS SHOP.
 *
 * TWO FILES EVERY CRAWLER ASKS FOR, AND THIS SITE HAD NEITHER. PageSpeed's SEO
 * section reports a missing `robots.txt`; Google Search Console reports a
 * missing sitemap by never finding one. Until now `/robots.txt` and
 * `/sitemap.xml` both fell through to the SPA shell, so a crawler asking for
 * robots got an HTML document with a 200 — which several crawlers read as
 * "everything is allowed" and some read as a malformed file.
 *
 * WHY THEY ARE WORKER ROUTES AND NOT FILES IN `public/`. The same built bundle
 * is served on the apex AND on every merchant subdomain. A static
 * `public/robots.txt` would name the PLATFORM's sitemap on `ali3d.levonis-iq
 * .com`, pointing Google at a list of URLs that do not belong to that shop;
 * a static `sitemap.xml` would advertise the whole catalogue as if it were
 * every merchant's. The Host header is what tells them apart and the Host
 * header only reaches the Worker. `worker/routes/manifest.ts` solved exactly
 * this problem for the web manifest, and this follows it deliberately — same
 * reasoning, same failure posture, same per-host shape.
 *
 * THE FAILURE MODE IS A VALID FILE, NEVER A 500. A crawler that gets a 5xx for
 * robots.txt is specified to treat the whole site as disallowed and stop —
 * Google backs off for up to 30 days. So a D1 outage, a missing binding or an
 * unknown host all end at a valid, conservative document with a 200. The same
 * argument the manifest route makes about installability, with a sharper edge:
 * getting this wrong de-indexes the shop.
 */
import { notDemoSql } from '../lib/communityDemo';
import { listing } from '../lib/listing';
import type { Context } from 'hono';
import type { AppContext } from '../lib/types';
import { merchantPublicSql, storePublicSql } from '../lib/merchantApproval';
import { canonicalKey, edgeServe } from '../lib/edgePolicy';


/**
 * ONE HOUR.
 *
 * robots.txt changes when the shape of the site changes, which is rarely, and
 * a crawler re-reads it on its own schedule anyway (Google caches it for about
 * a day regardless of what we say). An hour is short enough that a correction
 * reaches the next crawl of the day and long enough that the Worker is not
 * invoked for every bot on the internet.
 */
export const ROBOTS_CACHE_SECONDS = 3600;

/**
 * FIFTEEN MINUTES for the sitemap, because it names REAL PRODUCTS and the
 * catalogue moves. A product published this morning that a crawler cannot see
 * until tomorrow is a day of the shop's own work sitting unindexed.
 */
export const SITEMAP_CACHE_SECONDS = 900;

/** The most URLs one sitemap document will carry. */
const MAX_SITEMAP_URLS = 2000;

/**
 * THE PATHS NO CRAWLER SHOULD SPEND ITS BUDGET ON, and which must never appear
 * in a search result.
 *
 * `Disallow` is not a security control and is not being used as one — every
 * path below is already refused to a stranger by the Worker's own auth. What
 * it prevents is a crawler burning this site's crawl budget on hundreds of
 * pages that answer 401, and a signed-in-only screen surfacing as a dead
 * result. The admin surface is listed FIRST because it is the one a search
 * result would be most embarrassing for.
 */
const DISALLOWED: readonly string[] = [
  '/api/',
  '/admin',
  '/merchant',
  '/checkout',
  '/cart',
  '/wallet',
  '/settings',
  '/profile',
  '/orders',
  '/auth',
];

/**
 * Whether robots.txt lets a crawler fetch this path on this kind of host —
 * the same rules `robotsRoute` writes (the longer `Allow` wins). The deception
 * gate asks it so a crawler Cloudflare verified, on an allowed path, is never
 * scored and never meets a network block (worker/lib/deception/gate.ts). The
 * decoys are NOT listed in robots.txt: a Disallow line would hand an attacker
 * the list of traps (worker/lib/deception/decoys.ts).
 */
export function robotsAllows(path: string, hostKind: string): boolean {
  if (hostKind !== 'main' && hostKind !== 'merchant') return false;
  if (hostKind === 'main' && path.startsWith('/api/public/v1/')) return true;
  return !DISALLOWED.some((p) => path.startsWith(p));
}

/**
 * The public, indexable surfaces OF THE PLATFORM — the apex only.
 *
 * Only paths a signed-out visitor can actually read. A sitemap that lists a
 * page requiring a session teaches the crawler to distrust the rest of it, and
 * `/warranty` is exactly that trap: it is behind `ProtectedRoute` in
 * src/App.tsx, so it was removed from this list rather than advertised.
 */
const PLATFORM_PATHS: readonly string[] = [
  '/',
  '/products',
  '/offers',
  '/bundles',
  '/compare',
  '/tools',
  '/used-printers',
  '/community',
  '/support',
];

/**
 * A MERCHANT SUBDOMAIN IS A DIFFERENT SITE, AND IT HAS A DIFFERENT MAP.
 *
 * The first version of this file listed `PLATFORM_PATHS` and the whole
 * `products` catalogue on EVERY host, which was wrong twice over and would
 * have been actively harmful:
 *
 *   `/compare`, `/tools`, `/bundles` and the rest are not routes on a merchant
 *   subdomain — src/App.tsx serves the storefront shell there — so each one
 *   would have been a 200 DUPLICATE of the merchant's home page, which is how
 *   a site teaches Google that its pages are interchangeable.
 *
 *   `/product/<slug>` is the PLATFORM's product route. Listing the platform's
 *   entire catalogue under `ali3d.levonis-iq.com` advertises hundreds of URLs
 *   that are not that merchant's, on a hostname that is.
 *
 * A merchant's own storefront is its home page and its own published products
 * at `/p/<slug>`, and nothing else.
 */
const MERCHANT_PATHS: readonly string[] = ['/'];

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * The origin to write absolute URLs against — AND IT IS NOT `trustedOrigin`.
 *
 * `worker/lib/appOrigin.ts` deliberately answers the APEX for a merchant host
 * whenever `APP_ORIGIN` is configured, because its job is where a token-bearing
 * link must leave through. That rule is exactly wrong here: a sitemap served at
 * `https://ali3d.levonis-iq.com/sitemap.xml` that lists `https://levonis-iq.com`
 * URLs is a CROSS-SITE sitemap, and Google ignores every entry in one. The
 * sitemap protocol requires each `<loc>` to share the host the file was fetched
 * from.
 *
 * So a merchant names ITSELF, from the request.
 *
 * The apex still prefers `APP_ORIGIN`, because `classifyHost` calls both
 * `levonis-iq.com` and `www.levonis-iq.com` `main`: listing the `www` variant
 * would advertise a second copy of every URL and split the shop's ranking
 * between two hostnames.
 */
function originOf(c: Context<AppContext>): string {
  const host = c.get('host');
  try {
    if (host.kind === 'merchant') return new URL(c.req.url).origin;
    const configured = (c.env.APP_ORIGIN || '').trim().replace(/\/+$/, '');
    return configured || new URL(c.req.url).origin;
  } catch {
    return '';
  }
}

export function robotsRoute(c: Context<AppContext>): Response {
  const host = c.get('host');
  const origin = originOf(c);
  const lines: string[] = ['User-agent: *'];

  /**
   * A NON-STOREFRONT HOST IS NOT INDEXED AT ALL.
   *
   * `system` is studio.levonis-iq.com and its siblings — an application, not a
   * shop, with no pages worth a search result. `foreign` is a workers.dev URL,
   * a preview deployment or a spoofed Host; indexing any of those would put a
   * DUPLICATE of the whole shop in Google under a hostname the owner does not
   * control, which is the classic way a staging URL outranks the real site.
   */
  if (host.kind !== 'main' && host.kind !== 'merchant') {
    lines.push('Disallow: /');
    return new Response(`${lines.join('\n')}\n`, {
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': `public, max-age=${ROBOTS_CACHE_SECONDS}`,
      },
    });
  }

  // The public read-only API (worker/routes/publicApi.ts) is MEANT to be
  // fetched by agents and tools, so it is carved out of `/api/` — `Allow` is
  // the longer match, which is the rule robots parsers apply. The main site
  // only: a store's host does not serve it.
  if (host.kind === 'main') lines.push('Allow: /api/public/v1/');
  for (const path of DISALLOWED) lines.push(`Disallow: ${path}`);
  // Crawl-delay is deliberately absent: Google ignores it, and the shops that
  // honour it are the ones whose traffic this site wants.
  if (origin) {
    lines.push('');
    lines.push(`Sitemap: ${origin}/sitemap.xml`);
  }
  return new Response(`${lines.join('\n')}\n`, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': `public, max-age=${ROBOTS_CACHE_SECONDS}`,
    },
  });
}

interface SitemapRow {
  slug: string;
  updated_at: string | null;
}

/**
 * `<lastmod>` only when the row actually carries a date a crawler can parse.
 * An invented or malformed one is worse than none: Google warns on it and, on
 * repeat, stops trusting the lastmod of the whole file — which is the signal
 * that makes a sitemap worth serving in the first place.
 */
function lastmodOf(raw: string | null): string {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString().slice(0, 10);
}

export async function sitemapRoute(c: Context<AppContext>): Promise<Response> {
  const host = c.get('host');
  const origin = originOf(c);
  const urls: { loc: string; lastmod: string; priority: string }[] = [];

  const answer = () => {
    const body =
      `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
      urls
        .map(
          (u) =>
            `  <url><loc>${xmlEscape(u.loc)}</loc>` +
            (u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : '') +
            `<priority>${u.priority}</priority></url>`
        )
        .join('\n') +
      `\n</urlset>\n`;
    return new Response(body, {
      headers: {
        'Content-Type': 'application/xml; charset=utf-8',
        'Cache-Control': `public, max-age=${SITEMAP_CACHE_SECONDS}`,
      },
    });
  };

  // Same rule as robots: a host that is not a storefront advertises nothing.
  // An EMPTY urlset, not a 404 — a 404 here is a Search Console error the
  // owner would have to go and dismiss, for a host that was never meant to be
  // listed.
  if (!origin || (host.kind !== 'main' && host.kind !== 'merchant')) return answer();

  const merchant = host.kind === 'merchant' && host.slug ? host.slug : '';
  for (const path of merchant ? MERCHANT_PATHS : PLATFORM_PATHS) {
    urls.push({ loc: `${origin}${path}`, lastmod: '', priority: path === '/' ? '1.0' : '0.7' });
  }

  /**
   * THE CATALOGUE — this host's own, and never the other one's.
   *
   * Contained on purpose: a sitemap that 500s is a Search Console error, and a
   * sitemap missing its products is still a valid sitemap that lists the
   * shop's main pages. So a D1 failure degrades to the paths above rather than
   * taking the document down.
   */
  try {
    if (merchant) {
      // Scoped through `merchant_stores.slug`, and narrowed by the SAME
      // `lifecycle = 'active' AND status = 'active'` pair the storefront's own
      // listing uses (worker/routes/storefront.ts) — a sitemap that advertises
      // a draft is a sitemap that advertises a 404.
      // …and never for a store the public may not see (suspended, its
      // merchant suspended, or — push 1.4 — its merchant not approved): its
      // page is «المتجر غير متاح حاليًا», so its products are not served
      // anywhere, a sitemap included (owner decision 2026-09-24). On a
      // database without 0204 the read fails and the catch below serves the
      // sitemap without products — closed (C11).
      const { results } = await c.env.DB.prepare(
        `SELECT p.slug AS slug, p.updated_at AS updated_at
           FROM community_products p
           JOIN merchant_stores s ON s.id = p.store_id
           JOIN community_merchants m ON m.id = s.merchant_id
          WHERE s.slug = ? AND p.lifecycle = 'active' AND p.status = 'active' AND p.slug <> ''
            AND ${storePublicSql('s')} AND ${merchantPublicSql('m')}
            AND ${notDemoSql('s.id')} AND ${notDemoSql('p.id')}
          ORDER BY p.updated_at DESC
          LIMIT ${MAX_SITEMAP_URLS}`
      )
        .bind(merchant)
        .all<SitemapRow>();
      for (const row of results ?? []) {
        const slug = String(row.slug ?? '').trim();
        if (!slug) continue;
        urls.push({
          loc: `${origin}/p/${encodeURIComponent(slug)}`,
          lastmod: lastmodOf(row.updated_at),
          priority: '0.8',
        });
      }
    } else {
      const { results } = await c.env.DB.prepare(
        `SELECT slug, updated_at FROM products
          WHERE ${(await listing(c.env.DB)).visible('products')} AND slug <> ''
          ORDER BY updated_at DESC
          LIMIT ${MAX_SITEMAP_URLS}`
      ).all<SitemapRow>();
      for (const row of results ?? []) {
        const slug = String(row.slug ?? '').trim();
        if (!slug) continue;
        urls.push({
          loc: `${origin}/product/${encodeURIComponent(slug)}`,
          lastmod: lastmodOf(row.updated_at),
          priority: '0.8',
        });
      }
    }
  } catch (e) {
    console.error('sitemap: product read failed', e instanceof Error ? e.message : e);
  }

  return answer();
}

/**
 * THE SITEMAP, KEPT IN THE COLO (security round 2026-12-02, DECISIONS row 384).
 *
 * `/sitemap.xml` is the same bytes for every caller on a host, arrives in
 * bursts from every crawler on the internet, and read up to 2,000 product
 * rows from D1 on each one — on the apex and on every store subdomain. It is
 * now answered from the colo's cache under the host's own key for its
 * declared fifteen minutes, refreshed in the background for an hour after
 * (`edgeServe`, the anonymous catalogue's ladder); a new product reaches it
 * within that window, as it already did for any crawler honouring the header.
 */
export const SITEMAP_LIFETIME = { maxAge: SITEMAP_CACHE_SECONDS, sMaxAge: SITEMAP_CACHE_SECONDS, staleWhileRevalidate: 3600 };

export function cachedSitemapRoute(c: Context<AppContext>): Promise<Response> {
  return edgeServe(
    c,
    {
      key: canonicalKey(c.req.url, [], c.req.header('Host')),
      lifetime: SITEMAP_LIFETIME,
      cacheControl: `public, max-age=${SITEMAP_CACHE_SECONDS}`,
    },
    () => sitemapRoute(c)
  );
}
