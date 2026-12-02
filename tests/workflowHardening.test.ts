/**
 * THE WORKFLOWS OF A PUBLIC REPOSITORY (security round 2026-12-02, DECISIONS row 384).
 *
 * The repository is public: every run log, step summary and artifact can be read by anyone signed in to GitHub. So:
 *
 *  1. Every workflow states its token's permissions (top level, or on every job). Without it the token gets the
 *     repository's default, which a settings change can widen to write-all without any file changing.
 *  2. No workflow uploads a database dump as it is: a `.sql` file never goes into upload-artifact (the pre-wipe export
 *     of workflow 17 is uploaded encrypted, `.sql.enc`).
 *  3. Nothing a stranger can write reaches a shell as script: no `pull_request_target` / `workflow_run`, and no
 *     comment, issue, review, pull-request title/body or branch name is interpolated (`${{ … }}`) into a `run:` block.
 *  4. Workflow 17 (wipe) prints no admin email in full and refuses to wipe without a restore point; workflow 2
 *     (rebuild live with test data) needs a typed confirmation and the default branch.
 *  5. The diagnose workflows print no product cost, no full user id, and validate what they paste into SQL.
 *
 * Run: node --import tsx --test tests/workflowHardening.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './fixtures/d1';

const dir = join(ROOT, '.github/workflows');
const workflows = readdirSync(dir)
  .filter((f) => /\.ya?ml$/.test(f))
  .map((f) => ({ f, text: readFileSync(join(dir, f), 'utf8') }));
const read = (f: string) => workflows.find((w) => w.f === f)!.text;
/** Comment lines out: a comment may quote what the code must not do. */
const active = (text: string) =>
  text
    .split('\n')
    .filter((l) => !/^\s*#/.test(l))
    .join('\n');

/** The job bodies, keyed by job id (job keys have exactly two spaces of indent). */
function jobs(text: string): Map<string, string> {
  const body = active(text).split(/^jobs:\s*$/m)[1] ?? '';
  const starts = [...body.matchAll(/^ {2}([A-Za-z][A-Za-z0-9_-]*):[ \t]*$/gm)];
  const out = new Map<string, string>();
  starts.forEach((m, i) => out.set(m[1]!, body.slice(m.index! + m[0].length, starts[i + 1]?.index)));
  return out;
}

/** The text of every `run:` (inline or literal block). */
function runBlocks(text: string): string[] {
  const lines = active(text).split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)(?:-\s+)?run:\s*(.*)$/.exec(lines[i]!);
    if (!m) continue;
    const indent = m[1]!.length + (lines[i]!.trimStart().startsWith('-') ? 2 : 0);
    if (m[2] && !/^[|>][-+]?\s*$/.test(m[2])) {
      out.push(m[2]);
      continue;
    }
    const block: string[] = [];
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j]!;
      if (l.trim() && l.length - l.trimStart().length <= indent) break;
      block.push(l);
    }
    out.push(block.join('\n'));
  }
  return out;
}

test('every workflow states its token permissions (top level, or on every job)', () => {
  assert.ok(workflows.length > 40);
  const missing: string[] = [];
  for (const { f, text } of workflows) {
    if (/^permissions:/m.test(active(text))) continue;
    for (const [id, body] of jobs(text)) {
      if (!/^ {4}permissions:/m.test(body)) missing.push(`${f}#${id}`);
    }
  }
  assert.deepEqual(missing, [], 'jobs that run with the repository default token');
});

test('no workflow is triggered with a privileged token on untrusted code (pull_request_target / workflow_run)', () => {
  for (const { f, text } of workflows) {
    assert.doesNotMatch(active(text), /^\s*(pull_request_target|workflow_run)\s*:/m, f);
  }
});

