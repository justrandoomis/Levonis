import type { Env } from '../../types';
import { visualCatalogSource } from '../../imageConvert';
import { readResponseBytes } from '../../fetchGuard';
import { sha256Hex } from '../../crypto';
import { getMediaObject, headMediaObject, isSafeMediaKey } from '../../mediaStorage';

export class IndexError extends Error {
  constructor(public readonly code: string, public readonly status = 503) {
    super(code);
  }
}

export interface Manifest {
  version: string;
  processing: string;
  settings: string;
  namespace: string;
  automatic: number;
  created_at: number;
  state: 'building' | 'ready';
  loaded: number;
  after_digest: string;
  total: number;
  error: string | null;
}

export function configured(env: Env) {
  if (env.VISUAL_ENABLED !== '1' || !env.VISUAL_TOKEN || (!env.VISUAL_CPU && !env.VISUAL_URL) || !env.R2_PRIVATE) {
    throw new IndexError('index_not_ready');
  }
  // No DNS resolution or network fallback for the private service.
  if (env.VISUAL_CPU) return { origin: 'https://visual-cpu.invalid', token: env.VISUAL_TOKEN, bucket: env.R2_PRIVATE };
  const url = new URL(env.VISUAL_URL!);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new IndexError('invalid_engine_origin');
  }
  return { origin: url.origin, token: env.VISUAL_TOKEN, bucket: env.R2_PRIVATE };
}

export async function engine(env: Env, path: string, data?: Uint8Array | string, mime = 'application/json', signal?: AbortSignal) {
  const { origin, token } = configured(env);
  if (!/^\/(?:ready|v1\/(?:features|(?:index|search)\/[A-Za-z0-9_-]{1,80}))$/.test(path)) {
    throw new IndexError('invalid_engine_path');
  }
  const abort = new AbortController();
  const cancel = () => abort.abort();
  if (signal?.aborted) throw new IndexError('aborted');
  signal?.addEventListener('abort', cancel, { once: true });
  const ms = path.startsWith('/v1/search/') ? (env.VISUAL_CPU ? 14_000 : 8_000) :
    path.startsWith('/v1/index/') ? 65_000 : 20_000;
  const timeout = setTimeout(cancel, ms);
  try {
    const init: RequestInit = {
      method: data === undefined ? 'GET' : 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': mime, 'Cache-Control': 'no-store' },
      // Workers supports "manual" without compatibility flags. Refuse all
      // redirects below so credentials and request bytes stay at this origin.
      body: data, redirect: 'manual', signal: abort.signal,
    };
    const response = env.VISUAL_CPU
      ? await env.VISUAL_CPU.fetch(new Request(origin + path, init))
      : await fetch(origin + path, init);
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 409) throw new IndexError('index_not_ready');
      if ([400, 413, 415, 422].includes(response.status) && mime !== 'application/json') {
        throw new IndexError('invalid_image', response.status);
      }
      throw new IndexError('engine_unavailable');
    }
    // Read under the same deadline, including the response body.
    const bytes = await readResponseBytes(response, { maxBytes: 256 * 1024 });
    if (!bytes.length) throw new IndexError('invalid_engine_reply');
    return bytes;
  } catch (error) {
    if (error instanceof IndexError) throw error;
    throw new IndexError(abort.signal.aborted ? 'timeout' : 'engine_unavailable');
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', cancel);
  }
}

export function decode<T>(body: Uint8Array): T {
  try {
    return JSON.parse(new TextDecoder().decode(body)) as T;
  } catch {
    throw new IndexError('invalid_engine_reply');
  }
}

export async function readiness(env: Env) {
  const data = decode<{
    ready: boolean; processing: string; settings: Record<string, unknown>;
    versions: {version: string; count: number}[];
    compatible?: {processing: string; settings: Record<string, unknown>}[];
  }>(await engine(env, '/ready'));
  if (!data?.ready || !data.processing || !data.settings || !Array.isArray(data.versions)) {
    throw new IndexError('engine_unavailable');
  }
  const settings = JSON.stringify(data.settings);
  const namespace = await sha256Hex(JSON.stringify([data.processing, settings]));
  const compatibleNamespaces = await Promise.all((data.compatible ?? []).slice(0, 4).map(
    c => sha256Hex(JSON.stringify([c.processing, JSON.stringify(c.settings)]))
  ));
  return { processing: data.processing, settings, namespace, versions: data.versions, compatibleNamespaces };
}

const featureKey = (manifest: Manifest, id: string) => 'visual/' + manifest.namespace + '/' + id + '.bin';

