/**
 * A SPEED ALARM FOR THE MONEY PAGES (money-fix F3 «a speed alarm and lighter pages», DECISIONS row 400; finding G67).
 *
 * Every finance request runs on the D1 meter (worker/lib/financeMeter.ts) and leaves one line in Workers Logs: its
 * statements, sequential waits, rows read and time. This file is the alarm's CI half:
 *
 *   1. every route of every finance router is metered — each one, called through the real Worker (worker/index.ts),
 *      leaves its line, under its own route pattern; and every finance mount of worker/index.ts is a metered prefix;
 *   2. every GET route, run on the fixed money world (tests/fixtures/financeParityWorld.ts) on a cold isolate, stays
 *      within its row of tests/fixtures/financeRouteBudgets.ts (statements and waves), and every GET route has a row;
 *   3. the alarm rings: the summary with ONE extra sequential read before it is over its budget;
 *   4. the meter itself counts as the tests' wave adapter measures (tests/fixtures/wavesD1.ts), lets every answer and
 *      error through untouched, and outside a metered request counts nothing.
 *
 * Refresh the table: CEILINGS_WRITE=1 node --import tsx --test tests/financeRouteCeilings.test.ts
 */
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Hono, MiddlewareHandler } from 'hono';
import { freshDb, asD1, stubApp, ctx, APEX, type Mount } from './fixtures/app';
import { ROOT, newSqlite } from './fixtures/d1';
import { wavesD1 } from './fixtures/wavesD1';
import { build, pinned, OWNER, CONTRACT_A } from './fixtures/financeParityWorld';
import { FINANCE_ROUTE_BUDGETS } from './fixtures/financeRouteBudgets';
import { FINANCE_METER_PREFIXES, financeMeterDoor, metered, meteredD1, type D1Bill } from '../worker/lib/financeMeter';
import { adminFinanceRoutes } from '../worker/routes/adminFinance';
import { adminFinanceReportRoutes } from '../worker/routes/adminFinanceReport';
import { adminFinanceOperationsRoutes } from '../worker/routes/adminFinanceOperations';
import { adminFinanceWorkspaceRoutes } from '../worker/routes/adminFinanceWorkspace';
import { adminFinanceCorrectionsRoutes } from '../worker/routes/adminFinanceCorrections';
import { adminFinancePeopleRoutes } from '../worker/routes/adminFinancePeople';
import { adminInvestmentFinanceRoutes } from '../worker/routes/adminInvestmentFinance';
import type { AppContext } from '../worker/lib/types';
import worker from '../worker/index';

/** The finance routers by their mount in worker/index.ts, in its order (the shorter /api/admin/finance before /report). */
const ROUTERS: Array<[prefix: string, name: string, router: Hono<AppContext>]> = [
  ['/api/admin/finance-operations', 'adminFinanceOperationsRoutes', adminFinanceOperationsRoutes],
  ['/api/admin/finance-workspace', 'adminFinanceWorkspaceRoutes', adminFinanceWorkspaceRoutes],
  ['/api/admin/finance-corrections', 'adminFinanceCorrectionsRoutes', adminFinanceCorrectionsRoutes],
  ['/api/admin/finance-people', 'adminFinancePeopleRoutes', adminFinancePeopleRoutes],
  ['/api/admin/investment-finance', 'adminInvestmentFinanceRoutes', adminInvestmentFinanceRoutes],
  ['/api/admin/finance', 'adminFinanceRoutes', adminFinanceRoutes],
  ['/api/admin/finance/report', 'adminFinanceReportRoutes', adminFinanceReportRoutes],
];
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

/** Every handler route of the finance routers: method and full pattern. */
function financeRoutes(): Array<{ method: string; pattern: string }> {
  const seen = new Set<string>(), out: Array<{ method: string; pattern: string }> = [];
  for (const [prefix, , router] of ROUTERS) {
    for (const r of router.routes) {
      if (!METHODS.has(r.method) || r.path.includes('*')) continue;
      const pattern = `${prefix}${r.path === '/' ? '' : r.path}`, key = `${r.method} ${pattern}`;
      if (!seen.has(key)) { seen.add(key); out.push({ method: r.method, pattern }); }
    }
  }
  return out;
}