test('no stranger-written text is interpolated into a shell script', () => {
  const untrusted =
    /\$\{\{\s*github\.(event\.(comment|issue|review|pull_request|head_commit|commits|discussion|pages)\b|head_ref\b)/;
  for (const { f, text } of workflows) {
    for (const block of runBlocks(text)) assert.doesNotMatch(block, untrusted, `${f}: ${block.slice(0, 120)}`);
  }
});

test('a fork-reachable workflow (pull_request) holds no secret', () => {
  for (const { f, text } of workflows) {
    const on = active(text).split(/^jobs:/m)[0]!;
    if (!/^\s{2}pull_request\s*:/m.test(on) && !/^on:\s*\[?[^\n]*pull_request/m.test(on)) continue;
    assert.doesNotMatch(active(text), /secrets\./, `${f} runs for forks and must not read a secret`);
  }
});

test('no database dump is uploaded as it is (artifacts of a public repository are public)', () => {
  for (const { f, text } of workflows) {
    const t = active(text);
    for (const m of t.matchAll(/uses:\s*actions\/upload-artifact@[^\n]*\n((?:\s{8,}[^\n]*\n)+)/g)) {
      const pathLine = /path:\s*([^\n]+)/.exec(m[1]!)?.[1] ?? '';
      assert.doesNotMatch(pathLine, /\.(sql|sqlite|db|dump)\s*$/i, `${f} uploads ${pathLine.trim()}`);
    }
  }
});

test('workflow 17: masked admin list, keep-list as data, sealed export, no wipe without a restore point', () => {
  const t = active(read('wipe-live-content.yml'));
  // The LIST answer prints masked values only.
  assert.doesNotMatch(t, /console\.log\([^)]*r\.email/);
  assert.match(t, /masked: this log is public/);
  // The keep-list and the mode reach the shell as env vars.
  for (const block of runBlocks(t)) assert.doesNotMatch(block, /\$\{\{\s*github\.event\.inputs\./, block.slice(0, 100));
  assert.doesNotMatch(t, /is not a live admin account[^\n]*'\$e'/);
  // The export leaves the runner encrypted, and WIPE refuses without the passphrase.
  assert.match(t, /openssl enc -aes-256-cbc -pbkdf2/);
  assert.match(t, /path: \/tmp\/sealed\/pre-wipe-export\.sql\.enc/);
  assert.match(t, /BACKUP_ARTIFACT_PASSPHRASE\}" -ge 24/);
  // No bookmark, no wipe.
  assert.match(t, /refusing to wipe/);
  assert.doesNotMatch(t, /bookmark=\$\{BM:-see-log\}/);
});

test('workflow 2 (rebuild live with test data) needs the typed confirmation, on the default branch', () => {
  const t = active(read('deploy-staging.yml'));
  assert.match(t, /confirm:\n\s+description: 'Type REBUILD-LIVE-WITH-TEST-DATA/);
  const steps = t.split(/^\s+- (?:name|uses):/m);
  const first = steps.findIndex((s) => /REBUILD-LIVE-WITH-TEST-DATA" \]/.test(s));
  const checkout = steps.findIndex((s) => /actions\/checkout/.test(s));
  assert.ok(first > 0 && first < checkout, 'the confirmation is the first step, before any code or secret is used');
  assert.match(t, /\[ "\$REF" = "refs\/heads\/\$DEFAULT_BRANCH" \]/);
});

test('workflow 7 keeps its confirmation, now read from env, and its deploy job token is read-only', () => {
  const t = active(read('deploy-staging-code.yml'));
  const deploy = jobs(t).get('deploy')!;
  assert.match(deploy, /^ {4}permissions:\n {6}contents: read/m);
  assert.match(deploy, /\[ "\$EVENT_NAME" = "push" \]/);
  assert.match(deploy, /\[ "\$CONFIRM" = "DEPLOY-CODE" \]/);
  assert.match(deploy, /CONFIRM: \$\{\{ github\.event\.inputs\.confirm \}\}/);
});

test('diagnose workflows: no product cost, no full user id, validated SQL inputs', () => {
  const live = active(read('diagnose-live.yml'));
  for (const block of runBlocks(live)) {
    for (const sel of block.matchAll(/SELECT([\s\S]*?)FROM/g)) assert.doesNotMatch(sel[1]!, /product_cost_iqd|cost_iqd/, sel[0]);
  }
  const free = active(read('diagnose-free-delivery.yml'));
  for (const sel of free.matchAll(/SELECT([\s\S]*?)FROM/g)) assert.doesNotMatch(sel[1]!, /(^|[\s,])(\w+\.)?user_id\s*,/, sel[0]);
  assert.match(free, /\[\[ "\$ORDER_ID" =~ \^\[A-Za-z0-9_-\]\{1,64\}\$ \]\]/);
  assert.match(free, /\[\[ "\$DAYS" =~ \^\[0-9\]\{1,4\}\$ \]\]/);
  const wallet = active(read('diagnose-wallet-dinars.yml'));
  assert.match(wallet, /substr\(t\.created_by, -6\) AS created_by/);
});