export async function readSource(env: Env, manifest: Manifest, key: string, known?: {etag: string; digest: string} | null) {
  if (!isSafeMediaKey(key) || !key.startsWith('products/') || !key.endsWith('.webp')) {
    throw new IndexError('unsafe_source');
  }
  const { bucket } = configured(env);
  const head = await headMediaObject(env, 'public', key);
  if (!head) throw new IndexError('source_missing');
  if (head.size <= 0 || head.size > 8 * 1024 * 1024) throw new IndexError('source_size');
  const cached = known !== undefined ? (known?.etag === head.etag ? known : null) : await env.DB.prepare('SELECT digest FROM visual_files WHERE object_key=? AND etag=?')
    .bind(key, head.etag).first<{digest:string}>();
  let digest = cached?.digest;
  if (!digest || !(await bucket.head(featureKey(manifest, digest)))) {
    const source = await getMediaObject(env, 'public', key);
    if (!source || source.etag !== head.etag || source.size !== head.size) throw new IndexError('source_changed');
    const bytes = await visualCatalogSource(env, new Uint8Array(await source.arrayBuffer()));
    if (typeof bytes === 'string') throw new IndexError(
      bytes === 'oversize' ? 'source_size' : bytes === 'unsafe' ? 'invalid_image' : 'image_transform_unavailable'
    );
    // The feature blob embeds this digest. A scaled public original must
    // use the hash of the exact bytes handed to the extractor.
    digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
      b => b.toString(16).padStart(2, '0')).join('');
    const destination = featureKey(manifest, digest);
    if (!(await bucket.head(destination))) {
      const features = await engine(env, '/v1/features', bytes, 'image/webp');
      if (features.length > MAX_FEATURE_BYTES) throw new IndexError('features_too_large');
      await bucket.put(destination, features, { httpMetadata: { contentType: 'application/octet-stream' } });
    }
  }
  return { digest, etag: head.etag };
}

// The CPU service accepts 175000 base64 characters per feature and 8 MiB
// per request. Even 24 maximal features plus 232 reused IDs fit comfortably.
const MAX_FEATURE_BYTES = 131_250;
function base64(bytes: Uint8Array) {
  let raw = '';
  for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(raw);
}

// One bounded chunk per invocation, including a cold restart. No per-query
// gallery walks or R2 operations while the CPU service holds the active set.
export async function loadChunk(env: Env, m: Manifest, base?: string) {
  const { bucket } = configured(env);
  const { results } = await env.DB.prepare(`
    WITH batch AS (SELECT DISTINCT digest FROM visual_images
      WHERE version=? AND digest>? ORDER BY digest LIMIT 256)
    SELECT batch.digest,EXISTS(SELECT 1 FROM visual_images prev WHERE prev.version=? AND prev.digest=batch.digest) AS reuse
    FROM batch ORDER BY batch.digest`)
    .bind(m.version, m.after_digest, base ?? '').all<{ digest: string; reuse: number }>();
  if (!results.length || !m.total) throw new IndexError('index_incomplete');
  const selected: typeof results = [];
  let reads = 0;
  for (const item of results) {
    if (!item.reuse && ++reads > 24) break;
    selected.push(item);
  }
  const entries: {id: string; data?: string}[] = selected.map(row => ({id: row.digest}));
  // Four lanes leave connection headroom. Preserve D1 cursor order even
  // when a later object arrives first. Never upload an incomplete chunk.
  let cursor = 0;
  const lane = async () => {
    while (cursor < selected.length) {
      const i = cursor++;
      const {digest, reuse} = selected[i];
      if (reuse) continue;
      const object = await bucket.get(featureKey(m, digest));
      if (!object || !object.size || object.size > MAX_FEATURE_BYTES) {
        await object?.body?.cancel();
        throw new IndexError('features_missing');
      }
      const bytes = new Uint8Array(await object.arrayBuffer());
      if (bytes.length !== object.size) throw new IndexError('features_missing');
      entries[i].data = base64(bytes);
    }
  };
  const lanes = await Promise.allSettled(Array.from({length: Math.min(4, selected.length)}, lane));
  for (const result of lanes) if (result.status === 'rejected') throw result.reason;
  const count = m.loaded + entries.length;
  const final = count === m.total;
  const reply = decode<{ version: string; count: number; ready: boolean }>(
    await engine(env, '/v1/index/' + m.version, JSON.stringify({ entries, base, reset: m.loaded === 0, final, total: m.total }))
  );
  if (reply.version !== m.version || reply.count !== count || reply.ready !== final) {
    throw new IndexError('index_incomplete');
  }
  return { loaded: final ? 0 : count, after: final ? '' : entries[entries.length - 1].id, final };
}
