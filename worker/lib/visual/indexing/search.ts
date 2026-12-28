import type { Env } from '../../types';
import { matches } from './catalog';
import { configured, decode, engine, IndexError } from './engine';
import { control, restore } from './jobs';

type Status = 'match' | 'similar' | 'none';
interface Hit {
  product_id: string;
  image_id: string;
  option_value_id?: string;
  variant_id?: string;
  color_id?: string;
  score: number;
  shared: boolean;
}
interface Answer {
  status: Status;
  candidates: { id: string; score: number }[];
}
type Mapping = Required<Omit<Hit,'score' | 'shared'>> & { digest: string; shared: number };

async function matchIndex(env: Env, bytes: Uint8Array, mime: string, signal?: AbortSignal) {
  if (signal?.aborted) throw new IndexError('aborted');
  const { active, restoring, busy } = await control(env.DB);
  if (!active || busy) throw new IndexError('index_not_ready');
  const search = () => engine(env, '/v1/search/' + active, bytes, mime, signal);
  // The cursor tells us a previous invocation already found a cold service.
  // Continue with catalog data only. Never upload the crop on intermediate
  // chunks, and never run two chunks inside one public request.
  if (restoring && !(await restore(env, active))) throw new IndexError('index_not_ready');
  let raw;
  try {
    raw = await search();
  } catch (error) {
    if (restoring || signal?.aborted || !(error instanceof IndexError) || error.code !== 'index_not_ready') throw error;
    if (!(await restore(env, active))) throw new IndexError('index_not_ready');
    raw = await search();
  }
  const answer = decode<Answer>(raw);
  if (!['match', 'similar', 'none'].includes(answer?.status) || !Array.isArray(answer.candidates)
      || answer.candidates.length > 64 || answer.candidates.some(c =>
        !/^[0-9a-f]{64}$/.test(c.id) || !Number.isFinite(c.score) || c.score < 0 || c.score > 1)) {
    throw new IndexError('invalid_engine_reply');
  }
  const hits: Hit[] = [];
  const none = { status: 'none' as const, hits };
  if (answer.status === 'none' || !answer.candidates.length) return none;
  const ordered = answer.candidates.sort((a, b) => b.score - a.score);
  const { results } = await env.DB.prepare(matches)
    .bind(active, JSON.stringify(ordered.map(c => c.id))).all<Mapping>();
  if (!results.length && (await control(env.DB)).active !== active) throw new IndexError('index_not_ready');
  const byDigest = new Map<string, Mapping[]>();
  for (const row of results) {
    const list = byDigest.get(row.digest);
    if (list) list.push(row);
    else byDigest.set(row.digest, [row]);
  }
  const byProduct = new Map<string, Hit>();
  let ambiguous = !byDigest.has(ordered[0].id);
  for (const { id, score } of ordered) {
    for (const row of byDigest.get(id) ?? []) {
      const prior = byProduct.get(row.product_id);
      // Best photo only. A close second view with different selectors can
      // support the product but cannot identify a specific variant.
      if (prior) {
        if (prior.score - score <= 0.05 && (
          (prior.option_value_id || '') !== row.option_value_id ||
          (prior.color_id || '') !== row.color_id || (prior.variant_id || '') !== row.variant_id
        )) {
          prior.shared = true;
          delete prior.option_value_id;
          delete prior.color_id;
          delete prior.variant_id;
        }
        continue;
      }
      const hit: Hit = { product_id: row.product_id, image_id: row.image_id, score, shared: !!row.shared };
      if (!hit.shared && answer.status === 'match') {
        if (row.option_value_id) hit.option_value_id = row.option_value_id;
        if (row.color_id) hit.color_id = row.color_id;
        if (row.variant_id) hit.variant_id = row.variant_id;
      }
      byProduct.set(row.product_id, hit);
    }
  }
  hits.push(...byProduct.values());
  if (!hits.length) return none;
  ambiguous ||= hits[0].shared || (hits.length > 1 && hits[0].score - hits[1].score <= 0.05);
  if (ambiguous) {
    for (const hit of hits) {
      delete hit.option_value_id;
      delete hit.color_id;
      delete hit.variant_id;
    }
  }
  return { status: ambiguous ? 'similar' as const : answer.status, hits };
}

export async function indexSearch(env: Env, bytes: Uint8Array, contentType: string, signal?: AbortSignal):
Promise<{status: Status; hits: Hit[]}> {
  try {
    configured(env);
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(contentType)) throw new IndexError('invalid_image', 415);
    if (!bytes.length || bytes.length > 2 * 1024 * 1024) throw new IndexError('invalid_image', 413);
    return await matchIndex(env, bytes, contentType, signal);
  } catch (error) {
    if (error instanceof IndexError && error.status !== 409) throw error;
    throw new IndexError('index_not_ready');
  }
}
