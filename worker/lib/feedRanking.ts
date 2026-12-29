/** Pure, deterministic scoring. Change the version with the weights so an old
 * page or experiment is never mistaken for one produced by new settings. */
export const FEED_WEIGHTS = {
  version: 'interest-v1',
  halfLifeDays: 14,
  freshnessDays: 7,
  save: 7, like: 3, details: 0.8, photo: 1.2, share: 4,
  watch: 2, complete: 1.5, replay: 1, skip: -2,
  authorCap: 12, featureCap: 15, priorUsers: 12, priorEngagement: 0.12,
  printer: 0.8, maker: 0.45, tag: 0.9, secondaryMatch: 0.4,
  freshness: 2.5, quality: 4, following: 2, seenPenalty: 18,
  shortMs: 15_000, mediumMs: 60_000, shortFraction: 0.8, mediumFraction: 0.55, longFraction: 0.35,
  maxResults: 120,
} as const;

const W = FEED_WEIGHTS;
const DAY = 86_400_000;

interface Features {
  id: string;
  author_id: string;
  material_product_id: string | null;
  material: string;
  printer_product_id: string | null;
  printer_name: string;
  tags: string;
}

export interface FeedHistory extends Features {
  action: 'save' | 'like' | 'visit';
  at: string;
  detail_at: string | null;
  photo_at: string | null;
  share_at: string | null;
  video_ms: number;
  duration_ms: number;
  finished: number;
  replayed: number;
  skipped: number;
}

export interface FeedCandidate extends Features {
  published_at: string;
  followers: number;
  likes: number;
  saves: number;
  viewers: number;
  engaged: number;
}

export interface FeedPick {
  id: string;
  reason: 'material' | 'printer' | 'tag' | 'maker' | 'following' | 'recent' | 'popular' | 'discover';
  value?: string;
}

export function hasPersonalReasons(items: readonly FeedPick[]) {
  return items.some(item => ['material', 'printer', 'tag', 'maker', 'following'].includes(item.reason));
}

const ageDays = (date: string, now: number) => {
  const then = Date.parse(date.includes('T') ? date : date.replace(' ', 'T') + 'Z');
  return Number.isFinite(then) ? Math.max(0, (now - then) / DAY) : Infinity;
};
const nameKey = (s: string) => s.trim().toLowerCase();

function tagsOf(post: Features): string[] {
  try {
    const tags: unknown = JSON.parse(post.tags);
    if (Array.isArray(tags)) {
      return [...new Set(tags.slice(0, 12).filter((v): v is string => typeof v === 'string').map(nameKey).filter(Boolean))];
    }
  } catch { /* A malformed old tag list cannot make other projects disappear. */ }
  return [];
}

/** Compare watched fractions within short, medium and long clips. An image,
 * a poster, a stalled player and a seek alone have no video contribution. */
export function watchStrength(row: FeedHistory) {
  if (!(row.video_ms > 0 && row.duration_ms > 0)) return 0;
  const fraction = Math.min(1, row.video_ms / row.duration_ms);
  const expected = row.duration_ms <= W.shortMs ? W.shortFraction
    : row.duration_ms <= W.mediumMs ? W.mediumFraction : W.longFraction;
  if (row.skipped && fraction < expected / 2) return W.skip;
  return W.watch * Math.min(1, fraction / expected)
    + (row.finished && fraction >= 0.8 ? W.complete : 0)
    + (row.replayed && fraction >= expected ? W.replay : 0);
}

function strength(row: FeedHistory, now: number) {
  // Saves and likes come only from the current join tables. Historical
  // attribution (e.g. saved_at in the experiment) is not an active save.
  const weight = row.action === 'save' ? W.save : row.action === 'like' ? W.like
    : (row.detail_at ? W.details : 0) + (row.photo_at ? W.photo : 0)
      + (row.share_at ? W.share : 0) + watchStrength(row);
  return weight * 2 ** (-ageDays(row.at, now) / W.halfLifeDays);
}

type Scores = Map<string, number>;
const add = (scores: Scores, key: string | null, weight: number) => {
  if (key) scores.set(key, Math.max(-W.featureCap, Math.min(W.featureCap, (scores.get(key) ?? 0) + weight)));
};

export function buildInterests(history: FeedHistory[], following: string[], now: number) {
  const features = {
    materials: new Map<string, number>(), printers: new Map<string, number>(),
    materialNames: new Map<string, number>(), printerNames: new Map<string, number>(),
    tags: new Map<string, number>(), authors: new Map<string, number>(),
    followed: new Set(following), seen: new Set<string>(),
  };
  // Several events or retries from one item supply at most one signal.
  const strongest = new Map<string, { post: FeedHistory; weight: number }>();
  for (const post of history) {
    features.seen.add(post.id);
    const weight = strength(post, now);
    if (Math.abs(weight) > Math.abs(strongest.get(post.id)?.weight ?? 0)) strongest.set(post.id, { post, weight });
  }
  const used = new Map<string, number>();
  for (const { post, weight } of [...strongest.values()].sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight))) {
    const spent = used.get(post.author_id) ?? 0;
    const signal = Math.sign(weight) * Math.min(W.authorCap - spent, Math.abs(weight));
    if (Math.abs(signal) < 0.05) continue;
    used.set(post.author_id, spent + Math.abs(signal));
    add(features.materials, post.material_product_id, signal);
    add(features.materialNames, nameKey(post.material), signal);
    add(features.printers, post.printer_product_id, signal);
    add(features.printerNames, nameKey(post.printer_name), signal);
    add(features.authors, post.author_id, signal);
    for (const tag of tagsOf(post)) add(features.tags, tag, signal);
  }
  return features;
}

