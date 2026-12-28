import type { Env } from '../../types';
import { headMediaObject } from '../../mediaStorage';
import { catalog, columns, unchanged } from './catalog';
import { IndexError, loadChunk, readSource, readiness, type Manifest } from './engine';

interface Control {
  active: string | null;
  previous: string | null;
  pending: string | null;
  dirty: number;
  paused: number;
  checked_at: number;
  probe_after: string;
}

export async function control(db: D1Database) {
  const row = await db.prepare('SELECT * FROM visual_control WHERE singleton=1').first<Control>();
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
  const { version: current, state, processing, automatic, loaded, total, error } = await manifest(db, id);
  const stats = await db.prepare(`SELECT COUNT(*) AS photos,COUNT(DISTINCT product_id) AS products,
    COUNT(DISTINCT object_key) AS files, COUNT(DISTINCT digest) AS fingerprints,
    COUNT(*)-COUNT(digest) AS remaining, COUNT(error) AS failed FROM visual_images WHERE version=?`)
    .bind(id).first();
  const { results } = await db.prepare(`SELECT product_id,image_id,attempts,error FROM visual_images
    WHERE version=? AND error IS NOT NULL LIMIT 10`).bind(id).all();
  return { ...pointer, version: current, state, processing, automatic, loaded, total, error, ...stats, errors: results };
}

export function dryRun(db: D1Database) {
  return db.prepare(`WITH ${catalog()}
    SELECT COUNT(*) AS photos, COUNT(DISTINCT product_id) AS products,
      COUNT(DISTINCT object_key) AS files,
      COUNT(DISTINCT CASE WHEN f.digest IS NULL THEN e.object_key END) AS uncached_files
    FROM eligible e LEFT JOIN visual_files f USING (object_key)`).first();
}

