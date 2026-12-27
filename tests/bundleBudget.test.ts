/**
 * The bundle budget (`01-TARGET.md` §10, `02-MIGRATION-PLAN.md` slice 1.8).
 *
 * §10 sets two numbers: **350 KB gzip for the entry chunk** and **250 KB for
 * any route chunk**, against a starting point of 2.96 MB raw / 817 KB gzip in
 * one file. Route-level `React.lazy` (`src/App.tsx`, `src/pages/Admin.tsx`) and
 * the `manualChunks` groups in `vite.config.ts` are what get there.
 *
 * THIS FILE MEASURES THREE THINGS, AND THE THIRD IS THE ONE THAT MATTERS MOST.
 *
 *  1. the entry chunk, and every chunk, against §10's numbers;
 *  2. that the split actually happened — every page and panel §10 names has a
 *     chunk of its own. A size test alone can be satisfied by moving code into
 *     a chunk the entry then statically imports, which improves nothing;
 *  3. **the initial payload**: the entry plus the transitive closure of its
 *     STATIC imports, which is what a browser downloads before it can render
 *     anything. A vendor chunk that the entry statically imports is part of the
 *     first byte no matter what the chunk list says, and grouping a lazy-only
 *     library with an eager one silently moves it into that closure — which is
 *     precisely what happened while this slice was being written: `ogl`,
 *     grouped with `motion` as §10 suggests, turned the model viewer's WebGL
 *     renderer into a static dependency of the home page.
 *
 * Gzip, not raw: gzip is what is transferred, and it is the number §10 states.
 *
 * The suite FAILS when `dist/` is missing rather than skipping. A budget test
 * that quietly passes because nobody built the site is the failure mode this
 * repository keeps closing (`scripts/check-studio.mjs`,
 * `scripts/test-workspaces.mjs`).
 */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformWithEsbuild } from 'vite';
import { STOREFRONT_FIXED_KB } from '../worker/lib/storeSpeed';
import { CHUNK_PRELOAD_CAP, chunkPreloads, type ViteManifest } from '../worker/lib/socialPreview';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'dist');
const ASSETS = join(DIST, 'assets');

const KB = 1024;
/**
 * §10 set 350 KB. The entry measured 258 KB gzip while `Product` (2,119 lines),
 * `Cart` (1,749), `Addresses`, `Auth` and every account surface were EAGER
 * imports — under budget, and still most of the application in the first byte.
 * Making them lazy (with an idle prefetch, so the tap stays instant) took it to
 * 60 KB, and the budget is re-cut to 120 KB: comfortable headroom for ordinary
 * work, tight enough that re-eagering a page is caught the same day.
 */
const ENTRY_BUDGET = 70 * KB; // 72 → 68 (speed audit 2026-10-16: 62.8 KB measured); 68 → 69 (2026-10-27: Print Cloud, Creative Studio and the community routes brought it to 68.0 KB); 69 → 70 (owner, 2026-11-17, DECISIONS row 339: «خصص طابعتك» — the cart route now names the printer-services words chunk in the entry's preload list, 69.0 KB measured)
/** §10: any single route chunk. */
const CHUNK_BUDGET = 250 * KB;
/**
 * The entry plus everything it statically imports — what a browser must
 * download before it can render ANYTHING. It measured 406 KB gzip when this
 * budget was first written and 185 KB after the storefront's own pages were
 * split out; 240 KB leaves room to work without leaving room to undo it.
 *
 * P1b (docs/MERCHANT_PLATFORM_V2.md §B.1 #6, docs/PERFORMANCE_LOG.md «P1b»):
 * the entry measured 81.9 KB and the initial payload 212.1 KB over four files
 * before; 65.0 KB and 181.8 KB after — the animation library's feature half
 * (`vendor-motion`, 15.7 KB) left the first paint for a lazy `LazyMotion`
 * bundle, the bell, the verify banner, the first-run sheets, the tier table
 * and the search panel became lazy, and the icons shared by lazy routes
 * became one `vendor-icons` chunk instead of 112 files under 1 KB. Both
 * budgets are re-cut to the measured number plus ~10 %: 72 KB and 200 KB.
 * Re-eagering any one of those pieces (the smallest, the tier table, is
 * 1.6 KB) still fits, so the guard is the pair of «never in the initial
 * payload» lists below, which name them; the number catches the next page.
 */
/*
 * SPEED AUDIT 2026-10-16: the animation library's core (`vendor-motion-core`,
 * 31.7 KB) left the first paint — the busy scrim and the update line fade with
 * the Web Animations API, the shell asks for the features through a dynamic
 * import and the rails import their spring on first use. 179.6 KB over four
 * files before, 148.1 KB over three after; the budget is re-cut to the
 * measured number plus ~8 %: 160 KB. `vendor-motion-core` is on the
 * «never in the initial payload» list below.
 */
const INITIAL_BUDGET = 160 * KB;
/** Existing/public stylesheets; the entry's is downloaded before first paint. */
const CSS_BUDGET = 60 * KB;
/**
 * Three new authenticated operations sheets, only after their lazy routes open.
 * 7 KB → 7.5 KB (2026-10-09): the profit page's IQD/USD display toggle (P-A)
 * measured 7,310 B over the three sheets; owner-only, lazy, never on a storefront.
 * 7.5 KB → 8.5 KB (2026-11-10): the one-person money card on the Investors and
 * Staff tabs and «أرباحي» (capital bar, why money is held, work status;
 * DECISIONS row 304) measured 8,204 B over the three sheets; the owner's and
 * the person's own pages, lazy, never on a storefront.
 * 8.5 KB → 10.5 KB (2026-11-11, the owner told before steps 4–6 of the
 * «المال والأرباح» redesign): one raise for the three steps left. Step 4 (the
 * reports' tables and the figure drawer; DECISIONS row 316) measured 9,048 B
 * over the three sheets (the finance sheet 4,662 B, from 4,188 B after steps
 * 2–3; the old order rows and paging pruned), 9,182 B after its
 * independent review (the finance sheet 4,796 B: the tables kept whole inside
 * the admin shell, the drawer's «عرض الكل»), 9,116 B after its second
 * review (the finance sheet 4,730 B: no column hidden at any width, the cards
 * without their overlay), and 9,165 B after its third (the finance sheet
 * 4,779 B: a partial comparison's reason shown on the keyboard's focus and
 * never copied with a figure); steps 5 and 6 write theirs here. Step 5 (the costs
 * section; DECISIONS row 317) measured 9,032 B over the three sheets (the
 * finance sheet 4,646 B: the missing-cost cards and the costs pages' fields
 * added, the old promotion page's `.fw-promo-*` pruned), and 9,039 B after its
 * independent review (the finance sheet 4,653 B: the missing-cost price field
 * full width on a phone), the same 9,039 B after its second review and after
 * its third (no rule changed) — all measured on step 4's second round. On top
 * of step 4's final sheet the three sheets measure 9,088 B (the finance sheet
 * 4,702 B); step 6 writes its own.
 * Still owner-only and lazy, never on a storefront (the test below).
 */
const OPERATIONS_CSS_BUDGET = 10.5 * KB;
/**
 * THE ADMIN CONSOLE SHEET (admin redesign 2026-12-14, notes for DECISIONS row
 * 402). The flat admin look — its token overrides on `html[data-adm]`, the
 * shell (sidebar, rail, top bar, phone tab bar, «المزيد» sheet) and the admin
 * kit (src/components/adminKit) — is ONE stylesheet, src/components/adminKit/
 * admin.css, imported by the admin shell only, so it is emitted with the lazy
 * `Admin` route chunk and never reaches a customer or a merchant. The public
 * gate above had 74 B left, so the admin console could not be built there; it
 * is gated here on its own, and the test below proves no public page downloads
 * it. The shell and kit use plain `adm-*` classes, never new utilities, so the
 * public sheet does not grow (it fell 48 B when DashboardLayout went).
 * Measured at the foundation: 5,000 B gzip (24,182 B minified). The budget
 * leaves room for the five page sheets imported from adminKit/pages/ (support,
 * users, trade-in, price reports, reviews): about 2 KB each at most.
 */
const ADMIN_CSS_BUDGET = 16 * KB;

/** The till, including the thermal printer, loads only on the explicit sale
 * action. No existing budget includes headroom for a second admin screen.
 * Require an isolated, bounded chunk and fail closed on a rename or merge. */
const POS_CSS_BUDGET = 6 * KB;
function posCssFile(): string {
  const files = readdirSync(ASSETS).filter(f => /^WarehouseSale-[\w-]+\.css$/.test(f));
  assert.equal(files.length, 1, 'WarehouseSale must have one private sheet');
  const file = files[0];
  const styles = readFileSync(join(ASSETS, file), 'utf8');
  assert.ok(styles.includes('.wp-shell') && styles.includes('.wp-thermal'), 'missing POS controls or printer');
  return file;
}

