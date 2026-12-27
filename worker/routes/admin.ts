import { isCareCouponId, notCareCouponSql } from '../lib/carePartGrants';
import { couponTargets, searchCouponProducts, selectedCouponProducts, validateCouponTargets } from '../lib/couponProducts';
import { likePattern, sqlLikeClause } from '../lib/sqlLike';
import { announceStoreOrder } from '../lib/chatCards';
import { Hono } from 'hono';
import { asDocument } from '../lib/securityPolicy';
import {
  approvableWithdrawalSql,
  decideDeposit,
  getAvailableBalances,
  readWalletDust,
  walletIqdAvailable,
} from '../lib/walletOps';
import { closeDepositNotification, enqueueUserDepositStatusNotification } from '../lib/walletNotify';
import type { Context } from 'hono';
import type { AppContext } from '../lib/types';
import { safeParse } from '../lib/types';
import { requireAdmin, badRequest, notFound, conflict, str, int, oneOf, email, HttpError } from '../lib/http';
import { serverMessage } from '@levonis/contracts/costRefusals';
import { newId, sha256Hex } from '../lib/crypto';
import { audit, auditStatements } from '../lib/audit';
import { limitRoute, rateLimit } from '../lib/ratelimit';
import { canMoveMoney, canViewCost, isOwner, isUnverifiedOwner, normalizeAdminScope, projectForAdmin, userPatchElevates, userPatchRefusal } from '../lib/adminScope';
import { moneyAuthorityMessage } from '../../packages/contracts/src/moneyAuthority';
import { couponPoolLabel } from '../../packages/contracts/src/couponPool';
import { assertMoneyAuthority, requireMoneyAuthority } from '../lib/moneyAuthority';
import { completenessMessage } from '@levonis/contracts/productCompleteness';
import { assertCostRead, assertCostWrite, ownerEmailUnverified, ownerOnly, requireFreshSession } from '../lib/costAccess';
import { acceptedCodTaxField } from '../lib/codTax';
import { ancestryFor, catalogAncestry, degradeIfSchemaMissing, isSchemaMissing } from '../lib/membershipBenefits';
import { normalizeText } from '../lib/search/normalize';
import { normalizeHomeBanners, normalizeSectionItems } from '../lib/homeContent';
import { validateHomeBento } from '../lib/homeBento';
import {
  findSiteMediaSlot,
  mintSiteMediaObject,
  normalizeSiteMedia,
  resolveSiteMedia,
  siteMediaKey,
  HOME_PHOTO_MAX_BYTES,
  HOME_PHOTO_MAX_SOURCE_BYTES,
  SITE_MEDIA_MAX_BYTES,
  SITE_MEDIA_MIME,
} from '../lib/siteMedia';
import { capStoredWebp, convertToWebp, isConvertibleToWebp } from '../lib/imageConvert';
import { putMediaObject } from '../lib/mediaStorage';
import { isStamped } from '../lib/emailStamp';
import { scheduleVariantWarm } from '../lib/imageVariants';
import { rasterDimensions, validRasterDimensions } from '../lib/imageMetadata';
import { sniff } from './uploads';
import { deductOrderStock, planOrderReopen, planOrderReturn, stockReturnNote, type ReopenRefusal } from '../lib/orderInventory';
import { cancelledOrderRefundStatements, orderReturnMoved, returnedOrderCancelRefusal } from '../lib/orderCancelOps';
import { isOrderMembershipActiveAbort, isOrderMembershipCorrectedAbort, ORDER_MEMBERSHIP_CORRECTED_MESSAGE, orderMembershipActive, orderMembershipPublic, orderMembershipPurchases, ORDER_MEMBERSHIP_ACTIVE_MESSAGE, OWNER_CORRECTION_NOTHING } from '../lib/orderMembershipSale';
import { voidReviewGiftsOfOrder } from '../lib/gifts/reviewCode';
import { cancelStoreOrder, notifyMerchantOfStoreOrder, storeCancelMovesMoney } from '../lib/storeOrderOps';
import { assertFinancialScope, requireFinancialScope } from '../lib/walletAdjust';
import { deleteCancelledOrder, OrderDeletionRefusal } from '../lib/orderDeletion';
import { reclaimOrderRedemptionsStatement } from '../lib/offers';
import { resolveOrderExpiry } from '../lib/orderExpiry';
import { getSetting, getSettings, normalizePayoutMethods, normalizeSerialPrepGate, setSetting, SETTING_KEYS, type SettingKey } from '../lib/settings';
import { getOfficialUsdRate } from '../lib/fx/officialRate';
import { validateWalletFreeDelivery } from '../lib/walletFreeDelivery';
import { validateFilamentLimits } from '../lib/filamentLimits';
import { printerProductIds, productCatalogPlacements } from '../lib/printerIdentity';
import { deliveryGroupSummary, deliveryPolicyTargets, resolveDeliveryGroup, validateDeliveryPolicy } from '../lib/storeDelivery';
import { afterCatalogueWrite, afterSettingsWrite } from '../lib/edgePolicy';
import { CLAIM_ALREADY_OPEN_DESK, type CreateUnitsResult } from '../lib/deviceOps';
import { originStarts, unitIdentity } from '../lib/deviceCustody';
import { runOrderDeliveredEffects } from '../lib/orderDeliveredEffects';
import { walletTxPublic } from '../lib/wallet';
// The member detail reports a BNPL debt, and the sign convention for that sum
// (charge positive, repayment negative, adjustment signed) lives in one place.
// Re-deriving it here would give the owner a second, quietly different number.
import { BNPL_BOOKS_MISSING_MESSAGE, BNPL_BOOKS_READY, bnplOutstanding } from '../lib/bnpl';
import { productDocumentPublic } from './products';
import { parseProductRow } from '../lib/productModel';
import { applyRelations, loadRelationsViews, type ProductRelationsView } from '../lib/productOverlay';
import { langOf, mysteryViewFor, orderPublic, shippingConfigFrom, ORDER_ITEMS_SELECT } from './orders';
import { addDays, baghdadDay, BAGHDAD_OFFSET_MS, isDay } from '../lib/baghdadTime';
import { dayLabel } from '../lib/deliveryDay';
import { boardDayOf, boardDaySql, isBooked, lateReasonOf, leadBounds, leadDaysFor, leadDaysSql } from '../lib/deliveryLead';
import { ARCHIVE_SORTS, DEFAULT_ARCHIVE_SORT, archiveOrderSql, doneLabelOf, isArchiveScope } from '../lib/orderArchive';
import { handoverAdminView, validateDeliveryHandover } from '../lib/deliveryEta';
import { classifyOrderSearch } from '../lib/orderSearch';
import { arabicFoldSql, phoneDigitsSql } from '../lib/sqlFold';
import { getOrderPointsSnapshots } from '../lib/pointsOps';
import { telegramConfigured, telegramGetMe } from '../lib/telegram';
import { checkMetaCapi, META_DATASET_ID, metaCapiConfigured, readMetaLastSend, type MetaError } from '../lib/metaCapi';
import {
  INSPECTION_GATED_STAGES,
  STAGE_LEGACY_STATUS,
  STAGE_SOURCE,
  canMoveStage,
  resolveDurations,
  nextStageOf,
  stageForLegacyStatus,
  stageLabel,
  stagesFor,
  type OrderStage,
} from '../lib/orderStages';
import {
  GINI_RECEIPT_REQUIRED,
  GINI_RECEIPT_REQUIRED_MESSAGE,
  giniBlocksConfirmation,
  giniStateOf,
} from '../lib/gini';
import { moveOrderStage, stagePath, stageRowFrom, sweepDueStages } from '../lib/orderStageOps';
import {
  boardSerialCounts,
  gateGuardsMove,
  orderSerialsView,
  serialActor,
  serialGateForMove,
  serialGateState,
  serialsRequiredError,
  refuse as serialRefuse,
} from '../lib/serialAssignments';
import { isLostRace } from '../lib/gifts/fence';
import { isPriceHeld, PRICE_APPROVAL_PENDING_MESSAGE } from '../lib/priceHold';
import {
  hasOpenEstimates,
  isEstimateGateAbort,
  isEstimateReopenAbort,
  PRICE_ESTIMATE_REOPEN_REFUSED_MESSAGE,
  PRICE_ESTIMATE_UNCONFIRMED_MESSAGE,
} from '../lib/priceEstimateGate';
import { attachEstimateStates, estimatesReadFailed, itemsHoldOrder } from '../lib/orderEstimates';
import { ALWASEET, alwaseetDriver, resolveWire } from '../lib/delivery/alwaseet';
import {
  escposReceipt,
  renderDeliveryLabel,
  renderLabelSheet,
  renderPurchaseReceipt,
  renderWarrantyReceipt,
} from '../lib/receipts';
import { courierItemsSummary } from '../lib/courierSummary';
import { SHIPPING_TYPE_LABELS } from '../lib/shippingType';
import { listStatusMap, setStatusMapping, upsertRemoteStatuses } from '../lib/delivery/statusMap';
import { syncOrderDelivery, sweepDeliveryStatuses } from '../lib/delivery/sync';
import type { DeliveryDriver } from '../lib/delivery/types';
import { typeForTransport } from '../lib/shippingType';
import type { ShippingType } from '../lib/shippingType';
import { notifyAdminTopic } from '../lib/telegramAdmin';
import { emailConfigured, sendEmailNow } from '../lib/emailSend';
import { sendWhatsAppText, wasenderConfigured, wasenderStatus } from '../lib/wasender';
import { clearSessionOutage, recordSessionOutage } from '../lib/channelReadiness';
import { normalizePhone, maskPhone } from '../lib/phone';
import { escapeHtml } from '../lib/emailTemplates';
import { notifyOrderDelivered, notifyOrderStatus } from '../lib/orderNotify';
import {
  deleteProductPermanently,
  invalidateMediaCache,
} from '../lib/productDeletion';
import { runGuardedMediaCleanupJobs } from '../lib/mediaRefs';
import { supportInboxCounts } from './adminChats';
import { afterResponse, closeDeskSockets } from '../lib/chatPublish';
import { canHandleDisputes, canReviewKyc } from '../lib/staffCapabilities';
import { searchIndexStatus } from '../lib/search/store';
import { INSPECTION_NOT_DONE_MESSAGE, isInspectionGateAbort, openInspectionBlocksDispatch, orderServiceTasksView, orderServicesView } from '../lib/printerServices';
import { orderBreakdown } from '../lib/orderBreakdown';
import { auditDeliveryMark, auditOrderMove, deliveryMarkStatements, orderMoveAuthority } from '../lib/deliveryMarks';
import { pickupPaymentStatements } from '../lib/pickupPayment';
import { posAvailable, posRoutes, posSerialsByItem } from './adminPos';
import { normalizeSerial as normalizeCounterSerial } from '@levonis/catalog/deviceSerials';
import { boardServiceFacts, boardServiceCounts, BOARD_SERVICE_FILTERS, boardServiceClause, drawPrizeItemIds, isPhysicalLine, receiptServiceNotes, ENDED_ORDER_STATUSES } from '../lib/orderServiceBoard';

export const adminRoutes = new Hono<AppContext>();
adminRoutes.use('*', requireAdmin);
adminRoutes.route('/pos', posRoutes);
// Investment administration exposes capital and profit amounts, even in the
// legacy manual register: COST, the owner's alone (owner decision 2).
// Personal earnings have their own owner-scoped router.
adminRoutes.use('/invest/*', async (c, next) => {
  assertCostRead(c);
  c.header('Deprecation','true');
  if(c.req.method!=='GET')return c.json({success:false,error:{code:'LEGACY_INVESTMENT_READ_ONLY',message:'سجل الاستثمار القديم للقراءة فقط؛ استخدم المستثمرين ودفعات الشراء في المالية'}},410);
  await next();
});

// ---------------------------------------------------------------- overview

/**
 * Provider health — what is configured, and what is silently not.
 *
 * WHY AN ADMIN NEEDS MORE THAN /api/auth/capabilities. That endpoint answers
 * "which buttons may the auth page show". This one answers "why is a feature
 * that looks on behaving as if it is off", and it reports the two states that
 * cause exactly that:
 *
 *   EMAIL_ALLOWED_RECIPIENTS — a STAGING guard. When it is non-empty every
 *   message to an address outside the list is dropped with a console warning
 *   and an unchanged HTTP response. On production that means password resets
 *   report themselves as sent and never arrive, with nothing in the UI to
 *   explain it. It is reported here as a WARNING, with the count of allowed
 *   addresses and none of the addresses.
 *
 *   A TELEGRAM TOKEN THAT IS SET BUT DOES NOT ANSWER — a revoked or mistyped
 *   token looks identical to a working one from the outside. `telegramGetMe`
 *   asks the bot, so "configured" here means it replied.
 *
 * NO SECRET, NO PREFIX, NO LENGTH. Every field is a boolean, a count, or a
 * public identifier.
 */
