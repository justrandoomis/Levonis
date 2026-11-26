/**
 * THE SECOND PASS: WHAT A PRODUCT IS, NOT ONLY WHICH WORDS IT CARRIES.
 *
 * «the search engine when user write a1 the search option and result does not
 * show first the printer or what available in stock» (owner, 2026-11-26).
 *
 * The first pass (./index.ts `scoreProducts`) weighs WHERE a word was found —
 * the name, a hashtag, the description — and stops there. On the live shop
 * «a1» is in the NAME of the A1 printer and in the name of every one of the
 * hundred-odd spare parts sold for it («Z Belt - A1», «Accessory Box for A1
 * mini»): a name hit each, the same score each, and the tie broken by product
 * id. The printer's id sorts after the parts', so the shop's best-selling
 * printer, 27 units on the shelf, was the 55th answer to its own name.
 *
 * Three facts the index does not hold break that tie, and this pass applies
 * them to the ranked pool before it is cut:
 *
 *   1. THE NAME IS ABOUT THE WORD, or merely mentions it. A part's name says
 *      what it is first and what it fits after a dash or a «for»: «Z Belt -
 *      A1». The name's HEAD — the text before the first such separator — is
 *      what the product is. A product whose head carries every word it
 *      answers in any field is the thing typed (`identity`).
 *   2. A PRINTER named by the query is what a printer shop's customer means
 *      by a model name (`printer`, only together with `identity`). A model
 *      word followed in the head by a variant word the query did not say
 *      («A1 mini» for «a1») is a close sibling, not the thing: it stays high
 *      and sinks just below (`variant`).
 *   3. WHAT CAN BE HANDED OVER TODAY outranks what has to be ordered, which
 *      outranks what cannot be bought at all (`stock`).
 *
 * MULTIPLIERS, BOUNDED SO THEY CANNOT UNDO COVERAGE. The first pass multiplies
 * a product matching every typed word by 1.6 and one matching half of them by
 * 0.625 — a 2.56× gap that is the reason «nozzle a1» lists the A1 nozzles and
 * not the A1 printer. Without `identity` the most this pass can move a product
 * is the stock ratio (1.3 / 0.7 ≈ 1.86), below that gap; `identity` is only
 * granted when the head carries every word the product answers, so a printer that
 * answers half the query is boosted against a full answer only by what its
 * half already scored.
 *
 * Pure and deterministic: equal results keep the first pass's order.
 */
import { normalizeSearchText, tokenize } from './normalize';
import { SKELETON_MARK } from './match';
import { hasArabicScript, romanize } from './translit';
import type { ScoredProduct } from './index';

/** Whether a product can be handed over today, ordered, or not bought at all. */
export type StockTier = 'in_stock' | 'orderable' | 'unavailable';

/** What the second pass needs to know about one product — read by the caller, only for products a shopper may see. */
export interface RankFacts {
  /** The product's names (en, ar, ckb), as stored. */
  names: readonly string[];
  /** Filed under a printer type (`productTypeOf` = 'printer'). */
  printer: boolean;
  stock: StockTier;
}

export const RANK_BOOST = {
  identity: 1.5,
  printer: 1.3,
  variant: 0.85,
  in_stock: 1.3,
  orderable: 1,
  unavailable: 0.7,
} as const;

/**
 * Words that make a model a DIFFERENT, smaller or bigger machine of the same
 * family when they follow its name: «A1 mini», «X1 Carbon» is not one of them
 * (it IS the X1C), «Kobra 3 Max». «Combo» is not here: an A1 Combo is the A1
 * with an AMS lite in the box.
 */
const MODEL_VARIANTS = new Set(['mini', 'ميني', 'lite', 'nano', 'pro', 'max', 'plus', 'ultra']);

/**
 * Where a name stops saying what the product is and starts saying what it
 * fits: a spaced dash or bar («Z Belt - A1»), an opening bracket, or a word of
 * compatibility in any of the three languages («for», «لطابعة», «بۆ»).
 */
