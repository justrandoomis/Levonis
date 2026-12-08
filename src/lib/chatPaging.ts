/**
 * A CONVERSATION READ IN PAGES, NEWEST FIRST: how what is on screen and what
 * the server says become one list (DECISIONS row 390).
 *
 * Lines reach the screen by four roads: the newest page (`/messages`), an
 * older page (`?before=`), what changed since a cursor (`/sync`), and the live
 * socket. They overlap and they race, so every road ends in the same rules:
 *
 *   • a line is its `id`; the newer copy replaces the older one in place, so
 *     an edit, a reaction or a card's new state shows without a re-read;
 *   • order is the server's own (created_at, id);
 *   • a line the server has stored never disappears: an unsent one stays as
 *     «deleted». So a page is folded INTO the list and never replaces it, and
 *     a line that came over the socket while the page was being read survives;
 *   • the one exception is a GAP: more arrived than a page holds, so the list
 *     and the page do not touch. Keeping both would hide the hole between
 *     them; the list restarts from the page (`reset: true`). They touch when
 *     the list has the page's OLDEST line: any other line they share may have
 *     come by itself over the socket, with the hole before it;
 *   • an untouched line keeps its object, and an untouched list its array, so
 *     a quiet answer re-renders nothing.
 */
export interface PagedMessage {
  id: string;
  created_at: string;
  client_id?: string | null;
}

/** Order by (created_at, id), the server's keyset order. */
export function before(a: PagedMessage, b: PagedMessage): boolean {
  return a.created_at < b.created_at || (a.created_at === b.created_at && a.id < b.id);
}

const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * Puts `incoming` into `current`. With `hasOlder`, a line from before the
 * oldest one on screen is left out: it belongs to a page not loaded yet (a
 * reaction on a year-old line comes through `/sync` too), and showing it alone
 * would hide everything between.
 */
export function foldLines<T extends PagedMessage>(current: T[], incoming: T[], hasOlder: boolean): T[] {
  if (!incoming.length) return current;
  const at = new Map(current.map((m, i) => [m.id, i] as const));
  let next: T[] | null = null;
  const fresh: T[] = [];
  for (const m of incoming) {
    const i = at.get(m.id);
    if (i === undefined) {
      if (hasOlder && current.length && before(m, current[0])) continue;
      at.set(m.id, -1);
      fresh.push(m);
      continue;
    }
    if (i < 0) continue;
    const have = (next ?? current)[i];
    // The sender's own name for the line is also its place on the screen: an answer without it does not take it away.
    const line = have.client_id && !m.client_id ? { ...m, client_id: have.client_id } : m;
    if (same(have, line)) continue;
    next ??= current.slice();
    next[i] = line;
  }
  if (!fresh.length) return next ?? current;
  const all = [...(next ?? current), ...fresh];
  for (let i = Math.max(1, current.length); i < all.length; i++) {
    if (before(all[i], all[i - 1])) {
      all.sort((a, b) => (before(a, b) ? -1 : before(b, a) ? 1 : 0));
      break;
    }
  }
  return all;
}

/**
 * `wholeTo`: up to this moment the list is known to have no hole (the cursor of
 * the last answer). Null: nothing from before the page can be vouched for.
 */
export function mergeNewestPage<T extends PagedMessage>(
  current: T[],
  page: T[],
  hasOlder: boolean,
  wholeTo?: string | null
): { messages: T[]; reset: boolean } {
  if (hasOlder && page.length && current.length && before(current[0], page[0])) {
    const meets = wholeTo !== null && (wholeTo === undefined || page[0].created_at <= wholeTo) && current.some((m) => m.id === page[0].id);
    if (!meets) {
      const last = page[page.length - 1];
      const newer = current.filter((m) => before(last, m));
      return { messages: newer.length ? [...page, ...newer] : page, reset: true };
    }
  }
  return { messages: foldLines(current, page, false), reset: false };
}