adminRoutes.get('/providers', async (c) => {
  const allowList = (c.env.EMAIL_ALLOWED_RECIPIENTS || '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  const me = await telegramGetMe(c.env).catch(() => ({ ok: false, username: '' }));

  return c.json({
    success: true,
    google: {
      configured: !!(c.env.GOOGLE_CLIENT_ID || '').trim(),
      // Public by construction — Google puts it in the page and in every
      // token audience. It is here so an operator can confirm WHICH project
      // the deployment is pointed at without opening the dashboard.
      clientId: (c.env.GOOGLE_CLIENT_ID || '').trim(),
      note: 'Identity Services ID tokens, verified against Google JWKS. No client secret and no callback URL exist in this architecture.',
    },
    email: {
      configured: emailConfigured(c.env),
      hasKey: !!(c.env.EMAIL_API_KEY || '').trim(),
      hasFromAddress: !!(c.env.EMAIL_FROM || '').trim(),
      restrictedToAllowlist: allowList.length > 0,
      allowlistSize: allowList.length,
      warning:
        allowList.length > 0
          ? 'EMAIL_ALLOWED_RECIPIENTS is set: mail to any address outside that list is DROPPED. Password reset and verification will look sent and never arrive.'
          : null,
    },
    telegram: {
      configured: telegramConfigured(c.env),
      botAnswered: !!me.ok,
      botUsername: me.ok ? me.username : '',
      webhookSecretSet: !!c.env.TELEGRAM_WEBHOOK_SECRET,
    },
    whatsapp: {
      // WasenderAPI drives a REAL WhatsApp account, so a present key is not a
      // working channel: the shop's phone can log out while the token stays
      // valid. `configured` is the secret; `sessionStatus` is the truth, and
      // it costs a live request — which is why it is here, behind admin auth,
      // and not on the cached public /api/auth/capabilities.
      configured: wasenderConfigured(c.env),
      ...(await (async () => {
        if (!wasenderConfigured(c.env)) {
          return { sessionStatus: null, canSend: false, error: 'NOT_CONFIGURED' as const };
        }
        const st = await wasenderStatus(c.env).catch(() => null);
        /**
         * WHAT THIS PROBE LEARNS, THE SHOPPER'S PAGE ALSO GETS TO KNOW.
         *
         * `channelsLive()` reads the session state from a cache that, until
         * now, only a FAILED SEND ever wrote (worker/lib/channelReadiness.ts).
         * So a shop whose WhatsApp phone had logged out went on advertising
         * WhatsApp — on the sign-in screen, in the notification preferences,
         * in every "we will message you" sentence — until some customer
         * happened to be the one who found out. On 2026-09-21 that state had
         * been live and unrecorded: `whatsappOtp: true` with the session
         * reading `logged_out`.
         *
         * This is the one place in the system that asks the provider outright.
         * Recording the answer costs nothing (the debounce in
         * `writeSessionState` collapses repeats) and turns opening this panel —
         * or the read-only verification workflow — into the thing that stops
         * the shop promising a channel it cannot use.
         *
         * Contained: a bookkeeping write must never fail a diagnostics read.
         */
        const remember = async (connected: boolean, reason: string) => {
          try {
            if (connected) await clearSessionOutage(c.env);
            else await recordSessionOutage(c.env, reason);
          } catch {
            /* the panel still answers */
          }
        };
        if (!st) {
          await remember(false, 'PROVIDER_DOWN');
          return { sessionStatus: null, canSend: false, error: 'PROVIDER_DOWN' as const };
        }
        if (!st.ok) {
          await remember(false, st.error);
          return { sessionStatus: null, canSend: false, error: st.error, detail: st.detail ?? null };
        }
        await remember(st.can_send, st.can_send ? '' : st.status || 'SESSION_NOT_CONNECTED');
        return { sessionStatus: st.status, canSend: st.can_send, error: null };
      })()),
      note: 'Sign-in codes send directly; notifications go through the outbox because the provider allows as few as one message every five seconds.',
    },
    phone: {
      // A phone number signs you IN. Signing UP on one needs proof of
      // ownership, which is Telegram's job here — there is no SMS provider.
      signIn: true,
      smsProvider: false,
      // A code over WhatsApp, to the number migration 0013 already proved the
      // account owns. Not SMS: nothing here talks to a carrier.
      whatsappOtp: wasenderConfigured(c.env),
    },
    origin: {
      appOrigin: (c.env.APP_ORIGIN || '').trim(),
      storeRootDomain: (c.env.STORE_ROOT_DOMAIN || '').trim(),
    },
    // The Meta Conversions API (DECISIONS row 277). Presence only here — the
    // panel's "check with Meta" (POST /providers/test, channel "meta") asks
    // Meta whether the token actually reaches the dataset.
    meta: {
      configured: metaCapiConfigured(c.env),
      testMode: !!(c.env.META_CAPI_TEST_EVENT_CODE || '').trim(),
      datasetId: META_DATASET_ID,
      // What Meta said to the last REAL event the site sent (codes and Meta's
      // sentence only), or null when none was recorded yet.
      lastSend: await readMetaLastSend(c.env),
    },
  });
});

adminRoutes.get('/overview', async (c) => {
  const db = c.env.DB;
  const now = Date.now();
  const [orders, dailyOrders, users, wallet, pendingWallet, pendingCommunity, waitingTickets, recentOrders] = await Promise.all([
    db.prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
              SUM(CASE WHEN status = 'delivered' THEN 1 ELSE 0 END) AS delivered,
              SUM(CASE WHEN status <> 'cancelled' THEN total_iqd ELSE 0 END) AS revenue_iqd
         FROM orders`
    ).first<Record<string, number>>(),
    // Same definitions as the lifetime figures. The preview below only holds ten rows.
    db.prepare(
      `SELECT date(created_at, ?) AS day, COUNT(*) AS orders,
              COUNT(CASE WHEN status <> 'cancelled' THEN 1 END) AS sales_orders,
              SUM(CASE WHEN status <> 'cancelled' THEN total_iqd ELSE 0 END) AS revenue_iqd
         FROM orders WHERE created_at >= ? AND created_at < ?
         GROUP BY day`
    ).bind(`+${BAGHDAD_OFFSET_MS / 60000} minutes`, baghdadDayStartIso(baghdadDay(now, -59)), baghdadDayStartIso(baghdadDay(now, 1)))
      .all<{ day: string; orders: number; sales_orders: number; revenue_iqd: number }>(),
    db.prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN membership_tier = 'pro' THEN 1 ELSE 0 END) AS pro,
              SUM(CASE WHEN membership_tier = 'prime' THEN 1 ELSE 0 END) AS prime,
              SUM(CASE WHEN membership_tier = 'plus' THEN 1 ELSE 0 END) AS plus,
              SUM(CASE WHEN is_investor = 1 THEN 1 ELSE 0 END) AS investors
         FROM users`
    ).first<Record<string, number>>(),
    db.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN currency='USD' AND type='deposit' AND status='approved' THEN amount ELSE 0 END),0) AS incoming_usd_cents,
         COALESCE(SUM(CASE WHEN currency='USD' AND type='withdrawal' AND status='approved' THEN amount ELSE 0 END),0) AS outgoing_usd_cents,
         COUNT(CASE WHEN status='pending' THEN 1 END) AS pending
       FROM wallet_transactions`
    ).first<Record<string, number>>(),
    withWithdrawalPayoutColumns((payout) =>
      db.prepare(
        `SELECT wt.*, u.email, u.username,
                w.id AS withdrawal_id, w.state AS withdrawal_state,
                w.needs_reconciliation AS withdrawal_needs_reconciliation,
                w.payout_reference AS withdrawal_payout_reference,
                w.declared_amount_iqd AS withdrawal_declared_iqd,
                w.fee_cents AS withdrawal_fee_cents,
                w.net_cents AS withdrawal_net_cents,
                w.destination_kind AS withdrawal_destination_kind,
                w.exchange_rate_snapshot AS withdrawal_rate_snapshot${withdrawalPayoutColumns(payout)},
                m.declared_amount_iqd AS deposit_declared_iqd
           FROM wallet_transactions wt
           LEFT JOIN users u ON u.id = wt.user_id
           LEFT JOIN wallet_withdrawals w ON w.tx_id = wt.id
           LEFT JOIN wallet_deposit_meta m ON m.tx_id = wt.id
          WHERE wt.status = 'pending' ORDER BY wt.created_at DESC LIMIT 10`
      ).all<Record<string, unknown>>()
    ),
    db.prepare("SELECT COUNT(*) AS n FROM community_requests WHERE status = 'open'").first<{ n: number }>(),
    /**
     * HOW MANY PEOPLE ARE WAITING ON US, on the dashboard the owner opens
     * first. The «الدعم والتذاكر» screen was added with its own queue and
     * nothing on the overview said a queue existed, so the only way to find
     * out whether anyone was waiting was to go and look.
     *
     * `open` and `waiting_staff` are the two states where the ball is on this
     * side of the desk (migration 0010). `waiting_customer` is deliberately
     * NOT counted — the shop has answered and is waiting on them — and
     * neither is `resolved`. A badge that counts tickets the shop cannot act
     * on is a badge people learn to ignore.
     */
    // Tickets, order-chat messages and complaints — the three queues of the
    // support console (worker/routes/adminChats.ts), counted by the one
    // function its badges use, so the tile and the sidebar cannot disagree.
    // The complaints figure follows the disputes desk (P1-02, DECISIONS row 261).
    canHandleDisputes(c.env, c.get('user')).then((complaints) => supportInboxCounts(db, complaints)),
    db.prepare('SELECT * FROM orders ORDER BY created_at DESC LIMIT 10').all<Record<string, unknown>>(),
  ]);

  // §11: revenue and wallet flow are MONEY figures, not cost (owner decision
  // 2): the owner and full-scope admins see them, an assistant admin sees the
  // operational counts only. `can_view_financials` here stays an alias of
  // MONEY for the overview's money tiles; the cost hint lives on publicUser.
  const money = canMoveMoney(c.env, c.get('user'));
  const byDay = new Map(dailyOrders.results.map((row) => [row.day, row]));
  // Both windows include quiet days. The average uses the same non-cancelled
  // orders as the IQD value, while the operational count covers every order.
  const windowEnding = (offset: number) => Array.from({ length: 30 }, (_, index) => {
    const day = baghdadDay(now, offset + index - 29);
    const row = byDay.get(day);
    return {
      day, orders: row?.orders ?? 0,
      ...(money ? { revenue_iqd: row?.revenue_iqd ?? 0, sales_orders: row?.sales_orders ?? 0 } : {}),
    };
  });
  return c.json({
    success: true,
    can_view_financials: money,
    can_move_money: money,
    daily_orders: windowEnding(0),
    previous_daily_orders: windowEnding(-30),
    stats: {
      orders_total: orders?.total ?? 0,
      orders_pending: orders?.pending ?? 0,
      orders_delivered: orders?.delivered ?? 0,
      ...(money ? { revenue_iqd: orders?.revenue_iqd ?? 0 } : {}),
      users_total: users?.total ?? 0,
      pro_subscribers: users?.pro ?? 0,
      plus_subscribers: users?.plus ?? 0,
      investors: users?.investors ?? 0,
      ...(money
        ? {
            incoming_usd_cents: wallet?.incoming_usd_cents ?? 0,
            outgoing_usd_cents: wallet?.outgoing_usd_cents ?? 0,
          }
        : {}),
      pending_wallet_requests: wallet?.pending ?? 0,
      open_community_requests: pendingCommunity?.n ?? 0,
      support_tickets_waiting: waitingTickets.tickets_waiting,
      support_chats_unread: waitingTickets.chats_unread,
      support_complaints_open: waitingTickets.complaints_open,
    },
    pending_wallet_requests: money
      ? pendingWallet.results.map((t) => ({
          ...walletTxPublic(t),
          ...withdrawalRef(t),
          ...depositRef(t),
          email: t.email,
          username: t.username,
        }))
      : [],
    recent_orders: recentOrders.results.map((o) => ({
      id: o.id,
      status: o.status,
      ...(money ? { total_iqd: o.total_iqd } : {}),
      created_at: o.created_at,
      user_id: o.user_id,
    })),
  });
});

// ---------------------------------------------------------------- telegram

/**
 * Verifies the Telegram integration end-to-end and reports honestly.
 *
 * 0080 — THE GATE IS THE ROUTER, NOT THE LEGACY PAIR. Before the admin bot
 * existed, "configured" meant `TELEGRAM_BOT_TOKEN && TELEGRAM_ADMIN_CHAT_ID`,
 * and the send was the customer bot posting into that one chat. Now the
 * destination comes from the ladder — the bound topic, then GENERAL, then that
 * legacy chat — so gating on the legacy pair would report the integration DEAD
 * the day the owner stops using the legacy chat, while it is in fact working
 * perfectly through @alilevobot.
 *
 * The response says WHICH rung carried it, because "it sent" and "it sent from
 * the fallback you thought you had retired" are different answers.
 */
adminRoutes.post('/telegram/test', async (c) => {
  const me = await telegramGetMe(c.env);
  const routed = await notifyAdminTopic(
    c.env,
    'general',
    '✅ Levonis: Telegram notifications are working (test message from the admin console).'
  );
  return c.json({
    success: true,
    // The CUSTOMER bot's own health — unchanged fields, unchanged meaning.
    tokenValid: me.ok,
    botUsername: me.username ?? null,
    chatConfigured: !!c.env.TELEGRAM_ADMIN_CHAT_ID,
    sent: routed.ok,
    // Which rung of the §9 ladder actually carried it, and which bot.
    delivered_via: routed.ok ? routed.destination.via : null,
    delivered_by: routed.ok ? routed.destination.bot : null,
    topic: routed.ok ? routed.destination.topicKey : null,
    reason: routed.ok ? null : routed.reason,
  });
});


// -------------------------------------------------- customer-channel tests

/**
 * SEND A REAL MESSAGE, AND SAY WHAT THE PROVIDER SAID.
 *
 * `/providers` reports whether the secrets are PRESENT. That is the question
 * nobody actually has: the owner wants to know whether an order confirmation
 * will arrive, and a key can be present and wrong, a Resend domain can be
 * unverified, a WhatsApp session can be logged out, and a staging allowlist
 * can be silently dropping every send. None of those show up as a missing
 * secret. Only a real send does.
 *
 * So this endpoint sends one, to a destination the ADMIN NAMES, and returns
 * the provider's own verdict instead of a green tick.
 *
 * WHY IT IS SAFE TO EXPOSE:
 *   * admin-only, and refused outright for a restricted (`assistant`) scope —
 *     a send costs money on email and costs WhatsApp quota, and on WhatsApp
 *     a burst is what gets a shop's number banned;
 *   * rate limited, per admin, hard;
 *   * the body is a fixed test message — nothing an admin types is
 *     transmitted, so this can never be turned into a relay for sending
 *     arbitrary text to arbitrary people;
 *   * every call is audited with a MASKED destination.
 *
 * The WhatsApp send goes DIRECT rather than through the outbox: a test whose
 * answer arrives fifteen minutes later in a cron is not a test.
 */
adminRoutes.post('/providers/test', async (c) => {
  const adminUser = c.get('user')!;
  // MONEY scope, owner folded in: a test send costs money and quota. The
  // owner passes whatever their row's scope says (the 0177 promotion trigger
  // can leave 'assistant' on a bootstrapped owner).
  if (!canMoveMoney(c.env, adminUser)) {
    throw new HttpError(403, 'A restricted admin account cannot send provider tests', 'SCOPE_FORBIDDEN');
  }
  // Deliberately tight. Each call is a real message to a real person and, on
  // WhatsApp, a slot out of a quota that can be as small as one per five
  // seconds.
  await rateLimit(c, 'provider-test', 6, 900);

  const body = await c.req.json().catch(() => ({}));
  const channel = oneOf(body.channel, 'channel', ['email', 'whatsapp', 'telegram', 'meta'] as const);

  if (channel === 'meta') {
    // Not a message: a read of the dataset with the token (checkMetaCapi), so
    // nothing is sent to anyone and no event is counted. Meta's own verdict
    // comes back — code 190 is an invalid or expired token.
    const [r, lastSend] = await Promise.all([checkMetaCapi(c.env), readMetaLastSend(c.env)]);
    await audit(c.env.DB, adminUser.id, 'provider.test', 'channel:meta', {
      ok: r.ok,
      status: r.status,
      code: r.error?.code ?? null,
      quality: r.quality.ok,
      identified: !!r.identity,
    });
    const refused = (e: MetaError | null, status: number | null) =>
      `refused (${status ?? 'no answer'}${e?.code != null ? `, code ${e.code}` : ''}${e?.subcode != null ? `/${e.subcode}` : ''}): ${e?.message ?? ''}`;
    // Four facts, in the order the owner acts on them: whose token it is, the
    // dataset, the quality API, and what Meta said to the last real event.
    const parts = r.configured
      ? [
          r.identity ? `token of "${r.identity.name || 'unnamed'}" (${r.identity.id})` : `token not accepted: ${refused(r.identityError, null)}`,
          r.error ? `dataset ${META_DATASET_ID} ${refused(r.error, r.status)}` : `dataset ${META_DATASET_ID} readable${r.datasetName ? ` ("${r.datasetName}")` : ''}`,
          r.quality.ok ? 'quality API readable' : `quality API ${refused(r.quality.error, r.quality.status)}`,
          lastSend
            ? lastSend.ok
              ? `last real event ${lastSend.at}: accepted`
              : `last real event ${lastSend.at}: ${refused(lastSend.error, lastSend.status)}`
            : 'no real event recorded yet',
          ...(r.testMode ? ['TEST MODE: events go to Test events only'] : []),
        ]
      : [];
    return c.json({
      success: true,
      channel,
      sent: r.ok,
      detail: r.configured ? parts.join(' · ') : 'META_CAPI_NOT_CONFIGURED',
    });
  }

  const stamp = new Date().toISOString();
  const text =
    `LEVONIS\n` +
    `رسالة اختبار من لوحة التحكم — القناة تعمل.\n` +
    `Test message from the admin console — this channel is working.\n` +
    `${stamp}`;

  if (channel === 'telegram') {
    // Telegram's destination is not a free-text field: it is the admin group
    // the bot is already bound to. /telegram/test is the older, richer
    // version of this and stays; this branch exists so one endpoint answers
    // "does each channel work" in the same shape.
    const routed = await notifyAdminTopic(c.env, 'general', text);
    await audit(c.env.DB, adminUser.id, 'provider.test', 'channel:telegram', {
      ok: routed.ok,
      via: routed.ok ? routed.destination.via : null,
    });
    return c.json({
      success: true,
      channel,
      sent: routed.ok,
      detail: routed.ok ? `delivered via ${routed.destination.via}` : routed.reason,
    });
  }

  if (channel === 'email') {
    if (!emailConfigured(c.env)) {
      return c.json({ success: true, channel, sent: false, detail: 'EMAIL_NOT_CONFIGURED' });
    }
    const to = email(body.to);
    // A fresh key every time: the point of a test is that it actually leaves,
    // and Resend would deduplicate a repeat of the same Idempotency-Key.
    const sent = await sendEmailNow(
      c.env,
      to,
      'LEVONIS — email channel test',
      `<p style="font-family:Arial,sans-serif">${escapeHtml(text).replace(/\n/g, '<br>')}</p>`,
      text
    );
    await audit(c.env.DB, adminUser.id, 'provider.test', 'channel:email', { ok: sent, to: maskEmailForAudit(to) });
    return c.json({
      success: true,
      channel,
      sent,
      // The one failure an operator will hit and not understand on their own.
      detail: sent
        ? 'accepted by Resend — acceptance is not delivery; check the inbox'
        : 'Resend refused it, or EMAIL_ALLOWED_RECIPIENTS excluded this address (see the Worker log)',
    });
  }

  if (!wasenderConfigured(c.env)) {
    return c.json({ success: true, channel, sent: false, detail: 'WHATSAPP_NOT_CONFIGURED' });
  }
  const raw = str(body.to, 'to', { min: 4, max: 32 });
  const phone = normalizePhone(raw);
  if (!phone) throw badRequest('This phone number is not valid', 'PHONE_INVALID');
  const res = await sendWhatsAppText(c.env, phone, text);
  await audit(c.env.DB, adminUser.id, 'provider.test', 'channel:whatsapp', {
    ok: res.ok,
    to: maskPhone(phone),
    error: res.ok ? null : res.error,
  });
  return c.json({
    success: true,
    channel,
    sent: res.ok,
    // `in_progress` is the provider's own word for accepted-not-delivered.
    detail: res.ok
      ? `accepted by WasenderAPI (status: ${res.status ?? 'unknown'}) — acceptance is not delivery`
      : `${res.error}${res.detail ? `: ${res.detail}` : ''}`,
    ...(res.ok ? {} : { retry_after_seconds: res.retry_after_seconds ?? null }),
  });
});

/** Masked for the audit row: staff read these, and an audit table should not
 *  double as an address book. */
function maskEmailForAudit(address: string): string {
  const at = address.indexOf('@');
  if (at <= 0) return '***';
  return `${address.slice(0, 1)}${'*'.repeat(Math.max(2, at - 1))}${address.slice(at)}`;
}

// ---------------------------------------------------------------- users

/**
 * THE MEMBERS LIST (rebuilt with the users screen, 2026-12-14).
 *
 * Backward compatible: `search`, `limit`, `offset` and every row field the old
 * table read are unchanged. New, all optional:
 *
 *   search       also an exact account id, and a phone number by its digits
 *                (4+ digits; a leading 0 and Arabic digits are accepted)
 *   role         customer | merchant | admin | assistant | full
 *   tier         free | plus | pro | prime — the LIVE membership, not the
 *                `users.membership_tier` cache (audit R2)
 *   membership   active | expired | pending_launch | expiring (with expiry_days)
 *   verified     yes | no (email)
 *   restricted   yes | no (an active restriction case)
 *   investor     yes | no
 *   has_balance  yes — money scope only (a filter by balance tells who holds
 *                money, so an assistant is refused rather than answered)
 *   joined_from / joined_to   Baghdad days (YYYY-MM-DD), inclusive
 *   sort         new (default) | old | name
 *
 * `total` now counts what MATCHES (the old chip said «1,234 members» while 3
 * matched); `total_all` is every account. The page's rows carry the live
 * membership, the phone, whether the email is verified, the active
 * restriction count and the newest stored sign-in — read for the page's ids
 * only, never for the whole table. No money is read or returned here.
 */
const USER_ROLE_FILTERS = ['customer', 'merchant', 'admin', 'assistant', 'full'] as const;
const USER_TIER_FILTERS = ['free', 'plus', 'pro', 'prime'] as const;
const USER_MEMBERSHIP_FILTERS = ['active', 'expired', 'pending_launch', 'expiring'] as const;
const USER_SORTS = ['new', 'old', 'name'] as const;
const YES_NO = ['yes', 'no'] as const;
/** D1 refuses more than 100 bound parameters in one statement. */
const USERS_IN_CHUNK = 90;

/** A Baghdad day's first instant, as the ISO text `users.created_at` is stored in. */
function baghdadDayStartIso(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) - BAGHDAD_OFFSET_MS).toISOString();
}

adminRoutes.get('/users', async (c) => {
  const q = c.req.query();
  const search = str(q.search, 'search', { max: 100, required: false });
  const limit = int(q.limit, 'limit', { min: 1, max: 100, def: 50 });
  const offset = int(q.offset, 'offset', { min: 0, max: 100_000, def: 0 });
  const role = q.role ? oneOf(q.role, 'role', USER_ROLE_FILTERS) : null;
  const tier = q.tier ? oneOf(q.tier, 'tier', USER_TIER_FILTERS) : null;
  const membership = q.membership ? oneOf(q.membership, 'membership', USER_MEMBERSHIP_FILTERS) : null;
  const expiryDays = int(q.expiry_days, 'expiry_days', { min: 1, max: 365, def: 30 });
  const verified = q.verified ? oneOf(q.verified, 'verified', YES_NO) : null;
  const restricted = q.restricted ? oneOf(q.restricted, 'restricted', YES_NO) : null;
  const investor = q.investor ? oneOf(q.investor, 'investor', YES_NO) : null;
  const hasBalance = q.has_balance ? oneOf(q.has_balance, 'has_balance', ['yes'] as const) : null;
  const joinedFrom = q.joined_from ? q.joined_from : null;
  const joinedTo = q.joined_to ? q.joined_to : null;
  if (joinedFrom && !isDay(joinedFrom)) throw badRequest('joined_from must be a day (YYYY-MM-DD)');
  if (joinedTo && !isDay(joinedTo)) throw badRequest('joined_to must be a day (YYYY-MM-DD)');
  const sort = q.sort ? oneOf(q.sort, 'sort', USER_SORTS) : 'new';
  // Who holds money is money: refused, not silently ignored (an unfiltered
  // answer would read as «nobody has a balance»).
  if (hasBalance) assertFinancialScope(c);

  const nowIso = new Date().toISOString();
  const conds: string[] = [];
  const params: unknown[] = [];
  if (search) {
    const like = likePattern(search);
    const parts = [sqlLikeClause(['email', 'username', 'name']), 'id = ?'];
    params.push(like, like, like, search);
    const digits = search
      .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
      .replace(/\D/g, '')
      .replace(/^0+/, '');
    if (digits.length >= 4 && /^[+\d\s()\-٠-٩]+$/.test(search)) {
      parts.push("phone_e164 LIKE ? ESCAPE '\\'");
      params.push(likePattern(digits));
    }
    conds.push(`(${parts.join(' OR ')})`);
  }
  if (role === 'customer' || role === 'merchant' || role === 'admin') {
    conds.push('role = ?');
    params.push(role);
  } else if (role === 'assistant') {
    conds.push("role = 'admin' AND admin_scope IS NOT NULL AND admin_scope <> 'full'");
  } else if (role === 'full') {
    conds.push("role = 'admin' AND (admin_scope IS NULL OR admin_scope = 'full')");
  }
  // A LIVE membership: active and not past its end, or bought before launch.
  const live = "((m.state = 'active' AND (m.expires_at IS NULL OR m.expires_at >= ?)) OR m.state = 'prepaid_pending_launch')";
  if (tier === 'free') {
    conds.push(`NOT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = users.id AND ${live})`);
    params.push(nowIso);
  } else if (tier) {
    conds.push(`EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = users.id AND m.tier = ? AND ${live})`);
    params.push(tier, nowIso);
  }
  if (membership === 'active') {
    conds.push("EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = users.id AND m.state = 'active' AND (m.expires_at IS NULL OR m.expires_at >= ?))");
    params.push(nowIso);
  } else if (membership === 'pending_launch') {
    conds.push("EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = users.id AND m.state = 'prepaid_pending_launch')");
  } else if (membership === 'expired') {
    conds.push(
      `NOT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = users.id AND ${live})
       AND EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = users.id AND (m.state = 'expired' OR (m.state = 'active' AND m.expires_at < ?)))`
    );
    params.push(nowIso, nowIso);
  } else if (membership === 'expiring') {
    conds.push("EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = users.id AND m.state = 'active' AND m.expires_at >= ? AND m.expires_at <= ?)");
    params.push(nowIso, new Date(Date.now() + expiryDays * 86_400_000).toISOString());
  }
  if (verified) conds.push(verified === 'yes' ? 'email_verified_at IS NOT NULL' : 'email_verified_at IS NULL');
  if (restricted) {
    conds.push(`${restricted === 'yes' ? '' : 'NOT '}EXISTS (SELECT 1 FROM restriction_cases r WHERE r.user_id = users.id AND r.state = 'active')`);
  }
  if (investor) conds.push(investor === 'yes' ? 'is_investor = 1' : 'COALESCE(is_investor, 0) = 0');
  if (hasBalance) {
    const sum = (currency: string) =>
      `(SELECT COALESCE(SUM(CASE WHEN w.type = 'deposit' THEN w.amount ELSE -w.amount END), 0)
          FROM wallet_transactions w WHERE w.user_id = users.id AND w.status = 'approved' AND w.currency = '${currency}') > 0`;
    conds.push(`(${sum('USD')} OR ${sum('POINT')})`);
  }
  if (joinedFrom) {
    conds.push('created_at >= ?');
    params.push(baghdadDayStartIso(joinedFrom));
  }
  if (joinedTo) {
    conds.push('created_at < ?');
    params.push(baghdadDayStartIso(addDays(joinedTo, 1)));
  }
  const where = conds.length ? ` WHERE ${conds.join(' AND ')}` : '';
  const order =
    sort === 'old' ? 'created_at ASC, id ASC' : sort === 'name' ? 'name COLLATE NOCASE ASC, created_at DESC' : 'created_at DESC, id DESC';

  const [{ results }, total, totalAll] = await Promise.all([
    c.env.DB
      .prepare(
        `SELECT id, email, username, name, role, is_investor, membership_tier,
                admin_scope, subscription_plan, subscription_expiry, created_at,
                phone_e164, email_verified_at
           FROM users${where} ORDER BY ${order} LIMIT ? OFFSET ?`
      )
      .bind(...params, limit, offset)
      .all<{ id: string; role: string; email: string; email_verified_at: string | null }>(),
    c.env.DB.prepare(`SELECT COUNT(*) AS n FROM users${where}`).bind(...params).first<{ n: number }>(),
    conds.length ? c.env.DB.prepare('SELECT COUNT(*) AS n FROM users').first<{ n: number }>() : Promise.resolve(null),
  ]);
  const rows = results ?? [];

  // The page's own facts, for its ids only (≤ 100, in chunks under D1's bind ceiling).
  const ids = rows.map((r) => r.id);
  const memberships = new Map<string, { tier: string; state: string; expires_at: string | null }>();
  const restrictions = new Map<string, number>();
  const lastSeen = new Map<string, string>();
  for (let i = 0; i < ids.length; i += USERS_IN_CHUNK) {
    const part = ids.slice(i, i + USERS_IN_CHUNK);
    const marks = part.map(() => '?').join(',');
    const [m, r, s] = await Promise.all([
      c.env.DB
        .prepare(
          `SELECT u.id AS user_id, m.tier, m.state, m.expires_at
             FROM users u
             JOIN memberships m ON m.id = (
               SELECT mm.id FROM memberships mm WHERE mm.user_id = u.id
                ORDER BY CASE mm.state WHEN 'active' THEN 0 WHEN 'prepaid_pending_launch' THEN 1 ELSE 2 END,
                         CASE mm.tier WHEN 'pro' THEN 0 ELSE 1 END,
                         mm.created_at DESC
                LIMIT 1)
            WHERE u.id IN (${marks})`
        )
        .bind(...part)
        .all<{ user_id: string; tier: string; state: string; expires_at: string | null }>(),
      c.env.DB
        .prepare(`SELECT user_id, COUNT(*) AS n FROM restriction_cases WHERE state = 'active' AND user_id IN (${marks}) GROUP BY user_id`)
        .bind(...part)
        .all<{ user_id: string; n: number }>(),
      c.env.DB
        .prepare(`SELECT user_id, MAX(created_at) AS at FROM sessions WHERE user_id IN (${marks}) GROUP BY user_id`)
        .bind(...part)
        .all<{ user_id: string; at: string | null }>(),
    ]);
    for (const x of m.results ?? []) memberships.set(x.user_id, { tier: x.tier, state: x.state, expires_at: x.expires_at ?? null });
    for (const x of r.results ?? []) restrictions.set(x.user_id, Number(x.n) || 0);
    for (const x of s.results ?? []) if (x.at) lastSeen.set(x.user_id, x.at);
  }

  // `is_owner` beside each row (the lookup and the detail already say it), so
  // the table can tell the main admin from a «كامل (بلا تكاليف)» admin: the
  // owner sees cost, a full admin never does (owner decision 2).
  const users = rows.map((u) => {
    const m = memberships.get(u.id);
    return {
      ...u,
      is_owner: u.role === 'admin' && isOwner(c.env, u),
      email_verified: isStamped(u.email_verified_at),
      membership: m
        ? { tier: m.tier, state: m.state === 'active' && m.expires_at && m.expires_at < nowIso ? 'expired' : m.state, expires_at: m.expires_at }
        : null,
      active_restrictions: restrictions.get(u.id) ?? 0,
      last_seen_at: lastSeen.get(u.id) ?? null,
    };
  });
  const matched = total?.n ?? 0;
  return c.json({
    success: true,
    users,
    total: matched,
    total_all: totalAll ? totalAll.n : matched,
    has_more: offset + users.length < matched,
    can_filter_balance: canMoveMoney(c.env, c.get('user')),
  });
});

/**
 * ONE ACCOUNT, NAMED BEFORE IT IS CHANGED — the lookup behind the «مساعد» grant.
 *
 * `GET /users?search=` already exists, and it is the wrong tool for this job
 * twice over.
 *
 *   IT RETURNS A LIST. «أريد وضع مساعد للأدمن عن طريق الايميل» is an act
 *   against exactly ONE account. An admin who types an address, is handed four
 *   near-matches and grants the console to the wrong row has put an outsider
 *   inside the admin panel, and nothing downstream catches that — the grant is
 *   valid, it is simply on the wrong person.
 *
 *   ITS PATTERN IS TRUNCATED. `likePattern` caps at 50 BYTES because that is
 *   D1's hard limit on a LIKE/GLOB pattern. A long address is silently cut and
 *   then matches a PREFIX, which is precisely the near-miss above.
 *
 * So this is an EQUALITY match on the stored address, which is also the only
 * comparison that can use the UNIQUE index on the column. `users.email` is
 * stored lowercased (migrations/0001_init.sql:15) and `email()` lowercases
 * what was typed, so the two meet without wrapping the column in a function.
 *
 * IT ANSWERS WITH IDENTITY ONLY: who this is, what they already are, and
 * whether they are the owner. No money and no counts — this is the
 * confirmation step of a grant, not a member profile, and the smaller the
 * answer the less an assistant can learn by guessing addresses.
 */
adminRoutes.get('/users/lookup', async (c) => {
  const target = await c.env.DB
    .prepare(
      `SELECT id, email, username, name, role, admin_scope, membership_tier, created_at
         FROM users WHERE email = ?`
    )
    .bind(email(c.req.query('email')))
    .first<{
      id: string;
      email: string;
      username: string | null;
      name: string;
      role: string;
      admin_scope: string | null;
      membership_tier: string | null;
      created_at: string;
    }>();
  if (!target) throw notFound('No account with that email address');
  return c.json({
    success: true,
    user: {
      id: target.id,
      email: target.email,
      username: target.username,
      name: target.name,
      role: target.role,
      // NORMALISED, NOT RAW. `normalizeAdminScope` is what every authorization
      // decision reads (an unrecognised value resolves to the LEAST privilege),
      // so the screen that is about to change this value must be looking at the
      // same interpretation — otherwise the panel could show "full" for a row
      // the server already treats as restricted.
      admin_scope: normalizeAdminScope(target.admin_scope),
      membership_tier: target.membership_tier ?? 'free',
      created_at: target.created_at,
      // The owner can never be demoted or restricted (adminScope.ts). Saying so
      // HERE means the screen can explain why the control is unavailable rather
      // than letting the admin press it and collect a 403.
      is_owner: isOwner(c.env, target),
      is_self: target.id === c.get('user')!.id,
    },
  });
});

/**
 * THE MEMBER DETAIL — «عند الضغط على مستخدم أريدها نافذة منبثقة ... وأريد
 * ترتيب أكثر وإضافة تفاصيل أكثر».
 *
 * The users table carries six columns; an owner deciding anything about a
 * person needs more than that, and until now the only way to get it was to
 * leave the page. This gathers what the panel already stores about one account
 * into a single answer, organised by the question it answers rather than by the
 * table it came from.
 *
 * ---------------------------------------------------------------------------
 * THE FINANCIAL GATE IS THE POINT OF THIS HANDLER, not a detail of it.
 *
 * Mandate §11: «cost وجميع تفاصيل الربح متاحة فقط للمالك/الدور المالي. مساعد
 * الأدمن العادي لا يراها في API ولا في HTML ولا في export».
 *
 * LIFETIME VALUE IS MONEY. So is a wallet balance, so is a BNPL credit limit
 * and so is an outstanding debt. An assistant must not receive any of them —
 * and "must not receive" means they are ABSENT FROM THE RESPONSE, not hidden by
 * the client. The strongest possible form of that is what is implemented here:
 * the financial statements are NEVER EXECUTED for a restricted admin. There is
 * no object to forget to strip, because the numbers were never read out of D1.
 *
 * They are also grouped under ONE key, `financial`. A flat payload invites the
 * next person to add `lifetime_value_iqd` beside `orders_total` and ship a leak;
 * a payload where every money figure lives in one object that is either present
 * or absent makes the mistake visible at the point it is made.
 *
 * WHAT STAYS OPERATIONAL. An order COUNT, a KYC state, a restriction, a
 * notification channel and a BNPL account STATE are operations — the work an
 * assistant exists to do. Counting orders is not reading profit. The credit
 * LIMIT attached to that BNPL state is money and is therefore on the other side
 * of the fence, which is why the two are split rather than returned together.
 *
 * ---------------------------------------------------------------------------
 * NO DAY BOUNDARY IS COMPUTED HERE, deliberately. Every timestamp below is
 * returned as the stored ISO instant and formatted by the client. The moment
 * this handler buckets anything by DAY it must go through
 * worker/lib/baghdadTime.ts, because `date('now')` is UTC and Baghdad is UTC+3
 * — for three hours every night SQLite's idea of "today" is yesterday's.
 *
 * Every optional feature's read is wrapped in `degradeIfSchemaMissing`: a
 * deployment whose D1 has not taken 0092 yet must still be able to open a
 * member, not 500 on a table that this screen merely decorates.
 */
adminRoutes.get('/users/:id/detail', async (c) => {
  const admin = c.get('user')!;
  const id = str(c.req.param('id'), 'id', { min: 1, max: 60 });
  // MONEY, not cost: lifetime value, wallet and BNPL limit are what the member
  // sees too. `can_view_financials` in this response is an alias of money.
  const financial = canMoveMoney(c.env, admin);
  // Identity state and address review are the KYC desk's (P1-02, DECISIONS
  // row 261; acceptance 07): outside it kyc_cases is not read, `kyc` is
  // absent, and the address card names only the current approved version.
  const kycDesk = await canReviewKyc(c.env, admin);

  const row = await c.env.DB
    .prepare(
      `SELECT id, email, username, name, role, is_investor, membership_tier, admin_scope,
              subscription_plan, subscription_expiry, subscription_days, locale, country,
              phone_e164, email_verified_at, onboarding_state, checkin_streak,
              created_at, updated_at
         FROM users WHERE id = ?`
    )
    .bind(id)
    .first<Record<string, unknown>>();
  if (!row) throw notFound('User not found');

  /**
   * `Promise.all` OF INDEPENDENT READS, NOT `DB.batch`.
   *
   * `batch` exists to make several WRITES atomic — it opens a transaction, and
   * these are five aggregates over five unrelated tables with nothing to make
   * atomic. Using it here would buy a transaction nobody needs and would cost
   * the ability to test this handler at all: the repository's SQLite adapter
   * (tests/fixtures/d1.ts) implements `batch` through `run()`, which returns no
   * rows for a SELECT, so a read batch is invisible to every route test in this
   * project. A read that cannot be tested is a read that will silently rot.
   *
   * Five bound parameters in total, nowhere near D1's refusal at 100 — the
   * limit that forces the 90-row chunks in worker/lib/stockAlerts.ts is about
   * batching many ROWS, and this is a fixed set of aggregates.
   */
  const [orders, session, kyc, restrictions, address] = await Promise.all([
    c.env.DB.prepare(
      `SELECT COUNT(*) AS orders_total,
              COALESCE(SUM(CASE WHEN status = 'delivered' THEN 1 ELSE 0 END), 0) AS orders_delivered,
              COALESCE(SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END), 0) AS orders_cancelled,
              COALESCE(SUM(CASE WHEN status IN ('pending','confirmed','processing','shipped') THEN 1 ELSE 0 END), 0) AS orders_open,
              MAX(created_at) AS last_order_at
         FROM orders WHERE user_id = ?`
    ).bind(id).first<Record<string, unknown>>(),
    // LAST SIGN-IN IS A FLOOR, NOT A FACT, and the field name says so. Sessions
    // are deleted when they expire or when the person signs out, so the newest
    // surviving row is the newest sign-in WE STILL HOLD. Reporting it as
    // "last seen" would quietly turn a swept table into "never signed in".
    c.env.DB.prepare(
      `SELECT MAX(created_at) AS newest_session_at,
              COALESCE(SUM(CASE WHEN expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now') THEN 1 ELSE 0 END), 0) AS live_sessions
         FROM sessions WHERE user_id = ?`
    ).bind(id).first<Record<string, unknown>>(),
    // STATES ONLY. The encrypted identity evidence opens exclusively from the
    // dedicated KYC review surface; a member card is not a place to decrypt an
    // identity document into. Read only for the KYC desk.
    kycDesk
      ? c.env.DB.prepare(
          `SELECT state, reason, submitted_at, decided_at, created_at
             FROM kyc_cases WHERE user_id = ? ORDER BY created_at DESC LIMIT 1`
        ).bind(id).first<Record<string, unknown>>()
      : Promise.resolve(null),
    c.env.DB.prepare(
      `SELECT id, kind, case_type, state, reason, benefit_flags, opened_at, resolved_at
         FROM restriction_cases WHERE user_id = ?
        ORDER BY (state = 'active') DESC, opened_at DESC LIMIT 20`
    ).bind(id).all<Record<string, unknown>>(),
    // `requested_at`/`approved_at`, not `created_at` — approved_addresses is
    // VERSIONED and immutable (a change request creates a new row), so the two
    // dates are the two halves of the staff act: when the member asked and when
    // staff signed it off. They are aliased so the client reads one shape.
    c.env.DB.prepare(
      `SELECT version, state, requested_at, approved_at FROM approved_addresses
        WHERE user_id = ?${kycDesk ? '' : " AND state = 'approved'"} ORDER BY version DESC LIMIT 1`
    ).bind(id).first<Record<string, unknown>>(),
  ]);

  const channels = await degradeIfSchemaMissing(
    'user notification channels (0092)',
    async () =>
      (
        await c.env.DB
          .prepare(
            `SELECT channel, enabled, is_primary, updated_at
               FROM user_notification_channels WHERE user_id = ? ORDER BY channel`
          )
          .bind(id)
          .all<{ channel: string; enabled: number; is_primary: number; updated_at: string }>()
      ).results ?? [],
    [] as Array<{ channel: string; enabled: number; is_primary: number; updated_at: string }>
  );

  const bnpl = await degradeIfSchemaMissing(
    'bnpl account (0002)',
    () =>
      c.env.DB
        .prepare('SELECT state, credit_limit_iqd, created_at FROM bnpl_accounts WHERE user_id = ?')
        .bind(id)
        .first<{ state: string; credit_limit_iqd: number; created_at: string }>(),
    null
  );

  const restrictionRows = (restrictions.results ?? []) as Array<Record<string, unknown>>;
  const kycRow = kyc;
  const orderRow = orders ?? {};
  const sessionRow = session ?? {};
  const addressRow = address;

  const member = {
    identity: {
      id: row.id,
      email: row.email,
      username: row.username,
      name: row.name,
      role: row.role,
      admin_scope: normalizeAdminScope(row.admin_scope),
      is_owner: isOwner(c.env, row as { email: string }),
      is_self: row.id === admin.id,
      // The stored number, unmasked: this is the admin panel's own member
      // record and support has to be able to CALL the person. The customer's
      // own /api/auth/me masks it; that is a different audience.
      phone_e164: row.phone_e164 ?? null,
      country: row.country ?? null,
      locale: row.locale,
      email_verified_at: row.email_verified_at ?? null,
      onboarding_state: row.onboarding_state ?? null,
      created_at: row.created_at,
      updated_at: row.updated_at,
    },
    membership: {
      tier: row.membership_tier ?? 'free',
      legacy_plan: row.subscription_plan,
      expiry: Number(row.subscription_expiry) || 0,
      term_days: Number(row.subscription_days) || 0,
      is_investor: Boolean(row.is_investor),
      checkin_streak: Number(row.checkin_streak) || 0,
    },
    activity: {
      orders_total: Number(orderRow.orders_total) || 0,
      orders_delivered: Number(orderRow.orders_delivered) || 0,
      orders_cancelled: Number(orderRow.orders_cancelled) || 0,
      orders_open: Number(orderRow.orders_open) || 0,
      last_order_at: (orderRow.last_order_at as string | null) ?? null,
      newest_session_at: (sessionRow.newest_session_at as string | null) ?? null,
      live_sessions: Number(sessionRow.live_sessions) || 0,
    },
    ...(kycDesk
      ? {
          kyc: kycRow
            ? {
                state: kycRow.state,
                reason: kycRow.reason,
                submitted_at: kycRow.submitted_at ?? null,
                decided_at: kycRow.decided_at ?? null,
              }
            : null,
        }
      : {}),
    restrictions: restrictionRows.map((r) => ({
      id: r.id,
      kind: r.kind,
      case_type: r.case_type ?? '',
      state: r.state,
      reason: r.reason,
      benefit_flags: safeParse<string[]>(r.benefit_flags, []),
      opened_at: r.opened_at,
      resolved_at: r.resolved_at ?? null,
    })),
    active_restrictions: restrictionRows.filter((r) => r.state === 'active').length,
    channels: channels.map((ch) => ({
      channel: ch.channel,
      enabled: Boolean(ch.enabled),
      is_primary: Boolean(ch.is_primary),
      updated_at: ch.updated_at,
    })),
    approved_address: addressRow
      ? {
          version: Number(addressRow.version) || 0,
          state: addressRow.state,
          requested_at: (addressRow.requested_at as string | null) ?? null,
          approved_at: (addressRow.approved_at as string | null) ?? null,
        }
      : null,
    // The STATE is operational — support has to know whether BNPL is live for
    // this member. The credit LIMIT that goes with it is money and is on the
    // other side of the gate below.
    bnpl_state: bnpl?.state ?? 'none',
  };

  if (!financial) {
    // §11 in its strongest form: nothing financial was ever read, so there is
    // nothing here to strip, to forget to strip, or to find in the raw JSON.
    return c.json({ success: true, can_view_financials: false, can_move_money: false, member });
  }

  const [value, wallet, walletDust, exchangeRateSetting, outstanding] = await Promise.all([
    c.env.DB
      .prepare(
        // A CANCELLED ORDER IS NOT LIFETIME VALUE. Including it would inflate
        // every member's worth by everything they ever changed their mind
        // about, and the owner would be reading a number that no money ever
        // matched. `delivered_iqd` is the conservative floor beside it: money
        // that actually completed its journey.
        `SELECT COALESCE(SUM(CASE WHEN status <> 'cancelled' THEN total_iqd ELSE 0 END), 0) AS lifetime_iqd,
                COALESCE(SUM(CASE WHEN status = 'delivered' THEN total_iqd ELSE 0 END), 0) AS delivered_iqd
           FROM orders WHERE user_id = ?`
      )
      .bind(id)
      .first<{ lifetime_iqd: number; delivered_iqd: number }>(),
    /**
     * THE BALANCE THE MEMBER SEES, NOT THE SETTLED SUM CONVERTED.
     *
     * This read `getBalances` — the SETTLED cents, holds not subtracted — and
     * the screen converted them at today's rate: a member who typed 50,000 د.ع
     * read 49,994 here while their own wallet said 50,000, and a member with
     * a withdrawal on hold read money they cannot spend. It is now the same
     * two numbers GET /api/wallet serves: the SPENDABLE cents, and their
     * dinars from `walletIqdAvailable` (migration 0108).
     */
    getAvailableBalances(c.env, id),
    readWalletDust(c.env.DB, id),
    getOfficialUsdRate(c.env.DB),
    degradeIfSchemaMissing('bnpl ledger (0002)', () => bnplOutstanding(c.env.DB, id), 0),
  ]);

  return c.json({
    success: true,
    can_view_financials: true,
    can_move_money: true,
    member,
    financial: {
      lifetime_value_iqd: Number(value?.lifetime_iqd) || 0,
      delivered_value_iqd: Number(value?.delivered_iqd) || 0,
      wallet_usd_cents: wallet.usd_cents_available,
      wallet_iqd: walletIqdAvailable(wallet.usd_cents_available, walletDust.dust_iqd, Number(exchangeRateSetting) || 0),
      wallet_points: wallet.points_available,
      bnpl_credit_limit_iqd: Number(bnpl?.credit_limit_iqd) || 0,
      bnpl_outstanding_iqd: outstanding,
    },
  });
});

adminRoutes.patch('/users/:id', limitRoute('admin-user-patch', 60), async (c) => {
  const admin = c.get('user')!;
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => ({}));
  const target = await c.env.DB
    .prepare('SELECT id, role, email, is_investor, admin_scope FROM users WHERE id = ?')
    .bind(id)
    .first<{ id: string; role: string; email: string; is_investor: number; admin_scope: string | null }>();
  if (!target) throw notFound('User not found');

  // Validate first, decide second, write third. Every value below is checked
  // before the single authorization decision so the refusal reflects what was
  // actually asked for, not what the parser made of it.
  const role = body.role === undefined ? undefined : oneOf(body.role, 'role', ['customer', 'merchant', 'admin'] as const);
  const isInvestor = body.is_investor === undefined ? undefined : Boolean(body.is_investor);
  // Why the change was made (the users screen asks for it before every role or
  // investor change, 2026-12-14). Optional on the wire so an older caller still
  // works; when sent it is kept in the audit row.
  const reason = str(body.reason, 'reason', { max: 300, required: false });
  const scope = body.admin_scope === undefined ? undefined : normalizeAdminScope(body.admin_scope);

  // Who may change whom — worker/lib/adminScope.ts (owner decision 2): every
  // new admin starts as an assistant; only the owner widens a scope or
  // changes investor status; the owner can never be demoted or restricted;
  // nobody demotes themselves; and a value equal to the stored one is not an
  // attempt, because the panel echoes the whole row on every save.
  const changes = { role, is_investor: isInvestor, admin_scope: scope };
  const refusal = userPatchRefusal(c.env, admin, target, changes);
  if (refusal) throw new HttpError(refusal.status, refusal.message, refusal.code);
  // Widening a scope is the owner's act and needs a sign-in younger than ten
  // minutes: a stolen cookie must not be able to mint money access.
  if (userPatchElevates(target, changes)) requireFreshSession(c);

  const promotion = target.role !== 'admin' && role === 'admin';
  const updates: string[] = [];
  const params: unknown[] = [];
  if (role !== undefined) {
    updates.push('role = ?');
    params.push(role);
  }
  // EVERY NEW ADMIN STARTS AS AN ASSISTANT, written by the route as well as by
  // the 0177 trigger, so it holds on a database the migration has not reached.
  if (promotion) updates.push("admin_scope = 'assistant'");
  // Admins set the tier through membership_tier; subscription_plan is kept in
  // sync for its legal domain only (a PRIME member is 'free' there — see
  // migration 0018). getTierStatus overwrites both from the memberships
  // ledger on the member's next request, so this is an override, not a
  // substitute for issuing a membership.
  if (body.membership_tier !== undefined || body.subscription_plan !== undefined) {
    const tier = oneOf(
      body.membership_tier ?? body.subscription_plan,
      'membership_tier',
      ['free', 'plus', 'pro', 'prime'] as const
    );
    updates.push('membership_tier = ?');
    params.push(tier);
    updates.push('subscription_plan = ?');
    params.push(tier === 'prime' ? 'free' : tier);
  }
  if (isInvestor !== undefined) {
    updates.push('is_investor = ?');
    params.push(isInvestor ? 1 : 0);
  }
  if (updates.length === 0 && scope === undefined) throw badRequest('Nothing to update');
  /**
   * THE ROLE AND THE SCOPE ARE TWO STATEMENTS IN ONE BATCH (critique D5).
   *
   * The promotion trigger is AFTER UPDATE OF role: a single statement setting
   * role and admin_scope together would have its scope overwritten by the
   * trigger the moment it landed, and the response would claim a scope the
   * row does not hold. The role statement goes first; the scope statement
   * (an owner elevation in the same request, a restriction, or a scope sent
   * with a demotion) touches only admin_scope, so the trigger does not fire
   * again.
   */
  const statements: D1PreparedStatement[] = [];
  if (updates.length) {
    statements.push(
      c.env.DB.prepare(`UPDATE users SET ${updates.join(', ')}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`).bind(
        ...params,
        id
      )
    );
  }
  if (scope !== undefined) {
    statements.push(
      c.env.DB.prepare("UPDATE users SET admin_scope = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").bind(scope, id)
    );
  }
  await c.env.DB.batch(statements);
  /**
   * THE AUDIT AND THE ANSWER RECORD WHAT THE ROW HOLDS (critique G-4).
   *
   * Not what was sent, and not what the handler meant to write: the database
   * has the last word (the promotion trigger), so the stored scope is read
   * back and that is what the trail and the response say. An audit that
   * stores unvalidated input is a place to hide things in, and it is read by
   * the people investigating exactly that.
   */
  const stored = await c.env.DB
    .prepare('SELECT role, admin_scope, is_investor FROM users WHERE id = ?')
    .bind(id)
    .first<{ role: string; admin_scope: string | null; is_investor: number }>();
  const storedScope = stored?.role === 'admin' ? normalizeAdminScope(stored.admin_scope) : null;
  // The support desk's live connection follows the role: closed for someone who is no longer an admin, and asked
  // again what it may carry when the scope moved (worker/lib/chatHub.ts).
  if (target.role === 'admin' && (stored?.role !== 'admin' || scope !== undefined)) {
    await afterResponse(c, 'closing desk sockets', () => closeDeskSockets(c.env, id, stored?.role !== 'admin'));
  }
  const fields = updates.map((u) => u.split(' ')[0]);
  if (scope !== undefined && !fields.includes('admin_scope')) fields.push('admin_scope');
  await audit(c.env.DB, admin.id, 'admin.user_update', id, {
    // The COLUMN NAMES the statements actually set.
    fields,
    role: role ?? undefined,
    // A deliberate NULL (legacy full) is a value and is recorded as one; only
    // a scope nobody touched is left out.
    admin_scope: scope === undefined && !promotion ? undefined : stored?.admin_scope ?? null,
    is_investor: isInvestor ?? undefined,
    reason: reason || undefined,
  });
  return c.json({ success: true, admin_scope: storedScope });
});

/**
 * «مَن غيّر ماذا ومتى» FOR ONE MEMBER — the audit trail, read back.
 *
 * Every change to an account was already audited (`admin.user_update`,
 * `wallet.manual_adjust`, a membership grant, a restriction) and nothing ever
 * read it, so the users screen could not answer "who made this person an
 * admin, and why". This reads the rows whose TARGET is the member, their
 * memberships or their restriction cases — every one an indexed equality on
 * `audit_log.target`, never a scan of the JSON.
 *
 * STAFF-SAFE BY CONSTRUCTION: each action has an allow-list of detail keys and
 * nothing else leaves the server — no email, no idempotency key, no ledger id,
 * never a cost. Money rows (wallet, BNPL repayments, investments) are not even
 * selected for an admin without money scope, and an amount inside an allowed
 * row is added only for one with it. The actor is a NAME, never an address.
 */
const ACTIVITY_DETAIL_KEYS: Record<string, readonly string[]> = {
  'admin.user_update': ['fields', 'role', 'admin_scope', 'is_investor', 'reason'],
  // ends_at / custom_end: the end the granter chose (owner decision 2026-12-15, round 2).
  'admin.membership_granted': ['tier', 'reason', 'ends_at', 'custom_end'],
  'membership.cancel': ['prev_state', 'refund_requested'],
  'restriction.open': ['case_type', 'decision', 'flags', 'reason'],
  'restriction.update': ['decision', 'reason'],
  'restriction.resume': ['reason'],
  'bnpl.account_update': ['state'],
  'wallet.manual_adjust': ['kind', 'direction', 'reason'],
};
/** Added to the allow-list above for an admin with money scope only. */
const ACTIVITY_MONEY_KEYS: Record<string, readonly string[]> = {
  'wallet.manual_adjust': ['amount_iqd', 'points', 'before', 'after'],
  'bnpl.account_update': ['credit_limit_iqd'],
};
/** Never selected for an admin without money scope. */
const ACTIVITY_MONEY_ACTIONS = ["wallet.%", "invest.%", "bnpl.repayment", "finance.%", "payout.%", "refund.%"];

adminRoutes.get('/users/:id/activity', async (c) => {
  const admin = c.get('user')!;
  const id = str(c.req.param('id'), 'id', { min: 1, max: 60 });
  const limit = int(c.req.query('limit'), 'limit', { min: 1, max: 100, def: 40 });
  const before = int(c.req.query('before'), 'before', { min: 0, max: Number.MAX_SAFE_INTEGER, def: 0 });
  const money = canMoveMoney(c.env, admin);
  const member = await c.env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(id).first<{ id: string }>();
  if (!member) throw notFound('User not found');

  const [mems, cases] = await Promise.all([
    degradeIfSchemaMissing(
      'memberships',
      async () =>
        (await c.env.DB.prepare('SELECT id FROM memberships WHERE user_id = ? ORDER BY created_at DESC LIMIT 40').bind(id).all<{ id: string }>()).results ?? [],
      [] as Array<{ id: string }>
    ),
    degradeIfSchemaMissing(
      'restriction cases',
      async () =>
        (await c.env.DB.prepare('SELECT id FROM restriction_cases WHERE user_id = ? ORDER BY opened_at DESC LIMIT 40').bind(id).all<{ id: string }>()).results ?? [],
      [] as Array<{ id: string }>
    ),
  ]);
  const targets = [id, ...mems.map((m) => m.id), ...cases.map((r) => r.id)].slice(0, 85);
  const conds = [`a.target IN (${targets.map(() => '?').join(',')})`];
  const params: unknown[] = [...targets];
  if (!money) {
    for (const pattern of ACTIVITY_MONEY_ACTIONS) {
      conds.push('a.action NOT LIKE ?');
      params.push(pattern);
    }
  }
  if (before > 0) {
    conds.push('a.id < ?');
    params.push(before);
  }
  const { results } = await c.env.DB
    .prepare(
      `SELECT a.id, a.actor_id, a.action, a.detail, a.created_at, u.name AS actor_name, u.username AS actor_username
         FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
        WHERE ${conds.join(' AND ')}
        ORDER BY a.id DESC LIMIT ?`
    )
    .bind(...params, limit + 1)
    .all<{ id: number; actor_id: string | null; action: string; detail: string; created_at: string; actor_name: string | null; actor_username: string | null }>();
  const rows = results ?? [];
  const page = rows.slice(0, limit);
  const events = page.map((r) => {
    const raw = safeParse<Record<string, unknown>>(r.detail, {});
    const keys = [...(ACTIVITY_DETAIL_KEYS[r.action] ?? []), ...(money ? ACTIVITY_MONEY_KEYS[r.action] ?? [] : [])];
    const detail: Record<string, unknown> = {};
    for (const k of keys) {
      const v = raw && typeof raw === 'object' ? raw[k] : undefined;
      if (v === undefined) continue;
      // Words, flags and short lists only — never a nested object.
      if (typeof v === 'string') detail[k] = v.slice(0, 300);
      else if (typeof v === 'number' || typeof v === 'boolean' || v === null) detail[k] = v;
      else if (Array.isArray(v)) detail[k] = v.filter((x) => typeof x === 'string').slice(0, 12);
    }
    return {
      id: r.id,
      action: r.action,
      at: r.created_at,
      actor: r.actor_id ? { name: r.actor_name || r.actor_username || '', is_member: r.actor_id === id } : null,
      detail,
    };
  });
  return c.json({ success: true, events, next_before: rows.length > limit ? page[page.length - 1]!.id : null });
});

// ---------------------------------------------------------------- products

const LEGACY_ADMIN_PRODUCT_BATCH = 80;

/**
 * The legacy admin route still returns the old wire shape, but its catalogue
 * document must be assembled from the same relational authority as every
 * current product reader. Chunking stays below D1's historical 100-bind
 * ceiling and avoids a relation query per product.
 */
async function legacyAdminProductProjection(
  db: D1Database,
  rows: Record<string, unknown>[]
): Promise<Record<string, unknown>[]> {
  const views = new Map<string, ProductRelationsView>();
  for (let offset = 0; offset < rows.length; offset += LEGACY_ADMIN_PRODUCT_BATCH) {
    const chunk = rows.slice(offset, offset + LEGACY_ADMIN_PRODUCT_BATCH);
    const loaded = await loadRelationsViews(
      db,
      chunk.map((row) => ({ id: String(row.id), inventory_mode: row.inventory_mode }))
    );
    for (const [id, view] of loaded) views.set(id, view);
  }

  return rows.map((row) => {
    const stored = parseProductRow(row);
    const view = views.get(stored.id);
    // `products.images` is only a rollout mirror. Start empty so zero rows, a
    // quarantined-only gallery, or a soft relation-read failure cannot revive
    // it; active relation rows below are the only way media enters the wire.
    const authorityBase = { ...stored, media: [] };
    const doc = view
      ? applyRelations(authorityBase, view, { includeInactive: true, authoredNames: true })
      : authorityBase;
    return productDocumentPublic(doc, { includeInternal: true });
  });
}

/**
 * THIS ENDPOINT PREDATES THE RELATIONAL PRODUCT WRITER.
 *
 * It is deliberately still available for old, scalar-only integrations, but
 * it must never accept a product shape that can contain a media reference.
 * Such a shape would bypass the R2 existence/byte/WebP verifier, the
 * content-addressed metadata normaliser, and the per-object cleanup guard.
 * Unknown relation envelopes are included because silently ignoring them is
 * no safer: a caller can receive 200 while believing its images were saved.
 */
const LEGACY_PRODUCT_STRUCTURE_FIELDS = [
  'images',
  'media',
  'product_images',
  'options',
  'option_groups',
  'option_values',
  'groups',
  'colors',
  'variants',
  'relations',
  'description_images',
  'description_videos',
  'content_blocks',
  'usage_guide',
  'how_to_use',
  'specifications',
  'stores',
] as const;


adminRoutes.get('/products', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM products ORDER BY created_at DESC').all<Record<string, unknown>>();
  // The document carries every rung's cost (product, option, colour, cell,
  // route). An assistant admin reads the catalogue, never what it cost.
  const products = await legacyAdminProductProjection(c.env.DB, results);
  return c.json({ success: true, products: projectForAdmin(c.env, c.get('user'), products) });
});

adminRoutes.post('/products', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;

  const structuralFields = LEGACY_PRODUCT_STRUCTURE_FIELDS.filter((field) => body[field] !== undefined);
  if (structuralFields.length) {
    throw new HttpError(
      409,
      'This legacy endpoint cannot save product structure or media. Use /api/admin/products-v2 so every image is verified and stored atomically.',
      'LEGACY_PRODUCT_STRUCTURE_UNSUPPORTED',
      { fields: structuralFields, route: '/api/admin/products-v2' }
    );
  }

  // THE CLEAN START (DECISIONS row 222; review 2026-10-14): this legacy writer binds `price_iqd`,
  // `original_price_iqd` and `membership_prices` straight into the row — an old dinar price door that no lock
  // covers. Every platform product is priced in dollars (section ٣ «الأسعار», /api/admin/products-v2): the door
  // is closed for every request, before anything is read or written. The answer names the section, never a value.
  throw new HttpError(409, serverMessage('PRICING_V2_MANAGED'), 'PRICING_V2_MANAGED', { section: 3, v2: true, route: '/api/admin/products-v2' });
});

adminRoutes.delete('/products/:id', async (c) => {
  const adminUser = c.get('user')!;
  const id = c.req.param('id');
  // Read before the delete: the cached product page is purged by slug (P2 review).
  const doomed = await c.env.DB.prepare('SELECT slug FROM products WHERE id = ?').bind(id).first<{ slug: string }>();
  const result = await deleteProductPermanently(c.env.DB, id, { newId: () => newId('mcj') });
  if (result.already_deleted) throw notFound('Product not found');
  if (result.blocked) {
    throw new HttpError(409, result.blocked.remedy, result.blocked.code, {
      table: result.blocked.table,
      count: result.blocked.count,
    });
  }

  // D1 has committed at this point. R2 failure is recorded on the durable job
  // and reported as pending; it must never turn a completed product deletion
  // into an error that tempts the admin to repeat it.
  let cleanup: Awaited<ReturnType<typeof runGuardedMediaCleanupJobs>>;
  try {
    cleanup = await runGuardedMediaCleanupJobs(c.env, result.media_jobs);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('legacy product media cleanup failed after committed delete:', message);
    cleanup = {
      deleted: [],
      shared: [],
      failed: result.media_jobs.map((job) => ({ key: job.key, error: message.slice(0, 400) })),
      report: {
        ran: false,
        refusals: [message],
        attempted: result.media_jobs.length,
        deleted: [],
        still_referenced: [],
        dead_lettered: [],
        retrying: [],
        verified_at: [],
        bookkeeping_failures: [],
      },
    };
  }
  const invalidated = await invalidateMediaCache(new URL(c.req.url).origin, cleanup.deleted);
  const shared = [...new Set([...result.r2_objects_shared_skipped, ...cleanup.shared])];
  await afterCatalogueWrite(c, doomed?.slug ? [doomed.slug] : []); // the guests' listing, home and the deleted page (P2 review)
  await audit(c.env.DB, adminUser.id, 'product.delete', id, {
    rows_deleted_by_table: result.rows_deleted_by_table,
    rows_unlinked_by_table: result.rows_unlinked_by_table,
    r2_objects_deleted: cleanup.deleted.length,
    r2_objects_shared_skipped: shared.length,
    r2_cleanup_pending: cleanup.failed.length,
  });
  return c.json({
    success: true,
    product_deleted: result.product_deleted,
    rows_deleted_by_table: result.rows_deleted_by_table,
    rows_unlinked_by_table: result.rows_unlinked_by_table,
    r2_objects_deleted: cleanup.deleted,
    r2_objects_shared_skipped: shared,
    r2_cleanup_pending: cleanup.failed.length,
    ...(cleanup.failed.length ? { r2_cleanup_errors: cleanup.failed } : {}),
    cache_keys_invalidated: invalidated,
  });
});

// ---------------------------------------------------------------- wallet review

/** The workflow row behind a ledger withdrawal, for the panel — or null for a
 *  deposit / a pre-0015 withdrawal, which the legacy decision still handles. */
/**
 * THE DINARS THE CUSTOMER TYPED ON A DEPOSIT (migration 0105), or null for a
 * transfer recorded before that column existed.
 *
 * The owner's rule — «الاعتماد على السعر المدخل بدون تقريب» — is not scoped to
 * withdrawals, and this strip is a LIVE approve/reject surface: the buttons
 * that credit the money sit on the same row. Without this the dashboard
 * printed «deposit 50,008 د.ع» (or 49,994 د.ع since the conversion floors) for
 * a customer who transferred 50,000 and typed 50,000, while the Wallet
 * Requests screen printed 50,000 for that same request — two admin screens
 * disagreeing about one transaction, one of them under the approve button.
 *
 * The testimony lives in `wallet_deposit_meta`, one LEFT JOIN away in a query
 * this route already runs; it is not worth a second fetch and it is not worth
 * a second number.
 */
function depositRef(t: Record<string, unknown>) {
  if (String(t.type) !== 'deposit') return {};
  return {
    deposit: {
      declared_amount_iqd:
        t.deposit_declared_iqd === null || t.deposit_declared_iqd === undefined
          ? null
          : Number(t.deposit_declared_iqd),
    },
  };
}

function withdrawalRef(t: Record<string, unknown>) {
  if (!t.withdrawal_id) return { withdrawal: null };
  return {
    withdrawal: {
      id: String(t.withdrawal_id),
      state: String(t.withdrawal_state),
      needs_reconciliation: Number(t.withdrawal_needs_reconciliation) === 1,
      payout_reference: t.withdrawal_payout_reference ? String(t.withdrawal_payout_reference) : null,
      /**
       * THE DINARS THE CUSTOMER TYPED (migration 0106), or null for a request
       * filed before that column existed.
       *
       * The panel used to print `formatWalletIqd(t.amount, exchangeRate)` for
       * a withdrawal — a conversion of the stored cents back to dinars, which
       * is not the inverse of the one the form did. A reviewer about to make
       * a transfer was reading 50,008 د.ع for a customer who typed 50,000.
       * The figure travels on the row rather than through a second fetch
       * because both admin lists already join `wallet_withdrawals`.
       */
      declared_amount_iqd:
        t.withdrawal_declared_iqd === null || t.withdrawal_declared_iqd === undefined
          ? null
          : Number(t.withdrawal_declared_iqd),
      /**
       * WHAT ACTUALLY LEAVES THE BALANCE — and therefore what a human is
       * supposed to hand over.
       *
       * The commission is DEDUCTED from the requested amount («العمولة تُخصم من
       * المبلغ المطلوب»), so for a 3% rate a customer who asks for 50,000 د.ع
       * is owed roughly 48,500 and the shop keeps the rest. Until now this
       * card printed the GROSS and nothing else, so the number a reviewer read
       * immediately before making a bank transfer was the one they must NOT
       * transfer. That gap arrived with the commission itself and is the whole
       * reason these two columns travel.
       *
       * They ride on the row rather than being recomputed from today's rate:
       * `fee_cents` and `net_cents` were written when the request was filed
       * and `CHECK (net_cents = amount_cents - fee_cents)` (migration 0015)
       * holds them together, so changing the commission tomorrow cannot
       * restate what an outstanding request is worth.
       */
      fee_cents: t.withdrawal_fee_cents === null || t.withdrawal_fee_cents === undefined
        ? null
        : Number(t.withdrawal_fee_cents),
      net_cents: t.withdrawal_net_cents === null || t.withdrawal_net_cents === undefined
        ? null
        : Number(t.withdrawal_net_cents),
      /**
       * WHICH CHANNEL TO PAY THROUGH — the reviewer making the transfer could
       * see the account number and nothing else, so a Zain Cash wallet and a
       * Ki Card number looked the same. `destination_label` is the channel's
       * name frozen at filing (migration 0112); `destination_kind` is its id,
       * for a request filed before the name was recorded.
       */
      destination_kind: t.withdrawal_destination_kind ? String(t.withdrawal_destination_kind) : null,
      destination_label: t.withdrawal_destination_label ? String(t.withdrawal_destination_label) : null,
      /**
       * WHAT THE CUSTOMER WAS PROMISED, in the dinars they typed (migration
       * 0112): the form said «commission 1,500 · net 48,500» for a typed
       * 50,000 at 3%, and this card converted `net_cents` back at today's
       * rate and said 48,496. Null for a request with no recorded dinar quote,
       * which the card converts at `exchange_rate_snapshot` — the rate the
       * request was filed at — rather than at today's.
       */
      fee_iqd: nullableNumber(t.withdrawal_fee_iqd),
      net_iqd: nullableNumber(t.withdrawal_net_iqd),
      exchange_rate_snapshot: nullableNumber(t.withdrawal_rate_snapshot),
    },
  };
}

const nullableNumber = (v: unknown): number | null =>
  v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v);

/**
 * Migration 0112's three `wallet_withdrawals` columns, for the two admin
 * lists that join the table. Separate, and retried without, because a Worker
 * can reach production before its migration: naming a column that is not
 * there fails the WHOLE list — the approve buttons included — and a payout
 * queue that 500s is worse than one missing the channel's name for an hour.
 */
const withdrawalPayoutColumns = (on: boolean) =>
  on
    ? `,
                    w.destination_label AS withdrawal_destination_label,
                    w.fee_iqd AS withdrawal_fee_iqd,
                    w.net_iqd AS withdrawal_net_iqd`
    : '';

async function withWithdrawalPayoutColumns<T>(run: (payout: boolean) => Promise<T>): Promise<T> {
  try {
    return await run(true);
  } catch (e) {
    if (!isSchemaMissing(e)) throw e;
    console.error(
      `wallet_withdrawals is behind the deployment (0112 not applied): ${e instanceof Error ? e.message : String(e)}`
    );
    return run(false);
  }
}

adminRoutes.get('/wallet-requests', async (c) => {
  const status = str(c.req.query('status'), 'status', { max: 20, required: false });
  // A withdrawal filed since the holds engine (migration 0015) has a
  // wallet_withdrawals row: its state machine, not the ledger row's status,
  // is what an admin acts on. The join lets the panel show that state and
  // drive the workflow routes; the legacy decide below refuses such rows.
  const sqlFor = (payout: boolean) => `SELECT wt.*, u.email, u.username,
                    w.id AS withdrawal_id, w.state AS withdrawal_state,
                    w.needs_reconciliation AS withdrawal_needs_reconciliation,
                    w.payout_reference AS withdrawal_payout_reference,
                    w.declared_amount_iqd AS withdrawal_declared_iqd,
                    w.fee_cents AS withdrawal_fee_cents,
                    w.net_cents AS withdrawal_net_cents,
                    w.destination_kind AS withdrawal_destination_kind,
                    w.exchange_rate_snapshot AS withdrawal_rate_snapshot${withdrawalPayoutColumns(payout)}
               FROM wallet_transactions wt
               LEFT JOIN users u ON u.id = wt.user_id
               LEFT JOIN wallet_withdrawals w ON w.tx_id = wt.id
              WHERE wt.currency = 'USD'`;
  let tail = '';
  const params: unknown[] = [];
  if (status && ['pending', 'approved', 'rejected'].includes(status)) {
    tail += ' AND wt.status = ?';
    params.push(status);
  }
  tail += ' ORDER BY wt.created_at DESC LIMIT 300';
  const { results } = await withWithdrawalPayoutColumns((payout) =>
    c.env.DB.prepare(sqlFor(payout) + tail).bind(...params).all<Record<string, unknown>>()
  );
  return c.json({
    success: true,
    requests: results.map((t) => ({ ...walletTxPublic(t), ...withdrawalRef(t), email: t.email, username: t.username, userId: t.user_id })),
  });
});

// Deciding a deposit credits a wallet and deciding a withdrawal releases or
// spends its money: financial scope, as the Telegram buttons
// (walletNotify.resolveAdminActor) and /wallet/credit already require. An
// assistant admin reached both through this route and /api/wallet/admin/*.
adminRoutes.post('/wallet-requests/:id/decide', requireFinancialScope, async (c) => {
  const adminUser = c.get('user')!;
  const id = str(c.req.param('id'), 'id', { min: 1, max: 80 });
  const body = await c.req.json().catch(() => ({}));
  const decision = oneOf(body.status, 'status', ['approved', 'rejected'] as const);
  const adminNote = str(body.adminNote, 'adminNote', { max: 500, required: false });

  const tx = await c.env.DB.prepare("SELECT * FROM wallet_transactions WHERE id = ? AND status = 'pending'")
    .bind(id)
    .first<Record<string, unknown>>();
  if (!tx) throw notFound('Pending request not found (it may already be decided)');

  // A hold-backed withdrawal is decided by its own state machine
  // (/api/wallet/admin/withdrawals/:id/…), which commits or releases the hold
  // in the same transaction as the ledger row. Deciding it HERE would flip the
  // ledger and leave the hold active for ever — the customer's money reserved
  // for a payout that already happened, or never will. Refused, not silently
  // redirected: the panel must call the right thing.
  if (tx.type === 'withdrawal') {
    const wd = await c.env.DB.prepare('SELECT id, state FROM wallet_withdrawals WHERE tx_id = ?')
      .bind(id)
      .first<{ id: string; state: string }>();
    if (wd) {
      throw new HttpError(
        409,
        `This withdrawal is handled by the withdrawal workflow (currently ${wd.state}) — approve it for processing, mark it paid with the payout reference, or reject it there.`,
        'USE_WITHDRAWAL_WORKFLOW',
        { withdrawal_id: wd.id, state: wd.state }
      );
    }
  }

  // A DEPOSIT is decided by the one deposit service (§12.2) — the same
  // function the guarded /api/wallet/admin/deposits/:id routes and the
  // Telegram buttons call — so this legacy button carries the same refusals
  // (an amount finance observed as different from what was declared is never
  // approved) and the same side effects (a rejection frees the transfer
  // reference; the group message is closed). Before this it flipped the row
  // with a bare UPDATE and bypassed all three. Only the response shape is the
  // legacy one, for the panel.
  if (tx.type === 'deposit' && tx.currency === 'USD') {
    const res = await decideDeposit(c.env, {
      requestId: id,
      action: decision === 'approved' ? 'approve' : 'reject',
      actorUserId: adminUser.id,
      reason: adminNote,
      source: 'site',
    });
    if (!res.ok) {
      if (res.reason === 'AMOUNT_MISMATCH') {
        throw conflict(
          'The observed amount does not match the requested amount — reject this request and file a linked adjustment for the amount that actually arrived',
          'AMOUNT_MISMATCH'
        );
      }
      if (res.reason === 'REASON_REQUIRED') {
        throw badRequest('A rejection reason is required (at least 3 characters)', 'REASON_REQUIRED');
      }
      throw badRequest('This request was already decided');
    }
    backgroundWork(
      c,
      Promise.allSettled([closeDepositNotification(c.env, id), enqueueUserDepositStatusNotification(c.env, id)])
    );
    await audit(c.env.DB, adminUser.id, `wallet.${decision}`, id, {
      user_id: tx.user_id, type: tx.type, amount: tx.amount, currency: tx.currency, via: 'deposit_service',
    });
    return c.json({ success: true });
  }

  if (decision === 'approved' && tx.type === 'withdrawal') {
    // Approving a withdrawal must not overdraw: conditional update guarded by
    // the SPENDABLE balance — settled minus the user's other active holds —
    // with this request's own hold counted as covering it (walletOps).
    const res = await c.env.DB.prepare(
      `UPDATE wallet_transactions
          SET status = 'approved', admin_note = ?1, decided_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), decided_by = ?2
        WHERE id = ?3 AND status = 'pending'
          AND ${approvableWithdrawalSql('?4', '?3')} >= amount`
    )
      .bind(adminNote, adminUser.id, id, tx.user_id)
      .run();
    if (res.meta.changes === 0) {
      throw badRequest("The user's balance no longer covers this withdrawal", 'INSUFFICIENT_BALANCE');
    }
  } else {
    const res = await c.env.DB.prepare(
      `UPDATE wallet_transactions
          SET status = ?, admin_note = ?, decided_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), decided_by = ?
        WHERE id = ? AND status = 'pending'`
    )
      .bind(decision, adminNote, adminUser.id, id)
      .run();
    if (res.meta.changes === 0) throw badRequest('This request was already decided');
  }
  await audit(c.env.DB, adminUser.id, `wallet.${decision}`, id, {
    user_id: tx.user_id, type: tx.type, amount: tx.amount, currency: tx.currency,
  });
  return c.json({ success: true });
});

/**
 * Run a background promise without letting its absence break the request:
 * `c.executionCtx` throws when there is no ExecutionContext (unit tests, some
 * local runners), and an after-the-fact notice must never turn a completed
 * decision into a reported failure.
 */
function backgroundWork(c: Context<AppContext>, work: Promise<unknown>): void {
  const swallow = () => work.catch(() => undefined);
  try {
    c.executionCtx.waitUntil(swallow());
  } catch {
    void swallow();
  }
}

/**
 * A manual wallet credit MINTS money. Three guards that the first version of
 * this route did not have:
 *  - financial scope (§11): an `assistant` admin may run the catalogue but may
 *    never move money — the same 403 the farm's money sections answer;
 *  - a per-admin rate limit, so a stolen session or a stuck button cannot
 *    fire hundreds of credits in a minute;
 *  - a required idempotency key, with the ledger id DERIVED from
 *    (admin, key): a double submit — the browser retrying, the admin clicking
 *    twice — finds its own row and credits nothing. The same key with a
 *    different payload is refused, never silently reused.
 */
adminRoutes.post('/wallet/credit', async (c) => {
  const adminUser = c.get('user')!;
  // MONEY (owner decision 2 keeps it with full-scope admins): no cost shown.
  if (!canMoveMoney(c.env, adminUser)) {
    throw new HttpError(
      403,
      'هذا الإجراء للمالك أو الدور المالي فقط / This action needs the owner or a financial admin',
      'FINANCIAL_SCOPE_REQUIRED'
    );
  }
  await rateLimit(c, 'admin-credit', 20, 3600);
  const body = await c.req.json().catch(() => ({}));
  const idempotencyKey = str(body.idempotencyKey, 'idempotencyKey', { min: 8, max: 80 });
  const userId = str(body.userId, 'userId', { min: 1, max: 60 });
  const currency = oneOf(body.currency, 'currency', ['USD', 'POINT'] as const);
  const amount = int(body.amount, 'amount', { min: 1, max: 100_000_000 });
  const note = str(body.note, 'note', { min: 3, max: 300 });
  const target = await c.env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(userId).first();
  if (!target) throw notFound('User not found');

  const id = `wtx_credit_${(await sha256Hex(`${adminUser.id}:${idempotencyKey}`)).slice(0, 32)}`;
  const res = await c.env.DB.prepare(
    `INSERT INTO wallet_transactions (id, user_id, type, currency, amount, status, note, ref, created_by, decided_at)
     SELECT ?1, ?2, 'deposit', ?3, ?4, 'approved', ?5, ?6, 'admin', strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE NOT EXISTS (SELECT 1 FROM wallet_transactions t WHERE t.id = ?1)`
  )
    .bind(id, userId, currency, amount, note, `admin:${adminUser.id}`)
    .run();
  if (res.meta.changes === 0) {
    const existing = await c.env.DB.prepare('SELECT user_id, currency, amount FROM wallet_transactions WHERE id = ?')
      .bind(id)
      .first<{ user_id: string; currency: string; amount: number }>();
    if (!existing || existing.user_id !== userId || existing.currency !== currency || existing.amount !== amount) {
      throw conflict('This idempotency key was already used for a different credit', 'IDEMPOTENCY_KEY_REUSED');
    }
    return c.json({ success: true, id, replayed: true });
  }
  await audit(c.env.DB, adminUser.id, 'wallet.manual_credit', id, {
    userId, currency, amount, note, idempotency_key: idempotencyKey,
  });
  return c.json({ success: true, id, replayed: false });
});

// ---------------------------------------------------------------- orders

/**
 * ===========================================================================
 *  THE ORDER BOARD — «ترتيب إدارة الطلبات في اللوحة الإدارة بشكل أفضل»
 * ===========================================================================
 * Four orthogonal parameters and one search box, over one page of rows and one
 * COUNT that also carries the group headers.
 *
 * `scope` IS THE BOARD, `due`/`type`/`status` NARROW IT. They are orthogonal on
 * purpose: `due=today` means the same thing inside every scope, so a screen can
 * put them on separate rows of controls and never have to explain which
 * combinations exist.
 *
 * THE DAY IS THE DAY TO PREPARE (DECISIONS row 322). `due`, the counts, the
 * group buckets and the order all read the BOARD DAY — the day the box must be
 * packed and handed to the courier, a day before the customer's own day — not
 * the delivery day itself. See `BOARD_DAY_SQL` below.
 *
 *   scope=open       the work: everything not delivered and not cancelled,
 *                    DIRECT orders only — pre-orders are their own scope.
 *   scope=preorder   «فصلها في الطلبات المسبقة» — owner decision (أ) point 2. A
 *                    container in transit is a different kind of waiting from a
 *                    box that has to go out this morning, and interleaving them
 *                    by day puts a shipment forty days out in among today's.
 *   scope=all        «الكل» — the same live set with NO shipping_type clause at
 *                    all. It is the union of `open` and `preorder`, not a third
 *                    population, and it is the CHEAPEST of the three: its WHERE
 *                    is `idx_orders_board_open`'s own WHERE and nothing else,
 *                    so the planner reads the partial index end to end in the
 *                    ORDER BY's own order. It exists because the board's «الكل»
 *                    option must mean the same thing in the archive, where the
 *                    journey can only be expressed as `type` — and «all» there
 *                    is simply NO `type` parameter. That is the difference
 *                    between this and the aggregate the board's header note
 *                    rejected: `scope=preorder` as "any pre-order" would have
 *                    silently included direct orders in the archive, where this
 *                    one sends nothing and therefore cannot lie.
 *   scope=delivered  «الطلبات التي تم توصيلها يتم عزلها»
 *   scope=cancelled  «الطلبات الملغية … يتم عزلها»
 */
const BOARD_SCOPES = ['open', 'preorder', 'all', 'prepare', 'delivered', 'cancelled'] as const;

/**
 * «يجب تجهيزها» — scope=prepare. Owner, 2026-09-25: «فلترة جديدة يجمع في
 * الطلبات التي تكون في قيد التجهيز سواء كان البيع المباشر عند الضغط على تم
 * تأكيد الطلب … أو طلب مسبق في جار التوصيل المحلي».
 *
 * THE BOXES THAT HAVE TO BE PACKED HERE, whatever their journey:
 *   direct     stage `confirmed` («تم تأكيد الطلب») or `preparing` («جارٍ تجهيز
 *              الطلب», which the clock reaches minutes after confirmation) —
 *              confirmed and not yet out for delivery. (`orders.stage` is NOT
 *              NULL and 0028 backfilled it from the status, so the stage is
 *              always there to decide — as it does for the row's button.)
 *   pre-order  stage `local_delivery_prep` («جارٍ تجهيز التوصيل المحلي») — the
 *              container is in and the parcel is being made up for the last
 *              mile. Earlier pre-order stages are the supplier's or the
 *              carrier's work, not a box on this shelf.
 *
 * NOTHING BOOKED WITH THE DELIVERY COMPANY (the owner, 2026-11-12: «Count as
 * handed over»; DECISIONS row 322 (٧)): a shipment id (`delivery_remote_id`)
 * means the parcel was packed and given to the courier, even while no courier
 * status has moved its stage — so it is not a box to pack, here or on the day
 * board (deliveryLead.ts `isBooked`, the same blank-is-no-booking reading).
 *
 * It is a SUBSET of the live set, so the route pushes the partial index's own
 * WHERE verbatim first; every term here carries a leading `+` for the reason
 * the `+o.shipping_type` note below gives — `idx_orders_stage` and
 * `idx_orders_shipping_type` must not lure the planner off
 * `idx_orders_board_open`. `PREPARE_FACET_SQL` is the same predicate without
 * the `+` (it is a value inside a SUM there, not a filter), and
 * `needsPreparation` is its TypeScript twin, pinned against it by
 * tests/orderBoardPrepareFilter.test.ts.
 */
export const PREPARE_DIRECT_STAGES = ['confirmed', 'preparing'] as const;
export const PREPARE_PREORDER_STAGE = 'local_delivery_prep';
const prepareSql = (p: string) =>
  `((${p}o.shipping_type = 'direct' AND ${p}o.stage IN ('confirmed','preparing'))` +
  ` OR (${p}o.shipping_type <> 'direct' AND ${p}o.stage = 'local_delivery_prep'))` +
  ` AND TRIM(COALESCE(o.delivery_remote_id, '')) = ''`;
export const PREPARE_WHERE_SQL = prepareSql('+');
const PREPARE_FACET_SQL = prepareSql('');

/** Whether an order belongs under «يجب تجهيزها» — the SQL above, in TypeScript. */
export function needsPreparation(shippingType: string, stage: string, status: string, deliveryRemoteId: unknown = ''): boolean {
  if (status === 'delivered' || status === 'cancelled') return false;
  if (isBooked({ delivery_remote_id: deliveryRemoteId })) return false;
  if (shippingType === 'direct') return (PREPARE_DIRECT_STAGES as readonly string[]).includes(stage);
  return stage === PREPARE_PREORDER_STAGE;
}
const BOARD_DUE = ['today', 'tomorrow', 'week', 'later', 'unscheduled'] as const;
const BOARD_TYPES = ['direct', 'preorder_air', 'preorder_sea', 'preorder_land'] as const;

/**
 * ===========================================================================
 *  THE DAY TO PREPARE — «يظهر للمسؤول لتجهيزه قبل يوم التوصيل بيوم»
 * ===========================================================================
 * Owner, 2026-11-11: «when the customer needs the order delivered on e.g.
 * 13-11, it should appear to the admin to prepare on 12-11 because delivery
 * takes 24hr». Every parcel is packed and handed to the courier at 7 pm, so an
 * order for the 13th is the 12th's work; filed under its own day it reached
 * «اليوم» on the 13th, left at 7 pm and arrived on the 14th.
 *
 * THE BOARD DAY = THE DELIVERY DAY − THE ORDER'S LEAD (worker/lib/deliveryLead.ts):
 *   1 day   everything the courier carries, every governorate alike (the
 *           owner: «1 day everywhere», DECISIONS row 322);
 *   0 days  the store's own same-day methods (`personal`, `pickup`), and an
 *           order already with the courier (`out_for_delivery`), delivered or
 *           cancelled — those are filed by the customer's day, so last night's
 *           hand-over is not red this morning, a courier who is late still is,
 *           and the archive's `?due=` and day counts mean what they did (the
 *           archive is ordered and shown by when each order was finished,
 *           row 323, and never by a board day).
 * Groups, counts, `?due=`, the order and «متأخر» all go by it: OVERDUE IS A
 * BOARD DAY BEFORE TODAY — a box not handed over on its day, or a parcel not
 * delivered on its day. The row still says the customer's day (`due_label`).
 *
 * ONE STORED DAY, READ TWO WAYS (0094: one day column, not two). Nothing is
 * written, so there is no migration and no index change, and a customer who
 * moves the day — or a stage that moves — files the order again on the next
 * read. An order with no day («في أقرب وقت») has nothing to subtract and stays
 * «بلا موعد».
 *
 * EXPORTED so the EXPLAIN tests read the route's own text, as with
 * PREPARE_WHERE_SQL (tests/adminOrderPrepareDay.test.ts).
 */
export const BOARD_LEAD_SQL = leadDaysSql();
export const BOARD_DAY_SQL = boardDaySql();

/**
 * THE LIVE BOARD'S ORDER. The board day (no day last), then PRO FIRST INSIDE A
 * DAY — decision (أ): a PRO order is pinned within its day, never above the
 * calendar, and a PRO order still spends its day on the road, so its board day
 * is the same as anyone's — then the earlier delivery day (a same-day personal
 * delivery before tomorrow's courier parcel, both packed today), then the
 * 12-hour deadline, the oldest order, and the id as the unique final key (ج).
 *
 * It was never index order — the board has sorted in a temp B-tree since
 * `delivery_due_day IS NULL` led it — so an expression key costs no plan.
 *
 * PAGING IS BY OFFSET OVER A KEY THAT CAN MOVE BY ITSELF. The order is total
 * (it ends in the id), so a still board pages with no row lost or repeated.
 * But a stage now moves a row's key: when the courier's pick-up moves an order
 * to `out_for_delivery`, its lead drops to 0 and its board day moves a day
 * later between two page loads — and in the archive, newest-first, every new
 * completion pushes each page down a row. For that one click a row can show
 * on two pages, or on none (the review of row 322). At 30 rows a page that is
 * accepted; keyset paging (`after=<board day, …, id>`) is the fix if it ever
 * matters.
 */
export const BOARD_ORDER_SQL =
  `ORDER BY ${BOARD_DAY_SQL} IS NULL, ${BOARD_DAY_SQL} ASC, o.priority DESC, o.delivery_due_day ASC,` +
  ' (o.priority_due_at IS NULL), o.priority_due_at ASC, o.created_at ASC, o.id ASC';

/*
 * THE ARCHIVE'S ORDER (scope=delivered|cancelled) is its own (DECISIONS row
 * 323): when each order was finished, newest or oldest first —
 * `archiveOrderSql` in worker/lib/orderArchive.ts. A finished order has no day
 * left to prepare, so nothing of the board day above sorts or groups it.
 */

const LEAD_BOUNDS = leadBounds();

/**
 * `?due=` BY THE BOARD DAY — behind a range on the STORED day.
 *
 * ##########################################################################
 * #  THE STORED-DAY RANGE IS LOAD-BEARING. IT CHANGES NO ROW.               #
 * ##########################################################################
 * The board day is an expression, and no index holds it. Compared on its own
 * (`date(…) <= ?`), the rows become a SCAN of the partial index and — the
 * silent one — the FACET statement leaves it for `SCAN o USING INDEX
 * idx_orders_shipping_type`: every order ever placed, with EXPLAIN still
 * reading "USING INDEX", the regression migration 0094 warns about. The lead
 * lies between LEAD_BOUNDS.min and .max days, so the stored day lies between
 * board day + min and board day + max: implied by the board-day comparison,
 * and what the planner SEARCHes idx_orders_board_open by. Dropping it changes
 * no result and costs the index; tests/adminOrderPrepareDay.test.ts EXPLAINs
 * the route's own statements for every live scope and every `due`.
 *
 * `today` INCLUDES OVERDUE, as it always has.
 */
export function boardDueClause(
  due: (typeof BOARD_DUE)[number],
  at: { today: string; tomorrow: string; weekEnd: string }
): { sql: string; binds: string[] } {
  const B = BOARD_DAY_SQL;
  const lo = (d: string) => addDays(d, LEAD_BOUNDS.min);
  const hi = (d: string) => addDays(d, LEAD_BOUNDS.max);
  switch (due) {
    case 'today':
      return { sql: `o.delivery_due_day IS NOT NULL AND o.delivery_due_day <= ? AND ${B} <= ?`, binds: [hi(at.today), at.today] };
    case 'tomorrow':
      return {
        sql: `o.delivery_due_day >= ? AND o.delivery_due_day <= ? AND ${B} = ?`,
        binds: [lo(at.tomorrow), hi(at.tomorrow), at.tomorrow],
      };
    case 'week':
      return {
        sql: `o.delivery_due_day > ? AND o.delivery_due_day <= ? AND ${B} > ? AND ${B} <= ?`,
        binds: [lo(at.tomorrow), hi(at.weekEnd), at.tomorrow, at.weekEnd],
      };
    case 'later':
      return { sql: `o.delivery_due_day > ? AND ${B} > ?`, binds: [lo(at.weekEnd), at.weekEnd] };
    case 'unscheduled':
      return { sql: 'o.delivery_due_day IS NULL', binds: [] };
  }
}

/**
 * THE CUSTOMER'S NAME AND DELIVERY PHONE ARE NOT COLUMNS. They live at `$.name`
 * and `$.phone` inside `orders.address_snapshot`, a frozen JSON copy of the
 * whole `addresses` row.
 *
 * THE GUARD IS THE POINT. `json_extract` over a row whose text is not JSON
 * THROWS and kills the statement — and this statement's twin, the COUNT, runs
 * beside it in one `Promise.all`, so one malformed snapshot is a blank admin
 * screen rather than one odd row. `CASE WHEN json_valid(...)` yields NULL for
 * such a row instead, which simply fails to match.
 *
 * AND NOT A `LIKE` OVER THE RAW TEXT, which is the shortcut this replaces: the
 * blob also holds `user_id`, `created_at` and free-text address lines, so
 * searching it whole matches digits inside an id and street names against a
 * person's name.
 */
const SNAPSHOT_NAME_SQL = `CASE WHEN json_valid(o.address_snapshot) THEN json_extract(o.address_snapshot,'$.name') END`;
const SNAPSHOT_PHONE_SQL = `CASE WHEN json_valid(o.address_snapshot) THEN json_extract(o.address_snapshot,'$.phone') END`;

/** Which group header a row belongs under. Computed on the SERVER — see below. */
export type OrderDueBucket = 'overdue' | 'today' | 'tomorrow' | 'week' | 'later' | 'unscheduled';

/**
 * A row's bucket, from its BOARD day (the SQL's own `board_day`, so a bucket
 * and the COUNT beside it cannot disagree) and the server's three Baghdad
 * anchors.
 *
 * ############################################################################
 * #  WHY THIS IS NOT COMPUTED IN THE BROWSER                                 #
 * ############################################################################
 * The browser's clock is the admin's laptop. Between 00:00 and 03:00 Baghdad a
 * UTC-derived "today" is still YESTERDAY, so an order due today would be
 * bucketed `overdue` — or, on a laptop set east of Baghdad, tomorrow's work
 * would show as today's. That window is exactly the early-morning shift when
 * the day's delivery runs are planned, which is to say the one time of day
 * this screen is load-bearing. The server has one clock and one rule
 * (`baghdadDay`), so it answers once and the screen renders what it was given.
 */
function dueBucketOf(day: unknown, today: string, tomorrow: string, weekEnd: string): OrderDueBucket {
  const d = typeof day === 'string' ? day : '';
  if (!isDay(d)) return 'unscheduled';
  // Fixed-width civil days compare lexicographically in date order, so none of
  // this constructs a Date or picks a timezone.
  if (d < today) return 'overdue';
  if (d === today) return 'today';
  if (d === tomorrow) return 'tomorrow';
  return d <= weekEnd ? 'week' : 'later';
}

/**
 * ===========================================================================
 *  ONE TAP FORWARD — «زر سريع لتغيير الحالة»
 * ===========================================================================
 * The row's quick button, decided HERE, for the same reason every other
 * decision on this board is: the screen renders what it was given.
 *
 * IT IS THE NEXT STAGE ON THE ORDER'S OWN PATH, never a status. The panel in
 * the modal already refuses to hold a copy of the path — «عند تحديث الطلب يظهر
 * خيارين فقط» is the incident that rule was written after — and a row that
 * guessed "confirmed comes after pending" would be the same mistake with less
 * room to notice it: a pre-order has fourteen stages and four of the first
 * five are different per journey.
 *
 * THE STAGE COLUMN IS NOT ALWAYS THE ANSWER. An order written before 0028
 * carries no `stage`, and a row whose stage is not on ITS OWN path (a journey
 * changed after the fact) would otherwise produce a move the stage door then
 * refuses — a button that does nothing but show a red line. Both fall back to
 * the stage the LEGACY status implies, which is exactly what `orderPublic`
 * does for the customer's tracker, so the two readings of the same row cannot
 * disagree.
 *
 * NULL IS THE HONEST ANSWER at the end of the path and for a cancelled order,
 * and the row then renders no button rather than a disabled one.
 *
 * `source` RIDES WITH IT so the row can say when the thing it is about to do
 * is normally the courier's or the clock's — the same mark the stage panel
 * puts on those moves. It costs no query: every value here is already on the
 * row or in `orderStages`.
 */
function quickNextOf(o: Record<string, unknown>, lang: string): { quick_next: { stage: string; label: string; source: string } | null } {
  const shippingType = asShippingType(o.shipping_type);
  const path = stagesFor(shippingType);
  const raw = String(o.stage ?? '');
  const from: OrderStage = (path as readonly string[]).includes(raw)
    ? (raw as OrderStage)
    : stageForLegacyStatus(String(o.status ?? ''), shippingType);
  const next = raw === 'cancelled' || String(o.status ?? '') === 'cancelled' ? null : nextStageOf(from, shippingType);
  if (!next) return { quick_next: null };
  return {
    quick_next: { stage: next, label: stageLabel(next, shippingType, lang), source: STAGE_SOURCE[next] },
  };
}

adminRoutes.get('/orders', async (c) => {
  const scopeRaw = c.req.query('scope');
  const dueRaw = str(c.req.query('due'), 'due', { max: 12, required: false });
  const typeRaw = str(c.req.query('type'), 'type', { max: 20, required: false });
  const status = str(c.req.query('status'), 'status', { max: 20, required: false });
  // What made the order (0174): «طلبات الشراء السريع» / «طلبات الهدايا» apart.
  const kindRaw = str(c.req.query('kind'), 'kind', { max: 20, required: false });
  const kind = kindRaw ? oneOf(kindRaw, 'kind', ['normal', 'quick_buy', 'gift'] as const) : '';
  const q = str(c.req.query('q'), 'q', { max: 80, required: false });
  const limit = int(c.req.query('limit'), 'limit', { min: 1, max: 100, def: 30 });
  const offset = int(c.req.query('offset'), 'offset', { min: 0, max: 100_000, def: 0 });

  let scope = oneOf(scopeRaw || 'open', 'scope', BOARD_SCOPES);
  const due = dueRaw ? oneOf(dueRaw, 'due', BOARD_DUE) : '';
  const type = typeRaw ? oneOf(typeRaw, 'type', BOARD_TYPES) : '';
  // «الأحدث أولًا / الأقدم أولًا» (row 323). Checked on every scope — a typo is
  // a 400 like `type=teleport`, never a silent default — and applied to the
  // archive only: the live board's order is the day to prepare.
  const sortRaw = str(c.req.query('sort'), 'sort', { max: 10, required: false });
  const sort = sortRaw ? oneOf(sortRaw, 'sort', ARCHIVE_SORTS) : DEFAULT_ARCHIVE_SORT;

  // COMPATIBILITY, AND IT IS NOT COSMETIC. `status` predates `scope` and the
  // existing screen's dropdown still sends `status=delivered`. Under the new
  // default that would read "open orders which are delivered" — an empty
  // screen, with a 200 and no error, for a filter that worked yesterday. An
  // explicit status of `delivered` or `cancelled` with NO scope therefore
  // CHOOSES that scope. Passing `scope` explicitly always wins.
  if (!scopeRaw && (status === 'delivered' || status === 'cancelled')) scope = status;

  // The server's own Baghdad day, and never `date('now')` — SQLite's is UTC and
  // is therefore a day behind for the first three hours of every Iraqi day.
  // All three are BOUND AS PARAMETERS below, so the comparison in SQL is a
  // plain string compare against fixed-width civil days.
  const nowMs = Date.now();
  const today = baghdadDay(nowMs);
  const tomorrow = baghdadDay(nowMs, 1);
  const weekEnd = baghdadDay(nowMs, 7);

  const search = classifyOrderSearch(q, nowMs);
  const channel = c.req.query('sales_channel');
  const counter = await posAvailable(c);
  // A physical device can be looked up even after a return. The order
  // reference is restricted to the same staff allowed to see its history.
  const sn = q && counter && q.length >= 4 ? normalizeCounterSerial(q) : '';
  const serialMatch = sn && await c.env.DB.prepare(
    'SELECT 1 FROM serial_assignments WHERE serial_norm=? AND order_id IS NOT NULL LIMIT 1'
  ).bind(sn).first();

  /**
   * AN EXPLICIT LOOKUP PIERCES THE BOARD; A BROWSE DOES NOT.
   *
   * Typing an order number or a phone number is not filtering, it is looking
   * ONE order up — and most of why an admin searches at all is to answer a
   * question about an order that is already finished: "was this delivered?",
   * "did we cancel this?". Honouring the default hiding of delivered and
   * cancelled orders there produces the worst possible answer: an empty result
   * for an order that plainly exists.
   *
   * A NAME or DATE search is browsing — "the Ahmeds in today's work" — so it
   * respects the scope and every narrowing parameter beside it. The screen is
   * told which happened (`search_kind`, `search.pierced`) so it can say so.
   */
  const pierces = !!serialMatch || search.kind === 'order_id' || search.kind === 'phone';
  /**
   * «خدمات الطابعة» ON THE BOARD (DECISIONS row 364): one optional filter — orders with a serviced printer,
   * an inspection still to do, a store pickup, Levo Care, an Academy session to schedule, a membership
   * waiting. It narrows whatever else is chosen, like the price holds below — except «أكاديمية للجدولة»:
   * the session is arranged AFTER the printer arrives, so that one lists every order that is not
   * cancelled, delivered ones included (`acrossScopes`), with no scope and no facet counts.
   */
  const serviceRaw = str(c.req.query('service'), 'service', { max: 24, required: false });
  const service = serviceRaw ? oneOf(serviceRaw, 'service', BOARD_SERVICE_FILTERS) : '';
  const acrossScopes = service === 'academy' && !pierces;

  const clauses: string[] = [];
  const params: unknown[] = [];

  /**
   * ==========================================================================
   *  THE SECOND WHERE — «عدد بجانب كل خيار»
   * ==========================================================================
   * A count beside a filter option only means something if it answers "how
   * many rows would I get if I tapped THIS", and that is not the board's own
   * WHERE: a board already narrowed to «جوي» would report zero beside «بحري»
   * and make every other option look empty. So the facet base drops the TWO
   * dimensions the two selects control — the journey and the status — and
   * keeps everything else the admin has said (the day, the search, and which
   * half of the world they are looking at).
   *
   * LIVE AND ARCHIVE ARE THE HALVES, and the split is the only thing the facet
   * base keeps of the scope. `open` and `preorder` are a shipping_type clause
   * wearing a scope's name, so a facet base that kept them could never count
   * the option that is NOT selected. `IN ('delivered','cancelled')` is the
   * archive's own half, which is what lets the second select report «تم
   * التسليم ٤ · ملغاة ١» while the board shows one of them.
   *
   * ONE EXTRA STATEMENT, and it rides in the same `Promise.all` as the rows
   * and the COUNT — a third parallel round trip to D1, not a third serial one.
   * It is a GROUP BY over (shipping_type, status), which is the whole matrix
   * both selects need in one answer, rather than nine COUNTs. Its widest
   * shape is the archive's, `status IN ('delivered','cancelled')` — but that
   * is the same set the archive's own `COUNT(*)` already scans beside it, so
   * this is one comparable scan more, not a new order of cost.
   *
   * IT DOES NOT RUN FOR A PIERCED LOOKUP. An order number is not a browse: it
   * has no other options to offer counts for, and its facet base would have no
   * WHERE at all — a GROUP BY over every order ever placed, for a screen
   * showing one row. `options` is then null and the board shows no counts.
   */
  const facetClauses: string[] = [];
  const facetParams: unknown[] = [];
  const bothWheres = (sql: string, ...bind: unknown[]) => {
    clauses.push(sql);
    params.push(...bind);
    facetClauses.push(sql);
    facetParams.push(...bind);
  };

  if (channel === 'pos' || channel === 'web') bothWheres(channel === 'pos' ? "o.origin='pos'" : "o.origin<>'pos'");
  if (acrossScopes) {
    clauses.push("o.status <> 'cancelled'");
  } else if (!pierces) {
    if (scope === 'delivered' || scope === 'cancelled') {
      facetClauses.push("o.status IN ('delivered','cancelled')");
    } else {
      facetClauses.push("o.status NOT IN ('delivered','cancelled')");
    }
    if (scope === 'open' || scope === 'preorder' || scope === 'all' || scope === 'prepare') {
      // ######################################################################
      // #  THIS STRING IS VERBATIM FROM idx_orders_board_open. DO NOT REWRITE #
      // ######################################################################
      // A partial index is usable only when the query's WHERE is SYNTACTICALLY
      // implied by the index's — SQLite matches the text, it does not reason
      // about sets. Rewriting this as the equivalent positive
      // `status IN ('pending','confirmed',…)` costs the board this index, and
      // the failure is SILENT: the planner falls back to
      // idx_orders_cancelled_retention, EXPLAIN still reads "USING INDEX", and
      // the ORDER BY quietly becomes a temp B-tree over every open order, re-
      // sorted on every page. Nothing breaks until the table is large, and
      // then the screen takes nine seconds. See migrations/0094.
      clauses.push("o.status NOT IN ('delivered','cancelled')");
      // Pre-orders are a SCOPE, not a bucket — decision (أ) point 2.
      //
      // ######################################################################
      // #  THE LEADING `+` IS LOAD-BEARING. IT IS NOT A TYPO.                 #
      // ######################################################################
      // `+expr` is SQLite's documented way to say "do not use an index for
      // this term". It changes no value and no row — `+shipping_type` is the
      // same string — and without it the planner prefers
      // `idx_orders_shipping_type` for the equality and ABANDONS the board's
      // partial index, which is the exact silent regression migration 0094
      // warns about: EXPLAIN still reads "USING INDEX" and looks healthy,
      // while the scan widens from "open orders" to "every direct order ever
      // placed" — a set that grows for ever as orders are delivered.
      // Measured on this schema, and asserted in tests/adminOrderBoard.test.ts:
      //
      //   +shipping_type = 'direct'   SCAN o USING INDEX idx_orders_board_open
      //    shipping_type = 'direct'   SEARCH o USING INDEX idx_orders_shipping_type
      //
      // The `<>` form does not need it — an inequality is not indexable here
      // anyway — but both carry it so the two branches cannot drift.
      //
      // AND `all` PUSHES NEITHER. «الكل» is the index's own WHERE with nothing
      // added — the one shape of this query that needs no `+` at all, because
      // there is no equality for the planner to be tempted by.
      if (scope === 'prepare') {
        // «يجب تجهيزها» — both journeys, narrowed by stage. See PREPARE_WHERE_SQL.
        clauses.push(PREPARE_WHERE_SQL);
      } else if (scope !== 'all') {
        clauses.push(scope === 'open' ? "+o.shipping_type = 'direct'" : "+o.shipping_type <> 'direct'");
      }
    } else {
      clauses.push('o.status = ?');
      params.push(scope);
    }

    if (status) {
      clauses.push('o.status = ?');
      params.push(status);
    }
    if (type) {
      clauses.push('o.shipping_type = ?');
      params.push(type);
    }
    if (kind) {
      clauses.push('o.order_kind = ?');
      params.push(kind);
    }
    if (due) {
      // `due=today` INCLUDES OVERDUE, and that is a decision rather than an
      // oversight. A box that should have gone out on Tuesday is not a
      // separate kind of work on Wednesday — it is today's work, and it is the
      // most urgent of it. The counts still report `overdue` on its own so the
      // header can say how much of today is late.
      //
      // THE DAY IS NOT A FACET DIMENSION, so it goes into both WHEREs: an
      // admin looking at today's work wants «مباشر ٦» to mean six boxes going
      // out today, not six boxes in existence.
      //
      // AND IT IS THE BOARD DAY (row 322): `due=today` is the boxes to pack and
      // hand over today, whatever day they reach the customer. See
      // `boardDueClause` for the stored-day range that keeps the index.
      const { sql: dueSql, binds: dueBinds } = boardDueClause(due, { today, tomorrow, weekEnd });
      bothWheres(dueSql, ...dueBinds);
    }
  }

  if (serialMatch) {
    clauses.push('o.id IN (SELECT order_id FROM serial_assignments WHERE serial_norm=?)');
    params.push(sn);
  } else if (search.kind === 'order_id') {
    // A PREFIX match on the primary key, with no COLLATE NOCASE: ids are
    // `ORD-` + uppercase hex, the classifier has already upper-cased what was
    // typed, and a NOCASE comparison would throw away the primary-key index
    // and scan the table for a lookup that should be one seek.
    const pattern = likePattern(search.id_prefix, 'prefix');
    if (pattern) {
      clauses.push(sqlLikeClause(['o.id']));
      params.push(pattern);
    }
  } else if (search.kind === 'phone') {
    // SEARCH, NOT IDENTITY. `phone.ts`'s rule — comparison is always full
    // E.164, no suffix matching anywhere — still governs everything that
    // decides WHO someone is. This clause decides which ORDER is on the
    // screen. The suffix exists because `address_snapshot` is frozen history:
    // orders placed before the address validator normalised phones carry
    // `+964-0770 123 4567`, and the national number is what both that and
    // `+9647701234567` end with.
    const ors: string[] = [];
    if (search.phone.e164) {
      ors.push('u.phone_e164 = ?');
      params.push(search.phone.e164);
    }
    const suffix = likePattern(search.phone.national, 'suffix');
    if (suffix) {
      ors.push(sqlLikeClause([`COALESCE(u.phone_e164,'')`, phoneDigitsSql(`COALESCE(${SNAPSHOT_PHONE_SQL},'')`)]));
      params.push(suffix, suffix);
    }
    // '0' rather than nothing: a phone search that produced no usable key must
    // return NO rows, not the whole table.
    clauses.push(ors.length > 0 ? `(${ors.join(' OR ')})` : '0');
  } else if (search.kind === 'date') {
    // A HALF-OPEN UTC RANGE, never `substr(created_at,1,10)`. An order placed
    // at 01:00 Baghdad carries a `created_at` dated the PREVIOUS day in UTC, so
    // slicing the string files three hours of every day under yesterday.
    bothWheres('o.created_at >= ? AND o.created_at < ?', search.date.from, search.date.to);
  } else if (search.kind === 'name') {
    // BOTH NAMES: the account's `u.name` and the delivery name frozen in the
    // snapshot, which is often a different person — a gift, or an office.
    //
    // `json_valid` IS NOT OPTIONAL. An unguarded `json_extract` over a row
    // whose text is not JSON THROWS, and this statement and the COUNT run in
    // one Promise.all, so one malformed snapshot takes the whole screen down.
    // Every other reader of this column parses it in TypeScript with
    // `safeParse`; putting it in a WHERE is new exposure, and this is its
    // guard.
    const pattern = likePattern(search.folded);
    if (pattern) {
      bothWheres(
        `(${sqlLikeClause([
          arabicFoldSql(`COALESCE(u.name,'')`),
          arabicFoldSql(`COALESCE(${SNAPSHOT_NAME_SQL},'')`),
        ])})`,
        pattern,
        pattern
      );
    }
  }

  // «بانتظار موافقة الزبون على السعر» (0140) — narrows whatever else is chosen.
  const priceHoldOnly = c.req.query('price_hold') === '1';
  if (priceHoldOnly) clauses.push('o.price_hold_id IS NOT NULL');
  // «بانتظار تأكيد السعر» (0218): orders whose estimated lines wait for their
  // final price — narrows whatever else is chosen, like the hold above. A
  // database without 0218 has no such order: the clause becomes '0' rather
  // than a statement that cannot run (asked only when the filter is on).
  const estimateOnly = c.req.query('price_estimate') === '1';
  if (estimateOnly) {
    let installed = true;
    try {
      await c.env.DB.prepare('SELECT 1 FROM order_price_estimates LIMIT 1').first();
    } catch (e) {
      if (!/no such table/i.test(e instanceof Error ? e.message : String(e))) throw e;
      installed = false;
    }
    clauses.push(
      installed
        ? "EXISTS (SELECT 1 FROM order_price_estimates e WHERE e.order_id = o.id AND e.state IN ('open','proposed','rejected'))"
        : '0'
    );
  }

  if (service) clauses.push(await boardServiceClause(c.env.DB, service));

  const where = clauses.length > 0 ? ` WHERE ${clauses.map((x) => `(${x})`).join(' AND ')}` : '';
  const facetWhere = facetClauses.length > 0 ? ` WHERE ${facetClauses.map((x) => `(${x})`).join(' AND ')}` : '';

  /**
   * ONE `FROM`, SHARED BY BOTH STATEMENTS, AND THAT IS THE POINT.
   *
   * The COUNT used to be `FROM orders o` with no join while the rows query
   * joined `users`. The moment any predicate names `u.name` — which a name
   * search does — the COUNT fails with `no such column: u.name`, and because
   * the two run in one `Promise.all` the rejection takes the whole screen
   * down. It fails only when somebody actually types a name, which is why it
   * would have shipped. Binding both statements to this one constant is what
   * makes the two WHERE clauses structurally incapable of disagreeing.
   */
  const FROM = 'FROM orders o LEFT JOIN users u ON u.id = o.user_id';

  /**
   * THE LIVE BOARD SORTS BY THE DAY TO PREPARE; THE ARCHIVE BY WHEN EACH ORDER
   * WAS FINISHED (row 323), newest first unless `sort=oldest`.
   *
   * A PIERCED LOOKUP KEEPS THE WORK LIST'S ORDER, from either half: an order or
   * phone number ignores the scope, so its rows are not one half of the archive
   * — they may be live, delivered and cancelled together — and one completion
   * column cannot order them. `sort` is then echoed as null.
   */
  const archiveScope = !pierces && !acrossScopes && isArchiveScope(scope) ? scope : null;
  const orderBy = archiveScope ? archiveOrderSql(archiveScope, sort) : BOARD_ORDER_SQL;

  const [{ results }, countRow, facetRows, heldRow, estimateRow, serviceCounts] = await Promise.all([
    // `board_day` and `board_lead_days` ride on the row so its bucket is the
    // SQL's own board day — the one the COUNT and `due` used — never a second
    // computation that could drift from it.
    c.env.DB.prepare(
      `SELECT o.*, u.email, u.username, u.name AS user_name, u.phone_e164 AS user_phone,
              ${BOARD_DAY_SQL} AS board_day, ${BOARD_LEAD_SQL} AS board_lead_days
         ${FROM}${where}
        ${orderBy}
        LIMIT ? OFFSET ?`
    )
      .bind(...params, limit, offset)
      .all<Record<string, unknown>>(),
    // THE GROUP HEADERS RIDE IN THE COUNT THAT ALREADY RUNS. Six SUM(CASE)
    // columns over the same WHERE cost one scan the board was paying for
    // anyway; six separate COUNT queries would be six more round trips to D1
    // for numbers nobody can act on individually. The five dated ones count
    // the BOARD day (row 322); `unscheduled` is the order with no day at all.
    c.env.DB.prepare(
      `SELECT COUNT(*) AS n,
              SUM(CASE WHEN ${BOARD_DAY_SQL} IS NOT NULL AND ${BOARD_DAY_SQL} < ? THEN 1 ELSE 0 END) AS overdue,
              SUM(CASE WHEN ${BOARD_DAY_SQL} = ? THEN 1 ELSE 0 END) AS due_today,
              SUM(CASE WHEN ${BOARD_DAY_SQL} = ? THEN 1 ELSE 0 END) AS due_tomorrow,
              SUM(CASE WHEN ${BOARD_DAY_SQL} > ? AND ${BOARD_DAY_SQL} <= ? THEN 1 ELSE 0 END) AS due_week,
              SUM(CASE WHEN ${BOARD_DAY_SQL} > ? THEN 1 ELSE 0 END) AS due_later,
              SUM(CASE WHEN o.delivery_due_day IS NULL THEN 1 ELSE 0 END) AS unscheduled
         ${FROM}${where}`
    )
      .bind(today, today, tomorrow, tomorrow, weekEnd, weekEnd, ...params)
      .first<Record<string, number>>(),
    // THE WHOLE MATRIX IN ONE STATEMENT. Both selects are served from the same
    // (shipping_type, status) grouping, so the number beside «جوي» and the
    // number beside «قيد التجهيز» can never be computed against two different
    // populations. `null` for a pierced lookup — see the facet note above.
    pierces || acrossScopes
      ? Promise.resolve({ results: [] as Array<Record<string, unknown>> })
      : c.env.DB.prepare(
          `SELECT o.shipping_type AS t, o.status AS s, COUNT(*) AS n,
                  SUM(CASE WHEN ${PREPARE_FACET_SQL} THEN 1 ELSE 0 END) AS p
             ${FROM}${facetWhere}
            GROUP BY o.shipping_type, o.status`
        )
          .bind(...facetParams)
          .all<Record<string, unknown>>(),
    // THE HELD COUNT IS BOARD-WIDE, not scoped: the badge on the filter says how
    // many orders are waiting on a customer's price decision anywhere, which is
    // the number an admin acts on. One seek on idx_orders_price_hold.
    c.env.DB.prepare('SELECT COUNT(*) AS n FROM orders WHERE price_hold_id IS NOT NULL')
      .first<{ n: number }>()
      .catch(() => ({ n: 0 })),
    // «بانتظار تأكيد السعر» (0218), board-wide like the held count: the orders an
    // admin must settle before they can move. The partial index ix_ope_open is
    // exactly this WHERE. 0 on a database without the table, or on any failure.
    c.env.DB.prepare("SELECT COUNT(DISTINCT order_id) AS n FROM order_price_estimates WHERE state IN ('open','proposed','rejected')")
      .first<{ n: number }>()
      .catch(() => ({ n: 0 })),
    // The service filters' board-wide counts (row 364): three small reads, 0 on a database behind them.
    boardServiceCounts(c.env.DB),
  ]);

  /**
   * THE MATRIX, FOLDED THE TWO WAYS THE TWO SELECTS READ IT.
   *
   * Each vector honours the OTHER select's choice and ignores its own, which
   * is what makes the number beside the option the admin has actually selected
   * equal to `total`. Folded HERE and not in the browser for the reason this
   * route's header gives for everything else on this screen: the board renders
   * decisions, it does not make them.
   */
  const matrix = (facetRows?.results ?? []) as Array<{ t?: unknown; s?: unknown; n?: unknown; p?: unknown }>;
  /** `field` 'p' counts only the «يجب تجهيزها» rows of each cell. */
  const sumWhere = (keep: (t: string, st: string) => boolean, field: 'n' | 'p' = 'n'): number => {
    let n = 0;
    for (const r of matrix) {
      if (keep(String(r.t ?? ''), String(r.s ?? ''))) n += Number(r[field]) || 0;
    }
    return n;
  };
  // Under scope=prepare the status select counts the prepare rows only, so
  // «قيد التجهيز ٣» beside a board of three says the same thing.
  const statusField: 'n' | 'p' = scope === 'prepare' ? 'p' : 'n';
  // `status` is the live selects' second dimension; in the archive that role is
  // played by the SCOPE, because «تم التسليم» and «ملغاة» are the two options
  // the second select offers there.
  const statusDim = scope === 'delivered' || scope === 'cancelled' ? scope : status;
  /**
   * THE JOURNEY THE SCOPE ALREADY IMPLIES IS PART OF "THE OTHER SELECT".
   *
   * The board's default view («مباشر») sends `scope=open` and NO `type` — on
   * purpose, see the `+shipping_type` note above — so reading only `type` here
   * made the status vector count every pre-order too, and the dropdown said
   * «قيد الانتظار ٣» over a board showing one row. `open` is direct and
   * `preorder` is everything else exactly as the row WHERE spells them; `all`
   * and the archive scopes imply no journey. The facet QUERY is unchanged (it
   * must still count both journeys for the type vector); only this fold reads
   * the scope.
   */
  const scopeJourney = (t: string): boolean =>
    scope === 'open' ? t === 'direct' : scope === 'preorder' ? t !== 'direct' : true;
  const typeMatches = (t: string): boolean => scopeJourney(t) && (type ? t === type : true);
  const statusMatches = (st: string): boolean => (statusDim ? st === statusDim : true);
  const options = pierces || acrossScopes
    ? null
    : {
        /** The journey select, «الكل» included — it is the sum, not a query. */
        type: {
          all: sumWhere((_t, st) => statusMatches(st)),
          /** «يجب تجهيزها». Only meaningful on the live half; 0 in the archive. */
          prepare:
            scope === 'delivered' || scope === 'cancelled' ? 0 : sumWhere((_t, st) => statusMatches(st), 'p'),
          direct: sumWhere((t, st) => t === 'direct' && statusMatches(st)),
          preorder_air: sumWhere((t, st) => t === 'preorder_air' && statusMatches(st)),
          preorder_sea: sumWhere((t, st) => t === 'preorder_sea' && statusMatches(st)),
          preorder_land: sumWhere((t, st) => t === 'preorder_land' && statusMatches(st)),
        },
        /** The status select. `any` is «كل الحالات»; the archive reads the
         *  `delivered` / `cancelled` pair instead. */
        status: {
          any: sumWhere((t) => typeMatches(t), statusField),
          pending: sumWhere((t, st) => st === 'pending' && typeMatches(t), statusField),
          confirmed: sumWhere((t, st) => st === 'confirmed' && typeMatches(t), statusField),
          processing: sumWhere((t, st) => st === 'processing' && typeMatches(t), statusField),
          shipped: sumWhere((t, st) => st === 'shipped' && typeMatches(t), statusField),
          delivered: sumWhere((t, st) => st === 'delivered' && typeMatches(t), statusField),
          cancelled: sumWhere((t, st) => st === 'cancelled' && typeMatches(t), statusField),
        },
      };

  // TWO QUERIES, NOT 201. This used to fetch 200 orders and then run a
  // separate `SELECT * FROM order_items WHERE order_id = ?` for EACH one —
  // 201 round trips to D1 for one screen, which is why the orders tab took
  // seconds to appear. The items now come back in a single IN query over the
  // page's ids, and the page is 30 rows rather than 200.
  const ids = results.map((o) => String(o.id));
  const byOrder = new Map<string, Record<string, unknown>[]>(ids.map((id) => [id, []]));
  if (ids.length > 0) {
    // The same item projection the customer routes use, so the admin sees
    // the same is_printer flag (and product slug) the customer payload carries.
    const { results: items } = await c.env.DB.prepare(
      `${ORDER_ITEMS_SELECT} WHERE oi.order_id IN (${ids.map(() => '?').join(',')}) ORDER BY oi.rowid`
    )
      .bind(...ids)
      .all<Record<string, unknown>>();
    for (const it of items) byOrder.get(String(it.order_id))?.push(it);
    // Each estimated line's state (0218), one read for the page: the row's badge and `items[].price_estimate`.
    await attachEstimateStates(c.env.DB, items);
  }

  // ADMINS SEE THE PICK THROUGHOUT (§8.2). It is operational access — the
  // list is the screen staff scan before opening one — and the projection
  // marks each one `pending_customer_reveal` until the customer's milestone.
  const adminMystery = await mysteryViewFor(c.env.DB, ids, 'admin');
  // «الأرقام n/m» (serial scan, 0178; spec §5.5): the page's serial counts in
  // three reads, empty before the migration or on any failure.
  const serialCounts = await boardSerialCounts(c.env, results);
  // What each order holds of the printer services (row 364): two reads for the page, empty before 0234 / 0235.
  const serviceFacts = await boardServiceFacts(c.env.DB, ids, byOrder, results);
  const lang = langOf(c);
  const out = results.map((o) => {
    const day = typeof o.delivery_due_day === 'string' ? o.delivery_due_day : '';
    // The SQL's own board day (row 322) — the one `due` and the COUNT used.
    const boardDay = isDay(o.board_day) ? o.board_day : '';
    const bucket = dueBucketOf(boardDay, today, tomorrow, weekEnd);
    // An order held by unsettled estimated lines (0218) offers no one-tap move:
    // the gate would refuse it — the row shows the badge instead of a button.
    const estimateHeld = itemsHoldOrder(byOrder.get(String(o.id)) ?? []);
    const facts = serviceFacts.get(String(o.id));
    const offered = estimateHeld ? { quick_next: null } : quickNextOf(o, lang);
    // «بانتظار الفحص قبل الإرسال»: an open inspection refuses the hand-over (orderStageOps, the courier door,
    // trg_orders_inspection_gate) — the row offers no one-tap move the gate can only refuse.
    const next = facts?.inspection_open && offered.quick_next && INSPECTION_GATED_STAGES.has(offered.quick_next.stage)
      ? { quick_next: null }
      : offered;
    const sc = serialCounts.get(String(o.id));
    return {
      ...next,
      ...(facts ? { service_flags: facts } : {}),
      /** «بانتظار تأكيد السعر النهائي» (0218): present only while an estimated line waits. */
      ...(estimateHeld ? { price_estimate_open: true as const } : {}),
      /**
       * Units needing a serial and how many have one, while the order is on
       * the shelf. `holds_next`: the owner's §19 gate would refuse the row's
       * one-tap move right now — the row shows the count instead of a button
       * that can only answer SERIALS_REQUIRED.
       */
      ...(sc
        ? {
            serials: {
              ...sc,
              holds_next: sc.gate && sc.linked < sc.required && !!next.quick_next && gateGuardsMove(String(o.status ?? ''), next.quick_next.stage),
            },
          }
        : {}),
      ...orderPublic(o, byOrder.get(String(o.id)) ?? [], undefined, adminMystery, 'admin'),
      sales_channel: o.origin === 'pos' ? 'pos' : 'web',
      email: o.email,
      username: o.username,
      user_id: o.user_id,
      /**
       * WHAT PACKING A BOX NEEDS. The delivery name and the governorate are
       * already on `address` — `orderPublic` returns the parsed snapshot — so
       * the row carries the person the parcel is FOR. `customer_name` is the
       * account holder beside it, because the two differ often enough (a gift,
       * an office address) that showing only one sends parcels to the wrong
       * name. The email stays only because the existing screen reads it; it is
       * the least useful thing to put in front of someone packing a box, and
       * nothing new should be built on it.
       */
      customer_name: o.origin === 'pos' ? safeParse<{name?:string}>(o.address_snapshot, {}).name || 'زبون حضوري' : o.user_name ?? '',
      customer_phone: o.user_phone ?? null,
      /** Merchant orders share this table and are BADGED, never counted as ours. */
      seller_type: o.seller_type ?? 'levonis',
      priority: Number(o.priority) || 0,
      delivery_waived: Number(o.delivery_waived) || 0,
      membership_tier_snapshot: o.membership_tier_snapshot ?? 'free',
      delivered_at: o.delivered_at ?? null,
      /** When a cancelled order was cancelled (0081's triggers keep it); the archive's «ملغاة» half sorts by it. */
      cancelled_at: o.cancelled_at ?? null,
      /**
       * THE DAY IT WAS FINISHED (row 323), labelled like every day here — «اليوم»,
       * «الثلاثاء ١٠ تشرين الثاني», plus the year when it is not this year — from
       * `delivered_at` or `cancelled_at` by the status; '' for a live order. A
       * finished row shows «سُلّم …» / «أُلغي …» instead of its delivery day, so
       * no finished order is ever marked «متأخر».
       */
      done_label: doneLabelOf(o, today, lang),
      /** «يستطيع اختيار وتغيير يوم التوصيل» — the day itself, and when it moved. */
      delivery_due_day: day || null,
      delivery_day_changed_at: o.delivery_day_changed_at ?? null,
      /**
       * THE DAY TO PREPARE (row 322): the delivery day less `lead_days` — 1 for
       * the courier, 0 for the store's same-day methods and for an order
       * already with the courier, booked with it (the owner: a booking is the
       * hand-over) or finished. The bucket is filed by it; the
       * label still names the CUSTOMER'S day, and `prepare_label` names this
       * one only when the two differ.
       */
      board_day: boardDay || null,
      // The lead APPLIED: 0 where the board day is the stored day itself — the
      // same-day methods, an order with the courier, booked or finished, and a stored
      // day that is no calendar day (deliveryLead.ts `boardDayOf`).
      lead_days: day ? (boardDay === day ? 0 : Number(o.board_lead_days) || 0) : null,
      due_bucket: bucket,
      /**
       * WHICH LATENESS «متأخر» IS (the review of row 322): 'courier' (with the
       * courier, or booked with it, past its day) or 'prepare' (still on our
       * shelf) — null unless the row is late, and for a finished order. The
       * row says it in words.
       */
      overdue_reason: bucket === 'overdue' ? lateReasonOf(o) : null,
      due_label: day ? dayLabel(day, today, lang).label : '',
      prepare_label: boardDay && boardDay !== day ? dayLabel(boardDay, today, lang).label : '',
    };
  });

  const total = Number(countRow?.n ?? out.length);
  return c.json({
    success: true,
    orders: out,
    total,
    limit,
    offset,
    scope,
    due: due || null,
    type: type || null,
    status: status || null,
    /**
     * THE ARCHIVE'S ORDER, AS APPLIED (row 323): 'newest' or 'oldest' when the
     * rows are one half of the archive in completion order — the screen then
     * renders them as ONE list in exactly this order, because grouping them by
     * day would scramble it — and null on the live board and for a pierced
     * lookup, whose rows are in the work list's order.
     */
    sort: archiveScope ? sort : null,
    /** The three anchors the buckets were computed against, so the screen can
     *  label a header without deriving a day from the browser's clock. */
    today,
    tomorrow,
    week_end: weekEnd,
    /**
     * WHICH READING WON, so the board can say «بحث برقم الهاتف» with a one-tap
     * «ابحث كاسم» beside it. A classifier that guesses wrong is cheap to
     * correct and expensive to hide.
     */
    /** «عدد بجانب كل خيار» — null during a pierced lookup. See the facet note. */
    options,
    search_kind: search.kind,
    can_sell_pos: counter,
    search:
      search.kind === 'none'
        ? null
        : {
            raw: search.raw,
            /** True when this lookup ignored the scope and every filter. */
            pierced: pierces,
            ...(search.kind === 'date' ? { date: search.date } : {}),
          },
    counts: {
      total,
      overdue: Number(countRow?.overdue ?? 0),
      today: Number(countRow?.due_today ?? 0),
      tomorrow: Number(countRow?.due_tomorrow ?? 0),
      week: Number(countRow?.due_week ?? 0),
      later: Number(countRow?.due_later ?? 0),
      unscheduled: Number(countRow?.unscheduled ?? 0),
    },
    /** «بانتظار موافقة الزبون على السعر» (0140): the filter's state and its board-wide count. */
    price_hold: priceHoldOnly,
    price_hold_count: Number(heldRow?.n ?? 0),
    /** «بانتظار تأكيد السعر» (0218): the filter's state and its board-wide count. */
    price_estimate: estimateOnly,
    price_estimate_count: Number(estimateRow?.n ?? 0),
    /** The printer-services filter in force (row 364), and the board-wide counts of the three that wait on staff. */
    service: service || null,
    service_counts: serviceCounts,
  });
});

/**
 * An explicit database cleanup action, available only after cancellation.
 * Normal cancellation continues to keep the order for seven days; this button is
 * the owner's deliberate override. Fulfilled/serialized orders are refused so
 * a cleanup click cannot erase a device identity or its warranty history.
 */
adminRoutes.delete('/orders/:id', async (c) => {
  const admin = c.get('user')!;
  const id = c.req.param('id');
  try {
    const result = await deleteCancelledOrder(c.env.DB, id);
    if (result.deleted) {
      await audit(c.env.DB, admin.id, 'order.delete_permanent', id, {
        rows_deleted_by_table: result.rows_deleted_by_table,
        rows_unlinked_by_table: result.rows_unlinked_by_table,
      });
    }
    return c.json({ success: true, ...result });
  } catch (error) {
    if (error instanceof OrderDeletionRefusal) {
      const ar = error.code === 'ORDER_NOT_CANCELLED' ? 'يجب إلغاء الطلب أولاً قبل حذفه نهائياً.'
        : error.code === 'ORDER_CHANGED' ? 'تغير الطلب أو سجل تسويته أثناء الحذف؛ حدّث الصفحة.'
        : error.code === 'ORDER_STOCK_PENDING' ? 'لا يمكن حذف الطلب قبل تحرير حجز المخزون وإعادة القطع المخصومة.'
        : error.code === 'ORDER_REFUND_PENDING' ? 'لا يمكن حذف الطلب قبل إكمال إرجاع الرصيد والنقاط وتحرير الحجز.'
        : error.code === 'ORDER_FINANCIAL_RECONCILIATION_PENDING' ? 'لا يمكن حذف الطلب قبل إكمال تسويته المالية المعلقة.'
        : error.code === 'ORDER_HAS_FINANCIAL_HISTORY' ? 'يحتوي الطلب على سجل دفعات أو أجور أو قيود مالية يجب الاحتفاظ به.'
        : error.code === 'ORDER_HAS_SERVICE_CLAIMS' ? 'لأجهزة هذا الطلب مطالبة ضمان أو ليفو كير لها مال مسجّل، فيُحتفظ بالطلب.'
        : 'لا يمكن حذف هذا الطلب لأنه يحتوي على سجل تسليم أو جهاز أو ضمان.';
      throw new HttpError(409, ar, error.code);
    }
    throw error;
  }
});

/**
 * The order window's two days (DECISIONS row 322): the customer's delivery day
 * and, when it is a different day, the day to prepare it — labelled here, in
 * the reader's language, by the board's own rule (`leadDaysFor` is
 * `BOARD_LEAD_SQL` read in TypeScript; tests/deliveryLead.test.ts holds the two
 * together). No day («في أقرب وقت») is no line.
 *
 * `overdue_reason` is the board's «متأخر» for the same order (the review of
 * row 322): its board day is before the server's Baghdad today, and the reason
 * is the row's own (`lateReasonOf`) — so a packer who opens a late order reads
 * that its day passed, not an ordinary schedule. Null when it is not late.
 */
function orderDayLabels(o: Record<string, unknown>, nowMs: number, lang: string) {
  const day = isDay(o.delivery_due_day) ? o.delivery_due_day : '';
  if (!day) return { delivery_day_label: '', board_day: null, prepare_label: '', overdue_reason: null };
  const today = baghdadDay(nowMs);
  const boardDay = boardDayOf(day, leadDaysFor(o));
  return {
    delivery_day_label: dayLabel(day, today, lang).label,
    board_day: boardDay || null,
    prepare_label: boardDay && boardDay !== day ? dayLabel(boardDay, today, lang).label : '',
    // The board's own test: a board day before today (dueBucketOf's `overdue`).
    overdue_reason: boardDay && boardDay < today ? lateReasonOf(o) : null,
  };
}

/**
 * Everything needed to PREPARE one order, in a single call.
 *
 * The list endpoint above returns 200 orders with their items and was never
 * meant to carry the fulfilment detail: the address parts a courier asks for,
 * who the customer is, and the money breakdown behind the total. This is the
 * order screen's own payload.
 *
 * §11 still applies — nothing here is cost or margin. The admin sees what the
 * CUSTOMER was charged and how it was paid, which is what packing a box and
 * writing a receipt needs.
 */
adminRoutes.get('/orders/:id', async (c) => {
  const id = c.req.param('id');
  const o = await c.env.DB.prepare(
    `SELECT o.*, u.email, u.username, u.name AS user_name, u.phone_e164, u.membership_tier,
            u.created_at AS user_since
       FROM orders o LEFT JOIN users u ON u.id = o.user_id
      WHERE o.id = ?`
  )
    .bind(id)
    .first<Record<string, unknown>>();
  if (!o) throw notFound('Order not found');

  // ENRICHMENTS DEGRADE, THEY DO NOT FAIL THE SCREEN. The units, the invoice
  // and the order's chat thread all live in tables added by later migrations
  // (0003, 0026). Code always reaches a deployment a moment before its
  // migration does, and on 2026-08-30 that window turned the whole fulfilment
  // modal into "خطأ في الخادم" because one lookup for `chats.order_id` threw.
  // The order, its address and its money are the screen; everything else is
  // extra, and extra that is missing is worth an empty list, not a 500.
  const soft = async <T>(label: string, run: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await run();
    } catch (e) {
      console.error(`order detail enrichment unavailable (${label}): ${e instanceof Error ? e.message : String(e)}`);
      return fallback;
    }
  };

  const [{ results: items }, snaps, units, invoice, chat, stageHistory, serials] = await Promise.all([
    c.env.DB.prepare(`${ORDER_ITEMS_SELECT} WHERE oi.order_id = ? ORDER BY oi.rowid`).bind(id).all<Record<string, unknown>>(),
    soft('points', () => getOrderPointsSnapshots(c.env, [id]), new Map()),
    // Serialized units matter on the fulfilment screen: a printer that needs a
    // serial written on the warranty slip is a different packing job from a
    // spool of filament.
    soft(
      'units',
      async () =>
        (
          await c.env.DB.prepare(
            `SELECT iu.*, ds.serial_raw
               FROM order_item_units iu
               LEFT JOIN device_serials ds ON ds.unit_id = iu.id
              WHERE iu.order_id = ? ORDER BY iu.order_item_id, iu.unit_index`
          ).bind(id).all<Record<string, unknown>>()
        ).results,
      [] as Record<string, unknown>[]
    ),
    soft(
      'invoice',
      () =>
        c.env.DB.prepare(
          'SELECT id, invoice_no, revision, payment_status FROM invoices WHERE order_id = ? ORDER BY revision DESC LIMIT 1'
        ).bind(id).first<Record<string, unknown>>(),
      null as Record<string, unknown> | null
    ),
    soft(
      'chat',
      () => c.env.DB.prepare('SELECT id FROM chats WHERE order_id = ?').bind(id).first<{ id: string }>(),
      null as { id: string } | null
    ),
    soft(
      'stage_history',
      async () =>
        (
          await c.env.DB.prepare(
            'SELECT stage, status, source, changed_at, changed_by, note FROM order_status_history WHERE order_id = ? ORDER BY changed_at'
          ).bind(id).all<{ stage: string; changed_at: string }>()
        ).results ?? [],
      [] as { stage: string; changed_at: string }[]
    ),
    // «Scan Serial» per physical unit (0178): the slots, what is linked, the
    // §19 gate and the re-open suggestions. `installed:false` until the
    // migration has applied — the screen then shows the legacy line only.
    soft(
      'serials',
      () => orderSerialsView(c.env, serialActor(c.env, c.get('user')!), id),
      { installed: false } as Awaited<ReturnType<typeof orderSerialsView>> | { installed: false }
    ),
  ]);

  // The address as STORED ON THE ORDER, not the customer's current address —
  // an order is packed for where it was sent, and a later edit must not
  // silently repoint a parcel that is already being prepared.
  const address = safeParse<Record<string, unknown>>(o.address_snapshot, {});
  // Each estimated line's state (0218): `items[].price_estimate` and the modal's estimate panel.
  await attachEstimateStates(c.env.DB, items);
  // The warehouse's work for the printer services (0234), in the reader's words, with who closed each task.
  const serviceTasks = await soft('service_tasks', () => orderServiceTasksView(c.env.DB, id), [] as Awaited<ReturnType<typeof orderServiceTasksView>>);
  const membershipGift = safeParse<{ product_id?: unknown } | null>(o.membership_gift, null);

  return c.json({
    success: true,
    order: {
      ...orderPublic(o, items, snaps.get(id), await mysteryViewFor(c.env.DB, [id], 'admin'), 'admin'),
      sales_channel: o.origin === 'pos' ? 'pos' : 'web',
      ...(o.origin === 'pos' ? { sold_by: await c.env.DB.prepare(
        'SELECT u.name FROM warehouse_sales s LEFT JOIN users u ON u.id=s.actor_id WHERE s.order_id=?'
      ).bind(id).first() } : {}),
      seller_type: o.seller_type ?? 'levonis',
      /** «بانتظار الفحص قبل الإرسال» (row 364): an inspection bought on this order is still open — it cannot be handed over. */
      inspection_open: serviceTasks.some((t) => t.kind === 'inspection' && t.status === 'open'),
      /** False once the order is cancelled, returned or refunded: its tasks can no longer be completed (ORDER_SERVICE_TASK_ORDER_ENDED). */
      service_tasks_open: !ENDED_ORDER_STATUSES.has(String(o.status ?? '')),
      /** The lines that are the monthly Levo Care draw's prize («جائزة سحب ليفو كير»): gift lines, physical, 0 IQD. */
      draw_prize_item_ids: await soft('draw_prizes', () => drawPrizeItemIds(c.env.DB, items), [] as string[]),
      /** The membership gift's product, named in three languages (the stored snapshot carries Arabic only). */
      membership_gift_product: membershipGift && typeof membershipGift.product_id === 'string' && membershipGift.product_id
        ? await soft(
            'membership_gift_product',
            () => c.env.DB.prepare('SELECT name, name_ar, name_ku FROM products WHERE id = ?').bind(membershipGift.product_id as string)
              .first<{ name: string | null; name_ar: string | null; name_ku: string | null }>(),
            null
          )
        : null,
      /** «بانتظار تأكيد السعر النهائي» (0218): an estimated line still waits — the modal opens the estimate panel. */
      price_estimate_open: itemsHoldOrder(items),
      admin_note: o.admin_note ?? '',
      // The warehouse's work for the printer services (0234): packing
      // instruction, inspection (blocks dispatch until done), Academy request.
      service_tasks: serviceTasks,
      // 0235: the membership bought with the order (pending / active / blocked / cancelled), with its id for the retry.
      membership_purchases: (await orderMembershipPurchases(c.env.DB, id)).map((p) => ({ id: p.id, ...orderMembershipPublic(p) })),
      customer: {
        id: o.user_id,
        name: o.origin === 'pos' ? address.name || 'زبون حضوري' : o.user_name ?? null,
        username: o.username ?? null,
        email: o.email ?? null,
        // The account's own verified phone, which may differ from the one on
        // the address — both are shown, neither is guessed from the other.
        account_phone: o.phone_e164 ?? null,
        membership_tier: o.membership_tier ?? 'free',
        member_since: o.user_since ?? null,
      },
      address,
      /** «التوصيل: … · التجهيز: …» — the two days, written by the server (row 322). */
      ...orderDayLabels(o, Date.now(), langOf(c)),
      units: units.map((u) => ({
        id: u.id,
        order_item_id: u.order_item_id,
        unit_index: u.unit_index,
        serial: u.serial_raw ?? null,
        warranty_base_months: u.warranty_base_months ?? null,
        warranty_ext_months: u.warranty_ext_months ?? 0,
        warranty_start_at: u.warranty_start_at ?? null,
        warranty_end_at: u.warranty_end_at ?? null,
      })),
      invoice: invoice ?? null,
      chat_id: chat?.id ?? null,
      serials,
      // The tracking path, so the fulfilment modal shows where the parcel is
      // and offers only the moves that are actually legal from here. The
      // panel holds no copy of the path — one authority, on the server.
      tracking: (() => {
        const shippingType = asShippingType(o.shipping_type);
        const stage = String(o.stage || 'received') as OrderStage;
        const path = stagesFor(shippingType);
        return {
          shipping_type: shippingType,
          stage,
          stage_source: o.stage_source ?? 'automatic',
          stage_changed_at: o.stage_changed_at || o.updated_at || o.created_at,
          next_stage: o.next_stage || null,
          next_stage_at: o.next_stage_at ?? null,
          delivery: {
            provider: o.delivery_provider || '',
            remote_id: o.delivery_remote_id || '',
            tracking_no: o.delivery_tracking_no || '',
            status_text: o.delivery_status_text || '',
            synced_at: o.delivery_synced_at ?? null,
            error: o.delivery_error || '',
          },
          steps: stagePath(shippingType, stage, stageHistory).map((v) => ({
            ...v,
            label_ar: stageLabel(v.stage, shippingType, 'ar'),
            label_en: stageLabel(v.stage, shippingType, 'en'),
            label_ckb: stageLabel(v.stage, shippingType, 'ckb'),
          })),
          available: [...path, 'cancelled' as OrderStage]
            .filter((to) => canMoveStage(stage, to, shippingType))
            .map((to) => ({
              stage: to,
              source: STAGE_SOURCE[to],
              label_ar: stageLabel(to, shippingType, 'ar'),
              label_en: stageLabel(to, shippingType, 'en'),
              label_ckb: stageLabel(to, shippingType, 'ckb'),
            })),
          history: stageHistory,
        };
      })(),
    },
  });
});

/**
 * Where an order may go from where it is.
 *
 * THIS USED TO BE A ONE-WAY RATCHET: pending offered two options, shipped
 * offered one, and delivered and cancelled offered none. A human running a
 * real shop mis-taps — an order marked shipped that has not shipped, or
 * cancelled by mistake — and had no way back at all. Two choices on a screen
 * whose whole job is moving orders is not a state machine, it is a trap.
 *
 * So corrections are allowed among the pre-delivery states in BOTH directions,
 * and forward steps may skip (an order confirmed and shipped the same hour
 * does not need a click on `processing` to be honest). What is NOT allowed:
 *
 *   * delivered -> anything but `shipped`. Delivery grants points, starts
 *     warranty clocks and creates device units. Backing out to `shipped` is
 *     offered as the one correction path for a mis-tap, and the route says
 *     plainly what that does NOT undo.
 *   * a no-op transition to the state the order is already in.
 *
 * Every side effect behind these is idempotent through the inventory and
 * points ledgers, so a correction that goes forward again moves nothing twice.
 */
/**
 * Everything that has to happen the first time an order reaches `delivered`.
 *
 * Extracted because there are now TWO ways an order gets there — an admin
 * moving the legacy status, and an admin (or the courier's API) moving the
 * tracking stage — and the day those two granted different things would be
 * the day a customer's warranty depended on which button was pressed.
 *
 * Every step is individually idempotent (UNIQUE(order_item_id, unit_index),
 * UNIQUE(order_id) on points and on the gift), so reaching delivered twice
 * grants nothing twice.
 */
/** Narrows a stored shipping_type, falling back the way the cart does. */
function asShippingType(v: unknown): ShippingType {
  return v === 'preorder_air' || v === 'preorder_sea' || v === 'preorder_land' || v === 'direct'
    ? v
    : typeForTransport(v);
}

async function deliveredEffects(
  c: Context<AppContext>,
  id: string
): Promise<{ deviceUnits: CreateUnitsResult | null; deviceUnitsWarning: string | null }> {
  /*
   * THE GRANTS LIVE IN worker/lib/orderDeliveredEffects.ts NOW — device units
   * and their warranty clocks, purchase points, the referral milestone — and
   * `moveOrderStage` runs the same function for EVERY door that moves an
   * order into `delivered`: the courier sync, the cron, Telegram, and both
   * admin doors. They used to live only here, so an order Al-Waseet reported
   * delivered earned none of them. This call stays because the admin doors
   * report the unit warning to the admin who pressed the button; the second
   * run inside the stage move is a no-op by construction (every step is
   * idempotent per order).
   */
  const effects = await runOrderDeliveredEffects(c.env, id, { defer: (work) => c.executionCtx.waitUntil(work) });
  /*
   * THE MESSAGE LEAVES FROM THE SAME PLACE THE GRANTS DO. `deliveredEffects`
   * is where both admin delivered doors converge — «the day those two granted
   * different things would be the day a customer's warranty depended on which
   * button was pressed». The same argument applies to telling them at all.
   *
   * `waitUntil`, because an admin pressing a button must not wait on three
   * providers. The event key is the status, so the stage door's own call for
   * this order costs one no-op enqueue, never a second message.
   */
  c.executionCtx.waitUntil(notifyOrderDelivered(c.env, id));

  return effects;
}

/**
 * AN ADMIN MOVING A COMMUNITY-STORE ORDER INTO OR OUT OF `cancelled`.
 *
 * Both admin doors used to treat a store order as a platform one (audit 02
 * A1, B7): the cancel refunded the buyer and left the merchant's credit
 * `pending`, the store's stock and coupon use spent; and a cancelled, REFUNDED
 * store order could be re-opened — whereupon the merchant's «تم التسليم» paid
 * them for goods whose price the customer already had back.
 *
 *   · INTO cancelled → `cancelStoreOrder`, the one store cancellation the
 *     merchant's and the customer's doors run too (refund, restock, coupon,
 *     credit reversal, history, audit), then both parties are told.
 *   · OUT OF cancelled → refused, 409 STORE_ORDER_REOPEN_REFUSED. Re-opening
 *     would need the customer to pay again, and there is no such step; the
 *     customer places a new order.
 *
 * Returns true when it answered the request; false leaves every other move to
 * the platform path. `c` is the request (for its waitUntil).
 */
async function adminStoreOrderMove(
  c: Context<AppContext>,
  order: Record<string, unknown>,
  nextStatus: string,
  note: string
): Promise<boolean> {
  const id = String(order.id);
  const from = String(order.status ?? '');
  if (from === 'cancelled' && nextStatus !== 'cancelled') {
    throw conflict(
      'A cancelled store order was refunded to the customer and cannot be re-opened. The customer places a new order.',
      'STORE_ORDER_REOPEN_REFUSED'
    );
  }
  if (nextStatus !== 'cancelled' || from === 'cancelled') return false;
  const admin = c.get('user')!;
  // MOVING MONEY IS THE FINANCIAL SCOPE'S (review S6). This cancel refunds a
  // paid order and claws back a merchant credit that was already released —
  // the same kind of act the community payout and escrow routes refuse an
  // assistant-scope admin. A store-order move that moves no money (a status
  // correction, an unpaid order) stays open to the assistant desk.
  if (await storeCancelMovesMoney(c.env.DB, order)) assertFinancialScope(c);
  const res = await cancelStoreOrder(c.env, { order, actor: 'admin', actorUserId: admin.id, reason: note || undefined });
  if (!res.ok) throw badRequest('The order changed while you were editing — reload and retry');
  // The conversation the purchase came from records it (docs/COMMUNITY_COMMERCE_CHAT.md D8).
  await announceStoreOrder(c.env, id, 'cancelled', admin.id);
  if (note) {
    await c.env.DB.prepare('UPDATE orders SET admin_note = ? WHERE id = ?').bind(note, id).run();
  }
  c.executionCtx.waitUntil(
    notifyOrderStatus(c.env, id, 'cancelled', { defer: (work) => c.executionCtx.waitUntil(work) })
  );
  c.executionCtx.waitUntil(
    notifyMerchantOfStoreOrder(c.env, {
      merchantId: String(order.merchant_id ?? ''),
      orderId: id,
      event: 'cancelled_by_admin',
    })
  );
  return true;
}

/**
 * 409 for every admin door that would re-open a cancelled order that held a
 * gift line (0175, trg_orders_gift_reopen_guard): the cancellation returned
 * the gift to its owner, who may already have ordered it again.
 */
function giftReopenRefusal(): HttpError {
  return new HttpError(
    409,
    'هذا الطلب يحتوي هدية أُعيدت إلى صاحبها عند الإلغاء؛ لا يمكن إعادة فتحه. أنشئ طلباً جديداً.',
    'GIFT_ORDER_REOPEN_REFUSED'
  );
}

/**
 * 409 for every admin door that would re-open a cancelled order whose stock
 * cannot come back with it (owner 2026-11-10; DECISIONS row 310,
 * worker/lib/orderInventory.ts planOrderReopen): its units were taken and put
 * back on the shelf, so a re-open would be a new sale; or its units were only
 * held, and are no longer free to hold again. The order stays cancelled.
 */
function reopenStockRefusal(reason: ReopenRefusal): HttpError {
  return reason === 'ORDER_REOPEN_STOCK_RETURNED'
    ? new HttpError(409,
      'أُعيدت قطع هذا الطلب إلى المخزون بعد خصمها عند الإلغاء؛ لا يُعاد فتحه. أنشئ طلباً جديداً. / This order\'s units went back on the shelf when it was cancelled; it cannot be re-opened. Create a new order. / پارچەکانی ئەم داواکارییە لە کاتی هەڵوەشاندنەوەدا گەڕێنرانەوە بۆ کۆگا؛ دووبارە ناکرێتەوە. داواکارییەکی نوێ دروست بکە.',
      'ORDER_REOPEN_STOCK_RETURNED')
    : new HttpError(409,
      'لم تعد قطع هذا الطلب متوفرة لحجزها من جديد؛ يبقى ملغى. / This order\'s units are no longer free to hold again; it stays cancelled. / پارچەکانی ئەم داواکارییە ئیتر بەردەست نین بۆ دووبارە گلدانەوە؛ هەڵوەشاوە دەمێنێتەوە.',
      'ORDER_REOPEN_STOCK_UNAVAILABLE');
}

/**
 * 409 for every admin door that would re-open a cancelled order whose coupon
 * use came back at the cancellation (0191, trg_coupon_redemption_reclaim) and
 * has since been spent again or switched off — re-opening would hand the order
 * a discount whose use belongs to another order. The order stays cancelled.
 */
const ORDER_REOPEN_COUPON_SPENT_RE = /COUPON_(PER_USER_LIMIT|GLOBAL_LIMIT|INACTIVE)/;
function couponSpentReopenRefusal(): HttpError {
  return new HttpError(
    409,
    'لا يمكن إعادة فتح هذا الطلب: الكود أو رصيد الاستبدال الذي استخدمه عاد لصاحبه عند الإلغاء ثم استُخدم مرة أخرى أو أُوقف. أنشئ طلباً جديداً. / This order cannot be re-opened: the code or trade-in credit it used came back when it was cancelled and has since been used again or switched off. Create a new order.',
    'ORDER_REOPEN_COUPON_SPENT'
  );
}

/**
 * 409 for every admin door that would re-open a cancelled order whose released use is a trade-in
 * credit whose old device the shop has not received (0192, trg_trade_in_credit_needs_intake_reclaim;
 * review F-15). The order stays cancelled.
 */
function tradeInNotReceivedReopenRefusal(): HttpError {
  return new HttpError(
    409,
    'لا يمكن إعادة فتح هذا الطلب: رصيد الاستبدال الذي استخدمه لا يُصرف قبل استلام الجهاز القديم. أنشئ طلباً جديداً بعد الاستلام. / This order cannot be re-opened: the trade-in credit it used cannot be spent before the old device is received. Create a new order once it is.',
    'ORDER_REOPEN_TRADE_IN_NOT_RECEIVED'
  );
}

/** 409 for every admin door that would cancel a delivered order that completed a trade-in (0192): it is returned instead. */
function tradeInDeliveredRefusal(): HttpError {
  return new HttpError(409, 'A delivered order that completed a trade-in is not cancelled; open a return instead.', 'TRADE_IN_ORDER_DELIVERED');
}

/** 409 for every admin door that would move a price-held order (0140). */
function priceHeldRefusal(orderId: string): HttpError {
  return new HttpError(409, PRICE_APPROVAL_PENDING_MESSAGE, 'PRICE_APPROVAL_PENDING', { order_id: orderId });
}

/**
 * 409 for every admin door that would confirm, prepare, ship or book a courier
 * for an order whose estimated lines still wait for their final price (0218,
 * trigger T8): settle them first from «تأكيد السعر النهائي». Its Sorani is in
 * packages/contracts/src/priceEstimates.ts (the admin screens resolve the code).
 */
function estimateUnconfirmedRefusal(orderId: string): HttpError {
  return new HttpError(409, PRICE_ESTIMATE_UNCONFIRMED_MESSAGE, 'PRICE_ESTIMATE_UNCONFIRMED', { order_id: orderId });
}

/** 409 for every admin door that would re-open a cancelled order that held estimated lines (0218, trigger T9). */
function estimateReopenRefusal(): HttpError {
  return new HttpError(409, PRICE_ESTIMATE_REOPEN_REFUSED_MESSAGE, 'PRICE_ESTIMATE_REOPEN_REFUSED');
}

/** The estimate gate's own aborts, as the admin doors answer them (a lost race or an older pre-check). */
/** 409 INSPECTION_NOT_DONE: a pre-dispatch inspection bought on the order is still open (0234). */
function inspectionNotDoneRefusal(): HttpError {
  return new HttpError(409, INSPECTION_NOT_DONE_MESSAGE, 'INSPECTION_NOT_DONE');
}

function estimateAbortRefusal(e: unknown, orderId: string): HttpError | null {
  if (isEstimateGateAbort(e)) return estimateUnconfirmedRefusal(orderId);
  if (isEstimateReopenAbort(e)) return estimateReopenRefusal();
  return null;
}

const ORDER_TRANSITIONS: Record<string, string[]> = {
  pending: ['confirmed', 'processing', 'shipped', 'delivered', 'cancelled'],
  confirmed: ['pending', 'processing', 'shipped', 'delivered', 'cancelled'],
  processing: ['pending', 'confirmed', 'shipped', 'delivered', 'cancelled'],
  shipped: ['pending', 'confirmed', 'processing', 'delivered', 'cancelled'],
  // Reversible only one step, and only to correct a mis-tap.
  delivered: ['shipped'],
  // A cancelled order can be re-opened; re-confirming re-deducts the stock.
  cancelled: ['pending', 'confirmed', 'processing'],
};

/** The states in which the stock has been taken out of inventory. */
const STOCK_DEDUCTED_STATES = new Set(['confirmed', 'processing', 'shipped', 'delivered']);

/**
 * The tracking stages an order can be in, and the moves available from where
 * it stands. Feeds the admin panel so the panel does not have to hold its own
 * copy of the path — the one place the rules live is the server.
 */
adminRoutes.get('/orders/:id/stages', async (c) => {
  const id = c.req.param('id');
  const row = await c.env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first<Record<string, unknown>>();
  if (!row) throw notFound('Order not found');
  const order = stageRowFrom(row);
  const { results: history } = await c.env.DB.prepare(
    'SELECT stage, status, source, changed_at, changed_by, note FROM order_status_history WHERE order_id = ? ORDER BY changed_at'
  )
    .bind(id)
    .all<{ stage: string; changed_at: string }>();

  const path = stagesFor(order.shipping_type);
  return c.json({
    success: true,
    shipping_type: order.shipping_type,
    stage: order.stage,
    stage_source: order.stage_source,
    stage_changed_at: order.stage_changed_at,
    next_stage: order.next_stage || null,
    next_stage_at: order.next_stage_at,
    path: stagePath(order.shipping_type, order.stage, history ?? []).map((v) => ({
      ...v,
      label_ar: stageLabel(v.stage, order.shipping_type, 'ar'),
      label_en: stageLabel(v.stage, order.shipping_type, 'en'),
      label_ckb: stageLabel(v.stage, order.shipping_type, 'ckb'),
    })),
    // What the admin may actually pick. Computed here so a panel can render
    // the real options instead of the whole path greyed out — the six-option
    // bug the owner already reported once was a panel guessing this.
    available: [...path, 'cancelled' as OrderStage]
      .filter((to) => canMoveStage(order.stage, to, order.shipping_type))
      .map((to) => ({
        stage: to,
        source: STAGE_SOURCE[to],
        label_ar: stageLabel(to, order.shipping_type, 'ar'),
        label_en: stageLabel(to, order.shipping_type, 'en'),
        label_ckb: stageLabel(to, order.shipping_type, 'ckb'),
      })),
    history: history ?? [],
  });
});

/**
 * An admin moving an order along its path. The stage is the authority for
 * what the customer is told; the legacy status is kept in step underneath by
 * moveOrderStage, so the stock lifecycle and every existing filter still work.
 */
/**
 * Runs the stage sweep now, instead of waiting for the next cron tick.
 *
 * The cron fires every fifteen minutes, which is right for a shop and wrong
 * for an owner who has just shortened a wait in the settings and wants to see
 * it take effect. It is the same function the cron calls — not a second
 * implementation — so what this promotes is exactly what the cron would have.
 */
// ---------------------------------------------------------------- printing

/**
 * Everything the paper needs, read from the ORDER as it was placed.
 *
 * Nothing is recomputed. A receipt that recalculates a total is a receipt
 * that can disagree with the order it is a receipt for — and the customer is
 * holding the disagreement.
 */
async function receiptDataFor(c: Context<AppContext>, id: string) {
  const o = await c.env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first<Record<string, unknown>>();
  if (!o) throw notFound('Order not found');
  const [{ results: items }, invoice] = await Promise.all([
    c.env.DB.prepare(`${ORDER_ITEMS_SELECT} WHERE oi.order_id = ? ORDER BY oi.rowid`).bind(id).all<Record<string, unknown>>(),
    c.env.DB.prepare('SELECT invoice_no FROM invoices WHERE order_id = ? ORDER BY revision DESC LIMIT 1')
      .bind(id).first<{ invoice_no: string }>().catch(() => null),
  ]);
  const address = safeParse<Record<string, unknown>>(o.address_snapshot, {});
  const coupon = safeParse<{ code?: string; discount_iqd?: number; pool?: unknown[] } | null>(o.coupon_snapshot, null);
  // Several reward coupons on one order (0225): their count, where one coupon says its code.
  const couponPoolSize = Array.isArray(coupon?.pool) ? coupon.pool.length : 0;
  const pos = o.origin === 'pos';
  const counterSerials = pos ? await posSerialsByItem(c.env.DB, id) : null;
  const shippingType = asShippingType(o.shipping_type);
  // The named parts of the total (row 364): the code apart from the Levo Care part discount, and the
  // member's discount — so the paper adds up like the screen (worker/lib/orderBreakdown.ts).
  const breakdown = orderBreakdown(o, items ?? [], Number(o.merchandise_iqd) || 0);
  const part = (key: string) => Math.abs(breakdown.rows.find((r) => r.key === key)?.amount_iqd ?? 0);
  const careByItem = new Map(
    (Array.isArray((coupon as { care_offers?: unknown } | null)?.care_offers) ? ((coupon as unknown as { care_offers: Array<Record<string, unknown>> }).care_offers) : [])
      .map((x) => [String(x.order_item_id ?? ''), Math.trunc(Number(x.discount_iqd) || 0)] as const)
  );

  return {
    order: o,
    address,
    /** What is physically in the parcel (row 364): every top-level line but the membership — a gift or a draw prize ships. */
    physical_count: (items ?? []).filter((it) => !it.bundle_parent_item_id && isPhysicalLine(it)).reduce((n, it) => n + (Number(it.qty) || 0), 0),
    data: {
      order_id: String(o.id),
      invoice_no: pos ? null : invoice?.invoice_no ?? null,
      created_at: String(o.created_at ?? ''),
      customer_name: String(address.name || (pos ? 'زبون حضوري' : '')),
      phone: String(address.phone ?? ''),
      governorate: String(address.governorate ?? ''),
      area: String(address.area ?? ''),
      address: String(address.address ?? ''),
      landmark: String(address.landmark ?? ''),
      notes: String(address.notes ?? ''),
      // PRICED LINES ONLY, with a bundle's parts listed under it. The
      // components carry `unit_price_iqd = 0` by design (the money is on the
      // parent), so printing them as receipt lines would put four 0 IQD rows
      // naming the member products on the customer's paper copy (§6.3).
      lines: (items ?? [])
        .filter((it) => !it.bundle_parent_item_id)
        .map((it) => {
          const kids = (items ?? []).filter(
            (k) => String(k.bundle_parent_item_id ?? '') === String(it.id)
          );
          const notes = receiptServiceNotes(it, typeof it.services_snapshot === 'string' && it.services_snapshot ? orderServicesView(it.services_snapshot) : null, careByItem.get(String(it.id)) ?? 0);
          for (const sn of counterSerials?.get(String(it.id)) ?? []) notes.push({ ar: 'السيريال ' + sn, en: 'S/N ' + sn });
          return {
            name: String(it.name_snapshot ?? ''),
            variant: String(it.option_snapshot ?? ''),
            qty: Number(it.qty) || 0,
            unit_iqd: Number(it.unit_price_iqd) || 0,
            line_iqd: Number(it.line_total_iqd) || 0,
            ...(notes.length ? { notes } : {}),
            ...(kids.length
              ? {
                  included: kids.map((k) => ({
                    name: String(k.name_snapshot ?? ''),
                    variant: String(k.option_snapshot ?? ''),
                    qty: Number(k.qty) || 0,
                  })),
                }
              : {}),
          };
        }),
      // Only the adjustments this order actually carried. A zero row is
      // filtered by the renderer, so an order with no coupon prints no
      // coupon line rather than "coupon: 0".
      adjustments: [
        { label_ar: 'خصم العضوية', label_en: 'Membership discount', amount_iqd: part('membership_discount'), negative: true },
        // The typed code or the reward coupons — never the Levo Care part offer, which has no code and its own row.
        { label_ar: couponPoolSize > 1 ? couponPoolLabel(couponPoolSize, 'ar') : `خصم الكود ${coupon?.code ?? ''}`.trim(),
          label_en: couponPoolSize > 1 ? couponPoolLabel(couponPoolSize, 'en') : `Coupon ${coupon?.code ?? ''}`.trim(),
          amount_iqd: part('coupon'), negative: true },
        { label_ar: 'خصم ليفو كير على قطعة', label_en: 'Levo Care part discount', amount_iqd: part('care_offer'), negative: true },
        { label_ar: 'خصم النقاط', label_en: 'Points', amount_iqd: Number(o.points_discount_iqd) || 0, negative: true },
        { label_ar: 'ضريبة الدفع عند الاستلام', label_en: 'Cash on delivery tax', amount_iqd: Math.max(0, Math.trunc(Number(o.cod_tax_iqd) || 0)), negative: false },
        { label_ar: 'من المحفظة', label_en: 'Wallet', amount_iqd: Number(o.wallet_applied_iqd) || 0, negative: true },
        // «يتم الحساب داخل تطبيق جني» — without this row the receipt shows the
        // full price against a door amount of one delivery fee and does not
        // add up, and a customer looking at it cannot see why they are being
        // asked for 5,000 on a 904,000 order.
        { label_ar: 'مدفوع عبر تطبيق جني', label_en: 'Paid via Gini', amount_iqd: Number(o.gini_paid_iqd) || 0, negative: true },
        // The customer-approved price adjustment (0140), signed, so the lines
        // above the total still add up to it.
        { label_ar: 'تعديل السعر', label_en: 'Price adjustment',
          amount_iqd: Math.abs(Math.trunc(Number(o.price_adjustment_iqd) || 0)), negative: (Number(o.price_adjustment_iqd) || 0) < 0 },
      ],
      subtotal_iqd: Number(o.subtotal_iqd) || 0,
      shipping_iqd: Number(o.shipping_iqd) || 0,
      total_iqd: Number(o.total_iqd) || 0,
      due_on_delivery_iqd: pos ? 0 : Number(o.due_on_delivery_iqd) || 0,
      payment_method: String(o.payment_method_id ?? ''),
      /**
       * WHERE THIS ORDER STANDS WITH THE BANK — on the sheet staff work from.
       *
       * The receipt is what a packer has in front of them, and on a Gini order
       * the thing they must check before touching it is whether the barcode
       * was scanned. `gini_state` is that check; the order number is what they
       * look it up in the app by. Null on every other payment method, so
       * nothing extra prints on an ordinary receipt.
       */
      gini:
        String(o.payment_method_id ?? '') === 'gini'
          ? {
              order_no: String(o.gini_order_no ?? ''),
              state: giniStateOf(o.gini_state),
              paid_iqd: Number(o.gini_paid_iqd) || 0,
              hold_until: o.gini_hold_until ?? null,
              received_at: o.gini_received_at ?? null,
            }
          : null,
      shipping_type_label: SHIPPING_TYPE_LABELS[shippingType].ar,
      support_code: String(safeParse<{ ref?: string } | null>(o.support_snapshot, null)?.ref ?? ''),
    },
  };
}

const printLang = (c: Context<AppContext>): 'ar' | 'en' => (c.req.query('lang') === 'en' ? 'en' : 'ar');
const wantsPrint = (c: Context<AppContext>) => c.req.query('print') === '1';

/** وصل الشراء — the receipt the shop hands over or puts in the box. */
adminRoutes.get('/orders/:id/receipt', async (c) => {
  const id = c.req.param('id');
  const { data } = await receiptDataFor(c, id);
  if (c.req.query('format') === 'escpos') {
    // Raw bytes for a shop with a networked printer and a print server. A
    // browser cannot open a printer itself; this is a body that server can
    // forward, rendered from the same data as the HTML.
    c.header('Content-Type', 'text/plain; charset=utf-8');
    c.header('Cache-Control', 'no-store');
    return c.body(escposReceipt(data, int(c.req.query('cols') ?? 48, 'cols', { min: 24, max: 96 })));
  }
  c.header('Cache-Control', 'no-store');
  asDocument(c);
  return c.html(renderPurchaseReceipt(data, printLang(c), wantsPrint(c),
    int(c.req.query('width') ?? 80, 'width', { min: 50, max: 110 })));
});

/**
 * وصل الضمان — printed ALONGSIDE the purchase receipt for devices.
 *
 * Refuses rather than printing an empty form. A blank warranty slip in a
 * customer's hand is a promise nobody made, and the units only exist once
 * the order is delivered (that is when the warranty clock starts), so before
 * then there is genuinely nothing to print and the message says so.
 */
adminRoutes.get('/orders/:id/warranty-receipt', async (c) => {
  const id = c.req.param('id');
  const { data } = await receiptDataFor(c, id);
  const { results: units } = await c.env.DB.prepare(
    `SELECT iu.id, iu.unit_index, iu.delivered_at, iu.warranty_base_months, iu.warranty_ext_months,
            iu.warranty_start_at, iu.warranty_end_at, iu.policy_version, oi.name_snapshot, ds.serial_raw
       FROM order_item_units iu
       JOIN order_items oi ON oi.id = iu.order_item_id
       LEFT JOIN device_serials ds ON ds.unit_id = iu.id
      WHERE iu.order_id = ?
      ORDER BY iu.order_item_id, iu.unit_index`
  ).bind(id).all<Record<string, unknown>>();

  const warranted = (units ?? []).filter((u) => (Number(u.warranty_base_months) || 0) + (Number(u.warranty_ext_months) || 0) > 0);
  // Owner decision 3: a resold device's paper runs from its FIRST delivery
  // (also for a resale recorded before its origin was), and a used-listing
  // resale prints its used-sale period on its own line.
  const starts = await originStarts(
    c.env.DB,
    warranted.map((u) => ({
      id: String(u.id),
      delivered_at: (u.delivered_at as string | null) ?? null,
      warranty_start_at: (u.warranty_start_at as string | null) ?? null,
      policy_version: u.policy_version,
    }))
  ).catch(() => new Map<string, string | null>());
  if (warranted.length === 0) {
    throw badRequest(
      'This order has no warranted device units yet — warranty starts at delivery, so there is nothing to print.',
      'NO_WARRANTY_UNITS'
    );
  }

  // The owner's PUBLISHED warranty policy, in the language being printed,
  // falling back to Arabic — never a paraphrase written here. No published
  // policy prints no terms block at all rather than invented ones.
  const lang = printLang(c);
  const policy =
    (await c.env.DB.prepare(
      "SELECT body FROM policy_documents WHERE key = 'warranty' AND status = 'published' AND lang = ? ORDER BY version DESC LIMIT 1"
    ).bind(lang).first<{ body: string }>().catch(() => null)) ??
    (await c.env.DB.prepare(
      "SELECT body FROM policy_documents WHERE key = 'warranty' AND status = 'published' AND lang = 'ar' ORDER BY version DESC LIMIT 1"
    ).first<{ body: string }>().catch(() => null));

  c.header('Cache-Control', 'no-store');
  asDocument(c);
  return c.html(renderWarrantyReceipt(
    {
      order_id: data.order_id,
      invoice_no: data.invoice_no,
      created_at: data.created_at,
      customer_name: data.customer_name,
      phone: data.phone,
      units: warranted.map((u) => ({
        product_name: String(u.name_snapshot ?? ''),
        serial: (u.serial_raw as string | null) ?? null,
        unit_index: Number(u.unit_index) || 0,
        months: (Number(u.warranty_base_months) || 0) + (Number(u.warranty_ext_months) || 0),
        starts_at: starts.get(String(u.id)) ?? (u.warranty_start_at as string | null) ?? null,
        ends_at: (u.warranty_end_at as string | null) ?? null,
        used_sale: (() => {
          const used = unitIdentity(u.policy_version).used_sale;
          return used ? { months: used.months, end_at: used.end_at } : null;
        })(),
      })),
      // The owner's published warranty policy, not a paraphrase of it.
      terms: String(policy?.body ?? '').slice(0, 1200),
    },
    lang,
    wantsPrint(c),
    int(c.req.query('width') ?? 80, 'width', { min: 50, max: 110 })
  ));
});

function labelFrom(data: Awaited<ReturnType<typeof receiptDataFor>>['data'], order: Record<string, unknown>, itemCount: number) {
  return {
    order_id: data.order_id,
    customer_name: data.customer_name,
    phone: data.phone,
    governorate: data.governorate,
    area: data.area,
    address: data.address,
    landmark: data.landmark,
    notes: data.notes,
    // WHAT IS STILL OWED AT THE DOOR, for every payment method — see the
    // shipment-creation call below for why the cash arm used to read
    // `total_iqd` and why that over-collected a part-prepaid order.
    cod_iqd: Math.max(0, Number(order.due_on_delivery_iqd) || 0),
    item_count: itemCount,
    tracking_no: String(order.delivery_tracking_no ?? ''),
    created_at: data.created_at,
  };
}

/** One delivery sticker. */
adminRoutes.get('/orders/:id/label', async (c) => {
  const id = c.req.param('id');
  const { data, order, physical_count: count } = await receiptDataFor(c, id);
  c.header('Cache-Control', 'no-store');
  asDocument(c);
  return c.html(renderDeliveryLabel(labelFrom(data, order, count), printLang(c), wantsPrint(c)));
});

/**
 * A sheet of stickers for NEW orders — "طباعة ستيكرات الطلبات الجديدة".
 *
 * "New" is defined HERE, once, and it means an order that has not been
 * dispatched: stage `received` or `confirmed`. Printing a sticker for a
 * parcel already on a motorbike is how the same order goes out twice.
 *
 * The `ids` parameter narrows it to an explicit selection, so an admin can
 * print the six they just packed rather than every open order — and even
 * then the new-only rule still applies, because a selection is a convenience
 * and not permission to re-print a dispatched order.
 */
adminRoutes.get('/labels', async (c) => {
  const idsRaw = str(c.req.query('ids'), 'ids', { max: 2000, required: false });
  const ids = idsRaw ? idsRaw.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 100) : [];
  const limit = int(c.req.query('limit') ?? 50, 'limit', { min: 1, max: 100 });
  // The queue is longer than one sheet on any busy day (177 undispatched
  // orders against a 50-sticker page, in the database this was found on). It
  // used to print the oldest fifty and say nothing, which is how a warehouse
  // ships the wrong set: `offset` makes the rest REACHABLE, and the sheet's
  // banner makes the truncation VISIBLE. Neither alone is a fix.
  const offset = int(c.req.query('offset') ?? 0, 'offset', { min: 0, max: 100000 });

  const NEW_STAGES = ['received', 'confirmed'];
  const placeholders = NEW_STAGES.map(() => '?').join(',');
  const sql = ids.length
    ? `SELECT * FROM orders WHERE stage IN (${placeholders}) AND id IN (SELECT value FROM json_each(?)) ORDER BY created_at`
    : `SELECT * FROM orders WHERE stage IN (${placeholders}) ORDER BY created_at LIMIT ? OFFSET ?`;
  // The ids travel as ONE json_each parameter: 2 stages + 100 ids would pass the
  // live D1's 100-parameter cap (review F1).
  const binds = ids.length ? [...NEW_STAGES, JSON.stringify(ids)] : [...NEW_STAGES, limit, offset];
  const { results } = await c.env.DB.prepare(sql).bind(...binds).all<Record<string, unknown>>();

  // The whole undispatched queue, counted separately: the page cannot report
  // what it does not print, and a count derived from the page is always the
  // page's own length, which is the bug this exists to close.
  const totalRow = await c.env.DB.prepare(
    `SELECT COUNT(*) AS n FROM orders WHERE stage IN (${placeholders})`
  ).bind(...NEW_STAGES).first<{ n: number }>();
  const total = Number(totalRow?.n ?? 0);

  const orderIds = (results ?? []).map((o) => String(o.id));
  const counts = new Map<string, number>();
  if (orderIds.length) {
    const { results: rows } = await c.env.DB.prepare(
      // A bundle counts ONCE — its component rows are the physical truth behind
      // it, not four more things on the label (docs/BUNDLES_MYSTERY.md §6.3).
      // The membership bought with the order is not in the parcel (row 364): the
      // whole row is read so a database before 0235 (no `line_kind`) still answers.
      `SELECT * FROM order_items
        WHERE order_id IN (SELECT value FROM json_each(?)) AND bundle_parent_item_id IS NULL`
    ).bind(JSON.stringify(orderIds)).all<Record<string, unknown>>();
    for (const r of rows ?? []) {
      if (!isPhysicalLine(r)) continue;
      counts.set(String(r.order_id), (counts.get(String(r.order_id)) ?? 0) + (Number(r.qty) || 0));
    }
  }

  const labels = (results ?? []).map((o) => {
    const address = safeParse<Record<string, unknown>>(o.address_snapshot, {});
    return {
      order_id: String(o.id),
      customer_name: String(address.name ?? ''),
      phone: String(address.phone ?? ''),
      governorate: String(address.governorate ?? ''),
      area: String(address.area ?? ''),
      address: String(address.address ?? ''),
      landmark: String(address.landmark ?? ''),
      notes: String(address.notes ?? ''),
      // The same one column the sticker and the courier dispatch read.
      cod_iqd: Math.max(0, Number(o.due_on_delivery_iqd) || 0),
      item_count: counts.get(String(o.id)) ?? 0,
      tracking_no: String(o.delivery_tracking_no ?? ''),
      created_at: String(o.created_at ?? ''),
    };
  });

  // An explicit selection is its own complete sheet — there is no "rest" to
  // link to, so it reports only what it holds.
  const nextOffset = offset + labels.length;
  const url = new URL(c.req.url);
  url.searchParams.set('offset', String(nextOffset));
  url.searchParams.set('limit', String(limit));
  const batch = ids.length
    ? { total: labels.length, offset: 0 }
    : {
        total,
        offset,
        nextUrl: nextOffset < total ? `${url.pathname}${url.search}` : undefined,
      };

  c.header('Cache-Control', 'no-store');
  asDocument(c);
  return c.html(renderLabelSheet(labels, printLang(c), wantsPrint(c), batch));
});

// ------------------------------------------------------------ local delivery

/**
 * Builds the courier driver, or throws the honest 503 that says why not.
 *
 * A missing credential is not a server error and must not read like one. The
 * message names the SETTING, never a value — the owner's rule is that no
 * token or login ever leaves the Worker, and that includes leaving it inside
 * an error message.
 */
async function deliveryDriverOrFail(c: Context<AppContext>): Promise<DeliveryDriver> {
  const wire = await getSetting(c.env.DB, 'deliveryConfig');
  const driver = alwaseetDriver(c.env, wire);
  if ('configured' in driver) {
    throw new HttpError(
      503,
      `${driver.reason} Missing: ${driver.missing.join(', ')}.`,
      'DELIVERY_NOT_CONFIGURED',
      { missing: driver.missing }
    );
  }
  return driver;
}

/** What is and is not set up, for the admin screen. Names only, no values. */
adminRoutes.get('/delivery/config', async (c) => {
  const wire = (await getSetting(c.env.DB, 'deliveryConfig')) as Record<string, unknown>;
  const driver = alwaseetDriver(c.env, wire);
  const mappings = await listStatusMap(c.env.DB, ALWASEET).catch(() => []);
  return c.json({
    success: true,
    provider: ALWASEET,
    credentials_configured: !('configured' in driver),
    missing_credentials: 'configured' in driver ? driver.missing : [],
    // The wire config is not secret — it is endpoint paths and field names —
    // so it is safe to show and to edit from the panel.
    wire: wire ?? {},
    statuses_known: mappings.length,
    statuses_mapped: mappings.filter((m) => m.internal_stage !== '').length,
  });
});

/**
 * Refreshes the courier's OFFICIAL status list — "اجلب قائمة الحالات الرسمية
 * من GET /v1/merchant/statuses ولا تعتمد على نصوص hardcoded".
 *
 * Never touches mappings the owner already made: a refresh that silently
 * unmapped a status would break every order using it.
 */
adminRoutes.post('/delivery/statuses/refresh', async (c) => {
  const adminUser = c.get('user')!;
  const driver = await deliveryDriverOrFail(c);
  const res = await driver.listStatuses();
  if (!res.ok) throw badRequest(res.error, 'DELIVERY_API_ERROR', { retryable: res.retryable });
  const now = new Date().toISOString();
  const out = await upsertRemoteStatuses(c.env.DB, driver.provider, res.value, now);
  await audit(c.env.DB, adminUser.id, 'delivery.statuses_refresh', driver.provider, out);
  return c.json({ success: true, ...out, statuses: await listStatusMap(c.env.DB, driver.provider) });
});

adminRoutes.get('/delivery/statuses', async (c) => {
  return c.json({ success: true, statuses: await listStatusMap(c.env.DB, ALWASEET) });
});

/** The owner's alwaseet_status_id -> internal stage mapping, one row at a time. */
adminRoutes.put('/delivery/statuses/:remoteId', async (c) => {
  const adminUser = c.get('user')!;
  // D39 (DECISIONS row 396): the owner's alone. A mapping decides which parcels the courier sync moves into
  // «تم التوصيل» or «ملغى» — wages, investor shares and wallet refunds follow — so nobody else edits it.
  const authority = assertMoneyAuthority(c, { act: 'courier_status_map' });
  const remoteId = c.req.param('remoteId');
  const body = await c.req.json().catch(() => ({}));
  const stage = str(body.stage, 'stage', { max: 40, required: false });
  // '' clears a mapping, which is how an owner says "I do not know what this
  // means yet" — and an unmapped status leaves orders alone.
  if (stage && !(stage in STAGE_SOURCE)) throw badRequest(`Unknown stage "${stage}"`);
  await setStatusMapping(c.env.DB, ALWASEET, remoteId, stage, new Date().toISOString());
  await audit(c.env.DB, adminUser.id, 'delivery.status_map', remoteId, { stage, authority: authority.audit });
  return c.json({ success: true, statuses: await listStatusMap(c.env.DB, ALWASEET) });
});

/**
 * Creates the courier shipment for one order — the admin's action at
 * "جارٍ تجهيز التوصيل المحلي".
 *
 * Refuses to create a SECOND shipment for an order that already has one:
 * a double-tap would put two drivers on the same parcel and leave us syncing
 * the wrong id.
 *
 * AND REFUSES AN UNSCANNED GINI ORDER, for the same reason the two admin
 * doors do. «يجب اعلام منصه جني بانه استلم المنتج قبل ان يتم تجهيز الطلب» —
 * handing the parcel to a courier IS preparing it, and it is the point of no
 * return: once a shipment exists, the 15-minute courier sweep force-moves the
 * order through `moveOrderStage` (worker/lib/delivery/sync.ts) into shipped /
 * delivered, both inside STOCK_DEDUCTED_STATES, with no gate of its own.
 *
 * The gate belongs HERE and not in that sweep. The courier reports what
 * physically happened; refusing to record a delivered parcel would leave
 * inventory believing shipped units are still on the shelf. Gated here, an
 * unscanned Gini order can never acquire a `delivery_remote_id` in the first
 * place, so the sweep never sees one.
 */
adminRoutes.post('/orders/:id/delivery', async (c) => {
  const adminUser = c.get('user')!;
  const id = c.req.param('id');
  const driver = await deliveryDriverOrFail(c);

  const order = await c.env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first<Record<string, unknown>>();
  if (!order) throw notFound('Order not found');
  // A courier shipment copies the door amount — never while that amount is
  // waiting on the customer's price decision (0140).
  if (isPriceHeld(order)) throw priceHeldRefusal(id);
  // …nor while an estimated line waits for its final price (0218). Asked
  // BEFORE the courier is called: a shipment booked at the courier and then
  // refused here (trigger T8 is the backstop on the store below) would carry a
  // door amount nobody agreed to. An unreadable answer refuses (503) — the
  // courier is never called on a guess. A database without 0218 has no line.
  let estimateHeld: boolean;
  try {
    estimateHeld = await hasOpenEstimates(c.env.DB, id);
  } catch (e) {
    console.error('estimate gate unreadable at the courier door', id, e instanceof Error ? e.message : String(e));
    throw estimatesReadFailed();
  }
  if (estimateHeld) throw estimateUnconfirmedRefusal(id);
  // «الفحص قبل الشحن» (0234; owner ruling): a courier booking IS the hand-over,
  // so an open inspection refuses it BEFORE the courier is called
  // (trg_orders_inspection_gate is the backstop on the store below).
  if (await openInspectionBlocksDispatch(c.env.DB, id)) throw inspectionNotDoneRefusal();
  if (order.delivery_remote_id) {
    throw badRequest('This order already has a delivery shipment.', 'SHIPMENT_EXISTS', {
      remote_id: order.delivery_remote_id,
      tracking_no: order.delivery_tracking_no ?? '',
    });
  }
  if (giniBlocksConfirmation(order)) {
    throw badRequest(GINI_RECEIPT_REQUIRED_MESSAGE, GINI_RECEIPT_REQUIRED, {
      gini_state: giniStateOf(order.gini_state),
      gini_order_no: String(order.gini_order_no ?? ''),
    });
  }
  // §19 THE SERIAL GATE at the real point of no return (critique H2): a
  // courier shipment hands the parcel over, and the courier sync then moves
  // the order without any gate. The owner may override with a reason.
  const deliveryBody = ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  const serialGate = await serialGateForMove(
    c.env,
    serialActor(c.env, adminUser),
    id,
    String(order.status ?? ''),
    'out_for_delivery',
    str(deliveryBody.serials_override_reason, 'serials_override_reason', { max: 500, required: false })
  );
  const address = safeParse<Record<string, unknown>>(order.address_snapshot, {});
  // THE COURIER GETS THE PARENT NAME AND THE PHYSICAL COUNT (§6.3). A courier
  // is a third party: they carry one box holding one bundle, and listing its
  // member products would tell them what is inside it — and would double the
  // count on the waybill.
  //
  // AND IT CARRIES THE SELECTION (docs/ux/COLOUR-QUANTITIES.md §7): three
  // colours of one filament are three different things in the box, and the
  // stored `option_snapshot` is the authority for which ones were sold. Only
  // for an ORDINARY line: a bundle parent's snapshot is its member list, so a
  // parent (a line with child lines) is printed as its name and count.
  //
  // PHYSICAL LINES ONLY (row 364): the membership bought with the order is not in the box — it used to be
  // counted and named on the waybill. A gift line and a Levo Care draw prize ARE in the box and stay.
  // `order_items.*` so a database before 0235 (no `line_kind`) still answers.
  const { results: allItems } = await c.env.DB.prepare(
    `SELECT order_items.*,
            EXISTS (SELECT 1 FROM order_items k WHERE k.order_id = order_items.order_id AND k.bundle_parent_item_id = order_items.id) AS composition_parent
       FROM order_items WHERE order_id = ? AND bundle_parent_item_id IS NULL`
  ).bind(id).all<{ name_snapshot: string; option_snapshot: string | null; qty: number; composition_parent: number } & Record<string, unknown>>();
  const items = (allItems ?? []).filter(isPhysicalLine);

  const res = await driver.createShipment({
    orderId: String(order.id),
    customerName: String(address.name ?? ''),
    phone: String(address.phone ?? ''),
    governorate: String(address.governorate ?? ''),
    area: String(address.area ?? ''),
    address: String(address.address ?? ''),
    landmark: String(address.landmark ?? ''),
    notes: String(address.notes ?? ''),
    /**
     * WHAT THE DRIVER COLLECTS AT THE DOOR — the order's own stored figure.
     *
     * This used to read `payment_method_id === 'cash' ? total_iqd : 0`, and it
     * was wrong in two directions.
     *
     * 0 FOR EVERYTHING THAT IS NOT CASH. That held while "not cash" meant
     * "already paid in full", and Gini ended it: those orders settle their
     * GOODS inside the app and still owe the delivery fee in cash — «ويتم دفع
     * التوصيل فقط». Sending 0 puts the driver on the doorstep with nothing to
     * collect and loses the fee on every Gini delivery, silently, because a
     * shipment created for 0 is not an error anywhere.
     *
     * AND `total_iqd` FOR CASH. A cash order can be PARTLY prepaid — the
     * 50,000 printer home-delivery advance is debited from the wallet at
     * checkout — and `total_iqd` still names the whole price. Handing the
     * courier that figure collects the advance a second time, from a customer
     * who already paid it.
     *
     * `due_on_delivery_iqd` is the one column that answers the question being
     * asked: what is still owed at the door, tax included, frozen at
     * checkout. The two label paths above read it now as well, so the sticker,
     * the receipt and the courier's own record cannot say three things.
     */
    amountIqd: Math.max(0, Number(order.due_on_delivery_iqd) || 0),
    itemCount: (items ?? []).reduce((n, i) => n + Number(i.qty || 0), 0),
    itemsSummary: courierItemsSummary(items ?? [], 500),
  });

  if (!res.ok) {
    // The order is NOT moved and NOT marked as shipped. The error is stored
    // so the admin sees it on the order rather than only in a toast.
    await c.env.DB.prepare('UPDATE orders SET delivery_error = ? WHERE id = ?')
      .bind(res.error.slice(0, 500), id).run();
    throw badRequest(res.error, 'DELIVERY_API_ERROR', { retryable: res.retryable });
  }

  const now = new Date().toISOString();
  const storeShipment = c.env.DB.prepare(
    `UPDATE orders SET delivery_provider = ?, delivery_remote_id = ?, delivery_tracking_no = ?,
            delivery_status_id = ?, delivery_status_text = ?, delivery_synced_at = ?, delivery_error = ''
      WHERE id = ?`
  ).bind(driver.provider, res.value.remoteId, res.value.trackingNo, res.value.statusId, res.value.statusText, now, id);
  // The owner's gate override rides the SAME batch that stores the shipment
  // it allowed (integrity review #12): the shipment is never on the order
  // without the override's audit row, and a failed audit is not swallowed.
  try {
    if (serialGate.overridden) await c.env.DB.batch([storeShipment, ...serialGate.statements]);
    else await storeShipment.run();
  } catch (e) {
    // T8 refused to record the shipment (0218): unreachable after the pre-check
    // above (a settled line never re-opens), answered as the gate all the same.
    const refusal = isInspectionGateAbort(e) ? inspectionNotDoneRefusal() : estimateAbortRefusal(e, id);
    if (refusal) {
      console.error('courier shipment created but refused by the estimate / inspection gate', id, res.value.remoteId);
      throw refusal;
    }
    throw e;
  }
  await audit(c.env.DB, adminUser.id, 'delivery.shipment_create', id, {
    provider: driver.provider, remote_id: res.value.remoteId, tracking_no: res.value.trackingNo,
  });
  // The re-check H2 asks for — an unlink that landed while the courier was
  // being called is recorded and reported, never silently shipped. (From here
  // on S1 refuses staff edits: the order has a delivery_remote_id.)
  let serialNotes: string[] | undefined;
  if (!serialGate.overridden && serialGate.statements.length) {
    const after = await serialGateState(c.env, id);
    if (after.applies && after.missing.length) {
      serialNotes = ['SERIALS_MISSING_AFTER_SHIPMENT'];
      await c.env.DB.batch(
        (await auditStatements(c.env.DB, adminUser.id, 'serial.prep_gate_breach', id, { missing: after.missing, remote_id: res.value.remoteId })).statements
      ).catch((e) => console.error('serial gate breach audit failed', e));
    }
  }

  // The stage is NOT advanced here. "لا تستخدم Timer للانتقال إلى في الطريق
  // إليك" — creating a shipment is not the courier picking it up, and only
  // the courier's own status may say that.
  return c.json({
    success: true,
    provider: driver.provider,
    remote_id: res.value.remoteId,
    tracking_no: res.value.trackingNo,
    ...(serialNotes ? { notes: serialNotes } : {}),
  });
});

/** The owner's "مزامنة حالة الوسيط" button, for one order. */
adminRoutes.post('/orders/:id/delivery/sync', async (c) => {
  const adminUser = c.get('user')!;
  const id = c.req.param('id');
  const driver = await deliveryDriverOrFail(c);
  const res = await syncOrderDelivery(c.env, driver, id);
  await audit(c.env.DB, adminUser.id, 'delivery.sync', id, { outcome: res.outcome });
  // An error is reported as an error, but with 200: the sync ran, it just
  // could not reach the courier, and the admin needs to see WHICH it was.
  return c.json({ success: true, ...res });
});

/** The same sync the cron runs, on demand. */
adminRoutes.post('/delivery/sync', async (c) => {
  const adminUser = c.get('user')!;
  const driver = await deliveryDriverOrFail(c);
  const report = await sweepDeliveryStatuses(c.env, driver, 100);
  await audit(c.env.DB, adminUser.id, 'delivery.sync_all', driver.provider, {
    scanned: report.scanned, moved: report.moved, errors: report.errors,
  });
  return c.json({ success: true, ...report });
});

adminRoutes.post('/orders/sweep-stages', async (c) => {
  const adminUser = c.get('user')!;
  const report = await sweepDueStages(c.env, 200);
  await audit(c.env.DB, adminUser.id, 'order.stage_sweep', '', {
    scanned: report.scanned, promoted: report.promoted, skipped: report.skipped,
  });
  return c.json({ success: true, ...report });
});

/**
 * THE GINI RECEIPT GATE — «يجب اعلام منصه جني بانه استلم المنتج قبل ان يتم
 * تجهيز الطلب من الاداره».
 *
 * Gini's purchase closes when the customer's receipt barcode is scanned; that
 * scan is what tells the bank the goods were handed over. Until it happens
 * Levonis is holding stock against a purchase the platform does not yet
 * consider complete, and preparing the order would hand the goods over with
 * nothing on Gini's side saying so.
 *
 * IT IS KEYED ON CROSSING THE STOCK BOUNDARY, not on landing on `confirmed`.
 * Every stage from `confirmed` onwards maps to a legacy status inside
 * STOCK_DEDUCTED_STATES, and that crossing is what turns the checkout's hold
 * into a real decrement — so an admin jumping an unscanned order straight to
 * a warehouse stage has to meet the same refusal as one pressing confirm.
 *
 * Cancelling is deliberately NOT gated: an order nobody scanned is exactly
 * the order staff may need to let go of, and the sweep does the same thing on
 * the clock.
 */
async function refuseUnscannedGini(c: Context<AppContext>, orderId: string, legacyTarget: string) {
  if (!STOCK_DEDUCTED_STATES.has(legacyTarget)) return;
  const row = await c.env.DB.prepare(
    'SELECT payment_method_id, gini_state, gini_order_no FROM orders WHERE id = ?'
  )
    .bind(orderId)
    .first<Record<string, unknown>>();
  if (!row || !giniBlocksConfirmation(row)) return;
  throw badRequest(GINI_RECEIPT_REQUIRED_MESSAGE, GINI_RECEIPT_REQUIRED, {
    gini_state: giniStateOf(row.gini_state),
    gini_order_no: String(row.gini_order_no ?? ''),
  });
}

/**
 * «تاكيد مسح باركود الاستلام» — staff scan the barcode Gini gave the customer,
 * and the order becomes preparable.
 *
 * THE ORDER OF EVENTS IS THE OWNER'S AND IT IS BACKWARDS FROM EVERY OTHER
 * PAYMENT METHOD. Normally goods move and then money follows; here the scan
 * tells Gini the customer HAS the product — «يعتبر انه استلم المنتج» — and
 * only then may the shop prepare it. That is the bank's flow, not ours, and
 * the gate above is the only thing that keeps the two steps in that order.
 *
 * ONE SCAN, RECORDED WITH ITS BARCODE. The flip is conditional on the state
 * we read, so two members of staff scanning the same parcel leave exactly one
 * winner and the second is told it was already done rather than overwriting
 * the first scan's time. An order whose hold already expired is NOT revived
 * here: its stock went back to the shelf and may since have been sold, so
 * reviving it from a barcode would promise goods that are no longer there.
 */
adminRoutes.post('/orders/:id/gini-receipt', async (c) => {
  const adminUser = c.get('user')!;
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => ({}));
  // The barcode is whatever Gini printed; we store it, we do not parse it.
  // Refusing an unfamiliar shape would block a real handover over a format
  // the bank is free to change.
  const barcode = str(body.barcode, 'barcode', { min: 1, max: 120 });

  const order = await c.env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first<Record<string, unknown>>();
  if (!order) throw notFound('Order not found');
  if (String(order.payment_method_id ?? '') !== 'gini') {
    throw badRequest('This order was not paid through the Gini app.', 'NOT_A_GINI_ORDER');
  }
  const state = giniStateOf(order.gini_state);
  if (state === 'received') {
    throw badRequest('The Gini receipt for this order was already scanned.', 'GINI_ALREADY_RECEIVED', {
      received_at: order.gini_received_at ?? null,
    });
  }
  if (state === 'expired') {
    throw badRequest(
      'انتهت مهلة هذا الطلب وأُلغي قبل مسح الباركود — اطلب من الزبون إنشاء طلب جديد. / This order\'s Gini hold expired and it was cancelled before the barcode was scanned — the customer needs to place a new order.',
      'GINI_HOLD_EXPIRED'
    );
  }
  // A CANCELLED ORDER WAS NEVER HANDED OVER, so there is nothing to tell the
  // bank. A manual cancellation — by the customer or by an admin — leaves
  // `gini_state` at 'awaiting_receipt' (only the sweep writes 'expired', and
  // its candidates are pending orders), so the state check above lets a
  // cancelled order straight through to the scan form. Recording a receipt on
  // it would write the one record the owner keeps to answer a dispute —
  // «يجب اعلام منصه جني بانه استلم المنتج» — asserting the customer took goods
  // that never shipped, and would silently clear the GINI_RECEIPT_REQUIRED
  // gate for anyone who later re-opens the order. Re-open it first, then scan.
  if (String(order.status ?? '') === 'cancelled') {
    throw badRequest(
      'هذا الطلب ملغى — أعِد فتحه قبل تسجيل مسح باركود الاستلام. / This order is cancelled — re-open it before recording the receipt scan.',
      'ORDER_CANCELLED'
    );
  }

  const now = new Date().toISOString();
  const res = await c.env.DB.prepare(
    // `status <> 'cancelled'` repeats the guard above inside the fence, so an
    // order cancelled between the read and this write loses the race instead
    // of being stamped as received.
    `UPDATE orders
        SET gini_state = 'received', gini_receipt_barcode = ?1, gini_received_at = ?2, updated_at = ?2
      WHERE id = ?3 AND gini_state = 'awaiting_receipt' AND status <> 'cancelled'`
  )
    .bind(barcode, now, id)
    .run();
  if ((res.meta.changes ?? 0) === 0) {
    throw badRequest('The order changed while you were editing — reload and retry');
  }

  await audit(c.env.DB, adminUser.id, 'order.gini_receipt', id, {
    gini_order_no: String(order.gini_order_no ?? ''),
    barcode,
  });
  return c.json({ success: true, gini_state: 'received', received_at: now });
});

// The delivery mark must immediately follow the flip. A cash handover belongs to that
// same batch and reads the mark, so a stale click can never book a second receipt.
async function manualDelivery(c: Context<AppContext>, order: Record<string, unknown>, at: string) {
  const mark = await deliveryMarkStatements(c.env, { orderId: String(order.id), actor: c.get('user')!, at });
  const payment = mark.statements.length ? await pickupPaymentStatements(c, order, mark.id, at) : [];
  return { id: mark.id, statements: [...mark.statements, ...payment], pickup: payment.length > 0 };
}

// The serial and payment fences both use ops_guards. Report a serial problem only
// when there is one, so a competing collection does not ask for an unrelated scan.
async function handoverRace(c: Context<AppContext>, id: string, pickup = false, overridden = false) {
  const state = await serialGateState(c.env, id);
  if (pickup && (overridden || (!state.missing.length && !state.lot_conflicts.length)))
    return conflict('تغيّر الطلب أو المبلغ المحصّل. حدّث الطلب قبل المحاولة مجدداً.', 'PICKUP_PAYMENT_CHANGED');
  return serialsRequiredError(state);
}

adminRoutes.patch('/orders/:id/stage', async (c) => {
  const adminUser = c.get('user')!;
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => ({}));
  const to = str(body.stage, 'stage', { max: 40 }) as OrderStage;
  if (!(to in STAGE_SOURCE)) throw badRequest(`Unknown stage "${to}"`);
  const note = str(body.note, 'note', { max: 500, required: false });
  // D39 (DECISIONS row 396): a walk-back of a delivered order, or a cancel that returns wallet money or points, is
  // the financial scope's; a cancel after delivery is the owner's — asked before anything is written.
  const current = await c.env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first<Record<string, unknown>>();
  const moveAuthority = current ? orderMoveAuthority(c, current, STAGE_LEGACY_STATUS[to]) : null;
  await refuseUnscannedGini(c, id, STAGE_LEGACY_STATUS[to]);
  // §19 THE SERIAL GATE (0178; ships OFF): a forward move into a hand-over
  // stage needs every serial-required unit linked. The pre-read gives the
  // missing list; the fence rides the flip itself (critique H2). The owner may
  // pass `serials_override_reason` instead, audited in the same batch.
  const serialGate = await serialGateForMove(
    c.env,
    serialActor(c.env, adminUser),
    id,
    String(current?.status ?? ''),
    to,
    str(body.serials_override_reason, 'serials_override_reason', { max: 500, required: false })
  );
  // D39: who marked it delivered rides the flip (right after it: a lost race writes no mark). The click is the time.
  const nowIso = new Date().toISOString();
  const mark = to === 'delivered' && current && String(current.status) !== 'delivered'
    ? await manualDelivery(c, current, nowIso)
    : null;

  // A COMMUNITY-STORE ORDER is cancelled by its own operation and is never
  // re-opened (see `adminStoreOrderMove` below); every other stage move of it
  // is the platform's ordinary one.
  const storeOrder = await c.env.DB.prepare("SELECT * FROM orders WHERE id = ? AND seller_type = 'merchant'")
    .bind(id)
    .first<Record<string, unknown>>();
  if (storeOrder) {
    const handled = await adminStoreOrderMove(c, storeOrder, STAGE_LEGACY_STATUS[to], note);
    if (handled) return c.json({ success: true, stage: 'cancelled', legacy_status: 'cancelled', next_stage: null, next_stage_at: null });
  }

  const res = await moveOrderStage(c.env, {
    orderId: id,
    to,
    source: 'manual',
    changedBy: adminUser.id,
    note,
    // The customer's message about this move leaves right after the response
    // rather than at the next outbox cron (worker/lib/orderNotify.ts).
    defer: (work) => c.executionCtx.waitUntil(work),
    guardStatements: [...(mark?.statements ?? []), ...serialGate.statements],
    now: nowIso,
    // The authority above was judged on `current`; the move must find the order as it was judged (security review).
    ...(current ? { expect: { status: String(current.status ?? ''), delivered_at: String(current.delivered_at ?? '') } } : {}),
  });
  if (!res.moved) {
    if (res.reason === 'NOT_FOUND') throw notFound('Order not found');
    if (res.reason === 'SERIALS_REQUIRED') throw await handoverRace(c, id, mark?.pickup, serialGate.overridden);
    if (res.reason === 'RACED') throw badRequest('The order changed while you were editing — reload and retry');
    if (res.reason === 'REFUNDED_ORDER') throw badRequest('تم إرجاع رصيد هذا الطلب؛ لا يمكن إعادة فتحه. أنشئ طلباً جديداً ليتم احتساب الدفعة من جديد.', 'REFUNDED_ORDER');
    if (res.reason === 'GIFT_ORDER_REOPEN_REFUSED') throw giftReopenRefusal();
    if (res.reason === 'ORDER_REOPEN_COUPON_SPENT') throw couponSpentReopenRefusal();
    if (res.reason === 'ORDER_REOPEN_STOCK_RETURNED' || res.reason === 'ORDER_REOPEN_STOCK_UNAVAILABLE') throw reopenStockRefusal(res.reason);
    if (res.reason === 'ORDER_REOPEN_TRADE_IN_NOT_RECEIVED') throw tradeInNotReceivedReopenRefusal();
    if (res.reason === 'TRADE_IN_ORDER_DELIVERED') throw tradeInDeliveredRefusal();
    // «أُرجع، لا يُلغى» (Q7, DECISIONS row 319): a return already gave part of it back.
    if (res.reason === 'ORDER_CANCEL_RETURNED') throw returnedOrderCancelRefusal();
    // 0235: the membership bought with this order started — it is final; return the printer instead.
    if (res.reason === 'ORDER_MEMBERSHIP_ACTIVE') throw new HttpError(409, ORDER_MEMBERSHIP_ACTIVE_MESSAGE, 'ORDER_MEMBERSHIP_ACTIVE');
    if (res.reason === 'ORDER_MEMBERSHIP_CORRECTED') throw new HttpError(409, ORDER_MEMBERSHIP_CORRECTED_MESSAGE, 'ORDER_MEMBERSHIP_CORRECTED');
    // «الفحص قبل الشحن» (0234): finish the inspection first.
    if (res.reason === 'INSPECTION_NOT_DONE') throw inspectionNotDoneRefusal();
    // «بانتظار موافقة الزبون على السعر» (0140): withdraw the proposal or wait.
    if (res.reason === 'PRICE_APPROVAL_PENDING') throw priceHeldRefusal(id);
    // «بانتظار تأكيد السعر النهائي» (0218): settle the estimated lines first.
    if (res.reason === 'PRICE_ESTIMATE_UNCONFIRMED') throw estimateUnconfirmedRefusal(id);
    if (res.reason === 'PRICE_ESTIMATE_REOPEN_REFUSED') throw estimateReopenRefusal();
    // The re-claim trigger refused (§17 decision 4). The transition itself is
    // legal, so ILLEGAL_STAGE_MOVE would send staff hunting a nonexistent
    // transition bug — and the sibling status route already answers this exact
    // situation correctly, so the two admin doors must not disagree.
    if (res.reason === 'OFFER_LIMIT_REACHED') {
      throw badRequest(
        'This order cannot be re-opened: its offer allowance was used again after the cancellation.',
        'OFFER_LIMIT_REACHED'
      );
    }
    throw badRequest(`Cannot move this order from "${res.from}" to "${to}"`, 'ILLEGAL_STAGE_MOVE', {
      from: res.from,
      to,
    });
  }

  // Reaching `delivered` grants device warranties and purchase points. That
  // lives in the legacy PATCH handler below and is NOT duplicated here: an
  // admin marking an order delivered by stage is routed through the same
  // grant path so the two can never award different things.
  const notes = [...res.notes];
  if (to === 'delivered') {
    const effects = await deliveredEffects(c, id);
    if (effects.deviceUnitsWarning) notes.push(effects.deviceUnitsWarning);
  }

  await audit(c.env.DB, adminUser.id, 'order.stage', id, {
    from: res.from, to, source: 'manual',
    legacy: `${res.legacy_from} -> ${res.legacy_to}`,
    next_stage: res.next_stage, next_stage_at: res.next_stage_at,
  });
  // D39 rule 7: the finance activity names who delivered, walked back or cancelled with a refund.
  const marked = mark?.statements.length ? await auditDeliveryMark(c.env.DB, adminUser.id, id, mark.id, 'stage') : null;
  if (moveAuthority && current) await auditOrderMove(c.env.DB, adminUser.id, current, res.legacy_to, moveAuthority);
  return c.json({
    success: true,
    stage: to,
    legacy_status: res.legacy_to,
    next_stage: res.next_stage,
    next_stage_at: res.next_stage_at,
    ...(notes.length ? { notes } : {}),
    ...(marked?.self_benefit === 1 ? { held_for_owner: true } : {}),
  });
});

/**
 * 0235 — THE OWNER'S CORRECTION (owner ruling 2026-11-17 ~10:20):
 *   POST /api/admin/orders/:id/membership-correction   { reason }
 * An order whose membership already started is never cancelled by staff or by
 * the customer (ORDER_MEMBERSHIP_ACTIVE). The OWNER may still correct it: this
 * door cancels the order through the stage door (forced, from any stage) and,
 * in that same batch, ends the membership, marks its purchase cancelled
 * ('owner_correction') and writes an audit row; the order's ordinary cancel
 * refund carries the money back. Anyone but the owner: 403 OWNER_ONLY.
 * An order with no started membership: 409 NO_STARTED_MEMBERSHIP (use the
 * ordinary cancel).
 */
adminRoutes.post('/orders/:id/membership-correction', async (c) => {
  const adminUser = c.get('user')!;
  if (adminUser.role !== 'admin' || !isOwner(c.env, adminUser)) throw ownerOnly();
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => ({}));
  const reason = str(body.reason, 'reason', { min: 3, max: 500 });
  const started = (await orderMembershipPurchases(c.env.DB, id)).filter((p) => p.state === 'active');
  if (!started.length) throw new HttpError(409, OWNER_CORRECTION_NOTHING, 'NO_STARTED_MEMBERSHIP');
  const res = await moveOrderStage(c.env, {
    orderId: id,
    to: 'cancelled',
    source: 'manual',
    changedBy: adminUser.id,
    note: reason,
    force: true,
    defer: (work) => c.executionCtx.waitUntil(work),
    membershipCorrection: { actorId: adminUser.id, reason },
  });
  if (!res.moved) {
    if (res.reason === 'NOT_FOUND') throw notFound('Order not found');
    if (res.reason === 'RACED') throw badRequest('The order changed while you were editing — reload and retry');
    if (res.reason === 'ORDER_CANCEL_RETURNED') throw returnedOrderCancelRefusal();
    if (res.reason === 'TRADE_IN_ORDER_DELIVERED') throw tradeInDeliveredRefusal();
    throw badRequest(`Cannot cancel this order (${res.reason ?? 'refused'})`, res.reason ?? 'ILLEGAL_STAGE_MOVE', { from: res.from });
  }
  await audit(c.env.DB, adminUser.id, 'order.membership_correction', id, {
    from: res.from, legacy: `${res.legacy_from} -> ${res.legacy_to}`, reason,
    purchases: started.map((p) => p.id),
  });
  return c.json({
    success: true,
    stage: 'cancelled',
    legacy_status: res.legacy_to,
    membership_purchases: (await orderMembershipPurchases(c.env.DB, id)).map((p) => ({ id: p.id, ...orderMembershipPublic(p) })),
  });
});

adminRoutes.patch('/orders/:id', async (c) => {
  const adminUser = c.get('user')!;
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => ({}));
  const next = oneOf(body.status, 'status', [
    'pending', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled',
  ] as const);
  const adminNote = str(body.adminNote, 'adminNote', { max: 500, required: false });

  const order = await c.env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first<Record<string, unknown>>();
  if (!order) throw notFound('Order not found');
  // Held for the customer's price decision (0140) — cancelling included: the
  // admin withdraws the proposal first, then uses this door.
  if (isPriceHeld(order)) throw priceHeldRefusal(id);
  const from = String(order.status);
  if (!ORDER_TRANSITIONS[from]?.includes(next)) {
    throw badRequest(`Cannot move an order from "${from}" to "${next}"`);
  }
  // D39 (DECISIONS row 396): a walk-back of a delivered order, or a cancel that returns wallet money or points, is
  // the financial scope's; a cancel after delivery is the owner's.
  const moveAuthority = orderMoveAuthority(c, order, next);
  // «الفحص قبل الشحن» (0234; owner ruling): this dropdown may not hand a printer
  // to the courier (a direct order's «shipped») or mark it delivered while its
  // inspection is open — refused BEFORE orders.status is written, like the stage
  // door. trg_orders_inspection_gate refuses the same write inside the flip.
  {
    const target = stageForLegacyStatus(next, asShippingType(order.shipping_type));
    if (INSPECTION_GATED_STAGES.has(target) && target !== String(order.stage ?? '') && (await openInspectionBlocksDispatch(c.env.DB, id))) {
      throw inspectionNotDoneRefusal();
    }
  }
  // The same refusal the stage door applies, on the same condition — this
  // dropdown is still the fastest way to move an order and must not be the
  // way round the rule.
  if (giniBlocksConfirmation(order) && STOCK_DEDUCTED_STATES.has(next)) {
    throw badRequest(GINI_RECEIPT_REQUIRED_MESSAGE, GINI_RECEIPT_REQUIRED, {
      gini_state: giniStateOf(order.gini_state),
      gini_order_no: String(order.gini_order_no ?? ''),
    });
  }

  // A COMMUNITY-STORE ORDER: cancelled by its own operation, never re-opened
  // (`adminStoreOrderMove`). Its other transitions take the path below.
  if (String(order.seller_type ?? '') === 'merchant') {
    if (await adminStoreOrderMove(c, order, next, adminNote)) return c.json({ success: true });
  }
  // §19 the serial gate, on the stage this status lands on (a pre-order's
  // `shipped` is `handed_to_carrier`, which the gate does not guard).
  const serialGate = await serialGateForMove(
    c.env,
    serialActor(c.env, adminUser),
    id,
    from,
    stageForLegacyStatus(next, asShippingType(order.shipping_type)),
    str(body.serials_override_reason, 'serials_override_reason', { max: 500, required: false })
  );

  // delivered_at is stamped in the SAME conditional update as the status flip
  // so a concurrent transition can never produce a delivered order without it.
  //
  // AND IT IS STAMPED ONCE, NOT ON EVERY FLIP. This line used to re-stamp
  // unconditionally while the stage door (worker/lib/orderStageOps.ts:177)
  // COALESCEd and kept the first value — so the two doors to the same event
  // disagreed, and which one an admin happened to press decided when the
  // customer's clocks started.
  //
  // That is not a tidiness point. `delivered_at` IS the start of the warranty
  // (worker/routes/warranty.ts:494) and of the seven-day return window
  // (worker/routes/returns.ts:7-8) — «الضمان والاسترجاع يبدأ من تاريخ
  // تم التوصيل». An admin toggling a delivered order back to shipped and
  // forward again re-stamped it to today, which silently re-opened a return
  // window that had already closed and moved the warranty's end a month out.
  // The customer received the goods once; there is one date.
  //
  // EXCEPT ON A COMMUNITY-STORE ORDER (review F5), whose `delivered_at` is
  // neither a warranty nor a return window (store orders are returned through
  // support) but the start of the three days after which the merchant is paid.
  // A store order walked back from delivered was NOT delivered; the clock
  // starts again from the delivery that really happened.
  const flipStmt = c.env.DB.prepare(
    next === 'delivered'
      ? `UPDATE orders SET status = ?, admin_note = ?,
           delivered_at = CASE WHEN seller_type = 'merchant' THEN strftime('%Y-%m-%dT%H:%M:%fZ','now')
                               ELSE COALESCE(NULLIF(delivered_at,''), strftime('%Y-%m-%dT%H:%M:%fZ','now')) END,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE id = ? AND status = ? AND COALESCE(delivered_at,'') = ?`
      : `UPDATE orders SET status = ?, admin_note = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE id = ? AND status = ? AND COALESCE(delivered_at,'') = ?`
    // The flip is fenced on the row the authority above was judged on — its status AND its delivery stamp (a walk-back
    // keeps the stamp, so delivered → shipped → … can return to the same status with a cancel-after-delivery inside).
  ).bind(next, adminNote, id, from, String(order.delivered_at ?? ''));

  // D39: who marked it delivered rides the flip, right after it (a lost race writes no mark). The click is the time.
  const mark = next === 'delivered' ? await manualDelivery(c, order, new Date().toISOString()) : null;

  let stockNote: string | null = null;
  let flipped: number;
  if (next === 'cancelled') {
    // A cancellation is ONE transaction: the status flip, the stock return
    // (§7 — a release when the order was never confirmed, a restore when it
    // was), the refund of wallet money and points, the points-reservation
    // flip and the pending-accrual cancellation (orderCancelOps — the same
    // statements the customer's cancel runs). This route used to flip first,
    // post only the two refund rows from a later batch, and never touch the
    // reservation or the accrual. A lost flip aborts the whole batch.
    // «أُرجع، لا يُلغى» (Q7, DECISIONS row 319): not when a return already gave part of it back.
    if (await orderReturnMoved(c.env.DB, id)) throw returnedOrderCancelRefusal();
    // 0235: an order whose membership started is never cancelled (the membership is final).
    if (await orderMembershipActive(c.env.DB, id)) throw new HttpError(409, ORDER_MEMBERSHIP_ACTIVE_MESSAGE, 'ORDER_MEMBERSHIP_ACTIVE');
    const stock = await planOrderReturn(c.env.DB, id, adminUser.id);
    try {
      const res = await c.env.DB.batch([
        flipStmt,
        ...(stock.plan?.statements ?? []),
        ...(await cancelledOrderRefundStatements(c.env, order, 'admin', new Date().toISOString())),
      ]);
      flipped = res[0]?.meta.changes ?? 0;
    } catch (e) {
      const again = await c.env.DB.prepare('SELECT status FROM orders WHERE id = ?').bind(id).first<{ status: string }>();
      if (again && again.status !== from) throw badRequest('The order changed while you were editing — reload and retry');
      // 0192 (S-P2): a delivered order that completed a trade-in is returned, never cancelled.
      if (/TRADE_IN_ORDER_DELIVERED/.test(e instanceof Error ? e.message : String(e))) throw tradeInDeliveredRefusal();
      if (isOrderMembershipActiveAbort(e)) throw new HttpError(409, ORDER_MEMBERSHIP_ACTIVE_MESSAGE, 'ORDER_MEMBERSHIP_ACTIVE');
      // A return refunded between the read above and the batch: the refund's fence aborted it.
      if (await orderReturnMoved(c.env.DB, id)) throw returnedOrderCancelRefusal();
      throw e;
    }
    stockNote = stockReturnNote(stock.kind, stock.plan?.applied ?? 0);
  } else if (from === 'cancelled') {
    // RE-OPENING. The slot this order released when it was cancelled has to
    // come back with it (§17 decision 4). A refund makes this order's old
    // prepaid amounts unusable: create a new order instead of treating money
    // already returned to the buyer as a payment. The guard shares the flip's
    // transaction so a concurrent historical repair cannot slip past it.
    // Its stock (DECISIONS row 310): units only held are held again in this
    // batch, under its own fence; units taken and put back refuse the re-open.
    // 0235: an owner-corrected order stays cancelled (its membership is not revived; the trigger guards the flip).
    if ((await orderMembershipPurchases(c.env.DB, id)).some((p) => p.cancel_reason === 'owner_correction')) {
      throw new HttpError(409, ORDER_MEMBERSHIP_CORRECTED_MESSAGE, 'ORDER_MEMBERSHIP_CORRECTED');
    }
    const reopenStock = await planOrderReopen(c.env.DB, id, adminUser.id);
    if (reopenStock.refused) throw reopenStockRefusal(reopenStock.refused);
    try {
      const res = await c.env.DB.batch([
        flipStmt,
        c.env.DB.prepare(`UPDATE orders SET status=CASE WHEN NOT EXISTS(
          SELECT 1 FROM wallet_transactions t WHERE t.user_id=orders.user_id AND t.ref=orders.id
            AND t.type='deposit' AND t.status='approved'
            AND t.id IN ('wtx_refund_'||orders.id||'_usd','wtx_refund_'||orders.id||'_pts')
          ) THEN status ELSE NULL END WHERE id=?`).bind(id),
        reclaimOrderRedemptionsStatement(c.env.DB, id),
        ...(reopenStock.plan?.statements ?? []),
      ]);
      flipped = res[0]?.meta.changes ?? 0;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // The units were taken between the plan and the commit: the fence rolled it all back.
      if (reopenStock.plan && msg.includes('actual = expected')) throw reopenStockRefusal('ORDER_REOPEN_STOCK_UNAVAILABLE');
      // A second, concurrent re-open planned the same next hold: the first one won.
      if (reopenStock.plan && msg.includes('UNIQUE constraint failed: inventory_ledger')) throw badRequest('The order changed while you were editing — reload and retry');
      if (msg.includes('NOT NULL constraint failed: orders.status')) {
        throw badRequest('تم إرجاع رصيد هذا الطلب؛ لا يمكن إعادة فتحه. أنشئ طلباً جديداً ليتم احتساب الدفعة من جديد.', 'REFUNDED_ORDER');
      }
      if (msg.includes('OFFER_PER_USER_LIMIT') || msg.includes('OFFER_GLOBAL_LIMIT')) {
        throw badRequest(
          'This order cannot be re-opened: its offer allowance was used again after the cancellation.',
          'OFFER_LIMIT_REACHED'
        );
      }
      if (msg.includes('GIFT_ORDER_REOPEN_REFUSED')) throw giftReopenRefusal();
      if (isOrderMembershipCorrectedAbort(e)) throw new HttpError(409, ORDER_MEMBERSHIP_CORRECTED_MESSAGE, 'ORDER_MEMBERSHIP_CORRECTED');
      if (ORDER_REOPEN_COUPON_SPENT_RE.test(msg)) throw couponSpentReopenRefusal();
      if (msg.includes('TRADE_IN_DEVICE_NOT_RECEIVED')) throw tradeInNotReceivedReopenRefusal();
      // A cancelled order that held estimated lines stays cancelled (0218, T9).
      throw estimateAbortRefusal(e, id) ?? e;
    }
  } else if (serialGate.statements.length || mark?.statements.length) {
    try {
      flipped = (await c.env.DB.batch([flipStmt, ...(mark?.statements ?? []), ...serialGate.statements]))[0]?.meta.changes ?? 0;
    } catch (e) {
      if (isLostRace(e)) throw await handoverRace(c, id, mark?.pickup, serialGate.overridden);
      if (isInspectionGateAbort(e)) throw inspectionNotDoneRefusal();
      // This dropdown changes the STATUS first, so the estimate gate (0218, T8) refuses the flip itself.
      throw estimateAbortRefusal(e, id) ?? e;
    }
  } else {
    try {
      flipped = (await flipStmt.run()).meta.changes;
    } catch (e) {
      // «الفحص قبل الشحن» (0234): the inspection gate refused the flip itself.
      if (isInspectionGateAbort(e)) throw inspectionNotDoneRefusal();
      // «بانتظار تأكيد السعر النهائي» (0218, T8): no confirm, preparation or shipping before settlement.
      throw estimateAbortRefusal(e, id) ?? e;
    }
  }
  if (flipped === 0) throw badRequest('The order changed while you were editing — reload and retry');

  // §7 stock lifecycle. Confirmation turns the hold taken at checkout into a
  // real decrement (cancellation's return ran inside the batch above). Both
  // are idempotent through the inventory ledger, so a double-clicked
  // transition (or a replay after the status flip already landed) moves
  // nothing twice.
  //
  // The trigger is CROSSING THE BOUNDARY, not landing on one particular
  // status. Now that an order may go pending -> shipped directly, or come back
  // from cancelled to processing, keying the deduction off `next ===
  // 'confirmed'` would have silently skipped it.
  const wasDeducted = STOCK_DEDUCTED_STATES.has(from);
  const nowDeducted = STOCK_DEDUCTED_STATES.has(next);
  if (!wasDeducted && nowDeducted) {
    // THE FENCE ABORT IS AN OPERATOR NOTE, NOT A 500 (§3.3).
    //
    // `deductOrderStock` runs in its own batch after the status flip has
    // already committed, and `planOrderDeduction` appends a fence row to it. A
    // guard that held at plan time but broke at commit — a concurrent
    // `adjust_out`, a racing cancellation — makes the fence's CHECK abort that
    // batch, which is correct: nothing partial commits. But the throw used to
    // escape the route, so the admin saw a generic 500 for a transition that
    // had in fact succeeded, and a retry took the `wasDeducted` branch and
    // never attempted the deduction again. The same note the `rejected` branch
    // produces is the honest answer in both cases: the order IS confirmed, and
    // the stock needs a human. The un-deducted lines stay findable in one
    // indexed read — `reserve` ledger rows on this order with no matching
    // `deduct`.
    try {
      const res = await deductOrderStock(c.env.DB, id, adminUser.id);
      if (res.rejected > 0) {
        stockNote = `Stock could not be deducted for ${res.rejected} line(s) — check the product's stock before shipping.`;
      }
    } catch {
      stockNote = "Stock could not be deducted for this order — check the product's stock before shipping.";
    }
  }

  // Reversing a delivery does not un-grant what delivery granted. Say so
  // rather than letting the admin assume it did.
  let reversalNote: string | null = null;
  if (from === 'delivered' && next !== 'delivered') {
    reversalNote =
      'Moved back from delivered. Points already awarded, device records and warranty start dates are NOT reversed — they stay as they were granted.';
  }

  let deviceUnits: CreateUnitsResult | null = null;
  let deviceUnitsWarning: string | null = null;
  if (next === 'delivered') {
    const effects = await deliveredEffects(c, id);
    deviceUnits = effects.deviceUnits;
    deviceUnitsWarning = effects.deviceUnitsWarning;
  }

  if (next === 'cancelled') {
    // Money, points and stock were returned inside the cancellation batch
    // above (orderCancelOps). What remains is not money:
    // A cancelled order can no longer qualify referral rewards keyed on it —
    // cancel any still-undecided ones (never touches available/reserved/
    // fulfilled rewards, which an admin decided explicitly).
    const rewards = await c.env.DB.prepare(
      `UPDATE referral_rewards
          SET state = 'cancelled',
              decided_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
              decided_by = ?,
              admin_note = CASE WHEN admin_note = '' THEN ? ELSE admin_note END
        WHERE source_ref = ? AND state IN ('pending','qualified')`
    )
      .bind(adminUser.id, `Source order ${id} was cancelled`, id)
      .run();
    if (rewards.meta.changes > 0) {
      await audit(c.env.DB, adminUser.id, 'referral.reward_cancel', id, {
        reason: 'order_cancelled', count: rewards.meta.changes,
      });
    }
    // Row 303 R1 (policy 8.16): a printer's order cancelled takes its review code with it, and every gift
    // such a code opened that nobody ordered yet (worker/lib/gifts/reviewCode.ts). From ANY state: a delivered
    // order cannot be cancelled until it is walked back to shipped (ORDER_TRANSITIONS above), so a guard on
    // `from === 'delivered'` never ran. And a gift ordered in this order whose code died with its printer goes
    // with it instead of coming back to be ordered again (L1). An order with neither reads nothing.
    try {
      await voidReviewGiftsOfOrder(c.env, { orderId: id, actorId: adminUser.id, ref: `order_cancelled:${id}` });
    } catch (e) {
      console.error('review gifts not cancelled with order', id, e instanceof Error ? e.message : String(e));
    }
  }
  // Keep the tracking stage in step with the legacy status. The old dropdown
  // is still in the panel and still the fastest way to correct an order; if
  // it left the stage behind, the customer's tracker and the admin's list
  // would start telling two different stories about the same parcel.
  //
  // The stage chosen is the EARLIEST one carrying the new status — moving an
  // order to "shipped" must not tell the customer it already reached Iraq —
  // and the schedule is re-armed from now, which is what cancels whatever
  // automatic transition was pending.
  // The stage this move left the order at, and whether the stage door wrote
  // its own history row for it — the audit row below carries both, so the
  // merchant's timeline shows the stage (review F13) and never counts one
  // walk-back twice.
  let syncedStage: string | null = null;
  let stageRecorded = false;
  try {
    const shippingType = asShippingType(order.shipping_type);
    const targetStage = stageForLegacyStatus(next, shippingType);
    const currentStage = String(order.stage || 'received') as OrderStage;
    syncedStage = targetStage;
    if (targetStage !== currentStage) {
      const moved = await moveOrderStage(c.env, {
        orderId: id,
        to: targetStage,
        source: 'manual',
        changedBy: adminUser.id,
        note: adminNote || `Status changed to ${next}`,
        // The legality of this move was already decided by ORDER_TRANSITIONS
        // above, on the legacy statuses. Re-judging it on the stage path
        // would reject corrections the admin is entitled to make.
        force: true,
      });
      stageRecorded = moved.moved;
    }
  } catch (e) {
    console.error('stage sync failed for order', id, e);
  }

  await audit(c.env.DB, adminUser.id, 'order.status', id, {
    from,
    to: next,
    stage: syncedStage,
    stage_recorded: stageRecorded,
    stock: stockNote,
    reversal: reversalNote,
  });
  // D39 rule 7: the finance activity names who delivered, walked back or cancelled with a refund.
  const marked = mark?.statements.length ? await auditDeliveryMark(c.env.DB, adminUser.id, id, mark.id, 'status') : null;
  if (moveAuthority) await auditOrderMove(c.env.DB, adminUser.id, order, next, moveAuthority);

  // AFTER the audit and after the flip has committed, never before: a
  // notification for a transition that did not happen is worse than none.
  // Queued, so the admin's request does not wait on three providers, and
  // silent for `processing` — see NOTIFIED_ORDER_STATUSES.
  // `defer` sends the rows this call queued straight after the response, by
  // event-key prefix, instead of leaving them for the fifteen-minute cron.
  c.executionCtx.waitUntil(
    notifyOrderStatus(c.env, id, next, { defer: (work) => c.executionCtx.waitUntil(work) })
  );

  return c.json({
    success: true,
    ...(stockNote ? { stock_note: stockNote } : {}),
    ...(reversalNote ? { reversal_note: reversalNote } : {}),
    ...(deviceUnits ? { device_units: deviceUnits } : {}),
    ...(deviceUnitsWarning ? { device_units_warning: deviceUnitsWarning } : {}),
    ...(marked?.self_benefit === 1 ? { held_for_owner: true } : {}),
  });
});