const ADMIN_SHEET = { file: /^Admin-[\w-]+\.css$/, root: /html\[data-adm\]\{/ } as const;
function adminCssFile(): string {
  const files = readdirSync(ASSETS).filter((f) => f.endsWith('.css') && ADMIN_SHEET.file.test(f) && ADMIN_SHEET.root.test(readFileSync(join(ASSETS, f), 'utf8')));
  assert.equal(files.length, 1, 'the admin console must have exactly one stylesheet of its own, holding its html[data-adm] tokens (the page sheets it @imports land before them)');
  return files[0];
}

const gz = (path: string) => gzipSync(readFileSync(path), { level: 9 }).length;
const kb = (n: number) => `${(n / KB).toFixed(1)} KB`;

/**
 * The STATIC imports of a built chunk. `import"./x.js"` and `from"./x.js"` are
 * static; `import("./x.js")` is dynamic and is exactly what must NOT count —
 * a lazy route is a dynamic import, and counting it would make every chunk
 * part of the initial payload.
 */
export function staticImports(code: string): string[] {
  const out = new Set<string>();
  for (const m of code.matchAll(/(?:^|[^A-Za-z0-9_$.])(?:import|from)\s*["'](\.\/[^"']+\.js)["']/g)) out.add(m[1].slice(2));
  return [...out];
}

/** The entry chunk, read from index.html rather than guessed from a file name. */
export function entryFromHtml(html: string): string | null {
  const m = /<script[^>]+type="module"[^>]+src="\/assets\/([^"]+\.js)"/.exec(html) ?? /<script[^>]+src="\/assets\/([^"]+\.js)"[^>]+type="module"/.exec(html);
  return m?.[1] ?? null;
}

test('the static-import parser counts a static import and never a dynamic one', () => {
  const code = 'import{a}from"./vendor-react-x.js";import"./side-y.js";const p=import("./Admin-z.js");export{a}from"./re-w.js";';
  assert.deepEqual(staticImports(code).sort(), ['re-w.js', 'side-y.js', 'vendor-react-x.js']);
  assert.equal(entryFromHtml('<script type="module" crossorigin src="/assets/index-abc.js"></script>'), 'index-abc.js');
});

/**
 * This suite measures the REAL build, so it builds one when there is none
 * rather than passing on nothing or failing on a checkout.
 *
 * It used to assert `existsSync(ASSETS)` and stop. That reads as strict, and
 * locally it is: a developer always has a `dist/` lying about. But `dist/` is
 * gitignored, and both deploy workflows run this gate BEFORE their build step,
 * so on a clean checkout the assertion could only ever fail — five red tests
 * that said nothing about the bundle, and, because `test:unit` chained with
 * `&&`, they took every workspace suite down with them. The local pass was no
 * better than the CI failure: it measured whatever artifact happened to be on
 * disk, possibly from another commit.
 *
 * Building here costs a few seconds exactly once, when `dist/assets` is
 * absent, and makes the number honest in both places.
 *
 * ABSENT WAS NOT A STRICT ENOUGH TEST, and the PWA work is what proved it.
 *
 * A `dist/` forty minutes older than the newest source file satisfies
 * `existsSync` perfectly, so this hook returned early and all six tests passed
 * — against a build that predated every file in the change. `dist/sw.js` and
 * `dist/_headers` did not exist, `dist/index.html` still carried the old head
 * with no `rel="manifest"` in it, and the one question the suite was there to
 * answer (does the new static import push the entry past 120 KB gzip?) went
 * unanswered while reading as a pass. A stale green is worse than a skip: a
 * skip is visible.
 *
 * So the freshness of the artifact is now part of the condition. The newest
 * mtime under `src/`, plus the three root files that end up in the bundle, is
 * compared against `dist/index.html`; older means rebuild. Comparing against
 * index.html rather than a chunk is deliberate — chunk names are
 * content-hashed, so an unchanged chunk keeps its old file, while the entry
 * document is rewritten by every build.
 */
/** The most recent mtime under a directory, or 0 if it does not exist. */
function newestMtime(path: string): number {
  if (!existsSync(path)) return 0;
  const info = statSync(path);
  if (!info.isDirectory()) return info.mtimeMs;
  let newest = info.mtimeMs;
  for (const entry of readdirSync(path)) {
    // `node_modules` cannot appear under the roots below, so there is nothing
    // to prune here and the walk stays a plain recursion.
    newest = Math.max(newest, newestMtime(join(path, entry)));
  }
  return newest;
}

/** True when `dist/` cannot possibly describe the source tree on disk. */
function distIsStale(): boolean {
  const built = newestMtime(join(DIST, 'index.html'));
  if (!built) return true;
  const sources = [
    join(ROOT, 'src'),
    join(ROOT, 'public'),
    join(ROOT, 'index.html'),
    join(ROOT, 'vite.config.ts'),
  ];
  return sources.some((path) => newestMtime(path) > built);
}

before(() => {
  if (existsSync(ASSETS) && !distIsStale()) return;
  // Vite's own entry, run with this Node: `npx` is npx.cmd on Windows, which
  // execFileSync cannot start without a shell.
  execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], { cwd: ROOT, stdio: 'inherit' });
  // What `npm run build` does after vite: the headers file the asset layer
  // applies. Without it the build below is the bare `vite build` the
  // `_headers` test exists to refuse.
  execFileSync(process.execPath, ['scripts/write-asset-headers.mjs'], { cwd: ROOT, stdio: 'inherit' });
  assert.ok(existsSync(ASSETS), 'vite build produced no dist/assets');
  assert.ok(!distIsStale(), 'vite build left dist/ older than the sources it was built from');
});

test('dist/ exists AND is newer than the sources — never a stale build', () => {
  assert.ok(existsSync(ASSETS), 'dist/assets is missing even after a build');
  // The assertion that would have caught the PWA change measuring an artifact
  // from before it existed. `before` rebuilds when this is true, so reaching
  // here still stale means the build itself did not take.
  assert.ok(!distIsStale(), 'dist/ is older than src/, public/ or index.html — every number below is from another commit');
  assert.ok(
    readdirSync(ASSETS).some((f) => f.endsWith('.js')),
    'dist/assets holds no JavaScript — a budget over an empty directory proves nothing'
  );
});

/**
 * THE HEADERS FILE IS PART OF THE BUILD, AND A BUILD WITHOUT IT ONCE MEASURED
 * AS THE SITE. The performance survey of 2026-09-29 (docs/MERCHANT_PLATFORM_V2_SURVEY.md
 * «perf-measure») ran against a dist/ produced by a bare `vite build`:
 * dist/_headers — the immutable caching of /assets/*, the CSP, HSTS — was
 * absent, and nothing said so. `npm run build` writes it after vite
 * (scripts/write-asset-headers.mjs; securityPolicy.test.ts pins the order),
 * so its absence means the artifact on disk is not what the deploy serves.
 */
test('dist/_headers exists — the build is `npm run build`, not a bare `vite build`', () => {
  const headers = join(DIST, '_headers');
  assert.ok(existsSync(headers), 'dist/_headers is missing — run `npm run build` (a bare `vite build` ships no caching or CSP headers)');
  const text = readFileSync(headers, 'utf8');
  assert.match(text, /^\/\*$/m, 'dist/_headers has no rule for the asset layer');
  assert.match(text, /^ {2}Content-Security-Policy: /m, 'dist/_headers carries no policy');
  assert.ok(
    statSync(headers).mtimeMs >= statSync(join(DIST, 'index.html')).mtimeMs,
    'dist/_headers is older than dist/index.html — vite emptied dist/ after it was written'
  );
});

/**
 * THE DOCUMENT IS PAID FOR ON EVERY VISIT (`no-cache`), and it measured 7.4 KB
 * gzip of which 5.9 KB were the source's own comments (perf-measure §3).
 * vite.config.ts strips them at build; this holds the result. Measured after
 * the strip: 2.0 KB gzip with Vite's modulepreload links in place; 4 KB fails
 * the day the strip is dropped and passes ordinary head edits.
 */
const DOCUMENT_BUDGET = 4 * KB;

test('the built document carries no HTML comments and stays under 4 KB gzip', () => {
  const html = readFileSync(join(DIST, 'index.html'), 'utf8');
  assert.equal(/<!--/.test(html), false, 'dist/index.html still carries HTML comments — the strip in vite.config.ts is not running');
  const bytes = gz(join(DIST, 'index.html'));
  console.log(`bundle: document ${kb(bytes)} gzip (${html.length} B raw)`);
  assert.ok(bytes <= DOCUMENT_BUDGET, `the document is ${kb(bytes)} gzip, over ${kb(DOCUMENT_BUDGET)}`);
});

test('the entry chunk is under 350 KB gzip and every chunk is under 250 KB', () => {
  const files = readdirSync(ASSETS).filter((f) => f.endsWith('.js'));
  assert.ok(files.length > 5, `only ${files.length} chunk(s) — the code splitting is not happening`);
  const entry = entryFromHtml(readFileSync(join(DIST, 'index.html'), 'utf8'));
  assert.ok(entry, 'index.html names no module entry script');
  assert.ok(files.includes(entry!), `index.html points at ${entry}, which dist/assets does not contain`);

  const entryBytes = gz(join(ASSETS, entry!));
  const oversize = files
    .map((f) => ({ f, bytes: gz(join(ASSETS, f)) }))
    .filter((x) => x.bytes > (x.f === entry ? ENTRY_BUDGET : CHUNK_BUDGET))
    .map((x) => `${x.f}: ${kb(x.bytes)} gzip`);

  assert.deepEqual(oversize, [], `over budget (entry ${kb(ENTRY_BUDGET)}, any chunk ${kb(CHUNK_BUDGET)}):\n${oversize.join('\n')}`);
  assert.ok(entryBytes <= ENTRY_BUDGET, `the entry chunk is ${kb(entryBytes)} gzip, over the ${kb(ENTRY_BUDGET)} of 01-TARGET.md §10`);
  console.log(`bundle: entry ${kb(entryBytes)} gzip across ${files.length} chunks`);
});

test('the initial payload — the entry plus everything it STATICALLY imports — stays small', () => {
  const entry = entryFromHtml(readFileSync(join(DIST, 'index.html'), 'utf8'))!;
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const dep of staticImports(readFileSync(join(ASSETS, file), 'utf8'))) if (!seen.has(dep)) queue.push(dep);
  }
  const total = [...seen].reduce((sum, f) => sum + gz(join(ASSETS, f)), 0);
  const detail = [...seen].sort().map((f) => `  ${f}: ${kb(gz(join(ASSETS, f)))}`).join('\n');
  console.log(`bundle: initial payload ${kb(total)} gzip over ${seen.size} file(s)\n${detail}`);
  assert.ok(total <= INITIAL_BUDGET, `the initial payload is ${kb(total)} gzip, over ${kb(INITIAL_BUDGET)}:\n${detail}`);

  // The libraries that must NEVER be in the eager closure. Each is reached
  // from exactly one lazy route, and each of them being here at some point is
  // what this assertion is remembering.
  // `Bundles` and `BundleDetail` are here because `Bundles` USED to be an
  // eager import in src/App.tsx, and the home shelf that renders the same card
  // is deliberately its own lazy chunk for the same reason: importing the
  // bundle card from the eager home page would put the card, the countdown,
  // the offer badge and the tier metadata back into every first visit.
  // P1b: the animation features (`vendor-motion`, not `vendor-motion-core`)
  // and the shared icons of the lazy routes (`vendor-icons`); the bell, the
  // verify banner, the first-run sheets, the tier table and the search panel
  // (each a lazy chunk of its own now). tests/motionLazy.test.ts says why.
  for (const lazyOnly of [
    'vendor-charts', 'vendor-qr', 'vendor-webgl', 'Bundles', 'BundleDetail', 'BundlesShelf',
    'vendor-icons', 'NotificationBell', 'EmailVerifyBanner', 'CompleteProfileSheet', 'ThemeIntroSheet', 'tierMeta', 'LiveSearchPanel', 'motionFeaturesBundle',
    // Speed audit 2026-10-16: the core too (see INITIAL_BUDGET).
    'vendor-motion-core',
  ]) {
    const found = [...seen].find((f) => f.startsWith(`${lazyOnly}-`));
    assert.equal(
      found,
      undefined,
      `${lazyOnly} is a STATIC import of the entry. It is only needed by a lazy route, so something re-grouped it or imported it eagerly — that is ${kb(gz(join(ASSETS, found ?? entry)))} gzip added to every first visit.`
    );
  }
  const features = [...seen].find((f) => /^vendor-motion-(?!core-)/.test(f));
  assert.equal(features, undefined, `the animation features (${features}) are a STATIC import of the entry again — an eager module renders \`motion.*\` instead of \`m.*\` under <MotionFeatures> (src/lib/motionFeatures.tsx)`);
});

