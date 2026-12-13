import MotionCollection from '../components/motion/MotionCollection';
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useLanguage } from '../LanguageContext';
import { ArrowRight, ArrowLeft, PackageSearch } from 'lucide-react';
import { api, ApiProduct, ResolvedCategory, ProductsListResponse } from '../lib/api';
import Spinner from '../components/ui/Spinner';
import { IconButton } from '../components/ui/Button';
import { Skeleton } from '../components/ui/Skeleton';
import { ProductGridSkeleton } from '../components/ui/CardSkeletons';
import { ErrorState, EmptyState } from '../components/ui/AsyncStates';
import { readPageCache, writePageCache } from '../lib/pageCache';
import ProductCard from '../components/home/ProductCard';
import { availableFirst, cardHref, gridImageLoading, laterIsPreorder } from '../lib/productCard';
import { UNPRICED_TEXT } from '../lib/priceStatus';
import LiveSearch from '../components/search/LiveSearch';
import { SearchHead, resultHref, type SearchExtras } from '../components/search/searchKit';
import { takePrimedJson } from '../lib/bootFetch';

/** One page of the listing. The route's own ceiling (`limit` max 50). */
const PAGE_SIZE = 50;
/** The cards on a 360×800 phone's first screen: three rows of two under the 70 px bar. */
const FIRST_SCREEN_CARDS = 6;

