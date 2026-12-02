/**
 * SECURITY ROUND 2026-12-02 — authentication and abuse throttling (sec-auth).
 *
 * Each test here fails on the code before the round:
 *
 *   1. Passwords are hashed at OWASP's 600,000 PBKDF2-SHA256 iterations, as a
 *      chain of 100,000-iteration segments (a Worker refuses more in one call);
 *      older records still verify, are replaced on the next sign-in, and every
 *      verification spends at least the current work, so time does not tell a
 *      known account from an unknown one.
 *   2. A password sign-in has a day's ceiling per account, across addresses.
 *   3. A sign-in code has a day's ceiling per destination, and the sign-up
 *      path (which messages strangers) spends a shop-wide day's budget that
 *      answers the same whether the destination has an account or not.
 *   4. A new password may not be a common one, nor one Have I Been Pwned has
 *      seen (k-anonymity, fails open, only where the Worker turns it on).
 *   5. The signed-out share of the support assistant's Claude turns has a
 *      ceiling of its own, whatever the owner's daily number.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { APEX, asD1, freshDb, json, post, row, stubApp } from './fixtures/app';
import { authRoutes, OTP_CODES_PER_DESTINATION_DAY, OTP_SIGNUP_SENDS_PER_DAY } from '../worker/routes/auth';
import {
  DUMMY_PASSWORD_HASH,
  b64url,
  PASSWORD_WORK_ITERATIONS,
  hashPassword,
  isLegacyHash,
  needsRehash,
  verifyPassword,
} from '../worker/lib/crypto';
import { sharedBudgetKey } from '../worker/lib/ratelimit';
import { isCommonPassword, newPasswordRefusal, pwnedPasswordCount } from '../worker/lib/passwordPolicy';
import { DAY_KEY_GUEST, GUEST_DAY_CEILING, guestDayCap, reserveTurn } from '../worker/lib/assist/ai/budget';
import { authBucket } from '../worker/lib/deception/signals';
import type { Env } from '../worker/lib/types';

// ------------------------------------------------------------------ helpers

/** Counts the PBKDF2 iterations every deriveBits call in `fn` spends. */
async function iterationsSpent(fn: () => Promise<unknown>): Promise<number> {
  const subtle = globalThis.crypto.subtle;
  const real = subtle.deriveBits.bind(subtle);
  let total = 0;
  (subtle as { deriveBits: typeof subtle.deriveBits }).deriveBits = (async (alg: Pbkdf2Params, key: CryptoKey, len: number) => {
    total += Number(alg.iterations ?? 0);
    return real(alg, key, len);
  }) as typeof subtle.deriveBits;
  try {
    await fn();
  } finally {
    (subtle as { deriveBits: typeof subtle.deriveBits }).deriveBits = real;
  }
  return total;
}

/** The pre-round record shape (one PBKDF2 call, 100,000 iterations) — what the live probe scripts still write. */
async function oneCallRecord(password: string): Promise<string> {
  const { pbkdf2Sync, randomBytes } = await import('node:crypto');
  const salt = randomBytes(16);
  const b64 = (b: Uint8Array) => b64url(new Uint8Array(b));
  return `pbkdf2$100000$${b64(salt)}$${b64(pbkdf2Sync(password, salt, 100_000, 32, 'sha256'))}`;
}

/** Runs `fn` with Date.now() reading `at()`. */
async function atTime<T>(at: () => number, fn: () => Promise<T>): Promise<T> {
  const real = Date.now;
  Date.now = () => at();
  try {
    return await fn();
  } finally {
    Date.now = real;
  }
}

const DAY_START = Date.UTC(2026, 11, 2); // a UTC midnight: every window below stays inside this day

const app = (raw: DatabaseSync, over: Record<string, unknown> = {}) =>
  stubApp(asD1(raw), null, (a) => a.route('/api/auth', authRoutes), {
    host: APEX,
    env: {
      EMAIL_API_KEY: 're_test_key',
      EMAIL_FROM: 'LEVONIS <no-reply@levonis-iq.com>',
      APP_ORIGIN: `https://${APEX}`,
      ...over,
    },
  });

function stubMail() {
  const sent: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('api.resend.com')) {
      sent.push((JSON.parse(String(init?.body ?? '{}')) as { to: string }).to);
      return new Response(JSON.stringify({ id: 'msg_1' }), { status: 200 });
    }
    if (url.includes('pwnedpasswords.com')) throw new Error(`no test may reach ${url}`);
    return real(input as RequestInfo, init);
  }) as typeof fetch;
  return { sent, restore: () => void (globalThis.fetch = real) };
}

