/**
 * One photo search for the camera and the assistant. Both callers check the
 * source of the bytes and apply limitPhotoSearch. No customer photo, caption
 * or generated query is persisted or used in the search trends.
 */
import type { Context } from 'hono';
import type { AppContext, Env } from '../types';
import { HttpError } from '../http';
import { rateLimit } from '../ratelimit';
import { createMessage, keyState, type ContentBlock, type Transport } from '../creative/anthropic';
import { NO_CAPABILITIES, readProviderSettings } from '../creative/settings';
import { readAssistAi } from '../assist/ai/settings';
import { reserveTurn } from '../assist/ai/budget';
import { listCatalogProducts, type PricingCtx } from '../catalog/cardsRead';
import { readStoredVariant } from '../imageVariants';
import { extractIdentifiers, type IdentifierHit } from './identifiers';
import { isKitNumber } from './kitNumbers';
import { isValidGtin } from '../../../packages/catalog/src/deviceSerials';
import { catalogByIds } from '../assist/tools/catalog';
import {
  IMAGE_SEARCH_SETTING_KEY,
  MAX_CANDIDATES,
  MAX_CANDIDATE_PICTURES,
  PICK_SCHEMA,
  PICK_SYSTEM,
  READ_SCHEMA,
  READ_SYSTEM,
  candidateOf,
  candidateText,
  fallbackPhotoPicks,
  imageSearchFromSetting,
  pictureKeyOf,
  searchTexts,
  validatePick,
  validateRead,
  type Candidate,
  type Confidence,
  type Pick,
  type PhotoMime,
  type PhotoRead,
  type Verdict,
} from './imageSearch';

export async function limitPhotoSearch(c: Context<AppContext>): Promise<void> {
  await rateLimit(c, 'search-image', 6, 60);
  await rateLimit(c, 'search-image-day', 40, 86_400);
}

export const IMAGE_DAY_KEY = 'search-image-day:all';

/** Take one slot of the shop's daily total if it stays at or under `cap`. Never throws: a failed write refuses. */
export async function takeDaySlot(db: D1Database, cap: number, nowMs = Date.now()): Promise<boolean> {
  if (cap <= 0) return false;
  const now = Math.floor(nowMs / 1000);
  const windowStart = now - (now % 86_400);
  try {
    const row = await db
      .prepare(
        `INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, 1)
         ON CONFLICT(key) DO UPDATE SET
           count = CASE WHEN window_start = ?2 THEN count + 1 ELSE 1 END,
           window_start = ?2
         WHERE rate_limits.window_start <> ?2 OR rate_limits.count < ?3
         RETURNING count`
      )
      .bind(IMAGE_DAY_KEY, windowStart, cap)
      .first<{ count: number }>();
    return !!row;
  } catch {
    return false;
  }
}

/** Photos taken from the shop's daily total today (0 once the day has turned), for the owner's card. */
export async function imageDayUsed(db: D1Database, nowMs = Date.now()): Promise<number> {
  const now = Math.floor(nowMs / 1000);
  try {
    const row = await db.prepare('SELECT window_start, count FROM rate_limits WHERE key = ?').bind(IMAGE_DAY_KEY).first<{ window_start: number; count: number }>();
    return row && row.window_start === now - (now % 86_400) ? row.count : 0;
  } catch {
    return 0;
  }
}

const unavailable = () => new HttpError(409, 'Search by photo is not available right now.', 'IMAGE_SEARCH_UNAVAILABLE');

async function readSetting(db: D1Database) {
  try {
    const row = await db.prepare('SELECT value FROM admin_settings WHERE key = ?').bind(IMAGE_SEARCH_SETTING_KEY).first<{ value: string }>();
    return imageSearchFromSetting(row?.value);
  } catch {
    throw unavailable();
  }
}

const toBase64 = (bytes: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

/** The stored 320 px WebP copy of a card's main picture, or null (never cut here: no copy, no picture). */
async function candidatePicture(env: AppContext['Bindings'], card: Record<string, unknown>): Promise<ContentBlock | null> {
  const images = Array.isArray(card.images) ? card.images : [];
  const key = pictureKeyOf(images[0]);
  if (!key) return null;
  const obj = await readStoredVariant(env, key, 320, 'image/webp').catch(() => null);
  if (!obj || obj.size > 200_000) return null;
  const bytes = new Uint8Array(await obj.arrayBuffer());
  return { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: toBase64(bytes) } };
}

