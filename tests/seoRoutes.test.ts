/**
 * WHAT A CRAWLER IS TOLD, AND ON WHICH HOST.
 *
 * The owner sent two PageSpeed reports and asked for the SEO problems fixed.
 * Three were structural and this file pins all three:
 *
 *   /robots.txt   fell through to the SPA shell — a crawler asking for robots
 *                 got an HTML document with a 200.
 *   /sitemap.xml  did not exist at all.
 *   description   `index.html` carried og:description and twitter:description
 *                 (what a CHAT CARD reads) and no `name="description"` (what a
 *                 SEARCH ENGINE reads), so Lighthouse reported «Document does
 *                 not have a meta description».
 *
 * THE CONSTRAINT THAT DECIDES THE SHAPE, and the thing these tests exist to
 * protect: ONE BUNDLE SERVES EVERY HOST. A static robots.txt would name the
 * platform's sitemap on a merchant's subdomain; a static sitemap would
 * advertise the whole catalogue as if it were every merchant's. Both are
 * therefore Worker routes that read the Host — the same answer
 * worker/routes/manifest.ts reached for the web manifest.
 *
 * Run: npm run test:unit
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Hono } from 'hono';
import { APEX, asD1, ctx, freshDb } from './fixtures/app';
import type { AppContext } from '../worker/lib/types';
import { classifyHost } from '../worker/lib/hosts';
import { cachedSitemapRoute, llmsTxtRoute, robotsAllows, robotsRoute, sitemapRoute, wellKnownNotFoundRoute } from '../worker/routes/seo';
import { DECOY_WORKER_FIRST } from '../worker/lib/deception/decoys';
import { injectSocialPreview } from '../worker/lib/socialPreview';
import { autoPublishFromEnv, publishSeededV2 } from './fixtures/autoPublish';

const ORIGIN = `https://${APEX}`;

function app(db: unknown, host: string) {
  const a = new Hono<AppContext>();
  a.use('*', async (c, next) => {
    c.set('host', classifyHost(host, APEX));
    c.env = { DB: db, APP_ORIGIN: ORIGIN, STORE_ROOT_DOMAIN: APEX } as never;
    await next();
  });
  a.use('*', autoPublishFromEnv);
  a.get('/robots.txt', robotsRoute);
  a.get('/sitemap.xml', sitemapRoute);
  a.get('/llms.txt', llmsTxtRoute);
  a.all('/.well-known/*', wellKnownNotFoundRoute);
  return a;
}

const fetchText = async (a: ReturnType<typeof app>, path: string, host: string) => {
  const res = await a.request(`https://${host}${path}`, { headers: { Host: host } }, undefined, ctx);
  return { res, body: await res.text() };
};

async function seedProducts(raw: ReturnType<typeof freshDb>) {
  raw.exec(`
    INSERT INTO products (id,slug,name,description,price_iqd,status,updated_at)
      VALUES ('p1','bambu-a1','Bambu A1','',700000,'active','2026-09-01T10:00:00.000Z');
    INSERT INTO products (id,slug,name,description,price_iqd,status,updated_at)
      VALUES ('p2','pla-matte','PLA Matte','',21000,'active','2026-09-10T10:00:00.000Z');
    INSERT INTO products (id,slug,name,description,price_iqd,status,updated_at)
      VALUES ('p3','hidden','Hidden','',1000,'draft','2026-09-10T10:00:00.000Z');
  `);
  // The clean start (A.12.1): a customer (and a crawler) sees only a V2-published product. Published
  // here, then the rows keep the dates the tests read.
  await publishSeededV2(raw);
  raw.exec(`UPDATE products SET updated_at = CASE id WHEN 'p1' THEN '2026-09-01T10:00:00.000Z' ELSE '2026-09-10T10:00:00.000Z' END`);
}

// =========================================================================
// robots.txt
// =========================================================================

test('the apex serves a real robots.txt, not the app shell', async () => {
  const a = app(asD1(freshDb()), APEX);
  const { res, body } = await fetchText(a, '/robots.txt', APEX);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /text\/plain/);
  assert.doesNotMatch(body, /<html/i, 'a crawler must not be handed HTML here');
  assert.match(body, /^User-agent: \*/m);
  assert.match(body, new RegExp(`^Sitemap: ${ORIGIN}/sitemap\\.xml$`, 'm'));
});