// ------------------------------------------------------- 1. the work factor

test('a new password is a 600,000-iteration chain of 100,000-iteration segments', async () => {
  let record = '';
  const spent = await iterationsSpent(async () => {
    record = await hashPassword('Lv-c0rrect-h0rse-e2e');
  });
  assert.equal(PASSWORD_WORK_ITERATIONS, 600_000, 'OWASP Password Storage Cheat Sheet, PBKDF2-HMAC-SHA256');
  assert.match(record, /^pbkdf2c\$600000\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/);
  assert.equal(spent, 600_000);
  assert.equal(await verifyPassword('Lv-c0rrect-h0rse-e2e', record), true);
  assert.equal(await verifyPassword('Lv-c0rrect-h0rse-e2f', record), false);
  assert.equal(needsRehash(record), false);
  assert.equal(isLegacyHash(record), false, 'not bcrypt');
});

test('no single PBKDF2 call goes above what a Worker accepts (100,000)', async () => {
  const subtle = globalThis.crypto.subtle;
  const real = subtle.deriveBits.bind(subtle);
  let max = 0;
  (subtle as { deriveBits: typeof subtle.deriveBits }).deriveBits = (async (alg: Pbkdf2Params, key: CryptoKey, len: number) => {
    max = Math.max(max, Number(alg.iterations ?? 0));
    return real(alg, key, len);
  }) as typeof subtle.deriveBits;
  try {
    const h = await hashPassword('another-Passphrase-9');
    await verifyPassword('another-Passphrase-9', h);
    await verifyPassword('x', DUMMY_PASSWORD_HASH);
  } finally {
    (subtle as { deriveBits: typeof subtle.deriveBits }).deriveBits = real;
  }
  assert.equal(max, 100_000);
});

test('a one-call 100,000 record still verifies, is marked for rehash, and costs the full work to check', async () => {
  const old = await oneCallRecord('LegacyPass-1x');
  assert.equal(await verifyPassword('LegacyPass-1x', old), true);
  assert.equal(needsRehash(old), true);
  assert.equal(isLegacyHash(old), false, 'PBKDF2, not bcrypt');
  // UNIFORM TIME: a wrong guess at an account still on the old record costs
  // what a guess at an unknown identifier (the dummy record) costs.
  const wrongOld = await iterationsSpent(() => verifyPassword('wrong-guess-1', old));
  const unknown = await iterationsSpent(() => verifyPassword('wrong-guess-1', DUMMY_PASSWORD_HASH));
  assert.equal(unknown, 600_000);
  assert.ok(wrongOld >= unknown, `old record ${wrongOld} < unknown identifier ${unknown}`);
  assert.equal(await verifyPassword('anything', DUMMY_PASSWORD_HASH), false);
});

test('a password sign-in replaces a one-call record with a chain', async () => {
  const raw = freshDb();
  raw.prepare(
    `INSERT INTO users (id, name, email, username, password_hash, role) VALUES ('u_old', 'Old', 'old@example.com', 'olduser', ?, 'customer')`
  ).run(await oneCallRecord('LegacyPass-1x'));
  const res = await post(app(raw), '/api/auth/login', { identifier: 'old@example.com', password: 'LegacyPass-1x' });
  assert.equal(res.status, 200);
  const stored = row<{ password_hash: string }>(raw, "SELECT password_hash FROM users WHERE id = 'u_old'")!.password_hash;
  assert.match(stored, /^pbkdf2c\$600000\$/);
  assert.equal(await verifyPassword('LegacyPass-1x', stored), true);
});

// ------------------------------------------- 2. the sign-in ceiling per day

