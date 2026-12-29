/**
 * THE FEED — suggested or recent projects on «لك», and all of «أتابعهم»: PostCard
 * rows from /api/community/feed, a cursor page at a time through
 * useCommunityFeed (so Back finds the rows it left, for two minutes).
 *
 * The next page arrives on its own TWICE, when the end of the list comes
 * near (IntersectionObserver); after that «عرض المزيد» is a button, so the
 * footer stays reachable and the list's length is a fact. A failed first
 * page is the one place on the home that shows an error: the feed is the
 * issue's body, not a rail that can step aside.
 *
 * A lazy chunk: the home mounts it when the feed section approaches.
 *
 * «أتابعهم» reads one half of itself with `from` (`?from=makers|stores`, plan
 * C2.1); the remembered pages are keyed by it, so a segment never shows the
 * other's rows. Cards are boxed (PostCard v2) with a 12px gap.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../../AuthContext';
import { ErrorState } from '../../ui/AsyncStates';
import { Switch } from '../../ui/Switch';
import { toast } from '../../ui/Toast';
import LoadMore from '../../listing/LoadMore';
import type { PostCard as PostCardData } from '../projects/api';
import type { FeedScope } from '../social/api';
import { feedApi } from './api';
import { orderByFollows } from './localOrder';
import type { FeedFrom } from '../../../../packages/contracts/src/communityFilters';
import { forgetCommunityFeed, useCommunityFeed } from '../hub/useCommunityFeed';
import { feedHeading, useHubStrings } from '../hub/strings';
import { SectionHead } from '../kit/display';
import { forgetFeedMetrics, trackFeedLoad } from './feedMetrics';
import { useSocial } from '../social/SocialContext';
import ComposerDock from './ComposerDock';
import PostCard, { type PostPatch } from './PostCard';
import { FeedCardSkeleton } from '../directory/Skeletons';

const AUTO_LOADS = 2;
const NO_FILTERS: Record<string, string> = {};

interface FeedProps {
  scope: FeedScope;
  /** Explicit ?feedCheck=1 only. No extra request or stored diagnostics. */
  showTiming?: boolean;
  /** «أتابعهم» only: both halves, or the makers or the stores followed. */
  from?: FeedFrom;
  /** What to show when the feed has nothing (the caller decides the words). */
  empty: ReactNode;
  /** The composer's door, docked at the end of the list. */
  dock?: { to: string; state?: unknown };
}

export default function FeedList(props: FeedProps) {
  const { user } = useAuth();
  // Undo closures, in-flight actions and the two automatic pages all belong
  // to one viewer and one tab. Switching accounts drops them synchronously.
  return <FeedStream key={JSON.stringify([user?.id, props.scope, props.from])} {...props} userId={user?.id} />;
}

