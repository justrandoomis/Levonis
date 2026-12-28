/**
 * THE META PIXEL (src/lib/metaPixel.ts, src/components/MetaPixel.tsx).
 *
 * What these hold is what the privacy policy (version 4) tells customers:
 * public pages only, the main site only, PageView only, Meta's automatic
 * events off, no advanced matching, and nothing inline in the shared document.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isMetaPixelPath, META_EVENTS_PATH, META_PIXEL_ID, META_PIXEL_LOAD_EVENTS, META_PIXEL_SCRIPT_URL, reportMetaViewContent, startMetaPixel, trackMetaPageView } from '../src/lib/metaPixel';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('public shopping and browsing pages are reported', () => {
  for (const path of [
    '/', '/products', '/product/bambu-a1-mini', '/categories', '/categories/printers', '/categories/printers/fdm',
    '/offers', // «العروض» (DECISIONS row 294): a product list; its ?occasion= is not consulted
    '/compare', '/used-printers', '/bundles', '/bundles/starter', '/cart', '/checkout',
    '/community', '/community/stores', '/community/makers', '/community/projects', '/community/projects/p_123',
    '/community/store/ali3d', '/community/store/ali3d/p/benchy', '/u/sara', '/tools', '/printer-finder',
    '/policies', '/policies/privacy', '/policy', '/products/', '/product/x/',
  ]) assert.ok(isMetaPixelPath(path), path);
});

test('private pages — and any page not listed — are never reported (Meta receives the address)', () => {
  for (const path of [
    '/admin', '/admin/orders', '/admin/creative-studio', '/merchant', '/merchant/orders/ORD-1', '/merchant/start',
    '/auth', '/welcome', '/settings', '/addresses', '/profile', '/edit-profile', '/wallet', '/subscription', '/points',
    '/orders', '/orders/ORD-2', '/chats', '/chat/c_1', '/warranty', '/warranty/WR-123', '/model-viewer/secret-token',
    '/invest', '/earnings', '/admin/invest', '/referrals', '/gifts', '/stock-alerts', '/saved-items', '/followed-stores',
    '/community/saved', '/community/following', '/community/projects/new', '/community/projects/p_1/edit',
    '/requests', '/requests/r_1', '/requests/new/x', '/games', '/support', '/store-checkout', '/a-route-added-later',
    '/trade-in', // the customer's own devices; ?request= / ?draft= carry their request ids
    // «المكافآت» (DECISIONS row 290): the customer's own coupons, points and entries.
    '/rewards', '/rewards/coupons', '/rewards/shop', '/rewards/rate', '/rewards/competitions', '/rewards/competitions/cmp_1',
  ]) assert.ok(!isMetaPixelPath(path), path);
});

test('the pixel starts with automatic events and history tracking off, no advanced matching, and loads Meta on the first interaction; the server gets the same event id at once', async () => {
  const appended: Array<{ src: string; async: boolean }> = [];
  const beacons: Array<{ url: string; body: Record<string, unknown> }> = [];
  let path = '/products';
  // window's listeners, as a browser keeps them: type -> handlers, with the options each was added with.
  const listeners = new Map<string, Array<{ fn: () => void; options: AddEventListenerOptions }>>();
  const fire = (type: string) => { for (const l of [...(listeners.get(type) ?? [])]) l.fn(); };
  const win: Record<string, unknown> = {
    requestIdleCallback: () => assert.fail('Meta\'s script no longer waits for idle: it waits for the visitor'),
    setTimeout: () => assert.fail('no timer either'),
    addEventListener: (type: string, fn: () => void, options: AddEventListenerOptions) => {
      listeners.set(type, [...(listeners.get(type) ?? []), { fn, options }]);
    },
    removeEventListener: (type: string, fn: () => void, options: AddEventListenerOptions) => {
      assert.equal(options?.capture, true, 'removed with the capture flag it was added with, or it stays');
      listeners.set(type, (listeners.get(type) ?? []).filter((l) => l.fn !== fn));
    },
    location: { get pathname() { return path; } },
  };
  const doc = { readyState: 'complete', createElement: () => ({ src: '', async: false }), head: { appendChild: (s: { src: string; async: boolean }) => appended.push(s) } };
  const scriptOf = (s: object) => ({ src: (s as { src: string }).src, async: (s as { async: boolean }).async });
  const g = globalThis as Record<string, unknown>;
  const saved = { window: g.window, document: g.document, navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator') };
  g.window = win;
  g.document = doc;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { sendBeacon: (url: string, blob: { text?: () => Promise<string> } & Blob) => { void blob.text().then((t) => beacons.push({ url, body: JSON.parse(t) })); return true; } },
  });
  try {
    reportMetaViewContent('p_before'); // before the pixel started (off the main site): nothing
    startMetaPixel();
    startMetaPixel(); // idempotent
    trackMetaPageView();
    const fbq = win.fbq as { queue: unknown[][]; disablePushState?: boolean };
    assert.equal(fbq.disablePushState, true, 'fbevents must not send its own PageView on every history change');
    const [set, init] = fbq.queue;
    assert.deepEqual(set, ['set', 'autoConfig', false, META_PIXEL_ID], 'autoConfig off BEFORE init');
    assert.deepEqual(init, ['init', META_PIXEL_ID], 'init with the id alone: the browser sends no advanced matching');
    assert.equal(fbq.queue.length, 2, 'the PageView is held apart with its page, not in the queue fbevents replays blindly');
    assert.equal(win._fbq, win.fbq);
    // NOT YET: a page that is opened and never touched loads nothing from Meta
    // (Lighthouse BP: third-party cookie, CSP-refused run.app calls).
    assert.deepEqual(appended, [], 'no Meta script before the visitor interacts');
    assert.deepEqual([...listeners.keys()].sort(), [...META_PIXEL_LOAD_EVENTS].sort());
    // Not `scroll`: a capture listener hears every element's scroll, and the home page's rails scroll themselves.
    assert.ok(!listeners.has('scroll'), 'an element scrolling itself is not a visitor');
    for (const [type, ls] of listeners) {
      assert.equal(ls.length, 1, `${type}: one listener (startMetaPixel is idempotent)`);
      assert.deepEqual(ls[0].options, { capture: true, passive: true }, `${type}: passive, so it never delays the interaction`);
    }
    // The server copy did not wait for the script: the PageView is already on its way.
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(beacons.length, 1, 'the Conversions API copy leaves at once');
    fire('pointerdown');
    fire('touchstart'); // the same tap: no second script
    fire('wheel');
    assert.deepEqual(appended.map(scriptOf), [{ src: META_PIXEL_SCRIPT_URL, async: true }], 'one async script, once');
    for (const [type, ls] of listeners) assert.equal(ls.length, 0, `${type}: every listener removed after the first`);
    // The script ran, still on /products: the held PageView is sent, with the server copy's id.
    (appended[0] as unknown as { onload: () => void }).onload();
    assert.equal(fbq.queue.length, 3, 'the held PageView reached fbevents once it loaded');
    const pageView = fbq.queue[2];
    assert.deepEqual(pageView.slice(0, 4), ['trackSingle', META_PIXEL_ID, 'PageView', {}], 'by trackSingle (track is deduplicated per load)');
    const eventId = (pageView[4] as { eventID: string }).eventID;
    assert.match(eventId, /^[A-Za-z0-9_-]{8,64}$/);
    path = '/product/benchy';
    reportMetaViewContent('p_1');
    path = '/orders';
    reportMetaViewContent('p_2'); // a page that is not reported: nothing
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(beacons.map((b) => b.url), [META_EVENTS_PATH, META_EVENTS_PATH]);
    assert.deepEqual(beacons[0].body, { event: 'PageView', id: eventId, path: '/products' }, 'the server copy carries the pixel\'s own event id');
    assert.equal(beacons[1].body.event, 'ViewContent');
    assert.equal(beacons[1].body.product, 'p_1');
    assert.equal(beacons[1].body.path, '/product/benchy');
    assert.equal(META_PIXEL_ID, '906446185408755');
    assert.equal(META_PIXEL_SCRIPT_URL, 'https://connect.facebook.net/en_US/fbevents.js');
  } finally {
    g.window = saved.window;
    g.document = saved.document;
    if (saved.navigator) Object.defineProperty(globalThis, 'navigator', saved.navigator);
  }
});

test('main site only: nothing is decided before the server names the host, and a store host loads nothing', () => {
  const component = read('src/components/MetaPixel.tsx');
  assert.match(component, /const mainSite = resolved && !store && !unknownStore && !unavailableStore && !system;/);
  assert.match(component, /if \(!resolved \|\| decided\.current === pathname\) return;/);
  assert.match(component, /if \(!mainSite\) return;[\s\S]*?import\('\.\.\/lib\/metaPixel'\)\.then\(\(m\) => m\.reportMetaPage\(pathname\)\)/);
  assert.ok(!/^import .*lib\/metaPixel/m.test(component), 'the pixel module is a lazy chunk: the entry is every store page\'s download too');
  assert.ok(!/^import .*lib\/metaPixel/m.test(read('src/pages/Product.tsx')), 'the product page loads it lazily too');
  const lib = read('src/lib/metaPixel.ts');
  assert.match(lib, /export function reportMetaPage\(pathname: string\): void \{\s*if \(!isMetaPixelPath\(pathname\) \|\| currentPath\(\) !== pathname\) return;\s*startMetaPixel\(\);\s*trackMetaPageView\(\);/,
    'a page not listed starts nothing, and a redirect that already moved the browser (a guest at /cart -> /auth) is not reported under the private address');
  assert.ok(!component.includes('location.hostname'), 'the host is the server\'s answer (src/StoreContext.tsx)');
  const app = read('src/App.tsx');
  assert.ok(app.indexOf('<MetaPixel />') > app.indexOf('<StoreProvider>') && app.indexOf('<MetaPixel />') < app.indexOf('</StoreProvider>'), 'mounted inside StoreProvider (and so inside the router)');
});

test('the shared document carries no Meta snippet: nothing inline, nothing that fires on a store host', () => {
  const html = read('index.html');
  for (const s of ['fbq', 'fbevents', 'facebook.com/tr']) assert.ok(!html.includes(s), s);
});

/**
 * THE RACE THE SECURITY REVIEW FOUND (2026-12-13). The first interaction is
 * often the tap that navigates: the script starts on a reported page and runs
 * on the next one. fbevents reads the page address when it SENDS, so a PageView
 * replayed there would carry the new page's URL — maybe a private one. A fresh
 * copy of the module (its own `started`), the same fake browser.
 */
