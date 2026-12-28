/**
 * The browser-side lock: Content-Security-Policy and HSTS.
 *
 * The same SPA bundle answers the apex and every merchant subdomain, with one
 * parent-domain cookie. React escapes what merchants type; this policy is what
 * holds if that ever fails — so the tests are written as "what would an
 * injected script be allowed to do", not as a string comparison.
 *
 * The print documents carry their own policy naming their one inline script
 * by hash. The hash and the script are pinned together here so neither can
 * change without the other.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import type { AppContext } from '../worker/lib/types';
import { securityHeaders } from '../worker/lib/http';
import {
  AUTO_PRINT_SCRIPT,
  AUTO_PRINT_SCRIPT_HASH,
  CLOUDFLARE_INSIGHTS_BEACON,
  CLOUDFLARE_INSIGHTS_SCRIPT,
  GOOGLE_SIGNIN_ORIGIN,
  GOOGLE_SIGNIN_SCRIPT,
  META_PIXEL_BEACON,
  META_PIXEL_SCRIPT,
  META_PIXEL_SCRIPT_SOURCES,
  TURNSTILE_ORIGIN,
  STATIC_SECURITY_HEADERS,
  STRICT_TRANSPORT_SECURITY,
  asDocument,
  assetHeadersFile,
  ASSET_CACHE_CONTROL,
  documentCsp,
  spaCsp,
  THEME_BOOT_SCRIPT_HASH,
} from '../worker/lib/securityPolicy';
import { renderWarrantyDoc, type WarrantyDocData } from '../worker/lib/warrantyDoc';
import { renderPurchaseReceipt, type PurchaseReceiptData } from '../worker/lib/receipts';
import { DEFAULT_WARRANTY_CONFIG } from '../worker/lib/warrantyConfig';
import { DECOY_WORKER_FIRST } from '../worker/lib/deception/decoys';
import { PUBLIC_PAGE_OPENINGS } from '../worker/lib/socialPreview';
import { META_PIXEL_SCRIPT_URL } from '../src/lib/metaPixel';

/** The source list of one directive, or null when the policy does not set it. */
function directive(csp: string, name: string): string[] | null {
  const part = csp
    .split(';')
    .map((s) => s.trim())
    .find((s) => s === name || s.startsWith(name + ' '));
  if (part === undefined) return null;
  return part.slice(name.length).trim().split(/\s+/).filter(Boolean);
}

/**
 * Would a script-src list admit this https URL on its first request? CSP3
 * host-source matching for the sources this policy uses: an origin admits its
 * whole host; a source with a path admits that exact path, or — when the path
 * ends in `/` — everything under it. The query never matters.
 */