// ---------------------------------------------------------------- coupons

// A cancelled order still refers to its coupon_id. For a code with history,
// reserve a unique internal name outside the public alphabet. The original
// name is then free for a new campaign with a new id and its own limits.
const deletedCouponCode = "'!deleted:' || id";

async function editableCoupon(db: D1Database, id: string) {
  const row = await db.prepare(`SELECT * FROM coupons WHERE id = ? AND code <> (${deletedCouponCode})`)
    .bind(id).first<{ id: string; code: string; trade_in_id?: string | null; reward_grant_id?: string | null }>();
  if (!row) throw notFound('Coupon not found');
  refuseTradeInCoupon(row);
  return row;
}

/**
 * Promo codes. The validation engine has existed since migration 0002 —
 * tiers, date windows, global and per-user limits, fixed and percentage
 * discounts, all enforced server-side at checkout — but there was no way to
 * CREATE one, so the storefront's promo box had nothing to accept and was
 * disabled with "قريباً" on it. This is the missing half.
 *
 * Redemptions are counted, not stored twice: the count comes from the
 * coupon_redemptions rows the checkout writes, so a coupon's usage can never
 * disagree with the orders that used it. Only LIVE uses count (row 237): a use
 * a cancelled order gave back ('released') is the same use the limits no
 * longer count, so «الاستخدام» agrees with what the next buyer is told.
 */
