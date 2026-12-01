/**
 * «خدمات الطابعات والباقات» — the owner's price list for the printer
 * services (owner brief 2026-11-17; DECISIONS row 339).
 *
 *   GET    /api/admin/printer-services            draft, published, issues, printers to map,
 *                                                 anchor_notes (phase 6: printers priced below their anchor — told, never blocking)
 *   PUT    /api/admin/printer-services/draft      save the draft   { draft, base_revision } (owner)
 *   POST   /api/admin/printer-services/publish    publish the draft { base_revision }   (owner)
 *   POST   /api/admin/printer-services/unpublish  switch the feature off               (owner)
 *
 * Saving the draft, publishing and switching off are the owner's
 * (OWNER_ONLY_ACTS; owner ruling: staff may only view the list). A used or refurbished
 * listing cannot be mapped: it keeps the warranty its listing states.
 */
import { Hono } from 'hono';
import type { AppContext } from '../lib/types';
import { requireAdmin, badRequest, conflict, notFound } from '../lib/http';
import { requireMoneyAuthority } from '../lib/moneyAuthority';
import { purgeCatalogueAfterWrite } from '../lib/edgePolicy';
import { configIssues, publishIssues, type PrinterServicesConfig } from '@levonis/pricing/printerServices';
import {
  printerExtrasCatalogIssues,
  printerAnchorNotes,
  loadPrinterServices,
  orderServiceTasksView,
  printerCatalogForMapping,
  publishDraft,
  saveDraft,
  unpublish,
} from '../lib/printerServices';
import { ENDED_ORDER_STATUSES } from '../lib/orderServiceBoard';
import { commissionsInstalled, syncOrderCommissions } from '../lib/serviceCommissions';
import { assignTask, canManageServiceWork, claimTask, overrideInspection, parseAssignees, startTask, submitInspection } from '../lib/serviceTasks';

export const adminPrinterServiceRoutes = new Hono<AppContext>();
adminPrinterServiceRoutes.use('*', requireAdmin);
// A publish changes what every printer page quotes.
adminPrinterServiceRoutes.use('*', purgeCatalogueAfterWrite);

const revisionOf = (v: unknown): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw badRequest('base_revision must be a whole number', 'PRINTER_SERVICES_INVALID');
  return v;
};

adminPrinterServiceRoutes.get('/', async (c) => {
  const db = c.env.DB;
  const [{ state }, printers] = await Promise.all([loadPrinterServices(db), printerCatalogForMapping(db)]);
  return c.json({
    success: true,
    ...state,
    draft_issues: configIssues(state.draft),
    publish_issues: [...publishIssues(state.draft), ...(await printerExtrasCatalogIssues(db, state.draft))],
    anchor_notes: await printerAnchorNotes(db, state.draft),
    printers,
  });
});

adminPrinterServiceRoutes.put('/draft', requireMoneyAuthority('printer_services'), async (c) => {
  const body = await c.req.json<{ draft?: unknown; base_revision?: unknown }>().catch(() => ({} as Record<string, unknown>));
  const draft = (body as { draft?: unknown }).draft;
  if (draft && typeof draft === 'object' && !Array.isArray(draft)) {
    const products = (draft as Partial<PrinterServicesConfig>).products;
    if (products && typeof products === 'object') {
      const printers = await printerCatalogForMapping(c.env.DB);
      const known = new Set(printers.map((p) => p.id));
      const notPrinters = Object.keys(products).filter((id) => !known.has(id));
      if (notPrinters.length) {
        throw badRequest('Only a product filed under a printer section can take the printer services.', 'PRINTER_SERVICES_NOT_PRINTER', { product_ids: notPrinters });
      }
      const mappedUsed = printers.filter((p) => p.is_used && Object.hasOwn(products, p.id)).map((p) => p.id);
      if (mappedUsed.length) {
        throw badRequest('A used or refurbished listing keeps its own warranty and cannot take the printer services.', 'PRINTER_SERVICES_USED_UNIT', { product_ids: mappedUsed });
      }
    }
  }
  const state = await saveDraft(c.env.DB, c.get('user')!.id, draft, revisionOf((body as { base_revision?: unknown }).base_revision));
  return c.json({
    success: true, ...state, draft_issues: [],
    publish_issues: [...publishIssues(state.draft), ...(await printerExtrasCatalogIssues(c.env.DB, state.draft))],
    anchor_notes: await printerAnchorNotes(c.env.DB, state.draft),
  });
});