/** The world's ids for each path parameter, so a GET reads something real. */
const PARAMS: Record<string, string> = {
  '/api/admin/finance-workspace/orders/:id': 'x1',
  '/api/admin/finance-operations/orders/:id/profit': 'x1',
  '/api/admin/investment-finance/orders/:id': 'x1',
  '/api/admin/investment-finance/contracts/:id': CONTRACT_A,
  '/api/admin/investment-finance/lots/:id': 'lot-x2d',
  '/api/admin/finance-people/accounts/:id/earnings': 'inv_a',
  '/api/admin/finance-workspace/statements/staff-payments/:id/export.xlsx': 'pay-a1',
  '/api/admin/finance-workspace/statements/staff-payments/:id/print': 'pay-a1',
};
const RANGE_QUERY = 'from=2026-10-01&to=2026-11-25';
const pathOf = (pattern: string) => {
  const filled = pattern.replace(/:[a-z_]+/gi, () => PARAMS[pattern] ?? 'staff_sajjad');
  return `${filled}${filled.includes('?') ? '&' : '?'}${RANGE_QUERY}`;
};

/** Mounts the meter door and the routers at their real prefixes, as worker/index.ts does; `before` runs inside the meter. */
const mountAll = (before?: MiddlewareHandler<AppContext>): Mount => (a) => {
  for (const prefix of FINANCE_METER_PREFIXES) a.use(`${prefix}/*`, financeMeterDoor);
  if (before) a.use('/api/admin/*', before);
  for (const [prefix, , router] of ROUTERS) a.route(prefix, router);
};

/** The meter's lines written while `fn` runs. */
async function lines<T>(fn: () => Promise<T>): Promise<{ result: T; logged: Array<Record<string, unknown>> }> {
  const logged: Array<Record<string, unknown>> = [];
  const original = console.log;
  const spy = mock.method(console, 'log', (...args: unknown[]) => {
    const first = args[0];
    if (typeof first === 'string' && first.startsWith('{"evt":"finance_d1"')) logged.push(JSON.parse(first) as Record<string, unknown>);
    else original(...args);
  });
  try { return { result: await fn(), logged }; } finally { spy.mock.restore(); }
}

type Measured = { status: number; statements: number; waves: number; adapterWaves: number; line: Record<string, unknown> };
/** One GET on a cold isolate (a fresh binding: nothing remembered) through the meter door. */
async function measure(raw: DatabaseSync, method: string, pattern: string, before?: MiddlewareHandler<AppContext>): Promise<Measured> {
  const { waves, db } = wavesD1(raw), app = stubApp(db, OWNER, mountAll(before));
  const { result: res, logged } = await lines(async () => app.request(pathOf(pattern), { method, headers: { 'CF-Connecting-IP': '1.2.3.4' } }, undefined, ctx));
  await res.arrayBuffer();
  assert.equal(logged.length, 1, `${method} ${pattern}: one meter line (${logged.length})`);
  const line = logged[0];
  return { status: res.status, statements: Number(line.statements), waves: Number(line.waves), adapterWaves: waves.counts.waves, line };
}

/** What is over budget for one route, in words (empty: within). */
function breaches(key: string, got: { statements: number; waves: number }): string[] {
  const budget = FINANCE_ROUTE_BUDGETS[key];
  if (!budget) return [`${key}: no budget row in tests/fixtures/financeRouteBudgets.ts`];
  const out: string[] = [];
  if (got.statements > budget.statements) out.push(`${key}: ${got.statements} D1 statements, the budget is ${budget.statements}`);
  if (got.waves > budget.waves) out.push(`${key}: ${got.waves} sequential D1 waits, the budget is ${budget.waves}`);
  return out;
}

