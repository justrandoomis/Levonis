import './components/motion/media.css';
import './components/motion/collection.css';
import React, { Suspense } from 'react';
import { Routes, Route, useLocation, useNavigationType } from 'react-router-dom';
/**
 * BrowserRouter, reporting whether a navigation is still pending — the one
 * thing BrowserRouter cannot say. A tap on a page whose code has not arrived
 * used to leave the old page live and silent for as long as the download
 * took; now it is held as a `route` busy wait. The whole argument is in the
 * component.
 */
import NavigationRouter from './components/NavigationRouter';
import { StoreProvider, useStore } from './StoreContext';
import { storeHandoffUrl } from './components/auth/nextPath';
import { isLocalHost } from './lib/canonicalHost';
import ChunkBoundary from './components/ChunkBoundary';
import { afterCriticalPaint, allowsSpeculativeLoads } from './lib/afterCriticalPaint';
import { INLINE_RESOLVE_ID, navigationCategoryOpening, navigationDataPath, primeGet, readInlineJson } from './lib/bootFetch';
import { prefetchable, routeReveal } from './lib/routeReveal';
import { ProductDetailSkeleton } from './components/ui/Skeleton';
/**
 * THE MERCHANT STOREFRONT IS NOT ON THE APEX'S CRITICAL PATH, AND IT WAS IN
 * THE APEX'S ENTRY BUNDLE.
 *
 * These three were static imports, so every visitor to levonis-iq.com
 * downloaded, parsed and compiled all three before `#root` could paint —
 * although the apex renders none of them. Measured by rebuilding with only
 * these three lines changed: the entry chunk goes 289,427 -> 222,398 raw and
 * 88,829 -> 71,411 bytes gzipped. That is 17,418 fewer bytes on the wire and
 * 67,029 fewer bytes the main thread parses, on every first visit.
 *
 * AND THE MERCHANT CASE SURVIVES WITHOUT A PREFETCH, which is why there is
 * none. `Storefront` IS the first paint on a merchant subdomain, so it moves
 * from the entry into a chunk of its own — 11,767 gzipped, against an entry
 * that just shed 17,418. A merchant visitor downloads LESS than before, in two
 * requests instead of one, both issued by the same document.
 *
 * All three routes already sit inside the `Suspense` boundaries below, so
 * nothing else had to change.
 */
const Storefront = prefetchable(() => import('./pages/Storefront'));
const MerchantStart = React.lazy(() => import('./pages/MerchantStart'));
const StorefrontProduct = prefetchable(() => import('./pages/StorefrontProduct'));
import UpdateReadyToast from './components/pwa/UpdateReadyToast';
/**
 * THE ONE BLOCKING WAIT, and it is mounted here for the same reason the intro
 * is: an order is placed from the platform checkout and from a merchant's own
 * subdomain, so the layer that covers that wait has to sit above both route
 * trees. It is a STATIC import, not a lazy one — a takeover that has to
 * download a chunk before it can block anything would arrive after the taps it
 * exists to swallow. It draws nothing until something takes a hold.
 */
import AppBusy from './components/ui/AppBusy';
// The deception layer's block notice: renders nothing until an API answer says
// ACCESS_BLOCKED, then downloads its screen (DECISIONS row 206).
import AccessBlockedGate from './components/security/AccessBlockedGate';
import MetaPixel from './components/MetaPixel';
import HostAppleIdentity from './components/pwa/HostAppleIdentity';
/**
 * SPLIT OUT ON PURPOSE. The viewer is the only screen in the application that
 * pulls in `ogl`, a WebGL renderer and a mesh parser, and it is reached from a
 * token link rather than from navigation — nobody browsing the store passes
 * through it. Loading it eagerly would put a renderer nobody asked for into the
 * first byte of every page, so it arrives when the route does.
 */
const ModelViewer = React.lazy(() => import('./pages/ModelViewer'));

/**
 * ROUTE-LEVEL CODE SPLITTING (`01-TARGET.md` §10, plan slice 1.8).
 *
 * Every page below is reached by navigating to it, and none of them is on the
 * path a visitor takes to see a product: the admin console, the merchant
 * dashboard, the wallet, both checkouts, the request marketplace, chat, the
 * warranty centre, the investor pages, the calculator, points and referrals.
 * Loading them eagerly put the whole application — recharts, the phone-number
 * library, twenty admin panels — into the first byte of the storefront.
 *
 * NO API CHANGE AND NO BEHAVIOUR CHANGE: the routes, their guards, their
 * paths and what they render are untouched; only the moment their code is
 * fetched moves. `tests/bundleBudget.test.ts` is what keeps it that way.
 */
const MerchantDashboardPage = React.lazy(() => import('./pages/MerchantDashboardPage'));
const Requests = React.lazy(() => import('./pages/Requests'));
const RunningCommunityOrders = React.lazy(() =>
  import('./pages/Requests').then((m) => ({ default: m.RunningCommunityOrders }))
);
const Admin = React.lazy(() => import('./pages/Admin'));
// «استوديو Levonis الإبداعي»: a full-screen admin route (the canvas needs the viewport); Konva and its fonts load only here.
const CreativeStudio = React.lazy(() => import('./pages/CreativeStudio'));
const LegacyInvestmentRedirect = React.lazy(() => import('./pages/LegacyInvestmentRedirect'));
const Earnings = React.lazy(() => import('./pages/Earnings'));
const Warranty = React.lazy(() => import('./pages/Warranty'));
const WarrantyVerify = React.lazy(() => import('./pages/WarrantyVerify'));
const Checkout = React.lazy(() => import('./pages/Checkout'));
const StoreCheckout = React.lazy(() => import('./pages/StoreCheckout'));
const Chats = prefetchable(() => import('./pages/Chats'));
const Chat = React.lazy(() => import('./pages/Chat'));
const Tools = prefetchable(() => import('./pages/Tools'));
const Wallet = React.lazy(() => import('./pages/Wallet'));
const Rewards = React.lazy(() => import('./pages/Rewards'));
const RewardsArea = prefetchable(() => import('./pages/RewardsArea'));
const Referrals = React.lazy(() => import('./pages/Referrals'));
/**
 * THE BUNDLES SURFACE IS ITS OWN CHUNK (docs/BUNDLES_MYSTERY.md §14).
 *
 * `Bundles` was an EAGER import, so its page, its countdown, its skeletons and
 * its trilingual copy sat in the entry chunk of every first visit — including
 * for the visitors who never open it. Moving it here shrinks the entry, and
 * `BundleDetail` (which the grid links to) arrives with the route rather than
 * with the storefront. `tests/bundleBudget.test.ts` pins both chunks.
 */
const Bundles = prefetchable(() => import('./pages/Bundles'));
// An unknown address: a lazy chunk, so the entry carries only this line.
const NotFound = React.lazy(() => import('./pages/NotFound'));
/**
 * LEVONIS PRINT CLOUD, THE WHOLE APPLICATION OF `cloud.<root>` (docs/PRINT_CLOUD.md).
 * Like a store's host, that host is one application of its own — its header,
 * its tabs, its pages — decided by the SERVER's classification of the host
 * (`system` of the resolve answer, src/StoreContext.tsx). It is a chunk of its
 * own: the entry carries this line and the branch in AppContent, nothing else.
 */
const PrintCloudApp = prefetchable(() => import('./cloud/PrintCloudApp'));
const BundleDetail = prefetchable(() => import('./pages/BundleDetail'));

/**
 * The one fallback every lazy route shares. It is the same markup the two
 * route guards already render while the session is loading, so a chunk arriving
 * looks exactly like a session resolving and the page never flashes a second
 * kind of "loading".
 *
 * ON THE PRODUCT ROUTE IT IS THE LOADING SCREEN OF THE PRODUCT PAGE (speed audit
 * 2026-10-16). A cold landing on /product/:slug — the page shared links open
 * — showed an empty screen under the bar of the mascot for as long as the code
 * of the page took (live: 631–1150 ms, median 855), then the loading screen
 * of Product.tsx itself: the same bar and `ProductDetailSkeleton` (already in
 * the entry).
 * The fallback now draws that screen itself, on the same ground (no
 * `bg-black` over the light of the canvas), so the code arriving changes
 * nothing on screen but the back button in the bar.
 */