test('a PageView held for the script is dropped if the browser has left its page — Meta never receives a private address', async () => {
  const m = (await import(new URL('../src/lib/metaPixel.ts?race', import.meta.url).href)) as typeof import('../src/lib/metaPixel');
  const appended: Array<{ src: string; onload?: () => void }> = [];
  const listeners = new Map<string, Array<() => void>>();
  const fire = (type: string) => { for (const fn of [...(listeners.get(type) ?? [])]) fn(); };
  let path = '/products';
  const win: Record<string, unknown> = {
    addEventListener: (type: string, fn: () => void) => listeners.set(type, [...(listeners.get(type) ?? []), fn]),
    removeEventListener: (type: string, fn: () => void) => listeners.set(type, (listeners.get(type) ?? []).filter((f) => f !== fn)),
    location: { get pathname() { return path; } },
  };
  const g = globalThis as Record<string, unknown>;
  const saved = { window: g.window, document: g.document, navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator') };
  g.window = win;
  g.document = { readyState: 'complete', createElement: () => ({ src: '' }), head: { appendChild: (s: { src: string }) => appended.push(s) } };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { sendBeacon: () => true } });
  const pageViews = () => (win.fbq as { queue: unknown[][] }).queue.filter((c) => c[0] === 'trackSingle');
  try {
    // An interaction on a page that is not reported loads nothing (rule 3).
    m.reportMetaPage('/products');
    path = '/orders/ORD-9';
    fire('keydown');
    assert.equal(appended.length, 0, 'no script from a private page');

    // Back on /products: the tap that starts the script is the one that leaves for a private page.
    path = '/products';
    fire('pointerdown');
    assert.equal(appended.length, 1);
    path = '/trade-in';
    appended[0].onload!(); // fbevents ran after the route changed
    assert.equal(pageViews().length, 0, 'the /products PageView is dropped, not replayed under /trade-in');

    // Later reported pages still work, straight to fbevents.
    path = '/product/benchy';
    m.reportMetaPage('/product/benchy');
    assert.equal(pageViews().length, 1, 'after a dropped hold, the next reported page is sent');
    // And a private page reports nothing, as ever.
    path = '/wallet';
    m.reportMetaPage('/wallet');
    assert.equal(pageViews().length, 1);
  } finally {
    g.window = saved.window;
    g.document = saved.document;
    if (saved.navigator) Object.defineProperty(globalThis, 'navigator', saved.navigator);
  }
});

