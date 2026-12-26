import React, { Suspense, useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useLanguage } from '../LanguageContext';
import { useTheme } from '../lib/theme';
import { PackageSearch } from 'lucide-react';
import { api, ApiProduct, PublicSettings, HomeTaxon, SiteMediaEntry, pickText } from '../lib/api';
import Hero from '../components/home/Hero';
import Marquee from '../components/home/Marquee';
import CategoryBento from '../components/home/v2/CategoryBento';
import PrinterFinder from '../components/home/v2/PrinterFinder';
import { EDITORIAL_SLOT, latestChips, resolveBento, resolveEditorial } from '../lib/homeLayout';
import { normalizeHomeSections, slideGroupVisible, type HomeSectionId } from '../lib/homeSections';
/**
 * HOMEPAGE V2 — the owner's spec board (docs/design/home-v2-*.png), in this
 * exact order: top controls → search → hero → ticker → «تسوق حسب الفئة» →
 * «محتار أي طابعة تناسبك؟» → «أحدث المنتجات» → two editorial banners →
 * «متوفر الآن» (owner, 2026-11-18) → services → the bottom bar. (Levo
 * Community's project cards come between
 * the banners and the services in the spec; the shop has no community posts
 * with likes and comments to draw them from, so that section is not drawn —
 * see docs/DECISIONS.md.)
 *
 * The first two sections below the ticker are EAGER: on a phone they are on
 * the first screen. Everything after them is its own lazy chunk, so the first
 * paint every visitor waits on carries none of it — the budget in
 * tests/bundleBudget.test.ts measures exactly that closure.
 *
 * The shelves the previous home page stacked here (best sellers, flash deals,
 * bundles, combos, filament picks, open box, brands, discounts) are not part
 * of the owner's order and are no longer mounted; their components remain for
 * the pages that still use them.
 */
const LatestProducts = React.lazy(() => import('../components/home/v2/LatestProducts'));
const EditorialBanners = React.lazy(() => import('../components/home/v2/EditorialBanners'));
const InStockNow = React.lazy(() => import('../components/home/v2/InStockNow'));
const ServicesGrid = React.lazy(() => import('../components/home/ServicesGrid'));
/**
 * «مهرجان الشتاء» (DECISIONS row 386): the winter story after the services.
 * Nothing of it is in the first load: this page only looks at the stored
 * switch (`enabled`), and only when it is on does it fetch the slot, which
 * judges the window itself and fetches the story once it is near the viewport.
 */
const WinterStorySlot = React.lazy(() => import('../components/home/WinterStorySlot'));
import { ErrorState, EmptyState } from '../components/ui/AsyncStates';
import { markHomeCriticalReady } from '../lib/appBootstrap';
import { readPageCache, writePageCache } from '../lib/pageCache';
import { HOME_PATH, settleJson, takePrimed } from '../lib/bootFetch';
import { afterCriticalPaint } from '../lib/afterCriticalPaint';
import DeferredHomeSection from '../components/home/DeferredHomeSection';
import { WalletContext } from '../WalletContext';
import { judgeWinterEvent } from '../hooks/useWinterEvent';

/** One key: the home shelves are the same request for everybody signed in
 *  the same way, and AuthContext drops the lot when that changes. */
const HOME_CACHE_KEY = 'home';

