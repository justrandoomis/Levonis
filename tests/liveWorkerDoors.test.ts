/**
 * THE LIVE WORKERS ANSWER ON THEIR DOMAINS ONLY (security round 2026-12-02,
 * DECISIONS row 384).
 *
 * `levonis-staging` serves levonis-iq.com and every store subdomain;
 * `levonis-studio-staging` serves studio.levonis-iq.com (the "-staging" names
 * are historical — .github/workflows/deploy-staging-code.yml says so in its
 * banner). With `workers_dev` / `preview_urls` left to their defaults, each
 * also answered on a `*.workers.dev` address and on preview URLs: the same
 * database and admin API, outside every zone rule (WAF custom rules, rate
 * limiting, bot settings). Both environments must declare both flags false,
 * and nothing that runs against those two Workers may depend on the
 * workers.dev address. The alternate Workers (`levonis`, `levonis-studio`,
 * workflows 3 and 5) are workers.dev-only by design and are not checked here.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseJsonc } from './lib/wrangler';
import { ROOT } from './fixtures/d1';

type Env = { name?: string; workers_dev?: unknown; preview_urls?: unknown };
type Cfg = Env & { env?: Record<string, Env> };

const LIVE: Array<{ config: string; env: string; name: string }> = [
  { config: 'wrangler.jsonc', env: 'staging', name: 'levonis-staging' },
  { config: 'studio/wrangler.jsonc', env: 'staging', name: 'levonis-studio-staging' },
];

export function liveDoorViolations(cfg: Cfg, envName: string, workerName: string): string[] {
  const block = cfg.env?.[envName];
  if (!block) return [`env.${envName} is missing`];
  const out: string[] = [];
  if (block.name !== workerName) out.push(`env.${envName}.name is ${String(block.name)}, expected ${workerName}`);
  // Declared IN the environment: wrangler's inheritance would otherwise take
  // the top-level value, which belongs to the alternate workers.dev Worker.
  if (block.workers_dev !== false) out.push(`env.${envName}: workers_dev must be false`);
  if (block.preview_urls !== false) out.push(`env.${envName}: preview_urls must be false`);
  return out;
}

test('the rule itself: a missing or true flag is a violation', () => {
  assert.deepEqual(liveDoorViolations({ env: { staging: { name: 'w', workers_dev: false, preview_urls: false } } }, 'staging', 'w'), []);
  const open = liveDoorViolations({ workers_dev: false, preview_urls: false, env: { staging: { name: 'w' } } }, 'staging', 'w');
  assert.ok(open.some((v) => /workers_dev must be false/.test(v)), 'inherited top-level value does not count');
  assert.ok(open.some((v) => /preview_urls must be false/.test(v)));
  assert.ok(liveDoorViolations({ env: { staging: { name: 'w', workers_dev: true, preview_urls: false } } }, 'staging', 'w').length === 1);
});

for (const live of LIVE) {
  test(`${live.name} (${live.config} env.${live.env}) has no workers.dev address and no preview URLs`, () => {
    const cfg = parseJsonc(readFileSync(join(ROOT, live.config), 'utf8')) as Cfg;
    assert.deepEqual(liveDoorViolations(cfg, live.env, live.name), []);
  });
}

test('no workflow or script reaches the live Workers through workers.dev', () => {
  const dirs = ['.github/workflows', 'scripts', 'studio/scripts'];
  const hits: string[] = [];
  for (const dir of dirs) {
    let names: string[] = [];
    try {
      names = readdirSync(join(ROOT, dir));
    } catch {
      continue;
    }
    for (const n of names) {
      if (!/\.(ya?ml|mjs|js|ts|sh)$/.test(n)) continue;
      const lines = readFileSync(join(ROOT, dir, n), 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (/^\s*#/.test(line)) return;
        if (/levonis-(?:studio-)?staging\.[a-z0-9-]+\.workers\.dev/i.test(line)) hits.push(`${dir}/${n}:${i + 1}`);
      });
    }
  }
  // audit-studio.yml's corroboration step curls both studio addresses with
  // continue-on-error and only prints the answer; a 404 there is the expected
  // reading now. Everything else must use the custom domains.
  const allowed = new Set(['.github/workflows/audit-studio.yml']);
  assert.deepEqual(
    hits.filter((h) => !allowed.has(h.replace(/:\d+$/, ''))),
    []
  );
});