test('password sign-in: 40 a day per account, across addresses and quarter hours', async () => {
  const raw = freshDb();
  raw.prepare(
    `INSERT INTO users (id, name, email, username, password_hash, role) VALUES ('u_t', 'T', 'target@example.com', 'target', ?, 'customer')`
  ).run(await hashPassword('the-real-Passw0rd'));
  const a = app(raw);
  let now = DAY_START + 3_600_000;
  const statuses: number[] = [];
  await atTime(() => now, async () => {
    for (let i = 0; i < 41; i++) {
      // A new quarter hour every ten tries, so the 10-per-quarter-hour bucket never answers.
      now = DAY_START + 3_600_000 + Math.floor(i / 10) * 900_000 + i * 1000;
      const res = await post(a, '/api/auth/login', { identifier: 'target@example.com', password: `guess-${i}-xyz` }, { 'CF-Connecting-IP': `198.51.100.${i}` });
      statuses.push(res.status);
    }
  });
  assert.deepEqual(statuses.slice(0, 40), Array(40).fill(401), 'forty wrong guesses are answered as wrong guesses');
  assert.equal(statuses[40], 429, 'the forty-first in one day is refused');
  assert.equal(authBucket('login-id-day'), true, 'its 429 is a sign-in brute-force signal');
  assert.equal(authBucket('otp-verify-email'), true, 'and so is a per-destination code guess');
});

// --------------------------------------------------- 3. sign-in code ceilings

test('sign-in codes: ten a day to one address, however the hours are spread', async () => {
  const raw = freshDb();
  const mail = stubMail();
  try {
    const a = app(raw);
    const statuses: number[] = [];
    let now = DAY_START;
    await atTime(() => now, async () => {
      for (let i = 0; i < OTP_CODES_PER_DESTINATION_DAY + 1; i++) {
        now = DAY_START + i * 3_600_000 + 1000; // one an hour: under the 4/hour bucket and past the 60 s cooldown
        const res = await post(a, '/api/auth/otp/start', { channel: 'email', identifier: 'victim@example.com', intent: 'signup' }, { 'CF-Connecting-IP': `203.0.113.${i}` });
        statuses.push(res.status);
      }
    });
    assert.equal(OTP_CODES_PER_DESTINATION_DAY, 10);
    assert.deepEqual(statuses.slice(0, 10), Array(10).fill(200));
    assert.equal(statuses[10], 429);
    assert.equal(mail.sent.length, 10, 'the eleventh message never left');
  } finally {
    mail.restore();
  }
});

test('sign-up codes spend a shop-wide day budget, refused alike for known and unknown destinations; sign-in is untouched', async () => {
  const raw = freshDb();
  raw.prepare(
    `INSERT INTO users (id, name, email, username, password_hash, role) VALUES ('u_k', 'K', 'known@example.com', 'known', 'h', 'customer')`
  ).run();
  const now = Math.floor(Date.now() / 1000);
  raw.prepare('INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, ?)').run(
    sharedBudgetKey('otp-signup-email'),
    now - (now % 86_400),
    OTP_SIGNUP_SENDS_PER_DAY.email
  );
  const mail = stubMail();
  try {
    const a = app(raw);
    const unknown = await post(a, '/api/auth/otp/start', { channel: 'email', identifier: 'stranger@example.com', intent: 'signup' }, { 'CF-Connecting-IP': '192.0.2.1' });
    const known = await post(a, '/api/auth/otp/start', { channel: 'email', identifier: 'known@example.com', intent: 'signup' }, { 'CF-Connecting-IP': '192.0.2.2' });
    assert.equal(unknown.status, 503);
    assert.equal(known.status, 503);
    const [bu, bk] = [await json(unknown), await json(known)];
    assert.equal(bu.code, 'OTP_SIGNUP_UNAVAILABLE');
    assert.deepEqual(bu, bk, 'a spent budget says nothing about which address has an account');
    assert.equal(mail.sent.length, 0);
    const signin = await post(a, '/api/auth/otp/start', { channel: 'email', identifier: 'known@example.com', intent: 'signin' }, { 'CF-Connecting-IP': '192.0.2.3' });
    assert.equal(signin.status, 200, 'an existing customer still gets a sign-in code');
    assert.deepEqual(mail.sent, ['known@example.com']);
  } finally {
    mail.restore();
  }
});

// ------------------------------------------------------ 4. the new password

test('the built-in list refuses the passwords every attacker tries first', () => {
  for (const pw of ['password123', 'PASSWORD1', 'qwerty123', '12345678', '87654321', 'abcdefgh', 'aaaaaaaa', '12121212', 'levonis123', '١٢٣٤٥٦٧٨']) {
    assert.equal(isCommonPassword(pw), true, pw);
  }
  for (const pw of ['Lv-c0rrect-h0rse-e2e', 'a-new-password-1', 'password-1234', 'squatter-pass-123', 'كلمة-سر-طويلة-٢٠٢٦']) {
    assert.equal(isCommonPassword(pw), false, pw);
  }
});

