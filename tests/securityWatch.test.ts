/**
 * THE OWNER'S SECURITY WATCH AND THE EXPORT AUDIT (security round 2026-12-02, DECISIONS row 384).
 *
 *  - worker/lib/exportAudit.ts: a 200 on a bulk export route writes `admin.export` with the route pattern and the
 *    allowlisted filters; nothing else does, and a refusal writes nothing.
 *  - worker/lib/securityWatch.ts: on the quarter-hour jobs, the audited privilege / grant / secret / export changes since
 *    the last tick and the bursts of the last hour ring the OWNER's bell once, in three languages, with counts only.
 *    The first run only sets the cursor; a burst is quiet for six hours after its bell; a missing table skips its part.
 *  - audit_log stays append-only: no route or library statement updates or deletes it.
 *
 * Run: node --import tsx --test tests/securityWatch.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { freshDb, asD1, stubApp, get, patch, pending, OWNER, json } from './fixtures/app';
import { ROOT } from './fixtures/d1';
import { adminRoutes } from '../worker/routes/admin';
import { adminFinanceWorkspaceRoutes } from '../worker/routes/adminFinanceWorkspace';
import { exportAuditDoor, exportDetail, isExportPath, EXPORT_AUDIT_ACTION } from '../worker/lib/exportAudit';
import {
  securityWatch,
  watchMessage,
  FINDING_WORDS,
  SECURITY_WATCH_STATE_KEY,
  REFUSAL_SPIKE,
  OWNER_TARGETED,
  SPIKE_QUIET_HOURS,
  DAILY_WATCH_BELLS,
  type FindingKey,
} from '../worker/lib/securityWatch';
import { identifierKey } from '../worker/lib/ratelimit';
import type { Env } from '../worker/lib/types';

type Raw = ReturnType<typeof freshDb>;
function base(): Raw {
  const raw = freshDb();
  raw.exec(`INSERT INTO users(id,name,email,role,email_verified_at) VALUES
    ('${OWNER.id}','المالك','${OWNER.email}','admin','2026-01-01T00:00:00.000Z'),
    ('adm_2','مساعد','helper@x.co','admin','2026-01-01T00:00:00.000Z'),
    ('u1','زبون','u1@x.co','customer',NULL)`);
  return raw;
}
const env = (raw: Raw) => ({ DB: asD1(raw), INITIAL_ADMIN_EMAIL: OWNER.email }) as unknown as Env;
const bells = (raw: Raw) =>
  raw
    .prepare("SELECT user_id, title_ar, title_en, body_ar, body_en, meta, event_key FROM user_notifications WHERE kind = 'security_alert' AND event_key LIKE 'security_watch:%' ORDER BY created_at, id")
    .all() as Array<{ user_id: string; title_ar: string; title_en: string; body_ar: string; body_en: string; meta: string; event_key: string }>;
const T0 = new Date('2026-12-02T10:00:00.000Z');
const later = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const settle = async () => {
  await Promise.all(pending.splice(0));
};

test('a role change made through the real admin route rings the owner once — after the first run set the cursor', async () => {
  const raw = base();
  raw.exec("INSERT INTO audit_log(actor_id, action, target, detail) VALUES ('usr_owner','admin.user_update','u1','{\"fields\":[\"role\"],\"role\":\"admin\"}')");
  const first = await securityWatch(env(raw), T0);
  assert.equal(first.baseline, true, 'history is not news');
  assert.equal(bells(raw).length, 0);

  const app = stubApp(asD1(raw), OWNER, (a) => a.route('/api/admin', adminRoutes));
  const res = await patch(app, '/api/admin/users/u1', { role: 'merchant' });
  assert.equal(res.status, 200, JSON.stringify(await json(res.clone())));
  // A tier-only edit is not a privilege change.
  const tier = await patch(app, '/api/admin/users/u1', { membership_tier: 'plus' });
  assert.equal(tier.status, 200);

  const second = await securityWatch(env(raw), later(15));
  assert.deepEqual(second.findings, { role: 1 });
  assert.equal(second.rang, true);
  const [bell] = bells(raw);
  assert.equal(bell.user_id, OWNER.id);
  assert.match(bell.body_ar, /تغيّر دور أو صلاحيات حساب \(1\)/);
  assert.match(bell.body_en, /Account role or permission changed \(1\)/);
  const meta = JSON.parse(bell.meta) as { body_ckb: string; title_ckb: string };
  assert.ok(meta.body_ckb && meta.body_ckb !== bell.body_ar, 'the Sorani slot carries Sorani');
  for (const text of [bell.body_ar, bell.body_en, meta.body_ckb]) assert.ok(!text.includes('u1@x.co') && !text.includes('u1'), 'no account in the bell');

  // Said once: the next tick has nothing new.
  const third = await securityWatch(env(raw), later(30));
  assert.deepEqual(third.findings, {});
  assert.equal(bells(raw).length, 1);
});

test('grants, the first-admin setup and the AI key are watched; an export rings only when it is not the owner\'s', async () => {
  const raw = base();
  await securityWatch(env(raw), T0);
  raw.exec(`INSERT INTO audit_log(actor_id, action, target, detail) VALUES
    ('usr_owner','admin.capability_grant.issued','adm_2','{}'),
    (NULL,'auth.initial_admin_bootstrap','u1','{}'),
    ('usr_owner','creative.provider.key_set','anthropic','{}'),
    ('usr_owner','${EXPORT_AUDIT_ACTION}','/api/admin/finance-workspace/export.csv','{}'),
    ('adm_2','${EXPORT_AUDIT_ACTION}','/api/admin/import/export','{}'),
    ('adm_2','product.update','p1','{}')`);
  const r = await securityWatch(env(raw), later(15));
  assert.deepEqual(r.findings, { grant: 1, bootstrap: 1, secret: 1, export: 1 });
});

test('bursts: refusals in the last hour, password tries on the owner — once, then quiet for the quiet hours', async () => {
  const raw = base();
  await securityWatch(env(raw), T0);
  const at = later(5).toISOString();
  raw.prepare(`INSERT INTO security_events(id,bucket,kind,code,actor_id,actor_class,method,route,status,count,first_at,last_at)
    VALUES ('sev_1','b1','admin_denied','FORBIDDEN','u1','customer','GET','/api/admin/users',403,?,?,?)`).run(REFUSAL_SPIKE, at, at);
  const nowS = Math.floor(later(10).getTime() / 1000);
  const key = `login-id:k:${await identifierKey(OWNER.email)}`;
  raw.prepare('INSERT INTO rate_limits(key, window_start, count) VALUES (?, ?, ?)').run(key, nowS - (nowS % 900), OWNER_TARGETED);

  const r = await securityWatch(env(raw), later(10));
  assert.deepEqual(r.findings, { refusals: REFUSAL_SPIKE, owner_targeted: OWNER_TARGETED });
  assert.equal(bells(raw).length, 1);
  assert.match(bells(raw)[0].body_en, /your own account/);

  // Still burning a few minutes later: no second bell.
  const again = await securityWatch(env(raw), later(25));
  assert.deepEqual(again.findings, {});
  assert.equal(bells(raw).length, 1);
  // After the quiet hours a burst that is still there is said again.
  const at2 = later(SPIKE_QUIET_HOURS * 60 + 20).toISOString();
  raw.prepare('UPDATE security_events SET last_at = ?').run(at2);
  const after = await securityWatch(env(raw), later(SPIKE_QUIET_HOURS * 60 + 30));
  assert.deepEqual(after.findings, { refusals: REFUSAL_SPIKE });
});

test('below the thresholds nothing is said; a missing table skips only its part', async () => {
  const raw = base();
  await securityWatch(env(raw), T0);
  const at = later(5).toISOString();
  raw.prepare(`INSERT INTO security_events(id,bucket,kind,code,actor_id,actor_class,method,route,status,count,first_at,last_at)
    VALUES ('sev_1','b1','admin_denied','FORBIDDEN','u1','customer','GET','/api/admin/users',403,?,?,?)`).run(REFUSAL_SPIKE - 1, at, at);
  assert.deepEqual((await securityWatch(env(raw), later(10))).findings, {});
  raw.exec('DROP TABLE security_events');
  raw.exec("INSERT INTO audit_log(actor_id, action, target, detail) VALUES ('usr_owner','operations.permission_changed','x','{}')");
  const r = await securityWatch(env(raw), later(20));
  assert.ok(r.skipped.includes('security_events'));
  assert.deepEqual(r.findings, { grant: 1 });
});

test('at most DAILY_WATCH_BELLS bells a Baghdad day; the cursor still moves', async () => {
  const raw = base();
  await securityWatch(env(raw), T0);
  for (let i = 1; i <= DAILY_WATCH_BELLS + 2; i++) {
    raw.exec("INSERT INTO audit_log(actor_id, action, target, detail) VALUES ('usr_owner','farm.admin_grant','x','{}')");
    await securityWatch(env(raw), later(i));
  }
  assert.equal(bells(raw).length, DAILY_WATCH_BELLS);
  const state = JSON.parse((raw.prepare('SELECT value FROM admin_settings WHERE key = ?').get(SECURITY_WATCH_STATE_KEY) as { value: string }).value);
  assert.equal(state.cursor, (raw.prepare('SELECT MAX(id) AS m FROM audit_log').get() as { m: number }).m);
});

test('every finding has its sentence in three languages, the Sorani never a copy of the Arabic', () => {
  for (const k of Object.keys(FINDING_WORDS) as FindingKey[]) {
    const t = FINDING_WORDS[k](3);
    assert.ok(t.ar && t.en && t.ckb, k);
    assert.notEqual(t.ckb, t.ar, k);
    assert.ok(t.ar.includes('3') && t.en.includes('3') && t.ckb.includes('3'), k);
  }
  const m = watchMessage({ role: 2, export: 1 });
  assert.equal(m.title.en, 'Security alert');
  assert.ok(m.body.en.startsWith('Account role or permission changed (2); Admin data was exported'));
});

test('a 200 on an export route writes admin.export with the pattern and the allowlisted filters only', async () => {
  const raw = base();
  const app = stubApp(asD1(raw), OWNER, (a) => {
    a.use('/api/admin/*', exportAuditDoor);
    a.route('/api/admin/finance-workspace', adminFinanceWorkspaceRoutes);
  });
  const res = await get(app, '/api/admin/finance-workspace/export.csv?view=expenses&from=2026-11-01&to=2026-11-30');
  assert.equal(res.status, 200, await res.clone().text());
  await settle();
  const rows = raw.prepare('SELECT actor_id, action, target, detail FROM audit_log WHERE action = ?').all(EXPORT_AUDIT_ACTION) as Array<{ actor_id: string; target: string; detail: string }>;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].actor_id, OWNER.id);
  assert.equal(rows[0].target, '/api/admin/finance-workspace/export.csv');
  const d = JSON.parse(rows[0].detail) as { filters: Record<string, string> };
  assert.deepEqual(d.filters, { from: '2026-11-01', to: '2026-11-30', view: 'expenses' });
  // A free-text search or an id list is never copied.
  assert.deepEqual(exportDetail('/r', (k) => ({ q: 'secret-search', ids: 'p1,p2', from: '2026-11-01' } as Record<string, string>)[k]), { route: '/r', filters: { from: '2026-11-01' } });

  // A refused export and an ordinary read write nothing.
  await get(app, '/api/admin/finance-workspace/export.csv?view=nope');
  await get(app, '/api/admin/finance-workspace/statements?from=2026-11-01&to=2026-11-30');
  await settle();
  assert.equal((raw.prepare('SELECT COUNT(*) AS n FROM audit_log WHERE action = ?').get(EXPORT_AUDIT_ACTION) as { n: number }).n, 1);
});

test('the export routes are the ones the routers serve', () => {
  for (const p of [
    '/api/admin/finance-workspace/export.xlsx',
    '/api/admin/finance-workspace/export.csv',
    '/api/admin/finance-workspace/print',
    '/api/admin/finance-workspace/statements/staff-payments/fsp_1/export.xlsx',
    '/api/admin/finance-workspace/statements/withdrawals/fw_1/print',
    '/api/admin/import/export',
    '/api/admin/service-funds/commissions/statement.xlsx',
    '/api/admin/catalog-import/runs/cir_1/report.csv',
    '/api/admin/template/export/p1',
    '/api/admin/template/data-export',
    '/api/admin/template/data-export/p1',
  ]) assert.ok(isExportPath(p), p);
  for (const p of ['/api/admin/finance-workspace/statements', '/api/admin/import/preview', '/api/admin/users']) assert.ok(!isExportPath(p), p);
  // Each router still declares the route the door watches.
  const src = (f: string) => readFileSync(join(ROOT, 'worker/routes', f), 'utf8');
  assert.match(src('adminFinanceWorkspace.ts'), /get\('\/export\.xlsx'/);
  assert.match(src('adminFinanceWorkspace.ts'), /get\('\/export\.csv'/);
  assert.match(src('adminImport.ts'), /get\('\/export'/);
  assert.match(src('adminServiceFunds.ts'), /get\('\/commissions\/statement\.xlsx'/);
  assert.match(src('adminCatalogImport.ts'), /get\('\/runs\/:id\/report\.csv'/);
  assert.match(readFileSync(join(ROOT, 'worker/index.ts'), 'utf8'), /app\.use\('\/api\/admin\/\*', exportAuditDoor\)/);
});

test('audit_log is append-only: no worker or service statement updates or deletes it', () => {
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (name === 'node_modules') continue;
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|mjs|js)$/.test(name)) {
        const text = readFileSync(p, 'utf8');
        if (/\b(UPDATE|DELETE\s+FROM|REPLACE\s+INTO|INSERT\s+OR\s+REPLACE\s+INTO)\s+audit_log\b/i.test(text)) offenders.push(p.slice(ROOT.length + 1));
      }
    }
  };
  walk(join(ROOT, 'worker'));
  walk(join(ROOT, 'packages'));
  assert.deepEqual(offenders, []);
});
