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
import { useWinterEvent } from '../../hooks/useWinterEvent';

const WinterStory = React.lazy(() => import('./WinterStory'));

export default function WinterStorySlot() {
  const active = useWinterEvent() !== null;
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!active || !node || near) return;
    if (typeof IntersectionObserver === 'undefined') { setNear(true); return; }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) { setNear(true); observer.disconnect(); }
    }, { rootMargin: '400px 0px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [active, near]);
  if (!active) return null;
  return (
    <div ref={ref} data-winter-story-slot={near ? 'ready' : 'waiting'} className="min-h-[1px]">
      {near ? (
        <Suspense fallback={<div aria-hidden="true" className="h-[200px]" />}>
          <WinterStory />
        </Suspense>
      ) : null}
    </div>
  );
}