test('Have I Been Pwned by k-anonymity: five characters out, a seen password refused, an outage fails open', async () => {
  const { createHash } = await import('node:crypto');
  const pw = 'Tr0ub4dor&3-seen';
  const sha1 = createHash('sha1').update(pw).digest('hex').toUpperCase();
  const asked: string[] = [];
  const seen = (async (url: string, init?: RequestInit) => {
    asked.push(url);
    assert.equal((init?.headers as Record<string, string>)['Add-Padding'], 'true');
    return new Response(`0000000000000000000000000000000000A:0\r\n${sha1.slice(5)}:42\r\n`, { status: 200 });
  }) as unknown as typeof fetch;
  assert.equal(await pwnedPasswordCount(pw, { fetch: seen }), 42);
  assert.deepEqual(asked, [`https://api.pwnedpasswords.com/range/${sha1.slice(0, 5)}`], 'only the prefix leaves');

  const on = { PASSWORD_BREACH_CHECK: 'on' } as Pick<Env, 'PASSWORD_BREACH_CHECK'>;
  assert.equal(await newPasswordRefusal(on, pw, { fetch: seen }), 'PASSWORD_BREACHED');
  const down = (async () => { throw new TypeError('network'); }) as unknown as typeof fetch;
  assert.equal(await newPasswordRefusal(on, pw, { fetch: down }), null, 'unreachable: fails open');
  const e500 = (async () => new Response('x', { status: 500 })) as unknown as typeof fetch;
  assert.equal(await newPasswordRefusal(on, pw, { fetch: e500 }), null, '5xx: fails open');
  const hang = ((_u: string, init?: RequestInit) =>
    new Promise((_r, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))))) as unknown as typeof fetch;
  assert.equal(await newPasswordRefusal(on, pw, { fetch: hang, timeoutMs: 30 }), null, 'timeout: fails open');
  let called = false;
  const spy = (async () => { called = true; return new Response('', { status: 200 }); }) as unknown as typeof fetch;
  assert.equal(await newPasswordRefusal({}, pw, { fetch: spy }), null);
  assert.equal(called, false, 'off unless the Worker turns it on');
  assert.equal(await newPasswordRefusal({}, 'password123'), 'PASSWORD_COMMON', 'the built-in list needs no network');
});

test('a reset to a common password is refused and does not burn the link', async () => {
  const raw = freshDb();
  raw.prepare(
    `INSERT INTO users (id, name, email, username, password_hash, role) VALUES ('u_r', 'R', 'r@example.com', 'ruser', 'h', 'customer')`
  ).run();
  const { createHash } = await import('node:crypto');
  const token = 'reset-token-value-0123456789abcdef';
  raw.prepare('INSERT INTO password_reset_tokens (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(
    createHash('sha256').update(token).digest('hex'),
    'u_r',
    new Date(Date.now() + 600_000).toISOString()
  );
  const mail = stubMail();
  try {
    const a = app(raw);
    const weak = await post(a, '/api/auth/reset-password', { token, password: 'password123' });
    assert.equal(weak.status, 400);
    assert.equal((await json(weak)).code, 'PASSWORD_COMMON');
    const good = await post(a, '/api/auth/reset-password', { token, password: 'a-long-enough-password-1' });
    assert.equal(good.status, 200, 'the link still works for a good password');
  } finally {
    mail.restore();
  }
});

// ------------------------------------------- 5. the assistant's guest ceiling

test('the signed-out share of Claude turns stops at its ceiling even when the owner sets «no cap»', async () => {
  assert.equal(guestDayCap({ daily: 1_000_000, guestSharePct: 50 }), GUEST_DAY_CEILING);
  assert.equal(guestDayCap({ daily: 300, guestSharePct: 50 }), 150, 'below the ceiling the owner\'s share holds');
  const raw = freshDb();
  const db = asD1(raw);
  const now = Date.now();
  const sec = Math.floor(now / 1000);
  raw.prepare('INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, ?)').run(DAY_KEY_GUEST, sec - (sec % 86_400), GUEST_DAY_CEILING);
  const caps = { daily: 1_000_000, guestSharePct: 50 };
  assert.equal(await reserveTurn(db, { userId: null, ip: '10.9.9.9' }, caps, now), false, 'a guest falls back to the rules');
  assert.equal(await reserveTurn(db, { userId: 'u_member', ip: '10.9.9.9' }, caps, now), true, 'a signed-in customer keeps the owner\'s number');
});
