/**
 * THE HOME'S FIRST STILL, PRELOADED BY THE DOCUMENT WHEN IT IS CERTAIN (PageSpeed round, 2026-12-13).
 *
 * worker/lib/homeOpeningStill.ts reads this colo's guest copy of /api/home (no build, no D1, no manifest) and
 * preloads the first hero slide's still exactly as src/components/home/HeroSlide.tsx asks for it — per cut,
 * per colour scheme — and nothing at all when the first slide depends on the visitor's language.
 *
 * Run: node --import tsx --test tests/homeOpeningStill.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './fixtures/d1';
import { APEX, asD1, ctx, freshDb, pending } from './fixtures/app';
import { fetchPublished } from './fixtures/autoPublish';
import worker from '../worker/index';
import { homeStillPreloads } from '../worker/lib/homeOpeningStill';
import { MANIFEST_PATH } from '../worker/lib/socialPreview';
import { PURGE_MARKER_CACHE } from '../worker/lib/edgePolicy';
import { DOCUMENT_CACHE_CONTROL } from '../worker/lib/securityPolicy';
import { HERO_CUT_MEDIA, HERO_STILL_SIZES, variantSrcSet } from '../packages/contracts/src/imageSizing';
import { slideGroupVisible } from '../src/lib/homeSections';

const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const NOW = Date.parse('2026-12-13T12:00:00Z');
const V = (n: string) => `/files/rewards/ads/video/${n}.mp4`;
const S = (n: string) => `/files/rewards/ads/poster/${n}.webp`;
/** A per-screen MP4 slide with a still for each of its three cuts. */
const slide = (id: string, extra: Record<string, unknown> = {}) => ({
  id, link: '/products',
  image: V(`${id}-l`), imageTablet: V(`${id}-m`), imageMobile: V(`${id}-s`),
  poster: S(`${id}-l`), posterTablet: S(`${id}-m`), posterMobile: S(`${id}-s`),
  ...extra,
});
const home = (first: unknown[], extra: Record<string, unknown> = {}) => ({ success: true, settings: { homeBanners: { first_banner: first }, ...extra } });
const line = (href: string, media: string) => ({ href, imageSrcSet: variantSrcSet(href), imageSizes: HERO_STILL_SIZES, media });

test('one slide for everyone: each cut its own still, as the <img> asks for it', () => {
  assert.deepEqual(homeStillPreloads(home([slide('a')]), NOW), [
    line(S('a-s'), HERO_CUT_MEDIA.phone),
    line(S('a-m'), HERO_CUT_MEDIA.tablet),
    line(S('a-l'), HERO_CUT_MEDIA.wide),
  ]);
});

test('a slide per theme: each under its colour scheme; a slide per language: nothing, the document cannot know', () => {
  const themed = homeStillPreloads(home([slide('d', { theme: 'dark' }), slide('l', { theme: 'light' })]), NOW);
  assert.deepEqual(themed.slice(0, 2), [
    line(S('d-s'), `(prefers-color-scheme: dark) and ${HERO_CUT_MEDIA.phone}`),
    line(S('l-s'), `(prefers-color-scheme: light) and ${HERO_CUT_MEDIA.phone}`),
  ]);
  assert.equal(themed.length, 6);
  const langs = home([slide('ar', { lang: 'ar' }), slide('en', { lang: 'en' }), slide('ckb', { lang: 'ckb' })]);
  assert.deepEqual(homeStillPreloads(langs, NOW), [], 'a wrong file at high priority would compete with the right one');
  // A language the request carried would decide it (nothing passes one today).
  assert.deepEqual(homeStillPreloads(langs, NOW, { lang: 'en' })[0], line(S('en-s'), HERO_CUT_MEDIA.phone));
});

test('the same first slide the page picks: switched-off groups, the event judged now, a still only for an MP4', () => {
  const winter = { enabled: true, starts_at: '2026-12-20T00:00:00.000Z', ends_at: null };
  // The event has not begun: its slide is not shown, the next one is first.
  assert.equal(homeStillPreloads(home([slide('w', { event: 'winter' }), slide('b')], { winterEvent: winter }), NOW)[0].href, S('b-s'));
  assert.equal(homeStillPreloads(home([slide('w', { event: 'winter' }), slide('b')], { winterEvent: winter }), Date.parse('2026-12-21T00:00:00Z'))[0].href, S('w-s'));
  // The first group switched off: the second group's slide.
  const off = { homeBanners: { first_banner: [slide('a')], second_banner: [slide('b')] }, homeSections: [{ id: 'first_banner', isVisible: false }] };
  assert.equal(homeStillPreloads({ settings: off }, NOW)[0].href, S('b-s'));
  // An animated WebP or a picture slide has no still; a slide without the stills saved preloads nothing.
  assert.deepEqual(homeStillPreloads(home([slide('p', { imageMobile: '/files/rewards/ads/x.webp', imageTablet: '', image: '/files/rewards/ads/y.webp' })]), NOW), []);
  assert.deepEqual(homeStillPreloads(home([slide('n', { poster: undefined, posterTablet: undefined, posterMobile: undefined })]), NOW), []);
  // Only one of ours: a foreign or private address is never preloaded.
  assert.deepEqual(homeStillPreloads(home([slide('x', { posterMobile: 'https://evil.example/a.webp' })]), NOW).map((l) => l.media), [HERO_CUT_MEDIA.tablet, HERO_CUT_MEDIA.wide]);
  // No copy, no settings: nothing.
  assert.deepEqual(homeStillPreloads(null, NOW), []);
  assert.deepEqual(homeStillPreloads({ success: true }, NOW), []);
});

