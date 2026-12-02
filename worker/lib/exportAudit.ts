/**
 * EVERY BULK EXPORT LEAVES A LINE IN THE AUDIT TRAIL (security round 2026-12-02, DECISIONS row 384).
 *
 * The finance workbooks and CSVs, the payout and commission statements, the product export with its costs, the import
 * reports and the template data exports carry the shop's books in one download. Until now none of them wrote an
 * `audit_log` row, so «who took the books home, and when» had no answer. This door, mounted on `/api/admin/*` and
 * `/api/finance-earnings/*`, lets the request run and, for a 200 GET that is a file, records `admin.export` with the
 * route PATTERN (never the raw URL) and the report's own filters (an allowlist: the period, the view, the format…).
 * Nothing else: no figure, no row, no file name.
 *
 * WHAT IS A FILE is decided by the shape of the path, not by a list of routes (a list drifts when a router adds an
 * export): the last segment ends in .xlsx/.csv/.zip/.pdf, or is `print` (the printable statements), or a segment named
 * `export` / `*-export` is one of the last two, or `exports/:id/file`. And, whatever the path, an answer that says
 * `Content-Disposition: attachment`. tests/securityWatch.test.ts walks every GET route the mounted routers declare and
 * fails when a download-shaped one is not covered.
 *
 * Off the hot path: admin and staff-statement routes only, a regex test per request, and the write runs after the
 * answer (`waitUntil`). A failed write never changes the answer.
 *
 * The owner's security watch (worker/lib/securityWatch.ts) reads these rows: an export by an account other than the
 * owner's rings the owner's bell.
 */
import type { MiddlewareHandler } from 'hono';
import type { AppContext } from './types';
import { audit } from './audit';
import { routePatternOf } from './securityEvents';

export const EXPORT_AUDIT_ACTION = 'admin.export';

/** The prefixes the door is mounted on (worker/index.ts). */
export const EXPORT_AUDIT_PREFIXES = ['/api/admin/', '/api/finance-earnings/'] as const;

/** The query keys a report is described by. Anything else (a search text, an id list) is not copied. */
const KEPT_QUERY = ['from', 'to', 'view', 'level', 'format', 'lang', 'part', 'state', 'kind', 'scope', 'cash', 'category', 'staff'] as const;

/** Is this path, by its shape, a file download? (Pure; the door adds `Content-Disposition: attachment`.) */
export function isExportPath(path: string): boolean {
  if (!EXPORT_AUDIT_PREFIXES.some((p) => path.startsWith(p))) return false;
  const segs = path.split('/').filter(Boolean);
  const last = segs.at(-1) ?? '';
  if (/\.(xlsx|csv|zip|pdf)$/i.test(last) || last === 'print') return true;
  const i = segs.findIndex((s) => /(^|-)export$/.test(s));
  if (i >= 0 && segs.length - i <= 2) return true;
  return segs.length >= 3 && segs.at(-3) === 'exports' && last === 'file';
}

export function exportDetail(route: string, query: (key: string) => string | undefined): Record<string, unknown> {
  const filters: Record<string, string> = {};
  for (const key of KEPT_QUERY) {
    const v = query(key);
    if (v) filters[key] = String(v).slice(0, 40);
  }
  return { route: route.slice(0, 200), filters };
}

export const exportAuditDoor: MiddlewareHandler<AppContext> = async (c, next) => {
  await next();
  try {
    if (c.req.method !== 'GET' || c.res.status !== 200) return;
    const attachment = /^\s*attachment/i.test(c.res.headers.get('Content-Disposition') ?? '');
    if (!attachment && !isExportPath(c.req.path)) return;
    const user = c.get('user');
    if (!user) return;
    const route = routePatternOf(c);
    const work = audit(c.env.DB, user.id, EXPORT_AUDIT_ACTION, route.slice(0, 200), exportDetail(route, (k) => c.req.query(k)));
    try {
      c.executionCtx.waitUntil(work);
    } catch {
      await work; // no ExecutionContext (a direct call): in line
    }
  } catch {
    /* never in the way */
  }
};
