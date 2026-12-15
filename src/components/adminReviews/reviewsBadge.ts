import { useEffect, useSyncExternalStore } from 'react';
import { api } from '../../lib/api';

/**
 * «المراجعات» in the sidebar — how many reviews wait for a gift / reward decision
 * (GET /api/reviews/admin/badge, any admin; a count only — the gift queue's «بانتظار القرار» tab).
 * The price-report badge's shape (../adminPriceReports/reportsBadge.ts): one store, one timer while anyone
 * listens and the tab is visible; the reviews page hands over the same count whenever its queue loads
 * (`primeReviewsBadge`), so a decision there moves the badge at once.
 */
const POLL_MS = 60_000;
let snapshot: number | null = null;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let inflight: Promise<void> | null = null;

function publish(n: number) {
  snapshot = n;
  for (const l of listeners) l();
}

export function refreshReviewsBadge(): Promise<void> {
  if (inflight) return inflight;
  inflight = api
    .get<{ waiting: number }>('/api/reviews/admin/badge', { mascot: 'silent' })
    .then((d) => publish(Number(d.waiting) || 0))
    // A missed poll keeps the last number: a badge blinking to zero would say nothing waits.
    .catch(() => undefined)
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** The reviews page's own count of waiting gift reviews (its queue answer's `counts.submitted`). */
export function primeReviewsBadge(n: number | null | undefined): void {
  if (typeof n === 'number' && Number.isFinite(n) && n >= 0 && n !== snapshot) publish(n);
}

function onVisible() {
  if (document.visibilityState === 'visible') void refreshReviewsBadge();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    timer = setInterval(() => {
      if (document.visibilityState === 'visible') void refreshReviewsBadge();
    }, POLL_MS);
    document.addEventListener('visibilitychange', onVisible);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      if (timer) clearInterval(timer);
      timer = null;
      document.removeEventListener('visibilitychange', onVisible);
    }
  };
}

/** Reviews waiting for a gift decision (0 until the first answer). */
export function useReviewsBadge(): number {
  const value = useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => null
  );
  useEffect(() => {
    if (snapshot === null) void refreshReviewsBadge();
  }, []);
  return value ?? 0;
}
