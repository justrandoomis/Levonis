/**
 * ROUTE CLASSIFICATION — order price adjustment, trade-in, wallet adjustment
 * and the printer farm (owner decision 2, step S1; the vocabulary
 * is in ./_types.ts, the test is tests/costRouteClassification.test.ts).
 *
 * MONEY, NOT COST. Decision 2 restricts cost data; it leaves moving money with
 * the owner and full or NULL-scope admins, exactly as before (security spec
 * §2.2): order price adjustments, trade-in approval and valuation, wallet
 * adjustment and rounding drift, farm coin grants. Each `money` route refuses
 * an assistant at the guard and lets a full admin through. Trade-in valuation
 * and rules are on the owner's review list (security spec §8): trade-in value
 * is what Levonis pays for a used device it may resell.
 *
 * Services V2, owner decision 3 (DECISIONS row 223, worker/lib/moneyAuthority.ts):
 * the trade-in inspection and completion join the money routes, the valuation
 * rules are the owner's alone, and a value above the server's estimate is the
 * owner's too (judged in the handler, where the estimate is read).
 */
import type { RouteClassFile } from './_types';
import { adminWalletAdjustRoutes } from '../../worker/routes/adminWalletAdjust';
import { farmAdminRoutes } from '../../worker/routes/farmAdmin';
import { adminOrderPriceRoutes } from '../../worker/routes/orderPriceAdjust';
import { adminTradeInRoutes } from '../../worker/routes/tradeIn';
import { adminServicesRoutes } from '../../worker/routes/myServices';

export default {
  family: 'money',
  mounts: [
    {
      prefix: '/api/admin/orders',
      name: 'adminOrderPriceRoutes',
      router: adminOrderPriceRoutes,
      routes: {
        'GET /:id/price-adjustment': 'op',
        'POST /:id/price-adjustment': 'money',
        'POST /:id/price-adjustment/:pid/withdraw': { cls: 'op', noBody: 'withdraws a pending adjustment by id; needs one the role fixture does not seed' },
        // «تأكيد السعر النهائي» (migration 0218; docs/SMART_PRICING.md §6.5): the estimated lines'
        // sold-at prices, today's published price and their states — customer prices only, any admin reads.
        'GET /:id/price-estimate': 'op',
        // Settles them: the same total confirms, a different one is a 0140 proposal — the financial scope.
        'POST /:id/price-estimate/confirm': 'money',
      },
    },
    {
      prefix: '/api/admin/trade-in',
      name: 'adminTradeInRoutes',
      router: adminTradeInRoutes,
      writes: 'a trade-in request’s status (cancel); its valuation is a `money` route, its manual completion the owner’s',
      routes: {
        'GET /requests': 'op',
        'GET /requests/:id': 'op',
        // S-P2 (DECISIONS row 238, decision 2): the device is RECEIVED by any admin — no money moves at intake;
        // never on one's own request (TRADE_IN_OWN_REQUEST); a serial mismatch is the owner's, judged in the handler.
        'POST /requests/:id/intake': { cls: 'op', noBody: 'receives a sent trade-in device (serial, hours, condition); needs a sent request the role fixture does not seed' },
        'POST /requests/:id/photos': { cls: 'op', noBody: 'an intake photograph, multipart; needs a sent trade-in request the role fixture does not seed' },
        // Admin redesign (2026-12-14): a wrong intake photograph taken back while the device is still at the counter.
        'DELETE /requests/:id/photos/:pid': { cls: 'op', noBody: 'deletes an intake photograph before the receipt is recorded; needs a sent trade-in request and its intake photo the role fixture does not seed' },
        'POST /requests/:id/device-returned': { cls: 'op', noBody: 'stamps a received device as handed back after a cancel; needs such a request the role fixture does not seed' },
        // Retired by intake: every admin reads 409 TRADE_IN_INTAKE_REQUIRED (a cached desk tab reads a sentence).
        'POST /requests/:id/inspect': { cls: 'op', noBody: 'the retired inspection door; it answers 409 TRADE_IN_INTAKE_REQUIRED to every admin and writes nothing' },
        // Decision 3: a financial admin up to the server's ceiling from intake; above it the owner (judged in the handler).
        'POST /requests/:id/approve': 'money',
        'POST /requests/:id/value': 'money',
        // S-P2: completion is automatic on the new order's delivery; the manual door is the owner's, after delivery.
        'POST /requests/:id/complete': 'owner',
        'POST /requests/:id/cancel': 'op',
        // B.10: the rules (weights, cap, floor, references, offer parameters) price every offer — the owner's to read.
        'GET /rules': 'cost_read',
        // The rules decide every estimate a financial admin may approve: the owner's alone (owner decision 3).
        'PUT /rules/:family': 'owner',
        'POST /rules/:family/test': { cls: 'op', noBody: 'tries a valuation rule of one device family on a sample; needs a family the role fixture does not seed' },
        // S-P2 (§6.13): the owner's valuation record of a request (store cap, margins, resale, costs) and the stock it became.
        'GET /requests/:id/valuation': 'cost_read',
        // The windows and fees, and the component references the offer prices from: read with the costs, written by the owner.
        'GET /policy': 'cost_read',
        'PUT /policy': 'owner',
        // Row 369: the AI look's switch and daily cap — read with the costs, written by the owner.
        'GET /ai': 'cost_read',
        'PUT /ai': 'owner',
        'GET /component-refs': 'cost_read',
        'PUT /component-refs': 'owner',
        'DELETE /component-refs': 'owner',
        // Smart trade-in value (row 353): the value table with the resale shares; the model profiles and family knobs.
        'GET /value-table': 'cost_read',
        'PUT /model-profiles/:productId': 'owner',
        'PUT /smart-params/:family': 'owner',
        // The trade-in P&L: credits, stock at cost, resale margin, write-offs, overrides, re-issues.
        'GET /pnl': 'cost_read',
      },
    },
    {
      prefix: '/api/admin/services',
      name: 'adminServicesRoutes',
      router: adminServicesRoutes,
      routes: {
        // Counts of what waits on the desk; no figure.
        'GET /badge': 'op',
      },
    },
    {
      prefix: '/api/admin/wallet-adjust',
      name: 'adminWalletAdjustRoutes',
      router: adminWalletAdjustRoutes,
      routes: {
        'POST /users/:id': 'money',
        'GET /rounding-drift': 'money',
        'POST /rounding-drift/apply': 'money',
      },
    },
    {
      prefix: '/api/admin/farm',
      name: 'farmAdminRoutes',
      router: farmAdminRoutes,
      writes: 'the printer-farm game: its balance document and shelved state (in-game coins, not dinars)',
      routes: {
        'GET /config': 'op',
        'PUT /config/:section': 'op',
        'POST /config/:section/reset': 'op',
        'GET /shelved': 'op',
        'PUT /shelved': 'op',
        'GET /players/:userId': 'op',
        'POST /players/:userId/grant': 'money',
      },
    },
  ],
} satisfies RouteClassFile;
