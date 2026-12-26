/**
 * THE CATEGORY MAP AND THE COMMUNITY HOME GET THE HEAD START /products HAS
 * (speed audit 2026-10-16, findings «category and other non-rewritten pages
 * get no head start» and «category listing pages load as a 5-step serial
 * waterfall»; worker/lib/socialPreview.ts `mainOpeningFor`).
 *
 * Before, `/categories*` and `/community` were answered by the asset layer as
 * the bare shell: the app waited for `/api/storefront/resolve`, then asked for
 * its page's chunks, then the page asked for its first read — three round
 * trips one after another (live phone LCP ≈6.0 s on a category page against
 * 3.3 s on /products). Proved here on the real Worker with a fake asset layer:
 *
 *   - each document carries the main host's resolve answer, the modulepreload
 *     of its page's own chunk and a `preload as=fetch` of exactly the URL its
 *     page reads first (the page's own code is read to prove it);
 *   - a category document names its page's chunk ONLY, at low priority, never
 *     the closure: the closure's 24 modulepreloads shared the link with the
 *     entry and painted the shell later than the bare document did (speed lane
 *     review);
 *   - the document stays shareable (no session read, no price, a fresh ETag
 *     and a 304), and a store host's same paths pass through untouched;
 *   - every path is in `run_worker_first` in all three environments.
 *
 * Run: node --import tsx --test tests/mainOpeningDocuments.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './fixtures/d1';
import { APEX, asD1, ctx, freshDb } from './fixtures/app';
import { fetchPublished } from './fixtures/autoPublish';
import worker from '../worker/index';
import {
  DOCUMENT_SHARED_CACHE_CONTROL,
  INLINE_RESOLVE_ID,
  MANIFEST_PATH,
  mainOpeningFor,
  openingChunkPreloads,
  PUBLIC_PAGE_OPENINGS,
  type ViteManifest,
} from '../worker/lib/socialPreview';
import { DOCUMENT_CACHE_CONTROL } from '../worker/lib/securityPolicy';
import { AUTH_ME_PATH, bootRequests, productsOpeningPath } from '../src/lib/bootFetch';

const MANIFEST: ViteManifest = {
  'index.html': { file: 'assets/index-abc.js', isEntry: true, imports: ['_vendor-react-r1.js'], css: ['assets/index-abc.css'] },
  '_vendor-react-r1.js': { file: 'assets/vendor-react-r1.js' },
  '_catalog-c1.js': { file: 'assets/catalog-c1.js', imports: ['_vendor-react-r1.js'], css: ['assets/catalog-c1.css'] },
  '_listing-l1.js': { file: 'assets/listing-l1.js', imports: ['_catalog-c1.js'] },
  'src/pages/CategoriesExplorer.tsx': { file: 'assets/CategoriesExplorer-e1.js', isDynamicEntry: true, imports: ['_catalog-c1.js'] },
  'src/pages/CategoryPage.tsx': { file: 'assets/CategoryPage-p1.js', isDynamicEntry: true, imports: ['_catalog-c1.js', '_listing-l1.js'] },
  'src/pages/CategoryListing.tsx': { file: 'assets/CategoryListing-l1.js', isDynamicEntry: true, imports: ['_listing-l1.js'] },
  'src/pages/Community.tsx': { file: 'assets/Community-k1.js', isDynamicEntry: true, imports: ['_vendor-react-r1.js'] },
  'src/pages/Products.tsx': { file: 'assets/Products-x1.js', isDynamicEntry: true, imports: ['_listing-l1.js'] },
  'src/pages/Offers.tsx': { file: 'assets/Offers-o1.js', isDynamicEntry: true, imports: ['_listing-l1.js'] },
};

const SHELL = [
  '<!doctype html><html lang="ar" dir="rtl"><head>',
  '<meta charset="utf-8" />',
  '<title>LEVONIS</title>',
  '<script type="module" crossorigin src="/assets/index-abc.js"></script>',
  '<link rel="modulepreload" crossorigin href="/assets/vendor-react-r1.js">',
  '<link rel="stylesheet" crossorigin href="/assets/index-abc.css">',
  '</head><body><div id="root"></div></body></html>',
].join('\n');

function realWorker() {
  const raw = freshDb();
  const env = {
    DB: asD1(raw),
    STORE_ROOT_DOMAIN: APEX,
    APP_ORIGIN: `https://${APEX}`,
    EXTRA_ALLOWED_ORIGINS: '',
    ASSETS: {
      fetch: async (req: Request) => {
        if (new URL(req.url).pathname === MANIFEST_PATH) return new Response(JSON.stringify(MANIFEST), { headers: { 'content-type': 'application/json' } });
        return new Response(SHELL, {
          headers: { 'content-type': 'text/html; charset=utf-8', etag: 'W/"asset"', 'cache-control': DOCUMENT_CACHE_CONTROL, 'content-length': String(SHELL.length) },
        });
      },
    },
  };
  const statements: string[] = [];
  const db = env.DB as unknown as { prepare: (sql: string) => unknown };
  const prepare = db.prepare.bind(db);
  db.prepare = (sql: string) => {
    statements.push(sql);
    return prepare(sql);
  };
  const call = (host: string, path: string, headers: Record<string, string> = {}) =>
    fetchPublished(worker, new Request(`https://${host}${path}`, { headers: { Host: host, 'CF-Connecting-IP': '9.9.9.9', ...headers } }), env as never, ctx);
  return { call, statements };
}

const inline = (html: string): Record<string, unknown> | null => {
  const m = new RegExp(`<script type="application/json" id="${INLINE_RESOLVE_ID}">([\\s\\S]*?)</script>`).exec(html);
  return m ? (JSON.parse(m[1]) as Record<string, unknown>) : null;
};
const links = (html: string, rel: string) => [...html.matchAll(new RegExp(`<link rel="${rel}"[^>]*href="([^"]+)"`, 'g'))].map((m) => m[1]);
const fetches = (html: string) => [...html.matchAll(/<link rel="preload" as="fetch" crossorigin href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, '&'));
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

// ------------------------------------------------------------------- the map

test('the opening map: each document, its page module and the first read that page makes', () => {
  assert.deepEqual(mainOpeningFor('/categories'), { route: 'src/pages/CategoriesExplorer.tsx', chunks: 'own', fetches: ['/api/catalog/tree'] });
  assert.deepEqual(mainOpeningFor('/categories/'), mainOpeningFor('/categories'));
  assert.deepEqual(mainOpeningFor('/categories/printer-accessories'), { route: 'src/pages/CategoryPage.tsx', chunks: 'own', fetches: ['/api/catalog/printer-accessories'] });
  assert.deepEqual(mainOpeningFor('/categories/printing-materials/fdm-materials'), { route: 'src/pages/CategoryListing.tsx', chunks: 'own', fetches: ['/api/catalog/tree'] });
  assert.deepEqual(mainOpeningFor('/categories/printers/all'), { route: 'src/pages/CategoryListing.tsx', chunks: 'own', fetches: ['/api/catalog/tree'] });
  assert.deepEqual(mainOpeningFor('/community'), { route: null, fetches: ['/api/community/access'] }, 'the gate decides whether the page code is needed at all');
  // The two that had it already keep exactly what they had.
  assert.deepEqual(mainOpeningFor('/'), { route: null, fetches: ['/api/home'] });
  assert.deepEqual(mainOpeningFor('/products', '?category=cat%26x&search=PLA&debug=1'), {
    route: 'src/pages/Products.tsx',
    fetches: [productsOpeningPath('?category=cat%26x&search=PLA&debug=1')],
  });
  // A slug is written back the way the page writes it (useParams decodes, encodeURIComponent encodes).
  const arabic = 'طباعة';
  assert.deepEqual(mainOpeningFor(`/categories/${encodeURIComponent(arabic)}`)?.fetches, [`/api/catalog/${encodeURIComponent(arabic)}`]);
  assert.deepEqual(mainOpeningFor('/categories/%E0%A4%A')?.fetches, [], 'an undecodable slug names no read');
  assert.deepEqual(mainOpeningFor('/categories/a%2Fb')?.fetches, [], 'nor one that would leave its path');
  for (const other of ['/cart', '/categories/a/b/c', '/community/posts', '/product/x', '/warranty', '/referrals', '/gifts', '/auth/x', '/offers/x']) assert.equal(mainOpeningFor(other), null, other);
});

// ------------------------------------------------- the other public pages

test('THE OTHER PUBLIC PAGES (PageSpeed round 2026-12-13): each names its page module, and a first read only where its largest paint waits on one', () => {
  assert.deepEqual(mainOpeningFor('/offers'), { route: 'src/pages/Offers.tsx', fetches: ['/api/products?type=offers&limit=24'] });
  assert.deepEqual(mainOpeningFor('/bundles'), { route: 'src/pages/Bundles.tsx', fetches: ['/api/bundles?limit=24'] });
  assert.deepEqual(mainOpeningFor('/offers/'), mainOpeningFor('/offers'));
  assert.deepEqual(mainOpeningFor('/offers', '?occasion=eid'), { route: 'src/pages/Offers.tsx', fetches: [] }, 'a query asks for another list: no read is named');
  assert.deepEqual(mainOpeningFor('/bundles', '?kind=printer'), { route: 'src/pages/Bundles.tsx', fetches: [] });
  for (const [path, opening] of Object.entries(PUBLIC_PAGE_OPENINGS)) {
    assert.ok(/^src\/pages\/[A-Za-z]+\.tsx$/.test(opening.route), path);
    assert.equal(opening.fetches.every((f) => f.startsWith('/api/')), true, path);
    assert.equal(mainOpeningFor(path)?.chunks, undefined, `${path}: the whole closure — the page's own code is its largest paint's critical path`);
  }
  // The reads, spelled as the pages ask for them.
  assert.match(read('src/pages/Offers.tsx'), /const qs = new URLSearchParams\(\{ type: 'offers', limit: String\(PAGE\) \}\);/);
  assert.match(read('src/pages/Offers.tsx'), /const PAGE = 24;/);
  const bundles = read('src/pages/Bundles.tsx');
  assert.match(bundles, /const PAGE = 24;/);
  assert.match(bundles, /qs\.set\('limit', String\(PAGE\)\);\s*if \(offset > 0\) qs\.set\('offset', String\(offset\)\);\s*return api\.get<BundlesResponse>\(`\/api\/bundles\?\$\{qs\.toString\(\)\}`\);/);
});

test('the public pages mirror the app: the same routes, a prefetchable module each, and the boot asks for the same module', () => {
  const app = read('src/App.tsx');
  const table = /const PUBLIC_OPENING_ROUTES: Readonly<Record<string, unknown>> = \{([\s\S]*?)\};/.exec(app)?.[1] ?? '';
  const inApp = Object.fromEntries([...table.matchAll(/'([^']+)': (\w+),/g)].map((m) => [m[1], m[2]]));
  assert.deepEqual(Object.keys(inApp).sort(), Object.keys(PUBLIC_PAGE_OPENINGS).sort(), 'src/App.tsx PUBLIC_OPENING_ROUTES names the same paths');
  for (const [path, component] of Object.entries(inApp)) {
    const page = PUBLIC_PAGE_OPENINGS[path].route.replace(/^src\/pages\/|\.tsx$/g, '');
    // `prefetchable`, never a bare React.lazy: the throttled reveal (src/lib/routeReveal.ts).
    assert.match(app, new RegExp(`const ${component} = prefetchable\\(\\(\\) => import\\('\\./pages/${page}'\\)\\);`), path);
    // Unguarded: no ProtectedRoute between the path and the page (a guarded page draws the sign-in page instead).
    const element = new RegExp(`path="${path}"\\s*element=\\{([\\s\\S]{0,160}?)<${component} />`).exec(app);
    assert.ok(element, `${path} renders ${component}`);
    assert.doesNotMatch(element![1], /ProtectedRoute|AdminRoute/, `${path} renders ${component} unguarded`);
  }
  assert.match(app, /return PUBLIC_OPENING_ROUTES\[path\.replace\(\/\\\/\+\$\/, ''\)\] \?\? null;/);
});

test('a public page carries the resolve answer, its page closure and its first read, reads no session and stays shareable', async () => {
  const { call, statements } = realWorker();
  const res = await call(APEX, '/offers', { Cookie: 'levonis_session=not-a-real-session' });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.equal(inline(html)?.kind, 'main');
  assert.deepEqual(fetches(html), ['/api/products?type=offers&limit=24']);
  assert.ok(links(html, 'modulepreload').includes('/assets/Offers-o1.js'), links(html, 'modulepreload').join(' '));
  assert.ok(links(html, 'modulepreload').includes('/assets/listing-l1.js'), 'its closure, not only its own chunk');
  assert.equal(html.includes('fetchpriority="low"'), false);
  assert.equal(statements.length, 0, 'no sessions × users JOIN for the shell');
  assert.equal(res.headers.get('Cache-Control'), DOCUMENT_SHARED_CACHE_CONTROL);
  // A page with no read names none, and a store host's same path passes through.
  const tools = await (await call(APEX, '/tools')).text();
  assert.deepEqual(fetches(tools), []);
  assert.equal(inline(tools)?.kind, 'main');
  const store = await call(`ali3d.${APEX}`, '/policies');
  assert.equal(store.headers.get('ETag'), 'W/"asset"');
  // Print Cloud signs in on its own `/auth` (src/cloud): the Worker hands it the same document, untouched.
  const cloud = await call(`cloud.${APEX}`, '/auth');
  assert.equal(cloud.status, 200);
  assert.equal(cloud.headers.get('ETag'), 'W/"asset"');
  assert.equal(inline(await cloud.text()), null);
});

test('the map mirrors the app: the same lazy pages, and the very reads those pages make first', () => {
  const app = read('src/App.tsx');
  for (const [route, page] of [
    ['/categories', 'CategoriesExplorer'],
    ['/categories/:categorySlug', 'CategoryPage'],
    ['/categories/:categorySlug/:subCategorySlug', 'CategoryListing'],
  ]) {
    assert.match(app, new RegExp(`<Route path="${route.replace(/\//g, '\\/')}" element=\\{<${page} />\\} />`), route);
    // A lazy page: `React.lazy`, or `prefetchable` (src/lib/routeReveal.ts), the same dynamic import shown at once once it has arrived.
    assert.match(app, new RegExp(`const ${page} = (?:React\\.lazy|prefetchable)\\(\\(\\) => import\\('\\./pages/${page}'\\)\\)`), page);
  }
  assert.match(app, /<Route path="\/community" element=\{<CommunityGate><Community \/><\/CommunityGate>\} \/>/);
  assert.match(app, /const Community = (?:React\.lazy|prefetchable)\(\(\) => import\('\.\/pages\/Community'\)\)/);
  // The reads, spelled as the document names them.
  // (Taken from the early start when it ran — src/lib/catalog/data.ts `openingGet` — else asked by `api.get`.)
  const data = read('src/lib/catalog/data.ts');
  const boot = read('src/lib/bootFetch.ts');
  assert.match(boot, /export const CATALOG_TREE_PATH = '\/api\/catalog\/tree';/);
  assert.match(data, /openingGet<CatalogTreeResponse>\(CATALOG_TREE_PATH, opts\)/);
  assert.match(data, /openingGet<CategoryPayload>\(`\/api\/catalog\/\$\{encodeURIComponent\(slug\)\}`, opts\)/);
  assert.match(read('src/pages/CategoryPage.tsx'), /loadCategory\(categorySlug\)/);
  assert.match(read('src/pages/CategoryListing.tsx'), /loadTree\(\)/);
  assert.match(read('src/pages/CategoriesExplorer.tsx'), /loadTree\(\)/);
  assert.match(boot, /export const COMMUNITY_ACCESS_PATH = '\/api\/community\/access';/);
  assert.match(read('src/pages/community/access.tsx'), /api\.get<unknown>\(COMMUNITY_ACCESS_PATH\)/);
  // …with no header and the session's credentials — the request a `preload as=fetch crossorigin` matches.
  assert.match(read('src/lib/api.ts'), /const init: RequestInit = \{ method, credentials: 'same-origin', headers: \{ \.\.\.opts\?\.headers \} \};/);
  assert.match(boot, /fetch\(path, \{ credentials: 'same-origin', signal: controller\.signal \}\)/);
});

test('every opening path runs the Worker first, in all three environments', () => {
  const blocks = read('wrangler.jsonc').match(/"run_worker_first"\s*:\s*\[[^\]]*\]/g) ?? [];
  assert.equal(blocks.length, 3);
  for (const block of blocks) {
    for (const route of ['/', '/products', '/categories', '/categories/*', '/community', ...Object.keys(PUBLIC_PAGE_OPENINGS)]) assert.ok(block.includes(`"${route}"`), `${route} missing from a run_worker_first block`);
  }
});

// ---------------------------------------------------------------- in place

test('a category page carries its page code, its first read and the resolve answer — and the app starts nothing the document answered', async () => {
  const { call, statements } = realWorker();
  const res = await call(APEX, '/categories/printer-accessories');
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.deepEqual(inline(html), { success: true, kind: 'main', system: null, store: null, root_domain: APEX });
  assert.deepEqual(fetches(html), ['/api/catalog/printer-accessories']);
  assert.deepEqual(
    links(html, 'modulepreload'),
    ['/assets/vendor-react-r1.js', '/assets/CategoryPage-p1.js'],
    "the shell's own, then the page's own chunk — never its closure, which painted the shell later (speed lane review)"
  );
  assert.deepEqual(links(html, 'preload').filter((h) => h.endsWith('.css')), ['/assets/catalog-c1.css']);
  assert.ok(statements.length <= 6 && !statements.some(sql=>/FROM sessions/i.test(sql)), 'bounded public directory reads only');
  assert.equal(res.headers.get('Cache-Control'), DOCUMENT_SHARED_CACHE_CONTROL);
  assert.notEqual(res.headers.get('ETag'), 'W/"asset"', 'a validator of the rewritten body');
  const again = await call(APEX, '/categories/printer-accessories', { 'If-None-Match': res.headers.get('ETag')! });
  assert.equal(again.status, 304);
  // The client reads the inline answer and asks for no resolve of its own. What it does start is the read the
  // document preloads (its early start, src/lib/bootFetch.ts primeCategoryOpening, takes that preload up), then
  // the session, asked on every page after the page's own reads.
  assert.deepEqual(bootRequests('/categories/printer-accessories', inline(html) as { kind: string }, () => undefined, '', APEX), [...fetches(html), AUTH_ME_PATH]);
});

test('the explorer, a listing and the community home each name their own page and read', async () => {
  const { call } = realWorker();
  const cases: Array<[string, string | null, string[]]> = [
    ['/categories', '/assets/CategoriesExplorer-e1.js', ['/api/catalog/tree']],
    ['/categories/printing-materials/fdm-materials', '/assets/CategoryListing-l1.js', ['/api/catalog/tree']],
    ['/community', null, ['/api/community/access']],
  ];
  for (const [path, chunk, reads] of cases) {
    const html = await (await call(APEX, path)).text();
    if (chunk) assert.ok(links(html, 'modulepreload').includes(chunk), `${path}: ${chunk}`);
    else assert.deepEqual(links(html, 'modulepreload'), ['/assets/vendor-react-r1.js'], `${path}: the shell's own only`);
    assert.deepEqual(fetches(html), reads, path);
    assert.equal(inline(html)?.kind, 'main', path);
  }
});

test('ONLY THE PAGE\'S OWN CHUNK, AT LOW PRIORITY, on a category document — the listing keeps its whole closure, a page with no module names none (speed lane review)', async () => {
  for (const path of ['/categories', '/categories/printer-accessories', '/categories/printers/all']) {
    const opening = mainOpeningFor(path)!;
    const { scripts, scriptPriority } = openingChunkPreloads(MANIFEST, opening);
    assert.deepEqual(scripts, [`/${MANIFEST[opening.route!].file}`], path);
    assert.equal(scriptPriority, 'low', `${path}: behind the entry and the first read`);
  }
  const listing = openingChunkPreloads(MANIFEST, mainOpeningFor('/products')!);
  assert.deepEqual(listing.scripts, ['/assets/Products-x1.js', '/assets/listing-l1.js', '/assets/catalog-c1.js'], 'P2b: the listing\'s whole closure');
  assert.equal(listing.scriptPriority, undefined, 'at its default priority, as measured');
  assert.deepEqual(openingChunkPreloads(MANIFEST, mainOpeningFor('/community')!), { scripts: [], styles: [] });
  assert.deepEqual(openingChunkPreloads(null, mainOpeningFor('/categories')!), { scripts: [], styles: [] }, 'no manifest, nothing named');
  // In place, on the real Worker: one page chunk beyond the shell's own on each category document, at low priority.
  const { call } = realWorker();
  for (const path of ['/categories', '/categories/printer-accessories', '/categories/printing-materials/fdm-materials']) {
    const html = await (await call(APEX, path)).text();
    assert.equal(links(html, 'modulepreload').length, 2, `${path}: ${links(html, 'modulepreload').join(' ')}`);
    const page = `/${MANIFEST[mainOpeningFor(path)!.route!].file}`;
    assert.ok(html.includes(`<link rel="modulepreload" fetchpriority="low" crossorigin href="${page}">`), `${path}: ${page} at low priority`);
    assert.ok(html.includes('<link rel="modulepreload" crossorigin href="/assets/vendor-react-r1.js">'), "the shell's own keeps its priority");
  }
  const products = await (await call(APEX, '/products')).text();
  assert.equal(products.includes('fetchpriority="low"'), false, 'the listing\'s closure keeps its priority');
});

test('a session cookie changes nothing: the document reads no session and stays one shareable body', async () => {
  const { call, statements } = realWorker();
  const guest = await (await call(APEX, '/categories')).text();
  const signed = await call(APEX, '/categories', { Cookie: 'levonis_session=not-a-real-session' });
  assert.equal(await signed.text(), guest);
  assert.equal(signed.headers.get('Cache-Control'), DOCUMENT_SHARED_CACHE_CONTROL);
  assert.ok(!statements.some(sql=>/FROM sessions/i.test(sql)), 'no sessions × users JOIN for the shell');
  // (The counter counts: a path outside the map loads the session for the same cookie.)
  await call(APEX, '/cart', { Cookie: 'levonis_session=not-a-real-session' });
  assert.ok(statements.some((sql) => /FROM sessions/i.test(sql)), statements.join('\n'));
});

test("a store host's same paths pass through as the asset came", async () => {
  const { call } = realWorker();
  for (const path of ['/categories', '/categories/x', '/community']) {
    const res = await call(`ali3d.${APEX}`, path);
    assert.equal(res.headers.get('ETag'), 'W/"asset"', path);
    assert.equal(res.headers.get('Cache-Control'), DOCUMENT_CACHE_CONTROL, path);
    assert.equal(inline(await res.text()), null, path);
  }
});
