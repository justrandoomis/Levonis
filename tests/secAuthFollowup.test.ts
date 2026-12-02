/**
 * SECURITY ROUND 2026-12-02 — sec-auth follow-up.
 *
 *   1. Cloudflare Turnstile on the account forms (worker/lib/turnstile.ts):
 *      off until BOTH keys exist; then a missing / refused / wrong-host /
 *      wrong-form token is 403 HUMAN_CHECK_FAILED before any per-account work;
 *      siteverify being unreachable fails open, counted, within a budget.
 *   2. Known and unknown addresses answer in the same TIME: forgot-password's
 *      token and mail, and a sign-in code's send, run after the answer.
 *   3. Saved print profiles have a write rate limit and a per-customer cap.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { APEX, MERCHANT_HOST, asD1, freshDb, json, pending, post, row, stubApp, get } from './fixtures/app';
import { ROOT } from './fixtures/d1';
import { authRoutes } from '../worker/routes/auth';
import {
  HUMAN_CHECK_FAILED,
  TURNSTILE_FAIL_OPEN_BUDGET,
  TURNSTILE_SITEVERIFY_URL,
  assertHuman,
  resetTurnstileFailOpenBudget,
  turnstileFailOpenCount,
  turnstileSiteKey,
  verifyTurnstile,
} from '../worker/lib/turnstile';
import { PC_MAX_PROFILES_PER_USER, saveProfile } from '../worker/lib/printCloud/projects';

const SITE_KEY = '0x4AAAAAAGdLIln6FXsA5-5k';
const SECRET = '1x0000000000000000000000000000000AA';
const KEYS = { TURNSTILE_SITE_KEY: SITE_KEY, TURNSTILE_SECRET_KEY: SECRET };

type Siteverify = { calls: URLSearchParams[]; answer: (form: URLSearchParams) => Response | Promise<Response> };

/** Replaces global fetch: siteverify answered by `sv.answer`, Resend recorded, anything else refused. */
function stubNet(sv: Siteverify, mail: string[] = [], mailDelayMs = 0) {
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === TURNSTILE_SITEVERIFY_URL) {
      const form = new URLSearchParams(String(init?.body ?? ''));
      sv.calls.push(form);
      return sv.answer(form);
    }
    if (url.includes('api.resend.com')) {
      if (mailDelayMs) await new Promise((r) => setTimeout(r, mailDelayMs));
      mail.push((JSON.parse(String(init?.body ?? '{}')) as { to: string }).to);
      return new Response(JSON.stringify({ id: 'msg_1' }), { status: 200 });
    }
    throw new Error(`no test may reach ${url}`);
  }) as typeof fetch;
  return () => void (globalThis.fetch = real);
}

const solved = (over: Record<string, unknown> = {}) => (form: URLSearchParams) =>
  Response.json({ success: true, hostname: APEX, action: 'signin', 'error-codes': [], ...over, _token: form.get('response') });

const app = (raw: DatabaseSync, env: Record<string, unknown> = {}, host = APEX) =>
  stubApp(asD1(raw), null, (a) => a.route('/api/auth', authRoutes), {
    host,
    env: {
      EMAIL_API_KEY: 're_test_key',
      EMAIL_FROM: 'LEVONIS <no-reply@levonis-iq.com>',
      APP_ORIGIN: `https://${APEX}`,
      ...env,
    },
  });

// ------------------------------------------------------------ 1. Turnstile

test('TURNSTILE — off without the secret, and off without the site key: no siteverify call, no widget', async () => {
  const sv: Siteverify = { calls: [], answer: solved() };
  const restore = stubNet(sv);
  try {
    assert.deepEqual(await verifyTurnstile({ TURNSTILE_SITE_KEY: SITE_KEY }, '', null), { ok: true, checked: false, reason: 'off' });
    assert.deepEqual(await verifyTurnstile({ TURNSTILE_SECRET_KEY: SECRET }, '', null), { ok: true, checked: false, reason: 'off' });
    assert.equal(turnstileSiteKey({ TURNSTILE_SITE_KEY: SITE_KEY }), '', 'a widget nobody checks is not shown');
    assert.equal(turnstileSiteKey(KEYS), SITE_KEY);
    // The route: the var alone (today's wrangler.jsonc) changes nothing.
    const raw = freshDb();
    const r = await post(app(raw, { TURNSTILE_SITE_KEY: SITE_KEY }), '/api/auth/forgot-password', { email: 'x@example.com' });
    assert.equal(r.status, 200);
    assert.equal(sv.calls.length, 0);
    const caps = await json(await get(app(raw, { TURNSTILE_SITE_KEY: SITE_KEY }), '/api/auth/capabilities'));
    assert.equal(caps.turnstileSiteKey, '');
    const on = await json(await get(app(raw, KEYS), '/api/auth/capabilities'));
    assert.equal(on.turnstileSiteKey, SITE_KEY);
  } finally {
    restore();
  }
});

