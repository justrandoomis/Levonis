/**
 * A merchant's public shop — what `ali3d.levonis-iq.com` renders.
 *
 * ONE APPLICATION, MANY STORES (§10). There is no per-merchant frontend; this
 * page is reached either because the hostname resolved to a store, or because
 * someone opened `/community/store/:slug` on the main site. Both paths end
 * here with the same component and the same data.
 *
 * THE PAGE IS THE STORE'S PUBLISHED LAYOUT (docs/MERCHANT_PLATFORM.md §4.4).
 * The server answers the store together with the ONE layout visitors may see
 * — the published revision, never the draft — and the rows its blocks show
 * (worker/lib/storeLayout.ts). A store that never published renders the
 * classic layout: the reference profile and its tabs, exactly the page every
 * store had before themes. The blocks live in src/components/storefront and
 * render the same way in the builder's preview; this file owns what ACTS —
 * follow, contact, share, the owner's share kit, favourites, install, the way
 * back, the request board's door, the loaders for more products — and hands
 * those to the blocks through the storefront runtime.
 *
 * VISUALLY IT IS LEVONIS. §12 and §93: a merchant may brand their shop but not
 * escape the platform's design. Themes are presets, tokens are enums, the
 * accent is a NAME, widget icons map through a fixed table, and no merchant
 * string ever becomes a style rule or raw HTML.
 */

import { Suspense, createContext, lazy, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useGoBack } from '../lib/useGoBack';
import { ArrowLeft, Check, Hammer, Link2, Loader2, MessageCircle, MessageCircleMore, MoreHorizontal, PackageX } from 'lucide-react';
import { useLanguage } from '../LanguageContext';
import { useAuth } from '../AuthContext';
import { api, ApiError } from '../lib/api';
import { storefrontApi, communityFavoritesApi } from '../lib/storefrontApi';
import type { MerchantProduct } from '../lib/merchant';
import { useStore } from '../StoreContext';
import { scheduleStoreVitals, trackStoreEvent } from '../lib/storeBeacon';
import { useCommunityAccess } from './community/access';
import StoreRenderer from '../components/storefront/StoreRenderer';
import { StoreHomeSkeleton } from '../components/storefront/skeletons';
import '../components/storefront/styles';
import { SavedIdsProvider, StorefrontRuntimeProvider, type StorefrontRuntime, type TabKind } from '../components/storefront/runtime';
import type { AccentClasses } from '../components/storefront/theme';
import { forgetCommunityFeed } from '../components/community/hub/feedCache';
import type { StorefrontStore } from '../components/storefront/types';
import type { LinkRoute } from '../../packages/storeLayout/src/refs';
import type { ReviewsData } from '../../packages/storeLayout/src/data';

// The owner's «QR and store card» row and its strings arrive with the «…»
// menu, not with the page: a customer's visit never downloads them (W2-F).
const OwnerShareMenuItem = lazy(() => import('../components/merchant/share/OwnerShareMenuItem'));
/** A suspended shop's page — rare, so it is not part of every store visit's download. */
const StoreUnavailable = lazy(() => import('../components/merchant/StoreUnavailable'));
/**
 * The «تحميل التطبيق» button of the footer, shown only on the store host and
 * below the fold: it arrives with the footer, not with the page, so it is not
 * part of the fixed weight of every store visit (tests/bundleBudget.test.ts).
 */
const InstallAppButton = lazy(() => import('../components/pwa/InstallAppButton'));

type Loc = (ar: string, en: string, ckb?: string) => string;

const TAB_KINDS: readonly TabKind[] = ['products', 'collections', 'deals', 'services', 'showcase', 'about'];
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Where a store's «اطلب عرض سعر» leads: the request wizard on the main site. */
const QUOTE_PATH = '/requests?view=new';

/**
 * The main site, from wherever this store is rendered. On a subdomain the
 * messenger and the request board live on the apex; the shared cookie keeps
 * the visitor signed in across the hop.
 *
 * FROM THE SERVER (audit 01 B19): `/api/storefront/resolve` names the root
 * domain the Worker is configured with, and StoreContext keeps it. Empty when
 * no root domain is configured — the links are then relative, which on such a
 * deployment is the right answer.
 */
function useMainSite(): string {
  return useStore().mainSite;
}

/** What the live controls below read: the store on screen and who is looking. */
interface LiveState {
  store: StorefrontStore;
  profileOnly: boolean;
  signedIn: boolean;
  onHost: boolean;
  /** Levo Community refused this viewer (the only thing that closes its doors). */
  communityClosed: boolean;
  backTo: string;
  /** A follow or unfollow went through: the page's own follower count moves with it. */
  onFollowChange: (following: boolean) => void;
}

