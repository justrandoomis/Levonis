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
import { HOME_LANG_COOKIE, homeLangFromCookie, homeStillPreloads } from '../worker/lib/homeOpeningStill';
import { LANG_COOKIE, writeLangCookie } from '../src/LanguageContext';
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

test('a slide per theme: each under its colour scheme; a slide per language: only with the language known', () => {
  const themed = homeStillPreloads(home([slide('d', { theme: 'dark' }), slide('l', { theme: 'light' })]), NOW);
  assert.deepEqual(themed.slice(0, 2), [
    line(S('d-s'), `(prefers-color-scheme: dark) and ${HERO_CUT_MEDIA.phone}`),
    line(S('l-s'), `(prefers-color-scheme: light) and ${HERO_CUT_MEDIA.phone}`),
  ]);
  assert.equal(themed.length, 6);
  const langs = home([slide('ar', { lang: 'ar' }), slide('en', { lang: 'en' }), slide('ckb', { lang: 'ckb' })]);
  assert.deepEqual(homeStillPreloads(langs, NOW), [], 'a wrong file at high priority would compete with the right one');
  // The language the request carries (its lv_lang cookie, worker/index.ts) decides it.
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

test('the language: the app writes it as a plain first-party cookie with every language it shows', () => {
  assert.equal(LANG_COOKIE, HOME_LANG_COOKIE, 'the app and the Worker name the same cookie');
  const scope = globalThis as { document?: unknown; location?: unknown };
  const written: string[] = [];
  const doc = {};
  Object.defineProperty(doc, 'cookie', { set: (v: string) => written.push(v), get: () => '' });
  scope.document = doc;
  try {
    scope.location = { protocol: 'https:' };
    writeLangCookie('en');
    scope.location = { protocol: 'http:' };
    writeLangCookie('ckb');
  } finally {
    delete scope.document;
    delete scope.location;
  }
  assert.deepEqual(written, [
    'lv_lang=en; Path=/; Max-Age=31536000; SameSite=Lax; Secure',
    'lv_lang=ckb; Path=/; Max-Age=31536000; SameSite=Lax',
  ]);
  // Written from the effect that already follows the language shown (mount, a switch, a sign-in link's choice).
  const ctx = read('src/LanguageContext.tsx');
  assert.match(ctx, /document\.documentElement\.lang = lang;\n\s*writeLangCookie\(lang\);\n\s*\}, \[dir, lang\]\);/);
  // Nothing stored is Arabic, never the browser's locale — what the Worker assumes with no cookie.
  assert.match(ctx, /\/\/ First visit defaults to Arabic[^\n]*\n\s*\/\/ derived from the browser locale\.\n\s*return 'ar';\n\}/);
  assert.doesNotMatch(ctx, /navigator\.language/);
});

test('the Worker reads the cookie: none is a first visit (Arabic), a non-language or two values are unknown', () => {
  assert.equal(homeLangFromCookie(undefined), 'ar');
  assert.equal(homeLangFromCookie(''), 'ar');
  assert.equal(homeLangFromCookie('other=1'), 'ar');
  assert.equal(homeLangFromCookie('a=1; lv_lang=en; b=2'), 'en');
  assert.equal(homeLangFromCookie('lv_lang=ckb'), 'ckb');
  assert.equal(homeLangFromCookie('lv_lang=fr'), undefined);
  assert.equal(homeLangFromCookie('lv_lang='), undefined);
  assert.equal(homeLangFromCookie('lv_lang=en; lv_lang=ar'), undefined);
  assert.equal(homeLangFromCookie('xlv_lang=en'), 'ar', 'another cookie whose name merely ends the same');
});