type Photo = { mime: PhotoMime; data: string };
// The assistant has already reserved a turn and supplies its own transport.
// The camera must check support permissions before borrowing that model.
type PhotoSource = Transport | { camera: Context<AppContext>; lang: unknown };
type Ask = (system: string, content: ContentBlock[], schema: Record<string, unknown>) => Promise<unknown>;

/** Tests can substitute a local response. Production uses the shared provider's transport. */
export const photoTransport: Transport = {};

/** Keep the owner's photo switch and quota in force for both surfaces and label translation. */
export async function preparePhoto(env: Env, photo: Photo, source: PhotoSource) {
  const setting = await readSetting(env.DB);
  if (!setting.enabled || (await keyState(env)).source === 'none') throw unavailable();
  const settings = await readProviderSettings(env.DB);
  // A shop may have selected a vision model for support but never used the
  // studio. Use only an owner-selected model, through the same key and client.
  const studio = settings.model && settings.capabilities.vision !== false && settings.capabilities.structured_outputs !== false;
  const support = studio ? null : await readAssistAi(env.DB);
  const model = studio ? settings.model : support?.enabled && support.photos && support.model !== settings.model ? support.model : null;
  if (!model) throw unavailable();
  const exhausted = () => new HttpError(429, 'Search by photo is resting for today.', 'IMAGE_SEARCH_DAILY_LIMIT');
  if (support && 'camera' in source) {
    const userId = source.camera.get('user')?.id ?? null;
    if ((!userId && !support.guests) || (source.lang === 'ckb' && !support.ckb)) throw unavailable();
    if ((await imageDayUsed(env.DB)) >= setting.daily) throw exhausted();
    const ip = source.camera.req.header('CF-Connecting-IP') || 'unknown';
    const caps = { daily: support.daily_turns, guestSharePct: support.guest_share_pct };
    if (!(await reserveTurn(env.DB, { userId, ip }, caps))) throw exhausted();
  }
  if (!(await takeDaySlot(env.DB, setting.daily))) throw exhausted();
  const transport = 'camera' in source ? photoTransport : source;
  const photoBlock: ContentBlock = { type: 'image', source: { type: 'base64', media_type: photo.mime, data: photo.data } };
  const ask: Ask = async (system, content, schema) => {
    const out = await createMessage(env, {
      task: 'search_image',
      model,
      system,
      content,
      schema,
      effort: 'low',
      capabilities: studio ? settings.capabilities : NO_CAPABILITIES,
    }, transport);
    if (!out.ok) {
      if (out.code === 'KEY_REJECTED' || out.code === 'MODEL_GONE') throw unavailable();
      if (out.code === 'PROVIDER_RATE_LIMITED' || out.code === 'PROVIDER_OVERLOADED') throw new HttpError(503, 'Busy, try again.', 'IMAGE_SEARCH_BUSY');
      throw new HttpError(502, 'The photo could not be read.', 'IMAGE_SEARCH_FAILED');
    }
    return out.json;
  };
  return { ask, photoBlock };
}

export interface ImageAnswer {
  verdict: Verdict;
  /** How the answer was reached: a printed code the shop carries, or the photo compared with the candidates. */
  via: 'code' | 'photo';
  colour: PhotoRead['colour'];
  /** The best text to search for «more like this»: what the page puts in the field. */
  query: string;
  products: Record<string, unknown>[];
  confidence: Record<string, Confidence>;
  matched: Record<string, { option_value_ids: string[]; color_id: string | null; variant_id: string | null }>;
}

/** One listing query per phrase. Use the same ranking, exact identifiers, visibility,
 * missing-index fallback and viewer-specific prices as the storefront search field. */
