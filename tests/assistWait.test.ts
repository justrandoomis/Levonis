/**
 * THE SUPPORT CHAT IS NEVER SILENT WHILE IT WAITS (owner, 2026-11-26: «need
 * animation when he think or write or waiting for answer, not just silent»;
 * DECISIONS row 368).
 *
 * Pinned here:
 *   · the waiting line's timed phases: «يفكر…» → «يكتب الرد…» → the slow line,
 *     with «يبحث في دليل الشركة المصنعة…» only when a lookup is likely;
 *   · the client's error-code hint is the server's ERROR_CODE_MENTION, letter for letter;
 *   · the typewriter is quick and capped, and ends on the whole text;
 *   · the page: a status bubble with an accessible label, a chat log, a retry
 *     button on a failed turn, the words in all three languages, and the new
 *     code inside the lazily loaded Support chunk only.
 *
 * Run: node --import tsx --test tests/assistWait.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOOKUP_HINT, likelyLookup, nextPhaseIn, REVEAL_MAX_MS, revealedChars, waitPhase } from '../src/lib/assistWait';
import { ERROR_CODE_MENTION } from '../worker/lib/assist/ai/claude';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

test('the phases of an ordinary question: thinking, writing, then the slow line', () => {
  assert.equal(waitPhase(0, false), 'thinking');
  assert.equal(waitPhase(2_999, false), 'thinking');
  assert.equal(waitPhase(3_000, false), 'writing');
  assert.equal(waitPhase(14_000, false), 'writing', 'a usual Claude reply (10-14 s) is still «writing»');
  assert.equal(waitPhase(25_000, false), 'slow');
  for (let ms = 0; ms < 60_000; ms += 500) assert.notEqual(waitPhase(ms, false), 'lookup', 'no wiki line without a lookup');
});

test('the phases of a lookup: the maker\'s guide comes between thinking and writing', () => {
  assert.equal(waitPhase(0, true), 'thinking');
  assert.equal(waitPhase(2_500, true), 'lookup');
  assert.equal(waitPhase(21_000, true), 'lookup');
  assert.equal(waitPhase(22_000, true), 'writing');
  assert.equal(waitPhase(50_000, true), 'slow');
});

test('the next phase is scheduled exactly, and the last one schedules nothing', () => {
  assert.equal(nextPhaseIn(0, false), 3_000);
  assert.equal(nextPhaseIn(3_000, false), 22_000);
  assert.equal(nextPhaseIn(25_000, false), null);
  assert.equal(nextPhaseIn(1_000, true), 1_500);
  assert.equal(nextPhaseIn(60_000, true), null);
});

test('a lookup is likely for an error code or a photo, not for an ordinary question', () => {
  assert.equal(LOOKUP_HINT.source, ERROR_CODE_MENTION.source, 'the client copy is the server\'s pattern');
  assert.equal(LOOKUP_HINT.flags, ERROR_CODE_MENTION.flags);
  for (const t of ['0300-0D00-0001-0003', 'طلعلي HMS', 'Error 2000', 'طلع خطأ 2000']) assert.equal(likelyLookup(t), true, t);
  for (const t of ['كم سعر A1؟', 'how long delivery to Erbil', 'نوزل 0.4', undefined, '']) assert.equal(likelyLookup(t), false, String(t));
  assert.equal(likelyLookup(undefined, true), true, 'a photo being read');
});

test('the typewriter is quick, capped, and ends on the whole text', () => {
  assert.equal(revealedChars(0, 0), 0);
  assert.equal(revealedChars(40, 0), 0);
  assert.ok(revealedChars(40, 100) > 0 && revealedChars(40, 100) < 40);
  assert.equal(revealedChars(40, 40 * 8), 40, 'a short reply at ~8 ms a letter');
  assert.equal(revealedChars(1_500, REVEAL_MAX_MS), 1_500, 'a long reply never takes longer than the cap');
  let last = 0;
  for (let ms = 0; ms <= REVEAL_MAX_MS; ms += 16) {
    const n = revealedChars(700, ms);
    assert.ok(n >= last, 'it only grows');
    last = n;
  }
});

test('the page: a labelled status bubble, a chat log, and a retry on a failed turn', () => {
  const page = read('src/pages/Support.tsx');
  const bubble = read('src/components/support/AssistWaiting.tsx');
  assert.match(bubble, /role="status" aria-live="polite"/);
  assert.match(bubble, /aria-label=\{label\}/);
  assert.match(bubble, /prefers-reduced-motion: reduce/, 'reduced motion: the reply appears whole');
  assert.match(bubble, /className="sr-only">\{text\}/, 'a screen reader hears the whole reply once');
  assert.doesNotMatch(bubble, /import '[^']+\.css'/, 'no new stylesheet: the site CSS is at its gzip gate');
  assert.match(page, /role="log" aria-live="polite"/);
  assert.match(page, /<AssistWaiting/);
  assert.match(page, /retry: \{ payload, label \}/);
  assert.match(page, /data-assist-retry/);
  for (const key of ['waitThinking', 'waitLookup', 'waitWriting', 'thinkingLong', 'typingLabel']) {
    assert.equal(page.match(new RegExp(`\\n    ${key}: '`, 'g'))?.length, 3, `${key} in ar, en and ckb`);
  }
  assert.match(page, /waitThinking: 'بیر دەکاتەوە…'/, 'the Sorani slot is Sorani');
});

test('the waiting code stays in the lazily loaded Support chunk', () => {
  assert.match(read('src/App.tsx'), /const Support = (?:React\.lazy|prefetchable)\(\(\) => import\('\.\/pages\/Support'\)\)/);
  for (const f of ['src/App.tsx', 'src/main.tsx']) {
    let src = '';
    try {
      src = read(f);
    } catch {
      continue;
    }
    assert.doesNotMatch(src, /AssistWaiting|assistWait/, `${f} does not import the waiting bubble`);
  }
});