test('TURNSTILE — with both keys every protected form refuses a missing token before any account work', async () => {
  const sv: Siteverify = { calls: [], answer: solved() };
  const mail: string[] = [];
  const restore = stubNet(sv, mail);
  try {
    const raw = freshDb();
    raw.prepare(`INSERT INTO users (id, name, email, username, password_hash, role) VALUES ('u1', 'U', 'u@example.com', 'u1', 'h', 'customer')`).run();
    const a = app(raw, KEYS);
    const forms: Array<[string, unknown]> = [
      ['/api/auth/register', { username: 'newperson', name: 'N', email: 'n@example.com', password: 'a-Long-passphrase-77' }],
      ['/api/auth/login', { identifier: 'u@example.com', password: 'whatever-1' }],
      ['/api/auth/forgot-password', { email: 'u@example.com' }],
      ['/api/auth/otp/start', { channel: 'email', identifier: 'u@example.com', intent: 'signin' }],
    ];
    for (const [path, body] of forms) {
      const r = await post(a, path, body);
      assert.equal(r.status, 403, path);
      assert.equal((await json(r)).code, HUMAN_CHECK_FAILED, path);
    }
    await Promise.allSettled(pending.splice(0));
    assert.equal(sv.calls.length, 0, 'no token: Cloudflare is not even asked');
    assert.equal(mail.length, 0, 'nothing was sent');
    assert.equal(row<{ n: number }>(raw, 'SELECT COUNT(*) AS n FROM password_reset_tokens')!.n, 0);
    assert.equal(row<{ n: number }>(raw, 'SELECT COUNT(*) AS n FROM auth_otp')!.n, 0);
  } finally {
    restore();
  }
});

test('TURNSTILE — a solved token passes; siteverify gets the secret, the IP and an idempotency key', async () => {
  const sv: Siteverify = { calls: [], answer: (f) => solved({ action: 'forgot' })(f) };
  const restore = stubNet(sv);
  try {
    const raw = freshDb();
    const r = await post(app(raw, KEYS), '/api/auth/forgot-password', { email: 'x@example.com' }, { 'X-Turnstile-Token': 'tok-1' });
    assert.equal(r.status, 200);
    assert.equal(sv.calls.length, 1);
    const f = sv.calls[0];
    assert.equal(f.get('secret'), SECRET);
    assert.equal(f.get('response'), 'tok-1');
    assert.equal(f.get('remoteip'), '1.2.3.4');
    assert.match(String(f.get('idempotency_key')), /^[0-9a-f-]{36}$/);
  } finally {
    restore();
  }
});

test('TURNSTILE — refused, another host, another form: all 403; a merchant subdomain solving on its own host passes', async () => {
  const env = KEYS;
  const cases: Array<[Record<string, unknown>, string | null]> = [
    [{ success: false, 'error-codes': ['timeout-or-duplicate'] }, 'rejected'],
    [{ hostname: 'evil.example' }, 'hostname'],
    [{ action: 'signup' }, 'action'],
  ];
  for (const [over, reason] of cases) {
    const v = await verifyTurnstile(env, 't', null, { action: 'signin', hostname: APEX, fetch: (async () => Response.json({ success: true, hostname: APEX, action: 'signin', ...over })) as typeof fetch });
    assert.equal(v.ok, false);
    assert.equal((v as { reason: string }).reason, reason);
  }
  // The route on a merchant subdomain: siteverify reports that subdomain.
  const sv: Siteverify = { calls: [], answer: () => Response.json({ success: true, hostname: MERCHANT_HOST, action: 'forgot' }) };
  const restore = stubNet(sv);
  try {
    const raw = freshDb();
    const ok = await post(app(raw, env, MERCHANT_HOST), '/api/auth/forgot-password', { email: 'x@example.com' }, { 'X-Turnstile-Token': 't' });
    assert.equal(ok.status, 200, 'merchant stores are on *.levonis-iq.com');
    // …but a token solved on the apex is not spent on a merchant's form.
    sv.answer = () => Response.json({ success: true, hostname: APEX, action: 'forgot' });
    const other = await post(app(raw, env, MERCHANT_HOST), '/api/auth/forgot-password', { email: 'x@example.com' }, { 'X-Turnstile-Token': 't' });
    assert.equal(other.status, 403);
  } finally {
    restore();
  }
});

