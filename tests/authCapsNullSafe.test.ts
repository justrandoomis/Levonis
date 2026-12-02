// The sign-in page renders BEFORE /api/auth/capabilities answers: `useCapabilities()` is `null` until then
// (src/pages/Auth.tsx, «`null` means the answer has not arrived»). A JSX read of `caps.<field>` therefore
// throws on the first render and the whole page shows «This part could not load» — which is what the
// Turnstile slots did on the live shop on 2026-12-03 (`caps.turnstileSiteKey`; security round, DECISIONS
// row 384). Every read of a capability inside the page's markup must go through `caps?.`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('the sign-in page never reads a capability from a possibly-null caps in its markup', () => {
  const src = readFileSync(new URL('../src/pages/Auth.tsx', import.meta.url), 'utf8');
  const offenders = src
    .split('\n')
    .map((line, i) => ({ line, n: i + 1 }))
    // Attribute or child expressions: `={caps.x}` / `{caps.x &&` — the shapes that run during render.
    .filter(({ line }) => /\{\s*caps\.[A-Za-z]/.test(line));
  assert.deepEqual(
    offenders.map(({ n, line }) => `${n}: ${line.trim()}`),
    [],
    'read capabilities with caps?.<field> in JSX: caps is null until the capabilities answer arrives',
  );
  // The Turnstile slots in particular fall back to "no widget" while the answer is pending.
  assert.match(src, /siteKey=\{caps\?\.turnstileSiteKey \?\? ''\}/);
});
