/**
 * CLOUDFLARE TURNSTILE — the "is this a person" check of the account forms
 * (owner's request, security round 2026-12-02; design ported from TamTam).
 *
 * WHERE: sign-up (/register), password sign-in (/login), forgot-password, and
 * the sign-in / sign-up code request (/otp/start). Never checkout, never the
 * Google callback, never browsing. (The shop has no guest order lookup.)
 *
 * HOW: the widget (src/components/auth/HumanCheck.tsx, loaded only by those
 * forms) solves a managed challenge and the browser sends its token in the
 * `X-Turnstile-Token` header. The route asks Cloudflare's siteverify — form
 * body secret / response / remoteip / idempotency_key, 5 s timeout — and
 * accepts the token only when it succeeded, was solved on THIS request's host
 * (the apex or the merchant subdomain the form is on: the API is same-origin,
 * so the page's host is the request's host) and for THIS form's action.
 *
 * OFF UNTIL BOTH KEYS EXIST. The check runs only when the public
 * `TURNSTILE_SITE_KEY` (a var, sent to the widget by /api/auth/capabilities)
 * AND the Worker secret `TURNSTILE_SECRET_KEY` are set. Without the secret
 * nothing changes; with the secret but no site key no widget could ever
 * produce a token, so the check stays off rather than lock everybody out.
 *
 * CONFIGURED: a missing, malformed, refused or replayed token, or one solved
 * on another host or for another form, is refused with 403
 * `HUMAN_CHECK_FAILED` (worded on the sign-in page in ar/en/ckb).
 *
 * FAILS OPEN when siteverify itself cannot answer — network error, timeout,
 * 429/5xx, an unreadable body, its own `internal-error` — or says OUR secret
 * is wrong: a warning is logged, counted, and the request goes on under the
 * route's rate limits. Counted per isolate: past `TURNSTILE_FAIL_OPEN_BUDGET`
 * in a minute an unverifiable token is refused, so a flood that pushes
 * siteverify into 429s cannot switch the check off.
 */
import type { Context } from 'hono';
import type { AppContext, Env } from './types';
import { HttpError, requestHost } from './http';

export const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com';
export const TURNSTILE_SITEVERIFY_URL = `${TURNSTILE_ORIGIN}/turnstile/v0/siteverify`;
/** The header the browser sends the token in (the same name the gateway design uses). */
export const TURNSTILE_TOKEN_HEADER = 'X-Turnstile-Token';
export const TURNSTILE_TIMEOUT_MS = 5_000;
/** Turnstile tokens are at most 2048 characters; anything longer is refused without asking Cloudflare. */
export const TURNSTILE_MAX_TOKEN_LENGTH = 2048;
export const HUMAN_CHECK_FAILED = 'HUMAN_CHECK_FAILED';

/** The widget `action` of each protected form; siteverify echoes it, and a token is spent only on its own form. */
export const TURNSTILE_ACTIONS = ['signup', 'signin', 'forgot', 'otp'] as const;
export type TurnstileAction = (typeof TURNSTILE_ACTIONS)[number];

export type TurnstileVerdict =
  | { ok: true; checked: true }
  | { ok: true; checked: false; reason: 'off' | 'unreachable' }
  | { ok: false; reason: 'missing' | 'rejected' | 'hostname' | 'action'; codes: string[] };

/** Codes that mean OUR configuration is wrong or Cloudflare had a problem — never the visitor's fault. */
const FAIL_OPEN_CODES = new Set(['missing-input-secret', 'invalid-input-secret', 'internal-error']);

type TurnstileEnv = Pick<Env, 'TURNSTILE_SITE_KEY' | 'TURNSTILE_SECRET_KEY'>;

const set = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

/** The public site key for the widget — '' unless the server check is on too (a widget nobody checks is noise). */
export function turnstileSiteKey(env: TurnstileEnv): string {
  return set(env.TURNSTILE_SITE_KEY) && set(env.TURNSTILE_SECRET_KEY) ? set(env.TURNSTILE_SITE_KEY)! : '';
}

export const TURNSTILE_FAIL_OPEN_BUDGET = 20;
export const TURNSTILE_FAIL_OPEN_WINDOW_MS = 60_000;
let failOpenWindowStart = 0;
let failOpenCount = 0;
/** Fail-opens so far in this isolate's current minute — the count the warnings report. */
export function turnstileFailOpenCount(): number {
  return failOpenCount;
}
/** Tests only. */
export function resetTurnstileFailOpenBudget(): void {
  failOpenWindowStart = 0;
  failOpenCount = 0;
}