adminRoutes.get('/coupons', async (c) => {
  // THE REWARD COUPONS ARE NOT PROMO CODES (0220): one personal pair per
  // printer delivered would bury the owner's codes in a week. They are listed,
  // and managed, in Admin → Rewards (worker/routes/adminRewards.ts). A
  // database before 0220 has no such coupon, and is read without the filter.
  const list = (filter: string) =>
    c.env.DB.prepare(
      `SELECT c.*,
              (SELECT COUNT(*) FROM coupon_redemptions r WHERE r.coupon_id = c.id AND r.state = 'active') AS redeemed
         FROM coupons c ${filter} AND c.code <> (${deletedCouponCode})
         ORDER BY c.created_at DESC LIMIT 200`
    ).all<Record<string, unknown>>();
  // A Levo Care part offer's coupon (0243) is not a promo code either: it is issued and revoked from its
  // claim on the warranty desk (the id prefix names it, so no table is read that may be absent).
  const { results } = await list(`WHERE c.reward_grant_id IS NULL AND c.trade_in_id IS NULL AND ${notCareCouponSql('c')}`).catch((e: unknown) => {
    if (isSchemaMissing(e)) return list(`WHERE ${notCareCouponSql('c')}`);
    throw e;
  });
  const coupons = (results ?? []).map(row => ({ ...row, targets: couponTargets(row) }));
  const products = await selectedCouponProducts(c.env.DB, coupons.flatMap(row => row.targets?.map(t => t.product_id) ?? []));
  return c.json({ success: true, coupons, products });
});