function FeedStream({ scope, from = 'all', empty, dock, userId, showTiming }: FeedProps & { userId?: string }) {
  const viewer = userId ?? 'guest';
  const s = useHubStrings();
  const forYou = scope === 'foryou';
  const filters = useMemo((): Record<string, string> => (scope === 'following' && from !== 'all' ? { from } : NO_FILTERS), [scope, from]);
  const check = !!(showTiming && forYou && userId);
  const [sample, setSample] = useState<{ fetchMs: number; received: number } | null>(null);
  const measured = useCallback((first: PostCardData, ms: number) => {
    if (check) setSample({ fetchMs: ms, received: performance.now() });
    trackFeedLoad(userId, first.suggestion?.token, ms);
  }, [userId, check]);
  const feed = useCommunityFeed<PostCardData>(forYou ? 'feed:foryou' : 'feed:following', '', viewer, filters, forYou ? measured : undefined);
  const { ranking, setVisibility } = feed;
  const social = useSocial();
  // Keep the cache, cursor, validation request and Undo in delivery order.
  // The follows already loaded for the buttons never leave this browser here.
  const choices = !!(forYou && userId && ranking?.enabled);
  const privatePage = choices && ranking?.privacy === true;
  const local = privatePage && ranking.localOrdering === true && ranking.mode === 'discovery' && !ranking.degraded;
  const { followingUsers, followingStores, blocked, muted, loaded } = social;
  const display = useMemo(() => {
    const source = feed.rows ?? [];
    const visible = source.filter(post => !blocked.has(post.author.id) && !muted.has(post.author.id));
    const view = local && loaded ? orderByFollows(visible, followingUsers, followingStores) : { rows: visible, matched: false };
    const positions = new Map(source.map((p, i) => [p.id, i]));
    return { matched: view.matched, rows: view.rows.map(post => ({ post, position: positions.get(post.id)! })) };
  }, [feed.rows, local, loaded, followingUsers, followingStores, blocked, muted]);
  const mode = display.matched ? 'personalized' : ranking?.mode;
  const [changing, setChanging] = useState<boolean | null>(null);
  const mounted = useRef(false);
  const undoId = useRef<string | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (undoId.current) toast.dismiss(undoId.current);
    };
  }, []);

  const changePreference = async (next: boolean) => {
    forgetFeedMetrics();
    forgetCommunityFeed('feed:foryou');
    if (undoId.current) toast.dismiss(undoId.current);
    setChanging(next);
    setAuto(0);
    setSample(null);
    try {
      await feedApi.setFeedPreference(next);
    } catch {
      if (mounted.current) toast.error(s.feedError);
    } finally {
      forgetCommunityFeed('feed:foryou');
      if (mounted.current) {
        setChanging(null);
        feed.reload();
      }
    }
  };

  const hide = useCallback(async (post: PostCardData, position: number) => {
    setVisibility(post);
    try {
      await feedApi.hideFromFeed(post.id);
    } catch {
      if (mounted.current) {
        setVisibility(post, position);
        toast.error(s.feedError);
      } else forgetCommunityFeed('feed:foryou');
      return;
    }
    if (!mounted.current) return;
    const undo = async () => {
      if (!mounted.current) return;
      try {
        await feedApi.restoreToFeed(post.id);
        if (mounted.current) setVisibility(post, position);
        else forgetCommunityFeed('feed:foryou');
      } catch {
        if (mounted.current) toast.error(s.feedError);
      }
    };
    undoId.current = toast.success(s.hidden, { id: 'community-feed-hide', action: { label: s.undo, onClick: undo } });
  }, [s, setVisibility]);
  const [auto, setAuto] = useState(0);
  const sentinel = useRef<HTMLDivElement | null>(null);
  const loadMore = feed.loadMore;
  const patch = feed.patch;
  const armed = changing === null && feed.hasMore && feed.more === 'idle' && auto < AUTO_LOADS;

  // A like or a save made here is written into the remembered page too, so
  // Back finds the heart lit and the number right — not the row as fetched.
  const onPatch = useCallback(
    (id: string, change: PostPatch) =>
      patch((rows) =>
        rows.map((r) =>
          r.id === id ? { ...r, counts: { ...r.counts, ...change.counts }, viewer: { ...(r.viewer ?? {}), ...change.viewer } } : r
        )
      ),
    [patch]
  );

  useEffect(() => {
    const el = sentinel.current;
    if (!el || !armed || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        io.disconnect();
        setAuto((n) => n + 1);
        loadMore();
      },
      { rootMargin: '200px 0px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [armed, loadMore]);

  const title = feed.rows ? feedHeading(s, mode) : s.tabs.projects;
  const onHide = useCallback((post: PostCardData, position: number) => {
    const original = feed.rows?.[position];
    if (original?.id === post.id) void hide(original, position);
  }, [feed.rows, hide]);
  const cold = ranking?.mode === 'discovery' && ranking.personalized;
  const retry = () => {
    setSample(null);
    setAuto(0);
    feed.reload();
  };
  const header = forYou && (
    <>
      <SectionHead id="community-s-feed" title={title} to="/community/projects" />
      {choices && (!privatePage || ranking.localOrdering !== undefined) && (
        <div data-feed-preference className="mb-3 border-b border-border-subtle pb-2">
          <Switch
            checked={changing ?? !!(privatePage ? ranking.localOrdering : ranking?.personalized)}
            label={privatePage ? s.privacyLabel : s.personalize}
            description={privatePage ? s.privacyHint : cold ? s.discoveryHint : s.personalizationHint}
            busy={changing !== null}
            onChange={changePreference}
          />
        </div>
      )}
      {privatePage && !ranking.degraded && (
        <div data-feed-privacy className="mb-3 flex flex-wrap items-center justify-between gap-x-3 text-sm">
          <p className="text-text-muted">{display.matched ? s.localMatch : local && loaded ? s.localEmpty : s.privacyOff}</p>
          <Link to="/community/following" className="inline-flex min-h-11 items-center font-semibold text-text-primary underline underline-offset-4">
            {s.tabs.following}
          </Link>
        </div>
      )}
      {ranking?.degraded && changing === null && (
        <div data-feed-fallback role="status" className="mb-3 flex flex-wrap items-center justify-between gap-2 text-sm">
          <span>{s.feedUnavailable}</span>
          <button type="button" className="lv-button" onClick={retry}>{s.retryFeed}</button>
        </div>
      )}
      {check && !!feed.rows?.length && changing === null && (
        <FeedCheck key={local && loaded ? 'ordered' : 'initial'} sample={sample} retry={ranking?.degraded ? undefined : retry} />
      )}
    </>
  );
  if (feed.error) return <>{header}<ErrorState error={feed.error} onRetry={feed.reload} /></>;
  if (!feed.rows || changing !== null) return <>{header}<FeedCardSkeleton /></>;
  // The viewer's OWN block or mute, made a moment ago, hides the person's rows
  // already on screen; the server drops them from the next uncached read.
  const { rows } = display;
  if (rows.length === 0 && !feed.hasMore) return <>{header}{empty}</>;

  return (
    <div data-community-feed={scope} data-feed-mode={forYou ? mode ?? 'latest' : undefined}>
      {header}
      <div className="flex flex-col gap-3">
        {rows.map(({ post, position }, i) => (
          <PostCard
            key={post.id}
            post={post}
            eager={i < 2}
            onPatch={onPatch}
            position={position}
            onHide={choices ? onHide : undefined}
            onReported={forYou ? setVisibility : undefined}
          />
        ))}
      </div>
      <div ref={sentinel} aria-hidden="true" />
      <LoadMore remaining={feed.hasMore ? null : 0} state={feed.more} onMore={feed.loadMore} />
      {dock && <ComposerDock to={dock.to} state={dock.state} inline={!!ranking?.enabled} />}
    </div>
  );
}

/** Measure the same request the member sees, up to the first DOM commit.
 * The second number includes the first, but excludes downloading images. */
function FeedCheck({ sample, retry }: {
  sample: { fetchMs: number; received: number } | null;
  retry?: () => void;
}) {
  const s = useHubStrings();
  const [readyMs, setReadyMs] = useState<number | null>(null);
  useLayoutEffect(() => {
    setReadyMs(sample ? Math.round(sample.fetchMs + Math.max(0, performance.now() - sample.received)) : null);
  }, [sample]);
  return (
    <section data-feed-check aria-label={s.feedCheck} className="cm-card mb-3 rounded-xl p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong>{s.feedCheck}</strong>
        {retry && <button type="button" className="lv-button" onClick={retry}>{s.repeatCheck}</button>}
      </div>
      {sample ? (
        <dl className="mt-2 grid grid-cols-2 gap-2 tabular-nums">
          <div><dt className="text-text-muted">{s.feedFetchTime}</dt><dd>{Math.round(sample.fetchMs)} {s.feedMs}</dd></div>
          <div><dt className="text-text-muted">{s.feedReadyTime}</dt><dd>{readyMs ?? '…'} {s.feedMs}</dd></div>
        </dl>
      ) : <p>{s.feedReused}</p>}
    </section>
  );
}
