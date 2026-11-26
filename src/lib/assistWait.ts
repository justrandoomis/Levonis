/**
 * WHILE THE SUPPORT CHAT WAITS FOR A REPLY (owner, 2026-11-26: «need animation
 * when he think or write or waiting for answer, not just silent»).
 *
 * The server answers in one piece (no stream): a rules answer in a second or
 * two, a Claude reply in about 10-14 s, a maker's-wiki lookup or a photo
 * longer. So the waiting line's phases are timed, not reported: «يفكر…», then
 * «يبحث في دليل الشركة المصنعة…» only when a lookup is likely (an error code,
 * a photo), then «يكتب الرد…», then the slow line. Pure, so it is tested
 * (tests/assistWait.test.ts); imported only by the lazily loaded Support page.
 */

export type WaitPhase = 'thinking' | 'lookup' | 'writing' | 'slow';

/**
 * A printer error code in the customer's words — the client's copy of
 * ERROR_CODE_MENTION (worker/lib/assist/ai/claude.ts); a test keeps the two equal.
 * It only chooses a waiting line, never what the server does.
 */
export const LOOKUP_HINT =
  /(?:\b[0-9a-f]{4}[-_ ][0-9a-f]{4}(?:[-_ ][0-9a-f]{4}){0,2}\b)|(?:\b[0-9a-f]{16}\b)|(?:\bhms\b)|(?:\b(?:error|err|code)\s*[:#-]?\s*[a-z]?\d{3,5}\b)|(?:\be\d{3,5}\b)|(?:(?:خطا|خطأ|ايرور|إيرور|رمز|كود)\s*[:#-]?\s*[a-z]?\d{3,5})/i;

/** A wiki lookup is likely: a photo is being read, or the text names an error code. */
export function likelyLookup(text: string | undefined, photo = false): boolean {
  return photo || (!!text && LOOKUP_HINT.test(text));
}

/** When each phase starts, in ms since the question was sent. */
export const WAIT_STEPS: Record<'plain' | 'lookup', Array<[number, WaitPhase]>> = {
  plain: [
    [0, 'thinking'],
    [3_000, 'writing'],
    [25_000, 'slow'],
  ],
  lookup: [
    [0, 'thinking'],
    [2_500, 'lookup'],
    [22_000, 'writing'],
    [50_000, 'slow'],
  ],
};

/** The phase `elapsedMs` after sending. */
export function waitPhase(elapsedMs: number, lookup: boolean): WaitPhase {
  const steps = WAIT_STEPS[lookup ? 'lookup' : 'plain'];
  let phase: WaitPhase = steps[0][1];
  for (const [at, p] of steps) if (elapsedMs >= at) phase = p;
  return phase;
}

/** Ms until the next phase begins, or null on the last one. */
export function nextPhaseIn(elapsedMs: number, lookup: boolean): number | null {
  const next = WAIT_STEPS[lookup ? 'lookup' : 'plain'].find(([at]) => at > elapsedMs);
  return next ? next[0] - elapsedMs : null;
}

/**
 * How much of a reply the typewriter shows `elapsedMs` after it arrived: a
 * short reply at ~2 characters a frame, a long one never longer than
 * `maxMs`, so a 12-step wiki answer is not a show the customer waits through.
 */
export const REVEAL_MS_PER_CHAR = 8;
export const REVEAL_MAX_MS = 900;
export function revealedChars(length: number, elapsedMs: number): number {
  if (length <= 0) return 0;
  const total = Math.min(REVEAL_MAX_MS, length * REVEAL_MS_PER_CHAR);
  if (elapsedMs >= total) return length;
  return Math.max(0, Math.min(length, Math.ceil((elapsedMs / total) * length)));
}
