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
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useAuth } from '../../../AuthContext';
import { ErrorState } from '../../ui/AsyncStates';
import { Switch } from '../../ui/Switch';
import { toast } from '../../ui/Toast';
import LoadMore from '../../listing/LoadMore';
import type { PostCard as PostCardData } from '../projects/api';
import type { FeedScope } from '../social/api';
import { feedApi } from './api';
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

function FeedStream({ scope, from = 'all', empty, dock, userId }: FeedProps & { userId?: string }) {
  const viewer = userId ?? 'guest';
  const s = useHubStrings();
  const forYou = scope === 'foryou';
  const filters = useMemo((): Record<string, string> => (scope === 'following' && from !== 'all' ? { from } : NO_FILTERS), [scope, from]);
  const measured = useCallback((first: PostCardData, ms: number) => trackFeedLoad(userId, first.suggestion?.token, ms), [userId]);
  const feed = useCommunityFeed<PostCardData>(forYou ? 'feed:foryou' : 'feed:following', '', viewer, filters, forYou ? measured : undefined);
  const { ranking, setVisibility } = feed;
  const social = useSocial();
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

  const title = feed.rows ? feedHeading(s, ranking?.mode) : s.tabs.projects;
  const choices = !!(forYou && userId && ranking?.enabled);
  const header = forYou && (
    <>
      <SectionHead id="community-s-feed" title={title} to="/community/projects" />
      {choices && !ranking?.privacy && (
        <div data-feed-preference className="mb-3 border-b border-border-subtle pb-2">
          <Switch
            checked={changing ?? !!ranking?.personalized}
            label={s.personalize}
            description={s.personalizationHint}
            busy={changing !== null}
            onChange={changePreference}
          />
        </div>
      )}
    </>
  );
  if (feed.error) return <>{header}<ErrorState error={feed.error} onRetry={feed.reload} /></>;
  if (!feed.rows || changing !== null) return <>{header}<FeedCardSkeleton /></>;
  // The viewer's OWN block or mute, made a moment ago, hides the person's rows
  // already on screen; the server drops them from the next uncached read.
  const rows = feed.rows.map((post, position) => ({ post, position }))
    .filter(({ post }) => !social.blocked.has(post.author.id) && !social.muted.has(post.author.id));
  if (rows.length === 0 && !feed.hasMore) return <>{header}{empty}</>;

  return (
    <div data-community-feed={scope} data-feed-mode={forYou ? ranking?.mode ?? 'latest' : undefined}>
      {header}
      <div className="flex flex-col gap-3">
        {rows.map(({ post, position }, i) => (
          <PostCard
            key={post.id}
            post={post}
            eager={i < 2}
            onPatch={onPatch}
            position={position}
            onHide={choices ? hide : undefined}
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
