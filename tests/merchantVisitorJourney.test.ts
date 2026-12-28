import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shareStore, storeLink, storeLogin, storeRoute, storeView } from '../src/components/storefront/visitor';
import { ownerDestinations } from '../src/components/merchant/share/OwnerShareMenuItem';
import { storeTransfer } from '../src/pages/community/storeTransfer';

const profile = new URL('https://example.org/community/store/m_123?tab=products&section=c_123#private');
const shop = 'https://shop.example.org/';

test('only a matching owner session gets links for the active store and host', () => {
  const owner = { userId: 'user1', kit: { store_id: 'store1' } };
  assert.deepEqual(ownerDestinations('user1', 'store1', undefined, owner), {
    dashboard: '/merchant', settings: '/merchant/store/settings',
  });
  assert.deepEqual(ownerDestinations('user1', 'store1', 'store1', owner), {
    dashboard: '/admin', settings: '/admin/store/settings',
  });
  assert.equal(ownerDestinations(undefined, 'store1', undefined, owner), null, 'signed out');
  assert.equal(ownerDestinations('user1', 'store1', undefined, null), null, 'unverified');
  assert.equal(ownerDestinations('user2', 'store1', undefined, owner), null, 'previous session');
  assert.equal(ownerDestinations('user1', 'store2', undefined, owner), null, 'different seller');
  assert.equal(ownerDestinations('user1', 'store1', 'store2', owner), null, 'different host');
});

test('a community link keeps exactly the public tab and collection at the shop', () => {
  const store = { slug: 'ali3d', url: 'https://ali3d.example.org' };
  const address = (query: string) => storeTransfer(store, profile.origin, new URL(profile.pathname + query, profile));
  for (const tab of ['products', 'deals', 'about', 'collections', 'showcase', 'services']) {
    const url = address('?tab=' + tab + '&section=sec-45_X&next=%2Fadmin&token=private#secret');
    assert.equal(url, store.url + '/?tab=' + tab + '&section=sec-45_X');
    assert.deepEqual(storeView(new URL(url).search), { initialTab: tab, section: 'sec-45_X' });
  }
  assert.equal(address('?tab=reviews'), store.url + '/?tab=about');
  assert.equal(address('?tab=unknown&section=one'), store.url + '/?section=one');
  assert.equal(address('?tab=about&section=' + 'a'.repeat(65)), store.url + '/?tab=about');
  assert.equal(address('?tab=about%26token%3Dprivate&section=..%2Fprivate'), store.url + '/');
});

test('a profile without its own host or a mismatched host renders on the current site', () => {
  const store = { slug: 'ali3d', url: 'https://ali3d.example.org/' };
  assert.equal(storeTransfer(store, '', profile), null);
  assert.equal(storeTransfer(store, profile.origin, new URL(store.url)), null);
  assert.equal(storeTransfer(store, profile.origin, profile), store.url + '?tab=products&section=c_123');
  assert.equal(storeTransfer({ slug: 'admin', url: 'https://admin.example.org' }, profile.origin, profile), null);
  for (const url of ['', '/community/store/s1', 'https://other.example.org', 'http://ali3d.example.org', 'https://ali3d.example.org.attacker.invalid', 'https://ali3d.example.org/admin']) {
    assert.equal(storeTransfer({ ...store, url }, profile.origin, profile), null);
  }
});

test('store links use the public shop address, including for merchants without a slug', () => {
  assert.equal(storeLink(shop, profile), shop);
  assert.equal(storeLink('/community/store/shop', profile), 'https://example.org/community/store/shop');
  for (const missing of ['', null, undefined, '//other.example.org']) {
    assert.equal(storeLink(missing, profile), 'https://example.org/community/store/m_123');
  }
});

test('login returns to the requested tab and collection on both store hosts and community pages', () => {
  for (const here of [profile, new URL('/products?section=c_123', shop)]) {
    const login = new URL(storeLogin(here), here);
    assert.equal(login.pathname, '/auth');
    assert.deepEqual([...login.searchParams], [['next', here.pathname + here.search]]);
  }
});

test('store navigation keeps community profile IDs and respects standalone shop routes', () => {
  const base = profile.pathname;
  assert.equal(storeRoute(base, 'home'), base);
  assert.equal(storeRoute(base, 'products'), base + '?tab=products');
  assert.equal(storeRoute(base, 'reviews'), base + '?tab=about');
  assert.equal(storeRoute(base, 'cart'), '/cart');
  assert.equal(storeRoute('', 'home'), '/');
  assert.equal(storeRoute('', 'products'), '/products');
  assert.equal(storeRoute('', 'reviews'), '/reviews');
  assert.equal(storeRoute('', 'deals'), '/?tab=deals');
});

test('native sharing and cancellation never overwrite the clipboard', async () => {
  const writes: string[] = [];
  const clipboard = { async writeText(value: string) { writes.push(value); } };
  const payloads: (ShareData | undefined)[] = [];
  const browser = { clipboard, async share(data?: ShareData) { payloads.push(data); } };
  assert.equal(await shareStore(shop, 'متجر', false, browser), '');
  const cancel = async () => { throw new DOMException('Cancelled', 'AbortError'); };
  assert.equal(await shareStore(shop, 'متجر', false, { clipboard, share: cancel }), '');
  assert.deepEqual(writes, []);
  assert.equal(await shareStore(shop, 'متجر', true, browser), 'copied');
  assert.deepEqual(payloads, [{ title: 'متجر', url: shop }]);
  assert.deepEqual(writes, [shop]);
});

test('share copies where possible or gives the store link back for manual copying', async () => {
  const writes: string[] = [];
  const clipboard = { async writeText(value: string) { writes.push(value); } };
  const denied = async () => { throw new DOMException('Denied', 'NotAllowedError'); };
  assert.equal(await shareStore(shop, 'Store', false, { clipboard }), 'copied');
  assert.equal(await shareStore(shop, 'Store', false, { clipboard, share: denied }), shop);
  assert.deepEqual(writes, [shop]);
  for (const copy of [true, false]) {
    assert.equal(await shareStore(shop, 'Store', copy, {}), shop);
    assert.equal(await shareStore(shop, 'Store', copy, { clipboard: { writeText: denied } }), shop);
  }
});
