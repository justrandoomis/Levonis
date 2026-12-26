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
import { absoluteImageUrl } from '../lib/socialPreview';
import { canonicalProductMediaUrl } from '../lib/productModel';
import { listing } from '../lib/listing';
import type { Context } from 'hono';
import type { AppContext } from '../lib/types';
import { merchantPublicSql, storePublicSql } from '../lib/merchantApproval';
import { canonicalKey, edgeServe } from '../lib/edgePolicy';
import { PLATFORM_NAME } from '../lib/webManifest';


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
  // `/auth` WAS HERE until the PageSpeed round (2026-12-13). It is the public
  // sign-in and sign-up page — a stranger reads it without a session, so it
  // never answered 401 — and Disallowing it made Lighthouse fail «Page is
  // blocked from indexing» (SEO 63) on it. Its API (`/api/auth/*`) is still
  // covered by `/api/` above; every truly private screen stays listed.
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
  '/policies',
  '/support',
  '/categories',
  '/categories/printers',
  '/categories/printing-materials/fdm-materials',
  '/iraq/catalog',
  '/iraq/printers',
  '/iraq/filament',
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
  const urls: { loc: string; lastmod: string; priority: string; image?: string }[] = [];

  const answer = () => {
    const body =
      `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n` +
      urls
        .map(
          (u) =>
            `  <url><loc>${xmlEscape(u.loc)}</loc>` +
            (u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : '') +
            `<priority>${u.priority}</priority>` +
            (u.image ? `<image:image><image:loc>${xmlEscape(u.image)}</image:loc></image:image>` : '') + `</url>`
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
  const page = c.req.path === '/sitemap.xml' ? 0 : Number(/^\/sitemap\/([1-9]\d{0,4})\.xml$/.exec(c.req.path)?.[1]);
  if (!Number.isInteger(page)) return new Response(null, {status:404});
  if (page <= 1) for (const path of merchant ? MERCHANT_PATHS : PLATFORM_PATHS) {
    urls.push({ loc: `${origin}${path}`, lastmod: '', priority: path === '/' ? '1.0' : '0.7' });
  }

  try {
    const policy = merchant ? null : await listing(c.env.DB);
    const from = merchant ? `FROM community_products p
      JOIN merchant_stores s ON s.id = p.store_id
      JOIN community_merchants m ON m.id = s.merchant_id
      WHERE s.slug = ? AND p.lifecycle = 'active' AND p.status = 'active'
        AND ${storePublicSql('s')} AND ${merchantPublicSql('m')}
        AND ${notDemoSql('s.id')} AND ${notDemoSql('p.id')}`
      : `FROM products p WHERE ${policy!.visible('p')}
         AND (COALESCE(p.composition,'') = '' OR (${policy!.sellable('p')}))`;
    const statement = c.env.DB.prepare(`SELECT p.slug, p.updated_at,
      ${merchant ? "''" : 'p.composition'} AS composition, COUNT(*) OVER () AS total,
      ${merchant ? "''" : `CASE WHEN p.light_image LIKE '/files/%' THEN p.light_image
        WHEN json_valid(p.images) THEN COALESCE(json_extract(p.images,'$[0].url'),json_extract(p.images,'$[0]')) END`} AS lead
      ${from} AND TRIM(p.slug) <> ''
      ORDER BY p.updated_at DESC, p.id ASC LIMIT ${MAX_SITEMAP_URLS} OFFSET ?`);
    const offset = Math.max(0, page - 1) * MAX_SITEMAP_URLS;
    const { results } = await (merchant ? statement.bind(merchant, offset) : statement.bind(offset))
      .all<SitemapRow & { total: number; composition: string; lead: string | null }>();
    const total = results?.[0]?.total || 0;
    if (page && !total) return new Response(null, {status:404});
    if (!page && total > MAX_SITEMAP_URLS) {
      const pages = Array.from({length: Math.ceil(total / MAX_SITEMAP_URLS)}, (_, i) =>
        `<sitemap><loc>${xmlEscape(origin)}/sitemap/${i+1}.xml</loc></sitemap>`).join('\n');
      return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${pages}</sitemapindex>`, {
        headers: {'Content-Type':'application/xml; charset=utf-8','Cache-Control':`public, max-age=${SITEMAP_CACHE_SECONDS}`},
      });
    }
    for (const row of results ?? []) {
      const prefix = merchant ? 'p' : row.composition ? 'bundles' : 'product';
      const image = absoluteImageUrl(canonicalProductMediaUrl(row.lead),origin);
      urls.push({loc:`${origin}/${prefix}/${encodeURIComponent(row.slug)}`, lastmod:lastmodOf(row.updated_at), priority:'0.8',image});
    }
  } catch (e) {
    console.error('sitemap: product read failed', e instanceof Error ? e.message : e);
    if (page) return new Response(null, {status:503, headers:{'Retry-After':'60'}});
    const fallback = answer();
    fallback.headers.set('Cache-Control', 'no-store');
    return fallback;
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

// =========================================================================
// llms.txt — the shop in Markdown, for the AI assistants that answer
// questions about it (PageSpeed round 2026-12-13).
// =========================================================================

/**
 * THE THIRD FILE A ROBOT ASKS FOR, AND IT GOT THE SHELL TOO.
 *
 * `/llms.txt` (https://llmstxt.org) is where an AI assistant or agent looks
 * for a short Markdown summary of a site before it reads any page. Like
 * robots.txt before worker/routes/seo.ts existed, it fell through to the
 * asset layer's `not_found_handling` and came back as index.html with a 200 —
 * an assistant reading «<!doctype html>…» as the shop's own description, and
 * Lighthouse's Agentic Browsing section failing on every page because of it.
 *
 * WHAT IT SAYS, AND WHERE EACH FACT COMES FROM. Nothing here is invented: the
 * description is the document's own meta description (index.html) in
 * English — without its «resin», which the shop no longer sells (owner,
 * 2026-12-01, docs/CUSTOMER_REPLY_GUIDE.md §4) — the Levo Community line is the public API's own `/context`
 * (worker/lib/publicApi/meta.ts), and the languages, currency and "orders on
 * the website only" lines are the shop's rules in docs/CUSTOMER_REPLY_GUIDE.md.
 * NO PRICES, NO STOCK, NO DATES: those move every day, an llms.txt is cached
 * by whoever reads it for as long as they like, and a stale price quoted by an
 * assistant is a customer arguing with the shop. The live numbers are one link
 * away, in the public API, which is exactly what the last section points to.
 *
 * THE LINKS are the public pages a signed-out visitor can read (the sitemap's
 * list plus the category map, the printer finder, trade-in and the policies)
 * and the public API's two entry points. `/warranty` is not listed for the
 * reason `PLATFORM_PATHS` gives: it is behind a sign-in.
 *
 * ONLY THE APEX HAS ONE. A merchant subdomain is a different shop with its own
 * name and its own few pages (`MERCHANT_PATHS` is just `/`); the platform's
 * summary there would describe the wrong shop, and the public API it points to
 * answers 404 on a store's host by design (worker/routes/publicApi.ts). Writing
 * a per-store summary would need a database read for a file almost nobody asks
 * a store for, so a store's host — like `system` and `foreign` hosts — answers
 * an honest 404, which Lighthouse and every llms.txt reader treat as "this site
 * has none" rather than as a fault.
 */
export const LLMS_CACHE_SECONDS = ROBOTS_CACHE_SECONDS;

/** The public pages llms.txt links, grouped as they are on the site. */
const LLMS_SECTIONS: readonly { heading: string; links: readonly [path: string, label: string, note?: string][] }[] = [
  {
    heading: 'Shop',
    links: [
      ['/', 'Home', 'offers, what is in stock now and the newest products'],
      ['/products', 'All products'],
      ['/categories', 'Categories', 'printers, filament, spare parts and accessories'],
      ['/categories/printers', '3D printers'],
      ['/iraq/printers', 'Printer prices, starting budgets and exact packages in Iraq'],
      ['/product/snapmaker-u1?v=o%3Au1', 'Snapmaker U1', 'check this direct-sale selection for the current price and eligibility for the automatic SNAPU1 coupon'],
      ['/iraq/filament', 'Filament by material, pack, colour and net weight in Iraq'],
      ['/offers', 'Offers'],
      ['/bundles', 'Bundles', 'products sold together'],
      ['/used-printers', 'Used, refurbished and open-box printers', 'each item states its condition and warranty'],
      ['/compare', 'Compare products side by side'],
      ['/printer-finder', 'Printer finder', 'a few questions that suggest a printer'],
      ['/tools', 'Print price calculator'],
      ['/trade-in', 'Trade in your device'],
    ],
  },
  {
    heading: 'Community',
    links: [['/community', 'Levo Community', 'a marketplace of independent printing shops']],
  },
  {
    heading: 'Help',
    links: [
      ['/support', 'Support'],
      ['/policies', 'Policies', 'ordering, payment, delivery, returns and warranty'],
    ],
  },
  {
    heading: 'For AI agents and developers',
    links: [
      [
        '/api/public/v1/context',
        'Public API: start here',
        'read-only, no authentication, exactly what a signed-out visitor sees, with live prices',
      ],
      ['/api/public/v1/openapi.json', 'OpenAPI 3.1 description of the public API'],
      ['/iraq/offers.json', 'Current direct-sale offers by selection', 'follow next for additional products. When promotion is present, price includes the automatic coupon once for an eligible order without another code. Delivery is separate.'],
      ['/sitemap.xml', 'Sitemap', 'every public page and product'],
    ],
  },
];

/** The document itself — exported so the test reads the same text the route serves. */
export function llmsTxtBody(origin: string): string {
  const out: string[] = [
    `# ${PLATFORM_NAME}`,
    '',
    `> ${PLATFORM_NAME} (levonis-iq.com) is a 3D printing store in Iraq: 3D printers, filament, ` +
      'spare parts and accessories, and a print-on-demand service, with delivery inside Iraq. It also hosts ' +
      'Levo Community, a marketplace of independent printing shops.',
    '',
    'The site is in Arabic first, and also in English and Central Kurdish (Sorani). Prices are in Iraqi dinars ' +
      '(IQD) and change often, so read them from the site or the public API rather than from a copy. Orders are ' +
      'placed on the website.',
  ];
  for (const section of LLMS_SECTIONS) {
    out.push('', `## ${section.heading}`, '');
    for (const [path, label, note] of section.links) {
      out.push(`- [${label}](${origin}${path})${note ? `: ${note}` : ''}`);
    }
  }
  return `${out.join('\n')}\n`;
}

export function llmsTxtRoute(c: Context<AppContext>): Response {
  const host = c.get('host');
  const origin = originOf(c);
  if (host.kind !== 'main' || !origin) {
    return new Response('Not found\n', {
      status: 404,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': `public, max-age=${LLMS_CACHE_SECONDS}`,
      },
    });
  }
  return new Response(llmsTxtBody(origin), {
    headers: {
      // text/plain, not text/markdown: a browser opening the link shows it
      // instead of downloading it, and every llms.txt reader accepts both.
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': `public, max-age=${LLMS_CACHE_SECONDS}`,
    },
  });
}

/**
 * `/.well-known/*` — AN HONEST 404 FOR EVERY WELL-KNOWN NAME THIS SITE DOES NOT
 * SERVE (PageSpeed round 2026-12-13).
 *
 * The asset layer answered every one of them with index.html at 200, so a
 * client probing `/.well-known/ard.json` (agent resource discovery), the
 * legacy `/.well-known/ai-catalog.json`, `security.txt`,
 * `apple-app-site-association`, `assetlinks.json` or `change-password` was
 * handed the shop's HTML and told it was the file. Lighthouse reads the first
 * two and fails "ARD manifest is invalid — malformed JSON" on every page.
 *
 * WHY A 404 AND NOT AN ARD MANIFEST. A manifest would list the agent-facing
 * resources the site offers — and the only one is the public API, which
 * `/llms.txt` above and `/api/public/v1/` already describe in the two formats
 * agents actually read. Publishing a second catalogue of the same single
 * resource in a draft format adds a document to keep in step and no reader.
 * A 404 with no `rel="ard"` link and no `Agentmap:` line is, by the ARD
 * rules, "this site has no manifest": not applicable, not a fault.
 *
 * NOTHING ELSE LIVES HERE. Before this route there was no `/.well-known` file
 * in `public/` and no route for one (checked when it was added), so the 404
 * takes nothing away. If one is ever needed, register its exact path ABOVE
 * this catch-all in worker/index.ts.
 */
export function wellKnownNotFoundRoute(): Response {
  return new Response('Not found\n', {
    status: 404,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': `public, max-age=${ROBOTS_CACHE_SECONDS}`,
    },
  });
}