const HEAD_END =
  /\s[-–—|]\s|[([]|\s(?:for|fits?|compatible|with|لطابعة|لطابعات|لطابعه|متوافق|متوافقة|متوافقه|يناسب|تناسب|بۆ)(?=\s|$)/iu;

/** The name's head: what the product IS. A leading tag («[Refurbished]») is not part of it. */
export function nameHead(name: string): string {
  const s = name.trim().replace(/^(?:\[[^\]]*\]|\([^)]*\))\s*/u, '');
  const cut = s.search(HEAD_END);
  return (cut > 0 ? s.slice(0, cut) : s).trim();
}

type Matched = ReadonlyMap<string, { score: number; from: string }>;

/**
 * The typed words (`from`) this text answers — through its own tokens and
 * through the skeletons the index stores beside them (./index.ts
 * `buildIndexRows`), so «بامبو» typed answers an Arabic name and a Latin one
 * alike.
 */
function wordsAnswered(text: string, matched: Matched): Set<string> {
  const out = new Set<string>();
  const take = (t: string) => {
    const m = matched.get(t);
    if (m && m.score > 0) out.add(m.from);
  };
  for (const t of tokenize(text)) {
    take(t);
    const skeleton = romanize(t);
    if (!skeleton || skeleton === t) continue;
    take(hasArabicScript(t) ? skeleton : SKELETON_MARK + skeleton);
  }
  return out;
}

/**
 * The multiplier the second pass gives one product. `answered` is every typed
 * word the product answers in ANY field (./index.ts `answeredWords`): the head
 * must carry all of them, so a nozzle filed under «A1 parts» or tagged #a1 is
 * not the thing «nozzle a1» names just because its head says «Nozzle». Without
 * it, the words its names answer. Exported for the tests.
 */
export function rankBoost(facts: RankFacts, matched: Matched, answered?: ReadonlySet<string>): number {
  const names = facts.names.filter((n) => typeof n === 'string' && n.trim() !== '');
  const required = new Set<string>(answered ?? []);
  if (!answered) for (const n of names) for (const w of wordsAnswered(n, matched)) required.add(w);

  let identityHead: string | null = null;
  if (required.size > 0) {
    for (const n of names) {
      const head = nameHead(n);
      const headWords = wordsAnswered(head, matched);
      if ([...required].every((w) => headWords.has(w))) {
        identityHead = head;
        break;
      }
    }
  }

  let boost = RANK_BOOST[facts.stock];
  if (identityHead !== null) {
    boost *= RANK_BOOST.identity;
    if (facts.printer) boost *= RANK_BOOST.printer;
    if (variantOnly(identityHead, matched)) boost *= RANK_BOOST.variant;
  }
  return boost;
}

/**
 * Whether some word the query matched appears in the head ONLY with a variant
 * word after it that the query did not say: «Bambu Lab A1 mini / A1 mini
 * Combo» for «a1». «Bambu Lab A1 / A1 Combo» has a bare «A1» and is not.
 */
function variantOnly(head: string, matched: Matched): boolean {
  const words = normalizeSearchText(head).split(' ').filter(Boolean);
  const qualified = new Map<string, boolean>();
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (!((matched.get(w)?.score ?? 0) > 0)) continue;
    const next = words[i + 1];
    const isVariant = next !== undefined && MODEL_VARIANTS.has(next) && !((matched.get(next)?.score ?? 0) > 0);
    qualified.set(w, (qualified.get(w) ?? true) && isVariant);
  }
  return [...qualified.values()].some(Boolean);
}

/**
 * The pool, re-ordered by the first pass's score times `rankBoost`. Only the
 * products `facts` names are kept — the caller reads facts only for products
 * a shopper may see, so this is also the visibility cut. Ties keep the first
 * pass's order.
 */
export function rerankSearch(
  pool: readonly ScoredProduct[],
  matched: Matched,
  facts: ReadonlyMap<string, RankFacts>,
  answered?: ReadonlyMap<string, ReadonlySet<string>>
): string[] {
  const out: Array<{ id: string; score: number; at: number }> = [];
  pool.forEach((p, at) => {
    const f = facts.get(p.product_id);
    if (f) out.push({ id: p.product_id, score: p.score * rankBoost(f, matched, answered?.get(p.product_id)), at });
  });
  out.sort((a, b) => b.score - a.score || a.at - b.at);
  return out.map((o) => o.id);
}
