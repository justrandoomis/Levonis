/**
 * ONE LIST OF THE COMMUNITY PAGE — products, stores or requests — a page at a
 * time, for one search term.
 *
 * THE PAGES ARE REMEMBERED FOR TWO MINUTES, per viewer, kind and term. The
 * page is a place people leave and come back to: a card opens a store or a
 * product, and Back used to land on a spinner and the first twenty rows again,
 * with whatever «عرض المزيد» had loaded gone. A short memory brings back the
 * list they left. It is keyed by the viewer because a list carries per-viewer
 * facts (`following`), and a guest's answer must not survive into a session.
 *
 * A response for a key that is no longer the one on screen is dropped — a fast
 * typist's first search must not overwrite their last.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { communityHubApi, type FeedKind, type Page, type RequestFilters, type StoreFilters } from './api';
import { socialApi, type FeedRanking, type FeedScope } from '../social/api';
import { feedApi } from '../feed/api';
import { ApiError } from '../../../lib/api';
import type { CreatorSort, FeedFrom } from '../../../../packages/contracts/src/communityFilters';
import { FRESH_MS, forgetCommunityFeed, type FeedEntry as Entry } from './feedCache';
import { appendRows, changeVisibility, forgetPage, freshPage, pageKey, rankingKey, rememberPage } from './feedPages';

export { forgetCommunityFeed };

/**
 * A list's filters (plan B3), as the query names them: `governorate`, `tech`,
 * `service` (stores); `process`, `offers` (requests); `sort`, `has_store`,
 * `approved` (makers); `from` (the following feed). Empty values are no
 * filter. They are part of the memory's key, so a filtered list never shows
 * the unfiltered one's rows.
 */
export type FeedFilters = Readonly<Record<string, string>>;
const NO_FILTERS: FeedFilters = {};

/** The filters as one stable string: sorted, empty values dropped. */
export function feedFilterKey(filters: FeedFilters): string {
  const p = new URLSearchParams();
  for (const k of Object.keys(filters).sort()) if (filters[k]) p.set(k, filters[k]);
  return p.toString();
}

/**
 * The makers directory without a search reads the FEATURED order (the most
 * projects first) unless a sort is chosen; a search reads the newest
 * activity. Part of the key, so the two orders never share a memory.
 */
const creatorsFeatured = (q: string, filters: FeedFilters) => !q && !filters.sort;

/**
 * The feeds have no `total` (a cursor over a river) and ignore `q`; the
 * makers' directory searches by it. All page with limit+1 on the server, so
 * `next` is null on the last page.
 */
type ListPage = Page<{ id: string }> & { ranking?: FeedRanking };

/** Keep the cursor and recommendation response adapter in the lazy community list. */
async function readFeed(scope: FeedScope, cursor: string | null, from?: FeedFrom): Promise<ListPage> {
  const result = await feedApi.feed(scope, cursor, 12, from);
  return { rows: result.posts, next: result.next, total: null, ranking: result.ranking };
}

function readyPage(key: string) {
  const hit = freshPage(key);
  return hit?.ranking ? null : hit;
}
const LOADERS: Record<FeedKind, (q: string, cursor: string | null, filters: FeedFilters) => Promise<ListPage>> = {
  products: (q, cursor) => communityHubApi.products(q, cursor),
  merchants: (q, cursor, f) =>
    communityHubApi.merchants(q, cursor, {
      governorate: f.governorate,
      tech: f.tech as StoreFilters['tech'],
      service: f.service as StoreFilters['service'],
    }),
  requests: (q, cursor, f) =>
    communityHubApi.requests(q, cursor, { process: f.process as RequestFilters['process'], offers: f.offers as RequestFilters['offers'] }),
  creators: (q, cursor, f) =>
    socialApi
      .creators(
        {
          q,
          featured: creatorsFeatured(q, f),
          sort: (f.sort || undefined) as CreatorSort | undefined,
          has_store: f.has_store === '1',
          approved: f.approved === '1',
        },
        cursor,
        18
      )
      .then((p) => ({ rows: p.creators, next: p.next, total: p.total })),
  'feed:foryou': (_q, cursor) => readFeed('foryou', cursor),
  'feed:following': (_q, cursor, f) =>
    readFeed('following', cursor, (f.from || undefined) as FeedFrom | undefined),
};

export interface CommunityFeed<T> {
  /** Null while the first page is on its way. */
  rows: T[] | null;
  error: unknown;
  /** The whole list's size, from the first page. */
  total: number | null;
  hasMore: boolean;
  more: 'idle' | 'loading' | 'error';
  loadMore: () => void;
  reload: () => void;
  ranking?: FeedRanking;
  /** Hide now, or restore the same card at the previous position on Undo. */
  setVisibility: (row: T, restoreAt?: number) => void;
  /** Change rows in place (a follow toggled) — the memory follows. */
  patch: (fn: (rows: T[]) => T[]) => void;
  /** Drop this kind's remembered pages for every OTHER term — they now say something stale. */
  forgetOthers: () => void;
}