test('the split really happened: every page and panel §10 names has a chunk of its own', () => {
  const files = readdirSync(ASSETS).filter((f) => f.endsWith('.js'));
  const has = (name: string) => files.some((f) => f.startsWith(`${name}-`));
  const missing: string[] = [];
  // The routes §10 lists, plus the admin panels of src/pages/Admin.tsx.
  for (const name of [
    'Admin', 'MerchantDashboardPage', 'Wallet', 'Checkout', 'StoreCheckout', 'Requests',
    // THE STOREFRONT'S OWN PAGES. Each was an eager import, and together they
    // were the bulk of a 942 KB entry chunk. They are lazy AND prefetched on
    // idle (src/App.tsx `prefetchable` / `useIdlePrefetch`), so nothing about
    // the tap got slower — but a regression that re-eagers one would put it
    // back in every first visit, so each is named here.
    'Product', 'Products', 'Cart', 'Addresses', 'Auth',
    'Profile', 'Orders', 'OrderDetail', 'Settings', 'Subscription',
    'Community', 'SavedProducts', 'Policies', 'Support',
    // The bundles surface: `Bundles` was EAGER and sat in the entry chunk of
    // every first visit; `BundleDetail` arrives with its route. Both are named
    // here so a regression that re-eagers either one fails loudly.
    'Bundles', 'BundleDetail',
    'Chat', 'Chats', 'Warranty', 'WarrantyVerify', 'LegacyInvestmentRedirect', 'Tools', 'Rewards', 'Referrals',
    // «المكافآت» (DECISIONS row 290): the hub, its pages and the competitions
    // are one lazy chunk of their own, never prefetched (an account surface).
    'RewardsArea',
    // The page for an unknown address (clay polish batch 2): lazy, so the
    // entry carries only its import line.
    'NotFound',
    'AdminProducts', 'AdminBundles', 'AdminTaxonomy', 'AdminWarranties', 'AdminAds', 'AdminHomeSettings',
    'AdminOverview', 'AdminUsers', 'AdminWalletRequests', 'AdminWalletSettings', 'AdminStoreSettings',
    'AdminSerials', 'AdminReviews', 'AdminKyc', 'AdminMemberships', 'AdminCoupons', 'AdminDelivery',
    'AdminCommunity', 'AdminFarmConfig',
    // §11.1 tab 4 and §14's bundle budget: the special-offers panel is its own
    // lazy chunk, so an owner who never opens it downloads none of it.
    'AdminOffers',
    // §11.1 tabs 2 and 3, plan slice 8. Both are lazy for the same reason, and
    // both are named here so a regression that drops either tab — leaving the
    // seventeen `/api/admin/mystery` routes with no UI again — fails loudly.
    'AdminMystery', 'AdminMysteryPools',
    // COMMUNITY PHASE 5 + MERCHANT P4/P5 (perf review 2026-09-30): the request
    // page (offers, discussion, compare), the order timeline, the merchant's
    // custom-order screen, the Counter's announcement sheet and the workshop
    // board rail are each a lazy chunk — named here, and kept out of the
    // entry, the store pages and the workspace frame by the test below.
    'Request', 'OrderTimeline', 'CustomOrderScreen', 'AnnouncementSheet', 'BoardRail',
    // The support assistant's + sheet (gallery, camera, voice note): fetched the
    // first time the + is pressed, never with the Support page itself.
    'AssistAttach',
    // the manualChunks groups — `vendor-motion` is the features half and
    // `vendor-motion-core` the eager half (P1b); `vendor-icons` the icons the
    // lazy routes share (vite.config.ts `iconChunk`).
    'vendor-react', 'vendor-motion', 'vendor-motion-core', 'vendor-charts', 'vendor-phone', 'vendor-qr', 'vendor-i18n', 'vendor-webgl', 'vendor-icons',
    // the store layout's tables and the storefront's theme lookups, one file (review 2026-09-30).
    'store-layout',
  ]) {
    if (!has(name)) missing.push(name);
  }
  assert.deepEqual(missing, [], `these have no chunk of their own — the lazy import or the manualChunks rule was removed:\n${missing.join(', ')}`);
});

/**
 * THE STORE PAGE'S OWN WEIGHT. A visitor to a store downloads the initial
 * payload, then the `Storefront` (or `StorefrontProduct`) chunk and whatever
 * that statically imports: the layout renderer and its schema, the theme, and
 * what the classic page shows first (hero, tab strip, Products tab). The other
 * tabs are one lazy chunk (`tabViews`, prefetched when idle), every other
 * block a second (`extra`), and the merchant's design panel a lazy chunk of
 * the dashboard — none of them may become static imports of a store page.
 *
 * THE NUMBER. Audit 05 §6.5 proposed 30 KB, measured at 24.0. Before the
 * store-layout work (W2-C) the same closure already measured 33.8 KB — 8.8 of
 * it `refusalStrings`, which `StorefrontProduct` imports for its error text.
 * The renderer brought it to 46.7: the layout schema the page normalises
 * again before it renders (6.3 KB with the normaliser), the block runtime and
 * theme, plus the share strings (merchant/share) and the Tabs primitive that
 * grew alongside. 50 KB holds that with room for ordinary work, and fails the
 * day either lazy chunk (tabViews 5.3 KB, extra 7.5 KB) is pulled back in.
 * The way down to 30: load `refusalStrings` on the first refusal (-8.8), the
 * owner's share strings with the owner's menu (-2.3).
 *
 * W2-F TOOK BOTH STEPS and added the product page's variant picker, media
 * gallery (video included) and printed-product facts: `refusalStrings` is a
 * dynamic import on the first refusal, `OwnerShareMenuItem` a lazy row of the
 * «…» menu. The closure measured 40.7 KB after it (StorefrontProduct 6.8 KB
 * with the variant UI inside it); the budget is that plus ~4 KB, so re-eagering
 * either lazy piece (8.8 / 2.3 KB) fails the same day.
 *
 * THE TYPED QUANTITY (owner, 2026-09-26: «يضغط على الرقم ويكتب الكمية»). The
 * buy bar's stepper became the shared `QuantityInput` (2.6 KB with its rules,
 * packages/pricing/src/quantity.ts), the same control as the Levonis product
 * page and both carts. The closure measured 45.5 KB with it; 47 keeps the
 * guarantee above — re-eagering the smaller lazy piece (2.3 KB) still fails.
 *
 * LEVO COMMUNITY (2026-09-28): the history-aware Back and the follow pill's
 * reset of the community page's remembered lists (a cache module of its own,
 * not the feed hook) took it to 47.1; the suspended-store page, which only a
 * sanctioned shop's visitor ever sees, became a lazy chunk (-0.8). 46.5 KB;
 * then 47.0 with the product page's lazy save/share row and the follower
 * count that moves with a follow. AT THE BUDGET: the next addition to a store
 * page makes something else lazy, or argues for a new number here.
 *
 * COMMUNITY PHASE 5 + MERCHANT P4/P5 (2026-09-30): 47,739 B as integrated —
 * 389 B from the gate. The review paid it back: ONE scheduler for the speed
 * reporter (src/lib/storeBeacon.ts `scheduleStoreVitals`, the same effect had
 * been written into both pages) and the store layout's tables as ONE file
 * (vite.config.ts `store-layout`, where Rollup had split them in three by
 * importer set) — 47,480 B with the review's own a11y fixes inside it. The
 * hero's workshop facts and the video element became small chunks of their
 * own, so a classic page no longer fetches `extra` for them.
 *
 * WHAT COUNTS (P1b). The closure is split in two: the store pages' OWN
 * weight — their chunks and the app modules they pull in, which this budget
 * has always measured — and the shared `vendor-*` chunks (the animation
 * features, the icons the lazy routes share), which are printed and capped
 * in tests/motionLazy.test.ts instead. Before P1b the animation features were
 * inside the initial payload and so invisible here; moving them out of the
 * first paint for every visitor (−30 KB gzip before paint) would otherwise
 * have read as the store pages "growing" by a chunk they already downloaded.
 * The store visitor's total, initial payload plus closure, fell (258 →
 * 250 KB gzip). What remains for the store pages themselves is to render
 * `m.*` under <MotionFeatures> (StorefrontProduct.tsx, StoreCta, the follow
 * pill) so the features leave their first paint too — P11.
 *
 * OCTOBER 6: Overlay, overlayStack and Segmented became shared lazy chunks
 * instead of riding inside the entry. A clean pre-change build (f965e1b1)
 * measured initial 188,739 B + store 47,510 B; the new build measures
 * 184,237 B + 54,260 B. The three moved primitives account for 6,639 B of
 * the apparent store growth. Keep the 47 KB store-specific cap and count
 * EVERY moved byte in an aggregate cap: 233 KB, the upper bound already
 * enforced by the speed report's 230 KB estimate plus its 3 KB tolerance.
 * This does not reward moving shared UI back into the public first paint.
 *
 * OCTOBER 9 (FX-1): the display currency reads the shop's effective USD/IQD
 * exactly (BigInt, src/lib/displayRate.ts), caches the last good rate per
 * device for the first paint, follows other tabs and re-reads the settings
 * when a tab returns (FX programme plan §13) — first-paint code by nature.
 * After moving everything that is not (the currency row and its captions
 * into the lazy menu panel, the rate formatter into its own module), a clean
 * build measures 233.4 KB against 232.6 KB at the server commit (+0.8 KB).
 * The speed tab's figure moves to 231 (worker/lib/storeSpeed.ts) and the cap
 * stays that figure plus the same 3 KB tolerance: 234 KB.
 *
 * OCTOBER 18 (the speed lanes landed together): the animation core left the
 * initial payload and is counted in the store pages' own closure instead;
 * with the category lane's early reads in the entry, a clean build measures
 * 235.9 KB against 233.5 KB just before the lanes (+2.4 KB: entry +1.5,
 * vendor-react +0.4, vendor-motion-core +0.5; the store pages' own files are
 * unchanged). The speed tab's figure moves to 234 and the cap stays that
 * figure plus the same 3 KB tolerance: 237 KB.
 */