test('TURNSTILE — siteverify unreachable fails open, counted, and only up to the budget', async () => {
  resetTurnstileFailOpenBudget();
  const down = (async () => new Response('busy', { status: 503 })) as typeof fetch;
  const thrown = (async () => {
    throw new TypeError('fetch failed');
  }) as typeof fetch;
  const ourSecret = (async () => Response.json({ success: false, 'error-codes': ['invalid-input-secret'] })) as typeof fetch;
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.deepEqual(await verifyTurnstile(KEYS, 't', null, { fetch: down }), { ok: true, checked: false, reason: 'unreachable' });
    assert.deepEqual(await verifyTurnstile(KEYS, 't', null, { fetch: thrown }), { ok: true, checked: false, reason: 'unreachable' });
    assert.equal((await verifyTurnstile(KEYS, 't', null, { fetch: ourSecret })).ok, true, 'our own misconfiguration never locks customers out');
    assert.equal(turnstileFailOpenCount(), 3);
    for (let i = 3; i < TURNSTILE_FAIL_OPEN_BUDGET; i++) await verifyTurnstile(KEYS, 't', null, { fetch: down });
    const past = await verifyTurnstile(KEYS, 't', null, { fetch: down });
    assert.equal(past.ok, false, 'a flood that pushes siteverify into 429/5xx cannot switch the check off');
    // A missing token is never "unreachable": it is refused without asking.
    resetTurnstileFailOpenBudget();
    assert.equal((await verifyTurnstile(KEYS, '', null, { fetch: down })).ok, false);
    assert.equal(turnstileFailOpenCount(), 0);
  } finally {
    console.warn = warn;
    resetTurnstileFailOpenBudget();
  }
});

test('TURNSTILE — assertHuman is a no-op without both keys (no fetch at all)', async () => {
  let fetched = 0;
  const c = {
    env: { TURNSTILE_SECRET_KEY: SECRET },
    req: { header: () => undefined },
    get: () => undefined,
  } as never;
  await assertHuman(c, 'signin', { fetch: (async () => (fetched++, Response.json({}))) as typeof fetch });
  assert.equal(fetched, 0);
});

test('TURNSTILE — the widget is lazy: the storefront entry never imports it, the CSP allows its origin', () => {
  const entry = readFileSync(join(ROOT, 'src/main.tsx'), 'utf8');
  assert.doesNotMatch(entry, /HumanCheck|challenges\.cloudflare\.com/);
  const widget = readFileSync(join(ROOT, 'src/components/auth/HumanCheck.tsx'), 'utf8');
  assert.match(widget, /appearance: 'interaction-only'/);
  assert.match(widget, /render=explicit/);
  const policy = readFileSync(join(ROOT, 'worker/lib/securityPolicy.ts'), 'utf8');
  assert.match(policy, /TURNSTILE_ORIGIN = 'https:\/\/challenges\.cloudflare\.com'/);
  // The Auth page itself is a lazy route (its chunk carries the widget).
  const routes = readFileSync(join(ROOT, 'src/App.tsx'), 'utf8');
  assert.match(routes, /prefetchable\(\(\) => import\('\.\/pages\/Auth'\)\)/);
});

// --------------------------------------------- 2. the same answer, the same time

