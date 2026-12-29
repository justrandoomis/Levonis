/** Loaded with community lists. Keeping feed-specific requests out of the
 * session-wide social API avoids shipping them on product pages. */
import { api } from '../../../lib/api';
import type { FeedFrom } from '../../../../packages/contracts/src/communityFilters';
import type { FeedRanking, FeedScope, PostCard } from '../social/api';

const base = '/api/community/feed';
const hidden = (id: string) => base + '/hidden/' + encodeURIComponent(id);

export const feedApi = {
  async feed(scope: FeedScope, cursor: string | null = null, limit = 12, from?: FeedFrom) {
    const params = new URLSearchParams({ scope });
    if (from && from !== 'all') params.set('from', from);
    if (cursor) params.set('cursor', cursor);
    params.set('limit', String(limit));
    const result = await api.get<{ posts: PostCard[]; next_cursor?: string | null; ranking?: FeedRanking }>(
      base + '?' + params.toString()
    );
    return {
      posts: Array.isArray(result.posts) ? result.posts : [],
      next: result.next_cursor ?? null,
      ranking: scope === 'foryou' ? result.ranking : undefined,
    };
  },
  hideFromFeed: (id: string) => api.put(hidden(id), {}),
  restoreToFeed: (id: string) => api.delete(hidden(id)),
  setFeedPreference: (personalized: boolean) => api.put(base + '/preference', { personalized }),
  async validate(rows: ReadonlyArray<{ id: string; suggestion?: { revision?: string } }>, ranking: FeedRanking) {
    if (!rows.length || rows.length > 120) return false;
    const { valid } = await api.post<{ valid: boolean }>(base + '/validate', {
      items: rows.map(r => [r.id, r.suggestion?.revision]), version: ranking.version, privacy: !!ranking.privacy,
    });
    return valid;
  },
};