const STOREFRONT_BUDGET = 47 * KB;
// Store interactions (2026-10-23): the verified base is already 236.9 KB.
// Blur-up and the deferred trends entry add about 0.5 KB of shared shell code;
// allow that feature cost with a 1 KB increase, keeping every other budget.
// 2026-11-13: the measured payload is unchanged in content, yet the compressed chunk names (content hashes) move it a
// few bytes either way — the live build sat 12 bytes under 239 KB and the next one, with no storefront byte changed,
// 4 bytes over. Back to the rule above: the speed tab's figure (STOREFRONT_FIXED_KB, 237) plus the 3 KB tolerance.
// 2026-11-19 (owner, «Yes, raise to 241 KB»; DECISIONS row 361): the home hero draws a per-screen slide whole over
// its blurred copy, about 0.1 KB of entry code, and the live build sat 94 bytes under 240 KB. The speed tab's
// figure moves with it (STOREFRONT_FIXED_KB 238), keeping the rule above.
const STOREFRONT_APP_BUDGET = 241 * KB;
const STOREFRONT_SHARED_UI = ['Overlay', 'overlayStack', 'Segmented'];
/** Vendor chunks a lazy page may share; they are budgeted on their own, not against a page. */
const isSharedVendor = (f: string) => /^vendor-/.test(f);
const isSharedStorefrontUi = (f: string) => STOREFRONT_SHARED_UI.some((name) => f.startsWith(`${name}-`));

function staticClosure(start: string): Set<string> {
  const seen = new Set<string>();
  const queue = [start];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const dep of staticImports(readFileSync(join(ASSETS, file), 'utf8'))) if (!seen.has(dep)) queue.push(dep);
  }
  return seen;
}

/**
 * THE PRODUCT PAGE'S OPENING, ALL OF IT (speed audit 2026-10-16): the page's
 * chunk and everything it statically imports, the shared vendors included —
 * what a cold landing on /product/:slug downloads before the page renders
 * (the Worker modulepreloads it, worker/lib/socialPreview.ts). Measured
 * 257.0 KB after `vendor-motion` (15.7 KB) left it; ~3 % over that.
 * LANDED ON THE NEWER DEFAULT BRANCH (2026-10-18): the colour and discount
 * work had grown the opening first (287.4 KB before the speed lanes); with
 * the four lanes together a clean build measures 274.7 KB, and the cap stays
 * ~3 % over that.
 * RAISED TO 284 KB BY THE OWNER (2026-11-17, DECISIONS row 339): the community
 * update had used the headroom (the live tip measured 282.8 KB) and «خصص طابعتك»
 * adds ~0.4 KB of page wiring for the lazy printer card; every word, figure and
 * control of the card itself stays in its lazy chunks.
 * RAISED TO 285 KB (2026-11-19, DECISIONS row 360): the PRO services discount
 * (packages/pricing printerServices) and the lazy filament-limit note's wiring
 * measured 284.2 KB; the note's words and request stay in their lazy chunk.
 */
const PRODUCT_OPENING_BUDGET = 285 * KB;

