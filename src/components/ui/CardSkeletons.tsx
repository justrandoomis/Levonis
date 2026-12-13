import { Skeleton, SkeletonGroup } from './Skeleton';

/**
 * THE CARD, GRID, CART AND BUNDLE SKELETONS, apart from the base blocks in
 * ./Skeleton. Only lazily loaded pages draw these, while ./Skeleton is in the
 * entry chunk (App's product-detail fallback), so keeping them there shipped
 * them to every first visit (PageSpeed round 2026-12-13, the 70 KB entry
 * budget of tests/bundleBudget.test.ts). Same components, same markup.
 */

/**
 * Mirrors the storefront product card (src/components/home/ProductCard.tsx).
 * `regular`: square image, two title lines, one price line. `compact`: the
 * compact card's exact geometry — 6:5 photo in its 4 px tray, 34 px name box, the knowledge
 * line's row, the price row, the member row and the availability row — so the real card
 * replaces it without a single pixel of shift (280 px tall at 174 px wide).
 */
export function ProductCardSkeleton({
  className = '',
  density = 'regular',
}: {
  className?: string;
  density?: 'regular' | 'compact';
}) {
  if (density === 'compact') {
    return (
      <div
        aria-hidden="true"
        data-product-card-skeleton="compact"
        className={`flex flex-col overflow-hidden rounded-xl border border-border-subtle bg-surface ${className}`}
      >
        <div className="mx-1 mt-1 aspect-[6/5] rounded-lg bg-surface-selected animate-pulse motion-reduce:animate-none" />
        <div className="flex flex-1 flex-col px-2.5 pb-2.5 pt-[9px]">
          <div className="flex h-[34px] flex-col justify-center gap-1.5">
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-2/3" />
          </div>
          {/* The knowledge line's row (spec §G.5), reserved on every compact card. */}
          <div className="mt-0.5 flex h-4 items-center">
            <Skeleton className="h-2.5 w-3/4" />
          </div>
          <div className="mt-1.5 flex h-5 items-center">
            <Skeleton className="h-3.5 w-24" />
          </div>
          <div className="mt-px flex h-[15px] items-center">
            <Skeleton className="h-2.5 w-20" />
          </div>
          <div className="mt-auto flex h-[22px] items-end">
            <Skeleton className="h-3 w-16" />
          </div>
        </div>
      </div>
    );
  }
  return (
    <div
      aria-hidden="true"
      className={`bg-surface border border-border-subtle rounded-xl overflow-hidden flex flex-col ${className}`}
    >
      <div className="aspect-square bg-surface-selected animate-pulse motion-reduce:animate-none" />
      <div className="p-3 flex flex-col flex-1 gap-2">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-2/3" />
        <div className="mt-auto pt-2">
          <Skeleton className="h-4 w-20" />
        </div>
      </div>
    </div>
  );
}

/** Mirrors the storefront product grid layout. */
export function ProductGridSkeleton({
  count = 8,
  className = 'grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4',
  density = 'regular',
}: {
  count?: number;
  className?: string;
  density?: 'regular' | 'compact';
}) {
  return (
    <SkeletonGroup className={className}>
      {Array.from({ length: count }, (_, i) => (
        <ProductCardSkeleton key={i} density={density} />
      ))}
    </SkeletonGroup>
  );
}

/** Mirrors the horizontal product row on Home (w-[180px] md:w-[200px] cards). */
export function ProductRowSkeleton({ count = 4 }: { count?: number }) {
  return (
    <SkeletonGroup className="flex gap-4 overflow-hidden pb-4">
      {Array.from({ length: count }, (_, i) => (
        <ProductCardSkeleton key={i} className="w-[180px] md:w-[200px] shrink-0" />
      ))}
    </SkeletonGroup>
  );
}

/** Mirrors the Cart list — the clay lines tray on the canvas (Cart.tsx, `lv-surface mx-4 mt-4`):
    group header + item rows (checkbox, 100px image, lines). */
export function CartSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <SkeletonGroup className="lv-surface mx-4 mt-1 overflow-hidden pb-4">
      <div className="px-4 py-3" aria-hidden="true">
        <Skeleton className="h-5 w-28" />
      </div>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="px-4 py-2 flex gap-3" aria-hidden="true">
          <div className="pt-8 shrink-0">
            <Skeleton className="w-[22px] h-[22px] rounded-full" />
          </div>
          <Skeleton className="w-[100px] h-[100px] rounded-lg shrink-0" />
          <div className="flex-1 flex flex-col gap-2 pt-1">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-5 w-24 mt-1" />
            {/* The journey chip and, on a printer line, the collapsed
                "Extended Warranty" disclosure (36px) — mirrored so the row
                keeps its height when the line turns out to be a printer. */}
            <Skeleton className="h-9 w-40 rounded-lg" />
            <div className="flex items-center justify-between mt-auto">
              <Skeleton className="h-8 w-24" />
              <Skeleton className="h-8 w-14" />
            </div>
          </div>
        </div>
      ))}
    </SkeletonGroup>
  );
}

/**
 * Mirrors the bundle card (src/pages/Bundles.tsx): square cover, two title
 * lines, the included-items strip, and TWO price lines — the bundle price and
 * the struck component total beneath it. A one-line price skeleton under a
 * two-line price block is a jump on every card in the grid.
 */
export function BundleCardSkeleton({ className = '' }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={`bg-surface border border-border-subtle rounded-xl overflow-hidden flex flex-col ${className}`}
    >
      <div className="aspect-square bg-surface-selected animate-pulse motion-reduce:animate-none" />
      <div className="p-3 flex flex-col flex-1 gap-2">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-2/3" />
        <div className="flex gap-1.5 pt-1">
          {Array.from({ length: 3 }, (_, i) => (
            <Skeleton key={i} className="w-8 h-8 rounded-lg" />
          ))}
        </div>
        <div className="mt-auto pt-2 flex flex-col gap-1.5">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-3 w-16" />
        </div>
      </div>
    </div>
  );
}

/** Mirrors the bundle grid layout of src/pages/Bundles.tsx. */
export function BundleGridSkeleton({
  count = 6,
  className = 'grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4',
}: {
  count?: number;
  className?: string;
}) {
  return (
    <SkeletonGroup className={className}>
      {Array.from({ length: count }, (_, i) => (
        <BundleCardSkeleton key={i} />
      ))}
    </SkeletonGroup>
  );
}

/**
 * Mirrors the bundle detail page: hero, title, price block, the "what is
 * inside" list (four component rows) and the sticky purchase bar's height.
 */
export function BundleDetailSkeleton() {
  return (
    <SkeletonGroup className="w-full">
      <div aria-hidden="true" className="h-64 sm:h-80 bg-surface-selected animate-pulse motion-reduce:animate-none" />
      <div className="p-4 space-y-4">
        <Skeleton className="h-6 w-2/3" />
        <Skeleton className="h-4 w-1/3" />
        <div className="bg-surface border border-border-subtle rounded-2xl p-4 space-y-2">
          <Skeleton className="h-7 w-32" />
          <Skeleton className="h-4 w-40" />
        </div>
        <div className="space-y-2">
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="flex items-center gap-3 bg-surface border border-border-subtle rounded-xl p-3">
              <Skeleton className="w-12 h-12 rounded-lg shrink-0" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-4 w-2/3" />
                <Skeleton className="h-3 w-1/3" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </SkeletonGroup>
  );
}