export function useCommunityFeed<T extends { id: string }>(
  kind: FeedKind,
  q: string,
  viewer: string,
  filters: FeedFilters = NO_FILTERS,
  onFirstPage?: (first: T, elapsedMs: number) => void
): CommunityFeed<T> {
  const filterKey = feedFilterKey(filters);
  const key = pageKey(viewer, kind, q, filterKey, kind === 'creators' && creatorsFeatured(q, filters));
  // The filters as the key spells them: a new object with the same values is the same list.
  const stable = useMemo<FeedFilters>(() => Object.fromEntries(new URLSearchParams(filterKey)), [filterKey]);
  const [slot, setSlot] = useState<{ key: string; entry: Entry | null }>(() => ({ key, entry: readyPage(key) }));
  const liveSlot = useRef(slot);
  const [error, setError] = useState<unknown>(null);
  const [more, setMore] = useState<'idle' | 'loading' | 'error'>('idle');
  const [nonce, setNonce] = useState(0);
  const generation = useRef(0);
  const paging = useRef(false);

  // A new key shows its own remembered pages, or nothing, from the very first
  // render — never one frame of the previous search's rows.
  const entry = slot.key === key ? slot.entry : readyPage(key);

  useEffect(() => {
    const ticket = ++generation.current;
    const leave = () => { generation.current += 1; };
    paging.current = false;
    setError(null);
    setMore('idle');
    const hit = freshPage(key);
    liveSlot.current = { key, entry: hit?.ranking ? null : hit };
    setSlot(liveSlot.current);
    if (hit && !hit.ranking) return leave;
    // A cached recommendation can have lost publication consent while the
    // reader was on a project. Check the whole set once before showing Back.
    const read = async () => {
      if (hit?.ranking) {
        const refreshed = await feedApi.validate(hit.rows, hit.ranking).catch(() => null);
        if (ticket !== generation.current) return;
        if (refreshed && freshPage(key) === hit) {
          // Preserve the original expiry, cursor and order on Back.
          const entry = { ...hit, rows: refreshed };
          rememberPage(key, entry);
          liveSlot.current = { key, entry };
          setSlot(liveSlot.current);
          return;
        }
        forgetPage(key);
      }
      const started = performance.now();
      const p = await LOADERS[kind](q, null, stable);
      const elapsedMs = performance.now() - started;
      if (ticket !== generation.current) return;
      const e: Entry = { ...p, rows: appendRows([], p.rows), at: Date.now() };
      rememberPage(key, e);
      liveSlot.current = { key, entry: e };
      setSlot(liveSlot.current);
      if (p.rows[0]) onFirstPage?.(p.rows[0] as T, elapsedMs);
    };
    void read().catch((err: unknown) => {
      if (ticket === generation.current) setError(err);
    });
    return leave;
  }, [key, kind, q, stable, nonce, onFirstPage]);

  const reload = useCallback(() => {
    generation.current += 1;
    forgetPage(key);
    setNonce((n) => n + 1);
  }, [key]);

  const update = useCallback((fn: (entry: Entry) => Entry) => {
    const s = liveSlot.current;
    if (s.key !== key || !s.entry) return;
    const next = fn(s.entry);
    // A block, mute or sign-out may already have invalidated this page.
    if (freshPage(key) === s.entry) rememberPage(key, next);
    liveSlot.current = { key, entry: next };
    setSlot(liveSlot.current);
  }, [key]);

  const loadMore = useCallback(() => {
    const e = entry;
    if (!e || !e.next || more === 'loading' || paging.current) return;
    const ticket = generation.current;
    paging.current = true;
    setMore('loading');
    LOADERS[kind](q, e.next, stable)
      .then((p) => {
        if (ticket !== generation.current) return;
        paging.current = false;
        // A fallback to the latest feed must not mix a user's old snapshot
        // with a different order, consent decision, or experiment version.
        if (rankingKey(e.ranking) !== rankingKey(p.ranking)) return reload();
        // Merge with the CURRENT rows, including likes and hides made in flight.
        update((live) => ({
          ...live,
          rows: appendRows(live.rows, p.rows, live.dismissed),
          next: p.next === e.next ? null : p.next,
          total: live.total ?? p.total,
          at: Date.now(),
        }));
        setMore('idle');
      })
      .catch((err: unknown) => {
        if (ticket !== generation.current) return;
        paging.current = false;
        if (kind === 'feed:foryou' && err instanceof ApiError && err.code === 'FEED_CURSOR_EXPIRED') return reload();
        setMore('error');
      });
  }, [entry, more, kind, q, stable, update, reload]);

  const patch = useCallback(
    (fn: (rows: T[]) => T[]) => update((e) => ({ ...e, rows: fn(e.rows as T[]) })),
    [update]
  );
  const setVisibility = useCallback(
    (row: T, restoreAt?: number) => update((e) => changeVisibility(e, row, restoreAt)),
    [update]
  );

  const forgetOthers = useCallback(() => forgetCommunityFeed(kind, key), [kind, key]);

  return {
    rows: entry ? (entry.rows as T[]) : null,
    error,
    total: entry?.total ?? null,
    hasMore: !!entry?.next,
    more,
    loadMore,
    reload,
    ranking: entry?.ranking,
    setVisibility,
    patch,
    forgetOthers,
  };
}

/** The workshops' recent work — one small list, remembered the same way. */
let worksMemo: { at: number; promise: Promise<Awaited<ReturnType<typeof communityHubApi.works>>> } | null = null;

export function loadCommunityWorks() {
  if (worksMemo && Date.now() - worksMemo.at < FRESH_MS) return worksMemo.promise;
  const promise = communityHubApi.works().catch((e: unknown) => {
    worksMemo = null;
    throw e;
  });
  worksMemo = { at: Date.now(), promise };
  return promise;
}
