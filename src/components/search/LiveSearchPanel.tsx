/**
 * THE PANEL THAT GROWS OUT OF THE SEARCH FIELD — its animated container only.
 *
 * The field, the request, the grey word, the rows and the keyboard all stay
 * in ./LiveSearch.tsx (tests/liveSearchGhost.test.ts pins them there). What
 * lives here is the part that needs the animation library: the surface that
 * grows DOWNWARD from the field's edge with the house spring, follows its
 * rows as they change height, and goes back the way it came. It is a lazy
 * chunk requested the moment the field is touched or focused (`LiveSearch`
 * arms it on `pointerdown`/`focus`), so the header's first paint carries the
 * input and not the motion behind a panel nobody has opened yet.
 *
 * `m` + <MotionFeatures>, not the `motion` proxy: src/lib/motionFeatures.tsx.
 * Under reduced motion it cross-fades and sizes instantly, as before.
 */
import React, { useLayoutEffect, useRef, useState } from 'react';
import { AnimatePresence } from 'motion/react';
import * as Motion from 'motion/react-m';
import { CROSS_FADE, useMotion } from '../../lib/motion';
import { MotionFeatures, useMotionFeaturesFailed } from '../../lib/motionFeatures';
import CardPrice from '../CardPrice';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { Skeleton } from '../ui/Skeleton';
import { useLanguage } from '../../LanguageContext';
import { FilamentShortcut, RowNote, SearchEmpty, SearchFailed, SearchHead, SearchSections, resultHref } from './searchKit';

/** What the panel hands the field: everything a row says beyond its name and photo. */
function Loading() {
  return (
    <div aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex min-h-[60px] items-center gap-3 px-2 py-1.5">
          <Skeleton className="h-12 w-12 shrink-0 rounded-lg" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-3.5 w-3/5" />
            <Skeleton className="h-3 w-1/4" />
          </div>
        </div>
      ))}
    </div>
  );
}

function AllResults() {
  const { dir, loc } = useLanguage();
  const Forward = dir === 'rtl' ? ArrowLeft : ArrowRight;
  return (
    <button
      type="submit"
      className="flex min-h-11 w-full items-center justify-between gap-3 border-t border-border-subtle px-4 text-[13px] font-semibold text-text-secondary transition-colors hover:bg-white/[0.04] hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus"
    >
      <span className="truncate">{loc('عرض كل النتائج', 'See all results', 'هەمووی ببینە')}</span>
      <Forward className="h-4 w-4 shrink-0" aria-hidden="true" />
    </button>
  );
}

const KIT = { CardPrice, Loading, AllResults, Filament: FilamentShortcut, Head: SearchHead, Note: RowNote, href: resultHref, Sections: SearchSections, Empty: SearchEmpty, Failed: SearchFailed };
export type SearchKit = typeof KIT;

export interface LiveSearchPanelProps {
  /** The field has text and the panel is open. */
  shown: boolean;
  /**
   * The listbox and its footer, rendered by the field — handed the card's
   * price block, which rides in THIS chunk: the rows only exist inside the
   * panel, so the price (and its «السعر غير متوفر حالياً», DECISIONS rows
   * 239-240) arrives with them in one commit and never flashes blank, while
   * the header's first paint carries no price code at all. The same goes for
   * what smart search 1.7 adds (./searchKit.tsx): the understood chips, the
   * exact line, the row availability and the `?v=` link — none of it is in
   * the entry.
   */
  children: (kit: SearchKit) => React.ReactNode;
}

export default function LiveSearchPanel({ shown, children }: LiveSearchPanelProps) {
  const m = useMotion();
  const atRest = useMotionFeaturesFailed();
  const contentRef = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | 'auto'>('auto');

  // The panel's height follows its rows, so a new answer grows or shrinks it
  // instead of snapping.
  useLayoutEffect(() => {
    const el = contentRef.current;
    if (!shown || !el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setHeight(el.offsetHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, [shown]);

  return (
    <MotionFeatures>
      <AnimatePresence>
        {shown && (
          <Motion.div
            key="panel"
            data-testid="search-panel"
            // Grows DOWN out of the field's edge and goes back the way it came.
            initial={atRest ? false : m.reduced ? { opacity: 0 } : { opacity: 0, height: 0 }}
            animate={{ opacity: 1, height }}
            exit={m.reduced ? { opacity: 0 } : { opacity: 0, height: 0 }}
            transition={m.reduced ? { ...CROSS_FADE, height: { duration: 0 } } : m.spring('ui')}
            // Keeps the caret in the field while a row is tapped.
            onMouseDown={(e) => e.preventDefault()}
            className="material pointer-events-auto absolute inset-x-0 top-full z-20 mt-2 overflow-hidden rounded-lg border border-border-subtle shadow-lg"
          >
            <div ref={contentRef}>{children(KIT)}</div>
          </Motion.div>
        )}
      </AnimatePresence>
    </MotionFeatures>
  );
}
