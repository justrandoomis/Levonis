/**
 * THE LIVE CHAT ENDS WITH THE SESSION (DECISIONS row 390). A socket is checked
 * when it opens; every way a session ends early must close it, or an account's
 * messages keep arriving on a device its owner has just signed out.
 *
 * The real auth routes behind the real session loader, with the real hub class
 * over a fake state. The last test reads the source: a new place that deletes
 * sessions must either close the sockets or say here why it need not.
 *
 * Run: node --import tsx --test tests/chatLiveSessions.test.ts
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { ROOT } from './fixtures/d1';
import { APEX, asD1, ctx, freshDb, pending, row } from './fixtures/app';
import { FakeHubs, installWorkersGlobals, type FakeSocket } from './fixtures/chatHub';
import type { AppContext, Env } from '../worker/lib/types';
import { HttpError } from '../worker/lib/http';
import { authRoutes } from '../worker/routes/auth';
import { adminRoutes } from '../worker/routes/admin';
import { openIncident } from '../worker/lib/deception/blocks';
import { IdentityEntrypoint } from '../worker/entrypoints/IdentityEntrypoint';
import { loadSessionUser } from '../worker/lib/session';
import { classifyHost, rootDomainFrom } from '../worker/lib/hosts';
import { hashPassword, sha256Hex } from '../worker/lib/crypto';
import { CHAT_CLOSE_RENEW, CHAT_CLOSE_SIGNED_OUT } from '../packages/contracts/src/chatLive';

const restoreGlobals = installWorkersGlobals();
after(() => restoreGlobals());
const PW = 'Lv-c0rrect-h0rse-e2e';
const GONE = CHAT_CLOSE_SIGNED_OUT;

/** Sara on a phone and a laptop, the owner at the desk; every session with its socket open. */
async function world() {
  const raw = freshDb();
  const hash = await hashPassword(PW);
  const add = raw.prepare("INSERT INTO users (id,name,email,password_hash,role,username,email_verified_at) VALUES (?,?,?,?,?,?,'2026-01-01T00:00:00.000Z')");
  add.run('sara', 'Sara', 'sara@x.co', hash, 'customer', 'sara');
  add.run('boss', 'Boss', 'boss@x.co', hash, 'admin', 'boss');
  add.run('help', 'Help', 'help@x.co', hash, 'admin', 'help');
  const hubs = new FakeHubs();
  const ids: Record<string, string> = {};
  const socket: Record<string, FakeSocket> = {};
  for (const [name, user] of [['phone', 'sara'], ['laptop', 'sara'], ['boss', 'boss'], ['help', 'help']]) {
    ids[name] = await sha256Hex(`tok-${name}`);
    raw.prepare('INSERT INTO sessions (id,user_id,expires_at) VALUES (?,?,?)').run(ids[name], user, new Date(Date.now() + 86_400_000).toISOString());
    socket[name] = hubs.connect(`user:${user}`, { session: ids[name], user });
  }
  socket.deskBoss = hubs.connect('desk', { session: ids.boss, user: 'boss' });
  socket.deskHelp = hubs.connect('desk', { session: ids.help, user: 'help' });
  const env = { DB: asD1(raw), APP_ORIGIN: `https://${APEX}`, STORE_ROOT_DOMAIN: APEX, INITIAL_ADMIN_EMAIL: 'boss@x.co', CHAT_HUB: hubs } as unknown as Env;
  const a = new Hono<AppContext>();
  a.use('*', async (c, next) => {
    c.env = env;
    c.set('host', classifyHost(c.req.header('Host'), rootDomainFrom(c.env)));
    await loadSessionUser(c);
    await next();
  });
  a.route('/api/auth', authRoutes);
  a.route('/api/admin', adminRoutes);
  a.post('/incident', async (c) => {
    await openIncident(c, { reason: 'canary_used', signal: 'CANARY_USED', account: true, user: c.get('user'), network: null, intent: 'tool' });
    return c.json({});
  });
  a.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message, code: err.code }, err.status as 400);
    throw err;
  });
  const call = async (as: string | null, method: string, path: string, body?: unknown) => {
    const res = await a.request(`https://${APEX}${path}`, {
      method,
      headers: { Host: APEX, 'content-type': 'application/json', 'CF-Connecting-IP': '9.9.9.9', ...(as ? { Cookie: `levonis_session=tok-${as}` } : {}) },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    }, undefined, ctx);
    await Promise.all(pending);
    return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any> };
  };
  const codes = (...names: string[]) => names.map((n) => socket[n].closed?.code ?? null);
  return { raw, env, hubs, ids, socket, call, codes };
}
const ok = (r: { status: number; body: unknown }) => assert.equal(r.status, 200, JSON.stringify(r.body));

test('signing out closes that device only', async () => {
  const w = await world();
  ok(await w.call('phone', 'POST', '/api/auth/logout'));
  assert.deepEqual(w.codes('phone', 'laptop', 'boss'), [GONE, null, null]);
});

test("an admin who signs out leaves the desk too; a colleague's connection stays", async () => {
  const w = await world();
  ok(await w.call('boss', 'POST', '/api/auth/logout'));
  assert.deepEqual(w.codes('boss', 'deskBoss', 'deskHelp'), [GONE, GONE, null]);
});

