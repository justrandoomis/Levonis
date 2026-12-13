/**
 * THE PUBLIC PAGES' OWN SPEED (PageSpeed round 2026-12-13, agent «psi-pages»).
 *
 * What a public page carries before it can paint, and what it moves once it
 * has painted. Each rule below was measured in the local Lighthouse lab
 * (D:/lv-tmp/psi, mobile, medians); this file holds the code to it:
 *
 *   - THE REFUSAL TABLE (src/lib/refusalStrings.ts, every refusal of the shop,
 *     ≈79 KB gzipped) is in no public page's static closure: the sign-in page,
 *     /subscription and /trade-in fetch it on demand (the owner's first proof,
 *     the member's own panels, a signed-in visitor's trade-in screens);
 *   - /subscription's member-only panels (identity, BNPL) are lazy;
 *   - the layout shifts the lab found are gone: the membership cards' loading
 *     placeholder and the cards are distinct nodes (keyed), and the policy
 *     index keeps the room its summaries and its reading line take.
 *
 * Run: node --import tsx --test tests/pageSpeedPages.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import ts from 'typescript';
import { ROOT } from './fixtures/d1';

const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const REFUSALS = 'src/lib/refusalStrings.ts';

function resolveImport(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith('.')) base = resolve(dirname(join(ROOT, from)), spec);
  else if (spec.startsWith('@levonis/')) {
    const [, pkg, ...rest] = spec.split('/');
    base = join(ROOT, 'packages', pkg, 'src', rest.length ? rest.join('/') : 'index');
  } else return null;
  for (const ext of ['', '.ts', '.tsx', '/index.ts', '/index.tsx']) {
    const file = base + ext;
    if (existsSync(file) && statSync(file).isFile()) return relative(ROOT, file).split(sep).join('/');
  }
  return null;
}

const sourceOf = (rel: string) => ts.createSourceFile(rel, read(rel), ts.ScriptTarget.Latest, true, rel.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

/** What a module loads with it: every import and re-export but `import type` / `export type`. */
function staticImports(rel: string): string[] {
  const out: string[] = [];
  for (const st of sourceOf(rel).statements) {
    if (ts.isImportDeclaration(st) && !st.importClause?.isTypeOnly) out.push((st.moduleSpecifier as ts.StringLiteral).text);
    else if (ts.isExportDeclaration(st) && st.moduleSpecifier && !st.isTypeOnly) out.push((st.moduleSpecifier as ts.StringLiteral).text);
  }
  return out;
}

/** The repo modules `start` loads (static imports, transitively), each with its importer. */
function closure(start: string): Map<string, string | null> {
  const by = new Map<string, string | null>([[start, null]]);
  const queue = [start];
  while (queue.length) {
    const f = queue.shift()!;
    if (!/\.(tsx?|mjs)$/.test(f)) continue;
    for (const spec of staticImports(f)) {
      const to = resolveImport(f, spec);
      if (to && !by.has(to)) {
        by.set(to, f);
        queue.push(to);
      }
    }
  }
  return by;
}

const pathTo = (graph: Map<string, string | null>, target: string) => {
  const path: string[] = [];
  for (let at: string | null = target; at; at = graph.get(at) ?? null) path.unshift(at);
  return path.join(' → ');
};

test('THE REFUSAL TABLE is in no public landing page\'s static closure', () => {
  for (const page of ['src/pages/Auth.tsx', 'src/pages/Subscription.tsx', 'src/pages/TradeIn.tsx', 'src/pages/Compare.tsx', 'src/pages/Tools.tsx', 'src/pages/PrinterFinder.tsx', 'src/pages/Policies.tsx', 'src/pages/Offers.tsx', 'src/pages/Bundles.tsx', 'src/pages/UsedPrinters.tsx']) {
    const graph = closure(page);
    assert.ok(graph.size > 3, `${page}: the walk is real (${graph.size} modules)`);
    assert.equal(graph.has(REFUSALS), false, `${page} loads the refusal table: ${pathTo(graph, REFUSALS)}`);
  }
});

