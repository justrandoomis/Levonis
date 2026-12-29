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
  async validate<T extends Pick<PostCard, 'id' | 'suggestion'>>(rows: readonly T[], ranking: FeedRanking) {
    if (!rows.length || rows.length > 120) return null;
    type Update = Pick<PostCard, 'id' | 'counts'> & { viewer: { liked: boolean; saved: boolean } };
    const { valid, updates } = await api.post<{ valid: boolean; updates?: Update[] }>(base + '/validate', {
      items: rows.map(r => ranking.personalized
        ? [r.id, r.suggestion?.revision, r.suggestion?.token]
        : [r.id, r.suggestion?.revision]),
      version: ranking.version, privacy: !!ranking.privacy,
      localOrdering: ranking.localOrdering,
    });
    // Older Workers reply with only a verdict. Read a fresh page in that
    // case and never combine partial or out-of-order updates with old cards.
    if (!valid || !Array.isArray(updates) || updates.length !== rows.length ||
        !updates.every((u, i) => u?.id === rows[i].id && u.counts && u.viewer)) return null;
    return rows.map((row, i) => ({ ...row, counts: updates[i].counts, viewer: updates[i].viewer }));
  },
};
