/**
 * A NEW PASSWORD MAY NOT BE ONE EVERY ATTACKER TRIES FIRST (OWASP ASVS 2.1.7,
 * NIST SP 800-63B 5.1.1.2).
 *
 * Applied wherever a password is SET — sign-up (both finishes), the sign-up
 * by code, the Telegram sign-up, change-password and reset-password — after
 * the length rule and before hashing or any write; never at sign-in (a
 * customer whose old password is on a list still signs in, and is asked for a
 * better one only when they next choose one).
 *
 * TWO CHECKS.
 *
 * 1. A SHORT BUILT-IN LIST, no network: the commonest eight-character-plus
 *    passwords, the shop's own name, one character repeated, and a plain run
 *    of digits or letters ("12345678", "abcdefgh", "87654321").
 * 2. HAVE I BEEN PWNED's Pwned Passwords, by k-anonymity: the password's
 *    SHA-1 is computed here and ONLY its first five hex characters leave the
 *    Worker (`GET https://api.pwnedpasswords.com/range/<prefix>`, with
 *    `Add-Padding: true` so the answer's size says nothing either); the
 *    suffixes that come back are compared here. No address, phone, account or
 *    person is sent, and the User-Agent is a generic product name. A password
 *    seen in any breach is refused.
 *
 * IT FAILS OPEN. A network error, a non-200 answer or the 2.5-second timeout
 * lets the password through (a warning is logged): an outage of a third-party
 * service never stops a sign-up or a reset. It runs only where the Worker
 * says so — `PASSWORD_BREACH_CHECK=on` (wrangler.jsonc) — so a test or a
 * local run never reaches the network; the built-in list applies everywhere.
 */
import type { Env } from './types';

export const PWNED_PASSWORDS_RANGE_URL = 'https://api.pwnedpasswords.com/range/';
export const PWNED_PASSWORDS_USER_AGENT = 'Levonis-Store-Password-Check';
export const PWNED_PASSWORDS_TIMEOUT_MS = 2500;

export type PasswordRefusal = 'PASSWORD_COMMON' | 'PASSWORD_BREACHED';

/** Lower-case, exact. Each at least 8 characters (shorter ones fail the length rule first). */
const COMMON = new Set<string>([
  'password', 'password1', 'password12', 'password123', 'password1234', 'passw0rd', 'p@ssw0rd', 'p@ssword',
  'iloveyou', 'iloveyou1', 'sunshine', 'princess', 'football', 'baseball', 'welcome1', 'welcome123',
  'letmein1', 'trustno1', 'superman', 'whatever', 'qwertyui', 'qwertyuiop', 'qwerty123', 'qwerty1234',
  'qwer1234', 'asdfghjk', 'asdfghjkl', 'asdf1234', 'zxcvbnm1', 'zxcvbnm123', '1q2w3e4r', '1q2w3e4r5t',
  '1qaz2wsx', 'qazwsxedc', 'zaq12wsx', 'q1w2e3r4', 'a1b2c3d4', 'abc12345', 'abcd1234', 'aa123456',
  'a1234567', 'a12345678', '11223344', '12121212', '12341234', '123123123', '147258369', '147852369',
  '123qweasd', 'admin123', 'admin1234', 'administrator', 'changeme', 'computer', 'internet', 'samsung1',
  'iphone123', 'facebook', 'instagram', 'whatsapp', 'telegram', 'baghdad1', 'iraq1234', 'kurdistan',
  'bismillah', 'muhammad', 'mohammed', 'mohammad', 'levonis', 'levonis1', 'levonis123', 'levonis-iq',
  'levonisiq', 'levonis2026',
]);

function isTrivial(pw: string): boolean {
  const chars = [...pw];
  if (new Set(chars).size <= 2) return true;
  // A plain run up or down: 12345678, 98765432, abcdefgh.
  const codes = chars.map((ch) => ch.codePointAt(0) ?? 0);
  const step = codes[1] - codes[0];
  if (step === 1 || step === -1) {
    if (codes.every((code, i) => i === 0 || code - codes[i - 1] === step)) return true;
  }
  // The same 1–4 characters again and again: 12121212, abcabcab.
  for (let unit = 1; unit <= 4 && unit * 2 <= chars.length; unit++) {
    if (chars.every((ch, i) => ch === chars[i % unit])) return true;
  }
  return false;
}

/** The built-in check alone (no network). Case does not matter; Arabic-Indic digits count as digits. */
export function isCommonPassword(password: string): boolean {
  const value = password
    .normalize('NFKC')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .toLowerCase();
  return COMMON.has(value) || COMMON.has(value.trim()) || isTrivial(value);
}

async function sha1Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
}

/**
 * How many times Pwned Passwords has seen this password (0 = never), or null
 * when it could not answer in time — the caller then fails open. Padding lines
 * (count 0) are ignored.
 */
export async function pwnedPasswordCount(
  password: string,
  opts: { fetch?: typeof fetch; timeoutMs?: number } = {}
): Promise<number | null> {
  const fetcher = opts.fetch ?? globalThis.fetch;
  const timeoutMs = opts.timeoutMs ?? PWNED_PASSWORDS_TIMEOUT_MS;
  const hash = await sha1Hex(password);
  const prefix = hash.slice(0, 5);
  const suffix = hash.slice(5);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve('timeout');
    }, timeoutMs);
  });
  const lookup = (async () => {
    const res = await fetcher(`${PWNED_PASSWORDS_RANGE_URL}${prefix}`, {
      method: 'GET',
      headers: { 'Add-Padding': 'true', 'User-Agent': PWNED_PASSWORDS_USER_AGENT },
      signal: controller.signal,
    });
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => undefined);
      return { status: res.status } as const;
    }
    return { body: await res.text() } as const;
  })();
  // Handled here too, so a rejection after the timeout (the abort) is never an unhandled one.
  lookup.catch(() => undefined);
  try {
    const result = await Promise.race([lookup, timeout]);
    if (result === 'timeout') {
      console.warn(`[password-policy] Pwned Passwords did not answer within ${timeoutMs} ms — fail open`);
      return null;
    }
    if ('status' in result) {
      console.warn(`[password-policy] Pwned Passwords answered ${result.status} — fail open`);
      return null;
    }
    for (const line of result.body.split(/\r?\n/)) {
      const [lineSuffix, countText] = line.trim().split(':');
      if (!lineSuffix || lineSuffix.toUpperCase() !== suffix) continue;
      const count = Number.parseInt(countText ?? '', 10);
      return Number.isFinite(count) && count > 0 ? count : 0;
    }
    return 0;
  } catch (e) {
    console.warn(`[password-policy] Pwned Passwords unreachable (${e instanceof Error ? e.name : 'error'}) — fail open`);
    return null;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** The breach lookup runs only on a Worker that says so (wrangler.jsonc `PASSWORD_BREACH_CHECK`). */
export function breachCheckEnabled(env: Pick<Env, 'PASSWORD_BREACH_CHECK'>): boolean {
  return (env.PASSWORD_BREACH_CHECK || '').trim() === 'on';
}

/** Why a new password is refused, or null when it may be used. */
export async function newPasswordRefusal(
  env: Pick<Env, 'PASSWORD_BREACH_CHECK'>,
  password: string,
  opts: { fetch?: typeof fetch; timeoutMs?: number } = {}
): Promise<PasswordRefusal | null> {
  if (isCommonPassword(password)) return 'PASSWORD_COMMON';
  if (!breachCheckEnabled(env)) return null;
  const count = await pwnedPasswordCount(password, opts);
  return count !== null && count > 0 ? 'PASSWORD_BREACHED' : null;
}
