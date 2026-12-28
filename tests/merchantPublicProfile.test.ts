import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attributeValues, fixtureStore, renderStore, visibleText } from './fixtures/storefrontRender';
import { storeHref } from '../src/lib/merchant';
import { workshopOf } from '../src/components/storefront/blocks/Hero';

function profile(variant: string, settings: Record<string, boolean>, header = 'overlay') {
  return {
    schema_version: 1,
    header: { variant: header },
    blocks: [{ id: 'hero', type: 'hero', variant, settings }],
  };
}

test('the floating store controls leave the identity clear without padding an in-flow header', async () => {
  const store = await fixtureStore();
  for (const [variant, cover, header, gap] of [
    ['profile', false, 'overlay', true],
    ['profile', true, 'overlay', false],
    ['minimal', false, 'overlay', true],
    ['split', true, 'overlay', true],
    ['cover', true, 'overlay', false],
    ['profile', false, 'bar', false],
    ['profile', false, 'none', false],
  ] as const) {
    const html = await renderStore(store, { layout: profile(variant, { show_cover: cover }, header) });
    assert.equal(html.includes('class="sf-stack pt-16"'), gap, `${variant}, cover=${cover}, header=${header}`);
    assert.match(html, /<h1[^>]*break-words[^>]*dir="auto"/);
  }
});

test('the published profile respects merchant visibility and keeps labels and measurements readable', async () => {
  const store = await fixtureStore();
  const url = 'https://example.org/designs';
  const shop = {
    ...store,
    name: 'ورشة علي | Ali3DWorkshopBaghdad',
    profile_links: [
      { title: 'Ali3DWorkshopBaghdad', icon: 'globe', visible: true, url },
      { title: 'HiddenLink', icon: 'globe', visible: false, url: 'https://example.org/hidden' },
      { title: 'MissingURL', icon: 'globe', visible: true },
    ],
    profile_facts_configured: true,
    profile_facts: [
      { title: 'مساحة الطباعة', subtitle: '256 × 256 × 300 mm', icon: 'printer', visible: true },
      { title: 'HiddenCard', icon: 'truck', visible: false },
    ],
  };
  const html = await renderStore(shop, { layout: profile('profile', {}), lang: 'en' });
  assert.ok(visibleText(html).includes(shop.name));
  assert.ok(attributeValues(html, 'href').includes(url));
  assert.match(html, /<p dir="auto"[^>]*>256 × 256 × 300 mm<\/p>/);
  assert.doesNotMatch(html, /HiddenCard|HiddenLink|MissingURL/);
  const hidden = await renderStore(shop, {
    layout: profile('profile', { show_links: false, show_info_cards: false, show_actions: false }),
    lang: 'en',
  });
  assert.ok(!attributeValues(hidden, 'href').includes(url));
  assert.doesNotMatch(visibleText(hidden), /مساحة الطباعة|Contact the store/);
  assert.equal(workshopOf({ ...shop, workshop: { max_build_mm: { x: 256, y: 256, z: Infinity } } } as typeof shop), null);
});

test('a shop name in the community opens its product-first profile and keeps the four main tabs', async () => {
  assert.equal(storeHref('demo-duhok-toys', 'demo-merchant'), '/community/store/demo-duhok-toys');
  assert.equal(storeHref(null, 'merchant/2'), '/community/store/merchant%2F2');
  const store = await fixtureStore();
  const html = await renderStore({ ...store, communityLinks: 'Maker profile' }, { lang: 'ar' });
  const text = visibleText(html);
  assert.ok(text.includes('Maker profile'));
  assert.equal((html.match(/role="tab"/g) ?? []).length, 4);
  for (const title of ['المنتجات', 'الأقسام', 'العروض', 'عن المتجر']) assert.ok(text.includes(title), title);
});
