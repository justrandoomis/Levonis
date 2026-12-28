import type { Env } from '../../types';
import { headMediaObject } from '../../mediaStorage';
import { catalog, columns, unchanged } from './catalog';
import { IndexError, loadChunk, readSource, readiness, type Manifest } from './engine';

type Readiness = Awaited<ReturnType<typeof readiness>>;
type Target = 'active' | 'pending' | 'previous';

// This query is also the warm path's only metadata read. The lease hint
// spares a futile CPU request during a restore. D1 remains the authority.
interface Control {
  active: string | null;
  previous: string | null;
  pending: string | null;
  dirty: number;
  paused: number;
  checked_at: number;
  probe_after: string;
  active_namespace: string | null;
  active_total: number;
  needs_upgrade: number;
  restoring: number;
  busy: number;
}

export async function control(db: D1Database) {
  const row = await db.prepare(`SELECT c.*,v.namespace AS active_namespace,COALESCE(v.total,0) AS active_total,
      COALESCE(v.loaded>0,0) AS restoring,COALESCE(v.lease_until>unixepoch(),0) AS busy,
      COALESCE(v.error='processing_changed',0) AS needs_upgrade
    FROM visual_control c LEFT JOIN visual_versions v ON v.version=c.active
    WHERE c.singleton=1`).first<Control>();
  if (!row) throw new IndexError('index_not_ready');
  return row;
}

export async function manifest(db: D1Database, version: string) {
  const row = await db.prepare('SELECT * FROM visual_versions WHERE version=?').bind(version).first<Manifest>();
  if (!row) throw new IndexError('unknown_version', 409);
  return row;
}

export async function inspect(db: D1Database, version?: string) {
  const pointer = await control(db);
  const id = version || pointer.pending || pointer.active;
  if (!id) return { ...pointer, version: null };
  const [metadata, stats, errors] = await db.batch<Record<string, unknown>>([
    db.prepare('SELECT version,state,processing,automatic,loaded,total,error FROM visual_versions WHERE version=?').bind(id),
    db.prepare(`SELECT COUNT(*) AS photos,COUNT(DISTINCT product_id) AS products,
      COUNT(DISTINCT object_key) AS files,COUNT(DISTINCT digest) AS fingerprints,
      COUNT(*)-COUNT(digest) AS remaining,COUNT(error) AS failed FROM visual_images WHERE version=?`).bind(id),
    db.prepare(`SELECT product_id,image_id,attempts,error FROM visual_images
      WHERE version=? AND error IS NOT NULL LIMIT 10`).bind(id),
  ]);
  if (!metadata.results[0]) throw new IndexError('unknown_version', 409);
  return { ...pointer, ...metadata.results[0], version: id, ...stats.results[0], errors: errors.results };
}

export function dryRun(db: D1Database) {
  return db.prepare(`WITH ${catalog()}
    SELECT COUNT(*) AS photos, COUNT(DISTINCT product_id) AS products,
      COUNT(DISTINCT object_key) AS files,
      COUNT(DISTINCT CASE WHEN f.digest IS NULL THEN e.object_key END) AS uncached_files
    FROM eligible e LEFT JOIN visual_files f USING (object_key)`).first();
}

// One progress query per CLI step. Reserve full aggregates and the error
// listing for explicit status requests.
export async function stepReport(db: D1Database, version: string) {
  const row = await db.prepare(`SELECT version,state,loaded,total,error,
      (SELECT COUNT(*) FROM visual_images WHERE version=v.version AND digest IS NULL) AS remaining
    FROM visual_versions v WHERE version=?`).bind(version)
    .first<{version:string; state:string; loaded:number; total:number; error:string|null; remaining:number}>();
  if (!row) throw new IndexError('superseded', 409);
  return row;
}

