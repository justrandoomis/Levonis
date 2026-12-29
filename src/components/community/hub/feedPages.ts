/** Private page memory. Keep the latest ranking for Back, without trying to
 * infer a server version, group or browser privacy decision on the client. */
import type { FeedKind } from './api';
import type { FeedRanking } from '../social/api';
import { feedCache, FRESH_MS, type FeedEntry } from './feedCache';

export function pageKey(viewer: string, kind: FeedKind, q: string, filters: string, featured = false) {
  return [encodeURIComponent(viewer), kind, encodeURIComponent(q), filters, featured ? 'featured' : ''].join('|');
}

export function rankingKey(ranking?: FeedRanking) {
  return ranking
    ? JSON.stringify([ranking.version, ranking.mode, ranking.enabled, ranking.personalized, !!ranking.privacy, ranking.localOrdering, !!ranking.degraded])
    : 'legacy';
}

function lookupKey(key: string) {
  if (key.split('|')[1] !== 'feed:foryou') return key;
  // Only For You has a server-assigned suffix. There is at most one entry
  // per base key, and replacing a version evicts the previous one.
  for (const k of feedCache.keys()) if (k.startsWith(key + '|')) return k;
  return key;
}

export function freshPage(key: string): FeedEntry | null {
  const k = lookupKey(key);
  const entry = feedCache.get(k);
  if (!entry) return null;
  if (Date.now() - entry.at < FRESH_MS) return entry;
  feedCache.delete(k);
  return null;
}

export function forgetPage(key: string) {
  feedCache.delete(lookupKey(key));
}

export function rememberPage(key: string, entry: FeedEntry) {
  const ranked = key.split('|')[1] === 'feed:foryou';
  if (ranked) forgetPage(key);
  // Keep the temporary list usable in place. A return should retry ranking.
  if (ranked && entry.ranking?.degraded) return;
  feedCache.set(ranked ? key + '|' + rankingKey(entry.ranking) : key, entry);
}

export function appendRows<T extends { id: string }>(rows: T[], incoming: T[], dismissed?: ReadonlySet<string>): T[] {
  const seen = new Set(rows.map((r) => r.id));
  const result = rows.slice();
  for (const item of incoming) {
    if (seen.has(item.id) || dismissed?.has(item.id)) continue;
    result.push(item);
    seen.add(item.id);
  }
  return result;
}

/** A dismissal retains only the ID. The Undo action supplies the card back. */
export function changeVisibility(entry: FeedEntry, row: { id: string }, restoreAt?: number): FeedEntry {
  const dismissed = new Set(entry.dismissed);
  if (restoreAt == null) {
    dismissed.add(row.id);
    return { ...entry, rows: entry.rows.filter((r) => r.id !== row.id), dismissed };
  }
  if (!dismissed.delete(row.id)) return entry;
  const rows = entry.rows.slice();
  rows.splice(restoreAt, 0, row);
  return { ...entry, rows, dismissed };
}