test('the home document per language: its own still, Vary: Cookie, and only the default reader shared', async () => {
  await withCaches(async () => {
    const raw = freshDb();
    raw.prepare('INSERT INTO admin_settings (key, value) VALUES (?, ?)').run('homeBanners', JSON.stringify({
      first_banner: [slide('ar', { lang: 'ar' }), slide('en', { lang: 'en' }), slide('ckb', { lang: 'ckb' })],
    }));
    const env = {
      DB: asD1(raw), STORE_ROOT_DOMAIN: APEX, APP_ORIGIN: `https://${APEX}`, EXTRA_ALLOWED_ORIGINS: '',
      ASSETS: { fetch: async () => new Response(SHELL, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': DOCUMENT_CACHE_CONTROL, vary: 'Accept-Encoding' } }) },
    };
    const call = async (path: string, headers: Record<string, string> = {}) => {
      const res = await fetchPublished(worker, new Request(`https://${APEX}${path}`, { headers: { Host: APEX, 'CF-Connecting-IP': '9.9.9.9', ...headers } }), env as never, ctx);
      await Promise.all(pending.splice(0));
      return res;
    };
    assert.equal((await call('/api/home')).status, 200);
    const first = (html: string) => /<link rel="preload" as="image"[^>]*href="([^"]+)"/.exec(html)?.[1] ?? null;

    const ar = await call('/');
    const arHtml = await ar.text();
    assert.equal(first(arHtml), S('ar-s'), 'no cookie: a first visit, Arabic');
    assert.match(ar.headers.get('Vary') ?? '', /Accept-Encoding, Cookie|Cookie/);
    assert.match(ar.headers.get('Vary') ?? '', /\bCookie\b/);
    assert.equal(ar.headers.get('Cache-Control'), 'public, max-age=0, s-maxage=60', 'the default reader is shared, per cookie');

    const en = await call('/', { Cookie: 'lv_lang=en' });
    assert.equal(first(await en.text()), S('en-s'));
    assert.match(en.headers.get('Vary') ?? '', /\bCookie\b/);
    assert.equal(en.headers.get('Cache-Control'), DOCUMENT_CACHE_CONTROL, 'another language is never in a shared cache');
    assert.notEqual(en.headers.get('ETag'), ar.headers.get('ETag'));
    // A cache revalidating the Arabic copy for an English reader gets the English document, not a 304.
    const revalidated = await call('/', { Cookie: 'lv_lang=en', 'If-None-Match': ar.headers.get('ETag')! });
    assert.equal(revalidated.status, 200);
    assert.equal(first(await revalidated.text()), S('en-s'));

    // An unreadable value: nothing language-dependent, and not shared.
    const odd = await call('/', { Cookie: 'lv_lang=fr' });
    assert.equal(first(await odd.text()), null);
    assert.equal(odd.headers.get('Cache-Control'), DOCUMENT_CACHE_CONTROL);
    // The initial category directory is now translated too. A shared response must never cross languages.
    const category = await call('/categories', { Cookie: 'lv_lang=en' });
    assert.match(category.headers.get('Vary') ?? '', /Cookie/);
    assert.equal(category.headers.get('Cache-Control'), DOCUMENT_CACHE_CONTROL);
    assert.match(await category.text(), /<html lang="en" dir="ltr">/);
  });
});

test('a slide waiting its turn keeps its still and downloads no animation; the photo fade runs on the compositor only', () => {
  const hero = read('src/components/home/HeroSlide.tsx');
  // The file is asked for only once the slide is shown (and the page has painted).
  assert.match(hero, /useEffect\(\(\) => \(settled \|\| !active \? undefined : afterCriticalPaint\(\(\) => setSettled\(true\)\)\), \[settled, active\]\);/);
  assert.match(hero, /src=\{settled \? src : undefined\}/);
  assert.match(hero, /preload=\{settled \? 'auto' : 'none'\}/);
  // PageSpeed «non-composited animations»: no filter is animated on a card photo.
  const media = read('src/components/motion/media.css');
  const photo = media.match(/\.u258 \.u258-photo \{[^}]*\}/)?.[0] ?? '';
  const waiting = media.match(/\.u258 \.u258-photo\.is-lq \{[^}]*\}/)?.[0] ?? '';
  assert.ok(photo && waiting);
  assert.doesNotMatch(photo + waiting, /filter/);
  assert.match(waiting, /opacity: 0/);
});