test('robots keeps crawlers off the surfaces that would only answer 401', () => {
  const a = app(asD1(freshDb()), APEX);
  return fetchText(a, '/robots.txt', APEX).then(({ body }) => {
    for (const path of ['/api/', '/admin', '/checkout', '/wallet', '/settings', '/orders']) {
      assert.match(body, new RegExp(`^Disallow: ${path.replace('/', '\\/')}`, 'm'), `${path} must be disallowed`);
    }
  });
});

/**
 * THE DECOYS ARE NOT IN robots.txt (DECISIONS row 206, fix round): a Disallow
 * line would hand a careful attacker the list of traps. A crawler Cloudflare
 * verified is answered a plain 404 by the decoys instead; on every other path
 * robotsAllows still says what robots.txt says.
 */
test('robots names no decoy, on the apex and on a store', async () => {
  for (const host of [APEX, `ali3d.${APEX}`]) {
    const { body } = await fetchText(app(asD1(freshDb()), host), '/robots.txt', host);
    for (const path of ['/.env', '/.git', '/config.json', '/backup.sql', '/database.sql', '/admin/export', '/api/internal', '/api/v0', '/wp-admin', '/phpmyadmin', '/xmlrpc.php']) {
      assert.ok(!body.includes(path), `${host}: robots.txt names the decoy ${path}`);
    }
  }
  assert.equal(robotsAllows('/product/bambu-a1', 'main'), true);
  assert.equal(robotsAllows('/api/public/v1/products', 'main'), true);
  assert.equal(robotsAllows('/api/public/v1/products', 'merchant'), false);
  assert.equal(robotsAllows('/api/products', 'main'), false, '/api/ is still disallowed as a whole');
  assert.equal(robotsAllows('/', 'foreign'), false);
  // The public sign-in page is crawlable (PageSpeed round 2026-12-13); its API is not.
  assert.equal(robotsAllows('/auth', 'main'), true);
  assert.equal(robotsAllows('/api/auth/login', 'main'), false);
});

/**
 * A preview URL or a workers.dev host serving an indexable copy of the whole
 * shop is how a staging site comes to outrank the real one.
 */
test('a host that is not a storefront is not indexed at all', async () => {
  for (const host of ['studio.levonis-iq.test', 'levonis-staging.workers.dev']) {
    const a = app(asD1(freshDb()), host);
    const { body } = await fetchText(a, '/robots.txt', host);
    assert.match(body, /^Disallow: \/$/m, `${host} must refuse the whole tree`);
    assert.doesNotMatch(body, /Sitemap:/, `${host} must not advertise a sitemap`);
  }
});

// =========================================================================
// sitemap.xml
// =========================================================================

test('the sitemap lists the shop and its ACTIVE products, newest first', async () => {
  const raw = freshDb();
  await seedProducts(raw);
  const a = app(asD1(raw), APEX);
  const { res, body } = await fetchText(a, '/sitemap.xml', APEX);

  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /application\/xml/);
  assert.match(body, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(body, new RegExp(`<loc>${ORIGIN}/</loc>`));
  assert.match(body, new RegExp(`<loc>${ORIGIN}/product/pla-matte</loc>`));
  assert.match(body, new RegExp(`<loc>${ORIGIN}/product/bambu-a1</loc>`));
  assert.doesNotMatch(body, /hidden/, 'a draft product must never be advertised to a crawler');
  // A lastmod the row actually carries, in the date form the protocol wants.
  assert.match(body, /<lastmod>2026-09-10<\/lastmod>/);
});

/**
 * THE CROSS-SITE SITEMAP TRAP. `worker/lib/appOrigin.ts` answers the APEX for
 * a merchant host whenever APP_ORIGIN is set — correct for a token-bearing
 * link, and fatal here: the sitemap protocol requires every <loc> to share the
 * host the file was fetched from, and Google ignores every entry otherwise.
 */
test('a merchant subdomain names ITSELF, never the platform', async () => {
  const raw = freshDb();
  await seedProducts(raw);
  const merchant = `ali3d.${APEX}`;
  const a = app(asD1(raw), merchant);

  const { body } = await fetchText(a, '/sitemap.xml', merchant);
  assert.match(body, new RegExp(`<loc>https://${merchant}/</loc>`));
  assert.doesNotMatch(
    body,
    new RegExp(`<loc>${ORIGIN}/`),
    'listing the apex here makes it a cross-site sitemap and Google drops the lot'
  );

  const robots = await fetchText(a, '/robots.txt', merchant);
  assert.match(robots.body, new RegExp(`^Sitemap: https://${merchant}/sitemap\\.xml$`, 'm'));
});