function admits(sources: readonly string[], href: string): boolean {
  const url = new URL(href);
  return sources.some((s) => {
    if (!/^https:\/\//.test(s)) return false;
    const src = new URL(s);
    if (src.host !== url.host) return false;
    const path = s.slice(src.origin.length);
    if (path === '' || path === '/') return true;
    return path.endsWith('/') ? url.pathname.startsWith(path) : url.pathname === path;
  });
}

const ROOT = 'levonis-iq.com';
const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// ------------------------------------------------------------ the SPA policy

test('an injected inline or eval script is refused — the lock that holds when escaping fails', () => {
  const script = directive(spaCsp(), 'script-src');
  assert.ok(script, 'script-src is set');
  assert.ok(!script.includes("'unsafe-inline'"), 'no inline script');
  assert.ok(!script.includes("'unsafe-eval'"), 'no eval');
  assert.ok(!script.includes('*') && !script.includes('https:'), 'no wildcard script origin');
  // The one inline script the SPA carries is admitted by its HASH (the pre-paint
  // theme script, index.html) — a hash admits those exact bytes and nothing
  // else, so an injected script is still refused. tests/themeSystem.test.ts
  // holds the hash to the script.
  assert.deepEqual(script, ["'self'", `'${THEME_BOOT_SCRIPT_HASH}'`, GOOGLE_SIGNIN_SCRIPT, CLOUDFLARE_INSIGHTS_SCRIPT, ...META_PIXEL_SCRIPT_SOURCES, TURNSTILE_ORIGIN]);
  assert.match(THEME_BOOT_SCRIPT_HASH, /^sha256-[A-Za-z0-9+/]{43}=$/);
});

test("Cloudflare's edge-injected analytics beacon may load and report — found refused by the first live run", () => {
  // Nothing in the repository loads beacon.min.js: the zone's Web Analytics
  // setting makes the edge inject it into every HTML response. Refusing it
  // (as the first policy did) silently blinded the owner's analytics.
  const csp = spaCsp();
  assert.ok(directive(csp, 'script-src')?.includes(CLOUDFLARE_INSIGHTS_SCRIPT), 'the script may load');
  assert.ok(directive(csp, 'connect-src')?.includes(CLOUDFLARE_INSIGHTS_BEACON), 'the beacon may report');
  // …and the allowance is exactly those two origins — never a Cloudflare wildcard.
  assert.equal(CLOUDFLARE_INSIGHTS_SCRIPT, 'https://static.cloudflareinsights.com');
  assert.equal(CLOUDFLARE_INSIGHTS_BEACON, 'https://cloudflareinsights.com');
  assert.ok(!csp.includes('*.cloudflare'), 'no wildcard');
});

test('the Meta Pixel may load its script and report — exactly those two origins, nothing inline', () => {
  // src/lib/metaPixel.ts adds fbevents.js from the app's own module: an origin
  // in script-src, no 'unsafe-inline' (Meta's snippet is inline; it is not used).
  const csp = spaCsp();
  const script = directive(csp, 'script-src') ?? [];
  assert.ok(admits(script, META_PIXEL_SCRIPT_URL), 'fbevents.js may load');
  assert.ok(admits(script, `${META_PIXEL_SCRIPT}/signals/config/1234567890?v=2.9.250&r=stable`), 'its configuration may load');
  assert.ok(admits(script, `${META_PIXEL_SCRIPT}/signals/plugins/identity.js?v=2.9.250`), 'its plugins may load');
  assert.ok(directive(csp, 'connect-src')?.includes(META_PIXEL_BEACON), 'page views may be reported');
  assert.equal(META_PIXEL_SCRIPT, 'https://connect.facebook.net');
  assert.equal(META_PIXEL_BEACON, 'https://www.facebook.com');
  assert.ok(!csp.includes('*.facebook') && !csp.includes('*.fbcdn'), 'no Meta wildcard');
  assert.ok(!directive(csp, 'frame-src')?.some((s) => s.includes('facebook')), 'Meta may not be framed');
});

test('Google sign-in keeps working: its client may load, its origin frame and connect', () => {
  const csp = spaCsp();
  // The URL @react-oauth/google injects — read from the package, so an upgrade
  // that moves it fails here rather than on the sign-in page.
  const pkg = readFileSync(join(ROOT_DIR, 'node_modules/@react-oauth/google/dist/index.esm.js'), 'utf8');
  const loaded = pkg.match(/https:\/\/accounts\.google\.com\/gsi\/client/g) ?? [];
  assert.ok(loaded.length > 0, '@react-oauth/google still loads gsi/client');
  assert.ok(admits(directive(csp, 'script-src') ?? [], 'https://accounts.google.com/gsi/client'), 'script-src admits gsi/client');
  for (const name of ['frame-src', 'connect-src']) {
    assert.ok(directive(csp, name)?.includes(GOOGLE_SIGNIN_ORIGIN), name);
  }
});

test('script-src names files, not the third-party origins that serve other scripts (sec-inj, 2026-12-02)', () => {
  // An origin admits every script it serves: another SDK, or a JSONP callback
  // endpoint, is then a gadget that turns an HTML injection into running code.
  // Regression: the policy named https://accounts.google.com and
  // https://connect.facebook.net whole.
  const script = directive(spaCsp(), 'script-src') ?? [];
  for (const gadget of [
    'https://accounts.google.com/o/oauth2/revoke?callback=alert',
    'https://accounts.google.com/ServiceLogin',
    'https://connect.facebook.net/en_US/sdk.js',
    'https://connect.facebook.net/en_US/messenger.Extensions.js',
  ]) {
    assert.ok(!admits(script, gadget), `${gadget} must not be loadable`);
  }
  assert.ok(!script.includes(GOOGLE_SIGNIN_ORIGIN), 'Google origin is not whole in script-src');
  assert.ok(!script.includes(META_PIXEL_SCRIPT), 'Meta origin is not whole in script-src');
});

test('product media may come from any HTTPS vendor CDN; previews from blob: and data:', () => {
  const csp = spaCsp();
  const img = directive(csp, 'img-src') ?? [];
  for (const s of ['https:', 'data:', 'blob:', "'self'"]) assert.ok(img.includes(s), `img-src ${s}`);
  assert.ok(directive(csp, 'media-src')?.includes('https:'), 'media-src https:');
  assert.ok(!img.includes('http:'), 'never plain http');
});

test('the page cannot be framed, re-based, made to submit elsewhere or host plugins', () => {
  const csp = spaCsp();
  assert.deepEqual(directive(csp, 'frame-ancestors'), ["'none'"]);
  assert.deepEqual(directive(csp, 'base-uri'), ["'self'"]);
  assert.deepEqual(directive(csp, 'form-action'), ["'self'"]);
  assert.deepEqual(directive(csp, 'object-src'), ["'none'"]);
});

test('the app talks only to itself (plus Google sign-in, the analytics beacon and the Meta Pixel)', () => {
  assert.deepEqual(directive(spaCsp(), 'connect-src'), [
    "'self'", 'blob:', GOOGLE_SIGNIN_ORIGIN, CLOUDFLARE_INSIGHTS_BEACON, META_PIXEL_BEACON,
    // The chat's live connection, for a Safari whose 'self' does not match wss: (row 390).
    'wss://levonis-iq.com/api/chats/live', 'wss://levonis-iq.com/api/admin/chats/live',
  ]);
});

test('a WebSocket may be opened to the two chat addresses and nowhere else: no bare scheme, no wildcard, no other host', () => {
  const sockets = (directive(spaCsp(), 'connect-src') ?? []).filter((s) => /^wss?:/.test(s));
  assert.equal(sockets.length, 2);
  for (const s of sockets) {
    const u = new URL(s);
    assert.equal(u.protocol, 'wss:');
    assert.equal(u.host, 'levonis-iq.com');
    assert.match(u.pathname, /^\/api\/(admin\/)?chats\/live$/);
  }
  assert.ok(!documentCsp().includes('wss:'), 'a printed document opens no socket');
});

test('THE FONTS ARE OURS (P1a): no Google Fonts origin anywhere in the SPA policy', () => {
  // The measured reason: every first paint waited on fonts.googleapis.com —
  // home LCP 4.96 s with the link, 2.63 s without (docs/PERFORMANCE_LOG.md).
  // Cairo and IBM Plex Mono are served from /fonts/, which 'self' admits, so
  // an entry for either origin here would be a regression to that dependency.
  const csp = spaCsp();
  assert.ok(!csp.includes('fonts.googleapis.com'), 'fonts.googleapis.com is back in the SPA policy');
  assert.ok(!csp.includes('fonts.gstatic.com'), 'fonts.gstatic.com is back in the SPA policy');
  assert.deepEqual(directive(csp, 'font-src'), ["'self'", 'data:']);
  assert.deepEqual(directive(csp, 'style-src'), ["'self'", "'unsafe-inline'", GOOGLE_SIGNIN_ORIGIN]);
  // The print documents are a different surface and still link Google (see
  // documentCsp); that allowance must not leak back into the SPA's.
  assert.ok(directive(documentCsp(), 'font-src')?.includes('https://fonts.gstatic.com'));
});

// ------------------------------------------------------ the document policy

test('the auto-print hook is the one inline script, and its hash is pinned to it', () => {
  const expected = createHash('sha256').update(AUTO_PRINT_SCRIPT, 'utf8').digest('base64');
  assert.equal(AUTO_PRINT_SCRIPT_HASH, `sha256-${expected}`);
  // Hash only — no 'self', no 'unsafe-inline': nothing but that script runs.
  assert.deepEqual(directive(documentCsp(), 'script-src'), [`'${AUTO_PRINT_SCRIPT_HASH}'`]);
  assert.deepEqual(directive(documentCsp(), 'frame-ancestors'), ["'none'"]);
});

const DOC: WarrantyDocData = {
  receipt_no: 'WR-2026-0902-001',
  issued_date: '2026-09-02T00:00:00.000Z',
  status: 'active',
  customer: { name: 'أسامة محمود', address: 'بغداد، أبو غريب', phone: '07802969048', email: '' },
  product: {
    description: 'Gigabyte GeForce RTX 5070 Ti AERO 16GB',
    model: '5070 Ti AERO 16GB',
    serial: 'SN-260601014148',
    price_iqd: 1_850_000,
    purchase_date: '2026-09-02T00:00:00.000Z',
    order_receipt_no: 'INV-2026-0902-001',
  },
  warranty: {
    months: 12,
    type: 'ضمان Levonis',
    coverage: 'يغطي عيوب التصنيع.',
    start_at: '2026-09-02T00:00:00.000Z',
    end_at: '2027-09-02T00:00:00.000Z',
  },
  terms: DEFAULT_WARRANTY_CONFIG.terms,
  retailer: DEFAULT_WARRANTY_CONFIG.retailer,
  verify_url: 'https://levonis-iq.com/warranty/WR-2026-0902-001',
  chain: { replaces: null, replaced_by: null },
};

const RECEIPT: PurchaseReceiptData = {
  order_id: 'ORD-ABC123',
  invoice_no: 'INV-0007',
  created_at: '2026-03-01T10:30:00.000Z',
  customer_name: 'أحمد الجبوري',
  phone: '07701234567',
  governorate: 'بغداد',
  area: 'الجادرية',
  address: 'شارع 62',
  landmark: '',
  notes: '',
  lines: [{ name: 'PLA Basic', variant: 'أسود', qty: 1, unit_iqd: 20_000, line_iqd: 20_000 }],
  adjustments: [],
  subtotal_iqd: 20_000,
  shipping_iqd: 5_000,
  total_iqd: 25_000,
  due_on_delivery_iqd: 25_000,
  payment_method: 'cash',
  shipping_type_label: 'شحن مباشر',
  support_code: '',
};

const count = (html: string, needle: string) => html.split(needle).length - 1;

test('the documents emit exactly that script — so the hash matches what the browser sees', () => {
  for (const [name, html] of [
    ['warranty', renderWarrantyDoc(DOC, 'ar', true)],
    ['receipt', renderPurchaseReceipt(RECEIPT, 'ar', true)],
  ] as const) {
    assert.ok(html.includes(`<script>${AUTO_PRINT_SCRIPT}</script>`), `${name} carries the pinned script`);
    assert.equal(count(html, '<script'), 1, `${name}: one inline script, no other`);
  }
  assert.equal(count(renderWarrantyDoc(DOC, 'ar', false), '<script'), 0, 'no script unless printing');
  assert.equal(count(renderPurchaseReceipt(RECEIPT, 'ar', false), '<script'), 0);
});

// ------------------------------------------------- the middleware, end to end

function appWith(env: Record<string, string>) {
  const app = new Hono<AppContext>();
  app.use('*', async (c, next) => {
    c.env = env as never;
    await next();
  });
  app.use('*', securityHeaders());
  app.get('/api/x', (c) => c.json({ ok: true }));
  app.get('/api/denied', (c) => c.json({ ok: false }, 403));
  app.get('/handoff', (c) => {
    c.header('Referrer-Policy', 'no-referrer');
    c.header('Cache-Control', 'public, max-age=60');
    c.header('CDN-Cache-Control', 'public, max-age=60');
    c.header('Cloudflare-CDN-Cache-Control', 'public, max-age=60');
    c.header('Set-Cookie', 'test=fixture; Secure; HttpOnly');
    return c.redirect('/');
  });
  app.get('/api/public/catalog', (c) => {
    c.header('Cache-Control', 'public, max-age=60');
    return c.json({ ok: true });
  });
  app.get('/doc', (c) => {
    asDocument(c);
    return c.html('<!doctype html><p>x</p>');
  });
  app.get('/files/a.png', () =>
    new Response('x', { headers: { 'Content-Security-Policy': "default-src 'none'; sandbox" } })
  );
  return app;
}

const PROD = { APP_ORIGIN: 'https://levonis-iq.com', STORE_ROOT_DOMAIN: ROOT };

test('every ordinary response carries the SPA policy and HSTS', async () => {
  const res = await appWith(PROD).request('https://levonis-iq.com/api/x');
  assert.equal(res.headers.get('Content-Security-Policy'), spaCsp());
  assert.equal(res.headers.get('Strict-Transport-Security'), STRICT_TRANSPORT_SECURITY);
  assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(res.headers.get('X-Frame-Options'), 'DENY');
});

test('private responses stay off disk and strict referrer choices survive the outer middleware', async () => {
  const app = appWith(PROD);
  const api = await app.request('/api/denied');
  assert.equal(api.status, 403);
  assert.equal(api.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(api.headers.get('Referrer-Policy'), 'strict-origin');
  assert.ok(assetHeadersFile().includes('  Referrer-Policy: strict-origin\n'));
  const handoff = await app.request('/handoff');
  assert.equal(handoff.headers.get('Referrer-Policy'), 'no-referrer');
  assert.equal(handoff.headers.get('Cache-Control'), 'private, no-store');
  assert.ok(handoff.headers.has('Set-Cookie'));
  assert.equal(handoff.headers.has('CDN-Cache-Control'), false);
  assert.equal(handoff.headers.has('Cloudflare-CDN-Cache-Control'), false);
  const catalog = await app.request('/api/public/catalog');
  assert.equal(catalog.headers.get('Cache-Control'), 'public, max-age=60');
});

test('a route that chose its own policy keeps it: print documents and the R2 file sandbox', async () => {
  const app = appWith(PROD);
  const doc = await app.request('https://levonis-iq.com/doc');
  assert.equal(doc.headers.get('Content-Security-Policy'), documentCsp());
  const file = await app.request('https://levonis-iq.com/files/a.png');
  assert.equal(file.headers.get('Content-Security-Policy'), "default-src 'none'; sandbox");
  // HSTS is not a per-route choice; it is on those too.
  assert.equal(file.headers.get('Strict-Transport-Security'), STRICT_TRANSPORT_SECURITY);
});

/**
 * EVERY RULE IN `_headers` SHIPS EACH HEADER EXACTLY ONCE.
 *
 * Cloudflare's asset layer APPENDS when a later rule repeats a header an
 * earlier one set, it does not replace. That cost the live site two real
 * things, both measured before this test existed:
 *
 *   - `cache-control: no-cache, public, max-age=31536000, immutable` on every
 *     content-hashed chunk. The leading `no-cache` is the catch-all's and wins,
 *     so `immutable` had never once done anything and five files on the
 *     critical path were revalidated on every repeat visit.
 *   - A doubled `Strict-Transport-Security`. Its grammar has no comma, so the
 *     doubled value is unparseable and the browser discards it WHOLE — no HSTS
 *     at all on the paths carrying the application's code.
 *
 * Neither is visible by reading the rule; both are visible by counting. So
 * this counts.
 */
test('THE HEADERS FILE: no rule but the first can inherit, and none ships a header twice', () => {
  const file = assetHeadersFile();
  const rules = new Map<string, string[]>();
  let current: string | null = null;
  for (const line of file.split('\n')) {
    if (line.startsWith('#') || line.trim() === '') continue;
    if (!line.startsWith(' ')) { current = line.trim(); rules.set(current, []); continue; }
    if (current) rules.get(current)!.push(line.trim());
  }

  const names = [...rules.keys()];
  assert.equal(names[0], '/*', 'the catch-all must be first, or every unset below is aimed at nothing');

  for (const [path, body] of rules) {
    const sets = body.filter((l) => !l.startsWith('! '));
    const unsets = new Set(body.filter((l) => l.startsWith('! ')).map((l) => l.slice(2)));
    const headerNames = sets.map((l) => l.slice(0, l.indexOf(':')));

    // No rule sets the same header twice on its own.
    assert.equal(new Set(headerNames).size, headerNames.length, `${path} sets a header twice in one rule`);

    // And every rule after the first clears what it is about to set, so the
    // catch-all's value cannot be appended to it.
    if (path === '/*') continue;
    for (const name of headerNames) {
      assert.ok(unsets.has(name), `${path} sets ${name} without unsetting the catch-all's first`);
    }
  }

  // The one that is worth naming, because it is the one that was wrong: a
  // chunk must end up with the immutable policy and nothing prepended to it.
  const assets = rules.get('/assets/*');
  assert.ok(assets, 'the /assets/* rule disappeared');
  assert.ok(assets!.includes('! Cache-Control'), '/assets/* no longer clears the inherited no-cache');
  assert.ok(
    assets!.includes(`Cache-Control: ${ASSET_CACHE_CONTROL}`),
    '/assets/* no longer promises immutable'
  );
  assert.match(ASSET_CACHE_CONTROL, /immutable/);
  assert.doesNotMatch(ASSET_CACHE_CONTROL, /no-cache/);
});

test('HSTS names every subdomain and lasts a year, without a preload claim', () => {
  assert.match(STRICT_TRANSPORT_SECURITY, /max-age=31536000/);
  assert.match(STRICT_TRANSPORT_SECURITY, /includeSubDomains/);
  assert.doesNotMatch(STRICT_TRANSPORT_SECURITY, /preload/);
});

// ------------------------------------------- the page itself: dist/_headers

test('THE PAGE: the asset layer serves index.html, so the same policy is written to dist/_headers', async () => {
  // Found by the live probe, not by reading code: /api/* carried every header
  // and the SPA document carried none, because wrangler runs the Worker only
  // for /api/* and /files/* (run_worker_first) and the asset layer answers
  // the rest. The file below is what the asset layer applies.
  const file = assetHeadersFile();
  const lines = file.split('\n');
  assert.equal(lines.find((l) => !l.startsWith('#')), '/*', 'one rule, for every asset response');
  assert.ok(lines.includes(`  Content-Security-Policy: ${spaCsp()}`), 'the SAME policy text as the API');
  assert.ok(lines.includes(`  Strict-Transport-Security: ${STRICT_TRANSPORT_SECURITY}`));
  for (const [k, v] of Object.entries(STATIC_SECURITY_HEADERS)) assert.ok(lines.includes(`  ${k}: ${v}`), k);

  // …and the build actually writes it, on every build, AFTER vite — vite
  // empties dist/, so a headers file written before it would be deleted by the
  // build that was supposed to carry it. That ORDER is what this pins.
  //
  // It is deliberately not anchored to the end of the script any more: steps
  // that only READ dist/ may follow (check-live-markers.mjs verifies that the
  // strings the live verification greps for survived minification). A step
  // that WROTE to dist after this point would be the real hazard, and the
  // ordering assertion below is what would catch it moving.
  const { readFileSync } = await import('node:fs');
  const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> };
  assert.match(pkg.scripts.build, /vite build && node scripts\/write-asset-headers\.mjs(\s|$|&)/);
  const steps = pkg.scripts.build.split('&&').map((x) => x.trim());
  assert.ok(
    steps.indexOf('vite build') < steps.indexOf('node scripts/write-asset-headers.mjs'),
    'the headers file must be written after vite empties dist/'
  );
  /**
   * THE WORKER NOW RUNS FIRST FOR SOME PAGES, AND `_headers` IS STILL THE
   * RIGHT LAYER. THIS IS THAT REVISIT.
   *
   * The assertion here used to pin `run_worker_first` to exactly
   * `["/api/*", "/files/*"]`, with the note "if the Worker starts running
   * first for pages, revisit whether _headers is still the right layer". It
   * since does, for the four product paths, so a shared product link can carry
   * the product's own share card (worker/lib/socialPreview.ts).
   *
   * The answer is that nothing moves. Those four are a HANDFUL of routes;
   * `/cart`, `/checkout`, `/orders`, `/auth`, every admin screen
   * and every built asset are still answered by the asset layer with the
   * Worker nowhere in the request, and this file is the only thing that gives
   * them a policy. What changes is that the product documents are covered
   * TWICE — once by the file, once by `securityHeaders` — and by construction
   * they agree: the middleware sets a policy only when the response does not
   * already carry one, and the one it would set is `spaCsp()` from this very
   * module.
   *
   * So what is pinned now is the property that actually matters: the two
   * surfaces the Worker owns are still first, and the SPA is not wholesale
   * moved behind the Worker without someone reading this comment. A blanket
   * `/*` would put every page and every asset through the Worker, and THAT is
   * the change that would make the file redundant and the CPU bill real.
   */
  const wrangler = readFileSync('wrangler.jsonc', 'utf8');
  const blocks = wrangler.match(/"run_worker_first"\s*:\s*\[[^\]]*\]/g) ?? [];
  assert.equal(blocks.length, 3, 'top-level, staging and production each declare it');
  for (const block of blocks) {
    assert.ok(block.includes('"/api/*"') && block.includes('"/files/*"'), block);
    const routes = [...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]).filter((r) => r.startsWith('/'));
    // `/*` is the change the note above is about: every page and every asset
    // through the Worker. The exact root `/` is ONE document and is allowed
    // below, argued for like every other entry.
    assert.ok(
      !routes.includes('/*'),
      'the whole SPA behind the Worker would make dist/_headers redundant — read the note above before doing it'
    );
    // Named prefixes only. Every one of them is a deliberate decision, and
    // this list is the tripwire that forces the next one to be argued for.
    //
    // REVISITED for `/manifest.webmanifest`, and it is the only entry here that
    // is not a prefix but one exact path. It is also the only one that exists
    // because the asset layer would answer it WRONGLY rather than merely
    // blandly: `not_found_handling: single-page-application` serves index.html
    // for any path not in dist/, so without this line every browser fetches the
    // manifest, reads HTML, reports "the manifest is not valid JSON" and
    // declares the site uninstallable. The Worker answers it instead because
    // the manifest is per-HOST — a merchant subdomain must install as that
    // shop, not as LEVONIS (worker/routes/manifest.ts).
    //
    // It does not weaken the reason this test exists: it adds ONE document,
    // not a prefix, so dist/_headers still carries the policy for index.html
    // and every SPA route.
    //
    // REVISITED AGAIN for `/robots.txt` and `/sitemap.xml`, for the manifest's
    // reason exactly. `not_found_handling: single-page-application` answers
    // any path not in dist/ with index.html and a 200, so before these two
    // lines a crawler asking for robots.txt was handed an HTML document —
    // which several crawlers read as "everything is allowed" and some read as
    // a malformed file — and there was no sitemap at all. And like the
    // manifest they are per-HOST: one bundle serves the apex and every
    // merchant subdomain, so a static copy of either would name the PLATFORM's
    // sitemap and the platform's URLs on a merchant's own domain
    // (worker/routes/seo.ts).
    //
    // Still two exact documents rather than a prefix, so index.html and every
    // SPA route keep taking their policy from dist/_headers, which is the
    // property this test exists to protect.
    //
    // REVISITED FOR THE MERCHANT PLATFORM (W2-D), for two entries:
    //
    //   `/store-icon/*` — for the manifest's reason exactly. index.html's
    //   home-screen and tab icons name these paths, and no file in dist/ can
    //   answer them, because the answer is per HOST: a store's own PNG on its
    //   subdomain, the platform's elsewhere. Unlisted, the asset layer would
    //   answer them with index.html at 200 and iOS would use a screenshot of
    //   the page as the icon. A narrow prefix of image routes, no document.
    //
    //   `/` — ONE exact document, not the SPA: the root, so a store's home
    //   link — the link every merchant shares — carries the STORE's card
    //   (worker/lib/socialPreview.ts). It is the product paths' reason, for
    //   the one page that names a store rather than a product. It passes the
    //   asset through untouched on the apex (no read — the session is skipped
    //   for it in worker/index.ts), and it arrives carrying dist/_headers'
    //   policy like the product documents do; `securityHeaders` never
    //   overwrites one. Every other route — `/cart`, `/auth`,
    //   every admin screen, every built asset — still takes its policy from
    //   dist/_headers with the Worker nowhere in the request.
    //
    // REVISITED FOR OPENING PRELOADS: `/products` is one exact document. On
    // the main host it adds the route chunks and the viewer-priced API fetch
    // hint before React boots; the root gets its opening fetch hint too.
    // assetWithPreview retains the asset response headers, including this
    // CSP, and inserts no prices or session data. All remaining SPA routes
    // and built assets still use the asset layer directly.
    //
    // REVISITED FOR THE DECOYS (owner brief 2026-10-10, DECISIONS row 206).
    // The deception layer answers bait paths no customer and no well-behaved
    // crawler asks for — `/.env` and its three siblings, `/config.json`,
    // `/backup.sql`, `/database.sql`, `/wp-login.php`, `/xmlrpc.php` (exact
    // documents) and `/.git/*`, `/admin/export/*`, `/wp-admin/*`,
    // `/phpmyadmin/*` (narrow prefixes) — with fake data and an incident
    // (worker/lib/deception/decoys.ts DECOY_WORKER_FIRST). Unlisted, the asset
    // layer answers each with index.html at 200 and the decoy is dead code.
    // None of them is an SPA route: `/admin` and `/admin?tab=…` still come from
    // the asset layer with dist/_headers' policy, and every decoy answer carries
    // its own policy (no script at all), `no-store` and `noindex`. The property
    // this test protects is unchanged: the SPA is not moved behind the Worker.
    //
    // REVISITED FOR THE CATEGORY MAP AND THE COMMUNITY HOME (speed audit
    // 2026-10-16): `/categories`, `/categories/*` and `/community` get the head
    // start `/products` has — the main host's resolve answer, the page's chunk
    // closure and its first read named in the document (worker/lib/socialPreview.ts
    // `mainOpeningFor`) — because unlisted, a cold landing waited on resolve,
    // then the chunks, then the catalogue read, one after another (≈1–1.4 s of
    // phone LCP). Three named page families, still not the SPA: `/cart`, `/auth`,
    // every admin screen and every built asset keep their policy from
    // dist/_headers with the Worker nowhere in the request, and assetWithPreview
    // keeps the asset's own headers (this CSP included) on these documents.
    //
    // REVISITED FOR /llms.txt AND /.well-known/* (PageSpeed round 2026-12-13):
    // two plain-text answers, not documents — the shop's Markdown summary for
    // AI assistants on the apex (404 elsewhere) and a 404 for every well-known
    // name the site does not serve (worker/routes/seo.ts). Both were the SPA
    // shell at 200. No HTML, no script; the Worker's securityHeaders() covers
    // them like robots.txt. The SPA itself is still not behind the Worker.
    //
    // REVISITED FOR THE OTHER PUBLIC PAGES (PageSpeed round 2026-12-13): fourteen
    // EXACT documents — /offers, /bundles, /compare, /tools, /used-printers,
    // /trade-in, /policies, /printer-finder, /subscription, /support, /rewards,
    // /games, /chats, /auth — get the same head start (PUBLIC_PAGE_OPENINGS in
    // worker/lib/socialPreview.ts): unlisted, a cold landing waited on resolve,
    // then the page's chunk, one after another. Exact paths, not prefixes, so
    // every page under them (/auth/…, /rewards/coupons…), `/cart`, every admin
    // screen and every built asset keep their policy from dist/_headers with
    // the Worker nowhere in the request; assetWithPreview keeps the asset's own
    // headers (this CSP included) on the fourteen.
    for (const route of routes) {
      assert.ok(
        [
          '/api/*',
          '/files/*',
          '/product/*',
          '/bundles/*',
          '/p/*',
          '/community/store/*',
          '/manifest.webmanifest',
          '/robots.txt',
          '/sitemap.xml',
          // Public read-only discovery documents. The sitemap and optional key are XML/text.
          // Policies retain the asset CSP and Iraq guides have no client scripts beyond JSON-LD.
          '/policies/*',
          '/sitemap/*',
          '/iraq/*',
          '/indexnow.txt',
          '/llms.txt',
          '/.well-known/*',
          '/store-icon/*',
          '/',
          '/products',
          '/categories',
          '/categories/*',
          '/community',
          ...Object.keys(PUBLIC_PAGE_OPENINGS),
          ...DECOY_WORKER_FIRST,
        ].includes(route),
        `${route} was added to run_worker_first without revisiting this test`
      );
    }
  }
});