function failOpen(why: string): TurnstileVerdict {
  const now = Date.now();
  if (now - failOpenWindowStart >= TURNSTILE_FAIL_OPEN_WINDOW_MS) {
    failOpenWindowStart = now;
    failOpenCount = 0;
  }
  failOpenCount += 1;
  if (failOpenCount > TURNSTILE_FAIL_OPEN_BUDGET) {
    console.warn(`[turnstile] siteverify unavailable, fail-open budget spent (${failOpenCount} this minute) — refusing: ${why}`);
    return { ok: false, reason: 'rejected', codes: ['siteverify-unavailable'] };
  }
  console.warn(`[turnstile] siteverify unavailable — check skipped, fail open #${failOpenCount} this minute: ${why}`);
  return { ok: true, checked: false, reason: 'unreachable' };
}

/** Asks Cloudflare whether `token` is a solved, unspent token for this site. Never throws. */
export async function verifyTurnstile(
  env: TurnstileEnv,
  token: unknown,
  ip: string | null,
  opts: { action?: string; hostname?: string | null; fetch?: typeof fetch; timeoutMs?: number } = {}
): Promise<TurnstileVerdict> {
  const secret = set(env.TURNSTILE_SECRET_KEY);
  if (!secret || !set(env.TURNSTILE_SITE_KEY)) return { ok: true, checked: false, reason: 'off' };
  const response = typeof token === 'string' ? token.trim() : '';
  if (!response) return { ok: false, reason: 'missing', codes: ['missing-input-response'] };
  if (response.length > TURNSTILE_MAX_TOKEN_LENGTH) return { ok: false, reason: 'rejected', codes: ['invalid-input-response'] };

  const body = new URLSearchParams({ secret, response, idempotency_key: crypto.randomUUID() });
  if (ip) body.set('remoteip', ip);
  const doFetch = opts.fetch ?? globalThis.fetch;
  let answer: Response;
  try {
    answer = await doFetch(TURNSTILE_SITEVERIFY_URL, {
      method: 'POST',
      body,
      signal: AbortSignal.timeout(opts.timeoutMs ?? TURNSTILE_TIMEOUT_MS),
    });
  } catch (e) {
    return failOpen(e instanceof Error ? `${e.name}: ${e.message}` : 'network error');
  }
  if (answer.status >= 500 || answer.status === 429) return failOpen(`HTTP ${answer.status}`);
  let result: { success?: unknown; 'error-codes'?: unknown; hostname?: unknown; action?: unknown };
  try {
    result = (await answer.json()) as typeof result;
  } catch {
    return failOpen(`HTTP ${answer.status}, unreadable body`);
  }
  if (typeof result !== 'object' || result === null) return failOpen(`HTTP ${answer.status}, unexpected body`);
  const codes = Array.isArray(result['error-codes'])
    ? (result['error-codes'] as unknown[]).filter((code): code is string => typeof code === 'string')
    : [];
  if (result.success !== true) {
    if (codes.some((code) => FAIL_OPEN_CODES.has(code))) return failOpen(codes.join(','));
    return { ok: false, reason: 'rejected', codes: codes.length ? codes : ['invalid-input-response'] };
  }
  if (opts.hostname && String(result.hostname ?? '').toLowerCase() !== opts.hostname.toLowerCase()) {
    return { ok: false, reason: 'hostname', codes: ['hostname-mismatch'] };
  }
  if (opts.action && typeof result.action === 'string' && result.action !== '' && result.action !== opts.action) {
    return { ok: false, reason: 'action', codes: ['action-mismatch'] };
  }
  return { ok: true, checked: true };
}

/**
 * For the protected routes: 403 `HUMAN_CHECK_FAILED` when the configured check
 * says no. Put it after the route's per-IP limit and BEFORE any per-account
 * bucket, lookup, hashing or send — so a client without a solved challenge can
 * neither spend a customer's per-account budget nor cost the shop a message.
 */
export async function assertHuman(c: Context<AppContext>, action: TurnstileAction, opts: { fetch?: typeof fetch } = {}): Promise<void> {
  const env = c.env as TurnstileEnv;
  if (!turnstileSiteKey(env)) return; // off: no extra work at all
  // The page's host IS the request's host (the API is same-origin), normalised.
  const host = requestHost(c).host || null;
  const verdict = await verifyTurnstile(env, c.req.header(TURNSTILE_TOKEN_HEADER), c.req.header('CF-Connecting-IP') || null, {
    action,
    hostname: host,
    fetch: opts.fetch,
  });
  if (!verdict.ok) {
    throw new HttpError(
      403,
      'تعذّر التحقق من أنك لست برنامجاً آلياً — أعد المحاولة. / We could not confirm you are not a bot — please try again.',
      HUMAN_CHECK_FAILED
    );
  }
}