const LiveContext = createContext<LiveState | null>(null);
function useLive(): LiveState {
  const live = useContext(LiveContext);
  if (!live) throw new Error('a storefront control rendered outside the storefront');
  return live;
}

export default function Storefront({
  store: injected,
  profileProducts,
  footer,
}: { store?: StorefrontStore | null; profileProducts?: MerchantProduct[]; footer?: ReactNode } = {}) {
  const { slug: routeSlug } = useParams<{ slug: string }>();
  const location = useLocation();
  const { loc } = useLanguage();
  const { user } = useAuth();
  const { store: hostStore, unknownStore: hostUnknown, unavailableStore: hostUnavailable } = useStore();
  const MAIN_SITE = useMainSite();
  /**
   * THE BACK ARROW MUST NOT POINT AT A CLOSED DOOR.
   *
   * This shop is reachable by its OWN address and stays open while Levo
   * Community is under maintenance — that is the deliberate shape of the gate
   * (worker/lib/communityGate.ts). But the arrow in the page's corner is the
   * only way out, and it points into the directory. While the server says
   * this viewer may not enter, it points at the site's front page instead: a
   * way out that works, rather than a maintenance card or a hidden arrow that
   * strands the visitor on a shop.
   */
  const { access: communityAccess } = useCommunityAccess();
  const backTo = communityAccess?.may_enter === false ? '/' : '/community';

  const [store, setStore] = useState<StorefrontStore | null>(injected ?? null);
  // Nothing to load on a store host whose resolve already answered "unknown"
  // or "unavailable" — without this the page spun for ever there.
  const [loading, setLoading] = useState(!injected && !hostUnknown && !hostUnavailable);
  const [notFound, setNotFound] = useState(hostUnknown);
  // The server answered STORE_UNAVAILABLE for the in-site route
  // (`/community/store/:slug`) — an admin-suspended store.
  const [unavailable, setUnavailable] = useState(false);

  // The hearts. Public product lists carry no per-user state (§59), so a
  // signed-in visitor's saved set is fetched once from the authed side and
  // intersected here — the same split the follow button uses. One request
  // per product may be in flight at a time; its desired state is recorded
  // so a hydration response that raced a tap cannot wipe the tap out.
  const [savedIds, setSavedIds] = useState<Set<string>>(new Set());
  const pendingSaves = useRef(new Map<string, boolean>());

  const slug = store?.slug ?? routeSlug ?? '';
  // First-party analytics (W2-E): the Worker counts one store view per visitor per day.
  useEffect(() => trackStoreEvent(store?.id, 'store_view'), [store?.id]);

  // «التوصيل إلى محافظتك» (W2-A) — the viewer's own line, asked for once the
  // store and the viewer are known and merged under the key the parts read.
  // The store body itself is the same for everyone since P2a (edge-cached for
  // guests); a guest asks nothing.
  const storeId = store?.id;
  useEffect(() => {
    if (!user || !storeId || !slug) return;
    let alive = true;
    storefrontApi
      .deliveryToYou(slug)
      .then((quote) => {
        if (!alive || !quote) return;
        setStore((s) => (s && s.id === storeId ? { ...s, delivery_to_you: quote } : s));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [user, storeId, slug]);

  // «سرعة متجري» (P4): the speed reporter, after `load` and idle — one shared copy (src/lib/storeBeacon.ts).
  useEffect(() => scheduleStoreVitals(storeId), [storeId]);

  useEffect(() => {
    if (!user) return;
    let alive = true;
    communityFavoritesApi
      .ids()
      .then((d) => {
        if (!alive) return;
        setSavedIds(() => {
          const n = new Set(d.product_ids);
          // A toggle that raced this response is the newer truth.
          for (const [id, want] of pendingSaves.current) {
            if (want) n.add(id);
            else n.delete(id);
          }
          return n;
        });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [user]);

  // Stable across renders (it reads the live set through a ref), so the
  // memoised runtime below does not change on every heart.
  const savedRef = useRef(savedIds);
  useEffect(() => {
    savedRef.current = savedIds;
  }, [savedIds]);
  const toggleSave = useMemo(
    () => (productId: string) => {
      if (!user) {
        window.location.href = `/auth?next=${encodeURIComponent(window.location.pathname)}`;
        return;
      }
      // Like the follow button's busy flag: a second tap while the first
      // request is still flying is dropped, so PUT and DELETE can never be in
      // flight together and land out of order.
      if (pendingSaves.current.has(productId)) return;
      const wasSaved = savedRef.current.has(productId);
      const want = !wasSaved;
      pendingSaves.current.set(productId, want);
      setSavedIds((s) => {
        const n = new Set(s);
        if (want) n.add(productId);
        else n.delete(productId);
        return n;
      });
      (want ? communityFavoritesApi.add(productId) : communityFavoritesApi.remove(productId))
        .catch(() => {
          // The server disagreed — put the heart back the way it really is.
          setSavedIds((s) => {
            const n = new Set(s);
            if (wasSaved) n.add(productId);
            else n.delete(productId);
            return n;
          });
        })
        .finally(() => {
          pendingSaves.current.delete(productId);
        });
    },
    [user]
  );

  useEffect(() => {
    if (injected) {
      setStore(injected);
      setLoading(false);
      return;
    }
    if (!routeSlug) return;
    let alive = true;
    setLoading(true);
    storefrontApi
      .store(routeSlug)
      .then((d) => alive && setStore(d.store as StorefrontStore))
      .catch((e: unknown) => {
        if (!alive) return;
        if (e instanceof ApiError && e.code === 'STORE_UNAVAILABLE') setUnavailable(true);
        else setNotFound(true);
      })
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [routeSlug, injected]);

  // What the address asks for: a tab (`/about`, old `/reviews` deep links,
  // `/products`, `?tab=`) and a collection (`?section=`).
  const search = new URLSearchParams(location.search);
  const tabParam = search.get('tab') ?? '';
  const initialTab: TabKind | null = (TAB_KINDS as readonly string[]).includes(tabParam)
    ? (tabParam as TabKind)
    : location.pathname.endsWith('/reviews') || location.pathname.endsWith('/about')
      ? 'about'
      : location.pathname.endsWith('/products')
        ? 'products'
        : null;
  const sectionParam = search.get('section') ?? '';
  const section = ID.test(sectionParam) ? sectionParam : '';

  // A community merchant with no store row gets the same reference profile,
  // assembled from their real profile data (CommunityStorePage). The primary
  // action there is the conversation itself, and product cards walk into the
  // legacy product page.
  const profileOnly = !!store && !store.slug;
  const onHost = !!hostStore;
  const communityClosed = communityAccess?.may_enter === false;

  const runtime = useMemo<StorefrontRuntime>(() => {
    const base = onHost ? '' : `/community/store/${slug}`;
    const withQuery = (q: string) => (onHost ? `/?${q}` : `${base}?${q}`);
    const routeHref = (route: LinkRoute): string => {
      switch (route) {
        case 'home':
          return onHost ? '/' : base;
        case 'products':
          return onHost ? '/products' : withQuery('tab=products');
        case 'about':
          return onHost ? '/about' : withQuery('tab=about');
        case 'reviews':
          return onHost ? '/reviews' : withQuery('tab=about');
        case 'cart':
          return '/cart';
        default:
          return withQuery(`tab=${route}`);
      }
    };
    const noStore = !slug;
    return {
      mode: 'live',
      onHost,
      profileOnly,
      communityOpen: !communityClosed,
      initialTab,
      section,
      injectedProducts: profileOnly ? (profileProducts ?? []) : null,
      toggleSave,
      // On a merchant host the shop IS the site, so a product lives at /p/…;
      // on the main site it needs the store in the path.
      productHref: (productSlug) => (onHost ? `/p/${productSlug}` : `/community/store/${slug}/p/${productSlug}`),
      legacyProductHref: (productSlug) => `/product/${productSlug}`,
      routeHref,
      collectionHref: (id) => (onHost ? `/products?section=${encodeURIComponent(id)}` : `${base}?section=${encodeURIComponent(id)}`),
      // «اطلب عرض سعر» opens the request wizard, not the board of other
      // people's requests (a guest lands on the board and is asked to sign in).
      requestsHref: onHost ? `${MAIN_SITE}${QUOTE_PATH}` : QUOTE_PATH,
      loadProducts: async ({ source, collection_id, cursor, q: term, sort }) => {
        if (noStore) return { items: [], next_cursor: null };
        const qs = new URLSearchParams();
        if (source === 'deals') qs.set('deals', '1');
        if (source === 'collection' && collection_id) qs.set('section', collection_id);
        if (cursor) qs.set('cursor', cursor);
        // In-store search and sort (L11): the server matches the term as a
        // literal and refuses one over 60 characters; the field never sends more.
        if (term) qs.set('q', term.slice(0, 60));
        // «new» is never sent: it means the list's own order, and a manual
        // collection's own order is the merchant's arrangement.
        if (sort && sort !== 'new') qs.set('sort', sort);
        const q = qs.toString();
        const d = await storefrontApi.products(slug, q ? `?${q}` : '');
        return { items: d.products, next_cursor: d.next_cursor };
      },
      loadCollections: async () =>
        noStore
          ? []
          : (await storefrontApi.sections(slug)).sections.map((s) => ({
              id: s.id,
              name: s.name,
              name_ar: s.name_ar,
              product_count: Number(s.product_count ?? 0),
            })),
      loadServices: async () => (noStore ? [] : (await storefrontApi.services(slug)).services),
      loadShowcase: async () => (noStore ? [] : (await storefrontApi.showcase(slug)).items),
      loadReviews: async (rq) => {
        if (noStore) return { average: null, count: 0, distribution: {}, reviews: [], next_cursor: null };
        // The filters and «المزيد» (L12): declared parameters of the route,
        // so a guest's «★5» is never answered from the «all» entry at the edge.
        const qs = new URLSearchParams();
        if (rq?.rating) qs.set('rating', String(rq.rating));
        if (rq?.photos) qs.set('photos', '1');
        if (rq?.cursor) qs.set('cursor', rq.cursor);
        const params = qs.toString();
        return (await storefrontApi.reviews(slug, params ? `?${params}` : '')) as unknown as ReviewsData;
      },
      Back: LiveBack,
      Menu: LiveMenu,
      ProfileActions: LiveProfileActions,
      ServiceDoors: LiveServiceDoors,
      ChatButton: LiveChatButton,
      InstallCard: LiveInstallCard,
    };
  }, [onHost, slug, profileOnly, communityClosed, initialTab, section, profileProducts, toggleSave, MAIN_SITE]);

  // The follower count the hero and the stats show is this page's copy of the
  // store; a follow from this page moves it (it used to wait for a reload).
  const onFollowChange = useMemo(
    () => (following: boolean) =>
      setStore((s) => (s ? { ...s, followers: Math.max(0, (s.followers ?? 0) + (following ? 1 : -1)) } : s)),
    []
  );
  const live = useMemo<LiveState | null>(
    () => (store ? { store, profileOnly, signedIn: !!user, onHost, communityClosed, backTo, onFollowChange } : null),
    [store, profileOnly, user, onHost, communityClosed, backTo, onFollowChange]
  );

  // OWNER DECISION (2026-09-24): an admin-suspended store is this page and
  // nothing else — the server sends nothing of the shop to render anyway.
  if (hostUnavailable || unavailable) {
    return (
      <Suspense fallback={<div className="min-h-[100dvh] bg-black" />}>
        <StoreUnavailable />
      </Suspense>
    );
  }

  // The classic page's own boxes, not a spinner on black (storefront L1):
  // the answer lands on the pixels the skeleton already holds.
  if (loading) return <StoreHomeSkeleton />;

  if (notFound || !store || !live) {
    return (
      <div className="min-h-screen bg-black flex items-center justify-center px-6">
        <div className="text-center max-w-sm">
          <PackageX className="w-10 h-10 text-text-muted mx-auto mb-4" />
          <h1 className="text-gold font-bold text-lg mb-2">
            {loc('لا يوجد متجر هنا', 'No store here', 'هیچ فرۆشگایەک لێرە نییە')}
          </h1>
          <p className="text-text-muted text-[13px] mb-6">
            {loc(
              'قد يكون العنوان مكتوبًا بشكل خاطئ أو أن المتجر لم يعد موجودًا.',
              'The address may be mistyped, or the store no longer exists.',
              'لەوانەیە ناونیشانەکە هەڵە بێت یان فرۆشگاکە نەمابێت.'
            )}
          </p>
          <a
            href={MAIN_SITE ? `${MAIN_SITE}/` : '/'}
            translate="no"
            className="lv-button lv-button-primary px-5 text-[13px]"
          >
            LEVONIS
          </a>
        </div>
      </div>
    );
  }

  return (
    <LiveContext.Provider value={live}>
      <StorefrontRuntimeProvider value={runtime}>
        <SavedIdsProvider value={savedIds}>
          {/* Keyed on what the address asks for, so following a link to a tab
              or a collection starts the page there. */}
          {/* «متجر تجريبي»: a community demo shop, seen only by the closed community's testers. */}
          {store.is_demo && (
            <div role="note" data-demo-store className="lv-alert lv-alert-info mx-4 mt-2 text-[12.5px] font-semibold">
              {loc('متجر تجريبي — للتجربة فقط، لا يمكن الشراء منه', 'Demo store — for testing only, purchases are disabled', 'فرۆشگای تاقیکاری — تەنها بۆ تاقیکردنەوە، کڕین لێی ناکرێت')}
            </div>
          )}
          <StoreRenderer key={`${initialTab ?? ''}|${section}`} store={store} className="min-h-screen pb-24" footer={footer} />
        </SavedIdsProvider>
      </StorefrontRuntimeProvider>
    </LiveContext.Provider>
  );
}

// ------------------------------------------------------------ live controls

/** The way out: the bare arrow in the page's top-left corner, as drawn. */
function LiveBack() {
  const { onHost, backTo } = useLive();
  const { loc } = useLanguage();
  const MAIN_SITE = useMainSite();
  // A visitor who came from the board, a search or a request returns there;
  // one who arrived by the store's link goes to `backTo` (review of Levo
  // Community — it always went to `backTo`, losing the page they came from).
  const goBack = useGoBack(backTo);
  const cls = 'relative lv-hit w-9 h-9 rounded-full flex items-center justify-center text-white drop-shadow-[0_1px_3px_rgba(0,0,0,0.9)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
  return onHost ? (
    <a href={`${MAIN_SITE}${backTo}`} className={cls} aria-label={loc('رجوع', 'Back', 'گەڕانەوە')}>
      <ArrowLeft className="w-5 h-5" strokeWidth={2} />
    </a>
  ) : (
    <Link
      to={backTo}
      className={cls}
      aria-label={loc('رجوع', 'Back', 'گەڕانەوە')}
      onClick={(e) => {
        e.preventDefault();
        goBack();
      }}
    >
      <ArrowLeft className="w-5 h-5" strokeWidth={2} />
    </Link>
  );
}

function LiveMenu() {
  const { store } = useLive();
  const { loc } = useLanguage();
  return <StoreMenu url={store.url} name={store.name} loc={loc} storeId={store.id} />;
}

/**
 * Actions, exactly two as drawn: the contact button on the right, and the
 * outlined follow pill on the left with the share link living inside the
 * pill's far-left end.
 */
function LiveProfileActions({ accent }: { accent: AccentClasses }) {
  const { store, signedIn, onHost, profileOnly, onFollowChange } = useLive();
  const { loc } = useLanguage();
  const { access: communityAccess } = useCommunityAccess();
  return (
    <div dir="rtl" className="flex gap-4">
      <ContactButton merchantId={store.merchant.id} signedIn={signedIn} onHost={onHost} loc={loc} accentBtn={accent.btn} profileOnly={profileOnly} />
      <div className="relative flex-[1.08] min-w-0">
        <FollowButton merchantId={store.merchant.id} signedIn={signedIn} loc={loc} accentChip={accent.chip} closed={communityAccess?.may_enter === false} onChange={onFollowChange} />
        <SharePin url={store.url} name={store.name} loc={loc} />
      </div>
    </div>
  );
}

/** Opens the real conversation with the store — the same thread every time. */
function useOpenChat(): { open: () => Promise<void>; failed: boolean } {
  const { store, signedIn, onHost } = useLive();
  const navigate = useNavigate();
  const MAIN_SITE = useMainSite();
  const [failed, setFailed] = useState(false);
  async function open() {
    if (!signedIn) {
      window.location.href = `/auth?next=${encodeURIComponent(window.location.pathname)}`;
      return;
    }
    setFailed(false);
    try {
      const r = await (await import('../lib/chatAccount')).chatApi.post<{ chatId: string }>('/api/chats/open', { merchantId: store.merchant.id });
      if (onHost) window.location.href = `${MAIN_SITE}/chat/${r.chatId}`;
      else navigate(`/chat/${r.chatId}`);
    } catch {
      // Said on the control itself, not in a native alert that blocks the page.
      setFailed(true);
    }
  }
  return { open, failed };
}

/**
 * The real doors to buying a service: a priced quote through the request
 * board (escrow-protected), or a direct conversation.
 */
function LiveServiceDoors({ accepts }: { accepts: boolean }) {
  const { onHost } = useLive();
  const { loc } = useLanguage();
  const MAIN_SITE = useMainSite();
  const { open: openChat, failed: chatFailed } = useOpenChat();
  const requestsHref = onHost ? `${MAIN_SITE}${QUOTE_PATH}` : QUOTE_PATH;
  // The request board IS Levo Community and closes with it (DECISIONS 110):
  // while it is shut to this viewer the quote door would open onto the
  // maintenance card, so only the conversation is offered.
  const { access: communityAccess } = useCommunityAccess();
  const quotes = accepts && communityAccess?.may_enter !== false;

  return (
    <>
      <div className="grid grid-cols-2 gap-2">
        {quotes && (
          <a
            href={requestsHref}
            className="lv-button lv-button-primary gap-1.5 text-[12px]"
          >
            <Hammer className="w-3.5 h-3.5" />
            {loc('اطلب عرض سعر', 'Request a quote', 'داوای نرخ بکە')}
          </a>
        )}
        <button
          onClick={openChat}
          className={`lv-button lv-button-secondary gap-1.5 text-[12px] ${quotes ? '' : 'col-span-2'}`}
        >
          <MessageCircle className="w-3.5 h-3.5" aria-hidden="true" />
          {loc('مراسلة المتجر', 'Message the store', 'نامە بۆ فرۆشگا')}
        </button>
      </div>
      {chatFailed && (
        <p role="alert" className="text-red-300/90 text-[11.5px] text-center">
          {loc('تعذّر فتح المحادثة — حاول مجددًا.', 'Could not open the conversation — try again.')}
          {/* OWNER: Sorani to be written by hand. */}
        </p>
      )}
      {quotes && (
        // zinc-500: at zinc-600 this 10.5px line sat exactly on the 4.5:1 line (W6 sweep).
        <p className="text-zinc-500 text-[10.5px] text-center">
          {loc(
            'عروض الأسعار تمر عبر منصة Levonis والمبلغ يبقى محجوزًا حتى استلامك.',
            'Quotes go through Levonis and your money stays held until you receive the work.',
            'نرخەکان بە ڕێگای LEVONIS دەبن و پارەکەت پارێزراوە.'
          )}
        </p>
      )}
    </>
  );
}

/** «Message the store» as one button (the contact block). */
function LiveChatButton({ className = '', children }: { className?: string; children?: ReactNode }) {
  const { loc } = useLanguage();
  const { open, failed } = useOpenChat();
  return (
    <>
      <button type="button" onClick={open} className={className}>
        {children}
      </button>
      {failed && (
        <p role="alert" className="text-red-300/90 text-[11.5px] text-center">
          {loc('تعذّر فتح المحادثة — حاول مجددًا.', 'Could not open the conversation — try again.')}
          {/* OWNER: Sorani to be written by hand. */}
        </p>
      )}
    </>
  );
}

/*
  «ثبّت هذا المتجر», AND IT ONLY BELONGS ON THIS HOST.

  On `ali3d.levonis-iq.com` the whole application is `StorefrontApp` (see
  App.tsx), whose route table declares no `/settings` at all — so the install
  affordance lives on the page itself, below the blocks, on every tab. It
  needs no account, which matters most here: a shopper arriving on a merchant
  link from a story is signed out.

  `onHost` gates it: reached as `/community/store/:slug` on the main site this
  same page is a PREVIEW of someone else's shop inside LEVONIS, and the
  manifest that origin serves is the platform's. Offering to install «متجر علي»
  there would install LEVONIS under that name — the exact deception the
  per-host manifest exists to stop. `offered`, so «ليس الآن» buys a month of
  silence — nobody asked for this row.
*/
function LiveInstallCard() {
  const { onHost } = useLive();
  const { loc } = useLanguage();
  if (!onHost) return null;
  return (
    <div className="sf-card p-4">
      <p className="text-white font-bold text-[13px]">{loc('تحميل التطبيق', 'Install the app', 'دابەزاندنی ئەپەکە')}</p>
      <p className="mt-1 text-zinc-400 text-[11.5px] leading-relaxed">
        {loc(
          'أضف المتجر إلى شاشتك الرئيسية ليفتح مثل التطبيق.',
          'Add the shop to your home screen so it opens like an app.',
          'فرۆشگا زیاد بکە بۆ شاشەی سەرەکیت تا وەک ئەپ بکرێتەوە.'
        )}
      </p>
      <Suspense fallback={null}>
        <InstallAppButton offered />
      </Suspense>
    </div>
  );
}

function FollowButton({
  merchantId,
  signedIn,
  loc,
  accentChip,
  closed,
  onChange,
}: {
  merchantId: string;
  signedIn: boolean;
  loc: Loc;
  accentChip: string;
  /** Told after a follow or unfollow went through. */
  onChange?: (following: boolean) => void;
  /**
   * Levo Community is under maintenance for this viewer. Follows are part of
   * it and the server refuses them (/api/community-reviews/follow*), so the
   * pill stays in place — the share link lives inside it — but is inert.
   */
  closed?: boolean;
}) {
  const [following, setFollowing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Hydrated from the server: a visitor who already follows this shop must
  // see "Following", not a button that lies until it is pressed.
  useEffect(() => {
    if (!signedIn || closed) return;
    let alive = true;
    api
      // Only this shop's row: the whole list was read to find one.
      .get<{ following: Array<{ merchant_id: string }> }>(`/api/community-reviews/following?merchant_id=${encodeURIComponent(merchantId)}`)
      .then((d) => alive && setFollowing(d.following.some((f) => f.merchant_id === merchantId)))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [signedIn, merchantId, closed]);

  async function toggle() {
    if (!signedIn) {
      // Preserve where they were, so signing in returns them to this shop.
      window.location.href = `/auth?next=${encodeURIComponent(window.location.pathname)}`;
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (following) {
        await api.delete(`/api/community-reviews/follow/${merchantId}`);
        setFollowing(false);
        onChange?.(false);
      } else {
        await api.post(`/api/community-reviews/follow/${merchantId}`);
        setFollowing(true);
        onChange?.(true);
      }
      // The community page's cached store list says «تتابعه» from this answer on.
      forgetCommunityFeed('merchants');
    } catch (e) {
      // Said, not swallowed: the pill used to stay as it was with no word.
      // OWNER: Sorani to be written by hand.
      const code = e instanceof ApiError ? e.code : '';
      setError(
        code === 'CANNOT_FOLLOW_OWN_STORE'
          ? loc('هذا متجرك — لا تحتاج إلى متابعته.', 'This is your store — no need to follow it.')
          : code === 'RATE_LIMITED'
            ? loc('محاولات كثيرة — انتظر قليلًا.', 'Too many tries — wait a moment.')
            : loc('تعذّرت المتابعة — حاول مجددًا.', 'Could not update the follow — try again.')
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
    <button
      onClick={toggle}
      disabled={busy || closed}
      className={`relative lv-hit w-full h-[30px] rounded-full font-medium text-[13px] flex items-center justify-center gap-1.5 px-9 active:scale-[0.98] transition-all disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${
        following ? accentChip : 'border border-white/15 bg-transparent text-zinc-200'
      }`}
    >
      {following ? <Check className="w-3.5 h-3.5" strokeWidth={1.75} /> : null}
      {following ? loc('تتابعه', 'Following', 'شوێنی کەوتوویت') : loc('تابع', 'Follow', 'شوێنکەوتن')}
    </button>
    {error && (
      <p role="alert" className="mt-1 text-center text-[11px] leading-snug text-red-300" data-follow-error>
        {error}
      </p>
    )}
    </>
  );
}

/**
 * «تواصل مع المتجر» opens the REAL conversation — one tap lands in the
 * thread, and a second tap lands in the SAME thread (the server reuses the
 * pair's DM). On a store subdomain the messenger lives on the apex; the
 * shared cookie keeps the session across the hop.
 */
function ContactButton({
  merchantId,
  signedIn,
  onHost,
  loc,
  accentBtn,
  profileOnly = false,
}: {
  merchantId: string;
  signedIn: boolean;
  onHost: boolean;
  loc: Loc;
  accentBtn: string;
  profileOnly?: boolean;
}) {
  const navigate = useNavigate();
  const MAIN_SITE = useMainSite();
  const [busy, setBusy] = useState(false);
  // A failed open is said ON the button for a few seconds (and announced),
  // not in a native alert that blocks the whole page.
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!failed) return;
    const t = setTimeout(() => setFailed(false), 4000);
    return () => clearTimeout(t);
  }, [failed]);

  async function open() {
    if (!signedIn) {
      window.location.href = `/auth?next=${encodeURIComponent(window.location.pathname)}`;
      return;
    }
    setBusy(true);
    setFailed(false);
    try {
      const r = await (await import('../lib/chatAccount')).chatApi.post<{ chatId: string }>('/api/chats/open', { merchantId });
      if (onHost) window.location.href = `${MAIN_SITE}/chat/${r.chatId}`;
      else navigate(`/chat/${r.chatId}`);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      onClick={open}
      disabled={busy}
      className={`relative lv-hit flex-1 h-[30px] rounded-xl font-semibold text-[13px] flex items-center justify-center gap-1.5 active:scale-[0.98] transition-transform disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${accentBtn}`}
    >
      {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <MessageCircleMore className="w-3.5 h-3.5" strokeWidth={1.75} aria-hidden="true" />}
      {/* A profile with no store behind it is a person to talk to, and the
          «مراسلة» name is a pinned contract for that page. */}
      <span aria-live="polite">
        {failed
          ? loc('تعذّر الفتح — حاول مجددًا', 'Could not open — try again') /* OWNER: Sorani to be written by hand. */
          : profileOnly
            ? loc('مراسلة', 'Message', 'نامە')
            : loc('تواصل مع المتجر', 'Contact the store', 'پەیوەندی بە فرۆشگا')}
      </span>
    </button>
  );
}

/** The store's address, absolute — falls back to where the visitor already is. */
function absoluteStoreUrl(url: string): string {
  return /^https?:\/\//.test(url) ? url : window.location.href;
}

/**
 * The chain-link pinned inside the follow pill's far-left end, as the
 * reference draws it. It is its own control layered over the pill: tapping
 * the glyph shares the shop (system sheet, clipboard fallback) without
 * touching the follow state.
 */
function SharePin({ url, name, loc }: { url: string; name: string; loc: Loc }) {
  const [copied, setCopied] = useState(false);

  async function share() {
    const target = absoluteStoreUrl(url);
    try {
      if (navigator.share) {
        await navigator.share({ title: name, url: target });
        return;
      }
    } catch {
      return; // the user closed the sheet — not a reason to also copy
    }
    try {
      await navigator.clipboard.writeText(target);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard unavailable */
    }
  }

  return (
    <button
      onClick={share}
      className="absolute lv-hit left-0 top-0 h-[30px] w-9 rounded-full flex items-center justify-center text-zinc-300 active:scale-[0.9] transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
      aria-label={loc('مشاركة المتجر', 'Share the store', 'هاوبەشکردن')}
    >
      {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" strokeWidth={1.75} /> : <Link2 className="w-3.5 h-3.5" strokeWidth={1.75} />}
    </button>
  );
}

/** The «…» over the cover: share and copy-link, both real — and, for the
 *  store's own OWNER only, the share kit (QR code, card, app icon; W2-D). */
function StoreMenu({
  url,
  name,
  loc,
  storeId,
}: {
  url: string;
  name: string;
  loc: Loc;
  storeId: string;
}) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  async function share() {
    const target = absoluteStoreUrl(url);
    try {
      if (navigator.share) {
        await navigator.share({ title: name, url: target });
        setOpen(false);
        return;
      }
    } catch {
      setOpen(false);
      return;
    }
    copy();
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(absoluteStoreUrl(url));
      setCopied(true);
      setTimeout(() => {
        setCopied(false);
        setOpen(false);
      }, 1200);
    } catch {
      /* clipboard unavailable */
    }
  }

  return (
    <div className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        className="relative lv-hit w-[30px] h-[30px] rounded-full border border-white/20 bg-onyx/55 flex items-center justify-center text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        aria-label={loc('خيارات المتجر', 'Store options', 'هەڵبژاردەکان')}
        aria-expanded={open}
      >
        <MoreHorizontal className="w-4 h-4" strokeWidth={1.75} />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-20" onClick={() => setOpen(false)} />
          <div className="absolute top-[34px] right-0 z-30 w-44 rounded-lg border border-white/10 sf-menu shadow-lg overflow-hidden">
            <button onClick={share} className="w-full text-start px-3.5 py-2.5 text-[12.5px] text-text-primary active:bg-[var(--clay-well-bg)]">
              {loc('مشاركة المتجر', 'Share the store', 'هاوبەشکردنی فرۆشگا')}
            </button>
            <button onClick={copy} className="w-full text-start px-3.5 py-2.5 text-[12.5px] text-text-primary active:bg-[var(--clay-well-bg)] border-t border-white/5">
              {copied ? loc('تم النسخ ✓', 'Copied ✓', 'کۆپی کرا ✓') : loc('نسخ الرابط', 'Copy the link', 'کۆپی بەستەر')}
            </button>
            <Suspense fallback={null}>
              <OwnerShareMenuItem
                storeId={storeId}
                onDone={() => setOpen(false)}
                className="w-full text-start px-3.5 py-2.5 text-[12.5px] text-text-primary active:bg-[var(--clay-well-bg)] border-t border-white/5"
              />
            </Suspense>
          </div>
        </>
      )}
    </div>
  );
}