test('every finance mount of the Worker is a metered prefix, and every finance router is listed here', () => {
  const index = readFileSync(join(ROOT, 'worker', 'index.ts'), 'utf8');
  const mounts = [...index.matchAll(/app\.route\('(\/api\/admin\/(?:finance|investment-finance)[^']*)',\s*(\w+)\)/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(mounts, ROUTERS.map(([prefix, name]) => [prefix, name]), 'the finance mounts of worker/index.ts, in order');
  for (const [prefix] of mounts) {
    assert.ok(FINANCE_METER_PREFIXES.some((p) => prefix === p || prefix.startsWith(`${p}/`)), `${prefix} is metered`);
  }
  // The door is mounted before every router (Hono runs middleware in registration order).
  const door = index.indexOf('app.use(`${prefix}/*`, financeMeterDoor)');
  assert.ok(door > 0, 'worker/index.ts mounts the meter door');
  for (const [prefix] of mounts) assert.ok(door < index.indexOf(`app.route('${prefix}'`), `the door comes before ${prefix}`);
});

test('every finance route, called through the real Worker, leaves exactly one meter line under its own pattern', async () => {
  const env = {
    DB: asD1(freshDb()),
    STORE_ROOT_DOMAIN: APEX,
    APP_ORIGIN: `https://${APEX}`,
    EXTRA_ALLOWED_ORIGINS: '',
    ASSETS: { fetch: async () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } }) },
  };
  const routes = financeRoutes();
  assert.ok(routes.length > 80, `the finance routers' routes are all found (${routes.length})`);
  const unmetered: string[] = [];
  for (const { method, pattern } of routes) {
    const path = pattern.replace(/:[a-z_]+/gi, 'x');
    const { logged } = await lines(async () => {
      const res = await worker.fetch(new Request(`https://${APEX}${path}`, {
        method,
        headers: { Host: APEX, Origin: `https://${APEX}`, 'CF-Connecting-IP': '9.9.9.9', 'content-type': 'application/json' },
        body: method === 'GET' ? undefined : '{}',
      }), env as never, ctx);
      await res.arrayBuffer();
      return res;
    });
    if (logged.length !== 1 || logged[0].route !== pattern || logged[0].method !== method) unmetered.push(`${method} ${pattern} → ${JSON.stringify(logged.map((l) => [l.method, l.route]))}`);
  }
  assert.deepEqual(unmetered, [], 'every finance route is metered once, under its own pattern');
});

test('every finance GET stays within its D1 budget on the money world (statements and sequential waits)', async () => {
  const gets = financeRoutes().filter((r) => r.method === 'GET');
  const measured: Record<string, Measured> = {};
  await pinned(async () => {
    const raw = await build();
    for (const { pattern } of gets) measured[`GET ${pattern}`] = await measure(raw, 'GET', pattern);
  });
  if (process.env.CEILINGS_WRITE === '1') {
    const rows = Object.entries(measured).map(([key, m]) => `  '${key}': { statements: ${m.statements}, waves: ${m.waves} }, // ${m.status}`);
    console.log(`\n${rows.join('\n')}\n`);
    return;
  }
  // The meter's waves are the wave adapter's: the line in Workers Logs counts what CI measures.
  for (const [key, m] of Object.entries(measured)) assert.equal(m.waves, m.adapterWaves, `${key}: the meter counts the waits the adapter measured`);
  // Each route reads the world (a 5xx would measure a crash, not a cost).
  for (const [key, m] of Object.entries(measured)) assert.ok(m.status < 500, `${key} answered ${m.status}`);
  assert.deepEqual(Object.entries(measured).flatMap(([key, m]) => breaches(key, m)), [], 'every finance GET within its budget');
  // No stale row: every budget names a GET route that exists.
  assert.deepEqual(Object.keys(FINANCE_ROUTE_BUDGETS).filter((key) => !(key in measured)), [], 'every budget row is a route');
});

test('the alarm rings: one extra sequential read before the summary puts it over its budget', async () => {
  const key = 'GET /api/admin/finance-workspace/summary';
  await pinned(async () => {
    const raw = await build();
    const plain = await measure(raw, 'GET', '/api/admin/finance-workspace/summary');
    assert.deepEqual(breaches(key, plain), [], 'as built, the summary is within its budget');
    const slower = await measure(raw, 'GET', '/api/admin/finance-workspace/summary', async (c, next) => {
      await c.env.DB.prepare('SELECT 1').first();
      await next();
    });
    assert.equal(slower.waves, plain.waves + 1, 'one more sequential wait');
    assert.match(breaches(key, slower).join('\n'), /sequential D1 waits/, 'and the ceiling names it');
  });
});