export default function Home() {
  const { loc, lang } = useLanguage();
  // The switch only — the window, the perks and the art are the lazy slot's to judge.
  // The public settings answer wins; until it lands, the copy /api/home carries — otherwise the hero opened on the
  // services slide (and downloaded it) for as long as the second request took.
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const winterRaw = React.useContext(WalletContext)?.settings?.winterEvent ?? settings?.winterEvent;
  const winterSwitchOn = (winterRaw as { enabled?: unknown } | undefined)?.enabled === true;
  /**
   * «مهرجان الشتاء» slides (`event: 'winter'`, DECISIONS row 386) start and stop with the event by
   * themselves: judged HERE, at render, by the client's reading of the event (`judgeWinterEvent`,
   * held to the server's `activeEventFrom` by tests/winterEventClientHook.test.ts) — never by a cached
   * answer, so an edge-cached /api/home cannot show one before 00:00 Baghdad or after the end.
   */
  const winterActive = winterSwitchOn && judgeWinterEvent(winterRaw, Date.now()) !== null;

  const [categories, setCategories] = useState<HomeTaxon[]>([]);
  /** Site-media images the owner uploaded (banner slots), resolved by the server. */
  const [siteMedia, setSiteMedia] = useState<SiteMediaEntry[]>([]);
  /** Open box / used / refurbished, newest first — the server's own shelf. */
  const [openBox, setOpenBox] = useState<ApiProduct[]>([]);
  const [discountedProducts, setDiscountedProducts] = useState<ApiProduct[]>([]);
  const [newProducts, setNewProducts] = useState<ApiProduct[]>([]);
  /**
   * `/api/home/sections` widens chip suggestions after the opening screen
   * paints. The default rail already uses the primary response.
   */
  const [shelves, setShelves] = useState<{
    best_sellers?: ApiProduct[];
    flash_deals?: ApiProduct[];
    filament?: ApiProduct[];
    super_deals?: ApiProduct[];
  }>({});
  const [initialLoading, setInitialLoading] = useState(true);
  const [secondaryReady, setSecondaryReady] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  /** The whole of what `GET /api/home` answers — one snapshot, one apply. */
  type HomePayload = {
    settings: PublicSettings;
    discounted: ApiProduct[];
    latest: ApiProduct[];
    categories?: HomeTaxon[];
    brands?: HomeTaxon[];
    siteMedia?: SiteMediaEntry[];
    open_box?: ApiProduct[];
  };

  // Monotonic request id so a retried /api/home fetch ignores stale responses.
  const homeReqRef = useRef(0);

  /**
   * PAINTED FROM THE LAST ANSWER, THEN CORRECTED.
   *
   * «عند الرجوع للوراء لا يضطر أن يحمل الصفحة مرة ثانية.» Home is what `back`
   * lands on from a product page. The request still goes out immediately;
   * what the snapshot changes is whether the customer watches grey boxes
   * while it does. See src/lib/pageCache.ts.
   */
  const applyHome = useCallback((data: HomePayload) => {
    setSettings(data.settings);
    setDiscountedProducts(data.discounted || []);
    setNewProducts(data.latest || []);
    setCategories(data.categories || []);
    setSiteMedia(data.siteMedia || []);
    setOpenBox(data.open_box || []);
  }, []);

  const fetchHome = useCallback(async () => {
    const reqId = ++homeReqRef.current;
    const snapshot = readPageCache<HomePayload>(HOME_CACHE_KEY);
    if (snapshot) applyHome(snapshot);
    setInitialLoading(!snapshot);
    setLoadError(null);
    try {
      // THE FIRST ASK LEFT BEFORE REACT MOUNTED (src/lib/bootFetch.ts): on `/`
      // the request for this payload is started at module evaluation and
      // taken over here, once; a retry or a later visit asks through the
      // client as before. Same deadline, same errors, same feedback.
      const primed = takePrimed(HOME_PATH);
      const data = primed ? await settleJson<HomePayload>(HOME_PATH, primed) : await api.get<HomePayload>(HOME_PATH);
      if (homeReqRef.current !== reqId) return;
      applyHome(data);
      writePageCache(HOME_CACHE_KEY, data);
    } catch (err) {
      console.error('Failed to fetch home products', err);
      if (homeReqRef.current !== reqId) return;
      // A failed fetch is an ERROR with retry — never rendered as "no
      // products" — unless a snapshot is already on screen, which is a better
      // answer than an error card over shelves the server really did send.
      if (snapshot) return;
      setLoadError(err);
    } finally {
      if (homeReqRef.current === reqId) setInitialLoading(false);
    }
  }, [applyHome]);

  useEffect(() => {
    fetchHome();
    return () => {
      homeReqRef.current += 1;
    };
  }, [fetchHome]);

  // The primary answer already fills the first screen and the default product
  // rail. Extra chip suggestions must not compete with its photographs.
  useEffect(() => {
    if (initialLoading) return;
    return afterCriticalPaint(() => setSecondaryReady(true));
  }, [initialLoading]);
  useEffect(() => {
    if (!secondaryReady) return;
    let cancelled = false;
    api
      .get<typeof shelves>('/api/home/sections')
      .then((data) => {
        if (!cancelled) setShelves(data ?? {});
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [secondaryReady]);

  // The app intro masks real bootstrap work, never a theatrical timeout.
  // A settled error counts as ready because the page then has honest retry UI.
  useEffect(() => {
    if (!initialLoading) markHomeCriticalReady();
  }, [initialLoading]);

  /**
   * «ترتيب وإظهار الأقسام» APPLIES: the admin's list is read as the sections
   * this page draws (src/lib/homeSections.ts), for both their visibility and
   * — below the pinned hero and ticker — their order.
   */
  const layout = useMemo(() => normalizeHomeSections(settings?.homeSections), [settings?.homeSections]);
  const sectionVisible = (id: HomeSectionId) => layout.find((x) => x.id === id)?.isVisible ?? true;
  const slides = (group: 'first_banner' | 'second_banner') =>
    slideGroupVisible(settings?.homeSections, group) ? settings?.homeBanners?.[group] ?? [] : [];
  // The hero takes the first slide group the owner filled, then the second. A
  // slide made for one language (an animation with words in it, row 361) shows
  // only to visitors reading that language, and one made for a theme only on
  // that theme (light and dark artwork of the same slide).
  const { theme } = useTheme();
  const heroBanners = [...slides('first_banner'), ...slides('second_banner')].filter(
    (b) => (!b.lang || b.lang === lang) && (!b.theme || b.theme === theme) && (b.event !== 'winter' || winterActive)
  );
  const homeAds = sectionVisible('ads_panel') ? settings?.homeAds ?? [] : [];

  /**
   * The photographs the bento and the banners borrow come ONLY from the
   * `/api/home` answer, which arrives in one piece — so a tile's picture is
   * chosen once and does not swap when the second request lands.
   */
  const homePool = useMemo(
    () => [...newProducts, ...discountedProducts, ...openBox],
    [newProducts, discountedProducts, openBox]
  );
  const bento = useMemo(
    () => resolveBento(categories, homePool, openBox, siteMedia, settings?.homeBento),
    [categories, homePool, openBox, siteMedia, settings?.homeBento]
  );
  const chips = useMemo(() => latestChips(bento), [bento]);
  const chipPool = useMemo(
    () => [
      ...homePool,
      ...(shelves.best_sellers ?? []),
      ...(shelves.super_deals ?? []),
      ...(shelves.filament ?? []),
    ],
    [homePool, shelves]
  );
  const editorialOwner = settings?.homeBanners?.[EDITORIAL_SLOT];
  const editorial = useMemo(
    () =>
      resolveEditorial({
        ownerBanners: editorialOwner,
        lang,
        pickText,
        siteMedia,
        tree: categories,
        pool: homePool,
        avoid: new Set(bento.map((t) => t.imageProductId).filter((id): id is string => !!id)),
      }),
    [editorialOwner, lang, siteMedia, categories, homePool, bento]
  );

  /** The movable sections, by id — drawn in the order `layout` gives. */
  const renderSection: Partial<Record<HomeSectionId, () => React.ReactNode>> = {
    categories: () => (!initialLoading ? <CategoryBento tiles={bento} /> : null),
    printer_finder: () => (!initialLoading && loadError == null ? <PrinterFinder /> : null),
    latest_products: () =>
      newProducts.length > 0 ? (
        <DeferredHomeSection ready={secondaryReady} fallback={<div aria-hidden="true" className="h-[330px]" />}>
          <Suspense fallback={<div aria-hidden="true" className="h-[330px]" />}>
            <LatestProducts latest={newProducts} pool={chipPool} chips={chips} />
          </Suspense>
        </DeferredHomeSection>
      ) : null,
    editorial_banners: () =>
      editorial.length > 0 ? (
        <DeferredHomeSection ready={secondaryReady} fallback={<EditorialPlaceholder count={editorial.length} />}>
          <Suspense fallback={<EditorialPlaceholder count={editorial.length} />}>
            <EditorialBanners cards={editorial} />
          </Suspense>
        </DeferredHomeSection>
      ) : null,
    // «متوفر الآن» mounts right after the first paint, NOT when scrolled to
    // (owner, 2026-11-18: «delayed very slow»): mounting is what sends its
    // per-catalog lists (src/lib/inStockShelf.ts), so they are back by the
    // time the visitor reaches it. Its card photos still load lazily.
    in_stock: () =>
      !initialLoading && loadError == null && categories.length > 0 ? (
        secondaryReady ? (
          <Suspense fallback={<div aria-hidden="true" className="h-[330px]" />}>
            <InStockNow tree={categories} />
          </Suspense>
        ) : (
          <div aria-hidden="true" className="h-[330px]" />
        )
      ) : null,
    services: () =>
      !initialLoading ? (
        <DeferredHomeSection ready={secondaryReady} fallback={<div aria-hidden="true" className="h-[296px] sm:h-[200px] lg:h-[180px]" />}>
          <Suspense fallback={<div aria-hidden="true" className="h-[296px] sm:h-[200px] lg:h-[180px]" />}>
            <ServicesGrid />
          </Suspense>
        </DeferredHomeSection>
      ) : null,
  };

  const catalogueEmpty =
    !initialLoading && loadError == null && newProducts.length === 0 && discountedProducts.length === 0;

  return (
    /**
     * `overflow-x: clip` lets a rail run to both screen edges without a
     * horizontal scrollbar — CLIP, not hidden: hidden would make this a
     * scroll container and silently kill `position: sticky` inside the page.
     * `data-home-v2` marks the page for the browser harness
     * (scripts/e2e-home-v2-shots.mjs).
     */
    <div data-home-v2 className="w-full overflow-x-clip bg-black text-text-secondary">
      {/* A hidden hero still leaves the fixed header its clearance. */}
      {sectionVisible('hero') ? (
        <Hero banners={heroBanners} loading={initialLoading} />
      ) : (
        <div aria-hidden="true" className="h-[132px] sm:h-[150px]" />
      )}

      {/* The black cap over the hero: the ticker, flush with its top edge and
          running the whole width of the screen — unchanged. */}
      <div className="relative z-30 -mt-7 rounded-t-2xl bg-black">
        {homeAds.length > 0 ? (
          <div className="rounded-t-2xl bg-surface/40 overflow-hidden">
            <Marquee speed={42}>
              <div className="flex items-center whitespace-nowrap py-2.5">
                {homeAds.map((ad) => (
                  <span key={ad.id} className="flex items-center text-[13px] text-text-secondary shrink-0">
                    <span className="px-6">{ad.text}</span>
                    <span aria-hidden className="w-1 h-1 rounded-full bg-gold/60 shrink-0" />
                  </span>
                ))}
              </div>
            </Marquee>
          </div>
        ) : initialLoading || settings == null ? (
          /* The ticker's own height (py-2.5 around a 13px line = 40px),
             reserved while /api/home is in flight — without it the sheet
             below moved 24px when the ads arrived — and kept when the answer
             never came (the error card below), so the failed state moves
             nothing either (P1c, measured). A loaded page WITHOUT ads keeps
             its 16px cap as before. */
          <div aria-hidden="true" className="h-10" />
        ) : (
          <div aria-hidden="true" className="h-4" />
        )}

        {/* The sections below the ticker sit on the page's own ground — ivory
            in the light theme, black in the dark one (src/index.css, THE TWO
            THEMES). Homepage v2 forced ivory here inside an otherwise black
            app; the owner asked for one theme everywhere instead. */}
        <div className="rounded-t-2xl bg-canvas pb-8 pt-5 text-text-primary lg:rounded-t-3xl lg:pt-10">
          {/* WIDE SCREENS USE THE WIDTH (owner, 2026-09-26: «في الشاشات الكبيرة
              يظهر هنالك فراغ كبير … اجعل الفراغ قليل جدا»). The column was capped
              at 1200 px, which left 360 px of empty cream on each side of a
              1920 px screen. Now it runs to 1920 px with 16/24/32 px gutters;
              the sections size themselves by proportion (bento rows, 12:5
              banners, more cards per rail), and the few text blocks keep their
              own measure. */}
          <div className="mx-auto flex max-w-[1920px] flex-col gap-8 px-4 sm:px-6 lg:gap-14 lg:px-8">
            {initialLoading ? (
              <div aria-hidden="true" className="flex flex-col gap-8">
                <div className="aspect-[2/1.1] rounded-2xl bg-surface-selected animate-pulse motion-reduce:animate-none sm:aspect-auto sm:h-[240px] lg:h-[380px] xl:h-[420px] 2xl:h-[480px]" />
                <div className="h-[128px] rounded-2xl bg-surface-selected animate-pulse motion-reduce:animate-none" />
              </div>
            ) : null}

            {!initialLoading && loadError != null ? (
              <ErrorState error={loadError} onRetry={fetchHome} />
            ) : null}

            {catalogueEmpty ? (
              <EmptyState
                icon={<PackageSearch aria-hidden="true" className="w-6 h-6" />}
                title={loc('لا توجد منتجات بعد', 'No products yet', 'هێشتا هیچ بەرهەمێک نییە')}
              />
            ) : null}

            {layout.map((section) => {
              if (!section.isVisible) return null;
              const body = renderSection[section.id]?.();
              return body ? <React.Fragment key={section.id}>{body}</React.Fragment> : null;
            })}

            <nav className="flex flex-wrap justify-center gap-4 text-sm">
              <a href="/iraq/printers">{loc('قارن أسعار الطابعات', 'Compare printer prices', 'نرخی چاپکەرەکان بەراورد بکە')}</a>
              <a href="/iraq/filament">{loc('أسعار الفلمنت بالكيلو', 'Filament prices per kg', 'نرخی فیلامێنت بۆ کیلۆ')}</a>
              <a href="/iraq/catalog">{loc('فهرس المنتجات', 'Product directory', 'پێڕستی بەرهەمەکان')}</a>
            </nav>
            {/* Right after the services, the page's last section — and only while the event runs. */}
            {winterSwitchOn && !initialLoading && loadError == null ? (
              <Suspense fallback={null}>
                <WinterStorySlot />
              </Suspense>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Reserve the same card geometry as the loaded editorial grid. */
function EditorialPlaceholder({ count }: { count: number }) {
  return <div aria-hidden="true" className={`grid gap-2 sm:gap-2.5 lg:gap-4 ${count > 1 ? 'grid-cols-2' : 'grid-cols-1'}`}>
    {Array.from({ length: count }, (_, index) => <div key={index} className="aspect-[16/10] sm:aspect-[16/9] lg:aspect-[12/5]" />)}
  </div>;
}