adminRoutes.get('/coupons/products', async (c) => {
  const search = str(c.req.query('search'), 'search', { max: 100, required: false });
  const offset = int(c.req.query('offset'), 'offset', { min: 0, max: 100_000, def: 0 });
  return c.json({ success: true, ...await searchCouponProducts(c.env.DB, search, offset) });
});

/** Shared validation for create and update, so the two cannot drift apart. */
function couponFieldsFrom(body: Record<string, unknown>) {
  const kind = oneOf(body.kind, 'kind', ['fixed_iqd', 'percent'] as const);
  const value = int(body.value, 'value', { min: 1, max: kind === 'percent' ? 100 : 100_000_000 });
  const tierRaw = str(body.tier_required, 'tier_required', { max: 10, required: false });
  if (tierRaw && !['plus', 'pro', 'prime'].includes(tierRaw)) {
    throw badRequest('tier_required must be plus, pro or prime');
  }
  const startsAt = str(body.starts_at, 'starts_at', { max: 40, required: false });
  const endsAt = str(body.ends_at, 'ends_at', { max: 40, required: false });
  // A window that closes before it opens would silently never apply. Better
  // refused at the form than debugged from a customer's complaint.
  if (startsAt && endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) {
    throw badRequest('The end date must be after the start date');
  }
  const maxGlobalRaw = body.max_global;
  const maxGlobal =
    maxGlobalRaw === null || maxGlobalRaw === undefined || maxGlobalRaw === ''
      ? null
      : int(maxGlobalRaw, 'max_global', { min: 1, max: 1_000_000 });
  return {
    kind,
    value,
    tier_required: tierRaw || null,
    min_total_iqd: int(body.min_total_iqd ?? 0, 'min_total_iqd', { min: 0, max: 1_000_000_000 }),
    starts_at: startsAt || null,
    ends_at: endsAt || null,
    max_global: maxGlobal,
    max_per_user: int(body.max_per_user ?? 1, 'max_per_user', { min: 1, max: 1000 }),
    active: body.active === false ? 0 : 1,
  };
}