// Resolve the manifest and exchange the pending build in one D1 transaction.
// Older requests may finish immutable content writes but lose their D1 lease.
export async function start(env: Env, automatic = false, status?: Readiness) {
  const { processing, settings, namespace } = status ?? await readiness(env);
  const version = crypto.randomUUID().replace(/-/g, '');
  const db = env.DB;
  const [claimed] = await db.batch([
    db.prepare(`UPDATE visual_control SET pending=?,dirty=0 WHERE singleton=1
      AND NOT EXISTS(SELECT 1 FROM visual_versions v WHERE v.version=visual_control.pending AND v.lease_until>unixepoch())
      ${automatic ? 'AND paused=0 AND pending IS NULL' : ''}`).bind(version),
    db.prepare(`INSERT INTO visual_versions (version,processing,settings,namespace,automatic)
      SELECT pending,?,?,?,? FROM visual_control WHERE pending=?`)
      .bind(processing, settings, namespace, +automatic, version),
    db.prepare(`INSERT INTO visual_images (version,${columns},etag,digest)
      WITH ${catalog()}
      SELECT ?,e.*,f.etag,f.digest FROM eligible e LEFT JOIN visual_files f
        ON f.object_key=e.object_key AND ?=1 AND EXISTS (
          SELECT 1 FROM visual_versions v JOIN visual_control c ON v.version=c.active
          WHERE v.namespace=? AND EXISTS (SELECT 1 FROM visual_images old
            WHERE old.version=c.active AND old.object_key=e.object_key AND old.digest=f.digest))
      WHERE EXISTS (SELECT 1 FROM visual_control WHERE pending=?)`)
      .bind(version, +automatic, namespace, version),
    // Metadata for active, previous and the new build is retained. File bodies
    // are immutable and shared by every version in the same settings namespace.
    db.prepare(`DELETE FROM visual_versions WHERE version NOT IN (
      SELECT COALESCE(active,'') FROM visual_control UNION SELECT COALESCE(previous,'') FROM visual_control
      UNION SELECT COALESCE(pending,'') FROM visual_control)`),
  ]);
  if (!claimed.meta.changes) throw new IndexError('build_in_progress', 409);
  return version;
}

// The CPU service has one staging buffer. Claim an invocation-wide writer
// across the handful of retained versions, and check that the requested
// pointer still names this version. UPDATE RETURNING avoids a second D1 read.
async function withLease<T>(db: D1Database, version: string, target: Target, work: (m: Manifest, lease: string) => Promise<T>) {
  const lease = crypto.randomUUID();
  const m = await db.prepare(`UPDATE visual_versions SET lease=?,lease_until=unixepoch()+240
    WHERE version=? AND version=(SELECT ${target} FROM visual_control WHERE singleton=1)
      AND NOT EXISTS(SELECT 1 FROM visual_versions writer WHERE writer.lease_until>unixepoch())
    RETURNING *`).bind(lease, version).first<Manifest>();
  if (!m) throw new IndexError('busy_or_superseded', 409);
  try {
    return await work(m, lease);
  } finally {
    await db.prepare('UPDATE visual_versions SET lease=NULL,lease_until=0 WHERE version=? AND lease=?')
      .bind(version, lease).run();
  }
}

const ownsBuild = `EXISTS (SELECT 1 FROM visual_versions v JOIN visual_control c ON c.pending=v.version
  WHERE v.version=? AND v.lease=? AND v.lease_until>unixepoch() AND v.state='building')`;

async function extract(env: Env, m: Manifest, lease: string) {
  const db = env.DB;
  const { results } = await db.prepare(`WITH work AS (
      SELECT DISTINCT object_key,attempts FROM visual_images
      WHERE version=? AND digest IS NULL ORDER BY attempts,object_key LIMIT 8)
    SELECT w.object_key,w.attempts,f.etag,f.digest FROM work w LEFT JOIN visual_files f USING(object_key)
    ORDER BY w.attempts,w.object_key`)
    .bind(m.version).all<{ object_key: string; attempts: number; etag: string | null; digest: string | null }>();
  if (!results.length) return false;

  // The ETag hint travelled with the work list. Keep extraction serial to
  // avoid concurrent 8 MiB decodes and preserve content deduplication. Send
  // all accepted results and failures in one fenced transaction.
  const writes: D1PreparedStatement[] = [];
  let failure: IndexError | undefined;
  for (const { object_key: key, attempts, etag, digest } of results) {
    let file;
    try {
      file = await readSource(env, m, key, etag && digest ? { etag, digest } : null);
    } catch (error) {
      const code = error instanceof IndexError ? error.code : 'storage_unavailable';
      writes.push(db.prepare(`UPDATE visual_images SET error=?,attempts=attempts+1
        WHERE version=? AND object_key=? AND digest IS NULL AND ${ownsBuild}`)
        .bind(code, m.version, key, m.version, lease));
      if (attempts >= 2 || code === 'timeout' || code === 'engine_unavailable') {
        failure = new IndexError(code);
        break;
      }
      continue;
    }
    writes.push(db.prepare(`UPDATE visual_images SET etag=?,digest=?,error=NULL,attempts=attempts+1
      WHERE version=? AND object_key=? AND digest IS NULL AND ${ownsBuild}`)
      .bind(file.etag, file.digest, m.version, key, m.version, lease));
    if (file.etag !== etag || file.digest !== digest) {
      writes.push(db.prepare(`INSERT INTO visual_files (object_key,etag,digest) SELECT ?,?,? WHERE ${ownsBuild}
        ON CONFLICT(object_key) DO UPDATE SET etag=excluded.etag,digest=excluded.digest`)
        .bind(key, file.etag, file.digest, m.version, lease));
    }
  }
  if ((await db.batch(writes)).some(r => !r.meta.changes)) throw new IndexError('superseded', 409);
  if (failure) throw failure;
  return true;
}