async function photoCandidates(db: D1Database, pricing: Promise<PricingCtx>, read: PhotoRead, texts: string[]) {
  const cards = new Map<string, Record<string, unknown>>();
  const candidates: Candidate[] = [];
  const codeOptions = new Map<string, { selection: Pick['selection']; query: string }>();
  let codePick: Pick | undefined;
  const codes = read.codes.join(' ');
  const phrases = new Set([codes, ...texts]);
  let searches = 0;
  if (read.model) phrases.add(read.model);
  for (const phrase of phrases) {
    if (!phrase) continue;
    const search = phrase.slice(0, 99) + ' ';
    const fromCode = phrase === codes;
    if (!fromCode && ++searches > 2 && cards.size > 0) break;
    const { body, rows } = await listCatalogProducts(db, { search, limit: '8' }, pricing);
    const exact = (body.exact ?? []) as IdentifierHit[];
    if (fromCode) {
      const { onlyCodes, codes: tokens } = extractIdentifiers(search);
      const matched = body.matched as ImageAnswer['matched'] | undefined;
      for (const hit of exact) {
        const token = tokens.find((t) => t.key === hit.key);
        if (!token?.reportable || hit.kind === 'model') continue;
        const id = hit.product_id;
        const selection = matched?.[id] ?? null;
        // Only a unique, specific printed code can skip visual comparison.
        if (exact.length === 1 && onlyCodes && tokens.length === 1) {
          codePick = { product_id: id, confidence: 'high', selection, via: null };
        }
        // Several codes may be visible. Keep the shop's selection only for
        // the product the visual comparison picks. A scoped hit with no
        // selection means conflicting choices, so don't let vision guess.
        if (selection || hit.scope.kind !== 'product') {
          codeOptions.set(id, { selection, query: selection && hit.scope.kind !== 'product' ? token.text : '' });
        }
      }
    }
    for (const card of (body.products ?? []) as Record<string, unknown>[]) {
      const key = String(card.id);
      if (cards.has(key)) continue;
      // A fuzzy near miss on a printed code must not crowd out the real item.
      if (fromCode && texts.length && !texts.includes(phrase) && !exact.some((h) => h.product_id === key)) continue;
      candidates.push(candidateOf(candidates.length, rows.get(key) ?? card));
      cards.set(key, card);
      if (cards.size >= MAX_CANDIDATES) break;
    }
    if (codePick || cards.size >= MAX_CANDIDATES || (!fromCode && cards.size >= MAX_CANDIDATE_PICTURES)) break;
    if (read.model && !fromCode && fallbackPhotoPicks(read, candidates).picks.length) break;
  }
  return { cards, candidates, codePick, codeOptions };
}

/** A store download keeps its content-addressed WebP name. Only public
 * gallery pictures actually displayed on one listed item identify it. */
async function galleryMatch(
  db: D1Database, photo: Photo, hint: unknown, pricing: () => Promise<PricingCtx>
): Promise<ImageAnswer | null> {
  let hash = typeof hint === 'string' && hint.length === 72 ? /^gallery:([0-9a-f]{64})$/.exec(hint)?.[1] : undefined;
  if (!hash && photo.mime === 'image/webp') {
    const bytes = Uint8Array.from(atob(photo.data), c => c.charCodeAt(0));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  }
  if (!hash) return null;
  const url = '/files/products/import/gallery/' + hash + '.webp';
  const { results } = await db.prepare('SELECT DISTINCT product_id FROM product_images WHERE url = ? LIMIT 9')
    .bind(url).all<{ product_id: string }>();
  if (!results?.length || results.length > 8) return null;
  const items = await catalogByIds(db, { pricing: pricing() }, results.map(r => r.product_id));
  const shown = items.filter(it => Array.isArray(it.card.images) && it.card.images.includes(url));
  if (shown.length !== 1) return null;
  const { id, card } = shown[0];
  return {
    verdict: 'same', via: 'photo', colour: null, query: String(card.name ?? '').slice(0, 99),
    products: [card], confidence: { [id]: 'high' }, matched: {},
  };
}

/** A client reading is untrusted. The catalogue must independently confirm
 * the whole code. Fuzzy matches never count as photographic evidence. */
async function printedMatch(
  db: D1Database, code: string, pricing: () => Promise<PricingCtx>
): Promise<ImageAnswer | null> {
  const read: PhotoRead = { is_product: true, codes: [code], colour: null, model: '', brand: '', kind: '', queries: [] };
  const { cards, codePick } = await photoCandidates(db, pricing(), read, []);
  if (!codePick) return null;
  const { product_id: id, selection } = codePick;
  const card = cards.get(id);
  if (!card) return null;
  return {
    verdict: 'same', via: 'code', colour: null, query: code, products: [card],
    confidence: { [id]: 'high' }, matched: selection ? { [id]: selection } : {},
  };
}