const RouteFallback = ({ productHeader = false }: { productHeader?: boolean }) => {
  useCharacterBusy(true);
  // Waiting for the code of a route: when it lands, the shell reveals it in an
  // ordinary update, not React's throttled retry (src/lib/routeReveal.ts).
  React.useLayoutEffect(() => routeReveal.hold(), []);
  /**
   * AND IT TAKES THE SCREEN, not just the routed rectangle — on the waits that
   * mount it: a cold boot, a session still loading, a shell switch. An
   * in-shell navigation to a page not yet downloaded never mounts it (the
   * router keeps the old page during a pending transition), and is held by
   * `NavigationRouter` instead. During boot the character's own intro is the
   * indicator and the overlay stands down (AppBusy, `introBooting`).
   *
   * This element is `min-h-dvh` and covers the page content — but BottomNav,
   * the header and the back gesture render OUTSIDE every Suspense boundary
   * below and stayed live and tappable while a chunk downloaded. A customer
   * on a slow connection could therefore queue three navigations into a route
   * that had not arrived yet.
   *
   * `route` is the lowest-ranked reason on purpose (src/lib/busy.ts): an
   * order or a re-quote in flight keeps its own sentence, and a chunk that
   * lands inside ROUTE_BUSY_DELAY_MS paints nothing at all. This and
   * `NavigationRouter` are the only two places the reason is taken.
   */
  useBusy(true, 'route');
  if (productHeader) {
    return (
      <div className="w-full min-h-dvh text-text-secondary font-sans" aria-busy="true" aria-live="polite" data-route-fallback="product">
        <MotionCharacterRouteHeader busy />
        <div className="pb-10">
          <ProductDetailSkeleton />
        </div>
        <span className="sr-only">…</span>
      </div>
    );
  }
  // On the ground of the shell, like every page (no `bg-black` over the light of
  // the canvas): what replaces it changes nothing underneath.
  return (
    <div className="min-h-dvh" aria-busy="true" aria-live="polite">
      <span className="sr-only">…</span>
    </div>
  );
};

// -------------------------------------------------------------- prefetching


const preload = (c: unknown) => (c as { preload?: () => void }).preload?.();

/**
 * WHEN THE FIRST SCREEN IS DONE — AND NOT A MOMENT BEFORE — FETCH WHERE THE
 * CUSTOMER IS GOING NEXT.
 *
 * WHAT WAS WRONG (docs/MERCHANT_PLATFORM_V2_SURVEY.md «perf-measure»,
 * plan §B.1 #6). This used `requestIdleCallback` with a 3 s timeout and
 * fetched four routes at once. On a Slow-4G phone the timeout is what fired:
 * 57 chunks / 119.5 KB went out while the Arabic font and the hero — the LCP
 * — were still downloading, and the font's swap moved ~5 s later for it. An
 * idle callback only means the main thread is idle; the network was not.
 *
 * On Home, wait for its data, the document, fonts and visible photographs,
 * then a painted frame and an idle slot without a deadline. Save-Data and
 * slow-2G/2G skip speculation. Other routes keep intent preloading only:
 * shell readiness does not prove that a product's opening photo is painted.
 *
 * WHAT IT FETCHES THEN: the catalogue (`Products`) — where a visitor goes
 * next from the home — and the motion features (src/lib/motionFeatures.tsx),
 * so the first sheet opens with its spring. `Product`, `Cart` and `Addresses`
 * are fetched on the FIRST POINTER over a link that leads there (capture
 * phase, at `pointerdown`, before the tap completes): a chunk asked for at
 * touch-down arrives inside the tap's own latency, and a visitor who never
 * touches a product card never downloads the product page. `focusin` does
 * the same for a keyboard.
 */