test('the meter counts statements, trips, waves and rows, passes every answer and error through, and counts nothing outside a request', async () => {
  const raw = newSqlite();
  raw.exec("CREATE TABLE t(id INTEGER PRIMARY KEY, v TEXT); INSERT INTO t(v) VALUES ('a'),('b'),('c')");
  const base = asD1(raw), db = meteredD1(base);
  assert.equal(meteredD1(base), db, 'one view per binding: memos keyed by the binding stay warm across requests');
  assert.equal(meteredD1(db), db, 'a view of a view is the view');
  const { result, bill } = await metered(async () => {
    const one = await db.prepare('SELECT v FROM t WHERE id=?').bind(1).first<{ v: string }>();
    const [all, batch] = await Promise.all([
      db.prepare('SELECT v FROM t ORDER BY id').all<{ v: string }>(),
      db.batch([db.prepare('SELECT v FROM t WHERE id=1'), db.prepare('SELECT v FROM t WHERE id=2')]),
    ]);
    return { one, all: all.results, batch: batch.length };
  });
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { one: { v: 'a' }, all: [{ v: 'a' }, { v: 'b' }, { v: 'c' }], batch: 2 });
  assert.equal(bill.statements, 4, 'first + all + a batch of two');
  assert.equal(bill.trips, 3);
  assert.equal(bill.waves, 2, 'the first read, then the read beside the batch');
  const outside = await db.prepare('SELECT COUNT(*) n FROM t').first<{ n: number }>();
  assert.equal(outside?.n, 3, 'outside a metered request the view answers as the binding');
  const again = await metered(async () => undefined);
  assert.deepEqual(again.bill, { statements: 0, trips: 0, waves: 0, rows_read: 0, rows_read_known: 0, d1_ms: 0, d1_region: null } satisfies D1Bill, 'a new request starts at zero');
});

test('rows read and the D1 region come from the answers\' meta, and the line says where the Worker ran', async () => {
  // A binding whose answers carry D1's meta, as the live one does.
  const fake = {
    prepare: () => {
      const stmt = { bind: () => stmt, all: async () => ({ results: [{ x: 1 }], success: true, meta: { rows_read: 40, served_by_region: 'WNAM' } }), first: async () => ({ x: 1 }) };
      return stmt;
    },
    batch: async (s: unknown[]) => {
      if (s.length > 2) throw new Error('D1_ERROR: too many');
      return s.map(() => ({ results: [], success: true, meta: { rows_read: 7 } }));
    },
  } as unknown as D1Database;
  const db = meteredD1(fake);
  const { bill } = await metered(async () => {
    await db.prepare('SELECT 1').all();
    await db.prepare('SELECT 1').first();
    await db.batch([db.prepare('SELECT 1'), db.prepare('SELECT 2')]);
    await assert.rejects(db.batch([db.prepare('SELECT 1'), db.prepare('SELECT 2'), db.prepare('SELECT 3')]), /D1_ERROR: too many/, 'an error comes back as it came');
  });
  assert.equal(bill.rows_read, 54);
  assert.equal(bill.rows_read_known, 3, '`first` carries no meta, a failed batch none: the `all` and the batch\'s two are summed');
  assert.deepEqual([bill.statements, bill.trips, bill.waves], [7, 4, 4], 'the failed batch is still counted: D1 was asked');
  assert.equal(bill.d1_region, 'WNAM');
  // Through the door: the line carries the colo and the cf-placement header when the platform adds them.
  const app = stubApp(fake, OWNER, (a) => { a.use('/api/admin/finance-workspace/*', financeMeterDoor); a.get('/api/admin/finance-workspace/ping', async (c) => c.json({ n: (await c.env.DB.prepare('SELECT 1').all()).results.length })); });
  const { result: res, logged } = await lines(async () => app.request('/api/admin/finance-workspace/ping', { headers: { 'cf-placement': 'remote-SJC', 'CF-Connecting-IP': '1.2.3.4' } }, undefined, ctx));
  assert.deepEqual(await res.json(), { n: 1 }, 'the answer is untouched');
  assert.match(res.headers.get('Server-Timing') ?? '', /^d1;desc="waves=1 statements=1";dur=\d+$/);
  assert.equal(logged.length, 1);
  assert.deepEqual({ ...logged[0], ms: 0, d1_ms: 0 }, { evt: 'finance_d1', method: 'GET', route: '/api/admin/finance-workspace/ping', status: 200, ms: 0, statements: 1, trips: 1, waves: 1, rows_read: 40, rows_read_known: 1, d1_ms: 0, d1_region: 'WNAM', colo: null, cf_placement: 'remote-SJC' });
});