function compatible(namespace: string, status: Readiness) {
  return namespace === status.namespace || status.compatibleNamespaces.includes(namespace);
}

function published(version: string, total: number, status: Readiness) {
  return total > 0 && status.versions.some(v => v.version === version && v.count === total);
}

// A retained version may already own most of these digests. Restrict reuse
// to an acknowledged, complete snapshot with identical processing settings.
async function residentBase(db: D1Database, m: Manifest, status: Readiness) {
  if (!status.versions.length) return undefined;
  const row = await db.prepare(`SELECT version FROM visual_versions v
    WHERE v.version<>? AND v.namespace=? AND v.state='ready'
      AND EXISTS(SELECT 1 FROM json_each(?) j WHERE json_extract(j.value,'$.version')=v.version
        AND json_extract(j.value,'$.count')=v.total)
    ORDER BY created_at DESC LIMIT 1`).bind(m.version, m.namespace, JSON.stringify(status.versions))
    .first<{ version: string }>();
  return row?.version;
}

async function progress(db: D1Database, m: Manifest, lease: string, loaded: number, after: string, final: boolean) {
  const changed = await db.prepare(`UPDATE visual_versions SET loaded=?,after_digest=?,error=NULL,lease_until=unixepoch()+240,
    state=CASE WHEN ?=1 THEN 'ready' ELSE state END WHERE version=? AND lease=? AND lease_until>unixepoch()`)
    .bind(loaded, after, +final, m.version, lease).run();
  if (!changed.meta.changes) throw new IndexError('superseded', 409);
  m.loaded = loaded;
  m.after_digest = after;
}

// Never share a request's promise, input or signal across Worker invocations.
// Only the last CPU-acknowledged catalog cursor is shared, through D1.
async function hydrate(env: Env, m: Manifest, lease: string, status: Readiness, chunks = 1) {
  const db = env.DB;
  if (published(m.version, m.total, status)) {
    // A final response can be lost after the engine published the snapshot.
    if (m.loaded || m.error || m.state !== 'ready') await progress(db, m, lease, 0, '', true);
    return true;
  }
  const base = await residentBase(db, m, status);
  try {
    for (let i = 0; i < chunks; i++) {
      const { final, loaded, after } = await loadChunk(env, m, base);
      await progress(db, m, lease, loaded, after, final);
      if (final) return true;
    }
    return false;
  } catch (error) {
    // Only a lost CPU staging buffer or inconsistent acknowledgement requires
    // a reset. A transient transfer failure replays the same idempotent chunk.
    const code = error instanceof IndexError ? error.code : 'storage_unavailable';
    const reset = code === 'index_not_ready' || code === 'index_incomplete';
    await db.prepare(`UPDATE visual_versions SET loaded=?,after_digest=?,error=?
      WHERE version=? AND lease=? AND lease_until>unixepoch()`)
      .bind(reset ? 0 : m.loaded, reset ? '' : m.after_digest, code, m.version, lease).run();
    throw error;
  }
}

