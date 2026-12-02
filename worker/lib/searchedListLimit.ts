/**
 * A TYPED SEARCH ON A PUBLIC LIST IS RATE-LIMITED (security round 2026-12-02,
 * DECISIONS row 384).
 *
 * These lists answer a term with a leading-wildcard LIKE over several text
 * columns (a post's body, a store's description) plus, on the first page, a
 * COUNT over the same filter — a scan of the table per request, with no cache
 * and no limit. The community's own overlay search already shares one bucket
 * (`community-search`, 120 a minute per account or address,
 * worker/routes/communitySearch.ts); a searched list now spends from the same
 * bucket. A list read WITHOUT a term — the ordinary page — is untouched and
 * pays nothing.
 */
import type { Context, Next } from 'hono';
import type { AppContext } from './types';
import { rateLimit } from './ratelimit';

/** The path → the query parameter that carries its term. */
export const SEARCHED_LISTS: Readonly<Record<string, string>> = {
  '/api/community/posts': 'q',
  '/api/community/products': 'q',
  '/api/community/merchants': 'q',
  '/api/community/requests': 'q',
  '/api/community/creators': 'q',
  '/api/marketplace/requests': 'q',
  '/api/bundles': 'search',
};

export const SEARCHED_LIST_BUCKET = 'community-search';
export const SEARCHED_LIST_LIMIT = 120;
export const SEARCHED_LIST_WINDOW_SECONDS = 60;

export async function searchedListLimit(c: Context<AppContext>, next: Next) {
  if (c.req.method === 'GET') {
    const path = c.req.path.replace(/\/+$/, '');
    const param = Object.prototype.hasOwnProperty.call(SEARCHED_LISTS, path) ? SEARCHED_LISTS[path] : null;
    if (param && (c.req.query(param) ?? '').trim()) {
      await rateLimit(c, SEARCHED_LIST_BUCKET, SEARCHED_LIST_LIMIT, SEARCHED_LIST_WINDOW_SECONDS);
    }
  }
  await next();
}
