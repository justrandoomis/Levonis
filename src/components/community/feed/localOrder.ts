import type { PostCard } from '../projects/api';

const PAGE_SIZE = 12;

/**
 * Only for a public page with local ordering enabled. Use the subscriptions
 * already visible in the community. Keep pages independent so loading more
 * cards cannot reorder a page the reader has already seen.
 */
export function orderByFollows(
  posts: readonly PostCard[],
  followingUsers: ReadonlySet<string>,
  followingStores: ReadonlySet<string>
): { rows: PostCard[]; matched: boolean } {
  const rows: PostCard[] = [];
  let matched = false;
  for (let start = 0; start < posts.length; start += PAGE_SIZE) {
    const makers = new Map<string, PostCard[]>();
    const discovery: PostCard[] = [];
    for (const post of posts.slice(start, start + PAGE_SIZE)) {
      const author = post.author.id;
      const merchant = post.store?.merchantId;
      if (followingUsers.has(author) || (merchant && followingStores.has(merchant))) {
        matched = true;
        const queue = makers.get(author) ?? [];
        queue.push({ ...post, suggestion: { reason: 'following', revision: post.suggestion?.revision } });
        makers.set(author, queue);
      } else {
        discovery.push(post);
      }
    }
    // Take one project per maker each round, alternating with public picks.
    // Map order preserves the first appearance of each maker in the feed.
    let next = 0;
    while (makers.size) {
      for (const [author, queue] of makers) {
        rows.push(queue.shift()!);
        if (!queue.length) makers.delete(author);
        if (next < discovery.length) rows.push(discovery[next++]);
      }
    }
    rows.push(...discovery.slice(next));
  }
  return { rows, matched };
}