export async function step(env: Env, version: string, status?: Readiness) {
  // A manual step can overlap an interrupted active restore. Finish that
  // staging buffer first, without sending any user image or starting a loop.
  if (!status) {
    const c = await control(env.DB);
    if (c.pending !== version || c.busy) throw new IndexError('busy_or_superseded', 409);
    if (c.active && c.restoring) {
      const ready = await readiness(env);
      if (c.active_namespace && compatible(c.active_namespace, ready)) {
        await restore(env, c.active, ready);
        return false;
      }
    }
  }
  return withLease(env.DB, version, 'pending', async (m, lease) => {
    if (m.state === 'ready') return true;
    const ready = status ?? await readiness(env);
    if (ready.namespace !== m.namespace) throw new IndexError('processing_changed', 409);
    if (!m.total) {
      if (await extract(env, m, lease)) return false;
      const count = await env.DB.prepare(`UPDATE visual_versions SET total=(
        SELECT COUNT(DISTINCT digest) FROM visual_images WHERE version=?)
        WHERE version=? AND lease=? AND lease_until>unixepoch() RETURNING total`)
        .bind(version, version, lease).first<{total:number}>();
      if (!count) throw new IndexError('superseded', 409);
      if (!count.total) throw new IndexError('empty_catalog', 409);
      m.total = count.total;
    }
    return hydrate(env, m, lease, ready);
  });
}

export function restore(env: Env, version: string, status?: Readiness, scheduled = false) {
  return withLease(env.DB, version, 'active', async (m, lease) => {
    if (m.state !== 'ready') throw new IndexError('index_not_ready');
    const ready = status ?? await readiness(env);
    if (!compatible(m.namespace, ready)) {
      await env.DB.prepare("UPDATE visual_versions SET error='processing_changed' WHERE version=? AND lease=?")
        .bind(m.version, lease).run();
      throw new IndexError('processing_changed', 409);
    }
    return hydrate(env, m, lease, ready, scheduled ? 4 : 1);
  });
}

// No interval between the last catalog comparison and the single pointer
// write. The previous version may use an explicitly supported old namespace;
// new publications must always match the current CPU processing recipe.
export async function activate(env: Env, version: string, rollback = false) {
  const db = env.DB;
  await withLease(db, version, rollback ? 'previous' : 'pending', async (m, lease) => {
    if (m.state !== 'ready') throw new IndexError('index_not_ready');
    const status = await readiness(env);
    if (rollback ? !compatible(m.namespace, status) : m.namespace !== status.namespace) {
      throw new IndexError('processing_changed', 409);
    }
    if (!(await hydrate(env, m, lease, status))) throw new IndexError('index_warming');
    const ready = `EXISTS(SELECT 1 FROM visual_versions v WHERE v.version=? AND v.state='ready'
      AND v.lease=? AND v.lease_until>unixepoch() AND v.total>0
      AND v.total=(SELECT COUNT(DISTINCT digest) FROM visual_images WHERE version=v.version)
      AND NOT EXISTS(SELECT 1 FROM visual_images WHERE version=v.version AND digest IS NULL))`;
    const result = rollback
      ? await db.prepare(`UPDATE visual_control SET active=previous,previous=active,pending=NULL,paused=1
          WHERE singleton=1 AND previous=? AND ${ready}`).bind(version, version, lease).run()
      : await db.prepare(`UPDATE visual_control SET active=pending,previous=active,pending=NULL,
          paused=0,dirty=0,checked_at=unixepoch(),probe_after=''
          WHERE singleton=1 AND pending=? AND ${ready}
            AND (WITH ${catalog()} SELECT ${unchanged})`)
          .bind(version, version, lease, version, version).run();
    if (!result.meta.changes) throw new IndexError('superseded_or_stale', 409);
  });
}

export async function buildIndex(env: Env) {
  const version = await start(env);
  while (!(await step(env, version))) { /* The CLI runs one step per request. */ }
  await activate(env, version);
  return version;
}

async function current(db: D1Database, version: string) {
  const row = await db.prepare(`WITH ${catalog()} SELECT (${unchanged}) AS current`)
    .bind(version, version).first<{ current: number }>();
  return !!row?.current;
}

