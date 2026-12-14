/**
 * «اقتراح تصحيح» — PROPOSING A CORRECTION OF THE BOOKS (money-fix stage F5, owner decision (a) 2026-12-14;
 * DECISIONS row 402; worker/lib/correctionsDesk.ts).
 *
 *   POST /api/admin/finance-corrections        propose one correction (a financial admin or the owner)
 *   GET  /api/admin/finance-corrections/mine   the caller's own proposals and their decisions
 *
 * The finance workspace's door is the owner's alone (cost), so a financial admin could never reach a proposal form
 * there: this router is theirs. It asks the financial scope on every request (moneyAuthority 'correction_propose');
 * an assistant hears 403 FINANCIAL_SCOPE_REQUIRED before anything is read. It shows a proposer only their own rows:
 * no figure of the shop's profit or cost is read here. The decision is the owner's, in the workspace
 * (/api/admin/finance-workspace/corrections/approve).
 */
import { Hono } from 'hono';
import type { AppContext } from '../lib/types';
import { requireAdmin } from '../lib/http';
import { limitByMethod } from '../lib/ratelimit';
import { moneyAuthority } from '../lib/moneyAuthority';
import { CORRECTION_KINDS, listCorrections, proposeCorrection } from '../lib/correctionsDesk';

export const adminFinanceCorrectionsRoutes = new Hono<AppContext>();
adminFinanceCorrectionsRoutes.use('*', requireAdmin, limitByMethod(['finance-read', 600], ['finance-write', 120]));
adminFinanceCorrectionsRoutes.use('*', async (c, next) => {
  moneyAuthority(c.env, c.get('user'), { act: 'correction_propose' });
  await next();
});

/** The accounts a correction may name, and the kinds: the form's choices. */
adminFinanceCorrectionsRoutes.get('/options', async (c) => {
  const accounts = (await c.env.DB.prepare('SELECT code,name,kind FROM accounting_accounts ORDER BY code').all()).results ?? [];
  return c.json({ success: true, kinds: CORRECTION_KINDS, accounts });
});
adminFinanceCorrectionsRoutes.get('/mine', async (c) => {
  const user = c.get('user')!;
  return c.json({ success: true, corrections: await listCorrections(c.env.DB, { proposer: user.id, limit: 100 }) });
});
adminFinanceCorrectionsRoutes.post('/', async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
  return c.json({ success: true, correction: await proposeCorrection(c.env, c.get('user')!, body) });
});