type Interests = ReturnType<typeof buildInterests>;
type Match = Omit<FeedPick, 'id'> & { score: number };
function matches(post: FeedCandidate, interest: Interests) {
  // Never put a product ID, another post's text or an interaction record in
  // the client explanation. Labels always come from the displayed project.
  const material = interest.materials.get(post.material_product_id ?? '') ?? interest.materialNames.get(nameKey(post.material)) ?? 0;
  const printer = interest.printers.get(post.printer_product_id ?? '') ?? interest.printerNames.get(nameKey(post.printer_name)) ?? 0;
  const options: Match[] = [
    { reason: 'material', value: post.material, score: material },
    { reason: 'printer', value: post.printer_name, score: printer * W.printer },
    { reason: 'maker', score: (interest.authors.get(post.author_id) ?? 0) * W.maker },
  ];
  for (const tag of tagsOf(post)) options.push({ reason: 'tag', value: tag, score: (interest.tags.get(tag) ?? 0) * W.tag });
  options.sort((a, b) => b.score - a.score);
  const best = options[0];
  const penalty = Math.min(0, options[options.length - 1].score);
  const affinity = Math.max(0, best.score) + W.secondaryMatch * Math.max(0, options[1].score) + penalty;
  return { affinity, best };
}

function score(post: FeedCandidate, interest: Interests, now: number) {
  const { affinity, best } = matches(post, interest);
  const fresh = 2 ** (-ageDays(post.published_at, now) / W.freshnessDays);
  const following = interest.followed.has(post.author_id);
  // Smooth only measured views. For posts with no measurements use the
  // current, reversible like/save counters with a bounded popularity boost.
  const quality = post.viewers > 0
    ? (post.engaged + W.priorEngagement * W.priorUsers) / (post.viewers + W.priorUsers)
    : Math.min(0.35, Math.log1p(post.likes + 2 * post.saves) / 15);
  const popular = post.viewers ? post.engaged > 0 : post.likes + post.saves > 0;
  const lowReach = !following && post.viewers < 5 && post.followers <= 20 && post.likes + post.saves < 6;
  const seenPenalty = interest.seen.has(post.id) ? W.seenPenalty : 0;
  const base = W.freshness * fresh + W.quality * quality - seenPenalty;
  return {
    post, following, best, affinity, lowReach, popular, seen: interest.seen.has(post.id),
    score: base + affinity + Number(following) * W.following,
    trend: quality * fresh - seenPenalty,
    discovery: fresh - Math.min(1, post.followers / 100) - seenPenalty + Math.min(0, affinity),
  };
}

type Scored = ReturnType<typeof score>;
type Pool = 'interest' | 'following' | 'discover' | 'popular' | 'general';
const MIX: Pool[] = [
  'interest', 'following', 'interest', 'discover', 'interest', 'following',
  'popular', 'interest', 'following', 'interest', 'discover', 'interest',
];
const COLD: Pool[] = ['general', 'discover', 'popular', 'general'];

/** A quota is an opportunity, not a reason to return a short page. Choose a
 * different author whenever possible, even when only the fallback has one. */
export function selectFeed(candidates: FeedCandidate[], interest: Interests, now: number): FeedPick[] {
  const rows = candidates.map(p => score(p, interest, now)).sort((a, b) =>
    b.score - a.score || b.post.published_at.localeCompare(a.post.published_at) || b.post.id.localeCompare(a.post.id));
  const pools: Record<Pool, Scored[]> = {
    interest: rows.filter(r => !r.seen && r.affinity > 0),
    following: rows.filter(r => !r.seen && r.following),
    discover: rows.filter(r => !r.seen && r.lowReach && r.affinity >= 0).sort((a, b) => b.discovery - a.discovery),
    popular: rows.filter(r => !r.seen && r.popular && r.affinity >= 0).sort((a, b) => b.trend - a.trend),
    general: rows,
  };
  const mix = pools.interest.length || pools.following.length ? MIX : COLD;
  const picks: FeedPick[] = [];
  const used = new Set<string>();
  let previous = '';
  while (picks.length < W.maxResults) {
    const slot = mix[picks.length % mix.length];
    const unused = (r: Scored) => !used.has(r.post.id);
    const varied = (r: Scored) => unused(r) && r.post.author_id !== previous;
    const hit = pools[slot].find(varied) ?? rows.find(varied) ?? rows.find(unused);
    if (!hit) break;
    const { id, author_id } = hit.post;
    const why = slot === 'popular' && hit.popular ? 'popular' : slot === 'discover' && hit.lowReach ? 'discover'
      : slot === 'following' && hit.following ? 'following' : hit.affinity > 0 ? hit.best.reason
      : hit.following ? 'following' : 'recent';
    const value = why === hit.best.reason && hit.best.value ? hit.best.value.slice(0, 80) : undefined;
    picks.push({ id, reason: why, ...(value && { value }) });
    used.add(id);
    previous = author_id;
  }
  return picks;
}