test('opening a product excludes below-fold reviews, closed purchase dialogs, refusal translations, the price-request panel, the knowledge tabs, the several-colours panel and the estimate notice', () => {
  const files = readdirSync(ASSETS).filter((file) => file.endsWith('.js'));
  const product = files.find((file) => file.startsWith('Product-'));
  assert.ok(product, 'the product page has its own route chunk');
  const opening = staticClosure(product!);
  const bytes = [...opening].reduce((sum, file) => sum + gz(join(ASSETS, file)), 0);
  console.log(`bundle: product opening ${kb(bytes)} gzip (complete static closure)`);
  assert.ok(bytes <= PRODUCT_OPENING_BUDGET, `the product page's opening is ${kb(bytes)} gzip, over ${kb(PRODUCT_OPENING_BUDGET)}`);
  // The Worker modulepreloads at most CHUNK_PRELOAD_CAP files of a route's closure beyond the entry
  // (socialPreview.ts chunkPreloads): one past the cap is discovered only when its importer has been parsed.
  // Asked of chunkPreloads itself on this build, so a reordered closure cannot push a file (the 32 KB animation
  // core above all) out of the document's list while the count still fits.
  const entryClosure = staticClosure(entryFromHtml(readFileSync(join(DIST, 'index.html'), 'utf8'))!);
  const beyondEntry = [...opening].filter((f) => !entryClosure.has(f));
  assert.ok(beyondEntry.length <= CHUNK_PRELOAD_CAP, `the product opening is ${beyondEntry.length} files beyond the entry; the document preloads ${CHUNK_PRELOAD_CAP}`);
  const manifest = JSON.parse(readFileSync(join(DIST, '.vite', 'manifest.json'), 'utf8')) as ViteManifest;
  const preloaded = new Set(chunkPreloads(manifest, 'src/pages/Product.tsx').scripts.map((href) => href.replace(/^\/assets\//, '')));
  assert.deepEqual(beyondEntry.filter((f) => !preloaded.has(f)), [], 'every file of the product opening beyond the entry is in the document\'s modulepreloads');
  const motionCore = [...opening].find((f) => f.startsWith('vendor-motion-core-'));
  assert.ok(!motionCore || entryClosure.has(motionCore) || preloaded.has(motionCore), 'the animation core reaches a product landing with the document, never late');
  // «طلب السعر» (DECISIONS row 240) is mounted only for a product or selection with no price: a priced page never pays for it.
  // The Bambu import spec §G.6: the knowledge tabs (specifications, documents …) load near the viewport, never with the page.
  // docs/ux/COLOUR-QUANTITIES.md §3.11: «عدة ألوان» (the per-colour list, the batch add, its sheet) loads when the
  // switch is reached — most product visits never open it.
  // docs/SMART_PRICING.md §5.3: «سعر تقديري»'s notice and «تواصل معنا» are mounted only for an estimated selection, and
  // the words of an estimated price (`priceEstimates`, the contract) come with them or with an estimate refusal.
  for (const name of ['ReviewSection', 'CheaperElsewhereSheet', 'GiniInstalmentsSheet', 'refusalStrings', 'PriceRequestPanel', 'ProductKnowledgeTabs', 'ColourQuantityPanel', 'EstimateNotice', 'priceEstimates']) {
    const file = files.find((candidate) => candidate.startsWith(`${name}-`));
    assert.ok(file, `${name} remains available in its own deferred chunk`);
    assert.equal(opening.has(file!), false, `${name} became a static product import and would compete with the lead image`);
  }
  // THE ANIMATION FEATURES ARE NOT ON THE PRODUCT'S FIRST PAINT (speed audit
  // 2026-10-16). `vendor-motion` (16 KB gzip: projection, drag, layout) was in
  // this closure through one importer, ui/Note.tsx's `motion` proxy, and as the
  // last of the document's modulepreloads to land it held the page's first
  // render back about 0.2 s on a phone. The opening renders `m.*` or plain
  // elements; the features arrive later, from idle or the first touch.
  const features = files.find((f) => /^vendor-motion-(?!core-)/.test(f));
  assert.ok(features, 'no vendor-motion chunk — the features half was regrouped');
  assert.equal(opening.has(features!), false, `${features} is a static product import again — a module of the product's opening renders the \`motion\` proxy (src/lib/motionFeatures.tsx says what to render instead)`);
});

test('the storefront owns at most 47 KB gzip and its complete app payload stays under 239 KB, with other blocks lazy', () => {
  const files = readdirSync(ASSETS).filter((f) => f.endsWith('.js'));
  const chunk = (name: string) => files.find((f) => f.startsWith(`${name}-`));
  const initial = staticClosure(entryFromHtml(readFileSync(join(DIST, 'index.html'), 'utf8'))!);
  const pages = ['Storefront', 'StorefrontProduct'].map((name) => {
    const f = chunk(name);
    assert.ok(f, `${name} has no chunk of its own`);
    return f!;
  });
  const beyond = new Set<string>();
  for (const page of pages) for (const f of staticClosure(page)) if (!initial.has(f)) beyond.add(f);
  const app = [...beyond].filter((f) => !isSharedVendor(f));
  const sharedUi = app.filter(isSharedStorefrontUi);
  const own = app.filter((f) => !isSharedStorefrontUi(f));
  const vendor = [...beyond].filter(isSharedVendor);
  const total = own.reduce((sum, f) => sum + gz(join(ASSETS, f)), 0);
  const appTotal = app.reduce((sum, f) => sum + gz(join(ASSETS, f)), 0);
  const detail = own.sort().map((f) => `  ${f}: ${kb(gz(join(ASSETS, f)))}`).join('\n');
  console.log(`bundle: storefront-specific pages ${kb(total)} gzip beyond the initial payload\n${detail}`);
  console.log(`bundle: storefront shared UI ${sharedUi.map((f) => `${f} ${kb(gz(join(ASSETS, f)))}`).join(', ') || 'none'}`);
  console.log(`bundle: storefront pages also share ${vendor.map((f) => `${f} ${kb(gz(join(ASSETS, f)))}`).join(', ') || 'no vendor chunk'}`);
  assert.ok(total <= STOREFRONT_BUDGET, `the storefront pages add ${kb(total)} gzip, over ${kb(STOREFRONT_BUDGET)}:\n${detail}`);
  // P4: the speed tab's «ثابت للتطبيق» row (worker/lib/storeSpeed.ts STOREFRONT_FIXED_KB) IS this
  // measurement — the initial payload plus the storefront pages' own closure — so the number a
  // merchant is shown cannot drift from the build by more than 3 KB.
  // The animation library's core left the initial payload (speed audit
  // 2026-10-16) but the store pages still render `m.*`, so it is in their own
  // closure now: a store visitor downloads it as before, and the figure counts it.
  const storeCore = vendor.filter((f) => f.startsWith('vendor-motion-core-')).reduce((sum, f) => sum + gz(join(ASSETS, f)), 0);
  const fixedBytes = [...initial].reduce((sum, f) => sum + gz(join(ASSETS, f)), 0) + appTotal + storeCore;
  assert.ok(fixedBytes <= STOREFRONT_APP_BUDGET,
    `the storefront app payload, including all shared UI, is ${kb(fixedBytes)}, over ${kb(STOREFRONT_APP_BUDGET)}`);
  const fixed = fixedBytes / KB;
  console.log(`bundle: a store page's fixed app weight ${fixed.toFixed(1)} KB (STOREFRONT_FIXED_KB = ${STOREFRONT_FIXED_KB})`);
  assert.ok(
    Math.abs(fixed - STOREFRONT_FIXED_KB) <= 3,
    `worker/lib/storeSpeed.ts STOREFRONT_FIXED_KB is ${STOREFRONT_FIXED_KB} but the build measures ${fixed.toFixed(1)} KB — update the figure the speed tab shows`
  );

  assert.ok(chunk('extra'), 'the non-classic blocks have no lazy chunk of their own');
  assert.ok(chunk('StoreDesignPanel'), 'the store design panel is not a lazy chunk');
  assert.ok(chunk('tabViews'), 'the other tabs\' views have no lazy chunk of their own');
  // P4: the real-user speed reporter is imported after load + idle, never statically.
  assert.ok(chunk('storeVitals'), 'the speed reporter has no lazy chunk of its own');
  // P5: the page background's media (poster, image, video) arrives after the blocks.
  assert.ok(chunk('BackgroundMedia'), 'the background media layer has no lazy chunk of its own');
  // Review 2026-09-30: the hero's workshop facts row and the moving picture are small chunks of their own —
  // a classic store no longer fetches the 9 KB `extra` chunk for either.
  assert.ok(chunk('workshopFacts'), 'the workshop facts row has no lazy chunk of its own');
  assert.ok(chunk('StoreVideo'), 'the store video element has no lazy chunk of its own');
  for (const piece of ['workshopFacts', 'StoreVideo']) {
    assert.equal(staticClosure(chunk(piece)!).has(chunk('extra')!), false, `${piece} statically pulls in the non-classic blocks' chunk`);
  }
  for (const lazyOnly of ['extra', 'tabViews', 'StoreDesignPanel', 'MerchantDashboardPage', 'vendor-charts', 'storeVitals', 'BackgroundMedia', 'workshopFacts', 'StoreVideo', 'refusalStrings', 'OwnerShareMenuItem']) {
    const found = [...beyond, ...initial].find((f) => f.startsWith(`${lazyOnly}-`));
    assert.equal(found, undefined, `${lazyOnly} is a STATIC import of a storefront page — every store visit would download it`);
  }
});

/**
 * THE MERCHANT WORKSPACE'S FRAME (W3-A). `/merchant` used to be one eager
 * 65.3 KB gzip chunk (103.1 KB with its closure beyond the initial payload):
 * opening the Overview downloaded every tab. The workspace is now a small
 * shell — the route element, the one nav table, the top bar, the sidebar /
 * rail / phone tabs, the router — and every screen is its own lazy chunk,
 * fetched when its address is opened. The palette and the phone's «More»
 * sheet load the first time they are opened.
 *
 * THE NUMBERS. Audit 05 §6.5 proposed 25 KB gzip for the shell. Measured at
 * W3-A: the shell chunk 20.5 KB (a third of it the words of the store-status
 * reasons and the nav in Arabic, English and Sorani), 28.3 KB with its closure
 * beyond the initial payload (the store bell, the toast stack, the menu
 * primitive and the nav icons). The budgets are that plus ~4 KB, so pulling
 * any screen back into the frame (the smallest, CustomersSection, is 1 KB; a
 * typical one 5–10 KB) fails the same day.
 *
 * THE APPROVAL AXIS (Community V3 push 1.2, DECISIONS row 257). The frame had
 * grown to 32,727 bytes of its 32,768 by then. The workspace now says when a
 * merchant is not approved — the «بانتظار الاعتماد» pill, its one sentence in
 * three languages and the link to the application — a measured +0.3 KB (33,034 bytes) after
 * the no-store answer moved OUT of the frame into a lazy chunk
 * (merchantApplication/NoStoreApplication.tsx). The closure budget moves by
 * half a kilobyte, so a screen pulled back into the frame (1 KB at the
 * smallest) still fails the same day.
 *
 * HASH NOISE (2026-11-11). Every chunk of the frame imports the entry chunk by
 * its content-hashed name, and the entry names every lazy chunk of the site, so
 * a change ANYWHERE (here the owner's finance screens) renames the entry and
 * moves the frame's gzip by a few dozen bytes. With the merchant code
 * untouched, builds of that day measured 33,282–33,308 bytes against the
 * 33,280-byte line — one passed, the next failed. The closure budget moves by
 * a quarter kilobyte; a screen pulled back into the frame (1 KB at the
 * smallest) still fails the same day.
 */
const WORKSPACE_SHELL_BUDGET = 25 * KB;
const WORKSPACE_CLOSURE_BUDGET = 32.75 * KB;
/** The screens: each must have a chunk of its own and none may be a static import of the frame. */
const WORKSPACE_SCREENS = [
  'CommandCenter', 'SalesTabs', 'CatalogTabs', 'ProductsManager', 'PrintersTab', 'CostingTab', 'StoreSettingsTab',
  'StoreDesignPanel', 'MerchantFinance', 'DeliverySettingsEditor', 'MerchantInbox', 'AnalyticsSection', 'ReviewsSection',
  // W0: the search is one lazy chunk — its model, its requests and the palette primitive.
  'CustomersSection', 'RequestsSection', 'NotificationsSection', 'WorkspacePalette', 'MoreSheet',
  // W3-B: the orders address picks the list or the order's own screen, each lazy.
  'OrdersSection', 'OrderDetailScreen',
  // P3b: the orders list itself is a lazy chunk beside the order screen.
  'OrdersList',
  // W0: language, account, help and sign-out — the frame carries only its slot.
  'AccountMenu',
];

test('the merchant workspace shell is small, stays out of every customer closure, and loads each screen lazily', () => {
  const files = readdirSync(ASSETS).filter((f) => f.endsWith('.js'));
  const chunk = (name: string) => files.find((f) => f.startsWith(`${name}-`));
  const shell = chunk('MerchantDashboardPage');
  assert.ok(shell, 'the workspace shell has no chunk of its own');
  const initial = staticClosure(entryFromHtml(readFileSync(join(DIST, 'index.html'), 'utf8'))!);
  assert.equal(initial.has(shell!), false, 'the workspace shell is in the initial payload');

  const own = gz(join(ASSETS, shell!));
  // The shell's own closure; the shared vendor chunks are accounted as for the store pages above.
  const closure = [...staticClosure(shell!)].filter((f) => !initial.has(f) && !isSharedVendor(f));
  const total = closure.reduce((sum, f) => sum + gz(join(ASSETS, f)), 0);
  const detail = closure.sort().map((f) => `  ${f}: ${kb(gz(join(ASSETS, f)))}`).join('\n');
  console.log(`bundle: workspace shell ${kb(own)} gzip, ${kb(total)} with its closure beyond the initial payload\n${detail}`);
  assert.ok(own <= WORKSPACE_SHELL_BUDGET, `the workspace shell is ${kb(own)} gzip, over ${kb(WORKSPACE_SHELL_BUDGET)}`);
  assert.ok(total <= WORKSPACE_CLOSURE_BUDGET, `the workspace shell adds ${kb(total)} gzip, over ${kb(WORKSPACE_CLOSURE_BUDGET)}:\n${detail}`);
  // The shared vendor chunks the shell reaches are printed too, and the one
  // that matters is pinned: the frame renders `m.*` under <MotionFeatures>, so
  // the animation FEATURES half (`vendor-motion`, 16 KB gzip) is never a static
  // import of it again — a re-eagered `motion.*` in the shell used to hide
  // behind `isSharedVendor` while the shell number stayed green (perf review 2026-09-30).
  const shellVendor = [...staticClosure(shell!)].filter((f) => !initial.has(f) && isSharedVendor(f));
  console.log(`bundle: workspace shell also shares ${shellVendor.map((f) => `${f} ${kb(gz(join(ASSETS, f)))}`).join(', ') || 'no vendor chunk'}`);
  assert.equal(
    shellVendor.find((f) => /^vendor-motion-(?!core-)/.test(f)),
    undefined,
    'the animation features chunk is a STATIC import of the workspace shell — an element renders motion.* instead of m.* under <MotionFeatures>'
  );

  const inShell = new Set(closure);
  for (const name of WORKSPACE_SCREENS) {
    const f = chunk(name);
    assert.ok(f, `${name} has no chunk of its own — a workspace screen was made eager`);
    assert.equal(inShell.has(f!), false, `${name} is a STATIC import of the workspace shell — opening /merchant would download it`);
    assert.equal(initial.has(f!), false, `${name} is in the initial payload`);
  }
  // P4: the builder's «السرعة» tab is a lazy chunk of the builder, fetched when the tab opens.
  assert.ok(chunk('SpeedPanel'), 'the speed tab has no chunk of its own');
  assert.equal(staticClosure(chunk('StoreDesignPanel')!).has(chunk('SpeedPanel')!), false, 'the speed tab is a static import of the builder');
  // Nothing of the workspace reaches a store visitor either.
  const storefront = new Set(['Storefront', 'StorefrontProduct'].flatMap((n) => [...staticClosure(chunk(n)!)]));
  for (const name of ['MerchantDashboardPage', ...WORKSPACE_SCREENS]) {
    const f = chunk(name)!;
    assert.equal(storefront.has(f), false, `${name} is a static import of a storefront page`);
  }
});

/**
 * THE ANALYTICS SCREEN DRAWS ITS OWN CHARTS (W3-B). Its charts are in-house
 * SVG (src/components/merchant/analytics/charts.tsx), so the screen must never
 * pull the storefront's chart library (`vendor-charts`, ~120 KB gzip) or any
 * other chart package into the workspace. Measured at W3-B: the screen chunk
 * 11.0 KB gzip; 16 KB leaves room to work, and fails the day a library
 * arrives. The order screen measured 7.4 KB (budget 12 KB).
 */
const ANALYTICS_SCREEN_BUDGET = 16 * KB;
const ORDER_SCREEN_BUDGET = 12 * KB;
/**
 * TODAY (CommandCenter) is the merchant's landing screen on every workspace
 * open. Measured after the perf review of 2026-09-30: the chunk 14.8 KB gzip
 * (the Counter's three-language strings ride in it), its closure beyond the
 * shell 18 KB — the restock sheet is a lazy chunk, the refusal sentences load
 * on the first refusal, and the `motion` proxy is gone from it AND from the
 * switch it renders. 18 KB leaves room for a line, not for a sheet or a
 * sentence table; the two names below are the ones that used to sneak in.
 */
const TODAY_SCREEN_BUDGET = 18 * KB;

test('the analytics, order and Today screens stay small and never pull in a chart library, the animation features or the refusal sentences', () => {
  const files = readdirSync(ASSETS).filter((f) => f.endsWith('.js'));
  const chunk = (name: string) => files.find((f) => f.startsWith(`${name}-`));
  const shell = chunk('MerchantDashboardPage')!;
  const initial = staticClosure(entryFromHtml(readFileSync(join(DIST, 'index.html'), 'utf8'))!);
  const shellClosure = staticClosure(shell);
  for (const [name, budget] of [['AnalyticsSection', ANALYTICS_SCREEN_BUDGET], ['OrderDetailScreen', ORDER_SCREEN_BUDGET], ['CommandCenter', TODAY_SCREEN_BUDGET]] as const) {
    const f = chunk(name);
    assert.ok(f, `${name} has no chunk of its own`);
    const own = gz(join(ASSETS, f!));
    const beyond = [...staticClosure(f!)].filter((x) => !initial.has(x) && !shellClosure.has(x));
    console.log(`bundle: ${name} ${kb(own)} gzip; beyond the shell: ${beyond.join(', ')}`);
    assert.ok(own <= budget, `${name} is ${kb(own)} gzip, over ${kb(budget)}`);
    assert.equal(beyond.some((x) => /^vendor-charts-/.test(x)), false, `${name} pulls the chart library in`);
    if (name === 'CommandCenter') {
      assert.equal(beyond.some((x) => /^vendor-motion-(?!core-)/.test(x)), false, `${name} carries the animation features statically — an element (or a primitive it renders) uses motion.* instead of m.* under <MotionFeatures>`);
      assert.equal(beyond.some((x) => /^refusalStrings-/.test(x)), false, `${name} carries the refusal sentences statically — load them on the first refusal`);
      assert.equal(beyond.some((x) => /^RestockSheet-/.test(x)), false, `${name} imports the restock sheet statically — it opens on a tap, as a lazy chunk`);
    }
  }
});

/**
 * THE PHASE-5 SCREENS STAY LAZY (perf review 2026-09-30). The request page,
 * the order timeline, the custom-order screen, the announcement sheet and the
 * workshop board rail were new lazy chunks the gate did not name: a static
 * import of any of them would have added it to every first visit, every store
 * visit or every workspace open without a test failing. Each must be a chunk
 * of its own and a static import of none of those closures; the announcement
 * sheet opens on a tap from Today, so it is not in Today's closure either.
 */
const PHASE5_LAZY = ['Request', 'OrderTimeline', 'CustomOrderScreen', 'AnnouncementSheet', 'BoardRail', 'RequestNew'] as const;

test('the Phase-5 screens are lazy chunks outside the entry, the store pages, the workspace frame and Today', () => {
  const files = readdirSync(ASSETS).filter((f) => f.endsWith('.js'));
  const chunk = (name: string) => files.find((f) => f.startsWith(`${name}-`));
  const initial = staticClosure(entryFromHtml(readFileSync(join(DIST, 'index.html'), 'utf8'))!);
  const storefront = new Set(['Storefront', 'StorefrontProduct'].flatMap((n) => [...staticClosure(chunk(n)!)]));
  const shell = staticClosure(chunk('MerchantDashboardPage')!);
  const today = staticClosure(chunk('CommandCenter')!);
  for (const name of PHASE5_LAZY) {
    const f = chunk(name);
    assert.ok(f, `${name} has no chunk of its own — its lazy import was removed`);
    console.log(`bundle: ${name} ${kb(gz(join(ASSETS, f!)))} gzip (lazy)`);
    assert.equal(initial.has(f!), false, `${name} is in the initial payload — every first visit would download it`);
    assert.equal(storefront.has(f!), false, `${name} is a static import of a store page`);
    assert.equal(shell.has(f!), false, `${name} is a static import of the workspace frame — opening /merchant would download it`);
  }
  assert.equal(today.has(chunk('AnnouncementSheet')!), false, 'the announcement sheet is a static import of Today — it opens on a tap, as a lazy chunk');
  // The board rail is fetched by the community home only for a signed-in workshop — never inside the home's own chunk.
  assert.equal(staticClosure(chunk('Community')!).has(chunk('BoardRail')!), false, 'the board rail is a static import of the community home');
});

const operationsSheets = [
  { name: 'finance workspace', file: /^FinanceWorkspace-[\w-]+\.css$/, root: /\.fw\{/ },
  { name: 'inventory workspace', file: /^AdminInventory-[\w-]+\.css$/, root: /\.inventory-workspace\{/ },
  { name: 'linked-account earnings', file: /^shared-[\w-]+\.css$/, root: /\.fp\{/ },
] as const;

function operationsCssFiles(): Set<string> {
  const files = readdirSync(ASSETS).filter((f) => f.endsWith('.css'));
  return new Set(operationsSheets.flatMap((sheet) => {
    const matches = files.filter((f) => sheet.file.test(f) && sheet.root.test(readFileSync(join(ASSETS, f), 'utf8')));
    assert.equal(matches.length, 1, `${sheet.name} must have exactly one dedicated scoped stylesheet`);
    return matches;
  }));
}

/**
 * NO COMMUNITY SHEET WAITS OUTSIDE THE COUNT (community UI plan B1, B1FIX-R2-REG-1). A stylesheet
 * that a module imports ships with the first page that imports that module; until a page does, no
 * build carries it, and the total below cannot see it. The community kit once kept the looks of its
 * controls in three such sheets beside their modules: the public total read 60,326 B, while a page
 * that used the kit made it 61,383 B (57 B under the gate), and split, the sheets gzipped 338 B more
 * than in one. The kit is one sheet again (src/styles/community.css, every look of it), and this
 * counts any community sheet a build does not carry yet at its own minified gzip, as it would ship,
 * so the headroom never reads better than a page that uses the kit makes it.
 *
 * Measured at that fix (vite build, gzip 9; the same with and without a page importing the kit):
 * the community sheet 2,947 B, public CSS 60,974 of 61,440 B, so 466 B are left for B2 to D. The
 * plan budgeted about 1.2 KB for B1; the tokens alone are about 920 B. Keeping the kit at this cost
 * is accepted in DECISIONS row 270 (7); the sheet may not grow (B1FIX-R3-REG-1, the test «the community scope costs no more than …»).
 */
const COMMUNITY_SHEET = 'src/styles/community.css';
function communitySheets(): string[] {
  const under = (dir: string) => (existsSync(join(ROOT, dir)) ? (readdirSync(join(ROOT, dir), { recursive: true }) as string[]).filter((f) => f.endsWith('.css')).map((f) => `${dir}/${f.split('\\').join('/')}`) : []);
  return [COMMUNITY_SHEET, ...under('src/components/community'), ...under('src/pages/community')];
}
/** A sheet is carried when one built stylesheet holds every `cm-` class it styles. */
export function sheetCarried(source: string, built: string[]): boolean {
  const classes = [...new Set(source.replace(/\/\*[\s\S]*?\*\//g, '').match(/\.cm-[a-z0-9-]+/g) ?? [])];
  return classes.length > 0 && built.some((css) => classes.every((c) => new RegExp(`\\${c}(?![a-z0-9-])`).test(css)));
}
async function shippedGzip(source: string): Promise<number> {
  const { code } = await transformWithEsbuild(source, 'sheet.css', { loader: 'css', minify: true });
  return gzipSync(Buffer.from(code), { level: 9 }).length;
}
async function pendingCommunityCss(built: string[]): Promise<{ f: string; bytes: number }[]> {
  const out: { f: string; bytes: number }[] = [];
  for (const f of communitySheets()) {
    const source = readFileSync(join(ROOT, f), 'utf8');
    if (!sheetCarried(source, built)) out.push({ f, bytes: await shippedGzip(source) });
  }
  return out;
}

test('a community sheet that no build carries yet is counted at its own gzip', async () => {
  const built = readdirSync(ASSETS).filter((f) => f.endsWith('.css')).map((f) => readFileSync(join(ASSETS, f), 'utf8'));
  // The scope sheet, the whole kit, is in the build: one built stylesheet holds every class it styles.
  assert.ok(sheetCarried(readFileSync(join(ROOT, COMMUNITY_SHEET), 'utf8'), built), `${COMMUNITY_SHEET} is not in the build, or a kit look fell out of it`);
  // A sheet beside a module no page imports is not, and it counts what it would ship.
  const waiting = "@layer theme, base, components, utilities;\n[data-surface='community'] .cm-probe-only { block-size: 44px; }";
  assert.equal(sheetCarried(waiting, built), false);
  assert.ok((await shippedGzip(waiting)) > 40, 'a waiting sheet is counted at nothing');
});

/**
 * THE ACCEPTED COST OF B1 (community UI plan B1, B1FIX-R3-REG-1; DECISIONS row 270 (7)). The plan budgets about
 * 1.2 KB gzip for the community sheet (plan B1 and its risk register). With the whole kit the sheet
 * was 2,947 B and the scope module (CommunitySurface: the surface and its portal stamping) 911 B of JS
 * beyond the initial payload, and every community page pays both on its first load: against the live
 * head, /community +3,963 B, /community/projects +4,036 B, /community/projects/:id +3,962 B,
 * /requests +4,064 B, /requests/:id +3,949 B (vite build, gzip 9, at the round-3 review). The plan
 * item does not meet its own budget. DECISIONS row 270 (7) accepts that cost as the price of the
 * reference screenshots in two themes, rather than cutting the kit back to the plan. Those two figures
 * are the accepted cost, not a budget to fill: neither may grow without a new decision. The module names two hashed chunks and
 * the export letters Rollup deals out across chunks, which move its gzip by a few bytes on any rebuild
 * (909 to 913 B for the same source), so it is weighed with those set aside: 889 B for the 911 B of the
 * review. The measured deltas at each landing are written into its commit message (plan R6).
 */
const COMMUNITY_SHEET_UNDER_DECISION = 2947;
const COMMUNITY_SCOPE_JS_UNDER_DECISION = 889;
/** The gzip of a chunk with the hashed names of other chunks and the cross-chunk export letters masked. */
const withoutChunkLetters = (path: string) =>
  gzipSync(
    Buffer.from(
      readFileSync(path, 'utf8')
        .replace(/-[A-Za-z0-9_-]{8}(\.(?:js|css))/g, '-00000000$1')
        .replace(/import\{([^}]*)\}from/g, (_, list: string) => `import{${list.replace(/[\w$]+ as /g, '? as ')}}from`)
        .replace(/export\{([^}]*)\}/g, (_, list: string) => `export{${list.replace(/ as [\w$]+/g, ' as ?')}}`)
    ),
    { level: 9 }
  ).length;

test('the community scope costs no more than the figures DECISIONS row 270 accepts', () => {
  const files = readdirSync(ASSETS);
  const sheet = files.find((f) => f.startsWith('CommunitySurface-') && f.endsWith('.css'));
  const scope = files.find((f) => f.startsWith('CommunitySurface-') && f.endsWith('.js'));
  assert.ok(sheet && scope, 'the community scope is no longer a lazy chunk with its own sheet');
  const css = gz(join(ASSETS, sheet!));
  const js = withoutChunkLetters(join(ASSETS, scope!));
  console.log(`bundle: community scope ${css} B css (plan about 1.2 KB, ${COMMUNITY_SHEET_UNDER_DECISION} B accepted in DECISIONS row 270) and ${gz(join(ASSETS, scope!))} B js, ${js} B without the letters of other chunks (${COMMUNITY_SCOPE_JS_UNDER_DECISION} B accepted in DECISIONS row 270), gzip`);
  assert.ok(css <= COMMUNITY_SHEET_UNDER_DECISION, `the community sheet is ${css} B gzip, more than the ${COMMUNITY_SHEET_UNDER_DECISION} B DECISIONS row 270 accepts: cut a rule, or decide again`);
  assert.ok(js <= COMMUNITY_SCOPE_JS_UNDER_DECISION, `the community scope module is ${js} B gzip without the letters of other chunks, more than the ${COMMUNITY_SCOPE_JS_UNDER_DECISION} B DECISIONS row 270 accepts: cut a rule, or decide again`);
});

test('the stylesheets stay under their budget', async () => {
  // The same 60 KiB budget still covers all existing/public styles. Only
  // named and independently capped private sheets can leave this total.
  // Each needs an isolation proof below, including the on-demand POS sheet.
  const css = readdirSync(ASSETS).filter((f) => f.endsWith('.css'));
  assert.ok(css.length > 0, 'no stylesheet was emitted at all');
  const each = css.map((f) => ({ f, bytes: gz(join(ASSETS, f)) })).sort((a, b) => b.bytes - a.bytes);
  const operations = operationsCssFiles();
  const admin = adminCssFile();
  const pos = posCssFile();
  const posBytes = gz(join(ASSETS, pos));
  console.log(`bundle: private warehouse sale css ${posBytes} B gzip, limit ${POS_CSS_BUDGET} B`);
  assert.ok(posBytes <= POS_CSS_BUDGET, `the POS stylesheet is ${posBytes} B gzip, over ${POS_CSS_BUDGET} B`);
  const baseline = each.filter((x) => !operations.has(x.f) && x.f !== admin && x.f !== pos);
  const feature = each.filter((x) => operations.has(x.f));
  // Every community sheet a build does not carry yet ships with the first page that imports it: count it now.
  const pending = await pendingCommunityCss(css.map((f) => readFileSync(join(ASSETS, f), 'utf8')));
  const total = baseline.reduce((sum, x) => sum + x.bytes, 0) + pending.reduce((sum, x) => sum + x.bytes, 0);
  const operationsTotal = feature.reduce((sum, x) => sum + x.bytes, 0);
  console.log(`bundle: original/public css ${kb(total)} gzip (${total} B, ${CSS_BUDGET - total} B under the gate) over ${baseline.length} file(s)${pending.length ? ` and ${pending.length} community sheet(s) no build carries yet (${pending.map((x) => `${x.f} ${x.bytes} B`).join(', ')})` : ''} — ${baseline.map((x) => `${x.f} ${kb(x.bytes)}`).join(', ')}`);
  const scope = each.find((x) => x.f.startsWith('CommunitySurface-'));
  if (scope) console.log(`bundle: community css (the scope and the whole kit, one sheet) ${scope.bytes} B gzip`);
  assert.ok(total <= CSS_BUDGET, `the stylesheets total ${kb(total)} gzip, over ${kb(CSS_BUDGET)}${pending.length ? `, ${pending.map((x) => x.f).join(', ')} included (no page imports it yet; it ships with the first that does)` : ''}`);
  console.log(`bundle: private operations css ${kb(operationsTotal)} gzip over ${operations.size} file(s), limit ${kb(OPERATIONS_CSS_BUDGET)} — ${feature.map((x) => `${x.f} ${kb(x.bytes)}`).join(', ')}`);
  assert.ok(operationsTotal <= OPERATIONS_CSS_BUDGET, `the private operations stylesheets total ${kb(operationsTotal)} gzip, over ${kb(OPERATIONS_CSS_BUDGET)}`);
  const adminBytes = gz(join(ASSETS, admin));
  console.log(`bundle: admin console css ${adminBytes} B gzip (${admin}), limit ${kb(ADMIN_CSS_BUDGET)}`);
  assert.ok(adminBytes <= ADMIN_CSS_BUDGET, `the admin console stylesheet is ${kb(adminBytes)} gzip, over ${kb(ADMIN_CSS_BUDGET)}`);
});

test('only opening the admin warehouse sale loads its code and thermal receipt sheet', () => {
  type Entry = { file: string; imports?: string[]; dynamicImports?: string[]; css?: string[]; isDynamicEntry?: boolean };
  const manifest = JSON.parse(readFileSync(join(DIST, '.vite', 'manifest.json'), 'utf8')) as Record<string, Entry>;
  const key = 'src/components/adminOrders/WarehouseSale.tsx';
  const entry = manifest[key];
  assert.equal(entry?.isDynamicEntry, true, 'POS must be its own dynamic entry');
  const sheet = 'assets/' + posCssFile();
  assert.deepEqual(entry.css, [sheet], 'only the POS entry should own the sheet');
  // Disallow a single static edge anywhere, which also rules out transitive
  // imports into the initial page, storefront, merchant and admin bundles.
  const launchers: string[] = [];
  for (const [source, item] of Object.entries(manifest)) {
    if (source === key) continue;
    assert.ok(!item.imports?.includes(key), `POS is a static dependency of ${source}`);
    assert.ok(!item.css?.includes(sheet), `POS styles are shared with ${source}`);
    if (item.dynamicImports?.includes(key)) launchers.push(source);
  }
  assert.deepEqual(launchers, ['src/components/adminOrders/OrdersBoard.tsx']);
  assert.ok(!readFileSync(join(DIST, 'index.html'), 'utf8').includes(sheet), 'the homepage directly links POS styles');
});

test('the admin console stylesheet belongs to the lazy Admin route and stays outside every public static closure', () => {
  type ManifestEntry = { file: string; imports?: string[]; css?: string[]; isDynamicEntry?: boolean };
  const manifest = JSON.parse(readFileSync(join(DIST, '.vite', 'manifest.json'), 'utf8')) as Record<string, ManifestEntry>;
  const byFile = new Map(Object.values(manifest).map((entry) => [entry.file.replace(/^assets\//, ''), entry]));
  const cssFor = (closure: Set<string>) => new Set([...closure].flatMap((file) => (byFile.get(file)?.css ?? []).map((f) => f.replace(/^assets\//, ''))));
  const files = readdirSync(ASSETS).filter((f) => f.endsWith('.js'));
  const chunk = (name: string) => files.find((f) => f.startsWith(`${name}-`));
  const sheet = adminCssFile();
  const admin = chunk('Admin');
  assert.ok(admin, 'the admin page has no lazy chunk of its own');
  assert.equal(byFile.get(admin!)?.isDynamicEntry, true, 'the admin page is not a dynamic entry');
  assert.ok(cssFor(staticClosure(admin!)).has(sheet), `${sheet} is not downloaded with the admin page`);
  const initial = entryFromHtml(readFileSync(join(DIST, 'index.html'), 'utf8'))!;
  const publicNames = ['Storefront', 'StorefrontProduct', 'Product', 'Products', 'Cart', 'Checkout', 'StoreCheckout', 'Auth', 'Addresses', 'Profile', 'Orders', 'OrderDetail', 'Settings', 'Subscription', 'Community', 'SavedProducts', 'Policies', 'Support', 'MerchantDashboardPage'];
  for (const [name, file] of [['initial', initial], ...publicNames.map((name) => [name, chunk(name)])]) {
    assert.ok(file, `${name} has no built chunk`);
    const closure = staticClosure(file!);
    assert.equal(closure.has(admin!), false, `the admin page is a static dependency of ${name}`);
    assert.equal(cssFor(closure).has(sheet), false, `${sheet} is downloaded with ${name}`);
  }
});

test('the three operations stylesheets stay outside every public static closure', () => {
  type ManifestEntry = { file: string; imports?: string[]; css?: string[]; isDynamicEntry?: boolean };
  const manifest = JSON.parse(readFileSync(join(DIST, '.vite', 'manifest.json'), 'utf8')) as Record<string, ManifestEntry>;
  const byFile = new Map(Object.values(manifest).map((entry) => [entry.file.replace(/^assets\//, ''), entry]));
  const cssFor = (closure: Set<string>) => new Set([...closure].flatMap((file) => (byFile.get(file)?.css ?? []).map((f) => f.replace(/^assets\//, ''))));
  const files = readdirSync(ASSETS).filter((f) => f.endsWith('.js'));
  const chunk = (name: string) => files.find((f) => f.startsWith(`${name}-`));
  const operationsCss = operationsCssFiles();
  const privateNames = ['FinanceWorkspace', 'AdminInventory', 'PeoplePanel', 'InvestorPanel', 'WithdrawalPanel', 'MyEarnings', 'Earnings'];
  const privateFiles = privateNames.map((name) => {
    const file = chunk(name);
    assert.ok(file, `${name} has no lazy chunk of its own`);
    assert.equal(byFile.get(file!)?.isDynamicEntry, true, `${name} is not a dynamic entry`);
    return file!;
  });
  const privateCss = new Set(privateFiles.flatMap((file) => [...cssFor(staticClosure(file))]));
  for (const css of operationsCss) assert.ok(privateCss.has(css), `${css} is not owned by a named operations route`);

  const initial = entryFromHtml(readFileSync(join(DIST, 'index.html'), 'utf8'))!;
  const publicNames = ['Storefront', 'StorefrontProduct', 'Product', 'Products', 'Cart', 'Checkout', 'StoreCheckout', 'Auth', 'Addresses', 'Profile', 'Orders', 'OrderDetail', 'Settings', 'Subscription', 'Community', 'SavedProducts', 'Policies', 'Support', 'MerchantDashboardPage'];
  for (const [name, file] of [['initial', initial], ...publicNames.map((name) => [name, chunk(name)])]) {
    assert.ok(file, `${name} has no built chunk`);
    const closure = staticClosure(file!);
    const css = cssFor(closure);
    for (const feature of privateFiles) assert.equal(closure.has(feature), false, `${feature} is a static dependency of ${name}`);
    for (const sheet of operationsCss) assert.equal(css.has(sheet), false, `${sheet} is downloaded with ${name}`);
  }
  const app = readFileSync(join(ROOT, 'src', 'App.tsx'), 'utf8');
  const earningsRoutes = [...app.matchAll(/path="\/earnings"/g)];
  assert.ok(earningsRoutes.length > 0, 'the linked-account earnings route is missing');
  assert.equal([...app.matchAll(/path="\/earnings"\s+element=\{<ProtectedRoute><Earnings\s*\/>/g)].length, earningsRoutes.length, 'each earnings route must require a signed-in account');
});

/**
 * THE COMPARE TRAY STAYS OUT OF THE FIRST BYTE (docs/ux/IMPLEMENTATION_PLAN.md
 * S3, CATALOG_DISCOVERY §12). The entry imports only the tray's store
 * (src/lib/compareTray.ts) and its gate; the tray itself — the bar, the undo
 * toast's Toaster, the conflict dialog — is its own chunk, downloaded the
 * first time the tray holds a product. Measured at S3: the store + gate added
 * 1.24 KB gzip to the entry (68.35 → 69.62 KB built from HEAD with only S3's
 * entry files), inside the plan's ≤ 1.5 KB; the entry budget itself is
 * unchanged. The tray chunk measured 2.6 KB gzip.
 */
const COMPARE_TRAY_CHUNK_BUDGET = 8 * KB;

test('the compare tray is a lazy chunk of its own, never in the initial payload', () => {
  const files = readdirSync(ASSETS).filter((f) => f.endsWith('.js'));
  const tray = files.find((f) => f.startsWith('CompareTray-'));
  assert.ok(tray, 'the compare tray has no chunk of its own — it was made eager');
  const initial = staticClosure(entryFromHtml(readFileSync(join(DIST, 'index.html'), 'utf8'))!);
  assert.equal(initial.has(tray!), false, 'the compare tray is in the initial payload');
  const own = gz(join(ASSETS, tray!));
  console.log(`bundle: compare tray ${kb(own)} gzip`);
  assert.ok(own <= COMPARE_TRAY_CHUNK_BUDGET, `the compare tray chunk is ${kb(own)} gzip, over ${kb(COMPARE_TRAY_CHUNK_BUDGET)}`);
});

/**
 * «سعر تقديري» COSTS THE FIRST BYTE TWO LABELS (docs/SMART_PRICING.md §5.5 and
 * §11 «Bundle size»; WP10). The two card labels are COPIED into the eager
 * src/lib/priceStatus.ts (about 120 bytes); nothing else of the feature is
 * eager. The contract of its words — every sentence, the refusals, the owner's
 * codes, packages/contracts/src/priceEstimates.ts — is a lazy chunk of its own
 * (`priceEstimates`), reached by the product page's lazy notice, by an estimate
 * refusal and by the support page's estimate question, and never statically by
 * the entry, the product opening, the Support page or a store page. The entry
 * budget above is unchanged by the feature.
 */
test('the words of an estimated price are lazy: never in the first byte, the product opening, the Support page or a store page', () => {
  const files = readdirSync(ASSETS).filter((f) => f.endsWith('.js'));
  const chunk = (name: string) => files.find((f) => f.startsWith(`${name}-`));
  const words = chunk('priceEstimates');
  const notice = chunk('EstimateNotice');
  assert.ok(words, 'the estimate contract has no chunk of its own — something imports it statically');
  assert.ok(notice, 'the estimate notice has no chunk of its own');
  assert.ok(staticClosure(notice!).has(words!), 'the notice does not bring the words it reads');
  const initial = staticClosure(entryFromHtml(readFileSync(join(DIST, 'index.html'), 'utf8'))!);
  const closures: Array<[string, Set<string>]> = [
    ['the initial payload', initial],
    ['the product opening', staticClosure(chunk('Product')!)],
    ['the Support page', staticClosure(chunk('Support')!)],
    ['a store page', new Set(['Storefront', 'StorefrontProduct'].flatMap((n) => [...staticClosure(chunk(n)!)]))],
  ];
  for (const [name, closure] of closures) {
    assert.equal(closure.has(words!), false, `the estimate contract is a static import of ${name}`);
    assert.equal(closure.has(notice!), false, `the estimate notice is a static import of ${name}`);
  }
  // No sentence of the contract reaches the first byte: the notice (in every language) is the longest of them.
  const eager = [...initial].map((f) => readFileSync(join(ASSETS, f), 'utf8')).join('\n');
  for (const sentence of ['ئەمە نرخێکی خەمڵێنراوە', 'This is an estimated pre-order price', 'هذا سعر تقديري للطلب المسبق']) {
    assert.equal(eager.includes(sentence), false, `«${sentence}» reached the first byte`);
  }
  console.log(`bundle: estimate notice ${kb(gz(join(ASSETS, notice!)))} gzip, its words ${kb(gz(join(ASSETS, words!)))} gzip — both lazy`);
});

/**
 * «كل الفئات» CARRIES NO LISTING (speed audit 2026-10-16). The explorer's
 * doors share src/lib/catalog/prefetch.ts with every category page; when that
 * module imported the listing grammar to start a FILTERED list early, the
 * grammar (packages/catalog/src/discovery.ts) rode into the explorer's static
 * closure: +3.1 KB gzip on a page that draws no list. The prefetch now starts
 * only the default list (its URL needs no grammar), and this holds it there.
 */
test('the category explorer\'s static closure carries neither the listing grammar nor the listing view', () => {
  const files = readdirSync(ASSETS).filter((f) => f.endsWith('.js'));
  const explorer = files.find((f) => f.startsWith('CategoriesExplorer-'));
  assert.ok(explorer, 'the explorer has its own route chunk');
  const closure = staticClosure(explorer!);
  for (const name of ['discovery', 'ListingView', 'listingQuery']) {
    const hit = [...closure].find((f) => f.startsWith(`${name}-`));
    assert.equal(hit, undefined, `${name} is a static dependency of the explorer`);
  }
});

/**
 * THE COMMUNITY SCOPE COSTS THE STOREFRONT NOTHING (community UI plan B1,
 * review round 4). The scope root once handed its stamp to the portals
 * through a React context declared in ui/Overlay.tsx. That top-level
 * `createContext` call made the module impure, so the shell Toaster
 * (downloaded with the first toast of any page) and every store page, which
 * only need the layer numbers and the layer stack, loaded the whole window
 * primitive: about +4.2 KB gzip each, which the storefront figure above could
 * not see (it already counted Overlay). The scope now reaches the portals from
 * community code alone (src/components/community/scopePortals.ts), and the
 * Toaster, the store page and the storefront pages are byte for byte what they
 * were without it. This holds both halves: neither the Toaster nor the store
 * page statically loads the window primitive, and no storefront closure
 * carries any of the scope.
 */
test('the shell Toaster and the store page never load the window primitive, and no storefront closure carries the community scope', () => {
  const files = readdirSync(ASSETS).filter((f) => f.endsWith('.js'));
  const chunk = (name: string) => files.find((f) => f.startsWith(`${name}-`));
  const toaster = chunk('Toast');
  const store = chunk('CommunityStorePage');
  assert.ok(toaster, 'the shell Toaster has no lazy chunk of its own');
  assert.ok(store, 'the store page has no lazy chunk of its own');
  assert.ok(chunk('Overlay'), 'the window primitive has no chunk of its own: this check would see nothing');
  for (const [name, start] of [['the shell Toaster', toaster!], ['the store page', store!]] as const) {
    const overlay = [...staticClosure(start)].find((f) => f.startsWith('Overlay-'));
    assert.equal(overlay, undefined, `${name} statically loads ${overlay}: a top-level call in ui/Overlay.tsx (or a new import of it) put the whole window primitive in its download`);
  }
  const entry = entryFromHtml(readFileSync(join(DIST, 'index.html'), 'utf8'))!;
  const starts = [entry, toaster!, store!, chunk('Storefront')!, chunk('StorefrontProduct')!];
  for (const start of starts) {
    for (const f of staticClosure(start)) {
      const code = readFileSync(join(ASSETS, f), 'utf8');
      assert.doesNotMatch(code, /data-surface|cm-surface/, `${f}, in the static closure of ${start}, carries the community scope`);
    }
  }
});

/**
 * THE ENTRY CARRIES NO PRELOAD ENTRY FOR WHAT IT ALREADY IMPORTS (PageSpeed
 * round 2026-12-13, vite.config.ts `preloadDepsOf`). Each `import()` in the
 * entry ships its list of files to preload; vendor-react and vendor-i18n sat
 * in 92 and 81 of them although the entry imports both statically and
 * index.html modulepreloads them — bytes the preload helper always skipped.
 * The HTML's own links stay.
 */
test('the entry\'s lazy-import preload lists leave out the vendor chunks it imports statically, and index.html still modulepreloads them', () => {
  const html = readFileSync(join(DIST, 'index.html'), 'utf8');
  const entry = entryFromHtml(html)!;
  const code = readFileSync(join(ASSETS, entry), 'utf8');
  const list = /m\.f=\[([^\]]*)\]/.exec(code);
  assert.ok(list, 'the entry carries no __vite__mapDeps list — the shape this test reads has changed');
  assert.doesNotMatch(list![1], /vendor-(?:react|i18n)-/, 'a lazy import of the entry lists vendor-react or vendor-i18n for preloading again');
  for (const vendor of staticImports(code).filter((f) => /^vendor-(?:react|i18n)-/.test(f))) {
    assert.match(html, new RegExp(`rel="modulepreload"[^>]*href="/assets/${vendor.replace(/[.]/g, '\\.')}"`), `index.html no longer modulepreloads ${vendor}`);
  }
});

/**
 * THE CARD SKELETONS ARE NOT IN THE ENTRY (same round). src/components/ui/
 * Skeleton.tsx is eager — App's product-detail fallback — so the card, grid,
 * cart and bundle skeletons live in CardSkeletons.tsx, which only lazy pages
 * import.
 */
test('the card, grid, cart and bundle skeletons stay out of the initial payload', () => {
  const initial = staticClosure(entryFromHtml(readFileSync(join(DIST, 'index.html'), 'utf8'))!);
  for (const file of initial) {
    assert.doesNotMatch(readFileSync(join(ASSETS, file), 'utf8'), /data-product-card-skeleton/, `${file} (initial payload) carries the product card skeleton`);
  }
  const skeleton = readFileSync(join(ROOT, 'src/components/ui/Skeleton.tsx'), 'utf8');
  assert.deepEqual([...skeleton.matchAll(/^export function (\w+)/gm)].map((m) => m[1]), ['Skeleton', 'SkeletonGroup', 'ProductDetailSkeleton']);
});