test('the server reads the slide groups and the cuts as the page does', () => {
  // src/lib/homeSections.ts `slideGroupVisible`, case by case.
  for (const sections of [undefined, null, [], [{ id: 'first_banner', isVisible: false }], [{ id: 'first_banner' }], [{ id: 'first_banner', isVisible: 0 }], 'x']) {
    const on = slideGroupVisible(sections, 'first_banner');
    const got = homeStillPreloads({ settings: { homeBanners: { first_banner: [slide('a')] }, homeSections: sections } }, NOW).length > 0;
    assert.equal(got, on, JSON.stringify(sections));
  }
  // HeroSlide.tsx chooses the cut by innerWidth at 640 and 1280, and draws the still with the shared sizes.
  const hero = read('src/components/home/HeroSlide.tsx');
  assert.match(hero, /const phone = innerWidth < 640 && banner\.imageMobile;/);
  assert.match(hero, /const tablet = innerWidth < 1280 && banner\.imageTablet;/);
  assert.match(hero, /const poster = phone \? banner\.posterMobile : tablet \? banner\.posterTablet : banner\.poster;/);
  assert.match(hero, /<img src=\{poster\} srcSet=\{variantSrcSet\(poster\)\} sizes=\{HERO_STILL_SIZES\}/);
  assert.match(hero, /import \{ HERO_STILL_SIZES, variantSrcSet \} from '\.\.\/\.\.\/\.\.\/packages\/contracts\/src\/imageSizing';/);
  // …and the page's first slide is the first of these, filtered by language, theme and event.
  assert.match(read('src/pages/Home.tsx'), /\[\.\.\.slides\('first_banner'\), \.\.\.slides\('second_banner'\)\]\.filter\(\s*\(b\) => \(!b\.lang \|\| b\.lang === lang\) && \(!b\.theme \|\| b\.theme === theme\) && \(b\.event !== 'winter' \|\| winterActive\)/);
});

// ------------------------------------------------------------- the document

const SHELL = '<!doctype html><html><head><title>LEVONIS</title></head><body><div id="root"></div></body></html>';

async function withCaches(run: () => Promise<void>) {
  const store = () => {
    const m = new Map<string, Response>();
    return {
      async match(r: Request) { const x = m.get(r.url); return x ? x.clone() : undefined; },
      async put(r: Request, res: Response) { m.set(r.url, new Response(await res.arrayBuffer(), res)); },
      async delete(r: Request) { return m.delete(r.url); },
    };
  };
  const scope = globalThis as { caches?: unknown };
  const markers = store();
  scope.caches = { default: store(), open: async (name: string) => (name === PURGE_MARKER_CACHE ? markers : store()) };
  try {
    await run();
  } finally {
    delete scope.caches;
  }
}

test('the home document: the still from the guest copy this colo holds — with no database read and no manifest', async () => {
  await withCaches(async () => {
    const raw = freshDb();
    raw.prepare('INSERT INTO admin_settings (key, value) VALUES (?, ?)').run('homeBanners', JSON.stringify({ first_banner: [slide('a')] }));
    const assetCalls: string[] = [];
    let statements = 0;
    const db = asD1(raw);
    const counted = new Proxy(db, { get: (t, k) => (k === 'prepare' ? (...a: unknown[]) => { statements++; return (t.prepare as (...x: unknown[]) => unknown)(...a); } : Reflect.get(t, k)) });
    const env = {
      DB: counted, STORE_ROOT_DOMAIN: APEX, APP_ORIGIN: `https://${APEX}`, EXTRA_ALLOWED_ORIGINS: '',
      ASSETS: {
        fetch: async (req: Request) => {
          assetCalls.push(new URL(req.url).pathname);
          return new Response(SHELL, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': DOCUMENT_CACHE_CONTROL } });
        },
      },
    };
    const call = async (path: string) => {
      const res = await fetchPublished(worker, new Request(`https://${APEX}${path}`, { headers: { Host: APEX, 'CF-Connecting-IP': '9.9.9.9' } }), env as never, ctx);
      await Promise.all(pending.splice(0));
      return res;
    };
    const images = (html: string) => [...html.matchAll(/<link rel="preload" as="image"[^>]*>/g)].map((m) => m[0]);

    // No guest copy yet: the document is what it was.
    statements = 0;
    const before = await (await call('/')).text();
    assert.deepEqual(images(before), []);
    assert.equal(statements, 0, 'no database read on the home document');

    // A guest's read fills the colo; the next document preloads the still of each cut.
    assert.equal((await call('/api/home')).status, 200);
    statements = 0;
    assetCalls.length = 0;
    const html = await (await call('/')).text();
    assert.equal(statements, 0, 'still no database read');
    assert.ok(!assetCalls.includes(MANIFEST_PATH), 'nor the manifest');
    const lines = images(html);
    assert.equal(lines.length, 3, html);
    assert.equal(
      lines[0],
      `<link rel="preload" as="image" fetchpriority="high" href="${S('a-s')}" imagesrcset="${variantSrcSet(S('a-s'))}" imagesizes="${HERO_STILL_SIZES}" media="${HERO_CUT_MEDIA.phone}">`
    );
    assert.match(html, /<link rel="preload" as="fetch" crossorigin href="\/api\/home">/, 'the read is still started too');
  });
});