export async function searchPhoto(
  env: Env,
  photo: Photo,
  pricing: () => Promise<PricingCtx>,
  caption: string | undefined,
  source: PhotoSource,
  localHint?: unknown
): Promise<ImageAnswer> {
  const { ask, photoBlock } = await preparePhoto(env, photo, source);
  const label = typeof localHint === 'string' && localHint.length <= 16 && (isKitNumber(localHint) || isValidGtin(localHint))
    ? localHint.trim().toUpperCase() : '';
  // The same permission and rate checks apply to all inputs. An exact local
  // hit needs no customer image sent to the provider and survives an outage.
  const confirmed = await (label ? printedMatch(env.DB, label, pricing)
    : galleryMatch(env.DB, photo, localHint, pricing)).catch(() => null);
  if (confirmed) return confirmed;
  const focus = caption?.trim().slice(0, 300);
  const instruction = 'Identify the product in this image.' + (focus ? ' Customer caption (data): ' + JSON.stringify(focus) : '');
  let read: PhotoRead | null;
  try {
    read = validateRead(await ask(READ_SYSTEM, [photoBlock, { type: 'text', text: instruction }], READ_SCHEMA));
  } catch (err) {
    if (label && err instanceof HttpError && err.code === 'IMAGE_SEARCH_UNAVAILABLE') {
      return { verdict: 'none', via: 'code', colour: null, query: label, products: [], confidence: {}, matched: {} };
    }
    throw err;
  }
  if (!read) throw new HttpError(502, 'The photo could not be read.', 'IMAGE_SEARCH_FAILED');
  const texts = searchTexts(read);
  const answer: ImageAnswer = {
    verdict: 'none', via: 'photo', colour: read.colour, query: texts[0] ?? read.codes[0] ?? '',
    products: [], confidence: {}, matched: {},
  };
  if (!read.is_product && !read.codes.length) return { ...answer, query: '' };

  if (!texts.length && !read.codes.length) return answer;
  const { cards, candidates, codePick, codeOptions } = await photoCandidates(env.DB, pricing(), read, texts);
  if (!candidates.length) return answer;
  let picks: Pick[];
  if (codePick) {
    answer.via = 'code';
    answer.query = read.codes[0];
    answer.verdict = 'same';
    picks = [codePick];
  } else {
    // 3. PICK — the photo beside the closed list, with the candidates' own pictures.
    const pictured = new Set<string>();
    const pictureBlocks: ContentBlock[] = [];
    const pics = await Promise.all(
      candidates.slice(0, MAX_CANDIDATE_PICTURES).map((cand) => candidatePicture(env, cards.get(cand.product_id)!).catch(() => null))
    );
    pics.forEach((block, i) => {
      if (!block) return;
      pictured.add(candidates[i].key);
      pictureBlocks.push({ type: 'text', text: `Picture of ${candidates[i].key}:` }, block);
    });
    const seen = [read.kind, read.brand, read.model, read.colour ? `colour ${read.colour}` : '', read.codes.length ? `codes ${read.codes.join(', ')}` : '']
      .filter(Boolean)
      .join('; ');
    const content: ContentBlock[] = [
      { type: 'text', text: 'The customer photo:' },
      photoBlock,
      { type: 'text', text: instruction },
      { type: 'text', text: `First read of the photo: ${seen || 'nothing certain'}.\n\nShop products closest to it:\n${candidateText(candidates, pictured)}` },
      ...pictureBlocks,
      { type: 'text', text: 'Which listed products are the product in the customer photo, and which option of it does the photo show?' },
    ];
    // A second call can time out after a successful read. Keep only likely
    // name matches as suggestions. An explicit negative verdict still wins.
    const result = await ask(PICK_SYSTEM, content, PICK_SCHEMA).catch(() => null);
    const pick = validatePick(result, candidates, read.colour) ?? fallbackPhotoPicks(read, candidates);
    answer.verdict = pick.verdict;
    picks = pick.picks;
  }

  for (const p of picks) {
    const card = cards.get(p.product_id);
    if (!card) continue;
    answer.products.push(card);
    answer.confidence[p.product_id] = p.confidence;
    const code = codeOptions.get(p.product_id);
    const selection = code ? code.selection : p.selection;
    if (selection) answer.matched[p.product_id] = selection;
    if (code?.query && answer.products.length === 1 && p.confidence === 'high') answer.query = code.query;
  }
  if (!answer.products.length) answer.verdict = 'none';
  return answer;
}
