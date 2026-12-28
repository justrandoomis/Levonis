/**
 * THE META PIXEL — the shop's ad measurement on Facebook and Instagram
 * (owner request 2026-10-31, pixel 906446185408755).
 *
 * WHY NOT META'S SNIPPET IN index.html. The snippet is an inline <script>, and
 * this site admits no inline script but the theme boot script, by hash
 * (worker/lib/securityPolicy.ts). And index.html is SHARED: the same document
 * is every merchant subdomain's too, where the platform's pixel must not watch
 * another shop's customers. So the snippet's two halves live here:
 *   the queue   `window.fbq` is defined at once, as the snippet does, so the
 *               calls made before Meta's script arrives are kept and replayed
 *               (the browser's PageViews wait apart, each with its own page —
 *               see `META_PIXEL_LOAD_EVENTS`);
 *   the script  fbevents.js (~100 KB) is added on the visitor's FIRST
 *               INTERACTION with the page — see `META_PIXEL_LOAD_EVENTS`. No
 *               first paint waits on a third origin (the reason the fonts are
 *               self-hosted: docs/PERFORMANCE_LOG.md).
 * The snippet's <noscript> image is left out: without JavaScript there is no
 * shop to measure (#root is empty), and it would fire on every store host.
 *
 * WHAT IT SENDS. A PageView, from the pages `isMetaPixelPath` lists — public
 * shopping and browsing pages — and only on the main site
 * (src/components/MetaPixel.tsx). Meta receives the page address with every
 * event, so an account page, an order, a chat, a sign-in link or a private
 * link is never reported. Two of Meta's defaults are off for the same reason:
 *   autoConfig        automatic events read button text and page metadata
 *                     from whatever page is open, the admin console included;
 *   disablePushState  fbevents otherwise sends a PageView on every history
 *                     change, private routes included. The router reports.
 * No advanced matching: no name, email, phone or account id is ever passed.
 *
 * THE PRIVACY POLICY SAYS EXACTLY THIS (worker/lib/policies/privacy.ts,
 * version 4). A new event, a new page or advanced matching is a change to
 * that document too.
 */

export const META_PIXEL_ID = '906446185408755';
export const META_PIXEL_SCRIPT_URL = 'https://connect.facebook.net/en_US/fbevents.js';

/**
 * The pages a PageView is sent from: an ALLOWLIST, so a private page added
 * later is not reported by default. Paths are compared without a trailing
 * slash; the query string is not consulted.
 */
const TRACKED_PATHS: readonly RegExp[] = [
  /^\/$/,
  /^\/products$/,
  // «العروض» (DECISIONS row 294): a product list, as public as /products.
  /^\/offers$/,
  /^\/product\/[^/]+$/,
  /^\/categories(?:\/[^/]+){0,2}$/,
  /^\/compare$/,
  /^\/used-printers$/,
  // Not /trade-in: it is the customer's own devices and requests, and its
  // query string carries their request ids.
  /^\/bundles(?:\/[^/]+)?$/,
  /^\/cart$/,
  /^\/checkout$/,
  /^\/community(?:\/(?:stores|makers|projects))?$/,
  /^\/community\/projects\/(?!new$)[^/]+$/,
  /^\/community\/store\/[^/]+(?:\/p\/[^/]+)?$/,
  /^\/u\/[^/]+$/,
  /^\/tools$/,
  /^\/printer-finder$/,
  /^\/policies(?:\/[^/]+)?$/,
  /^\/policy$/,
];

export function isMetaPixelPath(pathname: string): boolean {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return TRACKED_PATHS.some((pattern) => pattern.test(path));
}

type Fbq = ((...args: unknown[]) => void) & {
  callMethod?: (...args: unknown[]) => void;
  queue: unknown[][];
  push: Fbq;
  loaded: boolean;
  version: string;
  disablePushState?: boolean;
};

type PixelWindow = Window & { fbq?: Fbq; _fbq?: Fbq };

const currentPath = (): string => (typeof window === 'undefined' ? '' : window.location.pathname);

let started = false;

/**
 * fbevents reads the full URL and document.referrer itself. A public route
 * can still have a search, a private link parameter or a previous private
 * page. For these visits keep only the path-only Conversions API event.
 * Recheck at interaction and delivery, even if the pathname did not change.
 */
