/**
 * EVERY ADMIN ROUTE REFUSES A NON-ADMIN ON THE APEX (security round 2026-12-02, sec-authz).
 *
 * tests/adminHostGuard.test.ts proves the HOST half of platform administration: no admin route exists
 * on a merchant host, even for an admin. This file proves the ROLE half on the host where they do exist:
 * it discovers every route of every mounted router whose full path has an /admin segment, or that sits
 * behind requireAdmin (router-wide, sub-path or inline), and drives the REAL Worker entry point with a
 * real customer session cookie. Every one must answer 401 or 403 before its handler reads a body or a
 * row: a 2xx, a validation 400 or a handler's 404 would mean the handler ran for a customer. A route
 * added tomorrow is walked tomorrow.
 *
 * Run: node --import tsx --test tests/secAuthzAdminRoleWalk.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './fixtures/d1';
import { freshDb, asD1, ctx, APEX } from './fixtures/app';
import worker from '../worker/index';
import { sha256Hex } from '../worker/lib/crypto';

interface AdminPath { method: string; path: string; source: string }

function discoverAdminPaths(): AdminPath[] {
  const index = readFileSync(join(ROOT, 'worker/index.ts'), 'utf8');
  const mounts = new Map<string, string[]>();
  for (const m of index.matchAll(/app\.route\(\s*'([^']+)'\s*,\s*(\w+)\s*\)/g)) mounts.set(m[2], [...(mounts.get(m[2]) ?? []), m[1]]);
  const seen = new Set<string>();
  const out: AdminPath[] = [];
  const dir = join(ROOT, 'worker/routes');
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
    const src = readFileSync(join(dir, file), 'utf8');
    for (const v of [...src.matchAll(/export const (\w+)\s*=\s*new Hono/g)].map((m) => m[1])) {
      const prefixes = mounts.get(v);
      if (!prefixes) continue;
      const routerWide = new RegExp(`\\b${v}\\.use\\(\\s*'\\*'\\s*,[^\\n]*requireAdmin`).test(src);
      const subGuards = [...src.matchAll(new RegExp(`\\b${v}\\.use\\(\\s*'([^']+)'\\s*,[^\\n]*requireAdmin`, 'g'))]
        .map((m) => m[1].replace(/\/\*$/, ''))
        .filter((p) => p !== '*');
      for (const m of src.matchAll(new RegExp(`\\b${v}\\.(get|post|put|patch|delete|all)\\(\\s*'([^']+)'([^\\n]*)`, 'g'))) {
        const method = (m[1] === 'all' ? 'get' : m[1]).toUpperCase();
        const sub = m[2];
        const inline = /\brequireAdmin\b/.test(m[3]);
        for (const prefix of prefixes) {
          const full = `${prefix}${sub === '/' ? '' : sub}`.replace(/\/{2,}/g, '/');
          const isAdmin = routerWide || inline || /\/admin(\/|$)/.test(full) || subGuards.some((g) => sub === g || sub.startsWith(`${g}/`));
          if (!isAdmin) continue;
          const key = `${method} ${full}`;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({ method, path: full, source: `${file}:${v}` });
        }
      }
    }
  }
  return out;
}

const materialize = (pattern: string) => pattern.replace(/:[A-Za-z_]\w*\??/g, 'x1').replace(/\*/g, 'x');
const ADMIN_PATHS = discoverAdminPaths();

test(`every admin route (${ADMIN_PATHS.length}) refuses a signed-in customer on the apex before its handler runs`, async () => {
  assert.ok(ADMIN_PATHS.length >= 150, `only ${ADMIN_PATHS.length} admin routes discovered — the parser regressed`);
  const raw = freshDb();
  const token = 'sec-authz-customer-session-0001';
  const sid = await sha256Hex(token);
  const env = {
    DB: asD1(raw), STORE_ROOT_DOMAIN: APEX, APP_ORIGIN: `https://${APEX}`, INITIAL_ADMIN_EMAIL: 'boss@x.co',
    EXTRA_ALLOWED_ORIGINS: '', ASSETS: { fetch: async () => new Response('spa') },
  };
  const ran: string[] = [];
  for (const p of ADMIN_PATHS) {
    // A sign-out route on the way must not end the walk's session: the rows are put back before each call.
    raw.exec(`INSERT OR IGNORE INTO users (id,name,email,password_hash,role,username) VALUES ('cust','Sara','s@x.co','h','customer','sara')`);
    raw.prepare('INSERT OR REPLACE INTO sessions (id,user_id,expires_at) VALUES (?,?,?)').run(sid, 'cust', new Date(Date.now() + 86_400_000).toISOString());
    const res = await worker.fetch(
      new Request(`https://${APEX}${materialize(p.path)}`, {
        method: p.method,
        headers: {
          Host: APEX, Cookie: `levonis_session=${token}`, 'content-type': 'application/json', 'CF-Connecting-IP': '9.9.9.9',
          // A browser's request: the deception layer scores an admin probe from a tool up to a block,
          // which would answer 403 ACCESS_BLOCKED for the wrong reason.
          'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty',
        },
        body: p.method === 'GET' ? undefined : '{}',
      }),
      env as never,
      ctx
    );
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const refused = (res.status === 401 || res.status === 403) && body.code !== 'ACCESS_BLOCKED';
    if (!refused) ran.push(`${p.method} ${p.path} (${p.source}) → ${res.status} ${JSON.stringify(body).slice(0, 120)}`);
  }
  assert.deepEqual(ran, [], `admin routes whose handler ran for a customer:\n${ran.join('\n')}`);
});