/**
 * A PROMO CODE IS A PUBLIC CODE: anyone holding it is paid by it. Issuing or
 * editing one is the owner's alone (owner decision 3, row 223: «الأكواد
 * العامة»); an assistant and a financial admin are refused at the door.
 * Retiring a code (DELETE below) gives nothing away and stays with every admin.
 */
adminRoutes.post('/coupons', requireMoneyAuthority('coupon_issue'), async (c) => {
  const adminUser = c.get('user')!;
  const body = await c.req.json().catch(() => ({}));
  // Stored uppercased, as the column has always assumed, and with spaces
  // stripped: a customer typing "save 10" must reach the same row.
  const code = str(body.code, 'code', { min: 3, max: 60 }).trim().toUpperCase().replace(/\s+/g, '');
  if (!/^[A-Z0-9_-]+$/.test(code)) throw badRequest('A code may use letters, digits, - and _ only');
  const f = couponFieldsFrom(body);
  const targets = await validateCouponTargets(c.env.DB, body.targets === undefined ? null : body.targets);
  // Keep store-wide creation compatible with databases before 0220.
  // A restricted code must always write its selections in the same insert.
  const restricted = targets.scope === 'selections';
  const id = newId('cpn');
  try {
    await c.env.DB.prepare(
      `INSERT INTO coupons (id, code, tier_required, kind, value, min_total_iqd, starts_at, ends_at,
         max_global, max_per_user, active, ${restricted ? 'scope, product_ids,' : ''} created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?, ${restricted ? '?,?,' : ''} strftime('%Y-%m-%dT%H:%M:%fZ','now'))`
    )
      .bind(id, code, f.tier_required, f.kind, f.value, f.min_total_iqd, f.starts_at, f.ends_at,
            f.max_global, f.max_per_user, f.active, ...(restricted ? [targets.scope, targets.product_ids] : []))
      .run();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.includes('UNIQUE')) throw badRequest('That code already exists', 'CODE_TAKEN');
    throw e;
  }
  await audit(c.env.DB, adminUser.id, 'coupon.create', id, { code, kind: f.kind, value: f.value, ...targets });
  return c.json({ success: true, id, code });
});