test('FORGOT PASSWORD — the answer does not wait for the mail, so an account and no account take the same time', async () => {
  const mail: string[] = [];
  const restore = stubNet({ calls: [], answer: solved() }, mail, 400);
  try {
    const raw = freshDb();
    raw.prepare(`INSERT INTO users (id, name, email, username, password_hash, role) VALUES ('u1', 'U', 'known@example.com', 'u1', 'h', 'customer')`).run();
    const a = app(raw);
    const t0 = Date.now();
    const known = await post(a, '/api/auth/forgot-password', { email: 'known@example.com' }, { 'CF-Connecting-IP': '9.9.9.1' });
    const tKnown = Date.now() - t0;
    assert.equal(known.status, 200);
    assert.equal(mail.length, 0, 'answered before the (slow) mail left');
    assert.ok(tKnown < 350, `answered in ${tKnown} ms, not after the 400 ms send`);
    const unknown = await post(a, '/api/auth/forgot-password', { email: 'nobody@example.com' }, { 'CF-Connecting-IP': '9.9.9.2' });
    assert.deepEqual(await json(known), await json(unknown));
    await Promise.allSettled(pending.splice(0));
    assert.deepEqual(mail, ['known@example.com'], 'the mail still goes, after the answer');
    assert.equal(row<{ n: number }>(raw, 'SELECT COUNT(*) AS n FROM password_reset_tokens')!.n, 1);
  } finally {
    restore();
  }
});

test('SIGN-IN CODE — the send runs after the answer; the sign-up path still reports a failed send at once', async () => {
  const mail: string[] = [];
  const restore = stubNet({ calls: [], answer: solved() }, mail, 400);
  try {
    const raw = freshDb();
    raw.prepare(`INSERT INTO users (id, name, email, username, password_hash, role) VALUES ('u1', 'U', 'known@example.com', 'u1', 'h', 'customer')`).run();
    const a = app(raw);
    const t0 = Date.now();
    const r = await post(a, '/api/auth/otp/start', { channel: 'email', identifier: 'known@example.com', intent: 'signin' }, { 'CF-Connecting-IP': '9.9.8.1' });
    const took = Date.now() - t0;
    assert.equal(r.status, 200);
    assert.equal(mail.length, 0);
    assert.ok(took < 350, `answered in ${took} ms`);
    await Promise.allSettled(pending.splice(0));
    assert.deepEqual(mail, ['known@example.com']);
    assert.ok(row<{ sent_at: string | null }>(raw, 'SELECT sent_at FROM auth_otp')?.sent_at, 'stamped once it left');
  } finally {
    restore();
  }
});

// --------------------------------------------------- 3. saved print profiles

test('PRINT PROFILES — a customer keeps at most PC_MAX_PROFILES_PER_USER; edits are not counted', async () => {
  const raw = freshDb();
  raw.prepare(`INSERT INTO users (id, name, email, username, password_hash, role) VALUES ('u1', 'U', 'u@example.com', 'u1', 'h', 'customer')`).run();
  raw.prepare(`INSERT INTO users (id, name, email, username, password_hash, role) VALUES ('u2', 'V', 'v@example.com', 'u2', 'h', 'customer')`).run();
  const db = asD1(raw);
  const now = new Date('2026-12-02T10:00:00Z');
  let first = '';
  for (let i = 0; i < PC_MAX_PROFILES_PER_USER; i++) {
    const id = await saveProfile(db, 'u1', { name: `p${i}` }, now);
    if (!first) first = id;
  }
  await assert.rejects(saveProfile(db, 'u1', { name: 'one too many' }, now), (e: { code?: string }) => e.code === 'LIMIT_REACHED');
  assert.equal(row<{ n: number }>(raw, "SELECT COUNT(*) AS n FROM pc_print_profiles WHERE user_id = 'u1'")!.n, PC_MAX_PROFILES_PER_USER);
  assert.equal(await saveProfile(db, 'u1', { name: 'renamed' }, now, first), first, 'editing at the cap still works');
  assert.ok(await saveProfile(db, 'u2', { name: 'mine' }, now), 'the cap is per customer');
});

test('PRINT PROFILES — the write routes carry the print-cloud write rate limit', () => {
  const src = readFileSync(join(ROOT, 'worker/routes/printCloud.ts'), 'utf8');
  assert.match(src, /auth\.post\('\/profiles', limitRoute\('pc_write', \d+\)/);
  assert.match(src, /auth\.put\('\/profiles\/:id', limitRoute\('pc_write', \d+\)/);
});