/**
 * A REFUSAL IS A RESPONSE, AND IT CARRIES THE HEADERS TOO.
 *
 * `gatewayAssertion` answers `403 NOT_VIA_GATEWAY` and never calls `next()`.
 * Hono composes in registration order, so a middleware registered BEFORE
 * `securityHeaders()` that short-circuits skips it entirely — CSP, HSTS and the
 * static headers absent on exactly the responses an attacker sees. The gateway's
 * own app puts security headers outermost for this reason, and
 * `worker/index.ts` now does the same; this test is what keeps the order.
 */
test('a short-circuiting middleware registered after securityHeaders still carries CSP and HSTS', async () => {
  const app = new Hono<AppContext>();
  app.use('*', async (c, next) => {
    c.env = PROD as never;
    await next();
  });
  app.use('*', securityHeaders());
  // stands in for `gatewayAssertion` at GATEWAY_ONLY=on
  app.use('*', async (c) => c.json({ success: false, error: 'Not via gateway', code: 'NOT_VIA_GATEWAY' }, 403));
  app.get('/api/x', (c) => c.json({ ok: true }));

  const res = await app.request('https://levonis-iq.com/api/x');
  assert.equal(res.status, 403);
  assert.equal(res.headers.get('Content-Security-Policy'), spaCsp());
  assert.equal(res.headers.get('Strict-Transport-Security'), STRICT_TRANSPORT_SECURITY);
  assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
});

test('worker/index.ts registers securityHeaders() before gatewayAssertion', () => {
  const src = readFileSync(join(ROOT_DIR, 'worker', 'index.ts'), 'utf8');
  const headers = src.indexOf("app.use('*', securityHeaders())");
  const assertion = src.indexOf("app.use('*', gatewayAssertion)");
  assert.ok(headers > 0 && assertion > 0, 'both middlewares are registered');
  assert.ok(headers < assertion, 'securityHeaders() must be outermost, or a 403 NOT_VIA_GATEWAY carries no CSP');
});

test('Cloudflare Turnstile may load its script and its challenge frame — that origin only (security round 2026-12-02)', () => {
  const csp = spaCsp();
  assert.equal(TURNSTILE_ORIGIN, 'https://challenges.cloudflare.com');
  assert.ok(directive(csp, 'script-src')?.includes(TURNSTILE_ORIGIN), 'the widget script may load');
  assert.deepEqual(directive(csp, 'frame-src'), [GOOGLE_SIGNIN_ORIGIN, TURNSTILE_ORIGIN], 'and its frame — nothing else is framed');
  assert.ok(!directive(csp, 'connect-src')?.includes(TURNSTILE_ORIGIN), 'the page never calls siteverify: the Worker does');
});