export default function Products() {
  const { t, dir, loc } = useLanguage();
  const location = useLocation();
  const navigate = useNavigate();
  const queryParams = new URLSearchParams(location.search);
  const search = queryParams.get('search') || '';
  const category = queryParams.get('category') || '';

  /** What this page needs to paint: the grid, the resolved section name, and what the search understood. */
  type ProductsSnapshot = { products: ApiProduct[]; category: ResolvedCategory | null; extras?: SearchExtras };
  // Seed before the first paint, so Back restores the real grid and its
  // scroll height rather than painting skeletons before the mount effect.
  const [initialSnapshot] = useState(() => readPageCache<ProductsSnapshot>(`products:${search}|${category}`));

  const [products, setProducts] = useState<ApiProduct[]>(initialSnapshot?.products ?? []);
  /**
   * SMART SEARCH ON THE RESULTS PAGE (1.7): the same `nl=1` reading the panel
   * under the field showed, so «عرض كل النتائج» lists what the panel listed —
   * the understood chips (each removable), the exact or no-exact line, and
   * each card opening on the selection its code matched (`?v=`).
   */
  const [extras, setExtras] = useState<SearchExtras | null>(initialSnapshot?.extras ?? null);
  const [loading, setLoading] = useState(!initialSnapshot);
  const [error, setError] = useState<unknown>(null);
  /**
   * THREE STATES, NOT TWO — and that is what keeps the id off the screen.
   *
   * The heading used to print the URL parameter: «الفئة: cat_printers_fdm»,
   * which the owner photographed. There is now no branch in which the
   * parameter is rendered, because the parameter was never an answer.
   *
   *   undefined — not told yet (first paint, or a request in flight). The
   *               heading shows a placeholder rather than a guess.
   *   null      — the server looked and there is no such catalog: a deleted
   *               section, or a pre-taxonomy free-text token that still has
   *               real products behind it. The heading shows the plain word.
   *   an object — the name, localized.
   */
  const [categoryRef, setCategoryRef] = useState<ResolvedCategory | null | undefined>(initialSnapshot?.category);
  // Monotonic request id: when the query changes mid-flight, the stale
  // response is ignored so a previous query's results never flash in.
  const reqIdRef = useRef(0);
  const openingRequest = useRef<{ path: string; promise: Promise<ProductsListResponse> } | null>(null);
  /**
   * THE REST OF A LONG ANSWER. The grid asked for fifty and stopped there, so a
   * search for a brand with more products than that silently ended at fifty
   * with nothing to say there were more. `exhausted` is "the last page came
   * back short"; until then a «عرض المزيد» asks for the next fifty at the
   * route's `offset`, which keeps the search ranking across pages.
   */
  const [exhausted, setExhausted] = useState(!initialSnapshot || initialSnapshot.products.length < PAGE_SIZE);
  const [more, setMore] = useState<'idle' | 'loading' | 'error'>('idle');
  /**
   * WHAT IS IN THE SEARCH FIELD ON THIS PAGE. The results page had no field at
   * all — the header only exists on Home — so refining «H» into «H2D» meant
   * going back first. It starts as the query being shown and follows the URL
   * when the shopper searches again from here.
   */
  const [draft, setDraft] = useState(search);
  useEffect(() => setDraft(search), [search]);

  const fetchProducts = useCallback(async () => {
    const reqId = ++reqIdRef.current;
    /**
     * THE SAME QUERY, PAINTED FROM THE LAST ANSWER. «يرجع للوراء خلال ثواني
     * معدودة يضطر إلى تحميل الصفحة من جديد.» The key carries both parameters,
     * so coming back to «طابعات» shows «طابعات» and never the previous
     * section's grid. The request still goes out; the snapshot only decides
     * whether a skeleton is shown while it is in flight. src/lib/pageCache.ts.
     */
    const cacheKey = `products:${search}|${category}`;
    const snapshot = readPageCache<ProductsSnapshot>(cacheKey);
    if (snapshot) {
      setProducts(snapshot.products);
      setCategoryRef(snapshot.category);
      setExtras(snapshot.extras ?? null);
    } else {
      setExtras(null);
      // Reset on every query change, so a previous section's name can never sit
      // above a new section's grid.
      setCategoryRef(undefined);
    }
    setLoading(!snapshot);
    setError(null);
    setMore('idle');
    try {
      const params = new URLSearchParams();
      if (search) params.set('search', search);
      if (category) params.set('category', category);
      params.set('limit', String(PAGE_SIZE));
      // The same order as src/lib/bootFetch.ts productsOpeningPath, so the primed read is this one.
      if (search) params.set('nl', '1');
      const path = `/api/products?${params.toString()}`;
      // StrictMode's effect replay shares the opening promise; after it
      // settles every refresh/query change still requests current prices.
      if (openingRequest.current?.path !== path) {
        openingRequest.current = { path, promise: takePrimedJson<ProductsListResponse>(path) ?? api.get<ProductsListResponse>(path) };
      }
      const data = await openingRequest.current.promise;
      if (reqIdRef.current !== reqId) return;
      const resolved = category ? data.category ?? null : null;
      const said: SearchExtras = { understood: data.understood, exact: data.exact, exact_miss: data.exact_miss, matched: data.matched };
      setProducts(data.products || []);
      setExhausted((data.products || []).length < PAGE_SIZE);
      setCategoryRef(resolved);
      setExtras(said);
      writePageCache(cacheKey, { products: data.products || [], category: resolved, extras: said });
    } catch (err) {
      console.error(err);
      if (reqIdRef.current !== reqId) return;
      // A snapshot already on screen is a real answer the server gave for this
      // exact query; an error card that replaces it is a worse one.
      if (snapshot) return;
      setError(err);
      // A failed request must not leave the heading pulsing for ever behind
      // the error card.
      setCategoryRef(null);
    } finally {
      if (reqIdRef.current === reqId) { openingRequest.current = null; setLoading(false); }
    }
  }, [search, category]);

  useEffect(() => {
    fetchProducts();
    return () => {
      // Unmount: invalidate any in-flight request.
      reqIdRef.current += 1;
    };
  }, [fetchProducts]);

  const loadMore = async () => {
    const reqId = reqIdRef.current;
    setMore('loading');
    try {
      const params = new URLSearchParams();
      if (search) params.set('search', search);
      if (category) params.set('category', category);
      params.set('limit', String(PAGE_SIZE));
      if (search) params.set('nl', '1');
      params.set('offset', String(products.length));
      const data = await api.get<ProductsListResponse>(`/api/products?${params.toString()}`);
      // A new query started while this page was in flight: it is not ours.
      if (reqIdRef.current !== reqId) return;
      const next = data.products || [];
      // The next page carries the matched selections of ITS products.
      if (data.matched) setExtras((x) => ({ ...x, matched: { ...x?.matched, ...data.matched } }));
      setProducts((have) => {
        const seen = new Set(have.map((p) => p.id));
        return [...have, ...next.filter((p) => !seen.has(p.id))];
      });
      setExhausted(next.length < PAGE_SIZE);
      setMore('idle');
    } catch (err) {
      console.error(err);
      if (reqIdRef.current === reqId) setMore('error');
    }
  };

  // The word above the heading — «القسم», the same word «تصفّح حسب القسم» uses
  // on the board the customer just tapped. One shop, one word for one thing.
  const kicker = search ? t('search') : category ? loc('القسم', 'Category', 'بەش') : '';
  const heading = search
    ? search
    : category
    ? categoryRef
      ? loc(categoryRef.name_ar, categoryRef.name_en || categoryRef.name_ar, categoryRef.name_ckb)
      : // Resolved, and there is nothing to name. The honest word, never the id.
        loc('القسم', 'Category', 'بەش')
    : // There is no `products` key in translations.ts, so `t('products' as any)`
      // returned undefined and every Arabic and Kurdish shopper read the
      // English word "Products" at the top of the catalogue.
      loc('كل المنتجات', 'All products', 'هەموو بەرهەمەکان');
  const headingPending = !!category && !search && categoryRef === undefined;

  /**
   * «الأولوية بصريًا لمنتجات البيع المباشر والمتوفرة». Outside search (where
   * the server's relevance ranking is the order), what can be bought for
   * direct sale today comes first — a STABLE partition, so each group keeps
   * the shop's own order — and a quiet divider names the second group.
   */
  const ordered = search ? { items: products, splitAt: -1, unpricedAt: -1 } : availableFirst(products);
  const laterLabel = laterIsPreorder(ordered)
      ? loc('بطلب مسبق', 'Pre-order', 'بە پێش-داواکاری')
      : loc('ليست في المخزون الآن', 'Not in stock right now', 'ئێستا لە کۆگادا نییە');

  return (
    <div className="w-full pb-24 text-text-secondary min-h-screen">
      <div className="sticky top-0 z-40 lv-canvas border-b border-border-subtle px-4 py-2.5 flex items-center gap-3">
        {/* 44px, because a finger is expected here, and `shrink-0` because the
            heading beside it is the thing that gives way — never the way back. */}
        <IconButton
          variant="secondary"
          onClick={() => {
            navigate(-1);
          }}
          label={loc('رجوع', 'Back', 'گەڕانەوە')}
          icon={dir === 'rtl' ? <ArrowRight className="w-5 h-5" /> : <ArrowLeft className="w-5 h-5" />}
        />
        {search ? (
          <>
            {/* The page still has a heading for a screen reader; the field IS
                the heading visually, holding the words that were searched. */}
            <h1 className="sr-only">{`${loc('نتائج البحث', 'Search results', 'ئەنجامەکانی گەڕان')}: ${search}`}</h1>
            <LiveSearch
              value={draft}
              onChange={setDraft}
              onSubmit={(query) =>
                // REPLACE, so the back button leaves search the way it came
                // rather than stepping through every refinement.
                navigate(`/products?search=${encodeURIComponent(query)}`, { replace: true })
              }
              size="compact"
              tone="bar"
              openOnFocus={false}
              className="min-w-0 flex-1"
            />
          </>
        ) : (
        /* `min-w-0` on the flex CHILD is what makes `truncate` work at all:
            without it the item's automatic minimum size is its content, the row
            overflows instead of truncating, and in RTL it is the back button
            that leaves the screen. */
        <div className="min-w-0 flex-1">
          {kicker && <span className="block text-[11px] font-medium text-text-muted leading-tight truncate">{kicker}</span>}
          {headingPending ? (
            // The name is one round trip away. A placeholder is the honest
            // stand-in; printing the id was the bug, and flashing a wrong word
            // would be a smaller version of the same lie. Skeleton honours
            // prefers-reduced-motion by not animating.
            <Skeleton className="h-5 w-40 mt-0.5" />
          ) : (
            <h1 className="text-text-primary font-bold text-lg leading-tight truncate">{heading}</h1>
          )}
        </div>
        )}
      </div>

      <div className="p-4">
        {search && extras && !error && (
          <SearchHead
            a={extras}
            count={products.length}
            // A removed chip is the search without its words — a REPLACE, like every refinement here —
            // in the same section: only that constraint goes, never the category the page was opened in.
            onDrop={(text) => {
              const next = new URLSearchParams();
              if (text) next.set('search', text);
              if (category) next.set('category', category);
              const rest = next.toString();
              navigate(rest ? `/products?${rest}` : '/products', { replace: true });
            }}
            className="mb-3"
          />
        )}
        <MotionCollection version={ordered.items.map((p) => p.id).join(',')}>
        {loading && products.length === 0 ? (
          <ProductGridSkeleton count={8} density="compact" className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 sm:gap-3 lg:grid-cols-4 xl:grid-cols-5" />
        ) : error != null ? (
          <ErrorState error={error} onRetry={fetchProducts} />
        ) : !loading && products.length === 0 ? (
          <EmptyState
            icon={<PackageSearch aria-hidden="true" className="w-6 h-6" />}
            title={loc('لا توجد منتجات', 'No products found', 'هیچ بەرهەمێک نەدۆزرایەوە')}
            description={
              search || category
                ? loc('جرّب كلمة بحث أو فئة أخرى.', 'Try a different search or category.', 'وشەیەکی تر یان هاوپۆلێکی تر تاقی بکەوە.')
                : undefined
            }
          />
        ) : (
          <div className="relative">
            {/* Refetch with data already on screen: keep the content visible,
                dim it, and show a small delayed spinner — no full takeover. */}
            {loading && (
              <div className="absolute inset-x-0 top-8 z-10 flex justify-center pointer-events-none">
                <Spinner size="md" className="bg-surface-raised rounded-full p-2 shadow-lg" />
              </div>
            )}
          {/* The cards' names are <h3> (ProductCard, shared with the home shelves under their <h2>): this unseen
              <h2> keeps the outline h1 → h2 → h3 for a screen reader's heading list (Lighthouse heading-order). */}
          <h2 className="sr-only">{loc('قائمة المنتجات', 'Product list', 'لیستی بەرهەمەکان')}</h2>
          <div
            aria-busy={loading}
            className={`grid grid-cols-2 gap-2.5 sm:grid-cols-3 sm:gap-3 lg:grid-cols-4 xl:grid-cols-5 transition-opacity ${loading ? 'opacity-50 pointer-events-none' : ''}`}
          >
            {/* ONE CARD (CATALOG_DISCOVERY §4): the grid renders the shop's
                compact ProductCard — two to a row on a phone — instead of a
                second copy of it. The card links a composition row to where
                it can be bought (§10, /bundles/<slug>) and every
                other row to its product page (src/lib/productCard.ts). */}
            {ordered.items.map((p, i) => (
              <React.Fragment key={p.id}>
                {(i === ordered.splitAt || i === ordered.unpricedAt) && (
                  <div role="separator" className="col-span-full flex items-center gap-3 pb-0.5 pt-2 text-[12px] font-bold text-text-muted">
                    <span className="h-px flex-1 bg-border-subtle" />
                    {/* Catalog-only products (rows 239-240) close the list under their own
                        label — never a stock word over items whose stock is not set. */}
                    <span>{i === ordered.unpricedAt ? loc(UNPRICED_TEXT.ar, UNPRICED_TEXT.en, UNPRICED_TEXT.ckb) : laterLabel}</span>
                    <span className="h-px flex-1 bg-border-subtle" />
                  </div>
                )}
                <div className="flex" data-motion-key={p.id}><ProductCard p={p} density="compact" compareToggle {...gridImageLoading(i, FIRST_SCREEN_CARDS)} href={resultHref(cardHref(p), p, extras)} /></div>
              </React.Fragment>
            ))}
          </div>
          {!exhausted && !loading && (
            <div className="mt-5 flex justify-center">
              <button
                type="button"
                onClick={loadMore}
                disabled={more === 'loading'}
                aria-busy={more === 'loading'}
                className="lv-button lv-button-secondary px-5 text-[13px]"
              >
                {more === 'loading' && <Spinner size="sm" />}
                {more === 'error' ? t('retry') : loc('عرض المزيد', 'Load more', 'زیاتر پیشان بدە')}
              </button>
            </div>
          )}
          </div>
        )}
        </MotionCollection>
      </div>
    </div>
  );
}