// Resolve the manifest and exchange the pending build in one D1 transaction.
// Older requests may finish immutable content writes but lose their D1 lease.
export async function start(env: Env, automatic = false) {
  const { processing, settings, namespace } = await readiness(env);
  const version = crypto.randomUUID().replace(/-/g, '');
  const db = env.DB;
  const [claimed] = await db.batch([
    db.prepare(`UPDATE visual_control SET pending=?,dirty=0 WHERE singleton=1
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

async function withLease<T>(db: D1Database, version: string, work: (m: Manifest, lease: string) => Promise<T>) {
  const lease = crypto.randomUUID();
  const claim = await db.prepare(`UPDATE visual_versions SET lease=?,lease_until=unixepoch()+240
    WHERE version=? AND lease_until<unixepoch()
      AND (version IN (SELECT pending FROM visual_control) OR state='ready')`).bind(lease, version).run();
  if (!claim.meta.changes) throw new IndexError('busy_or_superseded', 409);
  try {
    return await work(await manifest(db, version), lease);
  } finally {
    await db.prepare('UPDATE visual_versions SET lease=NULL,lease_until=0 WHERE version=? AND lease=?')
      .bind(version, lease).run();
  }
}

const ownsBuild = `EXISTS (SELECT 1 FROM visual_versions v JOIN visual_control c ON c.pending=v.version
  WHERE v.version=? AND v.lease=? AND v.state='building')`;

async function extract(env: Env, m: Manifest, lease: string) {
  const db = env.DB;
  const { results } = await db.prepare(`SELECT DISTINCT object_key,attempts FROM visual_images
    WHERE version=? AND digest IS NULL ORDER BY attempts,object_key LIMIT 8`)
    .bind(m.version).all<{ object_key: string; attempts: number }>();
  for (const { object_key: key, attempts } of results) {
    let file;
    try {
      file = await readSource(env, m, key);
    } catch (error) {
      const code = error instanceof IndexError ? error.code : 'storage_unavailable';
      await db.prepare(`UPDATE visual_images SET error=?,attempts=attempts+1
        WHERE version=? AND object_key=? AND digest IS NULL AND ${ownsBuild}`)
        .bind(code, m.version, key, m.version, lease).run();
      if (attempts >= 2 || code === 'timeout' || code === 'engine_unavailable') throw new IndexError(code);
      continue;
    }
    const [accepted] = await db.batch([
      db.prepare(`UPDATE visual_images SET etag=?,digest=?,error=NULL,attempts=attempts+1
        WHERE version=? AND object_key=? AND digest IS NULL AND ${ownsBuild}`)
        .bind(file.etag, file.digest, m.version, key, m.version, lease),
      db.prepare(`INSERT INTO visual_files (object_key,etag,digest) SELECT ?,?,? WHERE ${ownsBuild}
        ON CONFLICT(object_key) DO UPDATE SET etag=excluded.etag,digest=excluded.digest`)
        .bind(key, file.etag, file.digest, m.version, lease),
    ]);
    if (!accepted.meta.changes) throw new IndexError('superseded', 409);
  }
  return results.length;
}

async function hydrate(env: Env, m: Manifest, lease: string, base?: string) {
  const db = env.DB;
  try {
    const { final, loaded, after } = await loadChunk(env, m, base);
    const changed = await db.prepare(`UPDATE visual_versions SET loaded=?,after_digest=?,error=NULL,
      state=CASE WHEN ?=1 THEN 'ready' ELSE state END WHERE version=? AND lease=?`)
      .bind(loaded, after, +final, m.version, lease).run();
    if (!changed.meta.changes) throw new IndexError('superseded', 409);
    return final;
  } catch (error) {
    // A process restart between chunks loses its staging buffer. Retry from
    // the first digest, independent of partially uploaded acknowledgements.
    await db.prepare(`UPDATE visual_versions SET loaded=0,after_digest='',error=? WHERE version=? AND lease=?`)
      .bind(error instanceof IndexError ? error.code : 'storage_unavailable', m.version, lease).run();
    throw error;
  }
}

function published(m: Manifest, status: Awaited<ReturnType<typeof readiness>>) {
  if (status.namespace !== m.namespace) throw new IndexError('processing_changed', 409);
  return status.versions.some(v => v.version === m.version && v.count === m.total && m.total > 0);
}

export async function step(env: Env, version: string) {
  return withLease(env.DB, version, async (m, lease) => {
    if (m.state === 'ready') return true;
    const status = await readiness(env);
    const done = published(m, status);
    if (!m.total) {
      if (await extract(env, m, lease)) return false;
      const count = await env.DB.prepare('SELECT COUNT(DISTINCT digest) AS total FROM visual_images WHERE version=?')
        .bind(version).first<{total:number}>();
      if (!count?.total) throw new IndexError('empty_catalog', 409);
      m.total = count.total;
      await env.DB.prepare('UPDATE visual_versions SET total=? WHERE version=? AND lease=?')
        .bind(m.total, version, lease).run();
    }
    if (done) {
      // A lost final acknowledgement can arrive after the lease expired.
      await env.DB.prepare("UPDATE visual_versions SET state='ready',loaded=0,after_digest='',error=NULL WHERE version=? AND lease=?")
        .bind(version, lease).run();
      return true;
    }
    const active = (await control(env.DB)).active;
    const base = active && status.versions.some(v => v.version === active)
      && (await manifest(env.DB, active)).namespace === m.namespace ? active : undefined;
    return hydrate(env, m, lease, base);
  });
}

export function restore(env: Env, version: string) {
  return withLease(env.DB, version, async (m, lease) => {
    if (m.state !== 'ready') throw new IndexError('index_not_ready');
    return published(m, await readiness(env)) || hydrate(env, m, lease);
  });
}

// No interval between the last catalog comparison and the single pointer
// write. Rollback checks the previously complete version against the engine,
// then relies on the same live mapping filter as every normal lookup.
export async function activate(env: Env, version: string, rollback = false) {
  if (!(await restore(env, version))) throw new IndexError('index_warming');
  const db = env.DB;
  const ready = `EXISTS(SELECT 1 FROM visual_versions v WHERE v.version=? AND v.state='ready' AND v.total>0
    AND v.total=(SELECT COUNT(DISTINCT digest) FROM visual_images WHERE version=v.version)
    AND NOT EXISTS(SELECT 1 FROM visual_images WHERE version=v.version AND digest IS NULL))`;
  const result = rollback
    ? await db.prepare(`UPDATE visual_control SET active=previous,previous=active,pending=NULL,paused=1
        WHERE singleton=1 AND previous=? AND ${ready}`).bind(version, version).run()
    : await db.prepare(`UPDATE visual_control SET active=pending,previous=active,pending=NULL,
        paused=0,dirty=0,checked_at=unixepoch(),probe_after=''
        WHERE singleton=1 AND pending=? AND ${ready}
          AND (WITH ${catalog()} SELECT ${unchanged})`)
        .bind(version, version, version, version).run();
  if (!result.meta.changes) throw new IndexError('superseded_or_stale', 409);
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
async function reconcile(env: Env, c: Control) {
  const db = env.DB;
  if (!c.active) return;
  if (!c.dirty && c.checked_at + 3600 > Date.now() / 1000) return;
  await db.prepare('UPDATE visual_control SET dirty=0,checked_at=unixepoch() WHERE singleton=1 AND active=?')
    .bind(c.active).run();
  let changed = !(await current(db, c.active));
  if (!changed) {
    const { results } = await db.prepare(`SELECT DISTINCT object_key,etag FROM visual_images
      WHERE version=? AND object_key>? ORDER BY object_key LIMIT 12`)
      .bind(c.active, c.probe_after).all<{object_key:string; etag:string}>();
    for (const row of results) {
      const source = await headMediaObject(env, 'public', row.object_key);
      if (source?.etag !== row.etag) {
        await db.prepare('DELETE FROM visual_files WHERE object_key=? AND etag=?')
          .bind(row.object_key, row.etag).run();
        changed = true;
        break;
      }
    }
    await db.prepare('UPDATE visual_control SET probe_after=? WHERE singleton=1 AND active=?')
      .bind(results.length === 12 ? results[11].object_key : '', c.active).run();
  }
  if (changed) await start(env, true);
}

export async function runIndexTick(env: Env) {
  if (env.VISUAL_ENABLED !== '1' || !env.VISUAL_URL || !env.VISUAL_TOKEN || !env.R2_PRIVATE) return;
  try {
    const c = await control(env.DB);
    if (c.paused || !c.active) return;
    if (!c.pending) return await reconcile(env, c);
    const m = await manifest(env.DB, c.pending);
    if (!m.automatic) return;
    if (c.dirty || m.error || m.created_at + 3600 < Date.now() / 1000) {
      if (!(await current(env.DB, c.pending))) {
        // Release only our own stale snapshot, leaving a manual rebuild alone.
        await env.DB.prepare('UPDATE visual_control SET dirty=1,pending=NULL WHERE pending=?').bind(c.pending).run();
        return;
      }
    }
    if (await step(env, c.pending)) await activate(env, c.pending);
  } catch (error) {
    // Missing migration, absent CPU service or a bad asset never stops other
    // scheduled jobs or invalidates the last complete version.
    console.warn('visual_index_tick', error instanceof IndexError ? error.code : 'index_unavailable');
  }
}