/**
 * THE FIRST VERSION OF THIS FILE SHIPPED THIS BUG. It listed the PLATFORM's
 * whole `products` catalogue on every host, so `ali3d.levonis-iq.com/sitemap
 * .xml` advertised hundreds of `/product/<slug>` URLs that are neither that
 * merchant's products nor even routes on that host.
 */
test('a merchant advertises its OWN catalogue, not the platform\'s', async () => {
  const raw = freshDb();
  await seedProducts(raw);
  const merchant = `ali3d.${APEX}`;
  const a = app(asD1(raw), merchant);
  const { body } = await fetchText(a, '/sitemap.xml', merchant);

  assert.doesNotMatch(body, /\/product\//, 'the platform product route does not exist on a merchant host');
  assert.doesNotMatch(body, /pla-matte|bambu-a1/, 'and the platform catalogue is not theirs to advertise');
  for (const path of ['/compare', '/tools', '/bundles', '/used-printers', '/support', '/community']) {
    assert.doesNotMatch(
      body,
      new RegExp(`<loc>https://${merchant}${path}</loc>`),
      `${path} is not a route on a merchant host — listing it advertises a duplicate of their home page`
    );
  }
});

/**
 * `/warranty` sits behind ProtectedRoute in src/App.tsx. The first version of
 * this file listed it, breaking the rule its own comment states.
 */
test('no path behind a session is advertised to a crawler', async () => {
  const a = app(asD1(freshDb()), APEX);
  const { body } = await fetchText(a, '/sitemap.xml', APEX);
  assert.doesNotMatch(body, /<loc>[^<]*\/warranty<\/loc>/);
});

/**
 * THE MISS THAT MADE THE WHOLE FEATURE DEAD CODE, and the reason this test
 * exists rather than the one in securityPolicy.test.ts alone.
 *
 * `run_worker_first` is declared three times — top level, env.staging and
 * env.production — and it is NOT inherited. levonis-iq.com is served by
 * `levonis-staging`, deployed with `--env staging`. Updating only the
 * top-level copy left the asset layer answering both files with the SPA shell
 * in production, and the existing allowlist test could not see it: it asserts
 * that every route present IS allowed, never that the three blocks AGREE.
 */
test('every environment routes these two files through the Worker, or they are dead code', () => {
  const wrangler = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  const blocks = wrangler.match(/"run_worker_first"\s*:\s*\[[^\]]*\]/g) ?? [];
  assert.equal(blocks.length, 3, 'top-level, staging and production each declare it');
  for (const [i, block] of blocks.entries()) {
    for (const path of ['/robots.txt', '/sitemap.xml', '/llms.txt', '/.well-known/*', ...DECOY_WORKER_FIRST]) {
      assert.ok(
        block.includes(`"${path}"`),
        `block ${i} does not route ${path} through the Worker — the asset layer will answer it with index.html`
      );
    }
  }
});

/**
 * A sitemap that 500s is a Search Console error the owner has to go and
 * dismiss. Losing the products is survivable; losing the document is not.
 */
test('a database failure costs the products, never the document', async () => {
  const exploding = {
    prepare() {
      throw new Error('D1_ERROR: connection lost');
    },
  };
  const a = app(exploding, APEX);
  const { res, body } = await fetchText(a, '/sitemap.xml', APEX);
  assert.equal(res.status, 200, 'a 5xx here backs Google off the whole site');
  assert.match(body, new RegExp(`<loc>${ORIGIN}/</loc>`), 'the shop itself is still listed');
});

// =========================================================================
// the meta description
// =========================================================================

test('the shipped shell carries a meta description for a search engine', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(
    html,
    /<meta\s+name="description"/,
    'Lighthouse reports «Document does not have a meta description» without it'
  );
  // og:description is a DIFFERENT tag read by a different consumer. Having one
  // never satisfied the other, which is how this went unnoticed.
  assert.match(html, /property="og:description"/, 'and the chat card keeps its own');
});