test('browser delivery rechecks query, fragment and referrer while the server keeps only the public path', async () => {
  const m = await import(new URL('../src/lib/metaPixel.ts?private-query', import.meta.url).href) as typeof import('../src/lib/metaPixel');
  const location = new URL('https://shop.test/products?search=private-text');
  const listeners = new Map<string, () => void>();
  const win = {
    location,
    addEventListener: (type: string, fn: () => void) => listeners.set(type, fn),
    removeEventListener: (type: string) => listeners.delete(type),
  };
  const scripts: { onload: () => void; referrerPolicy: string }[] = [];
  const doc = {
    referrer: 'https://social.test/',
    createElement: () => ({}),
    head: { appendChild: (script: typeof scripts[number]) => scripts.push(script) },
  };
  const beacons: Blob[] = [];
  const g = globalThis as Record<string, unknown>;
  const saved = { window: g.window, document: g.document, navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator') };
  g.window = win;
  g.document = doc;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
    sendBeacon: (_url: string, blob: Blob) => { beacons.push(blob); return true; },
  } });
  const views = () => (g.window as { fbq: { queue: unknown[][] } }).fbq.queue.filter(([name]) => name === 'trackSingle');
  try {
    m.reportMetaPage('/products');
    listeners.get('keydown')!();
    assert.equal(scripts.length, 0, 'a public search does not load the third-party script');
    assert.equal(beacons.length, 1, 'the first-party path-only copy still goes out');
    location.search = '?fbclid=ABC_123-xyz&utm_campaign=winter+sale&category=fdm';
    m.reportMetaPage('/products');
    listeners.get('keydown')!();
    assert.equal(scripts.length, 1);
    assert.equal(scripts[0].referrerPolicy, 'no-referrer');
    location.hash = '#private-link';
    scripts[0].onload();
    assert.equal(views().length, 0, 'same pathname, different fragment while the script loaded');
    m.reportMetaPage('/products');
    location.hash = '';
    for (const query of ['?q=private', '?fbclid=abc&reset=private', '?new_field=private', '?utm_term=me%40example.test']) {
      location.search = query;
      m.reportMetaPage('/products');
    }
    location.search = '';
    for (const ref of ['https://shop.test/orders/example', 'https://shop.test/products?search=private', 'https://other.test/private', 'invalid']) {
      doc.referrer = ref;
      m.reportMetaPage('/products');
    }
    assert.equal(views().length, 0, 'private details block immediate sends too');
    doc.referrer = 'https://social.test/';
    location.search = '?utm_source=instagram&fbclid=ABC_123-xyz';
    m.reportMetaPage('/products');
    assert.equal(views().length, 1, 'campaign attribution still works');
    location.pathname = '/wallet';
    m.trackMetaPageView();
    assert.equal(views().length, 1);
    for (const beacon of beacons) {
      const event = JSON.parse(await beacon.text());
      assert.deepEqual(event, { event: 'PageView', id: event.id, path: '/products' });
    }
  } finally {
    g.window = saved.window;
    g.document = saved.document;
    if (saved.navigator) Object.defineProperty(globalThis, 'navigator', saved.navigator);
    else delete g.navigator;
  }
});