test('…and each door that needs it fetches it on demand, with the server\'s sentence standing in', () => {
  // The owner's first proof (sign-in by code): fetched on the 409 that asks for it.
  const codeAuth = read('src/components/auth/CodeAuth.tsx');
  assert.match(codeAuth, /await import\('\.\.\/\.\.\/lib\/refusalStrings'\)\.then\(\(m\) => m\.refusalText, \(\) => null\)/);
  assert.match(codeAuth, /firstProofText\.current\?\.\(OWNER_FIRST_PROOF_REQUIRED, lang, firstProofFallback\) \|\| firstProofFallback/);
  // The trade-in screens: asked for once a signed-in visitor mounts one; a read on mount waits for it.
  const parts = read('src/components/tradeIn/parts.tsx');
  assert.match(parts, /refusalLoad = import\('\.\.\/\.\.\/lib\/refusalStrings'\)\.then\(/);
  assert.match(parts, /if \(isAuthenticated\) void refusalTableReady\(\);/);
  assert.match(parts, /refusalTable\?\.apiRefusal\(e, lang\) \|\| failureText\(e, fallback\)/);
  for (const f of ['src/pages/TradeIn.tsx', 'src/components/tradeIn/TradeInFlow.tsx', 'src/components/tradeIn/RequestTimeline.tsx']) {
    assert.match(read(f), /await refusalTableReady\(\);\s*setLoadError\(errText\(/, `${f}: its read on mount words a failure with the table`);
  }
});

test('/subscription: identity and the BNPL line are lazy, and arrive inside their own Suspense', () => {
  const page = read('src/pages/Subscription.tsx');
  assert.match(page, /const KycSection = React\.lazy\(\(\) => import\('\.\.\/components\/kyc\/KycSection'\)\);/);
  assert.match(page, /const BnplPanel = React\.lazy\(\(\) => import\('\.\.\/components\/subscription\/BnplPanel'\)\);/);
  assert.match(page, /<React\.Suspense fallback=\{null\}>\s*<KycSection \/>\s*<\/React\.Suspense>/);
  assert.match(page, /<React\.Suspense fallback=\{null\}>\s*<BnplPanel activePro=/);
  const graph = closure('src/pages/Subscription.tsx');
  for (const f of ['src/components/kyc/KycSection.tsx', 'src/components/subscription/BnplPanel.tsx']) assert.equal(graph.has(f), false, pathTo(graph, f));
});

test('the membership cards replace their placeholder as NEW nodes — React reusing them was the page\'s 0.31 layout shift', () => {
  const cards = read('src/components/subscription/TierCards.tsx');
  assert.match(cards, /<div key="tier-cards-loading" role="status" aria-busy="true" className="space-y-5">/);
  assert.match(cards, /return \(\s*<div key="tier-cards" className="space-y-5 md:space-y-7">/);
});

test('the policy index keeps the room its summaries and its reading line take', () => {
  const library = read('src/components/policies/PolicyLibrary.tsx');
  // Two clamped lines of 13 px at 1.85 = 3.7em, held while the documents are read.
  assert.match(library, /summary \? \(\s*<p className="line-clamp-2 text-\[13px\] leading-\[1\.85\] text-text-secondary">\{summary\}<\/p>\s*\) : summaryPending \? \(\s*<p aria-hidden="true" data-policy-summary-pending className="min-h-\[3\.7em\] text-\[13px\] leading-\[1\.85\]" \/>/);
  assert.match(read('src/pages/Policies.tsx'), /summariesPending=\{corpus\.loading\}/);
  // The reading line sits in the field's own bottom margin, out of the flow.
  const search = read('src/components/policies/PolicySearch.tsx');
  assert.match(search, /<div className="relative print:hidden">/);
  assert.match(search, /className="absolute inset-x-0 top-full mt-2 flex items-center gap-2 text-\[12px\] leading-\[1\.7\] text-text-muted"/);
  // …which is the margin the page gives the field: 8 + 12×1.7 = 28.4 px inside mb-8's 32 px.
  assert.match(read('src/pages/Policies.tsx'), /<div className="mb-8">\s*<PolicySearchField/);
});

test('/bundles keeps the category row\'s place while the taxonomy is read, and only then', () => {
  const page = read('src/pages/Bundles.tsx');
  assert.match(page, /const \[categoriesPending, setCategoriesPending\] = useState\(true\);/);
  assert.match(page, /\.catch\(\(\) => undefined\)\s*\.finally\(\(\) => \{\s*if \(!cancelled\) setCategoriesPending\(false\);/);
  assert.match(page, /\{categories\.length === 0 && categoriesPending && \(\s*\/\/[^\n]*\n\s*<div aria-hidden="true" data-category-facet-pending className="h-10" \/>/);
  // h-10 = the chip row: min-h-[36px] chips + the row's pb-1.
  assert.match(page, /const CHIP =\s*'shrink-0 min-h-\[36px\]/);
  assert.match(page, /\{categories\.length > 0 && \(\s*<div className="flex gap-2 overflow-x-auto hide-scrollbar pb-1">/);
});

test('a prefetchable route says when its code is on its way — and stops saying it once it lands or fails', async () => {
  const { prefetchable } = await import('../src/lib/routeReveal');
  type Probe = { preload: () => void; loading: () => boolean };
  let resolveLoad!: (m: { default: () => null }) => void;
  const ok = prefetchable(() => new Promise<{ default: () => null }>((r) => { resolveLoad = r; })) as unknown as Probe;
  assert.equal(ok.loading(), false, 'never asked for');
  ok.preload();
  assert.equal(ok.loading(), true, 'asked for');
  resolveLoad({ default: () => null });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(ok.loading(), false, 'arrived');
  let rejectLoad!: (e: Error) => void;
  const bad = prefetchable(() => new Promise<{ default: () => null }>((_, j) => { rejectLoad = j; })) as unknown as Probe;
  bad.preload();
  assert.equal(bad.loading(), true);
  rejectLoad(new Error('offline'));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(bad.loading(), false, 'a failed load holds nothing');
});

test('an opening public page paints in one frame with the shell: no header-only frame, no stand-in strip, while its code is on its way', () => {
  const app = read('src/App.tsx');
  // Before either layout (full-screen or ordinary) renders, after the store and cloud branches.
  assert.match(app, /if \(openingModuleLoading\(\)\) return <RouteFallback \/>;\s*const pathForShell = location\.pathname\.toLowerCase\(\);/);
  assert.ok(app.indexOf('if (openingModuleLoading(') > app.indexOf("if (system === 'cloud')"), 'after the store and cloud branches');
  // Only the public pages: a product or a category page keeps its own skeleton.
  assert.match(app, /if \(opening && Object\.values\(PUBLIC_OPENING_ROUTES\)\.includes\(opening\)\) \{\s*openingWait = \(opening as \{ loading: \(\) => boolean \}\)\.loading;/);
  // Only while the opening module is pending, never past the cap — and the cap re-renders the shell.
  assert.match(app, /let openingWait: \(\(\) => boolean\) \| null = null;\s*export function openingModuleLoading\(\): boolean \{\s*return openingWait\?\.\(\) === true;/);
  assert.match(app, /setTimeout\(\(\) => \{\s*openingWait = null;\s*routeReveal\.settled\(\);\s*\}, 1500\); \/\/ OPENING_WAIT_MAX_MS/);
  // The blank fallback holds the reveal, so a settled module re-renders the shell.
  assert.match(app, /React\.useLayoutEffect\(\(\) => routeReveal\.hold\(\), \[\]\);/);
});

test('/games: the card\'s loading shape is the shelved notice\'s, so the links under it stay put', () => {
  const page = read('src/pages/Games.tsx');
  assert.match(page, /<SkeletonGroup className="space-y-2">\s*<Skeleton className="h-\[23px\] w-40" \/>\s*<Skeleton className="h-\[63px\] w-full rounded-xl sm:h-\[42px\]" \/>/);
  // …the notice it stands for: a title and a 13px body at leading-relaxed, 8px apart.
  assert.match(page, /<div className="space-y-2" data-hub-farm-shelved>\s*<p className="text-white font-bold text-\[15px\]">\{s\.shelved\.title\}<\/p>\s*<p className="text-\[13px\] text-zinc-400 leading-relaxed">/);
});

test('/printer-finder draws the question it opens on in place; every later view still slides', () => {
  const page = read('src/pages/PrinterFinder.tsx');
  assert.match(page, /const openingView = useRef<string \| null>\(viewKey\);/);
  // Cleared on the first change of view, so coming back to the opening question slides too.
  assert.match(page, /if \(firstView\.current\) \{\s*firstView\.current = false;\s*return;\s*\}\s*openingView\.current = null;/);
  assert.match(page, /initial=\{openingView\.current === viewKey \? false : \{ opacity: 0, x: offset \}\}/);
});

test('a policy card holds its screen-reader words: they never lengthen the document past the scroll area', () => {
  const library = read('src/components/policies/PolicyLibrary.tsx');
  assert.match(library, /className="lv-surface relative flex h-full min-h-\[44px\] flex-col gap-2/);
  assert.match(library, /<span className="sr-only">\{s\.effective\}: <\/span>/);
});

test('/chats draws nothing under its support entries until the session is known, so the guest note never pushes a skeleton', () => {
  const page = read('src/pages/Chats.tsx');
  assert.match(page, /if \(!isLoaded\) \{[\s\S]{0,400}?listBody = null;\s*\} else if \(!isAuthenticated\) \{/);
  // The note sits between the entries and the list.
  assert.ok(page.indexOf('{s.signInFirst}') < page.indexOf('{listBody}'));
});