test('a product page overwrites the search description, not only the chat card', () => {
  const html = '<html><head><title>LEVONIS</title>\n  <meta name="description" content="shop" />\n</head></html>';
  const out = injectSocialPreview(html, {
    title: 'Bambu A1',
    description: 'A fast CoreXY printer.',
    image: '',
    url: 'https://levonis-iq.com/product/bambu-a1',
  });
  assert.match(out, /<meta name="description" content="A fast CoreXY printer\." \/>/);
  assert.match(out, /<meta property="og:description" content="A fast CoreXY printer\." \/>/);
  assert.doesNotMatch(out, /content="shop"/, 'the shop default must be replaced, not kept beside it');
});

test('a product with no description keeps the shop line rather than inventing one', () => {
  const html = '<html><head><title>LEVONIS</title>\n  <meta name="description" content="shop" />\n</head></html>';
  const out = injectSocialPreview(html, { title: 'X', description: '', image: '', url: 'https://x/y' });
  assert.match(out, /content="shop"/);
});

// =========================================================================
// the validator a rewritten document keeps (P2b, plan §B.1 #3)
// =========================================================================

/**
 * Until P2b the product and store documents LOST their ETag in the rewrite
 * (the asset's validator no longer matched the body), so a crawler or a
 * browser revisiting `/product/<slug>` could never be answered 304 — every
 * revisit was the whole document again. The validator is now computed from
 * the rewritten body; tests/documentPreloads.test.ts proves the whole round
 * trip, this pins the SEO-facing half: a product page answers a conditional
 * request with 304 and the same weak ETag, and never with the asset's own.
 */
test('a product document keeps a validator of its rewritten body and answers 304', async () => {
  const raw = freshDb();
  await seedProducts(raw);
  const { default: worker } = await import('../worker/index');
  const shell = '<!doctype html><html><head><title>LEVONIS</title>\n<meta name="description" content="shop" />\n</head><body></body></html>';
  const env = {
    DB: asD1(raw),
    STORE_ROOT_DOMAIN: APEX,
    APP_ORIGIN: ORIGIN,
    EXTRA_ALLOWED_ORIGINS: '',
    ASSETS: { fetch: async () => new Response(shell, { headers: { 'content-type': 'text/html; charset=utf-8', etag: 'W/"asset"' } }) },
  };
  const call = (headers: Record<string, string> = {}) =>
    worker.fetch(new Request(`${ORIGIN}/product/pla-matte`, { headers: { Host: APEX, ...headers } }), env as never, ctx);
  const first = await call();
  assert.equal(first.status, 200);
  const etag = first.headers.get('ETag');
  assert.match(etag ?? '', /^W\/"[0-9a-f]{32}"$/, 'a weak validator of the rewritten body');
  assert.notEqual(etag, 'W/"asset"');
  assert.match(await first.text(), /<title>PLA Matte<\/title>/, 'and it is still the product page');
  const revisit = await call({ 'If-None-Match': etag! });
  assert.equal(revisit.status, 304);
  assert.equal(revisit.headers.get('ETag'), etag);
  assert.equal((await call({ 'If-None-Match': 'W/"asset"' })).status, 200, "the asset's own validator earns nothing");
});

