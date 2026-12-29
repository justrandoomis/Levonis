/**
 * First-party, short-lived attribution for «لك». No new identifiers, storage,
 * query parameters, guest measurements or per-second network requests.
 */
import { useEffect, useMemo, useRef } from 'react';
import { useAuth } from '../../../AuthContext';
import { currentApiSessionEpoch } from '../../../lib/api';
import { qualifyImpression, type VideoReading } from './feedPlayback';

interface Receipt {
  viewer: string;
  epoch: number;
  generation: number;
  expires: number;
  post: string;
  token: string;
  clip?: string;
}
interface Signals {
  impressionAt?: number;
  loadMs?: number;
  detail?: true;
  photo?: true;
  share?: true;
  video?: VideoReading;
}
export interface ProjectMetrics {
  photo: () => void;
  share: () => void;
  video: (reading: VideoReading) => void;
  flush: () => void;
}
const pending = new Map<string, Signals>();
// Only opaque per-exposure keys pass through router state. A direct visit,
// a reload, or a different account cannot start measuring a project.
const recent = new Map<string, Receipt>();
let epoch = -1;
let generation = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

function permitted() {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return false;
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
  return !nav.globalPrivacyControl && nav.doNotTrack !== '1';
}

function resetTimer() {
  clearTimeout(timer);
  timer = undefined;
  if (typeof window !== 'undefined') window.removeEventListener('pagehide', flushFeedMetrics);
}

export function forgetFeedMetrics() {
  resetTimer();
  pending.clear();
  recent.clear();
  generation++;
  epoch = currentApiSessionEpoch();
}

function flushFeedMetrics() {
  resetTimer();
  if (!permitted() || epoch !== currentApiSessionEpoch()) return forgetFeedMetrics();
  if (!pending.size) return;
  const now = performance.now();
  const events = Array.from(pending, ([token, { impressionAt, ...signals }]) => ({
    token, ...signals,
    ...(impressionAt !== undefined && { impressionDelayMs: Math.min(6000, Math.max(0, Math.round(now - impressionAt))) }),
  }));
  pending.clear();
  try {
    // No automatic retry queue. A delayed receipt expires on the server.
    void fetch('/api/community/feed/events', {
      method: 'POST', credentials: 'same-origin', keepalive: true, referrerPolicy: 'no-referrer',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events }),
    }).catch(() => {});
  } catch { /* best effort */ }
}

function enqueue(source: Receipt, patch: Signals) {
  if (!permitted() || source.epoch !== currentApiSessionEpoch() || source.generation !== generation || Date.now() >= source.expires) return;
  if (patch.video) {
    // Keep two clips in a fast swipe from combining a duration and a
    // playback mark from different media in the same receipt.
    source.clip ??= patch.video.mediaId;
    if (source.clip !== patch.video.mediaId) return;
  }
  if (source.epoch !== epoch) {
    resetTimer();
    pending.clear();
    epoch = source.epoch;
  }
  const previous = pending.get(source.token);
  pending.set(source.token, { ...previous, ...patch });
  if (pending.size >= 12) return flushFeedMetrics();
  if (timer === undefined) {
    timer = setTimeout(flushFeedMetrics, 3000);
    window.addEventListener('pagehide', flushFeedMetrics);
  }
}

function receipt(viewer: string | undefined, post: string, token?: string): Receipt | undefined {
  if (!viewer || viewer === 'guest' || !token || !permitted()) return;
  return { viewer, post, token, epoch: currentApiSessionEpoch(), generation, expires: Date.now() + 3_600_000 };
}

export function trackFeedLoad(viewer: string | undefined, token: string | undefined, elapsedMs: number) {
  const source = receipt(viewer, '', token);
  if (source && Number.isFinite(elapsedMs)) enqueue(source, { loadMs: Math.max(0, Math.min(60_000, Math.round(elapsedMs))) });
}

/** Both the card and the playing clip must actually be on screen. */
export function observeFeedVisibility(node: Element, onChange: (visible: boolean) => void) {
  if (typeof IntersectionObserver === 'undefined') return;
  let inView = false;
  const update = () => onChange(inView && document.visibilityState === 'visible');
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      inView = entry.isIntersecting && entry.intersectionRatio >= 0.5;
      update();
    }
  }, { threshold: 0.5 });
  observer.observe(node);
  document.addEventListener('visibilitychange', update);
  return () => {
    observer.disconnect();
    document.removeEventListener('visibilitychange', update);
    onChange(false);
  };
}

export function useFeedMetrics(post: string, token?: string) {
  const viewer = useAuth().user?.id;
  const ref = useRef<HTMLElement | null>(null);
  const source = useMemo(() => receipt(viewer, post, token), [viewer, post, token]);
  useEffect(() => {
    if (!source || !ref.current) return;
    for (const [key, item] of recent) {
      if (item.epoch !== source.epoch || item.viewer !== source.viewer || item.expires <= Date.now()) recent.delete(key);
    }
    recent.set(source.token, source);
    if (recent.size > 128) recent.delete(recent.keys().next().value!);
    const qualify = qualifyImpression(() => {
      if (document.visibilityState === 'visible') enqueue(source, { impressionAt: performance.now() });
    });
    return observeFeedVisibility(ref.current, qualify);
  }, [source]);
  return {
    ref,
    state: source ? { feedSource: source.token } : undefined,
    share: source ? () => enqueue(source, { share: true }) : undefined,
  };
}

/** Attribute details only once the correct project really loaded. */
export function useProjectMetrics(post: string | undefined, state: unknown) {
  const viewer = useAuth().user?.id;
  const key = (state as { feedSource?: unknown } | null)?.feedSource;
  const prior = typeof key === 'string' ? recent.get(key) : undefined;
  const source = prior && prior.viewer === viewer && prior.post === post && prior.epoch === currentApiSessionEpoch()
    && prior.generation === generation && prior.expires > Date.now() && permitted() ? prior : undefined;
  useEffect(() => {
    if (!source) return;
    const opened = () => {
      if (document.visibilityState === 'visible') {
        enqueue(source, { detail: true });
        document.removeEventListener('visibilitychange', opened);
      }
    };
    document.addEventListener('visibilitychange', opened);
    opened();
    return () => document.removeEventListener('visibilitychange', opened);
  }, [source]);
  return useMemo<ProjectMetrics | undefined>(() => source && ({
    share: () => enqueue(source, { share: true }),
    photo: () => enqueue(source, { photo: true }),
    video: video => enqueue(source, { video }),
    flush: flushFeedMetrics,
  }), [source]);
}
