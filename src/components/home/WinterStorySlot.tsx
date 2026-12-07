/**
 * «مهرجان الشتاء» — the home page's slot for the winter story (DECISIONS row 386).
 *
 * Fetched by src/pages/Home.tsx only while the stored switch is on. It renders
 * nothing outside the event's window (`useWinterEvent`, the server's own rule),
 * and nothing is fetched for the story until the slot is within 400 px of the
 * viewport (IntersectionObserver only — unlike `DeferredHomeSection`, which
 * mounts everything after the first paint), so a visitor who never scrolls to
 * the bottom never downloads it.
 */
import React, { Suspense, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useWinterEvent } from '../../hooks/useWinterEvent';
import { useLanguage } from '../../LanguageContext';
import { useTheme } from '../../lib/theme';

const WinterStory = React.lazy(() => import('./WinterStory'));

export default function WinterStorySlot() {
  const event = useWinterEvent();
  const active = event !== null;
  const { lang } = useLanguage();
  const { theme } = useTheme();
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!active || !node || near) return;
    if (typeof IntersectionObserver === 'undefined') { setNear(true); return; }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) { setNear(true); observer.disconnect(); }
    }, { root: node.closest('#main-scroll-container'), rootMargin: '400px 0px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [active, near]);
  if (!active) return null;
  return (
    <div ref={ref} data-winter-story-slot={near ? 'ready' : 'waiting'} className="min-h-[1px]">
      {near ? (
        <Suspense fallback={<div aria-hidden="true" className="h-[200px]" />}>
          {/* The approved scroll story (product links /product/snapmaker-u1 and /product/bambu-lab-a1 by default);
              its copy names the served free-delivery minimum. Reduced motion: drawn in its final state. */}
          <WinterStory lang={lang} theme={theme} LinkComponent={Link} freeDeliveryMinIqd={event?.freeDeliveryMinIqd} />
        </Suspense>
      ) : null}
    </div>
  );
}