test('ending one other device, and ending all the others', async () => {
  const w = await world();
  const list = (await w.call('phone', 'GET', '/api/auth/sessions')).body.sessions as Array<{ id: string; current: boolean }>;
  ok(await w.call('phone', 'DELETE', `/api/auth/sessions/${list.find((s) => !s.current)!.id}`));
  assert.deepEqual(w.codes('phone', 'laptop', 'boss'), [null, GONE, null]);
  const v = await world();
  ok(await v.call('laptop', 'POST', '/api/auth/sessions/revoke-others'));
  assert.deepEqual(v.codes('phone', 'laptop', 'boss'), [GONE, null, null]);
});

test('a password change closes every other device for good; this one reconnects with its new cookie', async () => {
  const w = await world();
  ok(await w.call('phone', 'POST', '/api/auth/change-password', { currentPassword: PW, current_password: PW, newPassword: `${PW}-2`, new_password: `${PW}-2` }));
  assert.deepEqual(w.codes('phone', 'laptop', 'boss'), [CHAT_CLOSE_RENEW, GONE, null]);
  assert.equal(row(w.raw, 'SELECT id FROM sessions WHERE id = ?', w.ids.phone), undefined, 'the old session is gone, so RENEW cannot reopen with it');
});

test('a password reset by e-mail closes every device', async () => {
  const w = await world();
  const cols = (w.raw.prepare('PRAGMA table_info(password_reset_tokens)').all() as Array<{ name: string }>).map((c) => c.name);
  const token = 'reset-token-for-the-live-chat-test-0001';
  const values: Record<string, string> = { id: 'prt1', token_hash: await sha256Hex(token), user_id: 'sara', expires_at: new Date(Date.now() + 600_000).toISOString() };
  const use = cols.filter((c) => c in values);
  w.raw.prepare(`INSERT INTO password_reset_tokens (${use.join(',')}) VALUES (${use.map(() => '?').join(',')})`).run(...use.map((c) => values[c]));
  ok(await w.call(null, 'POST', '/api/auth/reset-password', { token, password: `${PW}-3`, newPassword: `${PW}-3`, new_password: `${PW}-3` }));
  assert.deepEqual(w.codes('phone', 'laptop', 'boss'), [GONE, GONE, null]);
});

test('a suspended account hears nothing more on any device', async () => {
  const w = await world();
  ok(await w.call('phone', 'POST', '/incident'));
  assert.deepEqual(w.codes('phone', 'laptop', 'boss'), [GONE, GONE, null]);
});

test('an admin who stops being one leaves the desk, and keeps their own conversations', async () => {
  const w = await world();
  ok(await w.call('boss', 'PATCH', '/api/admin/users/help', { role: 'customer' }));
  assert.deepEqual(w.codes('deskHelp', 'help', 'deskBoss'), [GONE, null, null]);
});

test("the identity service's revoke closes the socket of the session it ends", async () => {
  const w = await world();
  const e = Object.create(IdentityEntrypoint.prototype) as Record<string, any>;
  e.assertHop = async () => {};
  e.ready = () => w.env;
  assert.deepEqual(await e.revoke(w.ids.phone), { revoked: true });
  assert.deepEqual(w.codes('phone', 'laptop'), [GONE, null]);
  assert.deepEqual(await e.revoke(w.ids.phone), { revoked: false });
});

test('a hub that is down does not stop a sign-out', async () => {
  const w = await world();
  w.hubs.failing = true;
  ok(await w.call('phone', 'POST', '/api/auth/logout'));
  assert.equal(row(w.raw, 'SELECT id FROM sessions WHERE id = ?', w.ids.phone), undefined);
});

test('every place that deletes a session row is known here', () => {
  const files = (dir: string): string[] =>
    readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? files(`${dir}/${f.name}`) : f.name.endsWith('.ts') ? [`${dir}/${f.name}`] : []));
  const found: Record<string, number> = {};
  for (const f of files('worker')) {
    const n = readFileSync(join(ROOT, f), 'utf8').match(/DELETE FROM sessions\b/g)?.length ?? 0;
    if (n) found[f] = n;
  }
  assert.deepEqual(found, {
    'worker/entrypoints/IdentityEntrypoint.ts': 1, // closes them (tested above)
    'worker/lib/communityDemo.ts': 1, // demo accounts are never signed in to
    'worker/lib/emailStamp.ts': 1, // its one caller, auth.ts `stampAndRecord`, closes them
    'worker/lib/jobs.ts': 1, // expired rows: the socket's own age limit
    'worker/lib/session.ts': 3, // an expired row; destroySession and destroyAllSessions close them
    'worker/routes/auth.ts': 4, // one device, all others (two forms of it), a reset: closed (tested above)
  });
  const callers = files('worker').filter((f) => /\brunStamp\(/.test(readFileSync(join(ROOT, f), 'utf8')) && !f.endsWith('emailStamp.ts'));
  assert.deepEqual(callers, ['worker/routes/auth.ts']);
  assert.equal(readFileSync(join(ROOT, 'worker/routes/auth.ts'), 'utf8').match(/\brunStamp\(/g)!.length, 1, 'only through stampAndRecord');
});
