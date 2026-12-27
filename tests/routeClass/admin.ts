/**
 * ROUTE CLASSIFICATION — the legacy admin router, /api/admin (owner decision
 * 2, step S1; the vocabulary is in ./_types.ts, the test is
 * tests/costRouteClassification.test.ts).
 *
 * The router every admin screen grew out of: users, orders, delivery, coupons,
 * settings, site media, warranty claims. Its cost surfaces are the legacy
 * product list and save (projected and refused per field), the cost settings
 * (per key: `minMarginPercent`, `printPricingConfig`, `printMaterials`), and the
 * legacy investment register under /invest/* (refused at a door). Its money
 * surfaces — manual wallet credit, provider test sends — stay with full and
 * NULL-scope admins. The money that moves inside an order change (a cancel
 * with refund) is refused per request; tests/communityMoneyScope.test.ts
 * classifies those handlers.
 */
import type { RouteClassFile } from './_types';
import { NB } from './_types';
import { adminRoutes } from '../../worker/routes/admin';

export default {
  family: 'admin',
  mounts: [
    {
      prefix: '/api/admin',
      name: 'adminRoutes',
      router: adminRoutes,
      writes: NB.ORDER_FLOW,
      routes: {
        'GET /providers': 'op',
        'GET /overview': 'op',
        'POST /telegram/test': { cls: 'op', noBody: 'sends a fixed test line to the admin group; answers delivery status only' },
        'POST /providers/test': { cls: 'money', refusal: { status: 403, code: 'SCOPE_FORBIDDEN' } },
        'GET /users': 'op',
        'GET /users/lookup': 'op',
        'GET /users/:id/detail': 'op',
        // The member's audit trail (2026-12-14, row 403): no cost; money rows only for money scope.
        'GET /users/:id/activity': 'op',
        // Who may change whom: owner-only widening, investor status and promotion
        // rules (tests/userPatchPolicy.test.ts, tests/adminPromotionDefault.test.ts).
        'PATCH /users/:id': { cls: 'op', path: '/api/admin/users/u1', body: { membership_tier: 'plus' } },
        'GET /products': 'op',
        // The legacy save bound dinar prices straight into the row; the Pricing V2 clean start (DECISIONS
        // row 222) closed it for every request (409 PRICING_V2_MANAGED, worker/routes/admin.ts).
        'POST /products': { cls: 'op', noBody: 'closed by the Pricing V2 clean start: every request answers 409 PRICING_V2_MANAGED before anything is read, so no body is valid' },
        'DELETE /products/:id': { cls: 'op', noBody: 'removes a product row (refused while history holds it); answers ids only' },
        'GET /wallet-requests': 'op',
        // The deposit desk is an assistant duty (tests/communityMoneyScope.test.ts «desk»).
        // Deciding a deposit or withdrawal moves money (security round 2026-12-02; owner decision 3, row 223).
        'POST /wallet-requests/:id/decide': 'money',
        'POST /wallet/credit': 'money',
        // The counter's shared canMoveMoney middleware runs before product lookup or cash collection.
        'GET /pos/products': { cls: 'money', refusal: { status: 403, code: 'FORBIDDEN' } },
        'POST /pos/sales': { cls: 'money', refusal: { status: 403, code: 'FORBIDDEN' } },
        'GET /orders': 'op',
        'DELETE /orders/:id': 'op',
        'GET /orders/:id': 'op',
        'GET /orders/:id/stages': 'op',
        'GET /orders/:id/receipt': 'op',
        'GET /orders/:id/warranty-receipt': 'op',
        'GET /orders/:id/label': 'op',
        'GET /labels': 'op',
        'GET /delivery/config': 'op',
        'POST /delivery/statuses/refresh': 'op',
        'GET /delivery/statuses': 'op',
        'PUT /delivery/statuses/:remoteId': 'op',
        'POST /orders/:id/delivery': 'op',
        'POST /orders/:id/delivery/sync': 'op',
        'POST /delivery/sync': 'op',
        'POST /orders/sweep-stages': 'op',
        'POST /orders/:id/gini-receipt': 'op',
        'PATCH /orders/:id/stage': 'op',
        'PATCH /orders/:id': 'op',
        // Printer phase 2 (row 344): the owner's correction of an order whose membership started.
        'POST /orders/:id/membership-correction': { cls: 'owner', refusal: { status: 403, code: 'OWNER_ONLY' }, why: 'cancels and refunds an order whose membership started (owner ruling 2026-11-17)' },
        'GET /coupons': 'op',
        'GET /coupons/products': 'op',
        // A public promo code pays whoever holds it: the owner's alone (owner decision 3, row 223).
        'POST /coupons': { cls: 'owner', why: 'issuing a public promo code (moneyAuthority coupon_issue)' },
        'PATCH /coupons/:id': { cls: 'owner', why: 'editing a public promo code (moneyAuthority coupon_issue)' },
        'DELETE /coupons/:id': { cls: 'op', noBody: 'promo codes (a discount rule); no cost column is read' },
        'DELETE /coupons/:id/permanent': { cls: 'owner', why: 'permanently removing a promo code and freeing its name (coupon_issue)' },
        'GET /settings': 'op',
        // «إدارة التوصيل»: the delivery policy and the product form's rule line (no cost column).
        'GET /delivery-policy': 'op',
        'GET /delivery-policy/resolve': 'op',
        'GET /site-media': 'op',
        'POST /site-media/:slot': { cls: 'op', noBody: NB.MEDIA },
        'DELETE /site-media/:slot': { cls: 'op', noBody: NB.MEDIA },
        // Mixed by KEY: the cost keys are the owner's (403 COST_ACCESS_DENIED to
        // anyone else, tests/costLeaksPhase0.test.ts L6), the money keys need
        // money scope, a film in `adVideoUrl` is the owner's (coupon_issue,
        // tests/rewardAds.test.ts), the rest are every admin's. The sweep writes a cost key.
        'PUT /settings/:key': { cls: 'op', path: '/api/admin/settings/minMarginPercent', body: { value: 17 } },
        'GET /warranty-claims': 'op',
        'PATCH /warranty-claims/:id': { cls: 'op', noBody: 'warranty claim status and notes; no cost column is read' },
        'GET /invest/users': 'cost_read',
        'GET /invest/users/:userId': 'cost_read',
        'POST /invest/users/:userId/investments': 'cost_write',
        'PATCH /invest/investments/:id': 'cost_write',
        'DELETE /invest/investments/:id': 'cost_write',
        'POST /invest/investments/:id/items': 'cost_write',
        'DELETE /invest/items/:id': 'cost_write',
        'POST /invest/users/:userId/messages': 'cost_write',
        'GET /blocked-terms': 'op',
        'POST /blocked-terms': { cls: 'op', noBody: NB.MODERATION },
        'DELETE /blocked-terms/:term': { cls: 'op', noBody: NB.MODERATION },
        'GET /search/index-status': 'op',
      },
    },
  ],
} satisfies RouteClassFile;
