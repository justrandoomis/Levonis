/**
 * worker/lib/homeContent.ts — the owner-authored home page.
 *
 * WHY THESE MATTER. `homeBanners` and `homeSectionItems` were stored with no
 * validation beyond "an object under 100KB", and the storefront put their
 * values straight into an <img src> and an <a href>. This file pins the two
 * things that protects: what a link is allowed to be, and that copy written
 * before hero text existed still renders.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { judgeWinterEvent } from '../src/hooks/useWinterEvent';
import { normalizeWinterEvent } from '../packages/pricing/src/winterEvent';
import {
  isBlank,
  normalizeBanner,
  normalizeHomeBanners,
  normalizeSectionItems,
  pickText,
  safeLink,
  MAX_BANNERS_PER_SLOT,
  MAX_SECTION_ITEMS,
} from '../worker/lib/homeContent';

// ------------------------------------------------------------------ links

test('an internal path and an http(s) URL are kept', () => {
  assert.equal(safeLink('/products'), '/products');
  assert.equal(safeLink('/products?category=cat_printers'), '/products?category=cat_printers');
  assert.equal(safeLink('https://levonis-iq.com/x'), 'https://levonis-iq.com/x');
  assert.equal(safeLink('http://example.com'), 'http://example.com');
  assert.equal(safeLink('  /products  '), '/products', 'surrounding space is trimmed');
});

test('a script URL is DROPPED, not escaped', () => {
  // There is no banner that legitimately needs one, so the value never gets
  // stored at all — nothing downstream has to remember to filter it.
  for (const bad of [
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    '  javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
  ]) {
    assert.equal(safeLink(bad), '', `${bad} survived`);
  }
});

test('a protocol-relative URL is dropped — it is not an internal path', () => {
  // '//evil.example' starts with a slash but navigates off-site.
  assert.equal(safeLink('//evil.example/x'), '');
});

test('a non-string, an empty string and an over-long URL are dropped', () => {
  assert.equal(safeLink(null), '');
  assert.equal(safeLink(42), '');
  assert.equal(safeLink({}), '');
  assert.equal(safeLink(''), '');
  assert.equal(safeLink('/' + 'a'.repeat(2000)), '');
});

// ------------------------------------------------------------------ text

test('pickText prefers the requested language', () => {
  const t = { ar: 'مرحبا', en: 'Hello', ckb: 'سڵاو' };
  assert.equal(pickText(t, 'ar'), 'مرحبا');
  assert.equal(pickText(t, 'en'), 'Hello');
  assert.equal(pickText(t, 'ckb'), 'سڵاو');
});

test('pickText falls back to a language the owner ACTUALLY wrote', () => {
  // No machine translation anywhere in this project — an unfilled language
  // shows a real string the owner typed, never a generated one.
  assert.equal(pickText({ ar: '', en: 'Hello', ckb: '' }, 'ar'), 'Hello');
  assert.equal(pickText({ ar: 'مرحبا', en: '', ckb: '' }, 'en'), 'مرحبا');
  assert.equal(pickText({ ar: '', en: '', ckb: 'سڵاو' }, 'en'), 'سڵاو');
});

test('pickText on an empty or missing field is an empty string, never a placeholder', () => {
  assert.equal(pickText({ ar: '', en: '', ckb: '' }, 'ar'), '');
  assert.equal(pickText(undefined, 'ar'), '');
});

test('isBlank is true only when every language is empty', () => {
  assert.equal(isBlank({ ar: '', en: '', ckb: '' }), true);
  assert.equal(isBlank({ ar: '', en: 'x', ckb: '' }), false);
});

// --------------------------------------------------------------- banners

test('a pre-hero {id,image,link} banner still normalizes and still renders', () => {
  // The upgrade must not blank a banner the owner uploaded months ago.
  const b = normalizeBanner({ id: 'bn_1', image: '/a.png', link: '/products' });
  assert.ok(b);
  assert.equal(b.id, 'bn_1');
  assert.equal(b.image, '/a.png');
  assert.equal(b.link, '/products');
  assert.deepEqual(b.title, { ar: '', en: '', ckb: '' });
  assert.equal(isBlank(b.title), true, 'an old banner is picture-only, as it always was');
});

test('a hero banner keeps its per-language copy', () => {
  const b = normalizeBanner({
    id: 'bn_2',
    image: '/a.png',
    link: '/products',
    title: { ar: 'عنوان', en: 'Title', ckb: 'ناونیشان' },
    subtitle: { ar: 'وصف', en: 'Sub', ckb: '' },
    cta: { ar: 'تسوق', en: 'Shop', ckb: '' },
  });
  assert.ok(b);
  assert.equal(pickText(b.title, 'en'), 'Title');
  assert.equal(pickText(b.subtitle, 'ckb'), 'وصف', 'falls back to Arabic, not to a translation');
  assert.equal(pickText(b.cta, 'ar'), 'تسوق');
});

test('a banner with a headline but no picture is kept — the hero renders the gradient', () => {
  const b = normalizeBanner({ title: { ar: 'عنوان', en: '', ckb: '' } });
  assert.ok(b);
  assert.equal(b.image, '');
  assert.ok(b.id.startsWith('bn_'), 'an id is generated when the client sent none');
});

test('a banner with neither a picture nor a headline is dropped', () => {
  // It would render as an empty slide the customer has to swipe past.
  assert.equal(normalizeBanner({ id: 'x', link: '/products' }), null);
  assert.equal(normalizeBanner({}), null);
  assert.equal(normalizeBanner(null), null);
  assert.equal(normalizeBanner('a string'), null);
});

test("a banner's javascript: link is stripped while the banner itself survives", () => {
  const b = normalizeBanner({ image: '/a.png', link: 'javascript:alert(1)' });
  assert.ok(b);
  assert.equal(b.link, '', 'the link is gone');
  assert.equal(b.image, '/a.png', 'the picture is not thrown away with it');
});

test('a javascript: IMAGE is stripped too', () => {
  assert.equal(normalizeBanner({ image: 'javascript:alert(1)', title: { ar: 'x', en: '', ckb: '' } })?.image, '');
});

test('text is length-capped rather than rejected', () => {
  const b = normalizeBanner({ image: '/a.png', title: { ar: 'x'.repeat(5000), en: '', ckb: '' } });
  assert.ok(b);
  assert.ok(b.title.ar.length <= 200, `title was ${b.title.ar.length}`);
});

test('normalizeHomeBanners keeps slots, drops junk and caps the count', () => {
  const out = normalizeHomeBanners({
    first_banner: [{ image: '/a.png' }, { id: 'bad' }, { image: '/b.png' }],
    second_banner: 'not an array',
    empty_slot: [{ id: 'nothing-here' }],
    overflow: Array.from({ length: 40 }, (_, i) => ({ image: `/x${i}.png` })),
  });
  assert.equal(out.first_banner.length, 2, 'the entry with no image and no title was dropped');
  assert.equal('second_banner' in out, false, 'a non-array slot is dropped');
  assert.equal('empty_slot' in out, false, 'a slot left with nothing is dropped, not left empty');
  assert.equal(out.overflow.length, MAX_BANNERS_PER_SLOT);
});

test('a slide group holds twenty: the event and sale slides (12) fit the first group with room to spare', () => {
  assert.equal(MAX_BANNERS_PER_SLOT, 20);
  const tagged = (kind: string) =>
    ['ar', 'en', 'ckb'].flatMap((lang) => ['light', 'dark'].map((theme) => ({ image: `/${kind}-${lang}-${theme}.webp`, lang, theme })));
  const out = normalizeHomeBanners({ first_banner: [...tagged('event'), ...tagged('sale')], second_banner: tagged('services') });
  assert.equal(out.first_banner.length, 12);
  assert.equal(out.second_banner.length, 6);
  // What one visitor sees (src/pages/Home.tsx): the first group then the second, filtered to their language and theme.
  for (const lang of ['ar', 'en', 'ckb']) {
    for (const theme of ['light', 'dark']) {
      const seen = [...out.first_banner, ...out.second_banner].filter((b) => (!b.lang || b.lang === lang) && (!b.theme || b.theme === theme));
      assert.deepEqual(seen.map((b) => b.image.split('-')[0]), ['/event', '/sale', '/services'], `${lang}/${theme}`);
    }
  }
});

test('a slide can be tied to «مهرجان الشتاء»: kept on read and write, shown only while the event is in force', () => {
  const out = normalizeHomeBanners({
    first_banner: [
      { image: '/event.webp', event: 'winter' },
      { image: '/always.webp' },
      { image: '/junk.webp', event: 'summer' },
    ],
  });
  assert.equal(out.first_banner[0].event, 'winter', 'kept');
  assert.equal('event' in out.first_banner[1], false, 'absent = always');
  assert.equal('event' in out.first_banner[2], false, 'an unknown event is dropped, the slide stays');
  // The storefront's rule (src/pages/Home.tsx): a winter slide shows only while the event is in force.
  const START = '2026-12-06T21:00:00.000Z';
  const END = '2027-01-01T00:00:00.000Z';
  const shown = (value: unknown, at: string) =>
    out.first_banner.filter((b) => b.event !== 'winter' || judgeWinterEvent(normalizeWinterEvent(value), Date.parse(at)) !== null).map((b) => b.image);
  const on = { enabled: true, starts_at: START, ends_at: END, perks: {} };
  assert.deepEqual(shown(on, '2026-12-06T20:59:59.000Z'), ['/always.webp', '/junk.webp'], 'before the start: hidden');
  assert.deepEqual(shown(on, '2026-12-10T12:00:00.000Z'), ['/event.webp', '/always.webp', '/junk.webp'], 'during: shown');
  assert.deepEqual(shown(on, END), ['/always.webp', '/junk.webp'], 'at the end: hidden');
  assert.deepEqual(shown({ ...on, enabled: false }, '2026-12-10T12:00:00.000Z'), ['/always.webp', '/junk.webp'], 'switched off: hidden');
  assert.deepEqual(shown(null, '2026-12-10T12:00:00.000Z'), ['/always.webp', '/junk.webp'], 'no event row: hidden');
  const home = readFileSync(join(process.cwd(), 'src/pages/Home.tsx'), 'utf8');
  assert.match(home, /b\.event !== 'winter' \|\| winterActive/, 'the hero filter applies the rule');
});

test('normalizeHomeBanners on garbage returns an empty object, never throws', () => {
  for (const bad of [null, undefined, 'x', 42, []]) {
    assert.deepEqual(normalizeHomeBanners(bad), {});
  }
});

// --------------------------------------------------------- section items

test('a section item keeps its label, sub-line, picture and link', () => {
  const out = normalizeSectionItems({
    top_brands: [{ id: 'si_1', title: 'Bambu Lab', subtitle: 'Printers', image: '/b.png', link: '/products?search=Bambu' }],
  });
  assert.deepEqual(out.top_brands[0], {
    id: 'si_1',
    title: 'Bambu Lab',
    subtitle: 'Printers',
    image: '/b.png',
    link: '/products?search=Bambu',
  });
});

test('a section item with neither a label nor a picture is dropped', () => {
  const out = normalizeSectionItems({ top_brands: [{ id: 'si_1', link: '/x' }] });
  assert.equal('top_brands' in out, false);
});

test('a section item keeps its picture when its link is a script URL', () => {
  const out = normalizeSectionItems({ coupons_offers: [{ title: 'Offer', link: 'javascript:alert(1)' }] });
  assert.equal(out.coupons_offers[0].link, '');
  assert.equal(out.coupons_offers[0].title, 'Offer');
});

test('section items are capped', () => {
  const out = normalizeSectionItems({
    categories: Array.from({ length: 100 }, (_, i) => ({ title: `c${i}` })),
  });
  assert.equal(out.categories.length, MAX_SECTION_ITEMS);
});

test('normalizing is idempotent — a stored value re-read stays identical', () => {
  // The value is normalized on write AND on read, so the second pass must be
  // a no-op or the two would disagree about what is stored.
  const once = normalizeHomeBanners({
    first_banner: [
      { id: 'bn_1', image: '/a.png', link: '/products', title: { ar: 'ع', en: 'E', ckb: '' } },
    ],
  });
  assert.deepEqual(normalizeHomeBanners(once), once);

  const items = normalizeSectionItems({ top_brands: [{ id: 'si_1', title: 'B', image: '/b.png' }] });
  assert.deepEqual(normalizeSectionItems(items), items);
});

test('a banner keeps its optional phone and tablet pictures, and only when they are real links', () => {
  // Owner 2026-11-19: the animated services banner «must not cut» on any device.
  const b = normalizeBanner({ id: 'bn_3', image: '/l.webp', imageTablet: '/m.webp', imageMobile: '/s.webp', link: '/products' });
  assert.ok(b);
  assert.equal(b.imageTablet, '/m.webp');
  assert.equal(b.imageMobile, '/s.webp');
  const bad = normalizeBanner({ image: '/l.webp', imageMobile: 'javascript:alert(1)', imageTablet: '' });
  assert.ok(bad);
  assert.equal('imageMobile' in bad, false, 'a script URL is dropped, not stored');
  assert.equal('imageTablet' in bad, false, 'an empty field leaves the banner in its old shape');
  const old = normalizeBanner({ id: 'bn_1', image: '/a.png', link: '/products' });
  assert.deepEqual(Object.keys(old ?? {}).sort(), ['cta', 'id', 'image', 'link', 'subtitle', 'title']);
});

test('a per-screen banner keeps its background still, and drops a script URL there too', () => {
  const b = normalizeBanner({ image: '/l.webp', imageMobile: '/s.webp', imageBackground: '/bg.webp' });
  assert.equal(b?.imageBackground, '/bg.webp');
  assert.equal('imageBackground' in (normalizeBanner({ image: '/l.webp', imageBackground: 'javascript:x' }) ?? {}), false);
});

test('an MP4 slide keeps the still of each cut’s first frame, and drops a script URL there too', () => {
  const b = normalizeBanner({ image: '/l.mp4', imageMobile: '/s.mp4', imageTablet: '/m.mp4', poster: '/l.webp', posterTablet: '/m.webp', posterMobile: '/s.webp' });
  assert.deepEqual([b?.poster, b?.posterTablet, b?.posterMobile], ['/l.webp', '/m.webp', '/s.webp']);
  const bad = normalizeBanner({ image: '/l.mp4', poster: 'javascript:x', posterMobile: '' }) ?? {};
  assert.equal('poster' in bad, false, 'a script URL is dropped, not stored');
  assert.equal('posterMobile' in bad, false, 'an empty field leaves the banner in its old shape');
});

test('a slide may be made for one language; anything else is every language', () => {
  assert.equal(normalizeBanner({ image: '/a.webp', lang: 'ckb' })?.lang, 'ckb');
  assert.equal('lang' in (normalizeBanner({ image: '/a.webp', lang: 'fr' }) ?? {}), false);
  assert.equal('lang' in (normalizeBanner({ image: '/a.webp' }) ?? {}), false);
});

test('a slide may be made for one site theme; anything else is both', () => {
  assert.equal(normalizeBanner({ image: '/a.webp', theme: 'dark' })?.theme, 'dark');
  assert.equal('theme' in (normalizeBanner({ image: '/a.webp', theme: 'sepia' }) ?? {}), false);
});