function useIdlePrefetch() {
  const { pathname } = useLocation();
  const homeReady = React.useSyncExternalStore(
    homeCriticalReadyStore.subscribe,
    homeCriticalReadyStore.snapshot,
    homeCriticalReadyStore.serverSnapshot
  );
  const ready = pathname === '/' && homeReady;

  React.useEffect(() => {
    if (!ready || !allowsSpeculativeLoads()) return;
    return afterCriticalPaint(() => {
      preload(Products);
      preloadMotionFeatures();
    });
  }, [ready]);

  React.useEffect(() => {
    const onIntent = (e: Event) => {
      if (e instanceof MouseEvent && (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey)) return;
      const target = e.target as Element | null;
      const link = target?.closest?.('a[href]');
      if (!link || link.hasAttribute('download') || (link.getAttribute('target') && link.getAttribute('target') !== '_self')) return;
      const href = link.getAttribute('href') ?? '';
      // A person who is touching the page will open something soon.
      preloadMotionFeatures();
      if (/^\/product\//.test(href)) {
        preload(Product);
      }
      if (/^\/bundles\//.test(href)) {
        preload(BundleDetail);
      }
      if (/^\/products(?:[?#]|$)/.test(href)) {
        preload(Products);
      }
      if (/^\/cart(?:[?#]|$)/.test(href)) {
        // Checkout is reached from the cart, the address book from checkout.
        preload(Cart);
        preload(Addresses);
      }
      if (/^\/(?:checkout|addresses)(?:[?#]|$)/.test(href)) {
        preload(Addresses);
      }
      // Previously the detail GET waited for the Product chunk to download,
      // parse and mount. Start the one-shot read in parallel on the press;
      // the destination already consumes it with takePrimedJson. Focus warms
      // code only, so tabbing past a link cannot leave an old quoted price.
      if (e.type !== 'focusin') {
        const path = navigationDataPath(href, window.location.origin);
        if (path) primeGet(path);
      }
      // A category page's reads, on the press only: a catalogue door's own
      // prefetch (src/lib/catalog/prefetch.ts) takes them up in the same
      // event, so a second start on `click` would be a second request.
      if (e.type === 'pointerdown') navigationCategoryOpening(href, window.location.origin);
    };
    const detach = () => {
      document.removeEventListener('pointerdown', onIntent, true);
      document.removeEventListener('click', onIntent, true);
      document.removeEventListener('focusin', onIntent, true);
    };
    document.addEventListener('pointerdown', onIntent, true);
    document.addEventListener('click', onIntent, true);
    document.addEventListener('focusin', onIntent, true);
    return detach;
  }, []);
}
import { LanguageProvider, chosenLang, useLanguage } from './LanguageContext';
import { WalletProvider } from './WalletContext';
import { CurrencyProvider } from './CurrencyContext';
import { AuthProvider, useAuth } from './AuthContext';
import { Navigate } from 'react-router-dom';
import Header from './components/Header';
import BottomNav, { isBottomNavHidden } from './components/BottomNav';
import { useBottomNavSuppressed } from './lib/bottomNavSuppress';
import Home from './pages/Home';

/**
 * THE STOREFRONT'S OWN PAGES ARE LAZY TOO — AND PREFETCHED (see `prefetchable`).
 *
 * `Product` (2,119 lines), `Cart` (1,749) and `Addresses` (575) were EAGER
 * imports, so the product page, the cart and the address book were downloaded,
 * parsed and executed by every visitor who opened the home page and never went
 * near any of them. Together with the account surfaces below that is the bulk
 * of a 942 KB entry chunk, on a store whose customers arrive on 3G.
 *
 * LAZY ALONE WOULD BE A TRADE, NOT A WIN: it moves the cost from "everyone,
 * up front" to "you, at the moment you tap", which on a slow connection is the
 * worse half of the deal — a spinner between the product card and the product.
 * So each of these is `prefetchable`: the chunk is fetched during the browser's
 * IDLE time after the first screen has painted, long before the tap. By the
 * time a finger moves, the code is already in the HTTP cache and the navigation
 * is a synchronous render.
 *
 * `Home` stays eager. It IS the first paint; deferring it would only add a
 * round trip to the one route that can never benefit from one.
 */
const Products = prefetchable(() => import('./pages/Products'));
const Product = prefetchable(() => import('./pages/Product'));
const Cart = prefetchable(() => import('./pages/Cart'));
const Addresses = prefetchable(() => import('./pages/Addresses'));
const Auth = prefetchable(() => import('./pages/Auth'));

/**
 * The account and community surfaces. None of them is on the path from
 * arriving to buying, so none of them is prefetched either — they arrive when
 * their route does.
 */
const Profile = React.lazy(() => import('./pages/Profile'));
// Levo Community's projects and creators (docs/COMMUNITY_ECOSYSTEM.md Phase 1).
const CommunityProjects = React.lazy(() => import('./pages/community/Projects'));
const CommunityProject = React.lazy(() => import('./pages/community/Project'));
const CommunityProjectComposer = React.lazy(() => import('./pages/community/ProjectComposer'));
const CommunityCreator = React.lazy(() => import('./pages/community/Creator'));
const CommunitySaved = React.lazy(() => import('./pages/community/Saved'));
// A print request's own page (Phase 5, §9.5): /requests/:id. The old
// /requests?request=<id> address is redirected there by pages/Requests.tsx.
const CommunityRequest = React.lazy(() => import('./pages/community/Request'));
// The new community addresses (community UI plan B4). The section pages
// «أتابعهم», «المتاجر» and «الصنّاع» (§3) are reached through the community home
// chunk, and the request editor at /requests/new, /requests/new/:id and
// /requests/:id/edit (§4; the old `?view=new` doors forward there) through the
// board chunk: each door loads its page lazily, and the entry names no new
// chunk (pages/community/Sections.tsx says why).
const CommunitySections = React.lazy(() => import('./pages/Community').then((m) => ({ default: m.CommunitySections })));
const RequestEditor = React.lazy(() => import('./pages/Requests').then((m) => ({ default: m.RequestEditor })));
const Orders = React.lazy(() => import('./pages/Orders'));
const OrderDetail = React.lazy(() => import('./pages/OrderDetail'));
const Community = prefetchable(() => import('./pages/Community'));
const CommunityStorePage = React.lazy(() => import('./pages/CommunityStorePage'));
const FollowedStores = React.lazy(() => import('./pages/FollowedStores'));
const SavedProducts = React.lazy(() => import('./pages/SavedProducts'));
const StockAlerts = React.lazy(() => import('./pages/StockAlerts'));
const EditProfile = React.lazy(() => import('./pages/EditProfile'));
const Settings = React.lazy(() => import('./pages/Settings'));
const Subscription = prefetchable(() => import('./pages/Subscription'));
const Welcome = React.lazy(() => import('./pages/Welcome'));
/**
 * THE FIRST-RUN SHEETS AND THE VERIFY BANNER ARE FOR A SIGNED-IN PERSON, so
 * they are lazy chunks mounted once the session has resolved to one (plan
 * §B.1 #6: the two sheets and the onboarding strings were 15 KB of source in
 * every guest's first paint). Each gate renders exactly what the component
 * itself would have rendered before that moment — nothing — and the order
 * «complete your profile», then «choose the appearance» is unchanged
 * (src/lib/firstRun.ts; tests/firstRun.test.ts pins the two tags in order).
 */
const CompleteProfileSheetLazy = React.lazy(() => import('./components/profile/CompleteProfileSheet'));
const ThemeIntroSheetLazy = React.lazy(() => import('./components/profile/ThemeIntroSheet'));

function CompleteProfileSheet() {
  const { user } = useAuth();
  if (!user) return null;
  return (
    <Suspense fallback={null}>
      <CompleteProfileSheetLazy />
    </Suspense>
  );
}

function ThemeIntroSheet() {
  const { user } = useAuth();
  if (!user) return null;
  return (
    <Suspense fallback={null}>
      <ThemeIntroSheetLazy />
    </Suspense>
  );
}
/**
 * THE GAMES SURFACE IS ITS OWN CHUNK. The Printer Farm (its isometric room,
 * sheets and trilingual strings) is reached from /games, not from browsing
 * the store, so none of it belongs in the first byte of the storefront. The
 * hub, the leaderboards and the two small game pages share that chunk's
 * strings, so they load lazily too; FarmSkeleton is the eager, tiny fallback
 * that keeps the layout from jumping while the chunk arrives.
 */
const Games = prefetchable(() => import('./pages/Games'));
const Leaderboards = React.lazy(() => import('./pages/Leaderboards'));
const PrinterFarm = React.lazy(() => import('./pages/farm/PrinterFarm'));
const GameProfile = React.lazy(() => import('./pages/games/GameProfile'));
const GameRedeem = React.lazy(() => import('./pages/games/GameRedeem'));
import FarmSkeleton, { GamesPageSkeleton } from './pages/farm/FarmSkeleton';
/**
 * THE GAME IS SHELVED — «قريبا — تحت التطوير» (worker/routes/farm.ts). The
 * gate asks GET /api/farm/status and replaces a customer onto /games, where
 * the hub says why, instead of rendering a page whose every call the server
 * refuses. Eager on purpose and text-free: it wraps the lazy routes from
 * outside, so it must not drag the game's chunk into the first bundle.
 */
import { FarmGate } from './pages/farm/shelved';
// The community's maintenance gate. Eagerly imported for the same reason
// FarmGate is: it wraps lazy routes, so it must exist before they load.
import { CommunityGate } from './pages/community/access';
// The viewer's own social graph (follows, blocks, mutes), fetched once per
// session the first time a community card asks for it. Tiny on purpose: it
// rides in the entry chunk with the customer shell.
import { SocialProvider } from './components/community/social/SocialContext';
/**
 * THE BROWSE-MISSION CLOCK, FOR A SIGNED-IN ACCOUNT ONLY, AS A LAZY CHUNK.
 *
 * It draws nothing unless a signed-in customer has a browse mission running
 * (src/components/BrowseMissionTimer.tsx returns null for everyone else), yet
 * it rode in every visitor's entry chunk — and the first paint plus the store
 * pages sit at their byte cap (tests/bundleBudget.test.ts, 233 KB). The door
 * stays here; the clock arrives once an account is signed in. A chunk that does
 * not arrive draws nothing, which is what the clock draws until a mission starts.
 */
const BrowseMissionClock = React.lazy(() =>
  import('./components/BrowseMissionTimer').catch(() => ({ default: () => null }))
);
function BrowseMissionTimer() {
  const { isAuthenticated } = useAuth();
  return isAuthenticated ? (
    <Suspense fallback={null}>
      <BrowseMissionClock />
    </Suspense>
  ) : null;
}
// The compare tray's door: renders and downloads nothing until the tray
// holds a product (src/components/compare/CompareTrayGate.tsx).
import CompareTrayGate from './components/compare/CompareTrayGate';
// The customer shell's Toaster, downloaded the first time a toast is raised
// (src/components/ui/ToasterGate.tsx); /admin and /merchant mount their own.
import ToasterGate from './components/ui/ToasterGate';
import { StoreDockSpacer, storeDockRoute } from './components/storeDock/route';
// The store's bottom dock (bubble + report): a chunk of its own, only on a store's address.
const StoreDock = React.lazy(() => import('./components/storeDock/StoreDock'));
const Policies = prefetchable(() => import('./pages/Policies'));
const Support = prefetchable(() => import('./pages/Support'));
/**
 * THE COMPARISON IS LAZY, and not optionally so.
 *
 * `/compare` is reached from a button on a product page and from the assistant
 * — never from the home page, and never on the path from arriving to buying.
 * It carries its own six components, its own trilingual dictionary and the
 * whole spec-table machinery, all for the minority of visitors who ever open
 * it. Eager here would mean every first visit downloads a comparison nobody
 * asked for; `tests/bundleBudget.test.ts` measures exactly that closure.
 */
const Compare = prefetchable(() => import('./pages/Compare'));
// «مرشد الطابعات» (catalog discovery S6b): a focused full-screen flow, its own chunk.
const PrinterFinder = prefetchable(() => import('./pages/PrinterFinder'));
/**
 * CATALOG DISCOVERY (docs/ux/CATALOG_DISCOVERY.md §2): the explorer, a
 * department's page and a section's listing. Each is its own lazy chunk;
 * banners, shelves and «عرض الكل» links prefetch the next one on
 * pointerdown (src/lib/catalog/prefetch.ts).
 */
const CategoriesExplorer = prefetchable(() => import('./pages/CategoriesExplorer'));
const CategoryPage = prefetchable(() => import('./pages/CategoryPage'));
const CategoryListing = prefetchable(() => import('./pages/CategoryListing'));
/**
 * THE TWO SERVICES THE HOME RAIL NAMES AND THE ROUTER DID NOT SERVE.
 *
 * «طابعات مستعملة» and «استبدل القديمة بجديدة» are cards on the services rail
 * (src/components/home/ServicesGrid.tsx) and rows in the owner's icon list
 * (worker/lib/siteMedia.ts). A card is a promise; without these two routes the
 * promise resolved to the `*` fallback — a bare English placeholder panel (now the NotFound page)
 * at the bottom of this table, with no header, no back button and nothing in
 * the customer's own language. tests/serviceSlots.test.ts now fails the build
 * if any service slot names a path this table does not serve, so the rail and
 * the router cannot drift apart again.
 *
 * Lazy, like every other off-the-buying-path page here: both are reached from
 * a card the visitor has to swipe to and tap, never from the first paint, so
 * neither belongs in the bundle everyone downloads.
 */
const UsedPrinters = prefetchable(() => import('./pages/UsedPrinters'));
const TradeIn = prefetchable(() => import('./pages/TradeIn'));
/**
 * «العروض» (DECISIONS row 294): every product on sale right now, by occasion — the home rail's «العروض»
 * chip («عرض الكل»), an owner's banner and, later, the support chat land here. Public, lazy like the
 * shelves around it.
 */
const Offers = prefetchable(() => import('./pages/Offers'));
const MyGifts = React.lazy(() => import('./components/reviews/MyGifts'));
const EmailVerifyBannerLazy = React.lazy(() => import('./components/auth/EmailVerifyBanner'));

/** True when the address carries a confirmation token (`?verify_email=`), which the banner acts on even before the session is known. */
function hasVerifyEmailToken(): boolean {
  try {
    return typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('verify_email');
  } catch {
    return false;
  }
}

/** The banner (lazy, see the first-run sheets above): for a resolved, signed-in session, or a confirmation link. */
function EmailVerifyBanner() {
  const { isLoaded, isAuthenticated } = useAuth();
  const [token] = React.useState(hasVerifyEmailToken);
  if (!token && !(isLoaded && isAuthenticated)) return null;
  return (
    <Suspense fallback={null}>
      <EmailVerifyBannerLazy />
    </Suspense>
  );
}
/**
 * THE MASCOT PAINTS AN OVERLAY, NOT THE PAGE — so it must not be in the way of
 * the page.
 *
 * `AppIntro` and its character engine were ~31.7 KB of minified code inside
 * the entry chunk (expressions, face, travel, body, interest, anchors), all
 * downloaded, parsed and compiled before `#root` could paint — for something
 * that renders ON TOP of the shop once the shop is ready.
 *
 * Deferring it is safe in a way that deferring a route is not: nothing on the
 * page waits for it, and it covers nothing when it arrives — its intro is one
 * turn of the character over a page that is already painted, never a veil in
 * front of it (AppIntro, BOOT_PIN_MAX_MS). `Suspense fallback={null}` is the
 * honest fallback: the mascot's absence for a few hundred milliseconds costs
 * the shop nothing.
 *
 * Measured by rebuilding with only this line changed: the entry drops a
 * further 11.5 KB gzipped.
 *
 * The ChunkBoundary above covers it: if this chunk never arrives the shop is
 * unaffected, because nothing below the mascot depends on it.
 */
const AppIntro = React.lazy(() => import('./components/bloub/AppIntro'));
import { MotionCharacterFallbackHeader, MotionCharacterRouteHeader, useCharacterBusy } from './components/bloub/MotionCharacterAnchor';
import { homeCriticalReadyStore } from './lib/appBootstrap';
import { preloadMotionFeatures } from './lib/motionFeaturesPrefetch';
import { useBusy } from './lib/busy';

/**
 * THE CODE OF THE OPENING PAGE IS ASKED FOR WITH THE ENTRY (speed audit 2026-10-16).
 * The document already modulepreloads it on the pages the Worker rewrites
 * (a product, the catalogue, the pages of a store), so the bytes are on their way;
 * asking for the module here, at module evaluation, lets it be evaluated
 * while the shell is still mounting — and once it is in memory the route
 * renders in the first pass of the shell (`prefetchable`), with no fallback.
 * Only the public pages a document lands on; a guarded page waits for its
 * guard as before.
 */
export function openingRouteModule(pathname: string, host: 'main' | 'store' | null): unknown {
  const path = pathname.toLowerCase();
  if (host === 'store') {
    if (/^\/p\/[^/]+\/?$/.test(path)) return StorefrontProduct;
    return /^\/(?:|products|about|reviews)\/?$/.test(path) ? Storefront : null;
  }
  if (host !== 'main') return null;
  if (/^\/product\/[^/]+\/?$/.test(path)) return Product;
  if (/^\/products\/?$/.test(path)) return Products;
  if (/^\/bundles\/[^/]+\/?$/.test(path)) return BundleDetail;
  if (/^\/categories\/?$/.test(path)) return CategoriesExplorer;
  if (/^\/categories\/[^/]+\/?$/.test(path)) return CategoryPage;
  if (/^\/categories\/[^/]+\/[^/]+\/?$/.test(path)) return CategoryListing;
  // The other public pages a visitor lands on (PageSpeed round 2026-12-13): the
  // document names their code too (worker/lib/socialPreview.ts PUBLIC_PAGE_OPENINGS).
  return PUBLIC_OPENING_ROUTES[path.replace(/\/+$/, '')] ?? null;
}

/**
 * THE PUBLIC PAGES' MODULES BY PATH — the same paths as the Worker's
 * PUBLIC_PAGE_OPENINGS (tests/mainOpeningDocuments.test.ts holds the two equal).
 * Each is `prefetchable`, not a bare `React.lazy`: a lazy route that arrives
 * while its fallback is on screen is revealed in React's throttled retry lane,
 * up to 300 ms later (src/lib/routeReveal.ts); a prefetchable one renders in
 * the shell's first pass once its module is in memory.
 */
/**
 * AN OPENING PUBLIC PAGE'S FIRST FRAME IS THE PAGE — NOT THE SHELL WITHOUT IT.
 *
 * The full-screen layout draws `MotionCharacterFallbackHeader` (a 60-72 px
 * strip) for any route that has no character anchor of its own, and a route
 * still loading has none. On /rewards and /support the opening module landed
 * ~25 ms after that layout first painted: the strip appeared, the page mounted
 * with its own anchor, the strip unmounted and the whole page jumped up —
 * CLS 0.077 on every visit (PageSpeed round 2026-12-13). While the OPENING
 * page's code is on its way (asked for at module evaluation, below), the
 * shell shows its plain blank fallback instead, so the strip and the page
 * arrive in one frame. Only while that load is pending (a failure stops the
 * wait at once) and never past 1.5 s (OPENING_WAIT_MAX_MS). No path check: nothing
 * can be tapped before the first frame, so the route on screen meanwhile is
 * the opening one (and the entry's byte budget is 145 B from its cap).
 *
 * The same holds in the ordinary layout: the header and the bottom bar used
 * to paint first and the page ~50 ms later, so Lighthouse's first paint held
 * none of the page and its simulated LCP counted every script on the way
 * (3.5-5 s on a phone); painted with the page, LCP is the first paint where
 * the largest text is the page's own (/support, /printer-finder: 0.6 s).
 */
/** The opening module's `loading` (src/lib/routeReveal.ts `prefetchable`). */
let openingWait: (() => boolean) | null = null;
export function openingModuleLoading(): boolean {
  return openingWait?.() === true;
}

const PUBLIC_OPENING_ROUTES: Readonly<Record<string, unknown>> = {
  '/offers': Offers,
  '/bundles': Bundles,
  '/compare': Compare,
  '/tools': Tools,
  '/used-printers': UsedPrinters,
  '/trade-in': TradeIn,
  '/policies': Policies,
  '/printer-finder': PrinterFinder,
  '/subscription': Subscription,
  '/support': Support,
  '/rewards': RewardsArea,
  '/games': Games,
  '/chats': Chats,
  '/auth': Auth,
};

if (typeof window !== 'undefined') {
  try {
    const inline = readInlineJson<{ kind?: unknown }>(INLINE_RESOLVE_ID);
    const canonical = ['levonis-iq.com', 'www.levonis-iq.com'].includes(window.location.hostname);
    const host = inline?.kind === 'merchant' ? 'store' : inline?.kind === 'main' || (!inline && canonical) ? 'main' : null;
    const opening = openingRouteModule(window.location.pathname, host);
    preload(opening);
    // Only the public pages of PUBLIC_OPENING_ROUTES: a product or a category
    // page keeps its own early skeleton (its photograph is preloaded anyway).
    if (opening && Object.values(PUBLIC_OPENING_ROUTES).includes(opening)) {
      openingWait = (opening as { loading: () => boolean }).loading;
      // A load that hangs must not hold the screen: after this the shell
      // renders as before, its fallback header included.
      setTimeout(() => {
        openingWait = null;
        routeReveal.settled();
      }, 1500); // OPENING_WAIT_MAX_MS
    }
  } catch {
    // Nothing here may break a page load.
  }
}

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, isLoaded } = useAuth();
  const location = useLocation();
  if (!isLoaded) return <RouteFallback />;
  // Carry the intended destination so Auth can return the user after login.
  // Auth.tsx sanitizes it via sanitizeNextPath (same-origin relative only).
  if (!isAuthenticated) return <Navigate to="/auth" replace state={{ from: location.pathname + location.search }} />;
  return <>{children}</>;
}

// UX-level gate only — every admin API call is separately authorized on the
// server, so hiding the route is presentation, not the security boundary.
function AdminRoute({ children }: { children: React.ReactNode }) {
  const { user, isAuthenticated, isLoaded } = useAuth();
  const location = useLocation();
  if (!isLoaded) return <RouteFallback />;
  if (!isAuthenticated) return <Navigate to="/auth" replace state={{ from: location.pathname + location.search }} />;
  if (!user?.isAdmin) return <Navigate to="/" />;
  return <>{children}</>;
}

/**
 * A SHOP NEVER SIGNS ANYONE IN ON ITS OWN HOST (sign-in fix, 2026-10-18).
 *
 * Google accepts only the apex as an origin, so a sign-in begun on
 * `<slug>.levonis-iq.com` ended in `origin_mismatch`. Every way into /auth on a
 * shop — ProtectedRoute and AdminRoute, the storefront's own sign-in links,
 * checkout — lands on this one route, which hands the visitor to the apex's
 * /auth with where they were going (`next`, sanitized) and which shop to come
 * back to (`store`, the slug the SERVER resolved for this host). After sign-in
 * the apex sends them back (src/pages/Auth.tsx `finishAuth`,
 * src/components/auth/storeReturn.ts `storeReturnUrl`), already signed in: the
 * session cookie is scoped to the parent domain.
 *
 * With no root domain configured (`mainSite` empty), or on a local run, there
 * is no apex to go to, and the ordinary page is shown — without Google, which
 * the server and Auth.tsx both withhold on a shop.
 */
function StoreHostAuthHandoff() {
  const { store, mainSite } = useStore();
  const { lang } = useLanguage();
  const location = useLocation();
  const slug = store?.slug ?? '';
  const from = (location.state as { from?: unknown } | null)?.from;
  const target = React.useMemo(() => {
    // `mainSite` is always https and portless, which a local run
    // (levonis.test:8787, docs/SUBDOMAIN_ARCHITECTURE.md) is not: stay here.
    if (!mainSite || isLocalHost(window.location.hostname)) return null;
    // The language is this origin's storage; the apex has its own. A chosen
    // one is carried, so the sign-in page, the code e-mail and a new account
    // are in the reader's language (src/LanguageContext.tsx `authLinkLang`).
    return storeHandoffUrl(mainSite, location.search, from, slug, chosenLang());
    // `lang` is a dependency only to re-read the stored choice after a switch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mainSite, slug, from, location.search, lang]);
  React.useEffect(() => {
    if (target) window.location.replace(target);
  }, [target]);
  if (!target) return <Auth />;
  return <RouteFallback />;
}

/**
 * When the hostname IS a store, the whole application is that store.
 *
 * This branch sits above every other route on purpose. A merchant subdomain
 * must not render the main site's header, bottom nav or homepage with a shop
 * embedded in it — the browser stays on ali3d.levonis-iq.com and what it
 * shows is that shop (§6, §10). The shared cookie means the visitor is
 * already signed in; nothing here re-authenticates.
 */
function StorefrontApp() {
  const { store } = useStore();
  const { pathname } = useLocation();
  // No bloub on a store's address (owner, 2026-11-18): the character layer is
  // not mounted here (AppBootstrapLayer) and there is no top strip. The shop's
  // pages wear the bottom dock — a cart icon that slides up this store's cart;
  // a product page draws its own, with «أضف إلى السلة» joined to the icon.
  const dock = !!store && storeDockRoute(pathname);
  return (
    <div id="store-host-scroll" className="h-[100dvh] flex flex-col bg-black text-white font-sans overflow-y-auto">
      {/* iOS reads `apple-touch-icon` and `<title>` out of the live document
          instead of the per-host manifest, and index.html is one shared file —
          so without this a merchant's shop installed on an iPhone as "LEVONIS"
          with the platform mark. It draws nothing and undoes itself on the way
          out; the whole argument is in the component. */}
      <HostAppleIdentity />
      
      <ChunkBoundary>
      <Suspense fallback={<RouteFallback />}>
      <Routes>
        <Route path="/" element={<Storefront store={store} />} />
        <Route path="/products" element={<Storefront store={store} />} />
        <Route path="/about" element={<Storefront store={store} />} />
        <Route path="/reviews" element={<Storefront store={store} />} />
        <Route path="/p/:productSlug" element={<StorefrontProduct />} />
        <Route path="/policy" element={<Policies />} />
          <Route path="/policies" element={<Policies />} />
        <Route path="/policies/:key" element={<Policies />} />
        {/* Account, cart and checkout are the PLATFORM's, reached from the
            shop. They are deliberately not re-implemented per store: one
            cart, one checkout, one order history (§94). */}
        <Route path="/cart" element={<ProtectedRoute><Cart /></ProtectedRoute>} />
        <Route path="/checkout" element={<ProtectedRoute><Checkout /></ProtectedRoute>} />
        <Route path="/store-checkout" element={<ProtectedRoute><StoreCheckout /></ProtectedRoute>} />
        <Route path="/orders" element={<ProtectedRoute><Orders /></ProtectedRoute>} />
        <Route path="/orders/:id" element={<ProtectedRoute><OrderDetail /></ProtectedRoute>} />
        {/* «View in 3D» from an order's files (OrderFiles) or a product's
            files (ProductFiles) navigates to `/model-viewer/<token>` on the
            host it is on. Without this route a store host fell through to
            the splat below and showed the shop again — or «store
            unavailable» on a hidden store, where the order is still the
            buyer's to finish — and the minted token was wasted. Same page,
            same token gate as the platform's route: no session check here
            (see the platform route's note). */}
        <Route path="/model-viewer/:token" element={<ModelViewer />} />
        {/* Sign-in happens on the apex, the one origin Google accepts. */}
        <Route path="/auth" element={<StoreHostAuthHandoff />} />
        {/* The merchant workspace on the store's own host: the same tree as
            `/merchant/*` on the platform (a notification's `/merchant/orders/<id>`
            opens here as `/admin/orders/<id>`). ONE splat route — it matches
            `/admin` itself too — so moving between screens never remounts the
            workspace (W3-A). */}
        <Route path="/admin/*" element={<ProtectedRoute><MerchantDashboardPage /></ProtectedRoute>} />
        <Route path="*" element={<Storefront store={store} />} />
      </Routes>
      </Suspense>
      </ChunkBoundary>
      {dock && (
        <>
          <StoreDockSpacer />
          <Suspense fallback={null}>
            <StoreDock storeId={store.id} />
          </Suspense>
        </>
      )}
      {/* The report sheet's «تم الإرسال» needs a toast host on a store's address too. */}
      <ToasterGate aboveNav={dock} />
    </div>
  );
}

/**
 * Readiness belongs to the app shell, not to a timer. On Home we wait for its
 * critical request to settle (success or an actionable error); elsewhere the
 * authenticated shell and hostname resolution are the critical work. This
 * component is a sibling of AppContent so the SAME intro node survives the
 * unresolved-host fallback becoming the real application.
 *
 * Two flags, because they mean different things to the character: `ready` is
 * shown by its FACE (it docks with a loading face while Home's data is still
 * coming), and `shellReady` — the host and the session, never the data —
 * decides WHERE it docks, so only that may keep it at the centre after its
 * intro (AppIntro, BOOT_SHELL_MAX_MS).
 */
function AppBootstrapLayer() {
  const location = useLocation();
  const { isLoaded } = useAuth();
  const { store, resolved, unknownStore, unavailableStore, system } = useStore();
  const homeReady = React.useSyncExternalStore(
    homeCriticalReadyStore.subscribe,
    homeCriticalReadyStore.snapshot,
    homeCriticalReadyStore.serverSnapshot
  );
  const mainHomeNeedsData = !store && !unknownStore && !unavailableStore && location.pathname === '/';
  // Print Cloud is a work tool with its own header and no dock for the
  // character, as the admin console and the merchant workspace are.
  if (system === 'cloud') return null;
  // A STORE'S OWN ADDRESS HAS NO CHARACTER (owner, 2026-11-18: «remove the
  // bubble from the store»). The shop is the merchant's, not Levonis's: its
  // bottom dock is a cart icon. Unmounted once the host resolves to a store.
  if (store || unknownStore || unavailableStore) return null;

  /**
   * ITS OWN BOUNDARY, BECAUSE IT IS A SIBLING OF THE ROUTES AND NOT A CHILD.
   *
   * `AppBootstrapLayer` sits OUTSIDE both route trees on purpose (see the note
   * above — the same intro node has to survive the unresolved-host fallback
   * becoming the real application), so neither of their ChunkBoundaries is
   * above it. Without this one, a mascot chunk that failed to download would
   * throw with no boundary in its path and unmount the entire shop — the exact
   * white page the boundary exists to prevent, reached through the one
   * component whose absence should cost nothing.
   */
  return (
    <ChunkBoundary>
      <Suspense fallback={null}>
        <AppIntro ready={resolved && isLoaded && (!mainHomeNeedsData || homeReady)} shellReady={resolved && isLoaded} />
      </Suspense>
    </ChunkBoundary>
  );
}

function AppContent() {
  const location = useLocation();
  // React owns the visible page after mount. Never leave a previous route's offer in the head.
  const initialRoute = React.useRef(location.pathname + location.search);
  React.useLayoutEffect(() => {
    if (location.pathname + location.search === initialRoute.current) return;
    initialRoute.current = location.pathname + location.search;
    if (!document.querySelector('[data-discovery]')) return;
    document.querySelectorAll('[data-discovery]').forEach(el => el.remove());
    document.querySelectorAll('meta[property^="og:"],meta[name^="twitter:"],meta[name="description"]').forEach(el => el.remove());
    document.title = 'LEVONIS';
  }, [location.pathname, location.search]);

  /**
   * A NEW PAGE STARTS AT ITS TOP. A PAGE YOU CAME BACK TO STARTS WHERE YOU
   * LEFT IT.
   *
   * The app scrolls inside `#main-scroll-container`, not the window, and
   * nothing in the app ever reset it — so a route change kept the previous
   * page's scroll offset. Tapping the cart from halfway down a long product
   * landed on a cart that was already scrolled to its own bottom, which on a
   * page showing three skeleton rows meant landing on empty black with the
   * loading state above the fold. That is what "the loading indicator appears
   * at the very bottom" was. The one `window.scrollTo` in the codebase
   * (Policies.tsx) targets the window and has always been a no-op here.
   *
   * THE SECOND HALF OF «الرجوع للوراء». Resetting to the top on EVERY
   * navigation included `back`, so returning to the shelf you were reading put
   * you at the start of it — the other half of what reads as "the page loaded
   * again", next to the skeleton that src/lib/pageCache.ts removes. The
   * distinction is the navigation TYPE, which the router already knows: POP is
   * back or forward and wants the offset that entry had; PUSH and REPLACE are
   * a new page and want its top.
   *
   * KEYED ON `location.key`, NOT ON THE PATH. Two visits to the same list at
   * different depths are two history entries and must not share an offset, and
   * the key is what the router hands out per entry. The map is capped because
   * a long session is an unbounded number of entries.
   *
   * A hash link is the one navigation that legitimately wants an offset of its
   * own, so it is left alone.
   */
  const offsetsRef = React.useRef(new Map<string, number>());
  const navigationType = useNavigationType();
  React.useEffect(() => {
    if (location.hash) return;
    const el = document.getElementById('main-scroll-container');
    if (!el) return;
    const key = location.key;
    const target = navigationType === 'POP' ? offsetsRef.current.get(key) ?? 0 : 0;

    // TWICE, ONE FRAME APART. The restore runs after this route's first commit,
    // and on a page whose rows are still arriving the container may not yet be
    // tall enough to hold the offset — the browser clamps it and the customer
    // lands at the top anyway. One re-apply after layout covers the pages that
    // grow by a row or two; nothing loops, so a page that never gets that tall
    // simply stays where it is.
    el.scrollTo({ top: target });
    const frame = requestAnimationFrame(() => el.scrollTo({ top: target }));

    const onScroll = () => {
      const offsets = offsetsRef.current;
      offsets.set(key, el.scrollTop);
      if (offsets.size > 40) {
        // Insertion order is oldest first, so the first key is the entry the
        // customer is least likely to walk back to.
        const oldest = offsets.keys().next().value;
        if (oldest !== undefined) offsets.delete(oldest);
      }
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener('scroll', onScroll);
    };
  }, [location.key, location.hash, navigationType]);

  const { store, resolved, unknownStore, unavailableStore, system } = useStore();
  const navSuppressed = useBottomNavSuppressed();
  // The code of a route landing while its fallback is on screen re-renders the
  // shell here, in an ordinary update React does not throttle (src/lib/routeReveal.ts).
  React.useSyncExternalStore(routeReveal.subscribe, routeReveal.snapshot, routeReveal.snapshot);
  // Fetch the catalogue, the product page, the cart and the address book once
  // the browser is idle, so a tap on a product card renders synchronously.
  useIdlePrefetch();

  // Hold the first paint until the host question is answered. It is a single
  // request and it decides which application this is — rendering the main
  // site first and swapping to a storefront would flash the wrong brand at
  // someone who opened a merchant's link. On the documents the Worker
  // rewrites (a store's home, a product page) the answer is already in the
  // document and `resolved` is true on the first render — no fallback frame
  // at all; elsewhere the request left at module evaluation
  // (src/lib/bootFetch.ts), so this frame lasts one round trip, not a parse
  // plus a mount plus a round trip.
  if (!resolved) return <RouteFallback />;
  if (store || unknownStore || unavailableStore) return <StorefrontApp />;
  // cloud.<root> is Levonis Print Cloud and nothing of the main site: decided
  // before the main chrome renders, like the store branch above.
  if (system === 'cloud') return <ChunkBoundary><Suspense fallback={<RouteFallback />}><PrintCloudApp /></Suspense></ChunkBoundary>;
  // Lower-cased on BOTH sides: react-router matches a path case-insensitively,
  // so /Points reaches the router while a case-sensitive test here would send
  // it to the other <Routes> block and render a different tree for the same
  // page. Comparing the way the router does keeps the two in step.
  // The opening public page's first frame is the page (see openingModuleLoading).
  if (openingModuleLoading()) return <RouteFallback />;
  const pathForShell = location.pathname.toLowerCase();
  // `/merchant` is the merchant workspace (W3-A): its own full-screen frame, out
  // of the customer shell. `/merchant/start` — onboarding — stays where it was.
  const isMerchantStart = pathForShell === '/merchant/start' || pathForShell.startsWith('/merchant/start/');
  // The admin console and the merchant workspace mount their own Toaster.
  const shellHasToaster =
    pathForShell === '/admin' || pathForShell.startsWith('/admin/') ||
    ((pathForShell === '/merchant' || pathForShell.startsWith('/merchant/')) && !isMerchantStart);
  const isFullScreenRoute = ['/admin', '/invest', '/admin/invest', '/auth', '/points', '/rewards', '/settings', '/addresses', '/checkout', '/store-checkout', '/games', '/leaderboards', '/support', '/chat', '/model-viewer', '/merchant', '/printer-finder'].some(p => pathForShell === p || pathForShell.startsWith(p + '/')) && !isMerchantStart;

  if (isFullScreenRoute) {
    return (
      <div className="h-[100dvh] min-h-0 flex flex-col font-sans overflow-hidden lv-canvas text-text-primary">
        <MotionCharacterFallbackHeader />
        <main className="flex-1 flex overflow-hidden">
          {/* The same boundary as the storefront and main trees: a route chunk
              that cannot be fetched shows the trilingual card with «reload»
              instead of unmounting the root to a blank screen (P2 review). */}
          <ChunkBoundary>
          <Suspense fallback={<RouteFallback />}>
          <Routes>
            <Route path="/admin" element={<AdminRoute><Admin /></AdminRoute>} />
            <Route path="/admin/creative-studio" element={<AdminRoute><CreativeStudio /></AdminRoute>} />
          <Route path="/invest" element={<ProtectedRoute><LegacyInvestmentRedirect /></ProtectedRoute>} />
          <Route path="/earnings" element={<ProtectedRoute><Earnings /></ProtectedRoute>} />
          <Route path="/admin/invest" element={<ProtectedRoute><LegacyInvestmentRedirect admin /></ProtectedRoute>} />

            <Route path="/auth" element={<Auth />} />
            {/* OPEN TO GUESTS. The points page is how someone finds out the
                programme exists; it skips its own fetch and shows a sign-in
                panel when there is nobody to fetch for. It is declared here
                only: /points is a full-screen route, so the main block below
                never sees it. Its old #coupons, #shop, #rate and #competitions
                addresses forward to the rewards area. */}
            <Route path="/points" element={<Rewards />} />
            {/* «المكافآت», THE REWARDS AREA (DECISIONS row 290), OPEN TO
                GUESTS: each page shows its own sign-in state. All seven render
                the same element, so React Router keeps ONE RewardsArea across
                them — its reads, its pages and its scroll memory survive moving
                between sections. The splat is the area's own NotFound. */}
            <Route path="/rewards" element={<RewardsArea />} />
            <Route path="/rewards/coupons" element={<RewardsArea />} />
            <Route path="/rewards/shop" element={<RewardsArea />} />
            <Route path="/rewards/rate" element={<RewardsArea />} />
            <Route path="/rewards/competitions" element={<RewardsArea />} />
            <Route path="/rewards/competitions/:id" element={<RewardsArea />} />
            <Route path="/rewards/*" element={<RewardsArea />} />
            <Route path="/settings" element={<ProtectedRoute><Settings /></ProtectedRoute>} />
            <Route path="/addresses" element={<ProtectedRoute><Addresses /></ProtectedRoute>} />
            <Route path="/checkout" element={<ProtectedRoute><Checkout /></ProtectedRoute>} />
            <Route path="/store-checkout" element={<ProtectedRoute><StoreCheckout /></ProtectedRoute>} />
            {/* OPEN TO GUESTS, AND THE ONE GAMES PAGE THAT STAYS OPEN. The
                hub shows a guest an honest sign-in panel and fetches nothing
                for them. While the farm is shelved it is also where every
                other games route lands: the hub keeps LISTING the game with
                the «قريبا — تحت التطوير» notice, so a redirect here explains
                itself instead of dead-ending. It is never wrapped in FarmGate —
                that would be a loop, and the notice would have nowhere to live.
                The farm itself is a member page: every /api/farm call is
                requireAuth behind the shelving guard. */}
            <Route
              path="/games"
              element={
                <Suspense fallback={<GamesPageSkeleton />}>
                  <Games />
                </Suspense>
              }
            />
            {/* The boards are the shelved game's own standings, so they wait
                with it: «في صفحة الألعاب» covered the page, not one card. */}
            <Route
              path="/leaderboards"
              element={
                <FarmGate fallback={<GamesPageSkeleton />}>
                  <Suspense fallback={<GamesPageSkeleton />}>
                    <Leaderboards />
                  </Suspense>
                </FarmGate>
              }
            />
            {/* THE PAGE THE OWNER ASKED NOT TO SHOW. A redirect, not an
                in-page notice: «ولا تعرض الصفحة للمستخدمين» means the page is
                not shown, and an in-page state would still be the farm page,
                with its chrome and its refused calls. `replace` leaves no
                history entry, so a stale link, a bookmark and the back button
                all end at the hub, which carries the «قريبا» card. */}
            <Route
              path="/games/printer-farm"
              element={
                <ProtectedRoute>
                  <FarmGate>
                    <Suspense fallback={<FarmSkeleton />}>
                      <PrinterFarm />
                    </Suspense>
                  </FarmGate>
                </ProtectedRoute>
              }
            />
            {/* The farm profile and the conversion rules read the same
                shelved API; they follow the game rather than showing a player
                an error box. */}
            <Route
              path="/games/profile"
              element={
                <FarmGate fallback={<GamesPageSkeleton />}>
                  <Suspense fallback={<GamesPageSkeleton />}>
                    <GameProfile />
                  </Suspense>
                </FarmGate>
              }
            />
            <Route
              path="/games/redeem"
              element={
                <FarmGate fallback={<GamesPageSkeleton />}>
                  <Suspense fallback={<GamesPageSkeleton />}>
                    <GameRedeem />
                  </Suspense>
                </FarmGate>
              }
            />
            <Route path="/support" element={<Support />} />
            {/* The finder draws its own chrome; the tray gate rides along so a
                refused compare add still gets its toast or dialog here. */}
            <Route path="/printer-finder" element={<><PrinterFinder /><CompareTrayGate /></>} />
            {/* A conversation owns the mobile viewport: its message list is
                the one scroll region and its composer stays in normal flex
                flow above the keyboard/safe area. Keeping it in the regular
                page shell used to create two scroll owners and forced a fixed
                composer to cover the last messages. */}
            <Route path="/chat/:id" element={<ProtectedRoute><Chat /></ProtectedRoute>} />
            {/* THE MERCHANT WORKSPACE (W3-A): the Command Center and every
                screen under it, one splat route so moving between screens
                never remounts the frame. The addresses are the contract's
                (packages/contracts/src/merchantRoutes.ts); the shell routes
                them (src/components/merchant/shell/routeTable.ts). */}
            <Route path="/merchant/*" element={<ProtectedRoute><MerchantDashboardPage /></ProtectedRoute>} />
            {/* PUBLIC BY DESIGN, AND THAT IS THE WHOLE POINT OF THE TOKEN.
                A print model belongs to the customer, so the preview is not
                gated on being signed in — it is gated on holding a token that
                was minted for one file, expires, is stored hashed, and
                resolves to a DERIVED mesh rather than to the uploaded file
                (worker/routes/printRequests.ts §7). Putting a session check
                here instead would break the one case the viewer exists for:
                a merchant weighing a job, or a customer showing somebody the
                part on another device. */}
            <Route
              path="/model-viewer/:token"
              element={
                <Suspense
                  fallback={
                    <div className="min-h-screen w-full flex items-center justify-center text-zinc-400 text-sm">
                      …
                    </div>
                  }
                >
                  <ModelViewer />
                </Suspense>
              }
            />
          </Routes>
          </Suspense>
          </ChunkBoundary>
        </main>
        {!shellHasToaster && <ToasterGate />}
      </div>
    );
  }

  // The scroll container reserves exactly the space the floating BottomNav
  // occupies (its bottom offset + its height + a small visual gap), instead of
  // an oversized fixed spacer. On routes where BottomNav does not render,
  // no artificial gap is reserved. Safe-area inset mirrors BottomNav's offset.
  //
  // A REAL ELEMENT, NOT PADDING. This used to be a padding-bottom on the
  // scroll container, and a scrolling FLEX container does not honour its own
  // padding-bottom at the end of the scroll — the last content ran straight
  // under the floating nav. Measured overlap was 7-35px across /profile,
  // /referrals, /wallet and the home page. A spacer is content, and content is
  // always scrolled to.
  const navHidden = isBottomNavHidden(location.pathname) || navSuppressed;
  // This main-site route owns its header while loading, ready or failed. Do
  // not briefly add a shell strip while its anchor subscription is mounting.
  const productRoute = /^\/product\/[^/]+\/?$/.test(pathForShell);
  // The community section pages and the request editor (community UI plan B4):
  // one element each answers its addresses.
  const communitySection = (
    <CommunityGate>
      <CommunitySections />
    </CommunityGate>
  );
  const requestEditor = (
    <ProtectedRoute>
      <CommunityGate closedExtra={<RunningCommunityOrders />}>
        <RequestEditor />
      </CommunityGate>
    </ProtectedRoute>
  );

  return (
    <div className="h-[100dvh] flex flex-col lv-canvas text-white font-sans overflow-hidden">
      <Header />
      {navHidden && !productRoute && <MotionCharacterFallbackHeader />}
      {/* One intentional background: the page's canvas with the clay
          workbench light (`.lv-canvas`, src/index.css), painted on this
          NON-scrolling shell. The scroller below is transparent so the light
          shows through it and never moves or repaints with the scroll. The
          old diagonal gradient into olive-green (hex 1a210e) painted an
          unintended glow near the nav and is not coming back. */}
      <main id="main-scroll-container" className="flex-1 flex flex-col overflow-y-auto">
        <EmailVerifyBanner />
        {/* The first run, each once and in this order (src/lib/firstRun.ts):
            «أكمل ملفك الشخصي» right after the account is created, then
            «اختر المظهر» once it has closed — never on the routes where an
            interruption costs the person something. */}
        <CompleteProfileSheet />
        <ThemeIntroSheet />
        {/* A failed boundary survives client navigation; Home must load a new
            document to recover, while keeping the product header in place. */}
        <ChunkBoundary renderFallback={productRoute ? (content) => <><MotionCharacterRouteHeader reloadDocument />{content}</> : undefined}>
        <Suspense fallback={<RouteFallback productHeader={productRoute} />}>
        <SocialProvider>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/admin" element={<AdminRoute><Admin /></AdminRoute>} />
          <Route path="/invest" element={<ProtectedRoute><LegacyInvestmentRedirect /></ProtectedRoute>} />
          <Route path="/earnings" element={<ProtectedRoute><Earnings /></ProtectedRoute>} />
          <Route path="/admin/invest" element={<ProtectedRoute><LegacyInvestmentRedirect admin /></ProtectedRoute>} />

          <Route path="/profile" element={<Profile />} />
            <Route path="/edit-profile" element={<ProtectedRoute><EditProfile /></ProtectedRoute>} />
          {/* OPEN TO GUESTS. What a membership costs is the first thing
              someone weighing one wants to see, and GET /api/memberships/plans
              is public. The page skips /mine when there is no user, and
              subscribing itself asks for a sign-in. */}
          <Route path="/subscription" element={<Subscription />} />
          <Route path="/wallet" element={<ProtectedRoute><Wallet /></ProtectedRoute>} />
          <Route path="/cart" element={<ProtectedRoute><Cart /></ProtectedRoute>} />
          <Route path="/auth" element={<Auth />} />
          {/* Account setup after signup. Everything on it is skippable and
              the account already works without it, so it is a normal page
              rather than a gate — it redirects home for anyone who has
              already finished or skipped it. */}
          <Route path="/welcome" element={<ProtectedRoute><Welcome /></ProtectedRoute>} />
          {/* OPEN TO GUESTS. Browsing the community needs no account at all:
              worker/routes/community.ts leaves /products, /merchants,
              /requests and /store/:id public and puts requireAuth only on the
              writes and on the personal reads. The page reads `username`
              solely as an avatar seed with a fallback, and its one write
              (POST /api/community/requests) already invites a signed-out
              visitor to sign in rather than failing.
              (It previously sat behind RequireCommunityProfile too, which
              redirected to /edit-profile whenever `username` was unset — so
              Google and Telegram accounts, which have none, could not reach
              it either.)

              IT IS NOW BEHIND CommunityGate — and the sentence above still
              holds. The gate is not a PROFILE gate: it asks the server one
              question, «is Levo Community open to me?», and a guest is as
              welcome through an open one as a signed-in customer. What it
              adds is the owner's maintenance switch and the allow-list beside
              it (worker/lib/communityGate.ts), which is enforced on the
              server; this wrapper only spares a refused visitor a page whose
              every call would answer 503. */}
          <Route path="/community" element={<CommunityGate><Community /></CommunityGate>} />
          {/* WHAT THE COMMUNITY MAKES. A project is public reading (the server
              hides drafts, private and hidden pieces itself); writing one
              needs an account. The creator page /u/:username exists only for
              an account that chose to be public. All behind the same gate:
              they are Levo Community. */}
          {/* THE SECTION PAGES (community UI plan B4): the sections menu and the
              home chips open them. Inside the gate, as every community page
              (plan R1); a guest may browse them, as the home tabs. */}
          <Route path="/community/following" element={communitySection} />
          <Route path="/community/stores" element={communitySection} />
          <Route path="/community/makers" element={communitySection} />
          <Route path="/community/projects" element={<CommunityGate><CommunityProjects /></CommunityGate>} />
          <Route path="/community/projects/new" element={<ProtectedRoute><CommunityGate><CommunityProjectComposer /></CommunityGate></ProtectedRoute>} />
          <Route path="/community/projects/:id" element={<CommunityGate><CommunityProject /></CommunityGate>} />
          <Route path="/community/projects/:id/edit" element={<ProtectedRoute><CommunityGate><CommunityProjectComposer /></CommunityGate></ProtectedRoute>} />
          <Route path="/u/:username" element={<CommunityGate><CommunityCreator /></CommunityGate>} />
          {/* The viewer's saved projects: a private list, so an account first. */}
          <Route path="/community/saved" element={<ProtectedRoute><CommunityGate><CommunitySaved /></CommunityGate></ProtectedRoute>} />
          {/* Resolves slug / store id / merchant id to the SAME storefront
              profile the subdomain serves; profile-only merchants from the
              pre-store era fall through to the legacy page inside. */}
          <Route path="/community/store/:id" element={<CommunityGate><CommunityStorePage /></CommunityGate>} />
          {/* The subdomain-free way into a shop. Kept working forever so
              existing links, shared messages and search results never break
              (§57); the storefront reports its canonical subdomain URL. */}
          <Route path="/community/store/:slug/p/:productSlug" element={<CommunityGate><StorefrontProduct /></CommunityGate>} />
          {/* The customer-request marketplace. Browsable signed out; acting
              on it needs an account, which each control handles itself.
              It IS part of Levo Community (owner, 2026-09-23: «نعم، أغلقه مع
              المجتمع»), so it is behind the same gate: the server refuses
              its board, new requests and new offers while the community is
              shut (docs/DECISIONS.md). A customer's ESCROWED orders stay
              under the card (closedExtra) so they can still confirm or
              cancel — /api/marketplace/orders is outside the wall. */}
          <Route path="/requests" element={<CommunityGate closedExtra={<RunningCommunityOrders />}><Requests /></CommunityGate>} />
          <Route path="/requests/:id" element={<CommunityGate closedExtra={<RunningCommunityOrders />}><CommunityRequest /></CommunityGate>} />
          {/* THE REQUEST EDITOR (plan B4): writing needs an account, and the
              community open to it; a refused visitor keeps the escrowed orders
              below the card, as on the board. «new» outranks «:id». */}
          <Route path="/requests/new/:id?" element={requestEditor} />
          <Route path="/requests/:id/edit" element={requestEditor} />
          <Route path="/merchant/start" element={<ProtectedRoute><MerchantStart /></ProtectedRoute>} />
          {/* Behind the gate too: the page is a list of COMMUNITY stores and it
              reads /api/community/followed, which the wall refuses. Without
              this wrapper a refused visitor got the server's refusal rendered
              as a red error box — honest, but not what «تحت الصيانة» should
              look like. */}
          <Route path="/followed-stores" element={<ProtectedRoute><CommunityGate><FollowedStores /></CommunityGate></ProtectedRoute>} />
          <Route path="/saved-items" element={<ProtectedRoute><SavedProducts /></ProtectedRoute>} />
          {/* «تنبيهاتي» — GATED, because /api/stock-alerts is behind requireAuth
              and a signed-out visitor would otherwise reach a page whose only
              possible content is a 401. ProtectedRoute carries the intended
              path in `state.from`, so signing in lands back here rather than
              on the home page. */}
          <Route path="/stock-alerts" element={<ProtectedRoute><StockAlerts /></ProtectedRoute>} />
          {/* §8 — /chats is NOT gated: the two permanent support entries (the
              automated assistant and the real ticket flow) must be reachable
              before signing in. The page itself renders an honest signed-out
              state for the private conversation list, and every /api/chats
              read is still authorised server-side. */}
          <Route path="/chats" element={<Chats />} />
          <Route path="/product/:slug" element={<Product />} />
          <Route path="/products" element={<Products />} />
          <Route path="/offers" element={<Offers />} />
          <Route path="/categories" element={<CategoriesExplorer />} />
          <Route path="/categories/:categorySlug" element={<CategoryPage />} />
          <Route path="/categories/:categorySlug/:subCategorySlug" element={<CategoryListing />} />
          {/* The ids live in the query, not the path, so a comparison is one
              route and one link: /compare, /compare?ids=a, /compare?ids=a,b. */}
          <Route path="/compare" element={<Compare />} />
          {/* OPEN TO GUESTS, both of them. The graded shelf is catalogue —
              exactly as public as /products — and the trade-in page is where
              someone decides whether to ask at all; putting a sign-in in front
              of "what is my old printer worth" would lose the question before
              it is asked. The trade-in FORM asks for a sign-in at the point of
              submission, because the request has to belong to an account
              somebody can answer. */}
          <Route path="/used-printers" element={<UsedPrinters />} />
          <Route path="/trade-in" element={<TradeIn />} />
          <Route path="/bundles" element={<Bundles />} />
          <Route path="/bundles/:slug" element={<BundleDetail />} />
          <Route path="/orders" element={<ProtectedRoute><Orders /></ProtectedRoute>} />
          <Route path="/orders/:id" element={<ProtectedRoute><OrderDetail /></ProtectedRoute>} />
          <Route path="/warranty" element={<ProtectedRoute><Warranty /></ProtectedRoute>} />
          {/* PUBLIC on purpose: whoever holds the printed receipt (or the
              device) must be able to check its coverage without an account.
              The response carries the status and the product — never the
              customer. The customer's own warranty centre stays at /warranty. */}
          <Route path="/warranty/:receiptNo" element={<WarrantyVerify />} />
          {/* OPEN TO GUESTS. A self-contained calculator: it makes no network
              call and reads no user object, so there was nothing for a
              sign-in to protect. */}
          <Route path="/tools" element={<Tools />} />
          <Route path="/policy" element={<Policies />} />
          <Route path="/policies" element={<Policies />} />
          <Route path="/policies/:key" element={<Policies />} />
          {/* §3.1 — referrals live on their own page, reached from the icon
              group under "My orders" in the profile (never the bottom nav). */}
          <Route path="/referrals" element={<ProtectedRoute><Referrals /></ProtectedRoute>} />
          <Route path="/gifts" element={<ProtectedRoute><div className="p-4"><MyGifts /></div></ProtectedRoute>} />
          <Route path="*" element={<NotFound />} />
        </Routes>
        </SocialProvider>
        </Suspense>
        </ChunkBoundary>

        <CompareTrayGate />
        {!shellHasToaster && <ToasterGate aboveNav={!navHidden} />}

        {/* Clearance for the floating BottomNav: its bottom offset plus its
            height plus a small visual gap. `shrink-0` so a flex column cannot
            collapse it away. Nothing is reserved on routes where the nav does
            not render. */}
        {!navHidden && (
          <div
            aria-hidden="true"
            data-nav-clearance
            className="nav-clearance"
          />
        )}
      </main>

      <BottomNav />
      <BrowseMissionTimer />
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <LanguageProvider>
        <WalletProvider>
          {/* INSIDE WalletProvider, because the rate it converts at is that
              provider's `displayUsdRate` — the shop's display USD/IQD,
              served to every visitor by /api/settings/public; never the
              wallet's `exchangeRate` (owner decision 9). Outside the
              Router, because a reading preference is not a route. */}
          <CurrencyProvider>
          <NavigationRouter>
            <StoreProvider>
              {/* THE TWO THINGS THAT MUST RENDER ON EVERY SHELL are siblings
                  of AppContent rather than children of it: the intro, for the
                  reason written above AppBootstrapLayer, and the update line,
                  because a deploy reaches the main site, the full-screen
                  routes and a merchant's own subdomain alike and this is the
                  only place all three pass through. Neither draws anything
                  until it has something to say — the toast stays empty until
                  public/sw.js reports a worker waiting, which never happens on
                  a first visit. NOTHING MAY SIT BETWEEN THE TWO TAGS BELOW:
                  tests/bloubNavigation.test.ts pins them within 100
                  characters of each other, so the character survives the
                  unresolved-host fallback becoming the real application. */}
              <AppBootstrapLayer />
              <UpdateReadyToast />
              <AppBusy />
              <AppContent />
              <AccessBlockedGate />
              {/* The Meta Pixel: main site, public pages, PageView only
                  (src/lib/metaPixel.ts says why each limit is there). */}
              <MetaPixel />
            </StoreProvider>
          </NavigationRouter>
          </CurrencyProvider>
        </WalletProvider>
      </LanguageProvider>
    </AuthProvider>
  );
}