function canSendBrowserPageView(): boolean {
  const { pathname, search, hash, origin } = window.location;
  if (!isMetaPixelPath(pathname) || hash) return false;
  if (search) {
    for (const [key, value] of new URLSearchParams(search)) {
      if (key === 'fbclid' && /^[A-Za-z0-9_-]{1,512}$/.test(value)) continue;
      if (/^utm_(?:source|medium|campaign|id|content|term)$/.test(key) && /^[\p{L}\p{M}\p{N} _.-]{1,160}$/u.test(value)) continue;
      if (/^(?:occasion|category|category_id|sort|kind|available|members|page)$/.test(key) && /^[\p{L}\p{M}\p{N}_-]{1,80}$/u.test(value)) continue;
      return false;
    }
  }
  if (!document.referrer) return true;
  try {
    const ref = new URL(document.referrer);
    if (!/^https?:$/.test(ref.protocol) || ref.username || ref.password || ref.search || ref.hash) return false;
    return ref.pathname === '/' || (ref.origin === origin && isMetaPixelPath(ref.pathname));
  } catch {
    return false;
  }
}

/**
 * WHAT LOADS META'S SCRIPT: the visitor's first tap, click, key or wheel turn
 * (PageSpeed round 2026-12-13) — not "idle after load" any more.
 *
 * NOT `scroll`. A capture listener on window hears the scroll of EVERY
 * element, and the home page's own rails and marquee scroll themselves
 * dozens of times a second with nobody touching anything — measured: the
 * script loaded on an untouched home page. And a person's scroll always
 * starts with one of the four: a finger (touchstart), a wheel or trackpad
 * (wheel), a key (keydown), a scrollbar drag (pointerdown).
 *
 * Loaded on idle, fbevents.js ran on every opening of a reported page, and
 * Lighthouse marked Best Practices 73 on all of them for three things only
 * that script does: facebook.com/tr sets a THIRD-PARTY COOKIE, and fbevents
 * tries to reach Meta's own `*.run.app` endpoints, which this site's CSP
 * refuses — a console error and a DevTools issue on every page. Widening the
 * CSP for them is not an option (worker/lib/securityPolicy.ts admits exactly
 * the script origin and the pixel image, on purpose). A visitor who never
 * interacts — a bot, a bounce, a lab run — now never loads it.
 *
 * NOTHING IS LOST FOR META. Each PageView/ViewContent leaves for the
 * Conversions API at once, with its event id (`toServer` below,
 * worker/routes/metaEvents.ts), so a visit that ends before any interaction
 * still reaches Meta — from the server, the copy it keeps when both arrive.
 * The browser's own PageViews wait in `held` (below) for the script.
 *
 * …BUT THE FIRST INTERACTION IS OFTEN THE TAP THAT LEAVES THE PAGE (security
 * review, 2026-12-13). The pointerdown on a link starts the download; the
 * click then moves the SPA to the next route, which may be a page this file
 * never reports — /orders/<id>, /trade-in?request=…, /wallet. fbevents reads
 * the page address (`dl`) from `location` WHEN IT SENDS, not when the call was
 * queued, so replaying a queued PageView there would hand Meta the private
 * URL. Three rules close it:
 *   1. a browser PageView is NOT put in fbq's queue (which fbevents replays
 *      blindly on load); it waits in `held` with the path it belongs to, and
 *      only `set`/`init` — which send no event — are queued for fbevents;
 *   2. when the script has loaded, a held PageView is sent ONLY if the browser
 *      is still on its own page (and that page is reported); every other one
 *      is dropped — its server copy already went;
 *   3. an interaction on a page that is not reported does not load the script
 *      at all; the listeners stay for the next one.
 * After that every PageView goes straight to fbevents, from the page that
 * reports it (`reportMetaPage` checks the address first), as before.
 *
 * Passive, capture-phase listeners on window: they never delay or block the
 * interaction (no preventDefault is possible), they hear events a component
 * stops from bubbling, and the first one removes them all.
 */
export const META_PIXEL_LOAD_EVENTS = ['pointerdown', 'keydown', 'touchstart', 'wheel'] as const;

/** fbevents.js has run (its `load` fired): a PageView may go straight to it. */
let scriptReady = false;
/** It failed to load (blocked, offline): the browser copy is skipped; the server copy stands. */
let scriptFailed = false;
/** Browser PageViews waiting for the script, each with the path it belongs to (rule 1). Bounded. */
let held: { path: string; id: string }[] = [];
const MAX_HELD = 20;

function sendBrowserPageView(fbq: Fbq, id: string): void {
  fbq('trackSingle', META_PIXEL_ID, 'PageView', {}, { eventID: id });
}

/** Rule 2: on load, only what belongs to the page the browser is on now. */
function flushHeld(): void {
  const fbq = (window as PixelWindow).fbq;
  const here = currentPath();
  const mine = canSendBrowserPageView() ? held.filter((e) => e.path === here) : [];
  held = [];
  if (fbq) for (const e of mine) sendBrowserPageView(fbq, e.id);
}

