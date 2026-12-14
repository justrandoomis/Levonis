/**
 * WHAT EACH FINANCE REQUEST COSTS THE DATABASE (money-fix F3 «a speed alarm», DECISIONS row 400; findings G67, G73).
 *
 * Every request under `/api/admin/finance*` and `/api/admin/investment-finance` (FINANCE_METER_PREFIXES, mounted in
 * worker/index.ts before the routers) runs on a METERED VIEW of its D1 binding and leaves ONE structured line in Workers
 * Logs when it is answered:
 *
 *   {"evt":"finance_d1","method":"GET","route":"/api/admin/finance-workspace/summary","status":200,"ms":812,
 *    "d1_ms":640,"statements":31,"trips":9,"waves":5,"rows_read":48210,"rows_read_known":24,
 *    "d1_region":"WNAM","colo":"SOF","cf_placement":"remote-SJC"}
 *
 *   - `statements`: what D1 bills and limits per invocation (a batch counts each of its statements, as
 *     worker/lib/invocationCounter.ts and d1Count.ts count them);
 *   - `trips`: calls that crossed to the database (a batch is one);
 *   - `waves`: the calls that STARTED while none of this request's calls was in flight — the sequential waits the
 *     owner actually sits through (reads sent with `Promise.all` are one wave). The same rule as the tests' adapter
 *     (tests/fixtures/d1RoundTrips.ts), so CI's ceilings (tests/financeRouteCeilings.test.ts) and this line agree;
 *   - `rows_read`: D1's own `meta.rows_read`, summed over the answers that carry it (`all`, `run`, each statement of a
 *     `batch`); `first` and `raw` answers carry none, so `rows_read_known` says how many statements were summed;
 *   - `ms`: the request from the door to its answer; `d1_ms`: the part of it with a D1 call in flight;
 *   - `d1_region` (`meta.served_by_region` of the first answer that names it), `colo` and `cf_placement` (the header,
 *     when the platform adds it to the request): where the Worker ran against where D1 answered — the evidence the
 *     Smart Placement question (wrangler.jsonc, DECISIONS row 371) waits on. Nothing here moves a finance route to
 *     another Worker: that would change the one-Worker deploy (DECISIONS row 184) and needs the owner.
 *
 * The answer also carries `Server-Timing: d1;desc="waves=… statements=…";dur=…`, so the owner's browser shows the same
 * figures for each call. Nothing else in a response changes.
 *
 * ONE VIEW PER BINDING. The view is made once per D1 binding and isolate and reused by every finance request, because
 * the finance code remembers things per binding object (worker/lib/installedOnce.ts and its kind, DECISIONS row 397): a
 * fresh view per request would make every request a cold isolate again. Which request a call belongs to is read from a
 * request-scoped store (`AsyncLocalStorage`, `nodejs_compat`); a call made outside one (an after-answer task) passes
 * through uncounted. The view is registered as a view of its binding (d1Count.ts `registerD1View`), so the event bus
 * treats it as the binding itself (DECISIONS row 212). The meter only counts: every statement reaches the binding as
 * sent, every answer and every error comes back as it came, and a fault of the meter's own never reaches the request.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Context, MiddlewareHandler } from 'hono';
import type { AppContext } from './types';
import { registerD1View } from './d1Count';
import { routePatternOf } from './securityEvents';

/** The finance prefixes metered, each mounted as `${prefix}/*` before its routers (worker/index.ts). */
export const FINANCE_METER_PREFIXES = [
  '/api/admin/finance',
  '/api/admin/finance-workspace',
  // The corrections desk's proposing door for financial admins (money-fix F5, DECISIONS row 402).
  '/api/admin/finance-corrections',
  '/api/admin/finance-people',
  '/api/admin/finance-operations',
  '/api/admin/investment-finance',
] as const;

/** One request's D1 bill so far. */
export interface D1Bill {
  statements: number;
  trips: number;
  waves: number;
  rows_read: number;
  rows_read_known: number;
  d1_ms: number;
  d1_region: string | null;
}

interface Meter extends D1Bill {
  inflight: number;
  /** When the current stretch of in-flight calls began (ms). */
  busySince: number;
}

const current = new AsyncLocalStorage<Meter>();
const VIEWS = new WeakMap<object, D1Database>();
/** A statement of a view → the binding's own statement (what `batch` must be handed). */
const INNER = new WeakMap<object, D1PreparedStatement>();
const EXECUTES = new Set<PropertyKey>(['first', 'all', 'run', 'raw']);

const newMeter = (): Meter => ({ statements: 0, trips: 0, waves: 0, rows_read: 0, rows_read_known: 0, d1_ms: 0, d1_region: null, inflight: 0, busySince: 0 });

/** Reads `meta.rows_read` and `meta.served_by_region` from one answer, when it carries them. */
function note(meter: Meter, result: unknown): void {
  const meta = (result as { meta?: { rows_read?: unknown; served_by_region?: unknown } } | null | undefined)?.meta;
  if (!meta) return;
  if (typeof meta.rows_read === 'number' && Number.isFinite(meta.rows_read)) {
    meter.rows_read += meta.rows_read;
    meter.rows_read_known += 1;
  }
  if (meter.d1_region === null && typeof meta.served_by_region === 'string') meter.d1_region = meta.served_by_region.slice(0, 40);
}