// Security round 2026-12-02 (DECISIONS row 384): a crawler burst is one D1 read per host per window, not one per request.
test('the sitemap is answered from the colo cache per host: one database read for many requests, a store host keyed apart', async () => {
  const raw = freshDb();
  await seedProducts(raw);
  const db = asD1(raw) as unknown as { prepare: (sql: string) => unknown };
  let reads = 0;
  const counting = new Proxy(db, {
    get(target, prop, recv) {
      if (prop === 'prepare') return (sql: string) => { reads++; return target.prepare(sql); };
      return Reflect.get(target, prop, recv);
    },
  });
  const store = new Map<string, Response>();
  const scope = globalThis as { caches?: unknown };
  scope.caches = {
    default: {
      async match(req: Request) { const r = store.get(req.url); return r ? r.clone() : undefined; },
      async put(req: Request, res: Response) { store.set(req.url, res.clone()); },
      async delete(req: Request) { return store.delete(req.url); },
    },
    open: async () => ({ match: async () => undefined, put: async () => undefined, delete: async () => false }),
  };
  try {
    const a = new Hono<AppContext>();
    a.use('*', async (c, next) => {
      c.set('host', classifyHost(c.req.header('Host'), APEX));
      c.env = { DB: counting, APP_ORIGIN: ORIGIN, STORE_ROOT_DOMAIN: APEX } as never;
      await next();
    });
    a.get('/sitemap.xml', cachedSitemapRoute);
    const ask = (host: string) => a.request(`https://${host}/sitemap.xml`, { headers: { Host: host } }, undefined, ctx);
    const first = await ask(APEX);
    const body = await first.text();
    assert.equal(first.status, 200);
    assert.match(body, /bambu-a1/);
    assert.equal(first.headers.get('Cache-Control'), 'public, max-age=900');
    await new Promise((r) => setTimeout(r, 0));
    const afterFirst = reads;
    assert.ok(afterFirst > 0);
    for (let i = 0; i < 5; i++) {
      const again = await ask(APEX);
      assert.equal(again.status, 200);
      assert.equal(await again.text(), body);
    }
    assert.equal(reads, afterFirst, 'five more requests, no more reads');
    assert.ok([...store.keys()].some((k) => k.includes(`${APEX}/sitemap.xml`)));
    await ask(`somestore.${APEX}`);
    assert.ok([...store.keys()].some((k) => k.includes(`somestore.${APEX}/sitemap.xml`)) || reads > afterFirst, 'a store host is its own entry');
  } finally {
    delete scope.caches;
  }
});

// =========================================================================
// llms.txt and /.well-known/* (PageSpeed round 2026-12-13)
// =========================================================================

/**
 * Lighthouse's Agentic Browsing section fetches /llms.txt and fails it when it
 * is HTML, has no `# ` heading, no Markdown link, or is under 50 characters —
 * the asset layer's SPA shell failed the first rule on every page.
 */
test('the apex serves a real llms.txt in Markdown, not the app shell', async () => {
  const a = app(asD1(freshDb()), APEX);
  const { res, body } = await fetchText(a, '/llms.txt', APEX);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /^text\/plain; charset=utf-8$/);
  assert.doesNotMatch(body, /<(!doctype|html)/i, 'an assistant must not be handed HTML here');
  assert.match(body, /^# LEVONIS$/m, 'one H1 line with the shop name');
  assert.match(body, /\[[^\]]+\]\(https:\/\/[^)]+\)/, 'at least one Markdown link');
  assert.ok(body.length > 400, 'not a stub');
  // Absolute links on the host that served it, to public pages and the public API.
  for (const path of ['/products', '/community', '/policies', '/api/public/v1/context', '/api/public/v1/openapi.json']) {
    assert.ok(body.includes(`](${ORIGIN}${path})`), `links ${path}`);
  }
  // Nothing behind a sign-in, and nothing that goes stale (no prices).
  assert.doesNotMatch(body, /\/warranty\)|\/checkout|\/wallet|\/admin/);
  assert.doesNotMatch(body, /\d{1,3},\d{3}|\$\d/, 'no prices: they move daily and the file is cached by its readers');
});

test('a store, system or foreign host has no llms.txt: an honest 404, never the platform\'s summary', async () => {
  for (const host of [`ali3d.${APEX}`, 'studio.levonis-iq.test', 'levonis-staging.workers.dev']) {
    const a = app(asD1(freshDb()), host);
    const { res, body } = await fetchText(a, '/llms.txt', host);
    assert.equal(res.status, 404, host);
    assert.doesNotMatch(body, /LEVONIS|<html/i, host);
  }
});

/**
 * /.well-known/ard.json and the legacy ai-catalog.json were the SPA shell at
 * 200, so Lighthouse failed «ARD manifest is invalid — malformed JSON». A 4xx
 * with no advertised manifest is "not applicable" to it, and the truth.
 */
test('every /.well-known name the site does not serve is a plain 404, not the app shell', async () => {
  const a = app(asD1(freshDb()), APEX);
  for (const path of ['/.well-known/ard.json', '/.well-known/ai-catalog.json', '/.well-known/security.txt']) {
    const { res, body } = await fetchText(a, path, APEX);
    assert.equal(res.status, 404, path);
    assert.match(res.headers.get('content-type') ?? '', /text\/plain/, path);
    assert.doesNotMatch(body, /<html/i, path);
  }
});