adminPrinterServiceRoutes.post('/publish', requireMoneyAuthority('printer_services_publish'), async (c) => {
  const body = await c.req.json<{ base_revision?: unknown }>().catch(() => ({} as Record<string, unknown>));
  const state = await publishDraft(c.env.DB, c.get('user')!.id, revisionOf((body as { base_revision?: unknown }).base_revision), new Date().toISOString());
  return c.json({ success: true, ...state, draft_issues: [], publish_issues: [] });
});

adminPrinterServiceRoutes.post('/unpublish', requireMoneyAuthority('printer_services_publish'), async (c) => {
  const state = await unpublish(c.env.DB, c.get('user')!.id);
  return c.json({ success: true, ...state, draft_issues: configIssues(state.draft), publish_issues: [...publishIssues(state.draft), ...(await printerExtrasCatalogIssues(c.env.DB, state.draft))] });
});

/**
 * THE WAREHOUSE'S TASKS (0234): a staff member marks the packing, the
 * inspection or the Academy arrangement done, once, with a note (required for
 * the inspection: what was checked and found; for Academy: the agreed time).
 *
 *   POST /api/admin/order-service-tasks/:id/done   { result_note }
 *
 * SERVICE FUNDS STAGE 2 (DECISIONS row 373; migration 0248; worker/lib/serviceTasks.ts):
 *   GET  /api/admin/order-service-tasks/staff             the employees a task can be given to (names only)
 *   POST /api/admin/order-service-tasks/:id/assign        { assignees: [{ staff_id, share_kind: pct|fixed, share_value }] }
 *   POST /api/admin/order-service-tasks/:id/claim         an employee takes an unassigned task
 *   POST /api/admin/order-service-tasks/:id/start         in progress
 *   POST /api/admin/order-service-tasks/:id/inspection    the pre-shipping report (checklist, serial, evidence files)
 *   POST /api/admin/order-service-tasks/:id/override      { reason } the owner releases a failed inspection
 * Once 0248 is on the database an inspection is completed only by a passing report (its evidence required); /done
 * answers it INSPECTION_REPORT_REQUIRED.
 */
export const adminOrderServiceTaskRoutes = new Hono<AppContext>();
/** An order in one of these states has no warehouse work left: its tasks cannot be completed. */
const ENDED_ORDER: ReadonlySet<string> = ENDED_ORDER_STATUSES;
adminOrderServiceTaskRoutes.use('*', requireAdmin);