/** Runs one call to the database on the request's meter (if any): counted, timed, its answer read for its meta. */
function track<T>(statements: number, call: () => Promise<T>, read: (meter: Meter, result: T) => void): Promise<T> {
  const meter = current.getStore();
  if (!meter) return call();
  let started = false;
  try {
    meter.trips += 1;
    meter.statements += statements;
    if (meter.inflight === 0) {
      meter.waves += 1;
      meter.busySince = Date.now();
    }
    meter.inflight += 1;
    started = true;
  } catch {
    /* the meter never stands in the way */
  }
  const settle = () => {
    if (!started) return;
    started = false;
    try {
      meter.inflight -= 1;
      if (meter.inflight === 0) meter.d1_ms += Date.now() - meter.busySince;
    } catch {
      /* the meter never stands in the way */
    }
  };
  let pending: Promise<T>;
  try {
    pending = call();
  } catch (error) {
    settle();
    throw error;
  }
  return Promise.resolve(pending).then(
    (result) => {
      settle();
      try {
        read(meter, result);
      } catch {
        /* the meter never stands in the way */
      }
      return result;
    },
    (error: unknown) => {
      settle();
      throw error;
    },
  );
}

function statementView(inner: D1PreparedStatement): D1PreparedStatement {
  const view = new Proxy(inner, {
    get(target, prop) {
      if (prop === 'bind') return (...values: unknown[]) => statementView(target.bind(...values));
      const value = Reflect.get(target, prop, target) as unknown;
      if (typeof value !== 'function') return value;
      if (EXECUTES.has(prop)) {
        return (...args: unknown[]) =>
          track(1, () => (value as (...a: unknown[]) => Promise<unknown>).apply(target, args), prop === 'all' || prop === 'run' ? note : () => undefined);
      }
      return (value as (...a: unknown[]) => unknown).bind(target);
    },
  });
  INNER.set(view as unknown as object, inner);
  return view;
}

const unwrap = (s: D1PreparedStatement): D1PreparedStatement => INNER.get(s as unknown as object) ?? s;

/**
 * The metered view of `db`: one per binding object per isolate. Outside a metered request it behaves exactly as `db`;
 * inside one, every call is counted on that request's bill.
 */
export function meteredD1(db: D1Database): D1Database {
  const known = VIEWS.get(db as unknown as object);
  if (known) return known;
  const view = new Proxy(db, {
    get(target, prop) {
      if (prop === 'prepare') return (sql: string) => statementView(target.prepare(sql));
      if (prop === 'batch') {
        return (statements: D1PreparedStatement[]) =>
          track(statements.length, () => target.batch(statements.map(unwrap)), (meter, results) => {
            for (const result of results ?? []) note(meter, result);
          });
      }
      if (prop === 'exec') {
        return (sql: string) => track(Math.max(1, sql.split(';').filter((part) => part.trim() !== '').length), () => target.exec(sql), () => undefined);
      }
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
  VIEWS.set(db as unknown as object, view);
  VIEWS.set(view as unknown as object, view);
  registerD1View(view, db);
  return view;
}

/** Runs `work` as one metered request and returns its bill beside its result (the door below; the tests). */
export async function metered<T>(work: () => Promise<T>): Promise<{ result: T; bill: D1Bill }> {
  const meter = newMeter();
  const result = await current.run(meter, work);
  return { result, bill: billOf(meter) };
}

const billOf = (m: Meter): D1Bill => ({ statements: m.statements, trips: m.trips, waves: m.waves, rows_read: m.rows_read, rows_read_known: m.rows_read_known, d1_ms: m.d1_ms, d1_region: m.d1_region });

/** The line the door writes for one request (pure: tests read it). */
export function financeMeterLine(c: Context<AppContext>, bill: D1Bill, ms: number): Record<string, unknown> {
  const cf = (c.req.raw as Request & { cf?: { colo?: unknown } }).cf;
  return {
    evt: 'finance_d1',
    method: c.req.method,
    route: routePatternOf(c),
    status: c.res?.status ?? null,
    ms,
    ...bill,
    colo: typeof cf?.colo === 'string' ? cf.colo : null,
    cf_placement: c.req.header('cf-placement') ?? null,
  };
}

/** A request already metered (a prefix mounted twice would otherwise meter it twice). */
const METERED = new WeakSet<Request>();

/**
 * The door: the request's handlers see the metered view as `c.env.DB`, and its line is logged when it is answered.
 * The environment object is a copy for this request (as worker/lib/catalogImport/auth.ts does), restored afterwards,
 * so the doors that run after the answer (the audit and security logs) write through the binding as before.
 */
export const financeMeterDoor: MiddlewareHandler<AppContext> = async (c, next) => {
  const env = c.env;
  if (!env?.DB || METERED.has(c.req.raw)) return next();
  METERED.add(c.req.raw);
  const started = Date.now();
  c.env = { ...env, DB: meteredD1(env.DB) };
  let outcome: { bill: D1Bill };
  try {
    outcome = await metered(() => next());
  } finally {
    c.env = env;
  }
  try {
    const bill = outcome.bill;
    const ms = Date.now() - started;
    console.log(JSON.stringify(financeMeterLine(c, bill, ms)));
    c.res.headers.append('Server-Timing', `d1;desc="waves=${bill.waves} statements=${bill.statements}";dur=${bill.d1_ms}`);
  } catch {
    /* an immutable response, or no response: the line is what matters, and it was written first */
  }
};
