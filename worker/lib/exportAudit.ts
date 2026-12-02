/**
 * EVERY BULK EXPORT LEAVES A LINE IN THE AUDIT TRAIL (security round 2026-12-02, DECISIONS row 384).
 *
 * The finance workbooks and CSVs, the payout statements, the product export with its costs, the import reports and the
 * template data exports carry the shop's whole books in one download. Until now none of them wrote an `audit_log` row,
 * so «who took the books home, and when» had no answer. This door, mounted on `/api/admin/*` beside the security-events
 * door, lets the request run and, for a 200 on one of the export routes below, records `admin.export` with the route
 * PATTERN (never the raw URL) and the report's own filters (an allowlist: the period, the view, the format…). Nothing
 * else: no figure, no row, no file name.
 *
 * Off the hot path: admin routes only, a regex test per admin request, and the write runs after the answer
 * (`waitUntil`). A failed write never changes the answer.
 *
 * The owner's security watch (worker/lib/securityWatch.ts) reads these rows: an export by an account other than the
 * owner's rings the owner's bell.
 */
import type { MiddlewareHandler } from 'hono';
import type { AppContext } from './types';
import { audit } from './audit';
import { routePatternOf } from './securityEvents';

export const EXPORT_AUDIT_ACTION = 'admin.export';

/** The export routes (full paths). A new bulk export joins here. */
export const EXPORT_PATHS: readonly RegExp[] = [
  /^\/api\/admin\/finance-workspace\/(export\.(xlsx|csv)|print)$/,
  /^\/api\/admin\/finance-workspace\/statements\/[^/]+\/[^/]+\/(export\.xlsx|print)$/,
  /^\/api\/admin\/import\/export$/,
  /^\/api\/admin\/service-funds\/commissions\/statement\.xlsx$/,
  /^\/api\/admin\/catalog-import\/runs\/[^/]+\/report\.csv$/,
  /^\/api\/admin\/template\/(export|section-export|data-export)(\/[^/]+)?$/,
];

/** The query keys a report is described by. Anything else (a search text, an id list) is not copied. */
const KEPT_QUERY = ['from', 'to', 'view', 'level', 'format', 'lang', 'part', 'state', 'kind', 'scope', 'cash', 'category', 'staff'] as const;

export function isExportPath(path: string): boolean {
  return EXPORT_PATHS.some((re) => re.test(path));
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
    if (c.req.method !== 'GET' || c.res.status !== 200 || !isExportPath(c.req.path)) return;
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