adminOrderServiceTaskRoutes.post('/:id/done', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json<{ result_note?: unknown }>().catch(() => ({} as Record<string, unknown>));
  const raw = (body as { result_note?: unknown }).result_note;
  const note = typeof raw === 'string' ? raw.trim().slice(0, 1000) : '';
  const task = await c.env.DB.prepare(
    `SELECT t.id, t.order_id, t.kind, t.status, o.status AS order_status
       FROM order_service_tasks t LEFT JOIN orders o ON o.id = t.order_id WHERE t.id = ?`
  ).bind(id).first<{ id: string; order_id: string; kind: string; status: string; order_status: string | null }>();
  if (!task) throw notFound('Task not found');
  if (task.status !== 'open') throw conflict('This task is already closed.', 'ORDER_SERVICE_TASK_CLOSED');
  if (task.order_status === null || ENDED_ORDER.has(task.order_status)) {
    throw conflict('This order was cancelled or returned; its service tasks cannot be completed.', 'ORDER_SERVICE_TASK_ORDER_ENDED');
  }
  // Stage 2: an inspection is completed by its report, with the evidence (§6).
  if (task.kind === 'inspection' && (await commissionsInstalled(c.env.DB))) {
    throw conflict('Complete the inspection with its report: the checklist, photos, test print and serial.', 'INSPECTION_REPORT_REQUIRED');
  }
  if ((task.kind === 'inspection' || task.kind === 'academy') && note.length < 3) {
    throw badRequest(task.kind === 'inspection' ? 'Write what was checked and found.' : 'Write the agreed time and how the session is held.', 'ORDER_SERVICE_TASK_NOTE_REQUIRED');
  }
  const actor = c.get('user')!.id;
  const nowIso = new Date().toISOString();
  const ended = [...ENDED_ORDER];
  const [res] = await c.env.DB.batch([
    // Guarded on the order too: a cancel landing between the read and this write wins.
    c.env.DB.prepare(
      `UPDATE order_service_tasks SET status = 'done', result_note = ?, done_by = ?, done_at = ?
        WHERE id = ? AND status = 'open'
          AND EXISTS (SELECT 1 FROM orders o WHERE o.id = order_service_tasks.order_id AND o.status NOT IN (${ended.map(() => '?').join(',')}))`
    ).bind(note || null, actor, nowIso, id, ...ended),
    // The audit row only when THIS request closed the task: a lost race writes none.
    c.env.DB.prepare(
      `INSERT INTO audit_log (actor_id, action, target, detail)
       SELECT ?, 'order_service_task.done', ?, ?
        WHERE changes() = 1
          AND EXISTS (SELECT 1 FROM order_service_tasks WHERE id = ? AND status = 'done' AND done_by = ? AND done_at = ?)`
    ).bind(actor, task.order_id, JSON.stringify({ task_id: id, kind: task.kind }), id, actor, nowIso),
  ]);
  if (!res?.meta?.changes) throw conflict('This task or its order changed while you were editing — reload.', 'ORDER_SERVICE_TASK_CLOSED');
  // Its commission (the completer is assigned when nobody was): never fatal to the warehouse's tap.
  await syncOrderCommissions(c.env.DB, task.order_id, { actor }).catch((e) => console.error('service_commission_sync_failed', task.order_id, e instanceof Error ? e.message : String(e)));
  // The same view the order window loaded (words in three languages, who closed each task).
  return c.json({ success: true, tasks: await orderServiceTasksView(c.env.DB, task.order_id) });
});

const taskBody = async (c: { req: { json: <T>() => Promise<T> } }): Promise<Record<string, unknown>> => {
  try { const v = await c.req.json<Record<string, unknown>>(); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
};
const tasksOf = async (db: D1Database, orderId: string) => ({ success: true, tasks: await orderServiceTasksView(db, orderId) });

adminOrderServiceTaskRoutes.get('/staff', async (c) => {
  if (!(await commissionsInstalled(c.env.DB))) return c.json({ success: true, staff: [], reviewer: false });
  const rows = await c.env.DB.prepare('SELECT id,name,user_id FROM finance_staff WHERE active=1 ORDER BY name').all<{ id: string; name: string; user_id: string | null }>();
  const me = c.get('user')!;
  return c.json({ success: true, reviewer: canManageServiceWork(c.env, me),
    staff: (rows.results ?? []).map((r) => ({ id: r.id, name: r.name, me: !!r.user_id && r.user_id === me.id })) });
});
adminOrderServiceTaskRoutes.post('/:id/assign', async (c) => {
  const b = await taskBody(c);
  return c.json(await tasksOf(c.env.DB, await assignTask(c.env, c.get('user')!, c.req.param('id'), parseAssignees(b.assignees))));
});
adminOrderServiceTaskRoutes.post('/:id/claim', async (c) => c.json(await tasksOf(c.env.DB, await claimTask(c.env, c.get('user')!, c.req.param('id')))));
adminOrderServiceTaskRoutes.post('/:id/start', async (c) => c.json(await tasksOf(c.env.DB, await startTask(c.env, c.get('user')!, c.req.param('id')))));
adminOrderServiceTaskRoutes.post('/:id/inspection', async (c) => {
  const r = await submitInspection(c.env, c.get('user')!, c.req.param('id'), await taskBody(c));
  return c.json({ ...(await tasksOf(c.env.DB, r.order_id)), result: r.result, serial_check: r.serial_check });
});
adminOrderServiceTaskRoutes.post('/:id/override', async (c) => {
  const b = await taskBody(c);
  const reason = typeof b.reason === 'string' ? b.reason.trim().slice(0, 500) : '';
  return c.json(await tasksOf(c.env.DB, await overrideInspection(c.env, c.get('user')!, c.req.param('id'), reason)));
});