/** Defines the queue, configures the pixel and schedules Meta's script. Idempotent. */
export function startMetaPixel(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  const w = window as PixelWindow;
  if (!w.fbq) {
    // Meta's base code, unminified: calls queue until fbevents.js takes over.
    const fbq = function (...args: unknown[]) {
      if (fbq.callMethod) fbq.callMethod(...args);
      else fbq.queue.push(args);
    } as Fbq;
    fbq.push = fbq;
    fbq.loaded = true;
    fbq.version = '2.0';
    fbq.queue = [];
    w.fbq = fbq;
    if (!w._fbq) w._fbq = fbq;
  }
  const fbq = w.fbq;
  // Both before `init`, which is when fbevents reads them.
  fbq.disablePushState = true;
  fbq('set', 'autoConfig', false, META_PIXEL_ID);
  fbq('init', META_PIXEL_ID);

  const load = () => {
    const script = document.createElement('script');
    script.async = true;
    script.referrerPolicy = 'no-referrer';
    script.src = META_PIXEL_SCRIPT_URL;
    script.onload = () => {
      scriptReady = true;
      flushHeld();
    };
    script.onerror = () => {
      scriptFailed = true;
      held = [];
    };
    document.head.appendChild(script);
  };
  // The same options object for add and remove: removal matches on `capture`.
  const listen: AddEventListenerOptions = { capture: true, passive: true };
  let requested = false;
  const onFirstInteraction = () => {
    if (requested) return; // one tap is pointerdown AND touchstart: one script
    if (!canSendBrowserPageView()) return; // rule 3
    requested = true;
    for (const type of META_PIXEL_LOAD_EVENTS) window.removeEventListener(type, onFirstInteraction, listen);
    load();
  };
  for (const type of META_PIXEL_LOAD_EVENTS) window.addEventListener(type, onFirstInteraction, listen);
}

/**
 * THE SERVER'S COPY (Meta Conversions API, worker/routes/metaEvents.ts). The
 * same event id goes to the pixel and to the server, so Meta keeps one of the
 * two; the server adds what a browser script cannot be trusted with. A
 * beacon: nothing waits for it, and a failure is silent.
 */
export const META_EVENTS_PATH = '/api/meta-events';

function newEventId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID().replace(/-/g, '');
  } catch {
    // an insecure context has no randomUUID
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

function toServer(event: { event: 'PageView' | 'ViewContent'; id: string; path: string; product?: string }): void {
  try {
    const body = JSON.stringify(event);
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      if (navigator.sendBeacon(META_EVENTS_PATH, new Blob([body], { type: 'text/plain' }))) return;
    }
    if (typeof fetch === 'function') {
      void fetch(META_EVENTS_PATH, { method: 'POST', body, keepalive: true, credentials: 'same-origin', headers: { 'Content-Type': 'text/plain' } }).catch(() => {});
    }
  } catch {
    // a beacon that cannot leave is not worth an error
  }
}

/**
 * `trackSingle`, NOT `track`: with `disablePushState` set, fbevents accepts
 * ONE `track('PageView')` per document load and silently drops the rest — so
 * every page opened inside the app after the first went unreported (measured
 * 2026-10-31 against fbevents 2.9.432; a custom event passed on the same page).
 * `trackSingle` addresses this pixel by id and is not deduplicated that way.
 */
export function trackMetaPageView(): void {
  const fbq = (window as PixelWindow).fbq;
  if (!fbq) return;
  const path = currentPath();
  if (!isMetaPixelPath(path)) return;
  const id = newEventId();
  toServer({ event: 'PageView', id, path });
  if (!canSendBrowserPageView()) return;
  if (scriptReady) sendBrowserPageView(fbq, id);
  else if (!scriptFailed) {
    held.push({ path, id });
    if (held.length > MAX_HELD) held.shift();
  }
}

/**
 * THE ONE DOOR src/components/MetaPixel.tsx OPENS, on the main site only, for
 * each page the router opens: a page that is not reported starts nothing, and
 * a page the browser already left — a guard's redirect (/cart → /auth for a
 * guest) ran first — is not reported under the address Meta would read.
 */
export function reportMetaPage(pathname: string): void {
  if (!isMetaPixelPath(pathname) || currentPath() !== pathname) return;
  startMetaPixel();
  trackMetaPageView();
}

/**
 * A product page was opened: reported to the SERVER only, which sends Meta a
 * ViewContent with the product's id (the browser pixel sends PageView alone).
 * Nothing before the pixel started — i.e. off the main site — and nothing from
 * a page that is not reported.
 */
export function reportMetaViewContent(productId: string): void {
  if (!started || !productId || !isMetaPixelPath(currentPath())) return;
  toServer({ event: 'ViewContent', id: newEventId(), path: currentPath(), product: productId });
}