// Price, stock and text edits do not touch the feature pipeline. Rotate
// through immutable-key ETags as well, to catch out-of-band replacements.
async function reconcile(env: Env, c: Control, status?: Readiness) {
  const db = env.DB;
  if (!c.active) return;
  if (status && c.active_namespace !== status.namespace) {
    await start(env, true, status);
    return;
  }
  if (!c.dirty && c.checked_at + 3600 > Date.now() / 1000) return;
  const claim = await db.prepare(`UPDATE visual_control SET dirty=0,checked_at=unixepoch()
    WHERE singleton=1 AND active=? AND paused=0 AND pending IS NULL
      AND (dirty=1 OR checked_at+3600<=unixepoch())`).bind(c.active).run();
  if (!claim.meta.changes) return;
  try {
    let changed = !(await current(db, c.active));
    if (!changed) {
      const { results } = await db.prepare(`SELECT DISTINCT object_key,etag FROM visual_images
        WHERE version=? AND object_key>? ORDER BY object_key LIMIT 12`)
        .bind(c.active, c.probe_after).all<{object_key:string; etag:string}>();
      for (let offset = 0; offset < results.length; offset += 4) {
        const keys = results.slice(offset, offset + 4);
        const objects = await Promise.all(keys.map(row => headMediaObject(env, 'public', row.object_key)));
        const missing = keys.filter((row, i) => objects[i]?.etag !== row.etag);
        if (missing.length) {
          await db.batch(missing.map(row => db.prepare('DELETE FROM visual_files WHERE object_key=? AND etag=?')
            .bind(row.object_key, row.etag)));
          changed = true;
          break;
        }
      }
      await db.prepare('UPDATE visual_control SET probe_after=? WHERE singleton=1 AND active=?')
        .bind(results.length === 12 ? results[11].object_key : '', c.active).run();
    }
    if (changed) await start(env, true, status);
  } catch (error) {
    // Do not lose a dirty signal just because this invocation was interrupted.
    await db.prepare('UPDATE visual_control SET dirty=1 WHERE active=? AND pending IS NULL').bind(c.active).run();
    throw error;
  }
}

export async function runIndexTick(env: Env) {
  if (env.VISUAL_ENABLED === '1' && env.VISUAL_COMPACT === '1' && !(env.VISUAL_CPU || env.VISUAL_URL)) {
    try {
      await (await import('../compactIndex')).compactTick(env);
    } catch (e) {
      console.warn('visual_index_tick', e instanceof IndexError ? e.code : 'compact_unavailable');
    }
    return;
  }
  if (env.VISUAL_ENABLED !== '1' || !(env.VISUAL_URL || env.VISUAL_CPU) || !env.VISUAL_TOKEN || !env.R2_PRIVATE) return;
  try {
    const c = await control(env.DB);
    if (!c.active || c.busy) return;
    // A sleeping private container need not wake up just to report it is
    // healthy. Catalog reconciliation still runs against D1 and R2 and wakes
    // the engine only for a change, build or already interrupted restore.
    let pending: Manifest | undefined;
    if (env.VISUAL_CPU && env.VISUAL_KEEP_WARM !== '1' && !c.restoring && !c.needs_upgrade) {
      if (c.paused) return;
      if (!c.pending) return await reconcile(env, c);
      pending = await manifest(env.DB, c.pending);
      if (!pending.automatic) return;
    }
    const status = await readiness(env);
    // Pausing after rollback stops new publication only. The active snapshot
    // still needs to survive a service restart, even with a manual build open.
    if (c.active_namespace && compatible(c.active_namespace, status)
        && (c.restoring || !published(c.active, c.active_total, status))) {
      await restore(env, c.active, status, true);
      return;
    }
    if (c.paused) return;
    if (!c.pending) return await reconcile(env, c, status);
    const m = pending ?? await manifest(env.DB, c.pending);
    if (!m.automatic) return;
    if (m.namespace !== status.namespace || ((c.dirty || m.error || m.state === 'ready')
        && !(await current(env.DB, c.pending)))) {
      // Release only our own obsolete snapshot, leaving operators' builds alone.
      await env.DB.prepare(`UPDATE visual_control SET dirty=1,pending=NULL WHERE pending=?
        AND NOT EXISTS(SELECT 1 FROM visual_versions WHERE version=? AND lease_until>unixepoch())`)
        .bind(c.pending, c.pending).run();
      return;
    }
    if (await step(env, c.pending, status)) await activate(env, c.pending);
  } catch (error) {
    if (error instanceof IndexError && error.code === 'busy_or_superseded') return;
    console.warn('visual_index_tick', error instanceof IndexError ? error.code : 'index_unavailable');
  }
}