/**
 * A TRADE-IN CREDIT IS NOT A PROMO CODE (plan §1.3, owner decision 3). Its
 * coupon row carries the credit the money authority approved on the request
 * (`trade_in_requests.credit_iqd`); the trade-in desk mints, re-mints and
 * retires it behind the request's fence. The code editor neither rewrites it
 * (a value above the approval, a new end date, more uses) nor retires it (a
 * request awaiting payment with no live credit).
 */
function refuseTradeInCoupon(row: { id?: string | null; trade_in_id?: string | null; reward_grant_id?: string | null } | null): void {
  // A Levo Care part offer's coupon (0243) is issued and revoked from its claim on the warranty desk, never here.
  if (isCareCouponId(row?.id)) throw new HttpError(409, 'This coupon carries a Levo Care part offer — revoke the offer from its claim on the warranty desk.', 'CARE_PART_COUPON_MANAGED');
  if (row?.trade_in_id) throw new HttpError(409, moneyAuthorityMessage('TRADE_IN_COUPON_MANAGED'), 'TRADE_IN_COUPON_MANAGED');
  // A reward coupon (0220) carries the programme's terms as they were when it
  // was issued; Admin → Rewards withdraws or extends it, never this editor.
  if (row?.reward_grant_id) throw new HttpError(409, 'This coupon is a reward coupon — manage it in Admin → Rewards.', 'REWARD_COUPON_MANAGED');
}

adminRoutes.patch('/coupons/:id', requireMoneyAuthority('coupon_issue'), async (c) => {
  const adminUser = c.get('user')!;
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => ({}));
  const existing = await editableCoupon(c.env.DB, id);

  // Changing eligibility leaves the existing usage history, amount, dates and pause state intact.
  if (body?.targets !== undefined) {
    if (Object.keys(body).length !== 1 || couponTargets(existing) === undefined) {
      throw badRequest('This edit must only change the product selection');
    }
    const targets = await validateCouponTargets(c.env.DB, body.targets);
    const res = await c.env.DB.prepare(
      `UPDATE coupons SET scope = ?, product_ids = ?, product_id = NULL, option_value_id = NULL, color_id = NULL
        WHERE id = ? AND code = ?`
    ).bind(targets.scope, targets.product_ids, id, existing.code).run();
    if (!res.meta.changes) throw notFound('Coupon not found');
    await audit(c.env.DB, adminUser.id, 'coupon.update', id, targets);
    return c.json({ success: true });
  }

  // Resume without overwriting terms changed since the page loaded. Match the
  // code on every write so a concurrent delete cannot be undone by a stale tab.
  if (body?.active === true && Object.keys(body).length === 1) {
    const res = await c.env.DB.prepare('UPDATE coupons SET active = 1 WHERE id = ? AND code = ?')
      .bind(id, existing.code).run();
    if (!res.meta.changes) throw notFound('Coupon not found');
    await audit(c.env.DB, adminUser.id, 'coupon.activate', id);
    return c.json({ success: true });
  }

  const f = couponFieldsFrom(body);
  const res = await c.env.DB.prepare(
    `UPDATE coupons SET tier_required = ?, kind = ?, value = ?, min_total_iqd = ?,
            starts_at = ?, ends_at = ?, max_global = ?, max_per_user = ?, active = ?
      WHERE id = ? AND code = ?`
  )
    .bind(f.tier_required, f.kind, f.value, f.min_total_iqd, f.starts_at, f.ends_at,
          f.max_global, f.max_per_user, f.active, id, existing.code)
    .run();
  if (!res.meta.changes) throw notFound('Coupon not found');
  await audit(c.env.DB, adminUser.id, 'coupon.update', id, f);
  return c.json({ success: true });
});

// Existing clients use this route to pause. Keep it reversible for all admins.
adminRoutes.delete('/coupons/:id', async (c) => {
  const adminUser = c.get('user')!;
  const id = c.req.param('id');
  const existing = await editableCoupon(c.env.DB, id);
  const res = await c.env.DB.prepare('UPDATE coupons SET active = 0 WHERE id = ? AND code = ?').bind(id, existing.code).run();
  if (res.meta.changes === 0) throw notFound('Coupon not found');
  await audit(c.env.DB, adminUser.id, 'coupon.deactivate', id);
  return c.json({ success: true });
});

adminRoutes.delete('/coupons/:id/permanent', requireMoneyAuthority('coupon_issue'), async (c) => {
  const db = c.env.DB;
  const { id, code } = await editableCoupon(db, c.req.param('id'));
  // D1 batches are atomic. A checkout that won the race keeps its FK, including
  // released uses. Extras are restricted to rewards and Care, both refused
  // above. The checkout trigger rejects a missing or inactive id.
  const [removed, retained] = await db.batch([
    db.prepare(`DELETE FROM coupons WHERE id = ? AND code = ?
                AND NOT EXISTS (SELECT 1 FROM coupon_redemptions WHERE coupon_id = coupons.id)`).bind(id, code),
    db.prepare(`UPDATE coupons SET active = 0, code = ${deletedCouponCode} WHERE id = ? AND code = ?`).bind(id, code),
  ]);
  if (!removed.meta.changes && !retained.meta.changes) throw notFound('Coupon not found');
  await audit(db, c.get('user')!.id, 'coupon.delete', id, { code, keptHistory: !!retained.meta.changes });
  return c.json({ success: true });
});

// ---------------------------------------------------------------- settings

/**
 * SETTINGS THAT STATE A COST, A MARGIN, OR A RATE MONEY MOVES AT.
 *
 * Every admin could read and write all of these: an assistant read the margin
 * floor and the print materials' buying prices, and could re-set the wallet's
 * USD rate or a pre-order commission. Owner decision 2 splits them:
 *   COST_SETTING_KEYS   the margin floor and the print buying prices — read
 *                       and written by the owner only;
 *   the other money keys  written with money scope (owner or full admin),
 *                       readable by every admin.
 * The rest of the settings (home, ads, shipping text…) stay with every admin.
 */
const COST_SETTING_KEYS: readonly string[] = [
  'minMarginPercent',
  'printPricingConfig',
  'printMaterials',
  // The print calculator's margin, machine-hour rate and setup fee (owner rule
  // 2026-10-10, DECISIONS row 220): a margin plus two inputs of the print
  // price — the owner's, no longer a «published price list» on the public
  // settings either.
  'printServicePricing',
];
// A mixed document keeps its labels readable by every admin (its cost field is
// stripped by projectForAdmin: `printAccessories[].cost_iqd`, «what ONE unit
// costs the shop»), but writing the whole value also writes that cost field.
const COST_WRITE_SETTING_KEYS: readonly string[] = [...COST_SETTING_KEYS, 'printAccessories'];
const MONEY_SETTING_KEYS: readonly string[] = [
  ...COST_SETTING_KEYS,
  'exchangeRate',
  'proPricingPolicy',
  'preorderTransportDefaults',
  // Security round 2026-12-02 (owner decision 3: an assistant never moves money). The shop's own
  // accounts a customer transfers INTO, the payout channels and the checkout's payment options: an
  // assistant who rewrites an account number diverts every top-up. The BNPL policy (who may buy on
  // credit, for how much, for how long), the gift frozen onto every PRO pre-order, the review points
  // value, the platform's minimum commission and a store's delivery-fee cap give or take money too.
  'paymentMethods',
  'payoutMethods',
  'checkoutPaymentMethods',
  'bnplPolicy',
  'preorderGiftConfig',
  'printerGiftConfig',
  'reviewPointsConfig',
  'communityFeeMinIqd',
  'merchantDeliveryFeeMaxIqd',
];

adminRoutes.get('/settings', async (c) => {
  const settings = await getSettings(c.env.DB);
  if (!canViewCost(c.env, c.get('user'))) for (const key of COST_SETTING_KEYS) delete settings[key];
  return c.json({ success: true, settings: projectForAdmin(c.env, c.get('user'), settings) });
});

// ------------------------------------------------------- main page media
//
// Brand marks and service icons on the home page, and the home page's own
// light/dark photograph pairs (`group: 'home'`, worker/lib/siteMedia.ts
// HOME_PHOTO_SLOTS — those alone are converted to WebP when they arrive as
// PNG/JPEG). For marks and icons the owner's rule is that they are WebP, so
// this route ENFORCES it rather than converting: the sniff
// below reads magic bytes, and anything that is not a RIFF/WEBP container is
// refused by name. `/api/uploads` cannot serve this purpose — its key builder
// produces owner-scoped four-segment keys and its purpose list is closed, and
// widening either for six site-wide images would weaken a path that carries
// customer uploads.

adminRoutes.get('/site-media', async (c) => {
  const stored = await getSetting(c.env.DB, 'mainPageMedia');
  return c.json({ success: true, media: resolveSiteMedia(stored) });
});

