import { useEffect, useSyncExternalStore } from 'react';
import { api } from '../../lib/api';

/**
 * «شكاوى الأسعار» in the sidebar — how many reports nobody has looked at yet
 * (GET /api/admin/price-reports/badge, any admin; a count only). The services
 * badge's shape (src/components/adminTradeIn/servicesBadge.ts): one store, one
 * timer while anyone listens and the tab is visible; a decision on the page
 * asks for a refresh.
 */
const POLL_MS = 60_000;
let snapshot: number | null = null;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let inflight: Promise<void> | null = null;

export function refreshPriceReportsBadge(): Promise<void> {
  if (inflight) return inflight;
  inflight = api
    .get<{ new: number }>('/api/admin/price-reports/badge', { mascot: 'silent' })
    .then((d) => {
      snapshot = Number(d.new) || 0;
      for (const l of listeners) l();
    })
    // A missed poll keeps the last number: a badge blinking to zero would say nothing waits.
    .catch(() => undefined)
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

function onVisible() {
  if (document.visibilityState === 'visible') void refreshPriceReportsBadge();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    timer = setInterval(() => {
      if (document.visibilityState === 'visible') void refreshPriceReportsBadge();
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

/** New price reports waiting (0 until the first answer). */
export function usePriceReportsBadge(): number {
  const value = useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => null
  );
  useEffect(() => {
    if (snapshot === null) void refreshPriceReportsBadge();
  }, []);
  return value ?? 0;
}
