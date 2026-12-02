/** IDs, tokens and password hashing built on WebCrypto (native on Workers). */

const enc = new TextEncoder();

export function newId(prefix = ''): string {
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  return prefix ? `${prefix}_${id}` : id;
}

export function newOrderId(): string {
  const bytes = new Uint8Array(5);
  crypto.getRandomValues(bytes);
  const s = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  return `ORD-${s}`;
}

export function randomToken(bytes = 32): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return b64url(buf);
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(input));
  return hex(new Uint8Array(digest));
}

function hex(buf: Uint8Array): string {
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function b64url(buf: Uint8Array): string {
  let s = '';
  for (const b of buf) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64urlDecode(s: string): Uint8Array {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// Password hashing: PBKDF2-HMAC-SHA256 (WebCrypto), 600,000 iterations.
//
// THE WORK FACTOR. OWASP's Password Storage Cheat Sheet asks 600,000
// iterations of PBKDF2-HMAC-SHA256. A Worker cannot run that in one call: the
// runtime refuses a single PBKDF2 derivation above 100,000 iterations. So a
// new hash is a CHAIN of segments of at most 100,000 — each segment's 32-byte
// output is the next segment's password, under the same salt — and an
// attacker has to run every segment in order: the cost per guess is the
// total, as for one long derivation. Stored as
//   pbkdf2c$<total iterations>$<salt_b64url>$<hash_b64url>
// The older one-call records (`pbkdf2$100000$…`, still written by the live
// probe scripts) and the legacy bcrypt ones still verify; `needsRehash` names
// them, and the password sign-in replaces them with a chain on the next
// successful sign-in (routes/auth.ts /login).
//
// UNIFORM TIME. Every verification of a PBKDF2 record spends at least the
// current work factor: a record made with less is topped up with work on a
// fixed key. Without that, a wrong password against an account still on a
// 100,000-iteration record would answer in a sixth of the time a wrong
// password against an unknown identifier does (the dummy record below is a
// chain), and the time would say which accounts exist.
export const PBKDF2_SEGMENT_ITERATIONS = 100_000;
export const PASSWORD_WORK_ITERATIONS = 600_000;
const MAX_STORED_WORK = 2_000_000;

/**
 * A syntactically valid but unmatchable chained record (all-zero salt and
 * digest, the current work factor). Used ONLY to spend the same verification
 * time on sign-ins for identifiers that have no password, so the uniform
 * sign-in error is uniform in latency too. It can never authenticate anyone:
 * the derived digest of any password is compared against 32 zero bytes.
 */
export const DUMMY_PASSWORD_HASH = `pbkdf2c$${PASSWORD_WORK_ITERATIONS}$${'A'.repeat(22)}$${'A'.repeat(43)}`;

export async function hashPassword(password: string): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const derived = await pbkdf2Chain(enc.encode(password), salt, PASSWORD_WORK_ITERATIONS);
  return `pbkdf2c$${PASSWORD_WORK_ITERATIONS}$${b64url(salt)}$${b64url(derived)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (!stored) return false;
  if (stored.startsWith('pbkdf2c$')) {
    const [, workStr, saltB64, hashB64] = stored.split('$');
    const work = parseInt(workStr, 10);
    if (!work || work < 1 || work > MAX_STORED_WORK) return false;
    const derived = await pbkdf2Chain(enc.encode(password), b64urlDecode(saltB64), work);
    await topUp(work);
    return timingSafeEqual(derived, b64urlDecode(hashB64));
  }
  if (stored.startsWith('pbkdf2$')) {
    const [, iterStr, saltB64, hashB64] = stored.split('$');
    const iterations = parseInt(iterStr, 10);
    if (!iterations || iterations > 1_000_000) return false;
    const derived = await pbkdf2(enc.encode(password), b64urlDecode(saltB64), iterations);
    await topUp(iterations);
    return timingSafeEqual(derived, b64urlDecode(hashB64));
  }
  if (stored.startsWith('$2a$') || stored.startsWith('$2b$') || stored.startsWith('$2y$')) {
    // Legacy bcrypt hash from the previous Express server. Verified with
    // bcryptjs (pure JS); callers re-hash to PBKDF2 on successful login.
    const { default: bcrypt } = await import('bcryptjs');
    return bcrypt.compare(password, stored);
  }
  return false;
}

/** A bcrypt record from the previous server — not PBKDF2 at all. */
export function isLegacyHash(stored: string): boolean {
  return !stored.startsWith('pbkdf2$') && !stored.startsWith('pbkdf2c$');
}

/**
 * A record weaker than what `hashPassword` writes today: bcrypt, a one-call
 * PBKDF2 record, or a chain below the current work factor. The password
 * sign-in replaces it after a successful check.
 */
export function needsRehash(stored: string): boolean {
  if (!stored.startsWith('pbkdf2c$')) return true;
  const work = parseInt(stored.split('$')[1] ?? '', 10);
  return !(work >= PASSWORD_WORK_ITERATIONS);
}

/** The work a record of `done` iterations fell short of, spent on a fixed key (UNIFORM TIME above). */
const TOP_UP_KEY = enc.encode('levonis-uniform-time');
const TOP_UP_SALT = new Uint8Array(16);
async function topUp(done: number): Promise<void> {
  const missing = PASSWORD_WORK_ITERATIONS - done;
  if (missing > 0) await pbkdf2Chain(TOP_UP_KEY, TOP_UP_SALT, missing);
}

/** `total` iterations as a chain of runtime-sized segments (THE WORK FACTOR above). */
async function pbkdf2Chain(password: Uint8Array, salt: Uint8Array, total: number): Promise<Uint8Array> {
  let key = password;
  let left = total;
  while (left > 0) {
    const n = Math.min(PBKDF2_SEGMENT_ITERATIONS, left);
    key = await pbkdf2(key, salt, n);
    left -= n;
  }
  return key;
}

async function pbkdf2(password: Uint8Array, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', password as BufferSource, 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations },
    key,
    256
  );
  return new Uint8Array(bits);
}

export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