adminRoutes.post('/site-media/:slot', async (c) => {
  const adminUser = c.get('user')!;
  const slot = findSiteMediaSlot(c.req.param('slot'));
  if (!slot) throw notFound('Unknown main page media slot');

  const form = await c.req.formData().catch(() => null);
  if (!form) throw badRequest('Expected multipart form data');
  const file = form.get('file');
  if (!(file instanceof File)) throw badRequest('No file uploaded');
  // A home PHOTOGRAPH (hero, bento, editorial — `group: 'home'`) may arrive as
  // a PNG or JPEG and is converted here; a brand mark or a service icon keeps
  // the owner's WebP-only rule. Either way, what is stored is WebP.
  const photo = slot.group === 'home';
  const sourceCap = photo ? HOME_PHOTO_MAX_SOURCE_BYTES : SITE_MEDIA_MAX_BYTES;
  const storedCap = photo ? HOME_PHOTO_MAX_BYTES : SITE_MEDIA_MAX_BYTES;
  const tooLarge = (cap: number) =>
    badRequest(
      `الصورة أكبر من الحد (${Math.round(cap / 1024 / 1024)} ميغابايت) / Image is larger than ${Math.round(cap / 1024 / 1024)} MB`,
      'SITE_MEDIA_TOO_LARGE'
    );
  if (file.size > sourceCap) throw tooLarge(sourceCap);

  let buf = new Uint8Array(await file.arrayBuffer());
  let kind = sniff(buf);
  if (photo && kind && kind.mime !== SITE_MEDIA_MIME && isConvertibleToWebp(kind.mime)) {
    const out = await convertToWebp(c.env, buf, kind.mime);
    if (!out.ok) {
      throw badRequest(
        out.reason === 'unavailable'
          ? 'التحويل إلى WebP غير متاح الآن — ارفع الصورة بصيغة WebP / WebP conversion is unavailable; upload a WebP'
          : 'تعذّر تحويل الصورة إلى WebP / The image could not be converted to WebP',
        'SITE_MEDIA_CONVERT_FAILED'
      );
    }
    buf = out.bytes;
    kind = sniff(buf);
  }
  if (!kind || kind.mime !== SITE_MEDIA_MIME) {
    throw badRequest(
      photo
        ? 'الصيغة غير مدعومة — ارفع صورة WebP أو PNG أو JPEG / Upload a WebP, PNG or JPEG image'
        : 'صور الصفحة الرئيسية يجب أن تكون WebP فقط / Main page media must be a WebP image',
      'SITE_MEDIA_NOT_WEBP'
    );
  }
  // The stored-picture limit (worker/lib/imageConvert.ts STORED_MAX_PIXELS): a
  // WebP over it is re-encoded smaller; at or under it, kept byte for byte.
  buf = (await capStoredWebp(c.env, buf)).bytes;
  if (buf.byteLength > storedCap) throw tooLarge(storedCap);
  const dimensions = rasterDimensions(buf, kind.mime);
  if (!validRasterDimensions(dimensions)) {
    throw badRequest('The image has invalid or unsupported dimensions', 'BAD_IMAGE_DIMENSIONS');
  }

  // A NEW object name every time, never an overwrite — /files/* stamps public
  // keys `immutable` for a year, so replacing bytes under a live key would
  // leave caches serving the old logo with nothing here able to purge them.
  const object = mintSiteMediaObject(slot.slot, newId());
  const key = siteMediaKey(object);
  await putMediaObject(
    c.env,
    {
      key,
      visibility: 'public',
      domain: 'ui',
      mime: kind.mime,
      bytes: buf.byteLength,
      ownerId: adminUser.id,
      entityId: slot.slot,
      width: dimensions?.width ?? null,
      height: dimensions?.height ?? null,
      originalName: String(form.get('originalName') || file.name),
    },
    buf,
    { httpMetadata: { contentType: kind.mime, cacheControl: 'public, max-age=31536000, immutable' } }
  );
  // Its small copies, after the answer (worker/lib/imageVariants.ts).
  scheduleVariantWarm(() => c.executionCtx, c.env, { key, bytes: buf, width: dimensions?.width ?? null });

  const stored = normalizeSiteMedia(await getSetting(c.env.DB, 'mainPageMedia'));
  const previous = stored[slot.slot] ?? '';
  await setSetting(c.env.DB, 'mainPageMedia', { ...stored, [slot.slot]: object });
  // The first screen and the public settings carry this key: the guests' cached
  // copies are dropped here, as the settings PUT drops its own (P2 review).
  await afterSettingsWrite(c, 'mainPageMedia');
  await audit(c.env.DB, adminUser.id, 'admin.site_media_set', slot.slot, { object, previous, bytes: buf.byteLength });

  return c.json({ success: true, media: resolveSiteMedia({ ...stored, [slot.slot]: object }) });
});

/** Reverts a slot to its seeded default. The uploaded object is left in R2. */
adminRoutes.delete('/site-media/:slot', async (c) => {
  const adminUser = c.get('user')!;
  const slot = findSiteMediaSlot(c.req.param('slot'));
  if (!slot) throw notFound('Unknown main page media slot');
  const stored = normalizeSiteMedia(await getSetting(c.env.DB, 'mainPageMedia'));
  const previous = stored[slot.slot] ?? '';
  delete stored[slot.slot];
  await setSetting(c.env.DB, 'mainPageMedia', stored);
  await afterSettingsWrite(c, 'mainPageMedia');
  await audit(c.env.DB, adminUser.id, 'admin.site_media_cleared', slot.slot, { previous });
  return c.json({ success: true, media: resolveSiteMedia(stored) });
});

/**
 * «قاعدة التوصيل» for the product form: which delivery-policy group prices a
 * product (or an unsaved product filed under the given sections), and how.
 */
adminRoutes.get('/delivery-policy/resolve', async (c) => {
  const productId = (c.req.query('product_id') ?? '').trim();
  let categoryId = (c.req.query('category_id') ?? '').trim() || null;
  let subCategoryId = (c.req.query('sub_category_id') ?? '').trim() || null;
  if (productId && !categoryId && !subCategoryId) {
    const row = await c.env.DB.prepare('SELECT category_id, sub_category_id FROM products WHERE id = ?')
      .bind(productId)
      .first<{ category_id: string | null; sub_category_id: string | null }>();
    categoryId = row?.category_id ?? null;
    subCategoryId = row?.sub_category_id ?? null;
  }
  const [policy, index, placements, printers] = await Promise.all([
    getSetting(c.env.DB, 'deliveryPolicy'),
    catalogAncestry(c.env.DB),
    productCatalogPlacements(c.env.DB, productId ? [productId] : []),
    printerProductIds(c.env.DB, productId ? [productId] : []),
  ]);
  const path = [
    ...(ancestryFor(index, categoryId, subCategoryId) ?? []),
    ...(placements.get(productId) ?? []).flatMap((id) => index.get(id) ?? [id]),
  ];
  const group = resolveDeliveryGroup({ product_id: productId, category_path: path, is_printer: printers.has(productId) }, policy);
  return c.json({
    success: true,
    group: group ? { id: group.id, name: group.name, mode: group.mode, fee_iqd: group.fee_iqd, block_size: group.block_size } : null,
    default_fee_iqd: policy.default_fee_iqd,
    summary: deliveryGroupSummary(group, policy),
    /** The sections the line is matched on, nearest first (the page's simulator). */
    category_path: path,
  });
});

/**
 * «إدارة التوصيل»: the policy as stored (normalized), plus the names and
 * sections of every product it names, so the page shows names, not ids — and
 * the courier handover (hour, time groups) the same page edits (DECISIONS row 324).
 */
adminRoutes.get('/delivery-policy', async (c) => {
  const [policy, handover] = await Promise.all([getSetting(c.env.DB, 'deliveryPolicy'), getSetting(c.env.DB, 'deliveryHandover')]);
  const ids = deliveryPolicyTargets(policy).product_ids;
  const products: Record<string, { name_ar: string; name_en: string; name_ckb: string; category_id: string | null; sub_category_id: string | null }> = {};
  // D1 binds at most 100 parameters per statement.
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const rows = await c.env.DB.prepare(
      `SELECT id, name, name_ar, name_ku, category_id, sub_category_id FROM products WHERE id IN (${chunk.map(() => '?').join(',')})`
    )
      .bind(...chunk)
      .all<{ id: string; name: string | null; name_ar: string | null; name_ku: string | null; category_id: string | null; sub_category_id: string | null }>();
    for (const r of rows.results ?? []) {
      products[String(r.id)] = {
        name_ar: r.name_ar ?? '',
        name_en: r.name ?? '',
        name_ckb: r.name_ku ?? '',
        category_id: r.category_id ?? null,
        sub_category_id: r.sub_category_id ?? null,
      };
    }
  }
  return c.json({ success: true, policy, products, handover, handover_view: handoverAdminView() });
});

adminRoutes.put('/settings/:key', async (c) => {
  const adminUser = c.get('user')!;
  const key = c.req.param('key') as SettingKey;
  if (!SETTING_KEYS.includes(key)) throw badRequest('Unknown setting');
  // COST keys are the owner's (decision 2); the other money keys need money
  // scope. The audit below never stores a cost key's value.
  if (COST_WRITE_SETTING_KEYS.includes(key)) assertCostWrite(c);
  else if (MONEY_SETTING_KEYS.includes(key)) assertFinancialScope(c);
  // The farm's balancing document has exactly one write path — the route that
  // normalises it, refuses an unusable one, bumps its version and audits the
  // change per section. Storing it raw here would bypass all four.
  // Trade-in v2 policy (S-P2): the owner's, through its own door, which validates and audits it.
  // Printer services (DECISIONS row 339): validated, revision-fenced and audited through its own door; publishing is the owner's.
  if (key === 'printerServices') {
    throw badRequest('خدمات الطابعات تُحرَّر من مسارها الخاص / Use /api/admin/printer-services for the printer services', 'PRINTER_SERVICES_ROUTE');
  }
  // «مهرجان الشتاء» (DECISIONS row 386): the owner's, through its own door, which also freezes and thaws the memberships.
  if (key === 'winterEvent') {
    throw badRequest('مهرجان الشتاء يُحرَّر من مسارها الخاص / Use PUT /api/memberships/admin/winter-event for the Winter Event', 'WINTER_EVENT_ROUTE');
  }
  if (key === 'tradeInPolicy') {
    throw badRequest('سياسة الاستبدال تُحرَّر من مسارها الخاص / Use PUT /api/admin/trade-in/policy for the trade-in policy', 'TRADE_IN_POLICY_ROUTE');
  }
  if (key === 'printerFarmConfig') {
    throw badRequest(
      'إعدادات مزرعة الطابعات تُحرَّر من مسارها الخاص / Use PUT /api/admin/farm/config/:section for the printer farm configuration',
      'FARM_CONFIG_ROUTE'
    );
  }
  // Same reasoning as the farm config: mainPageMedia is a pointer INTO R2, and
  // the only writer that can guarantee the object it names actually exists —
  // and is a WebP — is the upload route below. A raw JSON write here would
  // happily store a filename for bytes nobody ever uploaded, and the storefront
  // would render a broken image on its first screen.
  if (key === 'mainPageMedia') {
    throw badRequest(
      'صور الصفحة الرئيسية تُرفع من مسارها الخاص / Use POST /api/admin/site-media/:slot to upload main page media',
      'SITE_MEDIA_ROUTE'
    );
  }
  // «إخفاء المنتجات الناقصة عن الزبائن» flips every product's `held` in the
  // same batch as the switch and is the owner's alone; a raw write here would
  // move the switch without the rows (and without the owner check).
  if (key === 'catalogHideIncomplete') {
    throw badRequest(completenessMessage('HIDE_SWITCH_ROUTE'), 'HIDE_SWITCH_ROUTE');
  }
  const body = await c.req.json().catch(() => ({}));
  let value = body.value as unknown;

  if (key === 'bnplPolicy') {
    // Pay later stays off until its books exist (INV-15, DECISIONS row 395): saving it ON is refused, saving it off (or
    // any other field of the policy) is stored as before.
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw badRequest('bnplPolicy must be an object');
    if ((value as { enabled?: unknown }).enabled === true && !BNPL_BOOKS_READY) {
      throw new HttpError(409, BNPL_BOOKS_MISSING_MESSAGE, 'BNPL_BOOKS_MISSING');
    }
  } else if (key === 'serialPrepGate') {
    // §19/§29 — the serial preparation gate is the owner's switch (owner
    // default: ships OFF). Switching it on without a cutover stamps `since` =
    // now, so orders already in flight are never blocked.
    if (!isOwner(c.env, adminUser)) throw serialRefuse(403, 'OWNER_ONLY');
    const gate = normalizeSerialPrepGate(value);
    if (gate.enabled && !gate.since) gate.since = new Date().toISOString();
    value = gate;
  } else if (key === 'exchangeRate') {
    value = int(value, 'exchangeRate', { min: 1, max: 1_000_000 });
  } else if (key === 'codTaxPerBlockIqd' || key === 'codTaxBlockIqd') {
    // THE DELIVERY COMPANY'S TAX («ضريبة شركة التوصيل») is the owner's alone
    // (2026-10-18), in whole dinars: 0 per block switches it off, a block
    // under 1,000 is refused (packages/shipping/src/codTax.ts). Never
    // retroactive — a placed order keeps `orders.cod_tax_iqd`.
    if (!isOwner(c.env, adminUser)) throw ownerOnly();
    if (isUnverifiedOwner(c.env, adminUser)) throw ownerEmailUnverified();
    const accepted = acceptedCodTaxField(key === 'codTaxBlockIqd' ? 'blockIqd' : 'perBlockIqd', value);
    if (accepted === null) {
      throw badRequest(
        key === 'codTaxBlockIqd'
          ? 'الشريحة عدد صحيح من الدنانير لا يقل عن 1,000 / The block must be a whole number of IQD, at least 1,000'
          : 'الضريبة عدد صحيح من الدنانير، صفر أو أكثر / The tax must be a whole number of IQD, 0 or more',
        'COD_TAX_INVALID'
      );
    }
    value = accepted;
  } else if (key === 'currency') {
    value = oneOf(value, 'currency', ['IQD', 'USD'] as const);
  } else if (key === 'adVideoUrl') {
    const s = str(value, 'adVideoUrl', { max: 500, required: false });
    // A FILM HERE IS AN AD EVERY CUSTOMER IS SHOWN AND PAID FOR, while no row exists
    // in Admin → المكافآت → الإعلانات (worker/lib/rewards/ads.ts): the same owner's
    // act as creating one there, so the old field is not a way round it. Emptying it
    // gives nothing away and stays any admin's, as switching an ad off does.
    if (s) assertMoneyAuthority(c, { act: 'coupon_issue' });
    if (s && !/^https?:\/\//.test(s)) throw badRequest('adVideoUrl must be an http(s) URL');
    value = s;
  } else if (
    key === 'paymentMethods' || key === 'checkoutDeliveryMethods' ||
    key === 'checkoutPaymentMethods' || key === 'cartShippingMethods' ||
    key === 'homeSections' || key === 'homeAds'
  ) {
    if (!Array.isArray(value) || value.length > 50) throw badRequest(`${key} must be an array (max 50 items)`);
    for (const item of value) {
      if (typeof item !== 'object' || item === null || typeof (item as { id?: unknown }).id !== 'string') {
        throw badRequest(`Every ${key} entry needs a string id`);
      }
      // «توصيل VIP» (DECISIONS row 386): its price — the extra on top of the normal delivery — is a whole, non-negative number of dinars.
      const price = (item as { price_iqd?: unknown }).price_iqd;
      if (key === 'checkoutDeliveryMethods' && (item as { id: string }).id === 'vip' && !(Number.isInteger(price) && (price as number) >= 0 && (price as number) <= 1_000_000)) {
        throw badRequest('VIP delivery extra must be a whole number of dinars between 0 and 1,000,000');
      }
    }
  } else if (key === 'payoutMethods') {
    // THE WITHDRAWAL CHANNELS. Normalised by the SAME function the setting is
    // read back through (worker/lib/settings.ts), so what survives here is
    // exactly what the withdrawal step offers and the route resolves. An entry
    // without an id or a name is dropped; an empty list is refused rather than
    // stored — a withdrawal screen with no channel cannot file anything.
    if (!Array.isArray(value)) throw badRequest('payoutMethods must be an array');
    const methods = normalizePayoutMethods(value);
    const kept = value.filter(
      (m) =>
        typeof m === 'object' && m !== null &&
        typeof (m as { id?: unknown }).id === 'string' && (m as { id: string }).id.trim() !== '' &&
        typeof (m as { name?: unknown }).name === 'string' && (m as { name: string }).name.trim() !== ''
    );
    if (kept.length === 0) {
      throw badRequest('Keep at least one payout channel, each with a name', 'PAYOUT_METHODS_EMPTY');
    }
    value = methods;
  } else if (key === 'homeBento') {
    // Known squares only, and a section that is an ACTIVE catalog (or the
    // graded shelf) — worker/lib/homeBento.ts. Refused by name, not trimmed.
    const checked = await validateHomeBento(value, async (id) =>
      Boolean(await c.env.DB.prepare('SELECT 1 AS ok FROM catalogs WHERE id = ? AND active = 1').bind(id).first())
    );
    if (!checked.ok) {
      throw badRequest(
        checked.refusal.code === 'BENTO_UNKNOWN_POSITION'
          ? `مربع غير معروف في «تسوق حسب الفئة» / Unknown bento square: ${checked.refusal.detail}`
          : `القسم غير موجود أو غير مفعّل / Unknown or inactive section: ${checked.refusal.detail}`,
        checked.refusal.code
      );
    }
    value = checked.value;
  } else if (key === 'homeBanners' || key === 'homeSectionItems') {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw badRequest(`${key} must be an object`);
    if (JSON.stringify(value).length > 100_000) throw badRequest(`${key} is too large`);
    // Normalize on the WAY IN, not only on the way out. This is the content
    // the storefront puts in an <img src> and an <a href>, so a link that is
    // not a path or an http(s) URL is dropped here rather than stored and
    // filtered on every read. It also accepts the pre-hero `{id,image,link}`
    // shape unchanged, so existing banners survive the upgrade.
    value = key === 'homeBanners' ? normalizeHomeBanners(value) : normalizeSectionItems(value);
  } else if (key === 'deliveryConfig') {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw badRequest('deliveryConfig must be an object');
    }
    if (JSON.stringify(value).length > 20_000) throw badRequest('deliveryConfig is too large');
    // Normalized by the same function the driver reads with, so what survives
    // here is exactly what will go on the wire. A credential accidentally
    // pasted into this object is DROPPED rather than stored: the shape only
    // admits endpoint paths and field-name maps, and secrets belong in Worker
    // secrets where no admin screen can read them back.
    value = resolveWire(value);
  } else if (key === 'preorderGiftConfig') {
    // «PRO + طلب مسبق مدفوع مقدمًا = فلمنت هدية». Enabling it without naming
    // the filament is refused rather than stored: a switch that promises a
    // gift and grants nothing is worse than a switch that is off, and the
    // checkout would silently skip every order.
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw badRequest('preorderGiftConfig must be an object');
    }
    const g = value as Record<string, unknown>;
    const enabled = g.enabled === true;
    const productId = str(g.product_id, 'product_id', { max: 60, required: false });
    if (enabled && !productId) {
      throw badRequest('اختر منتج الفلمنت قبل تفعيل الهدية', 'GIFT_PRODUCT_REQUIRED');
    }
    if (productId) {
      const exists = await c.env.DB.prepare('SELECT id FROM products WHERE id = ?').bind(productId).first();
      if (!exists) throw badRequest('منتج الفلمنت غير موجود', 'GIFT_PRODUCT_NOT_FOUND');
    }
    const qty = g.qty === undefined || g.qty === null ? 1 : int(g.qty, 'qty', { min: 1, max: 10 });
    value = {
      enabled,
      product_id: productId,
      label_ar: str(g.label_ar, 'label_ar', { max: 200, required: false }),
      qty,
    };
  } else if (key === 'orderExpiryConfig') {
    // WHEN AN ABANDONED CHECKOUT LETS GO (owner decision 5). Validated by the
    // SAME function the sweep reads with, on the way IN — so a value that
    // survives here is exactly the value the clock will use. A TTL below the
    // cron's own 15-minute cadence is raised to 15 rather than stored as a
    // number the job could never honour.
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw badRequest('orderExpiryConfig must be an object');
    }
    value = resolveOrderExpiry(value);
  } else if (key === 'shippingPolicy') {
    // THE GLOBAL SHIPPING RULES, normalized by the SAME function the checkout
    // reads them with. Anything the engine cannot use is dropped here rather
    // than stored and quietly ignored later, and a fee that is not a
    // non-negative whole number becomes null — "not configured", which the
    // quote reports honestly — instead of a number nobody chose.
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw badRequest('shippingPolicy must be an object');
    }
    value = shippingConfigFrom(value);
  } else if (key === 'minMarginPercent') {
    // The profit guard's floor. null clears it, which is not the same as zero:
    // "no floor configured" leaves only the below-cost warning, while a floor
    // of 0 would warn on any product sold at exactly cost.
    if (value === null || value === '' || value === undefined) {
      value = null;
    } else {
      const n = int(value, 'minMarginPercent', { min: 0, max: 99 });
      value = n;
    }
  } else if (key === 'orderStageDurations') {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw badRequest('orderStageDurations must be an object of minute values');
    }
    // Validated by the same function the engine reads with, so a value that
    // survives here is exactly the value the clock will use. An unknown key
    // or an out-of-range number is dropped rather than stored to confuse a
    // later reader.
    value = resolveDurations(value);
  } else if (key === 'walletFreeDelivery') {
    // «توصيل عادي مجاني — للدفع الكامل من محفظة Levo». Strict: a typo is
    // refused, never stored (the read side falls back field by field, so a
    // damaged row could only ever behave like the default). A rule naming a
    // section that does not exist could never be met and would look
    // configured, so every section is checked too.
    const checked = validateWalletFreeDelivery(value);
    if (!checked.ok) throw badRequest(checked.error, 'WALLET_FREE_DELIVERY_INVALID');
    for (const rule of checked.value.rules) {
      const exists = await c.env.DB.prepare('SELECT 1 AS ok FROM catalogs WHERE id = ?').bind(rule.catalog_id).first();
      if (!exists) {
        throw badRequest(`القسم غير موجود / Unknown section: ${rule.catalog_id}`, 'WALLET_FREE_DELIVERY_SECTION');
      }
    }
    value = checked.value;
  } else if (key === 'deliveryPolicy') {
    // «إدارة التوصيل» (owner, 2026-10-18). Strict, like walletFreeDelivery:
    // a rule naming a section or product that does not exist could never be
    // met and would look configured, so every id is checked.
    const checked = validateDeliveryPolicy(value);
    if (!checked.ok) {
      const m = checked.error.message;
      throw badRequest(`${m.ar} / ${m.en} / ${m.ckb}`, 'DELIVERY_POLICY_INVALID', { field: checked.error.field, message: m });
    }
    const targets = deliveryPolicyTargets(checked.policy);
    for (const [table, ids] of [['catalogs', targets.catalog_ids], ['products', targets.product_ids]] as const) {
      const found = new Set<string>();
      // D1 binds at most 100 parameters per statement.
      for (let i = 0; i < ids.length; i += 90) {
        const chunk = ids.slice(i, i + 90);
        const rows = await c.env.DB.prepare(`SELECT id FROM ${table} WHERE id IN (${chunk.map(() => '?').join(',')})`)
          .bind(...chunk)
          .all<{ id: string }>();
        for (const r of rows.results ?? []) found.add(String(r.id));
      }
      const missing = ids.find((id) => !found.has(id));
      if (missing) {
        const message =
          table === 'catalogs'
            ? { ar: `القسم غير موجود: ${missing}`, en: `Unknown section: ${missing}`, ckb: `بەش نییە: ${missing}` }
            : { ar: `المنتج غير موجود: ${missing}`, en: `Unknown product: ${missing}`, ckb: `بەرهەم نییە: ${missing}` };
        throw badRequest(`${message.ar} / ${message.en} / ${message.ckb}`, 'DELIVERY_POLICY_TARGET', { id: missing, message });
      }
    }
    value = { ...checked.policy, updated_at: new Date().toISOString(), updated_by: adminUser.id };
  } else if (key === 'filamentMonthlyLimits') {
    // «حد الفلامنت الشهري» (owner 2026-11-19): the owner's alone, like the courier tax; strict — junk is
    // refused in three languages, never stored.
    if (!isOwner(c.env, adminUser)) throw ownerOnly();
    if (isUnverifiedOwner(c.env, adminUser)) throw ownerEmailUnverified();
    const checked = validateFilamentLimits(value);
    if (!checked.ok) {
      const m = checked.error;
      throw badRequest(`${m.ar} / ${m.en} / ${m.ckb}`, 'FILAMENT_LIMITS_INVALID', { message: m });
    }
    value = checked.value;
  } else if (key === 'deliveryHandover') {
    // «تُسلَّم كل الطلبات لمندوب شركة التوصيل الساعة ٧ مساءً» (owner,
    // 2026-11-11; DECISIONS row 324), edited in «إدارة التوصيل». Strict like
    // deliveryPolicy: junk is refused in three languages, and what passes is
    // stored as the resolver's canonical form — never as sent. Any admin, as
    // the fees beside it: an estimate the checkout prints, not money.
    const checked = validateDeliveryHandover(value);
    if (!checked.ok) {
      const m = checked.error.message;
      throw badRequest(`${m.ar} / ${m.en} / ${m.ckb}`, 'DELIVERY_HANDOVER_INVALID', { field: checked.error.field, message: m });
    }
    value = checked.value;
  }

  await setSetting(c.env.DB, key, value);
  // A delivery fee the shop stops charging is money, and so is the courier
  // tax: the audit keeps the whole value as saved, not just the key.
  await audit(c.env.DB, adminUser.id, 'settings.update', key,
    key === 'walletFreeDelivery' || key === 'filamentMonthlyLimits' || key === 'deliveryPolicy' || key === 'deliveryHandover' || key === 'serialPrepGate' || key === 'codTaxPerBlockIqd' || key === 'codTaxBlockIqd' ? { value } : {});
  // P2a: the cached public answers this key feeds, and the isolate's pricing inputs.
  await afterSettingsWrite(c, key);
  return c.json({ success: true });
});

// ------------------------------------------------ community moderation
//
// MOVED, NOT DELETED. Community moderation lives in worker/routes/adminCommunity.ts
// and is mounted at /api/admin/community.
//
// Four routes used to sit here — GET /community/requests, POST
// /community/requests/:id/close, PATCH /community/merchants/:id and DELETE
// /community/products/:id — and because `/api/admin` is mounted BEFORE
// `/api/admin/community`, the first of them SHADOWED the new board: the
// admin console was calling the dedicated module and being answered by this
// one, silently, with a different shape.
//
// They are gone rather than reordered, because each was also wrong by the
// rules the community module now enforces:
//
//   close    set `status` only, leaving the 0031 `state` machine stale
//   verify   changed `verified` without recomputing the badge that depends on it
//   delete   DELETED a community_products row outright, which blanks out what
//            a customer actually bought — the module archives instead (§5)
//
// tests/storefrontIsolation.test.ts asserts no /community/* route is ever
// declared in this file again, because a shadowing route is invisible until
// something reads the response carefully.

// ---------------------------------------------------------------- warranty

adminRoutes.get('/warranty-claims', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT wc.*, u.email, u.username FROM warranty_claims wc
       LEFT JOIN users u ON u.id = wc.user_id ORDER BY wc.created_at DESC LIMIT 200`
  ).all();
  return c.json({ success: true, claims: results });
});

adminRoutes.patch('/warranty-claims/:id', async (c) => {
  const adminUser = c.get('user')!;
  const body = await c.req.json().catch(() => ({}));
  const status = oneOf(body.status, 'status', ['submitted', 'in_review', 'approved', 'rejected'] as const);
  const adminNote = str(body.adminNote, 'adminNote', { max: 500, required: false });
  let res: { meta: { changes?: number } };
  try {
    res = await c.env.DB.prepare('UPDATE warranty_claims SET status = ?, admin_note = ? WHERE id = ?')
      .bind(status, adminNote, c.req.param('id'))
      .run();
  } catch (e) {
    // 0191 (W-3): a closed claim reopened beside another open case on its device.
    if (/CLAIM_ALREADY_OPEN/.test(e instanceof Error ? e.message : String(e))) {
      throw new HttpError(409, CLAIM_ALREADY_OPEN_DESK, 'CLAIM_ALREADY_OPEN');
    }
    throw e;
  }
  if (res.meta.changes === 0) throw notFound('Claim not found');
  await audit(c.env.DB, adminUser.id, 'warranty.decide', c.req.param('id'), { status });
  return c.json({ success: true });
});

// ---------------------------------------------------------------- invest administration

adminRoutes.get('/invest/users', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT id, email, username, name, is_investor, created_at FROM users ORDER BY created_at DESC LIMIT 500`
  ).all();
  return c.json({ success: true, users: results });
});

adminRoutes.get('/invest/users/:userId', async (c) => {
  const userId = c.req.param('userId');
  const [investments, messages] = await Promise.all([
    c.env.DB.prepare('SELECT * FROM investments WHERE user_id = ? ORDER BY created_at DESC').bind(userId).all(),
    c.env.DB.prepare('SELECT * FROM investor_messages WHERE user_id = ? ORDER BY created_at ASC LIMIT 500').bind(userId).all(),
  ]);
  const items: Record<string, unknown[]> = {};
  for (const inv of investments.results) {
    const { results } = await c.env.DB.prepare('SELECT * FROM investment_items WHERE investment_id = ?').bind(inv.id).all();
    items[String(inv.id)] = results;
  }
  return c.json({ success: true, investments: investments.results, items, messages: messages.results });
});

adminRoutes.post('/invest/users/:userId/investments', async (c) => {
  const adminUser = c.get('user')!;
  const userId = c.req.param('userId');
  const target = await c.env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(userId).first();
  if (!target) throw notFound('User not found');
  const body = await c.req.json().catch(() => ({}));
  const amount = int(body.amount_usd_cents, 'amount_usd_cents', { min: 1, max: 10_000_000_000 });
  const profit = int(body.expected_profit_usd_cents, 'expected_profit_usd_cents', { min: 0, max: 10_000_000_000, def: 0 });
  const days = int(body.duration_days, 'duration_days', { min: 1, max: 3650, def: 40 });
  const id = newId('inv');
  const start = new Date();
  const end = new Date(start.getTime() + days * 86_400_000);
  await c.env.DB.prepare(
    `INSERT INTO investments (id, user_id, amount_usd_cents, expected_profit_usd_cents, start_date, end_date)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
    .bind(id, userId, amount, profit, start.toISOString(), end.toISOString())
    .run();
  await audit(c.env.DB, adminUser.id, 'invest.create', id, { userId, amount, profit, days });
  return c.json({ success: true, id });
});

adminRoutes.patch('/invest/investments/:id', async (c) => {
  const adminUser = c.get('user')!;
  const id = c.req.param('id');
  const inv = await c.env.DB.prepare('SELECT * FROM investments WHERE id = ?').bind(id).first<Record<string, unknown>>();
  if (!inv) throw notFound('Investment not found');
  const body = await c.req.json().catch(() => ({}));
  const amount = body.amount_usd_cents !== undefined
    ? int(body.amount_usd_cents, 'amount_usd_cents', { min: 1, max: 10_000_000_000 })
    : Number(inv.amount_usd_cents);
  const profit = body.expected_profit_usd_cents !== undefined
    ? int(body.expected_profit_usd_cents, 'expected_profit_usd_cents', { min: 0, max: 10_000_000_000 })
    : Number(inv.expected_profit_usd_cents);
  const status = body.status !== undefined
    ? oneOf(body.status, 'status', ['active', 'completed', 'cancelled'] as const)
    : String(inv.status);
  let endDate = String(inv.end_date);
  if (body.duration_days !== undefined) {
    const days = int(body.duration_days, 'duration_days', { min: 1, max: 3650 });
    endDate = new Date(new Date(String(inv.start_date)).getTime() + days * 86_400_000).toISOString();
  }
  await c.env.DB.prepare(
    'UPDATE investments SET amount_usd_cents = ?, expected_profit_usd_cents = ?, status = ?, end_date = ? WHERE id = ?'
  )
    .bind(amount, profit, status, endDate, id)
    .run();
  await audit(c.env.DB, adminUser.id, 'invest.update', id, { amount, profit, status });
  return c.json({ success: true });
});

adminRoutes.delete('/invest/investments/:id', async (c) => {
  const adminUser = c.get('user')!;
  const res = await c.env.DB.prepare('DELETE FROM investments WHERE id = ?').bind(c.req.param('id')).run();
  if (res.meta.changes === 0) throw notFound('Investment not found');
  await audit(c.env.DB, adminUser.id, 'invest.delete', c.req.param('id'));
  return c.json({ success: true });
});

adminRoutes.post('/invest/investments/:id/items', async (c) => {
  const adminUser = c.get('user')!;
  const invId = c.req.param('id');
  const inv = await c.env.DB.prepare('SELECT id FROM investments WHERE id = ?').bind(invId).first();
  if (!inv) throw notFound('Investment not found');
  const body = await c.req.json().catch(() => ({}));
  const name = str(body.name, 'name', { min: 1, max: 200 });
  const price = int(body.price_usd_cents, 'price_usd_cents', { min: 0, max: 10_000_000_000, def: 0 });
  const image = str(body.image, 'image', { max: 500, required: false });
  const id = newId('invi');
  await c.env.DB.prepare(
    'INSERT INTO investment_items (id, investment_id, name, price_usd_cents, image) VALUES (?, ?, ?, ?, ?)'
  )
    .bind(id, invId, name, price, image)
    .run();
  await audit(c.env.DB, adminUser.id, 'invest.item_add', id, { invId, name });
  return c.json({ success: true, id });
});

adminRoutes.delete('/invest/items/:id', async (c) => {
  const adminUser = c.get('user')!;
  const res = await c.env.DB.prepare('DELETE FROM investment_items WHERE id = ?').bind(c.req.param('id')).run();
  if (res.meta.changes === 0) throw notFound('Item not found');
  await audit(c.env.DB, adminUser.id, 'invest.item_delete', c.req.param('id'));
  return c.json({ success: true });
});

adminRoutes.post('/invest/users/:userId/messages', async (c) => {
  const adminUser = c.get('user')!;
  const userId = c.req.param('userId');
  const body = await c.req.json().catch(() => ({}));
  const message = str(body.message, 'message', { min: 1, max: 2000 });
  const id = newId('imsg');
  await c.env.DB.prepare("INSERT INTO investor_messages (id, user_id, sender, message) VALUES (?, ?, 'admin', ?)")
    .bind(id, userId, message)
    .run();
  await audit(c.env.DB, adminUser.id, 'invest.message', userId);
  return c.json({ success: true, id });
});

// ------------------------------------------------------- blocked name terms

/**
 * THE WORDS A CUSTOMER MAY NOT CALL THEMSELVES — the owner's own list.
 *
 * `worker/lib/nameGuard.ts` ships a seed and explains the matching; this is
 * the door that lets the owner extend it without a deploy, because the words
 * people actually type at a shop in Baghdad are known in Baghdad. A word added
 * here works on the next sign-up.
 *
 * `scope` IS THE SAFETY STORY, not a detail. 'word' matches only between
 * non-letters, which is what keeps «كس» from rejecting «مكسور» and `ass` from
 * rejecting `Cassandra`. 'any' matches anywhere and belongs only to terms long
 * and specific enough that no ordinary word contains them. It defaults to
 * 'word' for exactly that reason: the safer answer is the one a person gets
 * when they do not say.
 */
adminRoutes.get('/blocked-terms', async (c) => {
  // A Worker can be live before migration 0090 applies. A missing TABLE holds
  // no rows, so an empty list is the literal truth — and far better than a
  // screen that 500s at an owner who only wanted to look.
  const results = await degradeIfSchemaMissing(
    'blocked terms (migration 0090)',
    async () =>
      (
        await c.env.DB
          .prepare('SELECT term, scope, owner_added, created_at FROM blocked_terms ORDER BY owner_added DESC, term LIMIT 2000')
          .all<{ term: string; scope: string; owner_added: number }>()
      ).results ?? [],
    [] as Array<{ term: string; scope: string; owner_added: number }>
  );
  return c.json({
    success: true,
    terms: results.map((r) => ({ ...r, owner_added: !!r.owner_added })),
  });
});

adminRoutes.post('/blocked-terms', async (c) => {
  const admin = c.get('user')!;
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  // NORMALIZED on the way in — folded hamza and ta marbuta, no diacritics —
  // so one row covers «قندرة» and «قندره» and the owner never has to think
  // about spelling variants.
  const term = normalizeText(str(body.term, 'term', { min: 2, max: 60 }));
  if (!term) throw badRequest('term must contain letters or digits');
  const scope = body.scope === 'any' ? 'any' : 'word';
  // REPLACE, not insert-or-ignore: this door exists so the owner can CORRECT
  // an entry, including one the seed got wrong. `owner_added = 1` is what stops
  // the migration's re-seed resetting their correction.
  await c.env.DB
    .prepare('INSERT OR REPLACE INTO blocked_terms (term, scope, owner_added) VALUES (?, ?, 1)')
    .bind(term, scope)
    .run();
  await audit(c.env.DB, admin.id, 'moderation.blocked_term.set', term, { term, scope });
  return c.json({ success: true, term, scope });
});

adminRoutes.delete('/blocked-terms/:term', async (c) => {
  const admin = c.get('user')!;
  const term = normalizeText(c.req.param('term'));
  if (!term) throw badRequest('term is required');
  const res = await c.env.DB.prepare('DELETE FROM blocked_terms WHERE term = ?').bind(term).run();
  await audit(c.env.DB, admin.id, 'moderation.blocked_term.delete', term, { term });
  return c.json({ success: true, deleted: (res.meta.changes ?? 0) > 0 });
});

/**
 * HOW MUCH OF THE CATALOGUE THE CURRENT SEARCH BUILDER HAS INDEXED
 * (docs/SEARCH.md §6). A builder change (`INDEX_STAMP`,
 * worker/lib/search/store.ts) is rolled out by the quarter-hour backfill, a
 * pass at a time; until it is done the products it has not reached answer from
 * their old rows. `coverage` 1 is the whole active catalogue on the current
 * builder. Read-only, one statement; no cost, no customer data.
 */
adminRoutes.get('/search/index-status', async (c) => {
  const status = await searchIndexStatus(c.env.DB);
  return c.json({ success: true, ...status });
});
