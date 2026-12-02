/**
 * NO NEW HTML SINK IN THE APP (security round 2026-12-02, sec-inj).
 *
 * The app renders everything a customer, a merchant or Claude writes through
 * React, which escapes it; the CSP (worker/lib/securityPolicy.ts) is the second
 * lock. The places that hand a STRING to the browser's HTML parser bypass the
 * first lock entirely, so each one is listed here with the reason its input is
 * not attacker text, and a new one fails this test until it is reviewed and
 * added — with that reason.
 *
 * Scans src/ (the SPA, storefronts, Print Cloud) and worker/ (which also emits
 * HTML, through the escaping renderers in emailTemplates.ts, receipts.ts,
 * warrantyDoc.ts, financeDocument.ts and socialPreview.ts — none of which use
 * these DOM sinks).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** A string handed to an HTML parser or a code evaluator. */
const SINKS: ReadonlyArray<[string, RegExp]> = [
  ['dangerouslySetInnerHTML', /\bdangerouslySetInnerHTML\b/],
  ['innerHTML =', /\.innerHTML\s*[+]?=(?!=)/],
  ['outerHTML =', /\.outerHTML\s*[+]?=(?!=)/],
  ['insertAdjacentHTML', /\binsertAdjacentHTML\s*\(/],
  ['document.write', /\bdocument\.write(ln)?\s*\(/],
  ['createContextualFragment', /\bcreateContextualFragment\s*\(/],
  ['srcDoc', /\bsrc[dD]oc\s*=/],
  ['eval', /(^|[^.\w$])eval\s*\(/],
  ['new Function', /\bnew\s+Function\s*\(/],
  ['setTimeout(string)', /\bset(Timeout|Interval)\s*\(\s*['"`]/],
];

/**
 * The reviewed sinks: file → sink → why its input is not attacker text.
 * Add a line only with the reason.
 */
const REVIEWED: Record<string, Record<string, string>> = {
  'src/components/auth/AuthBackground.tsx': {
    dangerouslySetInnerHTML: 'constant SVG drawings bundled with `?raw` imports from ./blueprint/*.svg — no runtime input',
  },
  'src/components/GooeyNav.tsx': {
    'innerHTML =': "copies the innerHTML of the nav item React itself rendered (serialisation re-escapes its text) — never a string from data",
  },
};

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name !== 'node_modules') files(full, out);
    } else if (/\.(ts|tsx|mts|js|mjs)$/.test(name) && !name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

/** Comment-only lines and block-comment bodies are prose, not code. */
function codeLines(text: string): string[] {
  let inBlock = false;
  return text.split(/\r?\n/).map((line) => {
    let out = '';
    for (let i = 0; i < line.length; i++) {
      if (inBlock) {
        if (line.startsWith('*/', i)) { inBlock = false; i++; }
        continue;
      }
      if (line.startsWith('/*', i)) { inBlock = true; i++; continue; }
      if (line.startsWith('//', i)) break;
      out += line[i];
    }
    return out;
  });
}

test('every HTML or code-evaluating sink in src/ and worker/ is a reviewed one', () => {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const dir of ['src', 'worker']) {
    for (const file of files(join(ROOT, dir))) {
      const rel = relative(ROOT, file).replace(/\\/g, '/');
      codeLines(readFileSync(file, 'utf8')).forEach((line, i) => {
        for (const [name, re] of SINKS) {
          if (!re.test(line)) continue;
          if (REVIEWED[rel]?.[name]) {
            seen.add(`${rel}|${name}`);
            continue;
          }
          found.push(`${rel}:${i + 1} ${name}: ${line.trim().slice(0, 100)}`);
        }
      });
    }
  }
  assert.deepEqual(found, [], 'render through React (escaped), or review the sink and add it to REVIEWED with the reason');
  // A reviewed sink that is gone should leave the list, so the list stays the truth.
  const stale = Object.entries(REVIEWED).flatMap(([f, sinks]) => Object.keys(sinks).filter((s) => !seen.has(`${f}|${s}`)).map((s) => `${f} ${s}`));
  assert.deepEqual(stale, [], 'remove the REVIEWED entry for a sink that no longer exists');
});

test('the scan recognises each sink it promises to', () => {
  const samples: Record<string, string> = {
    dangerouslySetInnerHTML: '<div dangerouslySetInnerHTML={{ __html: x }} />',
    'innerHTML =': 'el.innerHTML = name;',
    'outerHTML =': 'el.outerHTML = name;',
    insertAdjacentHTML: "el.insertAdjacentHTML('beforeend', x)",
    'document.write': 'document.write(x)',
    createContextualFragment: 'range.createContextualFragment(x)',
    srcDoc: '<iframe srcDoc={x} />',
    eval: 'const v = eval(x);',
    'new Function': 'new Function("return " + x)',
    'setTimeout(string)': "setTimeout('run()', 10)",
  };
  for (const [name, re] of SINKS) assert.ok(re.test(samples[name]), name);
  // …and not the look-alikes that are safe.
  for (const safe of ['el.innerHTML === ""', 'retrieval(x)', 'ctx.evaluate(x)', 'setTimeout(run, 10)', 'el.textContent = x']) {
    assert.ok(!SINKS.some(([, re]) => re.test(safe)), safe);
  }
});
