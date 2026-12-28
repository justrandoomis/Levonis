/**
 * Deterministic (non-AI) support assistant, support tickets with REAL PRO
 * queue priority, and the PRO-operations console (final-phase brief §8 + §10).
 *
 * Assistant (/api/support/assistant):
 *   POST { intent?, params?, text?, locale? } → { reply }
 *   - Fixed allowlist of intents resolved by deterministic rules ONLY:
 *     button intents + per-language keyword dictionaries. No LLM, no external
 *     inference, no free-text SQL. Unknown/ambiguous input returns clarifying
 *     choices — never a guess.
 *   - Every account handler queries ONLY the signed-in user's own rows (or
 *     public catalog/published policies) and returns a small allowlisted DTO.
 *     A manipulated id (another user's order) gets the same
 *     not-found-in-your-account answer — existence is never revealed.
 *   - Honest delivery answers: only the recorded order status plus the
 *     documented 12–48h printer window WHEN the order qualifies.
 *
 * Tickets (/api/support/tickets...): explicit-confirmation creation, customer
 * thread + replies, staff replies and state changes (audited). Active PRO
 * (not gated by a restriction) snapshots priority=1; the admin queue REALLY
 * orders by priority then age, and age stays visible so nobody starves.
 *
 * PRO operations (/api/support/admin/...): member search/detail (subscription
 * term, identity state via kyc_cases READ — never decrypted identity or
 * evidence keys —, benefit context, BNPL account and repayment history,
 * restriction cases) and restriction-case management. Restrictions only ever
 * gate BENEFIT COMPUTATION — never orders, wallet, points, warranty or
 * support access.
 */

import { skuComboKey } from '@levonis/pricing/skuChannel';
import type { MatchedSelection } from '../lib/search/identifiers';
import { listing } from '../lib/listing';
import { rowPriceIfSellable } from '../lib/commercialState';
import { ESTIMATE_STRINGS } from '@levonis/contracts/priceEstimates';
import { likePattern, sqlLikeClause } from '../lib/sqlLike';
import { deliversToHome, getSetting, getSettings, printerNoteIqdFrom, type CheckoutPaymentMethod, type DeliveryMethod } from '../lib/settings';
import { allowedPaymentMethods } from '../lib/paymentPolicy';
import { ensurePolicyCorpusQuietly } from '../lib/policySync';
import {
  compileLexicon,
  decideIntent,
  extractOrderId,
  isLikelyCatalogueLookup,
  normalizeText,
  scoreIntents,
  stripWords,
  tokenize,
  type IntentDecision,
  type LexEntry,
} from '../lib/assistantNlu';
import { Hono } from 'hono';
import { sameAccount } from '../lib/chatAccount';
import { notifyStoreOrderComplaint } from '../lib/merchantNotify';
import type { Context } from 'hono';
import type { AppContext, SessionUser } from '../lib/types';
import { safeParse } from '../lib/types';
import { communityAnswer } from '../lib/assist/community';
import { communityMayEnter, readCommunityGate } from '../lib/communityGate';
import { pricingCtx, resolveProductCards } from '../lib/catalog/cardsRead';
import { catalogInquiry, handleTurn, ownedPrinterNamed } from '../lib/assist/orchestrator';
import { tr as assistText } from '../lib/assist/strings';
import { selectionNamesFrom } from '../lib/search/document';
import { readContext, SHOWN_MAX } from '../lib/assist/context';
import { searchProductLink } from '../lib/assist/productLink';
import { viewerFor } from '../lib/assist/viewer';
import { callTool } from '../lib/assist/registry';
import { ERROR_CODE_MENTION, LOOKUP_TURN_BUDGET_MS, readHistory, redactSharedLinks, runAiTurn, SORANI_ONLY, type AiRoute, type ProductFact } from '../lib/assist/ai/claude';
import { photoProducts, wantsPhotoProducts } from '../lib/assist/ai/photoProducts';
import { loadPhoto, ownedPhotoKey, type ClaudeImage } from '../lib/assist/ai/photo';
import { readAssistAi } from '../lib/assist/ai/settings';
import { reserveTurn } from '../lib/assist/ai/budget';
import { ownDevices, type DeviceLite } from '../lib/assist/tools/devices';
import { rewriteSpokenModels } from '../lib/assist/understand/models';
import { splitGluedNegation, understand } from '../lib/assist/understand';
import type { AssistReply, CardRenderer, TicketDraft } from '../lib/assist/types';
import type { AssistContext } from '../lib/assist/context';
import { attachmentInsert, checkStoredAttachments, readAttachmentKeys, ticketAttachments } from '../lib/assist/attachments';
import { handoffForStaff, readHandoff } from '../lib/assist/handoff';
import { DRAFT_LINES_MAX, draftAnswer, draftAvailable, draftStaffReply } from '../lib/assist/ai/staffDraft';
import { tableColumns } from '../lib/schemaColumns';
import { cardAvailability, compositionAvailability, type AvailabilityState } from '@levonis/catalog/availability';
import { promotionOnCard } from '@levonis/pricing/automaticCoupon';
import { catalogIndexFor, productTypeSql } from '../lib/catalogPresentation';
import {
  requireAuth,
  requireAdmin,
  badRequest,
  conflict,
  notFound,
  tooMany,
  str,
  int,
  oneOf,
} from '../lib/http';
import { newId, sha256Hex } from '../lib/crypto';
import { headMediaObject, isSafeMediaKey } from '../lib/mediaStorage';
import { audit } from '../lib/audit';
import { afterResponse, publishTicket } from '../lib/chatPublish';
import { onceByClientId, ownClientId } from '../lib/onceByClientId';
import { clientIdFrom } from '../lib/chatCards';
import { announceAfterResponse, ticketTopic } from '../lib/adminTopicRouting';
import { notifySupportReply } from '../lib/engagementNotify';
import { rateLimit } from '../lib/ratelimit';
import { getBalances } from '../lib/wallet';
import { getRewardConfig } from '../lib/rewards/config';
import { ENTITLEMENT_MINIMUM_TIER, benefits, getTierStatus, type MembershipEntitlement } from '../lib/entitlements';
import { bnplEligibility } from '../lib/bnpl';
import { canMoveMoney } from '../lib/adminScope';
import { canReviewKyc, kycReviewRefusal } from '../lib/staffCapabilities';
import { maskSerial } from '../lib/deviceOps';
import { unitCoverage, unitIdentity } from '../lib/deviceCustody';
import { activeEvent as activeWinterEventForSupport, eventPerk as eventPerkForSupport } from '../lib/winterEvent';
import { compareProducts, type CompareRow } from '../lib/compareSpecs';
import {
  PRODUCT_COLUMNS as COMPARE_PRODUCT_COLUMNS,
  cardOf,
  hasAnySpec,
  loadCatalogs,
  place,
  powerOf,
  rankCompareCandidates,
  taxonomy,
  type Placed,
  type ProductRow as CompareProductRow,
} from './compare';

export const supportRoutes = new Hono<AppContext>();
supportRoutes.use('*', sameAccount);

// ============================================================ shared helpers

/**
 * Benefit keys a restriction case may gate. They are generated from the
 * canonical entitlement contract rather than copied here, so adding or
 * renaming a membership capability cannot silently bypass support controls.
 * Support/warranty/data ACCESS is intentionally not restrictable — only
 * benefit computation.
 */
export const RESTRICTABLE_BENEFITS = Object.freeze(
  Object.keys(ENTITLEMENT_MINIMUM_TIER) as MembershipEntitlement[]
);

export const RESTRICTION_CASE_TYPES = [
  'dropshipping_suspected',
  'repeated_refusal',
  'abuse',
  'debt',
] as const;
type RestrictionCaseType = (typeof RESTRICTION_CASE_TYPES)[number];

/** Precise case type → the coarse 0003 CHECK-constrained kind column. */
const CASE_TYPE_TO_KIND: Record<RestrictionCaseType, string> = {
  dropshipping_suspected: 'fraud',
  repeated_refusal: 'refusal',
  abuse: 'other',
  debt: 'debt',
};

/**
 * Union of benefit flags gated by the user's ACTIVE restriction cases.
 * Exported so entitlement computation (checkout, memberships, community) can
 * consult decisions written here — see the integration note in the report:
 * an active restriction gates benefits, never data access.
 */
export async function activeRestrictionFlags(db: D1Database, userId: string): Promise<Set<string>> {
  const { results } = await db
    .prepare("SELECT benefit_flags FROM restriction_cases WHERE user_id = ? AND state = 'active'")
    .bind(userId)
    .all<{ benefit_flags: string }>();
  const set = new Set<string>();
  for (const r of results) {
    for (const f of safeParse<unknown[]>(r.benefit_flags, [])) {
      if (typeof f === 'string') set.add(f);
    }
  }
  return set;
}

// ================================================================ assistant

const INTENTS = [
  'order_status',
  'delivery_estimate',
  'my_devices',
  'warranty_status',
  'points_balance',
  'membership_status',
  'return_help',
  'password_help',
  'product_search',
  'compare_products',
  /**
   * «كم تستهلك الطابعة من كهرباء … وكم أحتاج UPS» — ITS OWN INTENT.
   *
   * It could have hung off `compare_products`, and the power block does ride
   * along on a comparison reply below. But the mains question is asked about
   * ONE machine, usually before any comparison has been started, and an intent
   * that can only answer it after a second printer has been chosen is an
   * intent that does not answer it. The arithmetic is worker/lib/powerAdvice.ts
   * — no second copy of it here, and no external call of any kind.
   */
  'power_usage',
  'policy_question',
  /**
   * «صارت عندي مشكله بالطابعه», «كلوب» — the printer-problem triage
   * (worker/lib/assist/orchestrator.ts): which printer, which symptom, the
   * curated first steps, then the team with a prefilled ticket.
   */
  'printer_problem',
  'open_ticket',
  'human_handoff',
  /**
   * ─────────────────────────────── the fifteen this round added ───────────
   *
   * «هو غبي جدا … يفهم كل شي». The scorer below made the assistant read
   * Arabic properly; these are the things it now has an ANSWER for. Every one
   * of them was a sentence a customer of a printer shop types on the first
   * screen, and every one of them used to come back «لم أفهم طلبك تمامًا».
   *
   * Three of them are not questions at all — a greeting, a thank-you, and
   * "are you a robot". Meeting «هلو» with a fourteen-item menu is the single
   * cheapest way to feel like a machine, and answering the third one honestly
   * matters more than answering it cleverly: this is not a person, and
   * somebody who needs a person should be told how to get one.
   */
  'greeting',
  'thanks',
  'bot_identity',
  /** «ساعدني باختيار طابعه» — the sentence in the owner's screenshot. */
  'choose_printer',
  'price_question',
  'stock_question',
  'materials_help',
  'shipping_cost',
  'payment_methods',
  'offers_help',
  'wallet_help',
  'studio_help',
  'account_help',
  'cancel_order',
  'contact_info',
  /**
   * «ما معنى السعر التقديري؟» (docs/SMART_PRICING.md §5.4; the contract's
   * ESTIMATE_SUPPORT_INTENT). The product page's «تواصل معنا لمزيد من
   * المعلومات» opens `/support?ask=price_estimate`: the answer is public — a
   * guest reads it without signing in — and its one next step is the team,
   * where the ticket still needs an account. It reads nothing and writes
   * nothing: the words are the contract's own (support.answer).
   */
  'price_estimate',
  /**
   * ──────────────────── what the shop's own Messenger inbox asked (2026-11-02)
   *
   * Thirty-nine real Messenger conversations were read for
   * docs/CUSTOMER_REPLY_GUIDE.md. These three questions came up again and
   * again and matched no intent here: «جديد لو مستعمل؟», «تسويلي طلب؟» and
   * «شنو تكدرون تطبعون؟». The team's own answers are the source of each reply.
   */
  'product_condition',
  'how_to_order',
  'print_service',
  /**
   * «طلبت بس يريد دفع قبل التوصيل», «التوصيل 50 الف» — the printer
   * home-delivery advance (worker/lib/printerAdvance.ts). The scorer read it
   * as «when will it arrive»; the owner confirmed the rule on 2026-11-02.
   */
  'delivery_deposit',
] as const;
type Intent = (typeof INTENTS)[number];

/** Intents that read the signed-in user's own data. */
const ACCOUNT_INTENTS = new Set<Intent>([
  'order_status',
  'delivery_estimate',
  'my_devices',
  'warranty_status',
  'points_balance',
  'membership_status',
  'open_ticket',
  'human_handoff',
  'wallet_help',
  'cancel_order',
]);

type Locale = 'ar' | 'en' | 'ckb';

/**
 * THE LEXICON — evidence, not rules.
 *
 * Every entry is fed through `normalizeText` at module load, so an Arabic
 * `phrase` written here with a ة matches a message typed with a ه, and a
 * Kurdish ک matches an Arabic ك. Nothing in this table has to enumerate
 * inflections: worker/lib/assistantNlu.ts matches an Arabic stem inside its
 * token, which is what carries the definite article and the possessive
 * suffixes — «ضمان» reaches «الضمان» and «ضماني» on its own.
 *
 * PHRASES ARE STRONG, STEMS ARE ORDINARY. «كم سعر» is a question about a
 * price and almost nothing else; «سعر» alone is in half the sentences in a
 * shop. The scorer weights a phrase by its length for exactly that reason, so
 * a sentence naming a price AND a comparison is answered with both as
 * choices rather than with whichever was listed first.
 *
 * NO GENERATED TEXT REACHES THIS FILE. The Arabic and the Sorani here are
 * written by hand, like every other string in this codebase — «ممنوع استخدام
 * AI أو Gemini أو OpenAI أو أي API توليدي للترجمة».
 */
const LEXICON: Record<Intent, LexEntry> = {
  order_status: {
    phrases: ['حالة الطلب', 'وين طلبي', 'وين وصل طلبي', 'order status', 'where is my order', 'track my order', 'داواکاریەکەم لە کوێیە'],
    stems: ['order', 'ord', 'طلبي', 'طلباتي', 'الطلبية', 'الطلب', 'داواکاری', 'داواکاریەکەم'],
  },
  delivery_estimate: {
    phrases: ['شنو موعد التوصيل', 'متى يوصل', 'متى يصل', 'وقت التوصيل', 'shipping time', 'when will it arrive', 'delivery date', 'کەی دەگات'],
    stems: ['delivery', 'arrive', 'توصيل', 'يوصل', 'يصل', 'وصول', 'وصل', 'تسليم', 'گەیاندن'],
  },
  my_devices: {
    phrases: ['my printer', 'my devices', 'الأجهزة المسجلة', 'ئامێرەکانم'],
    stems: ['device', 'devices', 'serial', 'جهاز', 'اجهزتي', 'الاجهزه', 'سيريال', 'ئامێر'],
  },
  warranty_status: {
    phrases: ['حالة الضمان', 'warranty status', 'گەرەنتی چۆنە'],
    stems: ['warranty', 'ضمان', 'كفالة', 'گەرەنتی'],
  },
  points_balance: {
    phrases: ['رصيد النقاط', 'كم نقاطي', 'my points', 'خاڵەکانم'],
    stems: ['point', 'points', 'نقاط', 'نقاطي', 'خاڵ'],
  },
  membership_status: {
    phrases: ['حالة العضوية', 'my membership', 'ئەندامێتی'],
    stems: ['membership', 'subscription', 'عضوية', 'اشتراك', 'اشتراكي', 'بەشداری', 'prime', 'pro'],
  },
  return_help: {
    phrases: ['ارجاع المنتج', 'استرجاع المبلغ', 'how do i return', 'گەڕاندنەوەی کاڵا'],
    stems: ['return', 'refund', 'ارجاع', 'ارجع', 'ترجيع', 'استرجاع', 'استبدال', 'گەڕاندنەوە'],
  },
  password_help: {
    phrases: ['كلمة المرور', 'كلمة السر', 'نسيت كلمة', 'forgot my password', 'reset password', 'وشەی نهێنی'],
    stems: ['password', 'نسيت', 'تێپەڕەوشە'],
  },
  product_search: {
    phrases: ['ابحث عن', 'دور على', 'find product', 'do you have', 'گەڕان بۆ'],
    // «بضاعة» is deliberately absent: it is the generic word for goods and
    // names no search. tests/support.test.ts pins the pair it would blur —
    // «اريد استرجاع البضاعة» is a return and nothing else, while «اريد
    // استرجاع المنتج» genuinely touches two topics and must ask.
    stems: ['search', 'بحث', 'ابحث', 'منتج', 'عندكم', 'گەڕان', 'بەرهەم'],
  },
  /**
   * `vs` is a STEM, not a phrase with spaces glued around it.
   *
   * The old dictionary carried `' vs '` and a comment explaining that a bare
   * `vs` would fire inside ordinary words. It was right about the danger and
   * wrong about the cure: normalisation turns every punctuation mark into a
   * gap, so a Latin stem is matched as a whole token and `vsync` cannot hit
   * it. The spaces were doing the tokenizer's job by hand.
   */
  compare_products: {
    // «شنو فرق بين combo وال cutting full combo» — the Messenger inbox drops the «ال» as often as it keeps it.
    phrases: ['الفرق بين', 'أيهما أفضل', 'ايهما افضل', 'شنو الفرق', 'جیاوازی نێوان', 'فرق بين', 'شنو فرق', 'شو الفرق', 'ما الفرق'],
    stems: ['compare', 'comparison', 'vs', 'مقارنة', 'قارن', 'بەراورد'],
  },
  /**
   * Deliberately NARROW. «كهرباء» alone would swallow every sentence about a
   * power cut, a bill or a plug; the entries here all name CONSUMPTION or a
   * UPS, and the units a customer actually asks in.
   */
  power_usage: {
    phrases: [
      'power consumption', 'how much power', 'كم تستهلك', 'شكد تستهلك', 'استهلاك الكهرباء',
      'استهلاك الطاقة', 'كم واط', 'الكهرباء تنقطع', 'يو بي اس', 'چەند وزە', 'خەرجکردنی وزە',
    ],
    stems: ['watt', 'wattage', 'ups', 'kva', 'amps', 'amperage', 'واط', 'امبير', 'وات'],
  },
  policy_question: {
    phrases: ['سياسة الموقع', 'الشروط والاحكام', 'terms and conditions', 'privacy policy'],
    stems: ['policy', 'policies', 'terms', 'privacy', 'سياسة', 'سياسات', 'شروط', 'خصوصية', 'سیاسەت', 'مەرج'],
  },
  printer_problem: {
    phrases: ['مشكلة بالطابعة', 'مشكلة في الطابعة', 'printer problem', 'کێشەی پرینتەر'],
  },
  open_ticket: {
    phrases: ['فتح تذكرة', 'عندي مشكلة', 'open a ticket', 'file a complaint'],
    stems: ['ticket', 'complaint', 'تذكرة', 'شكوى', 'مشكلة', 'خربان', 'عاطل', 'معطل', 'تیکێت', 'سکاڵا'],
  },
  human_handoff: {
    // «تحدث مع الفريق» is the triage's own chip label (worker/lib/assist/strings.ts), typed;
    // «احجي ويا الفريق» is how Iraqi says it ("let me talk to the team"), however it is spelt.
    phrases: [
      'اريد اتكلم مع موظف', 'talk to a human', 'real person', 'customer service', 'کارمەندێک', 'تحدث مع الفريق', 'talk to the team', 'قسە لەگەڵ تیمەکە',
      'احجي ويا الفريق', 'احچي ويا الفريق', 'احجي مع الفريق', 'اتكلم ويا الفريق', 'اتكلم مع الفريق', 'احجي ويا موظف', 'talk to staff',
    ],
    stems: ['human', 'agent', 'staff', 'موظف', 'انسان', 'اتواصل', 'کارمەند', 'مرۆڤ'],
  },

  // ───────────────────────────────────────── the fifteen added this round

  greeting: {
    phrases: ['السلام عليكم', 'صباح الخير', 'مساء الخير', 'شلونك', 'good morning', 'good evening', 'بەخێربێیت'],
    stems: ['hi', 'hello', 'hey', 'مرحبا', 'هلو', 'اهلا', 'سلام', 'سڵاو'],
  },
  thanks: {
    phrases: ['شكرا جزيلا', 'تسلم ايدك', 'thank you', 'زۆر سوپاس'],
    stems: ['thanks', 'thx', 'شكرا', 'مشكور', 'ممنون', 'سوپاس'],
  },
  bot_identity: {
    phrases: ['هل انت روبوت', 'انت بوت', 'انت انسان', 'are you a bot', 'are you human', 'are you real', 'من انت', 'شنو انت'],
    stems: ['bot', 'robot', 'روبوت', 'بوت', 'ذكاء', 'ڕۆبۆت'],
  },
  /**
   * «ساعدني باختيار طابعه» — THE SENTENCE IN THE SCREENSHOT.
   *
   * It is not a search («ابحث»), it is not a comparison («قارن»), and it had
   * no intent at all, so the most ordinary request in the shop produced «لم
   * أفهم طلبك تمامًا» twice in a row.
   */
  choose_printer: {
    phrases: [
      'ساعدني باختيار', 'ساعدني في اختيار', 'اي طابعة', 'أي طابعة', 'شنو افضل طابعة', 'ما هي افضل طابعة',
      'انصحني بطابعة', 'اريد اشتري طابعة', 'طابعة للمبتدئين', 'help me choose', 'which printer',
      'best printer', 'recommend a printer', 'printer for beginners', 'کام پرینتەر',
    ],
    stems: ['انصحني', 'اختيار', 'للمبتدئين', 'recommend', 'beginner', 'ئامۆژگاری'],
  },
  price_question: {
    phrases: ['كم سعر', 'شكد سعر', 'شكد سعرها', 'بكم', 'ما هو السعر', 'how much is', 'what is the price', 'نرخی چەندە'],
    stems: ['price', 'cost', 'سعر', 'السعر', 'اسعار', 'نرخ'],
  },
  stock_question: {
    phrases: ['هل متوفر', 'شنو المتوفر', 'موجود عندكم', 'in stock', 'do you have it', 'out of stock', 'بەردەستە'],
    stems: ['stock', 'available', 'متوفر', 'متوفرة', 'موجود', 'نفذ', 'بەردەست'],
  },
  materials_help: {
    phrases: ['الفرق بين المواد', 'اي فلامنت', 'أي خيط', 'which filament', 'what material', 'کام فیلامێنت'],
    stems: ['filament', 'pla', 'petg', 'abs', 'tpu', 'asa', 'resin', 'فلامنت', 'خيوط', 'راتنج', 'ريزن', 'مواد', 'فیلامێنت'],
  },
  /**
   * «كم سعر التوصيل», "how much is delivery": the price OF THE DELIVERY, never
   * a product search for «التوصيل» (which the forgiving search read as
   * «الطابعة» and answered with a cable pack, review round 5.5).
   */
  shipping_cost: {
    phrases: [
      'كم اجور التوصيل', 'شكد التوصيل', 'اجرة التوصيل', 'كلفة التوصيل', 'shipping cost', 'delivery fee', 'نرخی گەیاندن',
      'سعر التوصيل', 'كم سعر التوصيل', 'شكد سعر التوصيل', 'سعر الشحن', 'كم سعر الشحن',
      'how much is delivery', 'how much is shipping', 'delivery price', 'shipping price', 'delivery cost',
    ],
    stems: ['اجور', 'اجرة', 'كلفة', 'شحن'],
  },
  /**
   * INSTALMENTS ARE A WAY TO PAY, so they live here rather than in an intent
   * of their own. «اكو تقسيط؟» is among the first three questions asked about
   * a 1,400,000 IQD printer in Iraq, and it matched nothing at all — while
   * `giniPolicy` has shipped enabled, the `gini` row is in
   * `checkoutPaymentMethods` and the product page already draws «تريدها
   * أقساط؟». The answer is assembled in `handlePaymentMethods`, which reads
   * the owner's own switch and quotes the conditions he wrote; the vocabulary
   * only has to get the sentence there.
   *
   * «قیست» is written with the Kurdish ی, which `normalizeText` folds onto ي —
   * so one spelling reaches both keyboards and no second entry is needed.
   */
  payment_methods: {
    phrases: [
      'طرق الدفع', 'كيف ادفع', 'الدفع عند الاستلام', 'اكو تقسيط', 'هل يوجد تقسيط', 'تطبيق جني',
      'payment methods', 'how do i pay', 'cash on delivery', 'do you have instalments', 'شێوازی پارەدان',
    ],
    stems: [
      'payment', 'pay', 'دفع', 'ادفع', 'زين كاش', 'zaincash', 'fastpay', 'پارەدان',
      'تقسيط', 'اقساط', 'اقسط', 'gini', 'instalment', 'installment', 'قیست',
    ],
  },
  offers_help: {
    phrases: ['كود خصم', 'كود الخصم', 'هل يوجد عرض', 'العروض الحالية', 'promo code', 'discount code', 'any offers', 'داشکاندن'],
    stems: ['خصم', 'عرض', 'عروض', 'تخفيض', 'كوبون', 'coupon', 'promo', 'discount'],
  },
  wallet_help: {
    phrases: ['رصيد المحفظة', 'شحن المحفظة', 'تعبئة المحفظة', 'my wallet', 'top up', 'جزدانەکەم'],
    stems: ['wallet', 'balance', 'محفظة', 'محفظتي', 'رصيدي', 'جزدان'],
  },
  studio_help: {
    phrases: ['ليفو استوديو', 'levo studio', 'تقطيع الملف', 'ملف stl', 'slice a file', 'ستوديۆ'],
    stems: ['studio', 'slicer', 'استوديو', 'سلايسر', 'stl', 'gcode', '3mf'],
  },
  account_help: {
    phrases: [
      'انشاء حساب', 'تسجيل الدخول', 'تفعيل الحساب', 'create an account', 'sign in', 'log in', 'verify my email', 'هەژمار',
      // «ما يرسلي رمز» — twice in the Messenger inbox, both times somebody pressing «sign in» with no account yet.
      'رمز التفعيل', 'رمز التحقق', 'ما يرسلي رمز', 'ما يوصلني رمز', 'ما وصلني رمز', 'ما يوصل الرمز', 'ما وصل الرمز',
      'verification code', 'did not get the code', 'کۆدی پشتڕاستکردنەوە',
    ],
    stems: ['account', 'register', 'signup', 'حساب', 'حسابي', 'تسجيل', 'otp'],
  },
  cancel_order: {
    phrases: ['الغاء الطلب', 'إلغاء الطلب', 'اريد الغي طلبي', 'cancel my order', 'هەڵوەشاندنەوەی داواکاری'],
    stems: ['cancel', 'الغاء', 'الغي', 'هەڵوەشاندنەوە'],
  },
  contact_info: {
    phrases: [
      'وين موقعكم', 'اين تقعون', 'عنوان المحل', 'رقم الهاتف', 'اوقات الدوام', 'متى تفتحون',
      'where are you located', 'your address', 'phone number', 'opening hours', 'ناونیشان',
      // How the Messenger inbox actually asks it.
      'وين مكانكم', 'ين مكانكم', 'وين مكانك', 'وين المكان', 'اين المكان', 'واين المكان', 'وين المحل', 'وين المخزن',
      'دزلي اللوكيشن', 'ارسلي اللوكيشن', 'رقم الادارة', 'لشوكت مفتوحين', 'لشوكت تضلون', 'لشوكت اتضلون', 'متى تسدون',
      'send the location', 'your location', 'شوێنەکەتان لە کوێیە',
    ],
    stems: [
      'العنوان', 'الدوام', 'موقعكم', 'محلكم', 'فرعكم', 'رقمكم', 'هاتفكم', 'تلفونكم',
      'مكانكم', 'مخزنكم', 'لوكيشن', 'location', 'whatsapp', 'واتساب', 'وتساب', 'واتسئەپ', 'ناونیشانتان', 'مفتحين', 'مفتوحين',
    ],
  },
  /**
   * PHRASES ONLY. «سعر» alone is the price question and «تقديري» alone also
   * qualifies a delivery date; it is the two together — the words the card
   * label prints, «سعر تقديري» / "Estimated price" / «نرخی خەمڵێنراو» — that
   * ask what an estimated price is.
   */
  price_estimate: {
    phrases: [
      'سعر تقديري', 'السعر التقديري', 'الأسعار التقديرية', 'اسعار تقديرية',
      'estimated price', 'estimated prices', 'price estimate',
      'نرخی خەمڵێنراو', 'نرخە خەمڵێنراوەکان',
    ],
  },
  /**
   * «مستعمل ام جديد», «نسخه عالمية صح», «تجي مسلفن لو مفتوح الكارتون».
   * No bare English `used`: "which filament is used" is not this question.
   * No «اصلي» / `original` either: «اكو نوزل اصلي؟» is a part search
   * (tests/assistAcceptance.test.ts, round 3), not a question about a unit.
   */
  product_condition: {
    phrases: [
      'جديد لو مستعمل', 'جديد ام مستعمل', 'مستعمل ام جديد', 'مستعمل لو جديد', 'جديد او مستعمل',
      'نسخة عالمية', 'كبس الشركة', 'مفتوح الكارتون',
      'new or used', 'brand new', 'used printer', 'used printers', 'second hand', 'global version', 'sealed box',
      'نوێیە یان بەکارهاتوو', 'وەشانی جیهانی',
    ],
    stems: ['مستعمل', 'مسلفن', 'secondhand', 'sealed', 'بەکارهاتوو'],
  },
  /**
   * «ممكن اتسويلي طلب», «دزلي رابط الموقع» — the team's answer every time:
   * the order is placed on the site, never in the chat.
   */
  how_to_order: {
    phrases: [
      'سويلي طلب', 'تسويلي طلب', 'اتسويلي طلب', 'سجلي طلب', 'شلون اطلب', 'كيف اطلب', 'شلون اشتري', 'كيف اشتري',
      'طريقة الطلب', 'رابط الموقع', 'دزلي الرابط',
      'how do i order', 'how to order', 'place an order', 'order for me', 'چۆن داوا بکەم',
    ],
    stems: ['احجزلي', 'تحجزلي'],
  },
  /** «شنو الاشياء الي تكدرون على طباعتها», «تطبعولي مجسم؟» — printing a model, not buying a printer. */
  print_service: {
    phrases: [
      'تكدرون تطبعون', 'شنو تطبعون', 'تكدرون على طباعتها', 'خدمة الطباعة', 'طلب طباعة', 'اطبع مجسم',
      'print for me', 'print service', 'printing service', 'can you print', 'custom print', 'چاپی بۆ دەکەن',
    ],
    stems: ['تطبعون', 'تطبعوها', 'تطبعولي', 'تطبعلي', 'اطبعلي', 'طباعتها'],
  },
  /**
   * No bare `deposit`: "deposit to my wallet" is the wallet. No bare «مقدم»
   * either — «مقدم الطلب» is the person who placed it.
   */
  delivery_deposit: {
    phrases: [
      'دفع قبل التوصيل', 'ادفع قبل التوصيل', 'ليش ادفع قبل', 'ادفع مقدما', 'دفع مقدم', 'دفعة مقدمة', 'التوصيل 50 الف',
      'pay in advance', 'advance payment', 'down payment', 'delivery deposit', 'پارەی پێشەکی',
    ],
    stems: ['عربون', 'العربون', 'عربونه'],
  },
};

const COMPILED_LEXICON = compileLexicon(LEXICON);

/**
 * THE QUESTION TAKEN OUT, SO THE SUBJECT IS LEFT.
 *
 * «قارن الطابعة بامبو» must search for «الطابعة بامبو», and «شكد سعر A1
 * combo» for «a1 combo» — searching the whole sentence matches nothing and
 * answers "no such product" about a product the shop sells.
 *
 * The removal is by WHOLE TOKEN. The old version spliced each keyword out as
 * a substring, which quietly ate the middle of any model name that happened
 * to contain one; `stripWords` cannot, and that is the only reason a model
 * called «Pro» survives «كم سعر Pro».
 *
 * `FILLER` goes with it — the words that are in every question and name
 * nothing. Without them «شنو سعر الطابعة هاي» searches for «الطابعة هاي».
 */
const FILLER = [
  'شنو', 'شكد', 'كم', 'هل', 'هاي', 'هذه', 'هذا', 'ال', 'من', 'في', 'على', 'عن', 'يا', 'لو', 'سمحت',
  'اريد', 'أريد', 'ابغى', 'ممكن', 'رجاء', 'رجاءا', 'مال', 'حق', 'و', 'او', 'أو', 'بين',
  'what', 'whats', 'is', 'the', 'a', 'an', 'of', 'for', 'me', 'my', 'i', 'you', 'please', 'do', 'does',
  'can', 'much', 'how', 'and', 'or', 'between', 'about', 'with',
  'چی', 'چەند', 'بۆ', 'لە',
  // «باشە» is the Sorani "OK": alone, the strong lookup showed bronze bushings for it (review round 5.7).
  'باشە',
] as const;

function stripQuestionWords(text: string, intent: Intent): string {
  const entry = LEXICON[intent];
  return stripWords(text, [...(entry.phrases ?? []), ...(entry.stems ?? []), ...FILLER]);
}

/**
 * THE PRICE AND STOCK QUESTION, TAKEN OUT BEFORE THE STRONG LOOKUP.
 *
 * The last-resort lookup keeps a product only when EVERY word reaches it, so
 * a question word left in the text is a word the product must contain: «بكم
 * PLA؟», «نرخی PLA چەندە؟» and «AMS 2 Pro بكم» found nothing and got the
 * two-chip menu, and «سعر AMS 2 Pro» kept only a product whose text happened
 * to carry «سعر». The price and stock entries of the lexicon come out, with
 * the forms a question inflects them into, so what is left is the product.
 */
const ASKING_FORMS = [
  'سعره', 'سعرها', 'سعرة', 'بيش', 'بيشه', 'بيشها', 'متوفره', 'متوفرة', 'موجوده', 'موجودة', 'اكو', 'ماكو', 'عدكم',
  'costs', 'available', 'stock',
  'نرخی', 'نرخەکەی', 'چەندە', 'بەچەندە', 'بە', 'هەیە', 'نییە', 'بەردەستە',
  // «اكو غيرها؟», "any other?": more of the last answer, which names no product.
  'غيرها', 'غيره', 'اخرى', 'اخر', 'other', 'others', 'another', 'تر', 'دیکە',
] as const;

function stripForLookup(text: string): string {
  const words = (['product_search', 'price_question', 'stock_question'] as const).flatMap((intent) => [
    ...(LEXICON[intent].phrases ?? []),
    ...(LEXICON[intent].stems ?? []),
  ]);
  return stripWords(text, [...words, ...FILLER, ...ASKING_FORMS]);
}

/** The forms of the price question and of the stock question the strong lookup takes out. */
const PRICE_FORMS = ['سعره', 'سعرها', 'سعرة', 'بيش', 'بيشه', 'بيشها', 'نرخی', 'نرخەکەی', 'چەندە', 'بەچەندە', 'costs'] as const;
const STOCK_FORMS = ['متوفره', 'متوفرة', 'موجوده', 'موجودة', 'available', 'stock', 'بەردەستە'] as const;

/**
 * WHICH QUESTION THE STRONG LOOKUP WAS ASKED AS: the price question only when
 * a price word was really in the sentence (and taken out), the stock question
 * likewise. Never from the scorer's near misses: «glue stick» is one letter
 * from «stock», and it is a product name, not a stock question.
 */
function askedAs(text: string): 'price_question' | 'stock_question' | null {
  const all = stripWords(text, []);
  const removes = (intent: 'price_question' | 'stock_question', forms: readonly string[]) =>
    stripWords(text, [...(LEXICON[intent].phrases ?? []), ...(LEXICON[intent].stems ?? []), ...forms]) !== all;
  if (removes('price_question', PRICE_FORMS)) return 'price_question';
  if (removes('stock_question', STOCK_FORMS)) return 'stock_question';
  return null;
}

/**
 * NOTHING LEFT TO LOOK UP. «ماكو رد؟» ("no reply?") is «رد» once «ماكو» is
 * out, and two Arabic letters reach a timing belt; a question that is only
 * a short Arabic word after the question words come out is small talk, and
 * gets the menu.
 */
function tooShortToLookUp(stripped: string): boolean {
  const tokens = stripped.split(' ').filter(Boolean);
  return tokens.length === 0 || tokens.every((t) => /^[\u0600-\u06FF]{1,2}$/.test(t));
}

/**
 * WHAT A MATERIAL QUESTION IS ABOUT. «PLA شكد» and «PETG بيش» ask the price of
 * a material: the material's name is the subject, never a question word, so
 * it stays, and the price and stock words (with their Iraqi forms, «بيش»,
 * «شكد») come out. «PETG بيش» searched for «بيش» and found bronze bushings;
 * «PLA شكد» kept nothing and asked «أي مادة تقصد؟».
 */
const MATERIAL_NAMES = new Set(['pla', 'petg', 'abs', 'tpu', 'asa', 'resin']);
/**
 * A LINE OR A GRADE of a material, the word that picks a product rather than
 * an option: «silk», «matte», «basic», «95A», «HF», «CF», «PLA+». Never a
 * colour, a weight or a size.
 */
const MATERIAL_KINDS = new Set([
  'silk', 'matte', 'basic', 'marble', 'metal', 'galaxy', 'sparkle', 'glow', 'translucent', 'wood', 'tough', 'aero', 'lite',
  'plus', 'pro', 'hf', 'cf', 'gf', 'support', 'gradient', 'dual', 'rapid', 'carbon', 'flex', 'hs', 'hyper',
]);
function isMaterialKind(word: string): boolean {
  return MATERIAL_KINDS.has(word.replace(/\+$/, '')) || /^\d{2}[ad]$/.test(word) || /^(?:cf|gf|hf)\d*$/.test(word) || /^[a-z]+\+$/.test(word);
}
/**
 * «ماعندي فلامنت», «خلص الفلامنت عندي», "I have no filament": having none or
 * running out names no material. Left in, «ماعندي» reached «ميني» and showed
 * the A1 mini printer; out, nothing is left and the material is asked for
 * (review round 5.5). «لا» ("no") and «بيها» ("in it") too: left in, the
 * search completed «لا» to «لاب» and showed every A1 printer for «لا مو كلوب،
 * خيوط», and «بيها» reached a riser base (review round 5.6).
 */
const MATERIAL_NOT_SUBJECT = ['ما', 'مو', 'ماكو', 'لا', 'عندي', 'عدي', 'بيها', 'بيه', 'فيها', 'فيه', 'خلص', 'خلصت', 'no', 'not', 'have', 'dont', 'don', 't', 'any'] as const;
function materialsSubject(text: string): string {
  const entry = LEXICON.materials_help;
  const asking = (['price_question', 'stock_question'] as const).flatMap((intent) => [
    ...(LEXICON[intent].phrases ?? []),
    ...(LEXICON[intent].stems ?? []),
  ]);
  return stripWords(splitGluedNegation(text), [
    ...(entry.phrases ?? []),
    ...(entry.stems ?? []).filter((w) => !MATERIAL_NAMES.has(w))
      .flatMap((w) => /^[ء-ي]+$/.test(w) ? [w, 'ال' + w] : [w]),
    ...asking,
    ...FILLER,
    ...ASKING_FORMS,
    ...MATERIAL_NOT_SUBJECT,
  ]);
}

/**
 * Every intent with any evidence, best first.
 *
 * Kept as the module's exported surface — and as the name three test files
 * already gate — because the ROUTE's contract has not changed: one match
 * resolves, several mean the route asks, none means it looks elsewhere. What
 * changed is that this can now read «شنو حالة الضمان» and «A1 vs P1S», which
 * a lowercase substring scan could not.
 */
export function matchIntents(text: string): Intent[] {
  return scoreIntents(withoutProOfAName(text), COMPILED_LEXICON).map((s) => s.intent);
}

/**
 * «H2D Pro», "AMS 2 Pro price": a «pro» right after a model or a product name
 * («h2d», «2», «ams») is part of that name, never the Pro membership. It is
 * taken out before the scorer reads the sentence, so "price of AMS 2 Pro" is
 * the price question it is, in English as in Arabic, and «H2D Pro» typed alone
 * is looked up as the product. "My pro membership", "am I pro?" and «اشتراك
 * pro» still read as the membership.
 */
const PRO_NAMES = new Set(['ams']);
function withoutProOfAName(text: string): string {
  const tokens = tokenize(normalizeText(text));
  const kept = tokens.filter((t, i) => !(t === 'pro' && i > 0 && (/\d/.test(tokens[i - 1]) || PRO_NAMES.has(tokens[i - 1]))));
  return kept.length === tokens.length ? text : kept.join(' ');
}

/** The one decision, with its shortlist when it declines to make one. */
function readIntent(text: string): IntentDecision<Intent> {
  return decideIntent(scoreIntents(withoutProOfAName(text), COMPILED_LEXICON));
}

// --------------------------------------------------------------- dictionary

const T: Record<Locale, Record<string, string>> = {
  ar: {
    sign_in_needed: 'هذه المعلومات خاصة بحسابك. سجّل الدخول للمتابعة.',
    sign_in: 'تسجيل الدخول',
    clarify: 'شنو تحب أساعدك بيه؟ إذا تبحث عن منتج، أرسل اسمه أو صورته أو رابط صفحته.',
    clarify_multi: 'قد تقصد أحد هذه المواضيع — اختر واحدًا:',
    c_order_status: 'حالة طلبي',
    c_delivery: 'موعد التوصيل',
    c_devices: 'أجهزتي المسجلة',
    c_warranty: 'حالة الضمان',
    c_points: 'رصيد النقاط',
    c_membership: 'حالة العضوية',
    c_returns: 'الإرجاع والاستبدال',
    c_password: 'مساعدة كلمة المرور',
    c_search: 'البحث عن منتج',
    c_compare: 'مقارنة منتجين',
    compare_need_first: 'أي منتج تريد تقارنه؟ اكتب اسم الطابعة.',
    compare_pick_first: 'اختر المنتج الأول:',
    compare_pick_second: 'اخترت {name}. وياه أي وحدة نقارن؟',
    compare_none: 'ما لقيت منتج بهذا الاسم عنده ورقة مواصفات.',
    compare_no_candidates: 'ما لقيت منتج مناسب نقارنه وياه.',
    compare_lead: '{name} يتفوق في {wins} من {total} مواصفة حاسمة.',
    compare_tie: 'المنتجان متعادلان في المواصفات الحاسمة.',
    compare_open: 'فتح المقارنة الكاملة',
    c_power: 'استهلاك الكهرباء وحجم الـ UPS',
    power_need_product: 'أي طابعة تقصد؟ اكتب اسمها وأحسبلك استهلاكها وحجم الـ UPS.',
    power_pick: 'أي واحدة تقصد؟',
    power_none: 'ما لقيت هذا المنتج.',
    power_unknown: 'استهلاك هذا المنتج غير مسجّل عندنا بعد، وما أريد أعطيك رقم مو مضبوط. راجعنا وننطيك الجواب.',
    c_policies: 'السياسات المنشورة',
    c_printer_problem: 'مشكلة بالطابعة',
    c_ticket: 'فتح تذكرة دعم',
    c_human: 'التحدث مع فريق Levonis',
    orders_none: 'لا توجد طلبات في حسابك بعد.',
    orders_pick: 'اختر أحد طلباتك:',
    order_not_found: 'لم أجد هذا الطلب في حسابك. اختر أحد طلباتك أو تواصل مع الدعم.',
    order_status_line: 'حالة الطلب {id}: {status} (أُنشئ بتاريخ {date}).',
    order_delivered_line: 'تم تسليم الطلب {id} بتاريخ {date}.',
    orders_link: 'فتح صفحة طلباتي',
    f_status: 'الحالة',
    f_total: 'المجموع',
    f_date: 'التاريخ',
    f_delivered: 'تاريخ التسليم',
    f_tracking: 'رقم التتبع',
    f_delivery_status: 'تحديث شركة التوصيل',
    f_priority_due: 'موعد خدمة الأولوية',
    f_serial: 'الرقم التسلسلي',
    f_warranty: 'الضمان',
    f_price: 'السعر',
    price_unavailable: 'السعر غير متوفر حالياً',
    est_pending: 'الطلب {id} بانتظار التأكيد — لا يسري أي موعد توصيل بعد.',
    est_cancelled: 'الطلب {id} ملغى.',
    est_printer:
      'الطلب {id} حالته: {status}. لتوصيل الطابعات، النافذة الموثقة هي 12–48 ساعة حيثما تتوفر الخدمة. أنقل لك الحالة المسجلة فقط ولا أستطيع وعدك بتاريخ محدد.',
    est_generic:
      'الطلب {id} حالته: {status}. أنقل لك الحالة المسجلة فقط — لا أستطيع اختراع تاريخ توصيل. سيتواصل الفريق معك عند التسليم.',
    est_priority:
      'الطلب {id} مسجّل فعليًا بخدمة أولوية PRO خلال 12 ساعة. حالته: {status}، وموعد الخدمة المسجّل هو {due}.',
    est_preorder_note: 'يتضمن هذا الطلب بنود طلب مسبق؛ الوصول يعتمد على الشحن المختار (جوي/بحري/بري) الظاهر على الطلب.',
    devices_none: 'لا توجد أجهزة مسجلة في حسابك. سجّل جهازك بالرقم التسلسلي من صفحة الضمان.',
    devices_intro: 'أجهزتك المسجلة:',
    warranty_intro: 'حالة الضمان لأجهزتك المسجلة (يبدأ الضمان من تاريخ التسليم الفعلي، والتسجيل لا يغيّر المدة أبدًا):',
    w_active: 'فعال — متبقٍ {days} يومًا (ينتهي {date})',
    w_expired: 'منتهٍ ({date})',
    w_needs_config: 'مدة التغطية بحاجة إعداد — تواصل مع الدعم',
    w_not_delivered: 'لم يُسلَّم بعد — يبدأ الضمان عند التسليم',
    warranty_link: 'صفحة الضمان',
    points_line: 'رصيدك {points} نقطة. كل نقطة = 1 د.ع عند الدفع.',
    points_link: 'صفحة النقاط',
    coupons_link: 'كوبوناتي',
    member_none: 'لا توجد عضوية فعالة في حسابك. اطّلع على الخطط في صفحة الاشتراك.',
    member_active: 'عضوية {tier} فعالة حتى {date}.',
    member_pending_launch: 'عضوية {tier} مدفوعة ومحجوزة بالكامل؛ تبدأ مدتها عند الإطلاق المعلن.',
    member_link: 'صفحة العضوية',
    returns_help:
      'يمكنك طلب الإرجاع خلال 7 أيام من التسليم الفعلي (14 يومًا بلا رسوم إرجاع للطلب المشترى باشتراك PRO) في حالات: عيب مصنعي، خلل في التصنيع، اختلاف عن الوصف، منتج خاطئ، أو ضرر أثناء الشحن. تُحسب المدة من تسليم البند المتأثر نفسه، والطلب المقدَّم ضمن المدة يبقى ضمنها حتى لو تأخرت المراجعة. افتح الطلب لبدء الإرجاع.',
    password_signed_in:
      'لتغيير كلمة المرور: الإعدادات ← الأمان، مع إدخال كلمة المرور الحالية. إن نسيتها، سجّل الخروج ثم استخدم "نسيت كلمة المرور" في صفحة الدخول.',
    password_anon:
      'استخدم "نسيت كلمة المرور" في صفحة الدخول — أدخل بريد حسابك واتبع الرسالة التي تصلك. لأسباب أمنية تكون الاستجابة واحدة سواء كان البريد مسجلًا أم لا.',
    settings_link: 'فتح الإعدادات',
    search_empty: 'اكتب ما تبحث عنه (مثال: PLA، فوهة، A1).',
    search_none: 'لم أجد منتجات مطابقة في الكتالوج العام.',
    search_intro: 'هذا ما وجدته:',
    // The product card's own words (src/components/product/AvailabilityLine.tsx, CardPrice.tsx, BundleTile.tsx).
    avail_available: 'متوفر الآن',
    avail_preorder: 'طلب مسبق',
    avail_unavailable: 'غير متوفر',
    price_from: 'يبدأ من',
    price_members_only: 'حصري للمشتركين',
    open_product: 'عرض المنتج',
    policies_none: 'لا توجد سياسات منشورة بعد — ستظهر هنا فور نشرها من المالك.',
    policies_pick: 'السياسات المنشورة:',
    policy_read: 'قراءة السياسة كاملة',
    ticket_prompt: 'أستطيع فتح تذكرة دعم حقيقية لفريق Levonis. ستراجع وتؤكد قبل الإرسال.',
    human_prompt:
      'سيجيبك موظف من فريق Levonis داخل تذكرة دعم — هذه هي قناة التواصل البشري المباشرة. ستراجع وتؤكد قبل إنشائها.',
    pro_priority_note: 'تذاكر أعضاء PRO الفعالين تحصل على أولوية حقيقية في قائمة الانتظار.',
    // ───────────────────────────── ما أضافته هذه الجولة
    greeting_reply: 'هلا بيك في Levonis، وياك Levo General Support. شنو تحتاج؟',
    thanks_reply: 'العفو. إذا تحتاج شي ثاني آني هنا.',
    bot_identity_reply:
      'آني المساعد الآلي لـ Levonis — برنامج، مو شخص. أجاوب من بيانات الموقع نفسه: طلباتك، أجهزتك، الأسعار، السياسات المنشورة. إذا تريد تحچي وية موظف من الفريق، اضغط الزر تحت.',
    c_greeting: 'شلون أبدأ؟',
    c_choose_printer: 'ساعدني باختيار طابعة',
    c_price: 'سعر منتج',
    c_stock: 'هل المنتج متوفر؟',
    c_materials: 'أي فلامنت أختار؟',
    c_shipping_cost: 'أجور التوصيل',
    c_payment: 'طرق الدفع',
    c_offers: 'العروض وأكواد الخصم',
    c_wallet: 'محفظتي',
    c_studio: 'استوديو ليفو',
    c_account: 'حسابي وتسجيل الدخول',
    c_cancel_order: 'إلغاء طلب',
    c_contact: 'العنوان وأوقات الدوام',
    c_deposit: 'عربون توصيل الطابعة',
    c_condition: 'جديد لو مستعمل؟',
    c_how_to_order: 'شلون أطلب؟',
    c_print_service: 'تطبعولي مجسم؟',
    choose_printer_intro: 'هاي الطابعات المتوفرة حالياً. اختار وحدة تشوف تفاصيلها، أو قارن ثنتين:',
    choose_printer_none: 'ما عندي طابعات معروضة بورقة مواصفات هسه. راجع فريقنا وينطيك الجواب المضبوط.',
    price_which: 'أي منتج تقصد؟ اكتب اسمه وأنطيك سعره الحالي.',
    stock_which: 'أي منتج تقصد؟ اكتب اسمه وأشوفلك إذا متوفر.',
    materials_which: 'أي مادة تقصد؟ اكتب اسمها — مثلاً PLA أو PETG أو TPU — وأعرضلك المتوفر منها.',
    wallet_reply: 'رصيد محفظتك وكل عمليات الشحن والسحب موجودة بصفحة المحفظة.',
    wallet_open: 'فتح المحفظة',
    studio_reply:
      'استوديو ليفو هو السلايسر مالتنا، يشتغل من المتصفح مباشرة: تحمّل ملف STL أو 3MF، تختار طابعتك، وتطلع G-code. حسابك بالموقع نفسه يفتح بيه.',
    studio_open: 'فتح استوديو ليفو',
    account_reply:
      'من صفحة الدخول تقدر تسوي حساب جديد، تسجل دخول، أو تفعّل بريدك. إذا ما يوصلك رمز وما عندك حساب بعد، اختار «حساب جديد» مو «تسجيل دخول».',
    account_open: 'صفحة الدخول',
    account_profile: 'إعدادات الحساب',
    cancel_order_reply:
      'إلغاء الطلب يتم من فريق الدعم حتى نتأكد من حالة الطلب قبل ما ينشحن. اختار طلبك من صفحة طلباتي، أو افتح تذكرة وننجزلك ياها.',
    orders_open: 'فتح طلباتي',
    no_printers_yet: 'ما عندنا طابعات معروضة حالياً.',
    shipping_cost_reply:
      'طرق التوصيل المعروضة عند الدفع وأجورها:\n{lines}\n\nهذي الأجرة الأساسية لكل طريقة؛ المبلغ النهائي يتحسب بشاشة الدفع حسب القطع والكمية وعنوانك.',
    payment_methods_reply: 'طرق الدفع المعروضة عند الدفع:\n{lines}\n\nالمعروض يختلف حسب سلتك وحسابك، وشاشة الدفع هي المرجع.',
    offers_reply:
      'إذا عندك كود خصم، اكتبه بخانة كود الخصم بصفحة السلة أو عند الدفع، والسيرفر يتأكد منه قبل ما تدفع. وإذا شاري طابعة من عدنا، تنزلك كل أسبوع كوبونات بصفحة «كوبوناتي» ما دام ضمانها الأساسي شغال، وتكدر تستخدمها كلها بنفس الطلب. نقاطك تنخصم من المبلغ عند الدفع، وأي تخفيض على منتج يظهر على بطاقة المنتج نفسها.',
    offers_reply_once:
      'إذا عندك كود خصم، اكتبه بخانة كود الخصم بصفحة السلة أو عند الدفع، والسيرفر يتأكد منه قبل ما تدفع. نقاطك تنخصم من المبلغ عند الدفع، وأي تخفيض على منتج يظهر على بطاقة المنتج نفسها.',
    contact_reply:
      'عنوان مخزن Levonis: {address}، ومفتوح كل الأيام وبأي وقت.\nرقم الإدارة: {phone} — إذا تريد اللوكيشن على الخريطة، راسل الإدارة على واتساب وترسلك ياه.\nوإذا تريد متابعة مكتوبة لطلب أو مشكلة، افتح تذكرة دعم بالموقع وتنحفظ بيها كل الردود.',
    contact_whatsapp: 'مراسلة الإدارة على واتساب',
    deposit_reply:
      'توصيل الطابعة للبيت يحتاج دفع {amount} مقدماً من محفظتك لكل طابعة، قبل ما يتسجل الطلب. هذا المبلغ جزء من سعر الطلب نفسه، مو أجور زايدة. الاستلام من المخزن ما يحتاجه، ولا الطلب بالأقساط عبر جني.',
    deposit_none: 'شاشة الدفع تبين إذا طلبك يحتاج دفع مقدم قبل التوصيل.',
    // «مهرجان الشتاء» (DECISIONS row 386).
    winter_deposit_reply: 'خلال مهرجان الشتاء توصيل الطابعة للبيت ما يحتاج أي دفع مقدم من المحفظة. شاشة الدفع تبقى المرجع للمبلغ النهائي.',
    winter_shipping_note: 'خلال مهرجان الشتاء التوصيل العادي للبيت مجاني للطلبات من {min} فأكثر (قيمة المنتجات قبل التوصيل). توصيل VIP يُدفع دائماً إضافته فوق التوصيل العادي.',
    winter_cod_note: 'خلال مهرجان الشتاء ما تنضاف رسوم الدفع عند الاستلام.',
    product_condition_reply:
      'كل طابعة جديدة نبيعها جديدة ومسلفنة بكرتون الشركة — تفتحها بإيدك — نسخة عالمية ومن وكيل حصراً. الطابعات المستعملة إلها قسم منفصل، وحالة كل وحدة ومدة ضمانها مكتوبة بصفحتها.',
    used_printers_open: 'قسم الطابعات المستعملة',
    how_to_order_reply:
      'الطلب يكون من الموقع مباشرة، مو من المحادثة — علمود الضمان وتتبع حالة الطلب. اختار المنتج، ضيفه للسلة، وكمّل الدفع. إذا ما عندك حساب بعد، اختار «حساب جديد» مو «تسجيل دخول».',
    printers_open: 'تصفح الطابعات',
    print_service_reply:
      'إذا عندك مجسم تريده ينطبع — اكسسوار، قطعة غيار، مجسم أو ديكور — انشر طلب طباعة بمجتمع ليفو: ترفع الملف أو تلصق رابطه، ويوصلك عرض من التجار اللي يكدرون يطبعوه.',
    print_service_closed:
      'طلبات الطباعة بمجتمع ليفو مسكّرة للصيانة هسه. إذا عندك مجسم تريده ينطبع، احچي ويا الفريق ونشوفلك.',
    requests_open: 'طلبات الطباعة',
    warranty_general_reply:
      'ضمان الطابعة الجديدة 12 شهر يبدأ من تاريخ التسليم. إذا تشتري تمديد قبل إتمام الطلب يصير المجموع 24 أو 36 شهر. الطابعة المستعملة ضمانها مكتوب بصفحتها. وطلب الإرجاع يتقدم خلال 7 أيام من التسليم حسب سياسة الإرجاع. سجّل دخول حتى تشوف ضمان أجهزتك.',
    delivery_general_reply:
      'نوصل لكل المحافظات.\nالطلب المتوفر بالمخزن نجهزه نفس اليوم، المندوب يستلمه الساعة 7، ويوصلك عادةً ثاني يوم (تقريبًا 18 ساعة).\nالطلب المسبق ياخذ وقت أطول، والإدارة تبلغك بموعده.\nالأوقات تقريبية (المنشور بالموقع 2–3 أيام عمل). أجور التوصيل تبين عند إتمام الطلب، والاستلام من المخزن مجاني.\nسجّل دخول حتى تشوف موعد وصول طلبك أنت.',
    pickup_map: 'موقع الاستلام على الخريطة',
    fee_free: 'مجاناً',
    // «سعر تقديري» (docs/SMART_PRICING.md §5.4–5.5): the contract's own words, never a second copy.
    c_price_estimate: ESTIMATE_STRINGS.support.chip.ar,
    price_estimate_answer: ESTIMATE_STRINGS.support.answer.ar,
    price_estimate_label: ESTIMATE_STRINGS.label.ar,
  },
  en: {
    sign_in_needed: 'This information is private to your account. Please sign in to continue.',
    sign_in: 'Sign in',
    clarify: 'What would you like help with? To find a product, send its name, photo or page link.',
    clarify_multi: 'You might mean one of these — choose one:',
    c_order_status: 'My order status',
    c_delivery: 'Delivery estimate',
    c_devices: 'My registered devices',
    c_warranty: 'Warranty status',
    c_points: 'Points balance',
    c_membership: 'Membership status',
    c_returns: 'Returns & replacement',
    c_password: 'Password help',
    c_search: 'Search products',
    c_compare: 'Compare two products',
    compare_need_first: 'Which product do you want to compare? Type the printer name.',
    compare_pick_first: 'Choose the first product:',
    compare_pick_second: 'You chose {name}. Which one should it be compared with?',
    compare_none: 'I found no product by that name with a specification sheet.',
    compare_no_candidates: 'I found nothing suitable to compare it with.',
    compare_lead: '{name} leads on {wins} of {total} decisive specifications.',
    compare_tie: 'The two are level on the decisive specifications.',
    compare_open: 'Open the full comparison',
    c_power: 'Power draw and UPS size',
    power_need_product: 'Which printer do you mean? Name it and I will work out its draw and the UPS it needs.',
    power_pick: 'Which one do you mean?',
    power_none: 'I could not find that product.',
    power_unknown: 'Its power draw is not recorded here yet, and I will not give you a number I cannot stand behind. Ask us and we will get it for you.',
    c_policies: 'Published policies',
    c_printer_problem: 'Printer problem',
    c_ticket: 'Open a support ticket',
    c_human: 'Talk to LEVONIS staff',
    orders_none: 'You have no orders in your account yet.',
    orders_pick: 'Choose one of your orders:',
    order_not_found: 'I could not find that order in your account. Choose one of your orders or contact support.',
    order_status_line: 'Order {id} is currently: {status} (placed {date}).',
    order_delivered_line: 'Order {id} was delivered on {date}.',
    orders_link: 'Open my orders',
    f_status: 'Status',
    f_total: 'Total',
    f_date: 'Date',
    f_delivered: 'Delivered',
    f_tracking: 'Tracking number',
    f_delivery_status: 'Courier update',
    f_priority_due: 'Priority service due',
    f_serial: 'Serial',
    f_warranty: 'Warranty',
    f_price: 'Price',
    price_unavailable: 'Price not available yet',
    est_pending: 'Order {id} is awaiting confirmation — no delivery window applies yet.',
    est_cancelled: 'Order {id} is cancelled.',
    est_printer:
      'Order {id} is: {status}. For printer delivery, the documented window is 12–48 hours where the service is available. I can only relay the recorded status — I cannot promise an exact date.',
    est_generic:
      'Order {id} is: {status}. I can only relay the recorded status — I will not invent a delivery date. Staff will contact you for handover.',
    est_priority:
      'Order {id} is recorded for PRO 12-hour priority service. Its status is {status}, and the recorded service deadline is {due}.',
    est_preorder_note: 'This order includes pre-order items; arrival depends on the selected freight (air/sea/land) shown on the order.',
    devices_none: 'No registered devices on your account. Register a device with its serial number from the Warranty page.',
    devices_intro: 'Your registered devices:',
    warranty_intro:
      'Warranty status of your registered devices (coverage starts at the actual delivery time — registering never changes the dates):',
    w_active: 'Active — {days} days remaining (ends {date})',
    w_expired: 'Expired ({date})',
    w_needs_config: 'Coverage duration awaiting configuration — contact support',
    w_not_delivered: 'Not delivered yet — coverage starts at delivery',
    warranty_link: 'Warranty page',
    points_line: 'Your balance is {points} points. 1 point = 1 IQD at checkout.',
    points_link: 'Points page',
    coupons_link: 'My coupons',
    member_none: 'You have no active membership. See the plans on the Subscription page.',
    member_active: 'Your {tier} membership is active until {date}.',
    member_pending_launch: 'Your {tier} membership is paid and fully reserved; its term starts at the announced launch.',
    member_link: 'Membership page',
    returns_help:
      'You can request a return within 7 days of actual delivery (14 days, with no return fees, for an order bought under PRO) for: defective items, manufacturing faults, not-as-described goods, wrong items, or shipping damage. The window is measured from the delivery of the affected item — a timely request stays timely even if review happens later. Open the order to start a return.',
    password_signed_in:
      'To change your password: Settings → Security, entering your current password. If you forgot it, sign out and use "Forgot password" on the sign-in page.',
    password_anon:
      'Use "Forgot password" on the sign-in page — enter your account email and follow the message you receive. For security, the response is the same whether or not the email is registered.',
    settings_link: 'Open settings',
    search_empty: 'Type what you are looking for (e.g. PLA, nozzle, A1).',
    search_none: 'No matching products found in the public catalog.',
    search_intro: 'Here is what I found:',
    avail_available: 'In stock',
    avail_preorder: 'Pre-order',
    avail_unavailable: 'Unavailable',
    price_from: 'from',
    price_members_only: 'Members only',
    open_product: 'View product',
    policies_none: 'No policies are published yet — they will appear here once the owner publishes them.',
    policies_pick: 'Published policies:',
    policy_read: 'Read the full policy',
    ticket_prompt: 'I can open a real support ticket for the LEVONIS team. You will review and confirm before it is sent.',
    human_prompt:
      'A LEVONIS staff member will answer you inside a support ticket — that is the direct human channel. You will review and confirm before it is created.',
    pro_priority_note: 'Tickets from active PRO members get real queue priority.',
    // ───────────────────────────── added this round
    greeting_reply: 'Welcome to LEVONIS — this is Levo General Support. What do you need?',
    thanks_reply: 'Any time. I am here if you need anything else.',
    bot_identity_reply:
      'I am the LEVONIS automated assistant — a program, not a person. I answer from the site’s own data: your orders, your devices, prices and the published policies. If you want a member of the team, use the button below.',
    c_greeting: 'Where do I start?',
    c_choose_printer: 'Help me choose a printer',
    c_price: 'Price of a product',
    c_stock: 'Is it in stock?',
    c_materials: 'Which filament should I pick?',
    c_shipping_cost: 'Delivery charge',
    c_payment: 'Payment methods',
    c_offers: 'Offers and promo codes',
    c_wallet: 'My wallet',
    c_studio: 'LEVO Studio',
    c_account: 'My account and sign-in',
    c_cancel_order: 'Cancel an order',
    c_contact: 'Address and opening hours',
    c_deposit: 'Printer delivery advance',
    c_condition: 'New or used?',
    c_how_to_order: 'How do I order?',
    c_print_service: 'Can you print a model for me?',
    choose_printer_intro: 'These are the printers available now. Open one for its details, or compare two:',
    choose_printer_none: 'I have no printers with a specification sheet to show right now. Our team can answer this properly.',
    price_which: 'Which product? Type its name and I will give you its current price.',
    stock_which: 'Which product? Type its name and I will check whether it is in stock.',
    materials_which: 'Which material? Type its name — PLA, PETG, TPU — and I will show what we have.',
    wallet_reply: 'Your balance and every top-up and withdrawal are on the wallet page.',
    wallet_open: 'Open my wallet',
    studio_reply:
      'LEVO Studio is our slicer, and it runs in the browser: load an STL or 3MF, pick your printer, get G-code. Your LEVONIS account signs you in.',
    studio_open: 'Open LEVO Studio',
    account_reply:
      'From the sign-in page you can create an account, sign in, or verify your email. If no code arrives and you have no account yet, choose “Create account”, not “Sign in”.',
    account_open: 'Sign-in page',
    account_profile: 'Account settings',
    cancel_order_reply:
      'Cancelling is handled by the support team, so we can check the order has not shipped first. Pick the order on My Orders, or open a ticket and we will do it.',
    orders_open: 'Open my orders',
    no_printers_yet: 'We have no printers listed at the moment.',
    shipping_cost_reply:
      'The delivery methods offered at checkout and their fees:\n{lines}\n\nThat is the base fee for each method; the final amount is worked out on the checkout screen from the items, the quantity and your address.',
    payment_methods_reply: 'The payment methods offered at checkout:\n{lines}\n\nWhat is offered depends on your cart and your account, and the checkout screen is the authority.',
    offers_reply:
      'If you have a discount code, type it into the promo-code box in the cart or at checkout; the server validates it before you pay. If you bought a printer from us, new coupons arrive in «My coupons» every week while its base warranty runs, and you can use them all on one order. Your points come off the amount at checkout, and any discount on a product is shown on the product card itself.',
    offers_reply_once:
      'If you have a discount code, type it into the promo-code box in the cart or at checkout; the server validates it before you pay. Your points come off the amount at checkout, and any discount on a product is shown on the product card itself.',
    contact_reply:
      'The LEVONIS warehouse is at {address}, and it is open every day, at any time.\nAdmin number: {phone} — for the location on a map, message the admin on WhatsApp and they will send it.\nFor a written follow-up on an order or a problem, open a support ticket on the site; every reply is kept in it.',
    contact_whatsapp: 'Message the admin on WhatsApp',
    deposit_reply:
      'Home delivery of a printer needs {amount} paid in advance from your wallet for each printer, before the order is placed. That amount is part of the order’s own price, not an extra fee. Store pickup does not need it, and neither does an instalment order through Gini.',
    deposit_none: 'The checkout screen shows whether your order needs an advance before delivery.',
    winter_deposit_reply: 'During the Winter Event, home delivery of a printer needs no advance from your wallet. The checkout screen stays the authority on the final amount.',
    winter_shipping_note: 'During the Winter Event, standard home delivery is free on orders of {min} or more (the items before delivery). VIP delivery always pays its extra on top of the normal delivery.',
    winter_cod_note: 'During the Winter Event, no cash-on-delivery fee is added.',
    product_condition_reply:
      'Every new printer we sell is brand new and sealed in the maker’s box — you open it yourself — a global version, from the authorised agent only. Used printers have their own section, and each unit’s condition and warranty are written on its page.',
    used_printers_open: 'Used printers',
    how_to_order_reply:
      'Orders are placed on the site itself, not in the chat — that is what carries the warranty and the order tracking. Pick the product, add it to the cart and complete checkout. If you have no account yet, choose “Create account”, not “Sign in”.',
    printers_open: 'Browse printers',
    print_service_reply:
      'Have a model you want printed — an accessory, a spare part, a figure or a décor piece? Post a print request in the Levo Community: upload the file or paste its link, and the merchants who can print it send you offers.',
    print_service_closed:
      'Print requests in the Levo Community are closed for maintenance right now. If you have a model you want printed, talk to the team and we will look into it.',
    requests_open: 'Print requests',
    warranty_general_reply:
      'A new printer carries a 12-month warranty from the delivery date. An extension bought before the order is placed makes it 24 or 36 months in total. A used printer’s warranty is written on its page. A return request is made within 7 days of delivery, under the returns policy. Sign in to see the warranty on your own devices.',
    delivery_general_reply:
      'We deliver to every province.\nAn in-stock order is prepared the same day, the courier collects it at 7, and it usually reaches you the next day (about 18 hours).\nA pre-order takes longer; the team tells you its date.\nTimes are approximate (the published policy says 2–3 working days). The delivery fee shows at checkout, and warehouse pickup is free.\nSign in to see when your own order arrives.',
    pickup_map: 'Pickup location on the map',
    fee_free: 'Free',
    c_price_estimate: ESTIMATE_STRINGS.support.chip.en,
    price_estimate_answer: ESTIMATE_STRINGS.support.answer.en,
    price_estimate_label: ESTIMATE_STRINGS.label.en,
  },
  ckb: {
    sign_in_needed: 'ئەم زانیارییە تایبەتە بە هەژمارەکەت. بۆ بەردەوامبوون بچۆ ژوورەوە.',
    sign_in: 'چوونەژوورەوە',
    clarify: 'لە چیدا یارمەتیت بدەم؟ بۆ دۆزینەوەی بەرهەمێک، ناو یان وێنە یان بەستەری لاپەڕەکەی بنێرە.',
    clarify_multi: 'لەوانەیە مەبەستت یەکێک لەمانە بێت — یەکێک هەڵبژێرە:',
    c_order_status: 'دۆخی داواکاریم',
    c_delivery: 'کاتی گەیاندن',
    c_devices: 'ئامێرە تۆمارکراوەکانم',
    c_warranty: 'دۆخی گەرەنتی',
    c_points: 'باڵانسی خاڵ',
    c_membership: 'دۆخی ئەندامێتی',
    c_returns: 'گەڕاندنەوە و گۆڕینەوە',
    c_password: 'یارمەتی وشەی نهێنی',
    c_search: 'گەڕان بۆ بەرهەم',
    c_compare: 'بەراوردی دوو بەرهەم',
    compare_need_first: 'کام بەرهەم دەتەوێت بەراورد بکەیت؟ ناوی پرینتەرەکە بنووسە.',
    compare_pick_first: 'بەرهەمی یەکەم هەڵبژێرە:',
    compare_pick_second: '{name}ت هەڵبژارد. لەگەڵ کامیان بەراورد بکرێت؟',
    compare_none: 'هیچ بەرهەمێکم بەو ناوە نەدۆزییەوە کە پەڕەی تایبەتمەندی هەبێت.',
    compare_no_candidates: 'هیچ بەرهەمێکی گونجاوم نەدۆزییەوە بۆ بەراوردکردنی لەگەڵ.',
    compare_lead: '{name} لە {wins} لە {total} تایبەتمەندی چارەنووسسازدا پێشەنگە.',
    compare_tie: 'هەردووکیان لە تایبەتمەندییە چارەنووسسازەکاندا یەکسانن.',
    compare_open: 'کردنەوەی بەراوردی تەواو',
    c_power: 'ڕاکێشانی کارەبا و قەبارەی UPS',
    power_need_product: 'کام پرینتەر مەبەستتە؟ ناوی بنووسە و ڕاکێشان و قەبارەی UPSی بۆ دەژمێرم.',
    power_pick: 'کامیان مەبەستتە؟',
    power_none: 'ئەو بەرهەمەم نەدۆزییەوە.',
    power_unknown: 'ڕاکێشانی کارەبای ئەمە هێشتا لای ئێمە تۆمار نەکراوە، و ناتوانم ژمارەیەکت بدەمێ کە پشتی پێ نەبەستم. پەیوەندیمان پێوە بکە.',
    c_policies: 'سیاسەتە بڵاوکراوەکان',
    c_printer_problem: 'کێشەی پرینتەر',
    c_ticket: 'کردنەوەی تیکێتی پشتگیری',
    c_human: 'قسەکردن لەگەڵ ستافی Levonis',
    orders_none: 'هێشتا هیچ داواکارییەک لە هەژمارەکەتدا نییە.',
    orders_pick: 'یەکێک لە داواکارییەکانت هەڵبژێرە:',
    order_not_found: 'ئەم داواکارییەم لە هەژمارەکەتدا نەدۆزییەوە. یەکێک لە داواکارییەکانت هەڵبژێرە یان پەیوەندی بە پشتگیری بکە.',
    order_status_line: 'دۆخی داواکاری {id}: {status} (لە {date} دروستکراوە).',
    order_delivered_line: 'داواکاری {id} لە {date} گەیەنرا.',
    orders_link: 'کردنەوەی داواکارییەکانم',
    f_status: 'دۆخ',
    f_total: 'کۆی گشتی',
    f_date: 'بەروار',
    f_delivered: 'بەرواری گەیاندن',
    f_tracking: 'ژمارەی بەدواداچوون',
    f_delivery_status: 'نوێکاری گەیاندن',
    f_priority_due: 'کاتی خزمەتگوزاری پێشینەیی',
    f_serial: 'ژمارەی زنجیرەیی',
    f_warranty: 'گەرەنتی',
    f_price: 'نرخ',
    price_unavailable: 'نرخ هێشتا بەردەست نییە',
    est_pending: 'داواکاری {id} چاوەڕوانی پشتڕاستکردنەوەیە — هێشتا هیچ ماوەیەکی گەیاندن نییە.',
    est_cancelled: 'داواکاری {id} هەڵوەشێنراوەتەوە.',
    est_printer:
      'داواکاری {id} دۆخی: {status}. بۆ گەیاندنی پرینتەر، ماوە بەڵگەدارەکە 12–48 کاتژمێرە لەو شوێنانەی خزمەتگوزارییەکە بەردەستە. تەنها دۆخی تۆمارکراو دەگوازمەوە — ناتوانم بەرواری دیاریکراو بەڵێن بدەم.',
    est_generic:
      'داواکاری {id} دۆخی: {status}. تەنها دۆخی تۆمارکراو دەگوازمەوە — بەرواری گەیاندن دانانێم. ستاف بۆ گەیاندن پەیوەندیت پێوە دەکات.',
    est_priority:
      'داواکاری {id} بە خزمەتگوزاری پێشینەیی ١٢ کاتژمێری PRO تۆمارکراوە. دۆخی: {status}، و کاتی تۆمارکراوی خزمەتگوزاری {due} ـە.',
    est_preorder_note: 'ئەم داواکارییە بڕگەی پێش-داواکاری لەخۆدەگرێت؛ گەیشتن بەستراوە بە شێوازی گواستنەوەی هەڵبژێردراو (ئاسمانی/دەریایی/وشکانی).',
    devices_none: 'هیچ ئامێرێکی تۆمارکراو لە هەژمارەکەتدا نییە. لە پەڕەی گەرەنتی ئامێرەکەت بە ژمارە زنجیرەییەکەی تۆمار بکە.',
    devices_intro: 'ئامێرە تۆمارکراوەکانت:',
    warranty_intro: 'دۆخی گەرەنتی ئامێرە تۆمارکراوەکانت (گەرەنتی لە کاتی گەیاندنی ڕاستەقینەوە دەست پێدەکات و تۆمارکردن هەرگیز بەروارەکان ناگۆڕێت):',
    w_active: 'چالاکە — {days} ڕۆژ ماوە (لە {date} کۆتایی دێت)',
    w_expired: 'بەسەرچووە ({date})',
    w_needs_config: 'ماوەی گەرەنتی پێویستی بە ڕێکخستنە — پەیوەندی بە پشتگیری بکە',
    w_not_delivered: 'هێشتا نەگەیەنراوە — گەرەنتی لە کاتی گەیاندنەوە دەست پێدەکات',
    warranty_link: 'پەڕەی گەرەنتی',
    points_line: 'باڵانسەکەت {points} خاڵە. هەر خاڵێک = 1 د.ع لە کاتی پارەدان.',
    points_link: 'پەڕەی خاڵەکان',
    coupons_link: 'کۆپۆنەکانم',
    member_none: 'هیچ ئەندامێتییەکی چالاکت نییە. پلانەکان لە پەڕەی بەشداری ببینە.',
    member_active: 'ئەندامێتی {tier} چالاکە تا {date}.',
    member_pending_launch: 'ئەندامێتی {tier} پارەی دراوە و بە تەواوی حجزکراوە؛ ماوەکەی لە کاتی دەستپێکی ڕاگەیەنراودا دەست پێدەکات.',
    member_link: 'پەڕەی ئەندامێتی',
    returns_help:
      'دەتوانیت لە ماوەی 7 ڕۆژ لە گەیاندنی ڕاستەقینەوە داوای گەڕاندنەوە بکەیت (14 ڕۆژ و بێ کرێی گەڕاندنەوە بۆ داواکارییەک کە بە بەشداریکردنی PRO کڕدراوە) بۆ: کەموکوڕی، هەڵەی دروستکردن، جیاوازی لە وەسف، بەرهەمی هەڵە، یان زیانی گواستنەوە. ماوەکە لە گەیاندنی بڕگە کاریگەرەکەوە دەژمێردرێت — داواکاری لە کاتی خۆیدا لە کاتی خۆیدا دەمێنێتەوە تەنانەت ئەگەر پێداچوونەوە دواکەوت. داواکارییەکە بکەرەوە بۆ دەستپێکردنی گەڕاندنەوە.',
    password_signed_in:
      'بۆ گۆڕینی وشەی نهێنی: ڕێکخستنەکان ← ئاسایش، بە نووسینی وشەی نهێنی ئێستات. ئەگەر لەبیرت چووە، بچۆ دەرەوە و "وشەی نهێنیم لەبیرچووە" لە پەڕەی چوونەژوورەوە بەکاربهێنە.',
    password_anon:
      '"وشەی نهێنیم لەبیرچووە" لە پەڕەی چوونەژوورەوە بەکاربهێنە — ئیمەیڵی هەژمارەکەت بنووسە و پەیامەکە جێبەجێ بکە. بۆ ئاسایش، وەڵامەکە هەمان شتە جا ئیمەیڵەکە تۆمارکرابێت یان نا.',
    settings_link: 'کردنەوەی ڕێکخستنەکان',
    search_empty: 'ئەوەی بۆی دەگەڕێیت بنووسە (نموونە: PLA، نۆزڵ، A1).',
    search_none: 'هیچ بەرهەمێکی هاوتا لە کاتالۆگی گشتیدا نەدۆزرایەوە.',
    search_intro: 'ئەمە ئەوەیە کە دۆزیمەوە:',
    avail_available: 'بەردەستە',
    avail_preorder: 'پێش-داواکاری',
    avail_unavailable: 'بەردەست نییە',
    price_from: 'لە',
    price_members_only: 'تەنها بۆ ئەندامان',
    open_product: 'بینینی بەرهەم',
    policies_none: 'هێشتا هیچ سیاسەتێک بڵاونەکراوەتەوە — کاتێک خاوەن بڵاویان دەکاتەوە لێرە دەردەکەون.',
    policies_pick: 'سیاسەتە بڵاوکراوەکان:',
    policy_read: 'خوێندنەوەی سیاسەتەکە بە تەواوی',
    ticket_prompt: 'دەتوانم تیکێتێکی پشتگیری ڕاستەقینە بۆ تیمی Levonis بکەمەوە. پێش ناردن پێداچوونەوە و پشتڕاستکردنەوە دەکەیت.',
    human_prompt:
      'کارمەندێکی Levonis لە ناو تیکێتی پشتگیریدا وەڵامت دەداتەوە — ئەمە کەناڵی مرۆیی ڕاستەوخۆیە. پێش دروستکردنی پێداچوونەوە و پشتڕاستکردنەوە دەکەیت.',
    pro_priority_note: 'تیکێتی ئەندامە چالاکەکانی PRO پێشینەیی ڕاستەقینەیان هەیە لە ڕیزەکەدا.',
    // ───────────────────────────── ئەمانە لەم خولەدا زیادکران
    greeting_reply: 'بەخێربێیت بۆ Levonis، ئەمە Levo General Supportە. چی دەخوازیت؟',
    thanks_reply: 'شایانی نییە. ئەگەر شتێکی تریت پێویست بوو، لێرەم.',
    bot_identity_reply:
      'من یاریدەدەری ئۆتۆماتیکی Levonisم — بەرنامەیەکم، نەک کەسێک. لە داتای ماڵپەڕەکەوە وەڵام دەدەمەوە: داواکاریەکانت، ئامێرەکانت، نرخەکان و سیاسەتە بڵاوکراوەکان. ئەگەر دەتەوێت لەگەڵ کارمەندێک قسە بکەیت، دوگمەی خوارەوە بەکاربهێنە.',
    c_greeting: 'لە کوێوە دەست پێ بکەم؟',
    c_choose_printer: 'یارمەتیم بدە پرینتەر هەڵبژێرم',
    c_price: 'نرخی بەرهەمێک',
    c_stock: 'بەردەستە؟',
    c_materials: 'کام فیلامێنت هەڵبژێرم؟',
    c_shipping_cost: 'کرێی گەیاندن',
    c_payment: 'شێوازەکانی پارەدان',
    c_offers: 'پێشکەشکراوەکان و کۆدی داشکاندن',
    c_wallet: 'جزدانەکەم',
    c_studio: 'ستوودیۆی ليڤۆ',
    c_account: 'هەژمارەکەم و چوونەژوورەوە',
    c_cancel_order: 'هەڵوەشاندنەوەی داواکاری',
    c_contact: 'ناونیشان و کاتی کارکردن',
    c_deposit: 'پارەی پێشەکی گەیاندنی پرینتەر',
    c_condition: 'نوێیە یان بەکارهاتوو؟',
    c_how_to_order: 'چۆن داوا بکەم؟',
    c_print_service: 'مۆدێلێکم بۆ چاپ دەکەن؟',
    choose_printer_intro: 'ئەمانە ئەو پرینتەرانەن کە ئێستا بەردەستن. یەکێکیان بکەرەوە بۆ وردەکاری، یان دووانیان بەراورد بکە:',
    choose_printer_none: 'ئێستا هیچ پرینتەرێکم نییە بە پەڕەی تایبەتمەندی نیشانی بدەم. تیمەکەمان وەڵامی دروستت دەداتەوە.',
    price_which: 'کام بەرهەم؟ ناوەکەی بنووسە و نرخی ئێستای پێ دەڵێم.',
    stock_which: 'کام بەرهەم؟ ناوەکەی بنووسە و بۆت دەپشکنم بەردەستە یان نا.',
    materials_which: 'کام ماددە؟ ناوەکەی بنووسە — PLA، PETG، TPU — و ئەوەی هەمانە نیشانت دەدەم.',
    wallet_reply: 'باڵانسەکەت و هەموو پڕکردنەوە و دەرهێنانێک لە پەڕەی جزداندان.',
    wallet_open: 'کردنەوەی جزدان',
    studio_reply:
      'ستوودیۆی ليڤۆ سلایسەری ئێمەیە و لە وێبگەڕدا کاردەکات: فایلی STL یان 3MF باربکە، پرینتەرەکەت هەڵبژێرە، G-code وەربگرە. هەژماری Levonisت چوونەژوورەوەت بۆ دەکات.',
    studio_open: 'کردنەوەی ستوودیۆی ليڤۆ',
    account_reply:
      'لە پەڕەی چوونەژوورەوە دەتوانیت هەژمارێکی نوێ دروست بکەیت، بچیتە ژوورەوە، یان ئیمەیڵەکەت پشتڕاست بکەیتەوە. ئەگەر کۆدەکە نەگەیشت و هێشتا هەژمارت نییە، «دروستکردنی هەژمار» هەڵبژێرە، نەک «چوونەژوورەوە».',
    account_open: 'پەڕەی چوونەژوورەوە',
    account_profile: 'ڕێکخستنی هەژمار',
    cancel_order_reply:
      'هەڵوەشاندنەوە لەلایەن تیمی پشتگیرییەوە دەکرێت، تاکو سەرەتا دڵنیا بین داواکارییەکە نەنێردراوە. داواکارییەکەت لە پەڕەی داواکاریەکانم هەڵبژێرە، یان تیکێتێک بکەرەوە و بۆت دەکەین.',
    orders_open: 'کردنەوەی داواکاریەکانم',
    no_printers_yet: 'ئێستا هیچ پرینتەرێکمان لیست نەکراوە.',
    shipping_cost_reply:
      'شێوازەکانی گەیاندن کە لە کاتی پارەدان پێشکەش دەکرێن و کرێیان:\n{lines}\n\nئەمە کرێی بنەڕەتی هەر شێوازێکە؛ بڕی کۆتایی لە پەڕەی پارەدان بەپێی پارچە و بڕ و ناونیشانەکەت هەژمار دەکرێت.',
    payment_methods_reply:
      'شێوازەکانی پارەدان کە لە کاتی پارەدان پێشکەش دەکرێن:\n{lines}\n\nئەوەی پێشکەش دەکرێت بەپێی سەبەتە و هەژمارەکەت دەگۆڕێت، و پەڕەی پارەدان سەرچاوەی کۆتاییە.',
    offers_reply:
      'ئەگەر کۆدی داشکاندنت هەیە، لە خانەی کۆدی داشکاندن لە سەبەتە یان لە کاتی پارەدان بینووسە، و سێرڤەر پێش پارەدان پشتڕاستی دەکاتەوە. ئەگەر چاپکەرێکت لێمان کڕیوە، تا گەرەنتی بنەڕەتی چاپکەرەکە کارا بێت هەموو هەفتەیەک کۆپۆنی نوێ لە «کۆپۆنەکانم» دەگات، و دەتوانیت هەموویان لە یەک داواکاریدا بەکاربهێنیت. خاڵەکانت لە کاتی پارەدان لە بڕەکە کەم دەکرێنەوە، و هەر داشکاندنێکی بەرهەم لەسەر کارتی بەرهەمەکەدا دەردەکەوێت.',
    offers_reply_once:
      'ئەگەر کۆدی داشکاندنت هەیە، لە خانەی کۆدی داشکاندن لە سەبەتە یان لە کاتی پارەدان بینووسە، و سێرڤەر پێش پارەدان پشتڕاستی دەکاتەوە. خاڵەکانت لە کاتی پارەدان لە بڕەکە کەم دەکرێنەوە، و هەر داشکاندنێکی بەرهەم لەسەر کارتی بەرهەمەکەدا دەردەکەوێت.',
    contact_reply:
      'ناونیشانی کۆگای Levonis: {address}، و هەموو ڕۆژێک و لە هەموو کاتێکدا کراوەیە.\nژمارەی بەڕێوەبەرایەتی: {phone} — بۆ شوێنەکە لەسەر نەخشە، لە واتسئەپ نامە بۆ بەڕێوەبەرایەتی بنێرە و بۆت دەنێرن.\nبۆ بەدواداچوونی نووسراو بۆ داواکارییەک یان کێشەیەک، تیکێتێکی پشتگیری لە ماڵپەڕەکە بکەرەوە؛ هەموو وەڵامێک تێیدا دەپارێزرێت.',
    contact_whatsapp: 'نامە بۆ بەڕێوەبەرایەتی لە واتسئەپ',
    deposit_reply:
      'گەیاندنی پرینتەر بۆ ماڵەوە پێویستی بەوەیە {amount} بۆ هەر پرینتەرێک پێشوەختە لە جزدانەکەتەوە بدرێت، پێش ئەوەی داواکارییەکە تۆمار بکرێت. ئەم بڕە بەشێکە لە نرخی خودی داواکارییەکە، نەک کرێیەکی زیادە. وەرگرتن لە کۆگا پێویستی پێی نییە، هەروەها داواکاری بە قیست لە ڕێگەی Gini ـیشەوە.',
    deposit_none: 'پەڕەی پارەدان پیشانی دەدات ئایا داواکارییەکەت پێش گەیاندن پێویستی بە پارەی پێشەکی هەیە.',
    winter_deposit_reply: 'لە ماوەی فێستیڤاڵی زستاندا گەیاندنی پرینتەر بۆ ماڵەوە هیچ پارەیەکی پێشەکی لە جزدانەکەتەوە ناوێت. پەڕەی پارەدان سەرچاوەی بڕی کۆتایی دەمێنێتەوە.',
    winter_shipping_note: 'لە ماوەی فێستیڤاڵی زستاندا گەیاندنی ئاسایی بۆ ماڵەوە بێبەرامبەرە بۆ داواکاری {min} و زیاتر (نرخی بەرهەمەکان پێش گەیاندن). گەیاندنی VIP هەمیشە زیادەکەی خۆی لەسەر گەیاندنی ئاسایی دەدرێت.',
    winter_cod_note: 'لە ماوەی فێستیڤاڵی زستاندا هیچ کرێیەکی پارەدان لە کاتی گەیاندن زیاد ناکرێت.',
    product_condition_reply:
      'هەموو پرینتەرێکی نوێ کە دەیفرۆشین بە تەواوی نوێیە و لە کارتۆنی کۆمپانیاکەدا داخراوە — خۆت دەیکەیتەوە — وەشانی جیهانییە و تەنها لە بریکاری فەرمییەوەیە. پرینتەرە بەکارهاتووەکان بەشێکی جیایان هەیە، و دۆخ و گەرەنتی هەر یەکەیەک لە پەڕەکەیدا نووسراوە.',
    used_printers_open: 'پرینتەرە بەکارهاتووەکان',
    how_to_order_reply:
      'داواکاری لە خودی ماڵپەڕەکەوە دەکرێت، نەک لە چاتەکەدا — ئەوە گەرەنتی و بەدواداچوونی داواکارییەکە لەگەڵ خۆی دەهێنێت. بەرهەمەکە هەڵبژێرە، بیخەرە سەبەتەکەوە و پارەدان تەواو بکە. ئەگەر هێشتا هەژمارت نییە، «دروستکردنی هەژمار» هەڵبژێرە، نەک «چوونەژوورەوە».',
    printers_open: 'بینینی پرینتەرەکان',
    print_service_reply:
      'مۆدێلێکت هەیە دەتەوێت چاپ بکرێت — ئێکسسوارێک، پارچەیەکی یەدەگ، پەیکەرێک یان دیکۆرێک؟ داواکارییەکی چاپ لە کۆمەڵگەی ليڤۆ بڵاو بکەرەوە: فایلەکە باربکە یان بەستەرەکەی دابنێ، و ئەو بازرگانانەی دەتوانن چاپی بکەن پێشنیارت بۆ دەنێرن.',
    print_service_closed:
      'داواکارییەکانی چاپ لە کۆمەڵگەی ليڤۆ ئێستا بۆ چاککردنەوە داخراون. ئەگەر مۆدێلێکت هەیە دەتەوێت چاپ بکرێت، لەگەڵ تیمەکە قسە بکە و بۆت دەبینین.',
    requests_open: 'داواکارییەکانی چاپ',
    warranty_general_reply:
      'پرینتەری نوێ گەرەنتی 12 مانگی هەیە لە ڕێکەوتی گەیاندنەوە. ئەگەر پێش تەواوکردنی داواکاری درێژکردنەوە بکڕیت، کۆی گشتی دەبێتە 24 یان 36 مانگ. گەرەنتی پرینتەری بەکارهاتوو لە پەڕەکەیدا نووسراوە. داوای گەڕاندنەوە لە ماوەی 7 ڕۆژ لە گەیاندنەوە پێشکەش دەکرێت، بەپێی سیاسەتی گەڕاندنەوە. بچۆ ژوورەوە بۆ بینینی گەرەنتی ئامێرەکانت.',
    delivery_general_reply:
      'بۆ هەموو پارێزگاکان دەگەیەنین.\nداواکاریی بەردەست لە کۆگا هەمان ڕۆژ ئامادە دەکرێت، گەیەنەر کاتژمێر 7 وەری دەگرێت، و زۆرجار ڕۆژی دواتر دەگات (نزیکەی 18 کاتژمێر).\nداواکاریی پێشوەختە کاتی زیاتر دەخایەنێت؛ تیمەکە کاتەکەیت پێ دەڵێت.\nکاتەکان نزیکەیین (سیاسەتی بڵاوکراوە 2–3 ڕۆژی کارە). کرێی گەیاندن لە کاتی تەواوکردنی داواکاری دەردەکەوێت، و وەرگرتن لە کۆگا بەخۆڕاییە.\nبچۆ ژوورەوە بۆ بینینی کاتی گەیشتنی داواکارییەکەی خۆت.',
    pickup_map: 'شوێنی وەرگرتن لەسەر نەخشە',
    fee_free: 'بەخۆڕایی',
    c_price_estimate: ESTIMATE_STRINGS.support.chip.ckb,
    price_estimate_answer: ESTIMATE_STRINGS.support.answer.ckb,
    price_estimate_label: ESTIMATE_STRINGS.label.ckb,
  },
};

function tr(loc: Locale, key: string, vars: Record<string, string | number> = {}): string {
  let s = T[loc][key] ?? T.ar[key] ?? key;
  for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v));
  return s;
}

const ORDER_STATUS_LABELS: Record<Locale, Record<string, string>> = {
  ar: { pending: 'قيد الانتظار', confirmed: 'مؤكد', processing: 'قيد التجهيز', shipped: 'مع المندوب', delivered: 'تم التسليم', cancelled: 'ملغى' },
  en: { pending: 'Pending', confirmed: 'Confirmed', processing: 'Processing', shipped: 'Shipped', delivered: 'Delivered', cancelled: 'Cancelled' },
  ckb: { pending: 'چاوەڕوان', confirmed: 'پشتڕاستکراوە', processing: 'ئامادەکاری', shipped: 'نێردراوە', delivered: 'گەیەنراوە', cancelled: 'هەڵوەشاوە' },
};

function statusLabel(loc: Locale, status: string): string {
  return ORDER_STATUS_LABELS[loc][status] ?? status;
}

function fmtIqd(loc: Locale, n: number): string {
  const num = Math.round(n).toLocaleString('en-US');
  return loc === 'en' ? `${num} IQD` : `${num} د.ع`;
}

/**
 * «السعر: …» — or «السعر غير متوفر حالياً» alone for a catalog-only product (DECISIONS row 240): never a 0, and
 * never «السعر: السعر غير متوفر…» (the sentence already names the price).
 */
export function priceSubtitle(loc: Locale, price: number | null, from = false): string {
  if (price === null || !(price > 0)) return tr(loc, 'price_unavailable');
  // «يبدأ من» exactly where the card prints it (`display_from`: the SKUs genuinely differ).
  return `${tr(loc, 'f_price')}: ${from ? `${tr(loc, 'price_from')} ` : ''}${fmtIqd(loc, price)}`;
}

const AVAILABILITY_WORD: Record<AvailabilityState, string | null> = {
  available: 'avail_available',
  preorder: 'avail_preorder',
  unavailable: 'avail_unavailable',
  // The card draws nothing for an unknown state (a catalog-only product, a card not told its sale
  // types), and neither does the assistant: never «غير متوفر» by default.
  unknown: null,
};

/**
 * A STOREFRONT CARD → AN ASSISTANT CARD, and nothing priced on the way.
 *
 * `card` is what `resolveListingCards` / `resolveProductCards` built for the
 * storefront grid: the relational overlay, the LIVE OFFER (a percent or a
 * dollar sale, gated by tier), the viewer's own rung, the mystery-pool coarse
 * rule, and a bundle through its own builder. The assistant used to call
 * `publicWithDisplayPrice` without the offer or the pool, and choose-printer
 * read the base row's `price_iqd` — so live it quoted eSUN PLA+ at 27,000
 * beside a card saying 24,250, and the X2D at 2,118,750 beside 1,934,000.
 *
 * The figure is the card's own (`display_price_iqd`, else `price_iqd`, as
 * CardPrice prints it), with its «يبدأ من». The availability is the card's
 * own rule (`cardAvailability`, packages/catalog), read from
 * `direct_stock_available` and the sale types — never the base `stock`
 * counter, which on an option- or colour-tracked product is not the shelf and
 * made a product with stock on its options read «غير متوفر». A bundle states
 * its builder's verdict as BundleTile's chip reads it FOR THIS VIEWER
 * (`compositionAvailability`): a gated box this member is entitled to
 * («متاح لك», `member_exclusive`) is available — the public API's
 * anonymous-visitor mapping read it «غير متوفر» — and a locked or upcoming one
 * gets no word (the members-only line, the countdown). A locked one has no
 * price at all.
 */
export function assistantCardFrom(loc: Locale, card: Record<string, unknown>, row: Record<string, unknown>, title: string): AssistantCard {
  const composition = String(row.composition ?? '') !== '';
  const locked = card.locked === true;
  const unpriced = card.price_status === 'unpriced';
  const promo = promotionOnCard(card);
  const figure = promo?.after_iqd ?? card.display_price_iqd ?? card.price_iqd;
  const price = !locked && !unpriced && typeof figure === 'number' && figure > 0 ? figure : null;
  const from = price !== null && card.display_from === true;
  // «سعر تقديري» (docs/SMART_PRICING.md §5.3): the card the grid labels is labelled here too — never an
  // estimate quoted as a confirmed price. The figure is the card's own, unchanged.
  const estimate = price !== null && card.price_estimate === true;
  const availability: AvailabilityState = composition
    ? compositionAvailability(card.availability_state)
    : cardAvailability(card).state;
  const word = AVAILABILITY_WORD[availability];
  const images = Array.isArray(card.images) ? card.images : [];
  const image = typeof card.image === 'string' && card.image ? card.image : typeof images[0] === 'string' && images[0] ? images[0] : undefined;
  const slug = String(card.product_slug ?? card.slug ?? row.slug ?? '');
  return {
    title,
    subtitle: locked
      ? tr(loc, 'price_members_only')
      : estimate
        ? `${priceSubtitle(loc, price, from)} · ${tr(loc, 'price_estimate_label')}`
        : promo
          ? `${priceSubtitle(loc, price, from)} · ${loc === 'ar' ? 'كوبون تلقائي' : loc === 'ckb' ? 'کۆپۆنی خۆکار' : 'Auto coupon'} ${promo.code} (−${fmtIqd(loc, promo.discount_iqd)})`
          : priceSubtitle(loc, price, from),
    price_status: unpriced ? 'unpriced' : 'priced',
    image,
    badge: word ? tr(loc, word) : undefined,
    link: { label: tr(loc, 'open_product'), to: composition ? `/bundles/${slug}` : `/product/${slug}` },
    price_iqd: price,
    price_from: from,
    availability,
    // The listing card's boolean label, copied only when true (§5.3): no figure, no source.
    ...(estimate ? { price_estimate: true as const } : {}),
  };
}

function fmtDate(iso: unknown): string {
  const s = typeof iso === 'string' ? iso : '';
  const ms = Date.parse(s);
  if (!Number.isFinite(ms)) return '—';
  return new Date(ms).toISOString().slice(0, 10);
}

function resolveLocale(c: Context<AppContext>, requested: unknown): Locale {
  if (requested === 'ar' || requested === 'en' || requested === 'ckb') return requested;
  const u = c.get('user');
  if (u?.locale === 'ar') return 'ar';
  if (u?.locale === 'ku') return 'ckb';
  if (u?.locale === 'en') return 'en';
  return 'ar';
}

// ----------------------------------------------------------- reply building

interface AssistantLink {
  label: string;
  to: string;
  /**
   * ANOTHER ORIGIN, so the client opens it rather than routing to it.
   *
   * LEVO Studio is studio.levonis-iq.com. `navigate('https://…')` in a SPA
   * produces a route that does not exist and a blank screen, which is how a
   * working answer turns into a bug report.
   */
  external?: boolean;
}
interface AssistantChoice {
  label: string;
  intent: Intent;
  params?: Record<string, unknown>;
}
interface AssistantCard {
  title: string;
  subtitle?: string;
  /** DECISIONS row 240: 'unpriced' — the subtitle carries «السعر غير متوفر حالياً», never a number. */
  price_status?: 'priced' | 'unpriced';
  image?: string;
  badge?: string;
  fields?: Array<{ label: string; value: string }>;
  link?: AssistantLink;
  /**
   * A PRODUCT card's figures as the storefront card states them (`assistantCardFrom`): the price it
   * prints (null when it prints none), its «يبدأ من», and its availability line's state. Read off the
   * card the listing builds, never computed here.
   */
  price_iqd?: number | null;
  price_from?: boolean;
  availability?: AvailabilityState;
  /** «سعر تقديري» (docs/SMART_PRICING.md §5.3): the listing card's label, present only when true. */
  price_estimate?: true;
  /** The product this card is, so the conversation context can name what it showed. */
  product_id?: string;
}
/**
 * THE COMPACT COMPARISON — «بشكل أصغر لا يحدث هوسة في المحادثة».
 *
 * A chat bubble cannot hold the comparison page, and two stacked cards make a
 * reader scroll up and down to put two numbers beside each other — which is
 * the one thing a comparison exists to do. So it is a real table, bounded to
 * the few rows that actually decide the question, with the full page one tap
 * away in `links`.
 *
 * `winners` is per row and may be empty: a tie is a tie, and a table that
 * marks a winner on every row invents a verdict the engine did not reach.
 */
interface AssistantTable {
  /** One per product, in the order the comparison was asked for. */
  columns: string[];
  rows: Array<{ label: string; values: string[]; winners: number[] }>;
}
interface AssistantReply {
  intent: string;
  text: string;
  cards?: AssistantCard[];
  choices?: AssistantChoice[];
  links?: AssistantLink[];
  table?: AssistantTable;
  auth_required?: boolean;
  handoff?: boolean;
  /** Present only on a reply Claude wrote (DECISIONS row 348); the chat labels it. Rule replies carry no new field. */
  mode?: 'ai';
  /**
   * THE ASSISTANT REMEMBERS THAT IT ASKED A QUESTION.
   *
   * This is the fix for the exact exchange in the owner's screenshot. The
   * assistant said «أي منتج تريد تقارنه؟ اكتب اسم الطابعة», the customer
   * typed «A1 combo», and the reply was «لم أفهم طلبك تمامًا» — because the
   * next request carried nothing but that text and the route had no idea a
   * comparison was in mid-air. It asked a question and forgot it had.
   *
   * The reply now names what it is waiting for; the client hands it back with
   * the next message; the route fills the slot. That is the whole mechanism,
   * and it is deliberately the smallest one that works:
   *
   *   · ONE turn of memory, not a transcript. Nothing accumulates, nothing is
   *     stored server-side, and a stale tab cannot resurrect a conversation
   *     from last week.
   *   · A NEW INTENT ALWAYS WINS. Somebody who answers «وين طلبي» to "which
   *     printer?" has changed the subject, and a bot that holds them to the
   *     old question is the kind that gets sworn at.
   *   · IT CARRIES NO AUTHORITY. `slot` fills one query string. Every handler
   *     still validates its own input and every account answer is still
   *     ownership-checked against the session — a client that invents an
   *     `expects` gains nothing it could not have asked for directly.
   */
  expects?: { intent: Intent; slot: 'q' | 'ids'; params?: Record<string, string> };
  /** The printer-problem triage's curated steps (worker/lib/assist/triage/symptoms.ts). */
  steps?: AssistReply['steps'];
  /** «تحدث مع الفريق»: what the ticket form opens with — visible and editable. */
  ticket_draft?: TicketDraft;
  /**
   * THE CONVERSATION'S CONTEXT (worker/lib/assist/context.ts), handed back by
   * the client with the next message. Closed-set values only; it grants nothing.
   */
  context?: AssistContext;
}

const MENU_ITEMS: Array<{ intent: Intent; labelKey: string }> = [
  { intent: 'order_status', labelKey: 'c_order_status' },
  { intent: 'delivery_estimate', labelKey: 'c_delivery' },
  { intent: 'my_devices', labelKey: 'c_devices' },
  { intent: 'warranty_status', labelKey: 'c_warranty' },
  { intent: 'points_balance', labelKey: 'c_points' },
  { intent: 'membership_status', labelKey: 'c_membership' },
  { intent: 'return_help', labelKey: 'c_returns' },
  { intent: 'password_help', labelKey: 'c_password' },
  { intent: 'product_search', labelKey: 'c_search' },
  // The sentence in the owner's screenshot, promoted to the opening menu:
  // «ساعدني باختيار طابعه» is what somebody who has never bought a printer
  // actually wants, and it was not on offer anywhere.
  { intent: 'choose_printer', labelKey: 'c_choose_printer' },
  { intent: 'compare_products', labelKey: 'c_compare' },
  { intent: 'power_usage', labelKey: 'c_power' },
  { intent: 'policy_question', labelKey: 'c_policies' },
  { intent: 'printer_problem', labelKey: 'c_printer_problem' },
  { intent: 'open_ticket', labelKey: 'c_ticket' },
  { intent: 'human_handoff', labelKey: 'c_human' },
];

/**
 * EVERY intent that can be offered as a chip, including the ones that are not
 * on the opening menu.
 *
 * The two lists are different on purpose. `MENU_ITEMS` is what somebody sees
 * when they have said nothing yet, and twenty-nine chips is not a menu, it is
 * a wall. This map is what a SHORTLIST is rendered from — «waranty check»
 * offering one chip reading «حالة الضمان» — and a shortlist may name anything
 * the scorer knows about. Without it, `menuChoices(loc, ['choose_printer'])`
 * filtered an array that had no such row and silently returned NOTHING, which
 * is a clarifying question with no answers on it.
 */
const CHOICE_LABELS: Record<Intent, string> = {
  order_status: 'c_order_status',
  delivery_estimate: 'c_delivery',
  my_devices: 'c_devices',
  warranty_status: 'c_warranty',
  points_balance: 'c_points',
  membership_status: 'c_membership',
  return_help: 'c_returns',
  password_help: 'c_password',
  product_search: 'c_search',
  compare_products: 'c_compare',
  power_usage: 'c_power',
  policy_question: 'c_policies',
  printer_problem: 'c_printer_problem',
  open_ticket: 'c_ticket',
  human_handoff: 'c_human',
  greeting: 'c_greeting',
  thanks: 'c_greeting',
  bot_identity: 'c_human',
  choose_printer: 'c_choose_printer',
  price_question: 'c_price',
  stock_question: 'c_stock',
  materials_help: 'c_materials',
  shipping_cost: 'c_shipping_cost',
  payment_methods: 'c_payment',
  offers_help: 'c_offers',
  wallet_help: 'c_wallet',
  studio_help: 'c_studio',
  account_help: 'c_account',
  cancel_order: 'c_cancel_order',
  contact_info: 'c_contact',
  price_estimate: 'c_price_estimate',
  product_condition: 'c_condition',
  how_to_order: 'c_how_to_order',
  print_service: 'c_print_service',
  delivery_deposit: 'c_deposit',
};

/**
 * `only` given → those intents, in the order asked for, whatever they are.
 * `only` omitted → the opening menu.
 *
 * A greeting and a thank-you are never offered as chips: neither is a thing
 * somebody wants to TAP, and both would push a real topic off a phone screen.
 */
const UNCHIPPABLE = new Set<Intent>(['greeting', 'thanks']);

function menuChoices(loc: Locale, only?: Intent[]): AssistantChoice[] {
  if (!only) return MENU_ITEMS.map((m) => ({ label: tr(loc, m.labelKey), intent: m.intent }));
  const seen = new Set<Intent>();
  const out: AssistantChoice[] = [];
  for (const intent of only) {
    if (UNCHIPPABLE.has(intent) || seen.has(intent)) continue;
    seen.add(intent);
    out.push({ label: tr(loc, CHOICE_LABELS[intent]), intent });
  }
  return out;
}

function signInReply(intent: string, loc: Locale): AssistantReply {
  return {
    intent,
    text: tr(loc, 'sign_in_needed'),
    auth_required: true,
    links: [{ label: tr(loc, 'sign_in'), to: '/auth' }],
  };
}

// ------------------------------------------------------------ data helpers

interface OrderLite extends Record<string, unknown> {
  id: string;
  status: string;
  total_iqd: number;
  created_at: string;
  delivered_at: string | null;
  fulfillment_service: string;
  priority_due_at: string | null;
  delivery_tracking_no: string;
  delivery_status_text: string;
}

const ORDER_SUPPORT_COLUMNS =
  'id, status, total_iqd, created_at, delivered_at, fulfillment_service, priority_due_at, delivery_tracking_no, delivery_status_text';

async function ownOrders(db: D1Database, userId: string, limit = 5): Promise<OrderLite[]> {
  const { results } = await db
    .prepare(`SELECT ${ORDER_SUPPORT_COLUMNS} FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`)
    .bind(userId, limit)
    .all<OrderLite>();
  return results;
}

/** Ownership-filtered single-order lookup: WHERE id AND user_id — a foreign
 *  or unknown id is indistinguishable (same not-found answer). */
async function ownOrder(db: D1Database, userId: string, orderId: string): Promise<OrderLite | null> {
  const row = await db
    .prepare(`SELECT ${ORDER_SUPPORT_COLUMNS} FROM orders WHERE id = ? AND user_id = ?`)
    .bind(orderId, userId)
    .first<OrderLite>();
  return row ?? null;
}

function orderChoices(orders: OrderLite[], loc: Locale, intent: Intent): AssistantChoice[] {
  return orders.map((o) => ({
    label: `${o.id} · ${statusLabel(loc, o.status)} · ${fmtDate(o.created_at)}`,
    intent,
    params: { order_id: o.id },
  }));
}

async function orderPickReply(db: D1Database, userId: string, loc: Locale, intent: Intent, textKey: string): Promise<AssistantReply> {
  const orders = await ownOrders(db, userId);
  if (orders.length === 0) {
    return { intent, text: tr(loc, 'orders_none'), links: [{ label: tr(loc, 'orders_link'), to: '/orders' }] };
  }
  return {
    intent,
    text: tr(loc, textKey),
    choices: orderChoices(orders, loc, intent),
    links: [{ label: tr(loc, 'orders_link'), to: '/orders' }],
  };
}

function pickName(loc: Locale, d: { p_name: string | null; p_name_ar: string | null; p_name_ku: string | null; name_snapshot: string | null }): string {
  const ar = d.p_name_ar || '';
  const en = d.p_name || '';
  const ckb = d.p_name_ku || '';
  const fallback = d.name_snapshot || en || ar || ckb || '—';
  if (loc === 'en') return en || fallback;
  if (loc === 'ckb') return ckb || ar || fallback;
  return ar || fallback;
}

function deviceCard(d: DeviceLite, loc: Locale): AssistantCard {
  const cov = unitCoverage(d);
  // Covered by the used-sale period once the original warranty is over: its end is the date to say.
  const until = cov.via === 'used_sale' ? unitIdentity(d.policy_version).used_sale?.end_at ?? d.warranty_end_at : d.warranty_end_at;
  let w: string;
  if (cov.state === 'active') w = tr(loc, 'w_active', { days: cov.remaining_days ?? 0, date: fmtDate(until) });
  else if (cov.state === 'expired') w = tr(loc, 'w_expired', { date: fmtDate(d.warranty_end_at) });
  else if (cov.state === 'not_delivered') w = tr(loc, 'w_not_delivered');
  else w = tr(loc, 'w_needs_config');
  const fields: Array<{ label: string; value: string }> = [{ label: tr(loc, 'f_warranty'), value: w }];
  if (d.delivered_at) fields.unshift({ label: tr(loc, 'f_delivered'), value: fmtDate(d.delivered_at) });
  return {
    title: pickName(loc, d),
    subtitle: d.serial_raw ? `${tr(loc, 'f_serial')}: ${maskSerial(d.serial_raw)}` : undefined,
    fields,
    link: { label: tr(loc, 'warranty_link'), to: '/warranty' },
  };
}

// ------------------------------------------------------------------ handlers

async function handleOrderStatus(c: Context<AppContext>, user: SessionUser, params: Record<string, unknown>, loc: Locale): Promise<AssistantReply> {
  const db = c.env.DB;
  const orderId = str(params.order_id, 'order_id', { max: 40, required: false }).toUpperCase();
  if (!orderId) return orderPickReply(db, user.id, loc, 'order_status', 'orders_pick');
  const order = await ownOrder(db, user.id, orderId);
  if (!order) {
    const pick = await orderPickReply(db, user.id, loc, 'order_status', 'orders_pick');
    return { ...pick, text: tr(loc, 'order_not_found') };
  }
  const text =
    order.status === 'delivered' && order.delivered_at
      ? tr(loc, 'order_delivered_line', { id: order.id, date: fmtDate(order.delivered_at) })
      : tr(loc, 'order_status_line', { id: order.id, status: statusLabel(loc, order.status), date: fmtDate(order.created_at) });
  const fields = [
    { label: tr(loc, 'f_total'), value: fmtIqd(loc, order.total_iqd) },
    { label: tr(loc, 'f_date'), value: fmtDate(order.created_at) },
  ];
  if (order.delivered_at) fields.push({ label: tr(loc, 'f_delivered'), value: fmtDate(order.delivered_at) });
  if (order.delivery_status_text) fields.push({ label: tr(loc, 'f_delivery_status'), value: order.delivery_status_text });
  if (order.delivery_tracking_no) fields.push({ label: tr(loc, 'f_tracking'), value: order.delivery_tracking_no });
  if (order.fulfillment_service === 'pro_priority_12h' && order.priority_due_at) {
    fields.push({ label: tr(loc, 'f_priority_due'), value: fmtDate(order.priority_due_at) });
  }
  return {
    intent: 'order_status',
    text,
    cards: [{ title: order.id, badge: statusLabel(loc, order.status), fields, link: { label: tr(loc, 'orders_link'), to: '/orders' } }],
  };
}

async function handleDeliveryEstimate(c: Context<AppContext>, user: SessionUser, params: Record<string, unknown>, loc: Locale): Promise<AssistantReply> {
  const db = c.env.DB;
  const orderId = str(params.order_id, 'order_id', { max: 40, required: false }).toUpperCase();
  if (!orderId) return orderPickReply(db, user.id, loc, 'delivery_estimate', 'orders_pick');
  const order = await ownOrder(db, user.id, orderId);
  if (!order) {
    const pick = await orderPickReply(db, user.id, loc, 'delivery_estimate', 'orders_pick');
    return { ...pick, text: tr(loc, 'order_not_found') };
  }

  if (order.status === 'pending') return { intent: 'delivery_estimate', text: tr(loc, 'est_pending', { id: order.id }) };
  if (order.status === 'cancelled') return { intent: 'delivery_estimate', text: tr(loc, 'est_cancelled', { id: order.id }) };
  if (order.status === 'delivered') {
    return { intent: 'delivery_estimate', text: tr(loc, 'order_delivered_line', { id: order.id, date: fmtDate(order.delivered_at ?? order.created_at) }) };
  }

  // A PRO priority verdict is frozen on the order at checkout. Report that
  // stored service and its stored deadline before considering generic product
  // heuristics; the assistant never re-derives eligibility from a tier label.
  const status = statusLabel(loc, order.status);
  if (order.fulfillment_service === 'pro_priority_12h' && order.priority_due_at) {
    const fields = [{ label: tr(loc, 'f_priority_due'), value: fmtDate(order.priority_due_at) }];
    if (order.delivery_status_text) fields.push({ label: tr(loc, 'f_delivery_status'), value: order.delivery_status_text });
    if (order.delivery_tracking_no) fields.push({ label: tr(loc, 'f_tracking'), value: order.delivery_tracking_no });
    return {
      intent: 'delivery_estimate',
      text: tr(loc, 'est_priority', { id: order.id, status, due: fmtDate(order.priority_due_at) }),
      cards: [{ title: order.id, badge: status, fields, link: { label: tr(loc, 'orders_link'), to: '/orders' } }],
    };
  }

  // Qualification for the documented 12–48h printer window: the order holds a
  // printer-class item shipping DIRECT (not a preorder). No date is invented.
  const { results: items } = await db
    .prepare(
      `SELECT oi.shipping_method_id, p.ops_policy
         FROM order_items oi LEFT JOIN products p ON p.id = oi.product_id
        WHERE oi.order_id = ?`
    )
    .bind(order.id)
    .all<{ shipping_method_id: string; ops_policy: string | null }>();

  let printerDirect = false;
  let hasPreorder = false;
  for (const it of items) {
    const ship = it.shipping_method_id || '';
    const isPreorder = ship.startsWith('preorder');
    if (isPreorder) hasPreorder = true;
    const sizeClass = safeParse<Record<string, unknown>>(it.ops_policy, {}).size_class;
    const isPrinter = sizeClass === 'printer_small' || sizeClass === 'printer_large';
    if (isPrinter && !isPreorder) printerDirect = true;
  }

  let text = printerDirect
    ? tr(loc, 'est_printer', { id: order.id, status })
    : tr(loc, 'est_generic', { id: order.id, status });
  if (hasPreorder) text += ` ${tr(loc, 'est_preorder_note')}`;
  return { intent: 'delivery_estimate', text };
}

async function handleDevices(c: Context<AppContext>, user: SessionUser, loc: Locale, intent: 'my_devices' | 'warranty_status'): Promise<AssistantReply> {
  const devices = await ownDevices(c.env.DB, user.id);
  if (devices.length === 0) {
    return { intent, text: tr(loc, 'devices_none'), links: [{ label: tr(loc, 'warranty_link'), to: '/warranty' }] };
  }
  return {
    intent,
    text: tr(loc, intent === 'my_devices' ? 'devices_intro' : 'warranty_intro'),
    cards: devices.map((d) => deviceCard(d, loc)),
    links: [{ label: tr(loc, 'warranty_link'), to: '/warranty' }],
  };
}

async function handlePoints(c: Context<AppContext>, user: SessionUser, loc: Locale): Promise<AssistantReply> {
  const balances = await getBalances(c.env.DB, user.id);
  return {
    intent: 'points_balance',
    text: tr(loc, 'points_line', { points: balances.points.toLocaleString('en-US') }),
    links: [{ label: tr(loc, 'points_link'), to: '/points' }],
  };
}

async function handleMembership(c: Context<AppContext>, user: SessionUser, loc: Locale): Promise<AssistantReply> {
  const status = await getTierStatus(c.env.DB, user.id);
  const parts: string[] = [];
  if (status.active && status.tier !== 'free') {
    parts.push(tr(loc, 'member_active', { tier: status.tier.toUpperCase(), date: fmtDate(status.expires_at) }));
  }
  if (status.pending_launch) {
    parts.push(tr(loc, 'member_pending_launch', { tier: status.pending_launch.tier.toUpperCase() }));
  }
  if (parts.length === 0) parts.push(tr(loc, 'member_none'));
  return {
    intent: 'membership_status',
    text: parts.join(' '),
    links: [{ label: tr(loc, 'member_link'), to: '/subscription' }],
  };
}

function handleReturnHelp(loc: Locale, signedIn: boolean): AssistantReply {
  const links: AssistantLink[] = signedIn ? [{ label: tr(loc, 'orders_link'), to: '/orders' }] : [{ label: tr(loc, 'sign_in'), to: '/auth' }];
  return { intent: 'return_help', text: tr(loc, 'returns_help'), links };
}

function handlePasswordHelp(loc: Locale, signedIn: boolean): AssistantReply {
  return signedIn
    ? { intent: 'password_help', text: tr(loc, 'password_signed_in'), links: [{ label: tr(loc, 'settings_link'), to: '/settings' }] }
    : { intent: 'password_help', text: tr(loc, 'password_anon'), links: [{ label: tr(loc, 'sign_in'), to: '/auth' }] };
}

/**
 * A STOREFRONT CARD → AN ASSISTANT CARD, titled in the customer's language.
 * The one mapper every product answer uses, handed to the orchestrator too.
 */
function assistantProductCard(
  loc: Locale,
  card: Record<string, unknown>,
  row: Record<string, unknown>,
  matched?: MatchedSelection
): AssistantCard {
  const title = pickName(loc, {
    p_name: String(row.name ?? card.name ?? ''),
    p_name_ar: String(row.name_ar ?? card.name_ar ?? ''),
    p_name_ku: String(row.name_ku ?? card.name_ku ?? ''),
    name_snapshot: null,
  });
  const id = String(row.id ?? card.id ?? '');
  const result = assistantCardFrom(loc, card, row, title);
  const key = matched && skuComboKey(matched);
  if (key && result.link?.to.startsWith('/product/')) result.link.to += '?v=' + encodeURIComponent(key);
  // Model kits often share one parent card. Show only public option names
  // and keep the list focused on the selected model for an exact code.
  const selected = matched?.option_value_ids;
  const printedCode = /\b[a-z]{2,6}[- ]?\d{3,8}[a-z]?(?:\s*[-_/]\s*\d{1,2})?\b/i;
  const names = selectionNamesFrom(card.options ?? row.options)
    .filter((option) => !selected?.length || selected.includes(option.id))
    .map((option) => option.names.find((name) => printedCode.test(name)) ?? (selected?.length ? option.names[0] : ''))
    .filter(Boolean);
  if (names.length) {
    // Large kits have many models under one parent. Show their short codes
    // together so someone can ask for any of them in the next message.
    const compact = names.length > 3 && !selected?.length;
    const labels = [...new Set(names.map((name) => compact ? name.match(printedCode)?.[0] ?? name : name))];
    const limit = compact ? 24 : 6;
    const value = labels.slice(0, limit).map((name) => name.slice(0, 70)).join(' · ');
    result.fields = [{ label: assistText(loc, 'catalog_options'), value: value + (labels.length > limit ? ' …' : '') }];
  }
  return { ...result, ...(id ? { product_id: id } : {}) };
}

const CARD_RENDERER: CardRenderer = { card: assistantProductCard };

/** Keep the selection for a follow-up on a single product. Never store a price.
 * The next turn checks these option ids against the live product again. */
function rememberVariant(context: AssistContext, cards?: AssistantCard[]) {
  const href = cards?.length === 1 ? cards[0].link?.to : undefined;
  const variant = href?.startsWith('/product/') ? new URLSearchParams(href.split('?')[1]).get('v') : null;
  if (variant && variant.length <= 400) context.shownVariant = variant;
  else delete context.shownVariant;
}

/**
 * PRODUCT SEARCH IS THE SEARCH BOX'S OWN SEARCH.
 *
 * This was one `LIKE '%<the whole sentence>%'` over the names, so «بحث عن
 * منتج صيانه خلل بالنوزل» searched for the whole sentence and found nothing,
 * and a typed code never reached the identifier lane. It now asks the
 * storefront's search (`catalog.search` → `listCatalogProducts`): the token
 * index in every language, exact sizes, exact codes, the visibility rule, and
 * the cards the grid draws for this viewer — so the assistant and the search
 * box give the same answer, at the same price. The question words come out
 * first. The index's own LIKE fallback still answers when the index is not
 * built yet.
 */
async function handleProductSearch(
  c: Context<AppContext>,
  params: Record<string, unknown>,
  freeText: string,
  loc: Locale,
  opts: { strong?: boolean } = {}
): Promise<AssistantReply> {
  const given = str(params.q, 'q', { max: 100, required: false });
  const q = (given || (opts.strong ? stripForLookup(freeText) : stripQuestionWords(freeText, 'product_search'))).slice(0, 99);
  if (q.length < 2) return { intent: 'product_search', text: tr(loc, 'search_empty') };
  const viewer = viewerFor(c.env.DB, c.get('user')?.id ?? null, loc);
  const found = await callTool('catalog.search', c.env.DB, viewer, { text: q, limit: 5, ...(opts.strong ? { strong: true } : {}) });
  const items = found.ok ? found.data.items : [];
  // Every row the builders left out (a composition that is not sellable): the honest «no match».
  if (items.length === 0) return { intent: 'product_search', text: tr(loc, 'search_none') };
  return { intent: 'product_search', text: tr(loc, 'search_intro'), cards: items.map((i) => assistantProductCard(loc, i.card, i.row, i.matched)) };
}

/**
 * «قارن» — THE COMPACT COMPARISON, AND ONE TAP TO THE FULL ONE.
 *
 * DETERMINISTIC, like everything else on this route: the products are found by
 * id or by a LIKE over their names, and every judgement about which value beats
 * which comes from `compareProducts` — the SAME engine the /compare page runs.
 * Nothing here scores a specification itself. A second opinion about which
 * printer is faster, living in the support assistant, would start agreeing with
 * the page and end contradicting it in front of a customer.
 *
 * AND IT NEVER GUESSES WHICH MACHINES WERE MEANT. One name matching three
 * printers returns three choices; one printer named and no second returns the
 * candidates for the second slot. That is this file's own rule — an ambiguous
 * match is answered with choices, never with a pick — and it matters more here
 * than anywhere else on the route, because guessing the second machine produces
 * a confident verdict about a comparison the customer never asked for.
 */

/** Five scored rows plus price. More than this is the page, not a chat reply. */
const COMPARE_SCORED_ROWS = 5;

/** What the assistant will place: two machines, side by side. The page takes
 *  four; a chat bubble on a phone does not. */
const COMPARE_ASSISTANT_SLOTS = 2;

function compareIdsParam(params: Record<string, unknown>): string[] {
  const raw = str(params.ids, 'ids', { max: 130, required: false });
  const out: string[] = [];
  for (const piece of raw.split(',')) {
    const id = piece.trim();
    if (!id || id.length > 60 || out.includes(id)) continue;
    out.push(id);
  }
  return out.slice(0, COMPARE_ASSISTANT_SLOTS);
}

/**
 * The words that ROUTED the sentence here are not part of the product name:
 * «قارن الطابعة بامبو» must search for «الطابعة بامبو», not for the whole
 * sentence, which matches nothing and answers "no such product" about a
 * product the shop sells.
 */
function stripCompareWords(text: string): string {
  return stripQuestionWords(text, 'compare_products');
}

const compareName = (p: Placed, loc: Locale): string => cardOf(p).name[loc];

/** Active products whose sheet the comparison can actually draw. A candidate
 *  with no specs is a tap that ends in a refusal. */
async function findComparable(db: D1Database, q: string, tax: ReturnType<typeof taxonomy>, limit: number): Promise<Placed[]> {
  const like = likePattern(q);
  if (!like) return [];
  const L = await listing(db);
  const { results } = await db.prepare(
    `SELECT ${COMPARE_PRODUCT_COLUMNS}, ${L.sellableFlag('products')} AS sellable_now FROM products
      WHERE ${L.visible('products')} AND spec_fields <> '{}' AND spec_fields <> ''
        AND (${sqlLikeClause(['name', 'name_ar', 'name_ku'], '?1')})
      ORDER BY is_featured DESC, created_at DESC
      LIMIT ${limit}`
  )
    .bind(like)
    .all<CompareProductRow>();
  return (results ?? []).map((row) => place(row, tax)).filter((p) => hasAnySpec(p.specs));
}

/**
 * «كم تستهلك الطابعة من كهرباء … وكم أحتاج UPS» — ANSWERED FROM THE SAME
 * ARITHMETIC THE COMPARISON PAGE USES, and from nothing else.
 *
 * `powerOf` is `compare.ts`'s own export, which calls
 * worker/lib/powerAdvice.ts. There is no second formula here and there is no
 * call of any kind out of this process: the module is pure, every sentence it
 * returns is a literal, and the translation engine is never involved — «ممنوع
 * استخدام AI أو Gemini أو OpenAI أو أي API توليدي للترجمة».
 *
 * WHAT IT REFUSES TO DO. When no wattage was ever entered, `advice.known` is
 * false and this says so in the customer's own language rather than assembling
 * a paragraph out of «غير مذكور». A confident «1 kVA يكفيك» derived from an
 * empty form is the exact defect powerAdvice.ts's header is written about, and
 * an assistant is the surface where a customer is most likely to act on it
 * without checking.
 */
async function handlePowerUsage(
  c: Context<AppContext>,
  params: Record<string, unknown>,
  freeText: string,
  loc: Locale
): Promise<AssistantReply> {
  const db = c.env.DB;
  const tax = taxonomy(await loadCatalogs(db));
  const ids = compareIdsParam(params);

  let target: Placed | null = null;
  if (ids.length) {
    const row = await db
      .prepare(`SELECT ${COMPARE_PRODUCT_COLUMNS} FROM products WHERE id = ? AND ${(await listing(db)).visible('products')}`)
      .bind(ids[0])
      .first<CompareProductRow>();
    if (row) target = place(row, tax);
  }

  if (!target) {
    const q = str(params.q, 'q', { max: 100, required: false }) || stripPowerWords(freeText);
    // Waiting for a printer name, and saying so — the same mechanism the
    // comparison uses, for the same question asked a different way.
    if (q.length < 2) {
      return { intent: 'power_usage', text: tr(loc, 'power_need_product'), expects: { intent: 'power_usage', slot: 'q' } };
    }
    const matches = await findComparable(db, q, tax, 6);
    if (matches.length === 0) {
      return { intent: 'power_usage', text: tr(loc, 'power_none'), expects: { intent: 'power_usage', slot: 'q' } };
    }
    // ONE MACHINE NAMED OR NONE. The same rule the comparison follows: an
    // ambiguous match becomes choices, never a guess — and a guess here is a
    // UPS recommendation for a printer the customer did not ask about.
    if (matches.length > 1) {
      return {
        intent: 'power_usage',
        text: tr(loc, 'power_pick'),
        choices: matches.map((m) => ({
          label: compareName(m, loc),
          intent: 'power_usage' as const,
          params: { ids: m.row.id },
        })),
        // «أي واحدة تقصد؟» IS A QUESTION, so it has to be remembered like
        // one. Chips alone were an answer only for somebody who taps; a
        // customer who TYPES «P1S» had it read as a fresh cold message,
        // because a reply without `expects` clears the client's memory
        // (src/pages/Support.tsx). Next turn `ids` is empty again and
        // `params.q` fills the name in, so no handler change is needed here.
        expects: { intent: 'power_usage', slot: 'q' },
      };
    }
    target = matches[0];
  }

  const advice = powerOf(target);
  if (!advice.known || advice.points.length === 0) {
    return { intent: 'power_usage', text: tr(loc, 'power_unknown') };
  }

  return {
    intent: 'power_usage',
    // The points IN ORDER and joined with newlines — the server already shaped
    // them as ordered sentences, each carrying its own caveat, so nothing is
    // reordered, summarised or pulled out as a bare figure here.
    text: advice.points.map((pt) => pt.text[loc] || pt.text.ar).join('\n'),
    links: [
      {
        label: tr(loc, 'compare_open'),
        to: `/compare?ids=${encodeURIComponent(target.row.id)}`,
      },
    ],
  };
}

/** The same shape as `stripCompareWords`, for the same reason: «كم تستهلك
 *  الطابعة بامبو» must search for «الطابعة بامبو» and not for the question. */
function stripPowerWords(text: string): string {
  return stripQuestionWords(text, 'power_usage');
}

async function handleCompareProducts(
  c: Context<AppContext>,
  params: Record<string, unknown>,
  freeText: string,
  loc: Locale
): Promise<AssistantReply> {
  const db = c.env.DB;
  const tax = taxonomy(await loadCatalogs(db));
  const ids = compareIdsParam(params);

  let placed: Placed[] = [];
  if (ids.length) {
    const L = await listing(db);
    const { results } = await db.prepare(
      `SELECT ${COMPARE_PRODUCT_COLUMNS}, ${L.sellableFlag('products')} AS sellable_now FROM products
        WHERE id IN (${ids.map(() => '?').join(',')}) AND ${L.visible('products')}`
    )
      .bind(...ids)
      .all<CompareProductRow>();
    const byId = new Map((results ?? []).map((r) => [String(r.id), r]));
    // Request order, not database order: the customer put one machine first.
    placed = ids
      .map((id) => byId.get(id))
      .filter((r): r is CompareProductRow => !!r)
      .map((r) => place(r, tax))
      .filter((p) => hasAnySpec(p.specs));
  }

  // Nothing identified yet — read the first machine out of what they typed.
  if (placed.length === 0) {
    const q = str(params.q, 'q', { max: 100, required: false }) || stripCompareWords(freeText);
    /**
     * «أي منتج تريد تقارنه؟ اكتب اسم الطابعة» — AND THE ASSISTANT REMEMBERS
     * THAT IT ASKED.
     *
     * This exact question, followed by «A1 combo», followed by «لم أفهم طلبك
     * تمامًا», is the owner's screenshot. The question was always right; what
     * was missing was `expects`, which tells the client to hand the answer
     * back as the `q` this handler is standing here waiting for.
     */
    if (q.length < 2) {
      return { intent: 'compare_products', text: tr(loc, 'compare_need_first'), expects: { intent: 'compare_products', slot: 'q' } };
    }
    const matches = await findComparable(db, q, tax, 6);
    // Still asking, so still waiting: a typo must not dead-end the comparison.
    if (matches.length === 0) {
      return { intent: 'compare_products', text: tr(loc, 'compare_none'), expects: { intent: 'compare_products', slot: 'q' } };
    }
    if (matches.length > 1) {
      return {
        intent: 'compare_products',
        text: tr(loc, 'compare_pick_first'),
        choices: matches.map((m) => ({
          label: compareName(m, loc),
          intent: 'compare_products' as const,
          params: { ids: m.row.id },
        })),
        // Still nothing identified, so still waiting: the typed answer
        // re-enters this same branch as `q` next turn.
        expects: { intent: 'compare_products', slot: 'q' },
      };
    }
    placed = matches;
  }

  /**
   * «اخترت A1 Combo. وياه أي وحدة نقارن؟» — AND THE TYPED ANSWER IS READ.
   *
   * The anchor arrives as `ids` and the second machine as the `q` the
   * question above was waiting for. Guarded on `ids.length === 1` so this
   * cannot re-run on the turn that established the anchor FROM `q` (that turn
   * has no `ids` at all and its `q` names the machine already placed). An
   * ambiguous or unknown name falls through to the chips below, which now
   * keep the question open instead of dead-ending it.
   */
  if (ids.length === 1 && placed.length === 1) {
    const second = str(params.q, 'q', { max: 100, required: false });
    if (second.length >= 2) {
      const found = (await findComparable(db, second, tax, 2)).filter((p) => p.row.id !== placed[0].row.id);
      if (found.length === 1) placed = [placed[0], found[0]];
    }
  }

  // One machine named and not the other: OFFER the second, never choose it.
  if (placed.length === 1) {
    const anchor = placed[0];
    const candidates = await rankCompareCandidates(db, anchor, tax, '', 6);
    if (candidates.length === 0) return { intent: 'compare_products', text: tr(loc, 'compare_no_candidates') };
    return {
      intent: 'compare_products',
      text: tr(loc, 'compare_pick_second', { name: compareName(anchor, loc) }),
      choices: candidates.map((cd) => ({
        label: cd.name[loc],
        intent: 'compare_products' as const,
        params: { ids: `${anchor.row.id},${cd.id}` },
      })),
      /**
       * THE SLOT STAYS `q`, AND THE ANCHOR TRAVELS IN `params`.
       *
       * `slot: 'ids'` looks like the obvious choice and is a trap: the route
       * fills the slot with `{ ...pending.params, [pending.slot]: text }`, so
       * an `ids` slot would OVERWRITE the anchor it is carrying with the raw
       * words the customer typed, and the comparison would lose the machine
       * it had just confirmed.
       */
      expects: { intent: 'compare_products', slot: 'q', params: { ids: anchor.row.id } },
    };
  }

  const comparison = compareProducts({
    products: placed.map((p) => ({
      id: p.row.id,
      product_type: p.productType,
      section_slugs: p.branch.map((b) => b.slug),
      spec_fields: p.specs,
      // Null for a catalog-only product: the price row reads it as missing, never as the cheapest.
      price_iqd: rowPriceIfSellable(p.row),
    })),
  });

  const allRows: CompareRow[] = comparison.groups.flatMap((g) => g.rows);
  /**
   * WEIGHT IS THE RANKING, and the engine already assigned it — the assistant
   * does not re-decide which specification matters. `decisive` is the filter
   * because a row where somebody had no value is not a difference between the
   * machines, it is a gap in our own data entry (compareSpecs.ts, D1).
   */
  const scored = allRows
    .filter((r) => r.decisive && (r.weight ?? 0) > 0)
    .sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0));

  // Price leads the table and is never part of the verdict — weight 0 keeps it
  // out of `scored`, so it is placed by hand rather than ranked in.
  const priceRow = allRows.find((r) => r.field_id === 'price_iqd');
  const shown = [...(priceRow ? [priceRow] : []), ...scored.slice(0, COMPARE_SCORED_ROWS)];

  const table: AssistantTable = {
    columns: placed.map((p) => compareName(p, loc)),
    rows: shown.map((r) => ({
      label: r.label[loc] || r.label.en,
      values: r.values.map((v) => v.text),
      winners: r.winners,
    })),
  };

  const scores = comparison.verdict.scores;
  const best = scores.indexOf(Math.max(...scores));
  const tied = scores.every((v) => Math.abs(v - scores[0]) < 1e-9);
  const text = tied
    ? tr(loc, 'compare_tie')
    : tr(loc, 'compare_lead', {
        name: compareName(placed[best], loc),
        wins: comparison.verdict.wins[best]?.length ?? 0,
        total: scored.length,
      });

  /**
   * AND THE MAINS ANSWER RIDES ALONG. A customer comparing two printers in
   * Iraq is asking, among other things, which one he can keep running through
   * the evening cut — so the power points are appended to the verdict rather
   * than left for a second question. A column whose wattage nobody entered
   * contributes nothing at all, which is the module's own rule.
   */
  const powerLines = placed.flatMap((p) => {
    const advice = powerOf(p);
    if (!advice.known || advice.points.length === 0) return [];
    return [`${compareName(p, loc)}: ${advice.points.map((pt) => pt.text[loc] || pt.text.ar).join(' ')}`];
  });

  return {
    intent: 'compare_products',
    text: powerLines.length ? `${text}\n\n${powerLines.join('\n')}` : text,
    table,
    // THE ONE LINK the owner asked for: the full comparison, one tap, with both
    // machines already placed so nothing has to be chosen twice.
    links: [
      {
        label: tr(loc, 'compare_open'),
        to: `/compare?ids=${placed.map((p) => encodeURIComponent(p.row.id)).join(',')}`,
      },
    ],
  };
}

/**
 * THE ARCHIVE IS SEEDED BY WHOEVER READS IT FIRST, and until now that was
 * never this route.
 *
 * `policy_documents` has exactly two writers — `ensurePolicyCorpus` and the
 * publication flow — and the only callers were the policy PAGES and the
 * owner's policy console. The pages render from the code registry, so they
 * look perfect on a database nobody has synced; the assistant reads the
 * TABLE, so on a fresh deploy, a D1 restore or a staging shop it answered
 * «لا توجد سياسات منشورة بعد» about eighteen documents the very same site was
 * serving one tap away. Awaiting the shared, memoised, best-effort sync here
 * makes the assistant self-healing in exactly the way the pages already are:
 * one projection query on a cold isolate, nothing at all on a warm one, and a
 * failure is logged rather than turned into an error reply.
 */
async function handlePolicyQuestion(c: Context<AppContext>, params: Record<string, unknown>, loc: Locale): Promise<AssistantReply> {
  const db = c.env.DB;
  await ensurePolicyCorpusQuietly(db);
  const key = str(params.key, 'key', { max: 40, required: false });
  const dbLang = loc; // policy_documents stores 'ckb' directly (0003)
  if (key) {
    // Published documents only — drafts are never quoted.
    let doc = await db
      .prepare("SELECT title, body, version FROM policy_documents WHERE key = ? AND lang = ? AND status = 'published' ORDER BY version DESC LIMIT 1")
      .bind(key, dbLang)
      .first<{ title: string; body: string; version: number }>();
    if (!doc && dbLang !== 'ar') {
      doc = await db
        .prepare("SELECT title, body, version FROM policy_documents WHERE key = ? AND lang = 'ar' AND status = 'published' ORDER BY version DESC LIMIT 1")
        .bind(key)
        .first<{ title: string; body: string; version: number }>();
    }
    if (!doc) return { intent: 'policy_question', text: tr(loc, 'policies_none') };
    const snippet = doc.body.length > 320 ? `${doc.body.slice(0, 320)}…` : doc.body;
    return {
      intent: 'policy_question',
      text: snippet,
      cards: [{ title: doc.title, badge: `v${doc.version}`, link: { label: tr(loc, 'policy_read'), to: `/policies/${key}` } }],
    };
  }
  // No key: list the published policies as choices.
  const { results } = await db
    .prepare(
      `SELECT p.key, p.title FROM policy_documents p
        JOIN (SELECT key, MAX(version) AS v FROM policy_documents WHERE status = 'published' GROUP BY key) latest
          ON latest.key = p.key AND latest.v = p.version
       WHERE p.status = 'published' AND p.lang = ?
       ORDER BY p.key`
    )
    .bind(dbLang)
    .all<{ key: string; title: string }>();
  let rows = results;
  if (rows.length === 0 && dbLang !== 'ar') {
    const arRows = await db
      .prepare(
        `SELECT p.key, p.title FROM policy_documents p
          JOIN (SELECT key, MAX(version) AS v FROM policy_documents WHERE status = 'published' GROUP BY key) latest
            ON latest.key = p.key AND latest.v = p.version
         WHERE p.status = 'published' AND p.lang = 'ar'
         ORDER BY p.key`
      )
      .all<{ key: string; title: string }>();
    rows = arRows.results;
  }
  if (rows.length === 0) return { intent: 'policy_question', text: tr(loc, 'policies_none') };
  return {
    intent: 'policy_question',
    text: tr(loc, 'policies_pick'),
    choices: rows.map((r) => ({ label: r.title, intent: 'policy_question' as Intent, params: { key: r.key } })),
  };
}

/**
 * THE STUDIO IS ANOTHER ORIGIN, and the answer says so by linking out.
 *
 * Kept next to the handler that uses it rather than imported from the client
 * bundle: worker/ and src/ are separate programs (check:boundaries enforces
 * it), and a Worker reaching into src/translations.ts for a constant is the
 * kind of shortcut that makes one of them impossible to deploy without the
 * other.
 */
const STUDIO_ORIGIN = 'https://studio.levonis-iq.com';

/**
 * «ساعدني باختيار طابعه» — WHAT THE SHOP ACTUALLY HAS, not an opinion.
 *
 * This is the one new intent that had to be careful. The temptation is to
 * recommend: "get the A1 if you are starting out". That would be this route
 * inventing a judgement about somebody's money, and it would go stale the
 * week the catalogue changed. So the answer is the printers we are selling
 * right now, with their real prices, and one tap into the comparison — which
 * is the screen that DOES rank machines, from the spec engine, the same way
 * the compare page does.
 *
 * Only printers with a specification sheet are offered, for the reason
 * `findComparable` gives: a card that cannot be compared is a tap that ends
 * in a refusal.
 */
async function handleChoosePrinter(c: Context<AppContext>, loc: Locale): Promise<AssistantReply> {
  const db = c.env.DB;
  const [L, idx, catalogs] = await Promise.all([listing(db), catalogIndexFor(db), loadCatalogs(db)]);
  const tax = taxonomy(catalogs);
  /**
   * SELLABLE (DECISIONS row 240, rule R5): «with their real prices» — a printer that cannot be bought
   * is not offered. PRINTERS ONLY BEFORE THE LIMIT (`productTypeSql`, the printer finder's own
   * candidate rule): the type used to be checked after `LIMIT 40`, so forty newer filaments or parts
   * with a spec sheet left no printer to offer. `SELECT *` because the card is built from the whole
   * row (the resolver walks every option and colour); only the card's projection leaves this route.
   */
  const printersOnly = productTypeSql(idx, ['printer']);
  const { results } = await db.prepare(
    `SELECT *, ${L.sellableFlag('products')} AS sellable_now FROM products
      WHERE ${L.sellable('products')} AND composition = '' AND spec_fields <> '{}' AND spec_fields <> ''
        AND ${printersOnly.sql}
      ORDER BY is_featured DESC, created_at DESC
      LIMIT 40`
  ).bind(...printersOnly.binds).all<Record<string, unknown>>();
  const printers = (results ?? [])
    .map((row) => ({ row, placed: place(row as unknown as CompareProductRow, tax) }))
    .filter(({ placed }) => hasAnySpec(placed.specs) && placed.productType === 'printer')
    .slice(0, 5);
  if (printers.length === 0) return { intent: 'choose_printer', text: tr(loc, 'choose_printer_none') };
  // The price and the availability the storefront card states, for THIS viewer (offers, tier, pool).
  const cards = await resolveProductCards(db, printers.map((p) => p.row), await pricingCtx(c), null, 'sellable');
  return {
    intent: 'choose_printer',
    text: tr(loc, 'choose_printer_intro'),
    cards: printers.map(({ row, placed }) => assistantCardFrom(loc, cards.get(String(row.id)) ?? {}, row, compareName(placed, loc))),
    choices: printers.map(({ placed }) => ({
      label: compareName(placed, loc),
      intent: 'compare_products' as const,
      params: { ids: placed.row.id },
    })),
  };
}

/**
 * A price, a stock check and a material question are all ONE question —
 * "which product?" — and they all end in the same place: the product search,
 * which already quotes the price the storefront quotes and the stock badge
 * the card shows. Three intents exist rather than one because the SENTENCES
 * are different, and because an empty subject needs a different prompt for
 * each: «أي منتج تقصد؟» is the wrong question to ask somebody who said
 * «أي فلامنت أختار؟».
 *
 * `expects` is what makes the follow-up work. The reply says "I am waiting
 * for a product name", the client hands that back with the next message, and
 * «A1 combo» typed on its own is finally an answer to something.
 */
async function handleSubjectSearch(
  c: Context<AppContext>,
  intent: 'price_question' | 'stock_question' | 'materials_help',
  params: Record<string, unknown>,
  freeText: string,
  loc: Locale
): Promise<AssistantReply> {
  const given = str(params.q, 'q', { max: 100, required: false });
  const subject = given || (intent === 'materials_help' ? materialsSubject(freeText) : stripQuestionWords(freeText, intent));
  if (subject.length < 2) {
    const promptKey =
      intent === 'price_question' ? 'price_which' : intent === 'stock_question' ? 'stock_which' : 'materials_which';
    return { intent, text: tr(loc, promptKey), expects: { intent, slot: 'q' } };
  }
  /**
   * A MATERIAL AND WHAT KIND: "silk PLA", "TPU 95A". The forgiving search pads
   * the two silk filaments with every other PLA; the products that carry every
   * word are the answer, alone, when there are any. A bare «PLA» keeps the
   * ordinary search, and so does a colour, a weight or a size («PETG اسود»,
   * «PLA 1kg»): those are option names, often in English only, and the
   * products that carry the word in their own text are not all that have it.
   */
  const words = subject.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length > 1 && words.some((w) => MATERIAL_NAMES.has(w)) && words.some((w) => !MATERIAL_NAMES.has(w) && isMaterialKind(w))) {
    const exact = await handleProductSearch(c, { q: subject }, subject, loc, { strong: true });
    if (exact.cards?.length) return { ...exact, intent };
  }
  const found = await handleProductSearch(c, { q: subject }, subject, loc, tellsFault(freeText) ? { strong: true } : {});
  // The search's own «ما لقيت» keeps asking, so a typo does not dead-end.
  return found.cards?.length
    ? { ...found, intent }
    : { ...found, intent, expects: { intent, slot: 'q' } };
}

/**
 * A FAULT TOLD, NOT A PRODUCT ASKED (review round 5.7): «الطابعه دتسوي خيوط
 * هوايه», «نشفت الفلامنت وبعدها نفس الشي», "the ams says filament runout". The
 * forgiving search ran on what was left of such a sentence and showed a WiFi
 * antenna for «هوايه» and a dartboard ring. A sentence that names a problem, a
 * symptom (said or denied) or a not-fixed outcome is looked up strongly, as the
 * last-resort lookup is: a product only when every word reaches it, otherwise
 * live's «nothing found».
 */
function tellsFault(said: string): boolean {
  if (!said.trim()) return false;
  const u = understand(said);
  return u.problemCue || u.symptom !== undefined || u.wordSymptom !== undefined || u.outcome === 'not_fixed' || u.symptomDenied === true;
}

/**
 * The document, as a LAST RESORT — when the shop's own settings carry nothing
 * to answer with, the archive is still better than a shrug.
 */
function handleTopicPolicy(
  c: Context<AppContext>,
  intent: Intent,
  key: string,
  loc: Locale
): Promise<AssistantReply> {
  return handlePolicyQuestion(c, { key }, loc).then((reply) => ({ ...reply, intent }));
}

/**
 * A POLICY DOCUMENT IS A "READ MORE" CARD, NEVER THE ANSWER.
 *
 * «كم اجور التوصيل» used to be answered with `body.slice(0, 320)` — the first
 * 320 characters of a 26,000-character legal text, which is always its
 * chapter-one preamble. So the customer got «## وثيقة التوصيل والشحن
 * والرسوم — المادة 3 … وهي تُقرأ مع وثيقة الشراء» with the markdown hashes
 * rendered literally (the bubble is whitespace-pre-wrap, not a renderer) and
 * not one fee anywhere in it. «وين موقعكم», «رقم الهاتف» and «اوقات الدوام»
 * all returned the identical «### 1.1 الغرض من هذه الوثيقة». That is the
 * «غبي جدا» behaviour this batch exists to end, and no section picker fixes
 * it: delivery §3.3 states its own figures are indicative and names the
 * CHECKOUT SCREEN as the authority on price, and the corpus deliberately
 * holds no shop address or phone at all.
 *
 * So the four topic intents answer from the shop's own live data — the same
 * settings rows the checkout screen reads — and the document rides along as
 * a card the customer can open if they want the legal text. The assistant and
 * the checkout can therefore never quote different numbers at each other.
 */
async function policyReadMore(c: Context<AppContext>, key: string, loc: Locale): Promise<AssistantCard[]> {
  const db = c.env.DB;
  await ensurePolicyCorpusQuietly(db);
  const pick = (lang: Locale) =>
    db
      .prepare("SELECT title, version FROM policy_documents WHERE key = ? AND lang = ? AND status = 'published' ORDER BY version DESC LIMIT 1")
      .bind(key, lang)
      .first<{ title: string; version: number }>();
  let doc = await pick(loc);
  if (!doc && loc !== 'ar') doc = await pick('ar');
  if (!doc) return [];
  return [{ title: doc.title, badge: `v${doc.version}`, link: { label: tr(loc, 'policy_read'), to: `/policies/${key}` } }];
}

/** The owner's own label for a method, in the language the checkout uses. */
function methodTitle(loc: Locale, m: { titleAr: string; titleEn: string }): string {
  return loc === 'en' ? m.titleEn : m.titleAr;
}

/**
 * «كم اجور التوصيل» — FROM THE ROW THE CHECKOUT PRICES THE ORDER WITH.
 *
 * `checkoutDeliveryMethods[].price_iqd` is the ORDINARY TARIFF: worker/routes
 * /orders.ts substitutes it for `shippingConfig.ordinary_iqd` when it quotes
 * the order, so it is the one figure the assistant may state without ever
 * contradicting the screen. It is not the whole fee — printer and carton
 * components are added per cart, and a member waiver can remove it — which is
 * exactly why the sentence calls it the base fee and sends the customer to
 * the checkout for the total, rather than inventing one here.
 */
async function handleShippingCost(c: Context<AppContext>, loc: Locale): Promise<AssistantReply> {
  const [settings, winter] = await Promise.all([getSettings(c.env.DB, ['checkoutDeliveryMethods']), activeWinterEventForSupport(c.env)]);
  const methods = (settings.checkoutDeliveryMethods as DeliveryMethod[]) ?? [];
  // «مهرجان الشتاء» (DECISIONS row 386): the event's free home delivery has a MINIMUM (owner, 2026-12-05), so
  // the chat keeps each method's own fee and says under them from which items subtotal standard delivery is free.
  const winterFree = eventPerkForSupport(winter, 'freeHomeDelivery');
  const lines = methods.map((m) => {
    // «توصيل VIP» (owner, 2026-12-05): its price is an EXTRA on top of the normal delivery — written «+8,000».
    const fee = Number(m.price_iqd) > 0 ? `${m.id === 'vip' ? '+' : ''}${fmtIqd(loc, Number(m.price_iqd))}` : tr(loc, 'fee_free');
    const desc = (loc === 'en' ? m.descEn : m.descAr) || '';
    return desc ? `• ${methodTitle(loc, m)} — ${desc} — ${fee}` : `• ${methodTitle(loc, m)} — ${fee}`;
  });
  // An owner who has saved an EMPTY method list has told us nothing; the
  // document is then the only honest thing left to show.
  if (lines.length === 0) return handleTopicPolicy(c, 'shipping_cost', 'delivery', loc);
  return {
    intent: 'shipping_cost',
    text:
      tr(loc, 'shipping_cost_reply', { lines: lines.join('\n') }) +
      (winterFree && winter ? `\n\n${tr(loc, 'winter_shipping_note', { min: fmtIqd(loc, winter.freeDeliveryMinIqd) })}` : '') +
      (eventPerkForSupport(winter, 'noCourierTax') ? `${winterFree ? '\n' : '\n\n'}${tr(loc, 'winter_cod_note')}` : ''),
    cards: await policyReadMore(c, 'delivery', loc),
  };
}

/**
 * «طرق الدفع» AND «اكو تقسيط» — THE SAME QUESTION, and the policy document
 * answers the second one WRONGLY.
 *
 * worker/lib/policies/payment.ts §5.6 says instalments are not granted
 * outside the PRO deferred-payment chapter, which was true when it was
 * written and is no longer the whole truth: `giniPolicy` ships ENABLED, the
 * `gini` row is in `checkoutPaymentMethods`, and the product page already
 * asks «تريدها أقساط؟». Quoting the document at somebody asking about
 * instalments would therefore deny a service the shop is selling.
 *
 * The list is the settings rows INTERSECTED with `allowedPaymentMethods`,
 * which is the same intersection the checkout screen draws, so an id the
 * server would refuse is never offered in a sentence. BNPL is deliberately
 * absent: it is offered only after the server has proved this account
 * eligible, and naming it here would promise financing to someone who cannot
 * have it. The Gini conditions are the owner's own hand-written ar/en/ckb
 * text from the setting — nothing here is composed or translated.
 */
async function handlePaymentMethods(c: Context<AppContext>, loc: Locale): Promise<AssistantReply> {
  const [settings, gini] = await Promise.all([
    getSettings(c.env.DB, ['checkoutPaymentMethods']),
    getSetting(c.env.DB, 'giniPolicy'),
  ]);
  const rows = (settings.checkoutPaymentMethods as CheckoutPaymentMethod[]) ?? [];
  const offered = allowedPaymentMethods(null, { giniEnabled: !!gini.enabled });
  const shown = rows.filter((m) => offered.includes(m.id));
  if (shown.length === 0) return handleTopicPolicy(c, 'payment_methods', 'payment', loc);
  const lines = shown.map((m) => `• ${methodTitle(loc, m)}`);
  if (gini.enabled && shown.some((m) => m.id === 'gini')) {
    lines.push('', gini.conditions[loc] || gini.conditions.ar);
  }
  return {
    intent: 'payment_methods',
    text: tr(loc, 'payment_methods_reply', { lines: lines.join('\n') }),
    cards: await policyReadMore(c, 'payment', loc),
  };
}

/**
 * «كود خصم» — WHERE THE BOX IS, not the rewards document's preamble.
 *
 * It deliberately does NOT list live coupon codes: `coupons` carries
 * per-tier and per-user limits, and reciting the table in a public chat would
 * hand every visitor a code that was cut for one membership. What a customer
 * asking this needs is where to type the one they were given, and that the
 * server checks it before any money moves — and the one page that lists the
 * codes they DO hold, «كوبوناتي» in the rewards area (DECISIONS row 290),
 * which asks a guest to sign in on the page itself.
 */
async function handleOffers(c: Context<AppContext>, loc: Locale): Promise<AssistantReply> {
  // The weeks are the owner's switch (worker/lib/rewards/config.ts): the chat promises them only while they run.
  const config = await getRewardConfig(c.env.DB).catch(() => null);
  return {
    intent: 'offers_help',
    text: tr(loc, config?.enabled && config.weekly.enabled ? 'offers_reply' : 'offers_reply_once'),
    links: [{ label: tr(loc, 'coupons_link'), to: '/rewards/coupons' }],
    cards: await policyReadMore(c, 'rewards', loc),
  };
}

/**
 * THE SHOP'S ADDRESS AND ADMIN NUMBER — GIVEN BY THE OWNER (2026-11-02).
 *
 * Until now the assistant answered «وين موقعكم» with «no address or phone
 * is published», while the team gave both in every Messenger chat. The owner
 * confirmed them for the assistant: «the admin number is 07838455220 and the
 * address is بابل - الحلة - حي الامير, chat the admin on WhatsApp to send the
 * location» (docs/DECISIONS.md row 284, docs/CUSTOMER_REPLY_GUIDE.md §3). The
 * number is the same one the warranty receipt prints (worker/lib/warrantyConfig.ts).
 * The hours are the owner's too («opening hours all time»): every day, any time.
 */
const SHOP_ADDRESS: Readonly<Record<Locale, string>> = {
  ar: 'بابل - الحلة - حي الامير',
  en: 'Babil - Al Hilla - Hay Al-Amir',
  ckb: 'بابل - حیللە - گەڕەکی ئەمیر',
};
const SHOP_ADMIN_PHONE = '07838455220';
const SHOP_ADMIN_WHATSAPP = 'https://wa.me/9647838455220';

/**
 * «وين موقعكم» / «رقم الهاتف» / «دزلي اللوكيشن» — THE ADDRESS, THE ADMIN'S
 * NUMBER, AND WHATSAPP FOR THE MAP PIN.
 *
 * The address and the number are the owner's (above). The pin itself is not
 * invented here: the admin sends it on WhatsApp, and the one piece of map
 * data the admin pasted — `map_url` on a PICKUP method — is still offered
 * when it is configured and silently absent when it is not.
 */
async function handleContactInfo(c: Context<AppContext>, loc: Locale): Promise<AssistantReply> {
  const settings = await getSettings(c.env.DB, ['checkoutDeliveryMethods']);
  const methods = (settings.checkoutDeliveryMethods as DeliveryMethod[]) ?? [];
  // flatMap rather than filter().map(): a `typeof m.map_url === 'string'`
  // test inside `filter` does not narrow the element type for the `map` that
  // follows it, so the url has to be held in a local where the check is made.
  const links: AssistantLink[] = methods.flatMap((m) => {
    if (deliversToHome(m)) return [];
    const to = typeof m.map_url === 'string' ? m.map_url.trim() : '';
    if (!to.startsWith('https://')) return [];
    return [{ label: `${methodTitle(loc, m)} — ${tr(loc, 'pickup_map')}`, to, external: true }];
  });
  return {
    intent: 'contact_info',
    text: tr(loc, 'contact_reply').replace('{address}', SHOP_ADDRESS[loc]).replace('{phone}', SHOP_ADMIN_PHONE),
    links: [{ label: tr(loc, 'contact_whatsapp'), to: SHOP_ADMIN_WHATSAPP, external: true }, ...links],
    cards: await policyReadMore(c, 'support', loc),
  };
}

/**
 * «طلبت بس يريد دفع قبل التوصيل» — THE RULE THE CHECKOUT ENFORCES, IN WORDS.
 *
 * The amount is read from `printerHomeDeliveryNoteIqd`, the same setting
 * worker/lib/printerAdvance.ts charges from, through the same parser, so the
 * chat and the checkout cannot name different figures. Per printer, home
 * delivery only, never on a pickup or a Gini instalment order (routes/orders.ts).
 * Cleared by the owner → the rule is off, and the chat claims nothing.
 */
async function handleDeliveryDeposit(c: Context<AppContext>, loc: Locale): Promise<AssistantReply> {
  const [settings, winter] = await Promise.all([getSettings(c.env.DB, ['printerHomeDeliveryNoteIqd']), activeWinterEventForSupport(c.env)]);
  const amount = printerNoteIqdFrom(settings.printerHomeDeliveryNoteIqd);
  const wallet = { label: tr(loc, 'wallet_open'), to: '/wallet' };
  // «مهرجان الشتاء» (DECISIONS row 386): the checkout asks no advance while it runs (routes/orders.ts), so
  // the chat does not quote the 50,000 either.
  if (amount !== null && eventPerkForSupport(winter, 'noPrinterAdvance')) return { intent: 'delivery_deposit', text: tr(loc, 'winter_deposit_reply') };
  if (amount === null) return { intent: 'delivery_deposit', text: tr(loc, 'deposit_none'), links: [wallet] };
  return {
    intent: 'delivery_deposit',
    text: tr(loc, 'deposit_reply').replace('{amount}', fmtIqd(loc, amount)),
    links: [wallet],
  };
}

/** «مستعمل ام جديد» — the team's answer, and the used shelf for the one who wants a used unit. */
function handleProductCondition(loc: Locale): AssistantReply {
  return {
    intent: 'product_condition',
    text: tr(loc, 'product_condition_reply'),
    links: [{ label: tr(loc, 'used_printers_open'), to: '/used-printers' }],
  };
}

/** «تسويلي طلب؟» — never an order taken in the chat: the site carries the warranty and the tracking. */
function handleHowToOrder(loc: Locale): AssistantReply {
  return {
    intent: 'how_to_order',
    text: tr(loc, 'how_to_order_reply'),
    links: [
      { label: tr(loc, 'printers_open'), to: '/categories/printers' },
      { label: tr(loc, 'account_open'), to: '/auth' },
    ],
  };
}

/**
 * «شنو تكدرون تطبعون؟» — the print-request board of the Levo Community
 * (docs/PRINT_REQUESTS.md). It sits behind the community gate, so the board
 * is offered only to somebody the gate would let in; anybody else is told it
 * is closed and offered the team, never sent to a maintenance card.
 */
async function handlePrintService(c: Context<AppContext>, user: SessionUser | null, loc: Locale): Promise<AssistantReply> {
  const open = communityMayEnter(await readCommunityGate(c.env.DB), user);
  if (!open) {
    return { intent: 'print_service', text: tr(loc, 'print_service_closed'), choices: menuChoices(loc, ['human_handoff']) };
  }
  return {
    intent: 'print_service',
    text: tr(loc, 'print_service_reply'),
    links: [{ label: tr(loc, 'requests_open'), to: '/requests' }],
  };
}

/**
 * «شنو الضمانات التقدموها؟» ASKED BEFORE BUYING.
 *
 * `warranty_status` reads the signed-in customer's own devices, so a guest
 * used to get «sign in» — to a question about the shop's terms, asked by
 * somebody who owns nothing yet. A guest now gets the terms the warranty and
 * returns policies publish (12 months from delivery; 24 or 36 with an
 * extension bought before the order; a used unit's own term; returns within
 * 7 days), the document as a card, and the sign-in for their own devices.
 */
async function handleWarrantyGeneral(c: Context<AppContext>, loc: Locale): Promise<AssistantReply> {
  return {
    intent: 'warranty_status',
    text: tr(loc, 'warranty_general_reply'),
    links: [{ label: tr(loc, 'sign_in'), to: '/auth' }],
    cards: await policyReadMore(c, 'warranty', loc),
  };
}

/**
 * «كم يوم التوصيل لأربيل» FROM A GUEST: the shop's delivery times
 * (docs/CUSTOMER_REPLY_GUIDE.md §6), not «this information is private to
 * your account» — nothing private is asked. Signing in shows their own order's date.
 */
async function handleDeliveryGeneral(c: Context<AppContext>, loc: Locale): Promise<AssistantReply> {
  return {
    intent: 'delivery_estimate',
    text: tr(loc, 'delivery_general_reply'),
    links: [{ label: tr(loc, 'sign_in'), to: '/auth' }],
    cards: await policyReadMore(c, 'delivery', loc),
  };
}

/** A link is the whole answer for these three — the page is the feature. */
function handleWallet(loc: Locale): AssistantReply {
  return {
    intent: 'wallet_help',
    text: tr(loc, 'wallet_reply'),
    links: [{ label: tr(loc, 'wallet_open'), to: '/wallet' }],
  };
}

function handleStudio(loc: Locale): AssistantReply {
  return {
    intent: 'studio_help',
    text: tr(loc, 'studio_reply'),
    links: [{ label: tr(loc, 'studio_open'), to: STUDIO_ORIGIN, external: true }],
  };
}

function handleAccount(loc: Locale, signedIn: boolean): AssistantReply {
  return {
    intent: 'account_help',
    text: tr(loc, 'account_reply'),
    links: signedIn
      ? [{ label: tr(loc, 'account_profile'), to: '/settings' }]
      : [{ label: tr(loc, 'account_open'), to: '/auth' }],
  };
}

/**
 * CANCELLING IS NOT SOMETHING THIS ROUTE DOES.
 *
 * It would be one UPDATE, and that is exactly why it is not here: whether an
 * order can still be cancelled depends on whether it has shipped, whether a
 * wallet hold has settled and whether a pre-order slot has to be returned —
 * and every one of those is decided elsewhere, by code that was written for
 * it. An assistant that cancelled orders itself would be a second opinion
 * about somebody's money. It says who does it, and opens the door.
 */
function handleCancelOrder(loc: Locale): AssistantReply {
  return {
    intent: 'cancel_order',
    text: tr(loc, 'cancel_order_reply'),
    links: [{ label: tr(loc, 'orders_open'), to: '/orders' }],
    choices: menuChoices(loc, ['open_ticket', 'human_handoff']),
  };
}

/**
 * «هل انت روبوت» — ANSWERED HONESTLY, and that is the point.
 *
 * A support assistant that dodges this question, or answers it cutely, is
 * lying to somebody who is trying to work out whether they are being heard.
 * It says what it is, what it reads from, and how to reach a person.
 */
function handleIdentity(loc: Locale): AssistantReply {
  return {
    intent: 'bot_identity',
    text: tr(loc, 'bot_identity_reply'),
    choices: menuChoices(loc, ['human_handoff', 'open_ticket']),
  };
}

function handleHandoff(intent: 'open_ticket' | 'human_handoff', loc: Locale): AssistantReply {
  return {
    intent,
    text: `${tr(loc, intent === 'open_ticket' ? 'ticket_prompt' : 'human_prompt')} ${tr(loc, 'pro_priority_note')}`,
    handoff: true,
  };
}

/** Small, context-specific next steps. Required pickers (orders/policies) keep
 * their own choices; these are added only after a resolved answer. */
export function contextualChoices(loc: Locale, intent: string): AssistantChoice[] {
  const followups: Partial<Record<Intent, Intent[]>> = {
    order_status: ['delivery_estimate', 'return_help', 'human_handoff'],
    delivery_estimate: ['order_status', 'human_handoff'],
    my_devices: ['warranty_status', 'human_handoff'],
    warranty_status: ['my_devices', 'human_handoff'],
    points_balance: ['membership_status'],
    membership_status: ['points_balance'],
    return_help: ['order_status', 'human_handoff'],
    password_help: ['human_handoff'],
    product_search: ['compare_products', 'human_handoff'],
    compare_products: ['product_search', 'human_handoff'],
    policy_question: ['human_handoff'],
    // ─────────────────── the fifteen added this round
    choose_printer: ['compare_products', 'price_question', 'human_handoff'],
    price_question: ['stock_question', 'compare_products'],
    stock_question: ['price_question', 'delivery_estimate'],
    materials_help: ['price_question', 'human_handoff'],
    shipping_cost: ['delivery_estimate', 'payment_methods'],
    payment_methods: ['shipping_cost', 'wallet_help'],
    offers_help: ['membership_status', 'product_search'],
    wallet_help: ['payment_methods', 'human_handoff'],
    studio_help: ['choose_printer', 'human_handoff'],
    account_help: ['password_help', 'human_handoff'],
    cancel_order: ['order_status', 'human_handoff'],
    contact_info: ['human_handoff', 'open_ticket'],
    bot_identity: ['human_handoff'],
    printer_problem: ['product_search', 'human_handoff'],
    // «هل تريد التحدث مع فريقنا؟» — the answer's own question, and its one next step (§5.4).
    price_estimate: ['human_handoff'],
    product_condition: ['warranty_status', 'choose_printer'],
    how_to_order: ['payment_methods', 'shipping_cost'],
    print_service: ['studio_help', 'human_handoff'],
    delivery_deposit: ['wallet_help', 'shipping_cost'],
  };
  const next = followups[intent as Intent] ?? [];
  return menuChoices(loc, next);
}

/**
 * Next steps, added only after an answer that did not already offer any.
 *
 * Lifted out of the route body so the catalogue-search fallback gets them
 * too: a product found by typing its bare name deserves the same «قارن» chip
 * as one found by asking for it.
 */
function withFollowups(reply: AssistantReply, loc: Locale): AssistantReply {
  if (reply.choices?.length || reply.auth_required || reply.handoff) return reply;
  const choices = contextualChoices(loc, reply.intent);
  return choices.length > 0 ? { ...reply, choices } : reply;
}

/** The two slots a question may be waiting on, and nothing else. */
const PENDING_SLOTS = new Set(['q', 'ids']);
/** A carried bag is a handful of short strings or it is not carried at all. */
const PENDING_PARAM_KEYS = 6;
const PENDING_PARAM_LENGTH = 120;

interface Pending {
  intent: Intent;
  slot: 'q' | 'ids';
  params: Record<string, string>;
}

/**
 * THE CLIENT'S ECHO OF THE LAST QUESTION, TREATED AS INPUT.
 *
 * It arrives from a browser, so it is not evidence of anything: a caller can
 * put any intent in it. That is fine, and worth saying plainly — the worst it
 * can do is route a message to a handler the caller could have named
 * directly with `intent`, and every account handler behind it reads the
 * SESSION for whose data to fetch, never this. What this function is actually
 * for is keeping a malformed or oversized bag out of the query builders:
 * anything unexpected makes the whole thing null, and a null pending simply
 * means the assistant does not remember, which is where it started.
 */
function readPending(raw: unknown): Pending | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const candidate = raw as Record<string, unknown>;
  const intent = candidate.intent;
  const slot = candidate.slot;
  if (typeof intent !== 'string' || !(INTENTS as readonly string[]).includes(intent)) return null;
  if (typeof slot !== 'string' || !PENDING_SLOTS.has(slot)) return null;
  const params: Record<string, string> = {};
  const carried = candidate.params;
  if (typeof carried === 'object' && carried !== null) {
    const entries = Object.entries(carried as Record<string, unknown>);
    if (entries.length > PENDING_PARAM_KEYS) return null;
    for (const [key, value] of entries) {
      if (typeof value !== 'string' || value.length > PENDING_PARAM_LENGTH) return null;
      params[key] = value;
    }
  }
  return { intent: intent as Intent, slot: slot as 'q' | 'ids', params };
}

// ------------------------------------------------------------------- route

/**
 * THE CLAUDE CONSULT (worker/lib/assist/ai/claude.ts; DECISIONS row 348).
 * Null — the menu — unless every gate holds, cheapest first: the owner's
 * switch and model, guests allowed, the language (Sorani only when the owner
 * turned it on), then one slot of every cap. Never throws.
 */
async function consultClaude(
  c: Context<AppContext>,
  text: string,
  loc: Locale,
  user: SessionUser | null,
  rawHistory: unknown,
  opts: { photoKey?: string; photoCode?: unknown; troubleshooting?: boolean; codeOnly?: boolean } = {}
): Promise<{ kind: 'reply'; reply: AssistantReply } | { kind: 'route'; route: AiRoute } | null> {
  try {
    const deadline = Date.now() + LOOKUP_TURN_BUDGET_MS;
    text = redactSharedLinks(text);
    if (!opts.photoKey && text.trim().length < 2) return null;
    const settings = await readAssistAi(c.env.DB);
    if (!settings.enabled || !settings.model) return null;
    // An error code ahead of the rules only when the wiki lookup is what answers it.
    if (opts.codeOnly && !settings.wiki) return null;
    if (opts.photoKey && !settings.photos) return null;
    if (!user && !settings.guests) return null;
    if (!settings.ckb && (loc === 'ckb' || SORANI_ONLY.test(text))) return null;
    const ip = c.req.header('CF-Connecting-IP') || 'unknown';
    const caps = { daily: settings.daily_turns, guestSharePct: settings.guest_share_pct };
    if (!(await reserveTurn(c.env.DB, { userId: user?.id ?? null, ip }, caps))) return null;
    let image: ClaudeImage | null = null;
    if (opts.photoKey) {
      image = await loadPhoto(c.env, opts.photoKey);
      if (!image) return null;
    }
    const viewer = viewerFor(c.env.DB, user?.id ?? null, loc);
    if (image && wantsPhotoProducts(text, !!opts.troubleshooting)) {
      const product = await photoProducts(c, viewer, image, text, CARD_RENDERER, opts.photoCode);
      if (product) return { kind: 'reply', reply: { ...product, mode: 'ai' } };
    }
    const cardsById = new Map<string, AssistantCard>();
    const out = await runAiTurn(c.env, {
      deadline,
      model: settings.model,
      text,
      loc,
      history: readHistory(rawHistory),
      signedIn: !!user,
      // The makers' wikis only for an error code or a photo: an ordinary
      // question is answered without a web lookup, in seconds (not a minute).
      wiki: settings.wiki && (!!opts.codeOnly || !!image || ERROR_CODE_MENTION.test(text)),
      image,
      search: async (query) => {
        const r = await callTool('catalog.search', c.env.DB, viewer, { text: query, limit: 8 }).catch(() => null);
        if (!r?.ok) return [];
        return r.data.items.map((it): ProductFact => {
          const card = assistantProductCard(loc, it.card, it.row, it.matched);
          cardsById.set(it.id, card);
          return { id: it.id, name: card.title, price: card.subtitle ?? '', availability: card.badge ?? '', link: card.link?.to ?? '' };
        });
      },
    });
    if (!out) return null;
    if (out.kind === 'route') return out;
    const cards = out.productIds.map((id) => cardsById.get(id)).filter((x): x is AssistantCard => !!x);
    return {
      kind: 'reply',
      reply: {
        intent: 'ai_answer',
        text: out.text,
        mode: 'ai',
        ...(cards.length ? { cards } : {}),
        choices: menuChoices(loc, ['human_handoff']),
      },
    };
  } catch {
    return null;
  }
}

// A message may use joining marks, vowel marks or emoji selectors. They alone
// do not form a question or a ticket. Keep the original visible text intact.
const hasVisibleText = (value: string) => /[^\p{White_Space}\p{C}\p{M}\p{Default_Ignorable_Code_Point}]/u.test(value);

supportRoutes.post('/assistant', async (c) => {
  await rateLimit(c, 'support-assistant', 40, 300);
  const user = c.get('user'); // may be null — public intents work anonymously
  const body = await c.req.json().catch(() => ({}));
  const loc = resolveLocale(c, body.locale);
  const params = (typeof body.params === 'object' && body.params !== null ? body.params : {}) as Record<string, unknown>;
  // Product share links can carry a long path and query string.
  const hasUrl = typeof body.text === 'string' && /https?:\/\/|\.[a-z]{2,24}\//i.test(body.text);
  let freeText = str(body.text, 'text', { max: hasUrl ? 2200 : 500, required: false });
  if (!hasVisibleText(freeText)) freeText = '';
  // Every answer is this viewer's own (their tier's prices, their devices).
  c.header('Cache-Control', 'private, no-store');

  /**
   * THE ORCHESTRATOR FIRST (worker/lib/assist/orchestrator.ts).
   *
   * Free text and the «مشكلة بالطابعة» chips go to the deterministic
   * orchestrator, which owns part questions («نوزل مال اي ون اريده 0.2»), the
   * printer-problem triage («صارت عندي مشكله بالطابعه», «كلوب») and the
   * conversation context. It answers null for everything else, and the legacy
   * handlers below answer as they always did. A tapped legacy chip never
   * reaches it.
   */
  const context = readContext(body.context);

  /**
   * A LEGACY ANSWER ENDS THE TRIAGE AND IS THE LAST ANSWER. The client keeps
   * the context it was last handed, so a reply that carried none left «which
   * printer?» pending, and «شكد سعر P1S» three turns later was read as its
   * answer; and «بكم؟» after a legacy answer re-showed the products of the
   * answer before it. Every reply from here on hands the context back without
   * the triage, with `shown` naming what THIS reply showed (the printer and the
   * part stay: they are still this conversation's).
   */
  const send = async (r: AssistantReply) => {
    const shown = [...new Set((r.cards ?? []).map((card) => card.product_id).filter((id): id is string => typeof id === 'string' && id !== ''))].slice(
      0,
      SHOWN_MAX
    );
    if (!context.triage && !context.shown && !context.asking && !context.size && !shown.length) return c.json({ success: true, reply: r });
    const next: AssistContext = { ...context };
    delete next.catalog;
    // «لم أفهم» answers nothing: the question the assistant asked («أي طابعة عندك؟») is still open.
    if (r.intent !== 'clarify') {
      delete next.triage;
      delete next.asking;
      delete next.size;
    }
    if (shown.length) {
      next.shown = shown;
      /**
       * «A1 combo» answered with the A1 and the A1 Combo: this conversation is
       * now about the A1, so «شكد سعر الطابعة؟» is that printer, not five others.
       * Only when the SENTENCE named that model: «اريد طابعة» or "printers"
       * showing one refurbished P1S among cables names no printer (review
       * round 3). And it is a printer browsed, not owned: the triage still
       * asks «أي طابعة عندك؟» (worker/lib/assist/triage/flow.ts `triagePrinter`).
       */
      const named = freeText ? understand(freeText).models : [];
      if (named.length) {
        const viewer = viewerFor(c.env.DB, user?.id ?? null, loc);
        const models = await callTool('catalog.printerModelsOf', c.env.DB, viewer, { ids: shown }).catch(() => null);
        const listed = models?.ok ? models.data : [];
        // «طابعة A1» also showed the A1 mini: the printer the sentence named decides between them.
        const shownNamed = named.filter((m) => listed.includes(m));
        const model = shownNamed.length === 1 ? shownNamed[0] : undefined;
        if (model && context.printer?.model !== model) next.printer = { model, browsed: true };
      }
    } else delete next.shown;
    rememberVariant(next, r.cards);
    return c.json({ success: true, reply: { ...r, context: next } });
  };

  // A link may contain model numbers that look like error or order codes.
  // Prefer a confirmed link match. If a pasted link is opaque, try the photo
  // too, keeping the URL (including tracking or private query values) local.
  const linked = freeText && typeof body.intent !== 'string'
    ? await searchProductLink(c.env.DB, viewerFor(c.env.DB, user?.id ?? null, loc), freeText, CARD_RENDERER)
    : null;
  if (linked && (linked.cards?.length || body.photo_key === undefined)) return send(withFollowups(linked as AssistantReply, loc));

  if (body.photo_key !== undefined) {
    const photoKey = ownedPhotoKey(body.photo_key, user?.id ?? null);
    if (!photoKey) return c.json({ success: true, reply: null });
    const ai = await consultClaude(c, linked ? '' : freeText, loc, user ?? null, body.history, {
      photoKey, photoCode: body.photoCode, troubleshooting: !!context.triage,
    });
    if (ai?.kind === 'reply') {
      // Product cards become the context of “بكم؟”. A diagnosis preserves
      // the troubleshooting step the customer had reached.
      if (ai.reply.cards?.length || ai.reply.intent === 'product_search') return send(withFollowups(ai.reply, loc));
      return c.json({ success: true, reply: { ...ai.reply, context } });
    }
    if (linked) return send(withFollowups(linked as AssistantReply, loc));
    if (ai?.kind === 'route') body.intent = ai.route;
    else {
      // A useful caption can still identify an exact product when the photo
      // cannot be read. Do not spend another model turn or guess a weak match.
      if (freeText && wantsPhotoProducts(freeText, !!context.triage)) {
        const byName = await handleProductSearch(c, {}, freeText, loc, { strong: true });
        if (byName.cards?.length) return send(withFollowups(byName, loc));
      }
      return c.json({ success: true, reply: null });
    }
  }

  /**
   * AN ERROR CODE TYPED (DECISIONS row 349): «HMS 0300-0D00-0001-0003»,
   * «Error 2000», «E0011». The rules can only file it for the team; Claude can
   * read the maker's wiki and say what it means. Tried first when the wiki
   * lookup is on; a refusal of any kind falls through to the rules below.
   */
  const codeLookup = freeText && typeof body.intent !== 'string' && ERROR_CODE_MENTION.test(freeText)
    ? await consultClaude(c, freeText, loc, user ?? null, body.history, { codeOnly: true })
    : undefined;
  if (codeLookup?.kind === 'reply') return c.json({ success: true, reply: { ...codeLookup.reply, context } });

  // Community questions are resolved locally before the site catalogue or optional AI.
  // A new explicit tap always wins over any earlier prompt.
  const community = communityAnswer({ intent: body.intent, params, text: freeText, expects: body.expects }, loc);
  if (community) {
    const open = communityMayEnter(await readCommunityGate(c.env.DB), user);
    const reply = open ? community : {
      intent: 'community_help',
      text: loc === 'ar' ? 'المجتمع مغلق حالياً. تگدر تراسل فريق الدعم.' :
        loc === 'ckb' ? 'کۆمەڵگا ئێستا داخراوە. دەتوانیت پەیام بۆ پشتگیری بنێریت.' :
          'The community is closed right now. You can message Support.',
      choices: menuChoices(loc, ['human_handoff']),
    };
    // A previous printer fault or comparison should not claim the next reply.
    return c.json({ success: true, reply: { ...reply, context: { v: 1 } } });
  }

  const chipIntent = typeof body.intent === 'string' && (INTENTS as readonly string[]).includes(body.intent) ? body.intent : null;
  /**
   * «طابعتي A1 من عندكم», «عندي اي ون»: a printer named alone by the one who
   * has it. The orchestrator declines it, and it gets live's answer: no
   * catalogue lookup, which would now find that printer and offer it for sale
   * (worker/lib/assist/orchestrator.ts `ownedPrinterNamed`, review round 5.4).
   */
  let ownedPrinter = false;
  const moreCatalog = chipIntent === 'product_search' && params.step === 'more_catalog';
  if (chipIntent === 'printer_problem' || moreCatalog || (!chipIntent && freeText)) {
    const viewer = viewerFor(c.env.DB, user?.id ?? null, loc);
    const turn =
      chipIntent === 'printer_problem' || moreCatalog
        ? ((await handleTurn(c.env.DB, viewer, { chip: params, context }, CARD_RENDERER)) ??
          (await handleTurn(c.env.DB, viewer, { chip: {}, context }, CARD_RENDERER)))
        : await handleTurn(
            c.env.DB,
            viewer,
            { text: freeText, context, intentHint: readIntent(freeText).intent, ...(readPending(body.expects) ? { awaiting: true } : {}) },
            CARD_RENDERER
          );
    if (turn) {
      const reply = { ...(turn.reply as AssistReply), context: turn.context } as AssistantReply;
      if (reply.cards?.length) rememberVariant(turn.context, reply.cards);
      return c.json({ success: true, reply: withFollowups(reply, loc) });
    }
    if (freeText && !chipIntent) ownedPrinter = ownedPrinterNamed(freeText);
    // A printer named out loud reaches the legacy readers as its token:
    // «كم تستهلك بي ون اس» is the P1S question it was meant to be.
    if (freeText) freeText = rewriteSpokenModels(freeText);
  }

  /**
   * THE QUESTION THE ASSISTANT ASKED LAST TURN, handed back by the client.
   *
   * Validated as strictly as anything else that arrives in a body: the intent
   * must be one this route knows, the slot must be one of the two the reply
   * shape allows, and the carried params are capped in count and length. It
   * grants nothing — `pending.params` ends up in the same `params` bag that a
   * caller could have sent directly, and every handler behind it still does
   * its own validation and its own ownership check.
   */
  const pending = readPending(body.expects);

  let intent: Intent | null = null;
  /** Filled from `pending` only, and only when the text answers its question. */
  let slotParams: Record<string, unknown> = {};

  if (typeof body.intent === 'string' && (INTENTS as readonly string[]).includes(body.intent)) {
    // An explicit tap on a chip. Always wins — it is not a guess at all.
    intent = body.intent as Intent;
  } else if (freeText) {
    const decision = readIntent(freeText);
    if (decision.intent) {
      /**
       * A NEW INTENT BEATS A PENDING QUESTION. Somebody who answers «وين
       * طلبي» to "which printer?" has changed the subject, and holding them
       * to the old question is what makes a bot infuriating.
       */
      intent = decision.intent;
    } else if (pending) {
      /**
       * ═══ THE SCREENSHOT ═══
       *
       * «أي منتج تريد تقارنه؟ اكتب اسم الطابعة» → «A1 combo» → «لم أفهم طلبك
       * تمامًا». The text matches no intent BECAUSE IT IS NOT ONE — it is the
       * answer to the question just asked. So it fills the slot the question
       * named, and the comparison carries on.
       */
      intent = pending.intent;
      slotParams = { ...pending.params, [pending.slot]: freeText.trim() };
    } else {
      /**
       * NOTHING MATCHED, SO LOOK BEFORE SHRUGGING.
       *
       * «A1 combo» typed cold is not a question, it is a product, and the
       * catalogue is the only thing that can say so. One indexed LIKE — the
       * same query the product-search intent runs — turns the commonest
       * "stupid" answer on this screen into the right one. If the catalogue
       * has never heard of it either, THEN the menu.
       */
      /**
       * ONLY A STRONG MATCH. The search engine forgives typos and ranks
       * partial matches, which is right in the search box and wrong here: a
       * sentence nothing else read may not name a product at all, and «اوكي»,
       * «منو انت» and «كم الساعة هسه» each half-match something on a real
       * shelf. A card is shown only when the identifier lane answered it
       * exactly or every word reaches it without a forgiven typo; otherwise
       * the menu, as before the search engine.
       */
      if (!ownedPrinter && isLikelyCatalogueLookup(freeText) && !tooShortToLookUp(stripForLookup(freeText))) {
        const found = await handleProductSearch(c, {}, freeText, loc, { strong: true });
        if (found.cards?.length) {
          // «بكم PLA؟» found its product: it is still the price question it was asked as.
          const asked = askedAs(freeText);
          return send(withFollowups(asked ? { ...found, intent: asked } : found, loc));
        }
      }
      /**
       * CLAUDE, BEFORE THE MENU (owner, 2026-11-18; DECISIONS row 348). Only
       * here — after the rules, the pending slot and the strong catalogue
       * lookup all came back empty — and only when the owner's switch, the
       * caps and the language allow (`consultClaude`). It either answers in
       * its own words (with cards only for products its search returned) or
       * hands the turn to one of the handlers below, which keep their own
       * sign-in and ownership checks. Anything else is the menu, as before.
       */
      // A failed code lookup already had its chance to spend a turn. Only
      // undefined means this request has not tried the provider yet.
      const ai = codeLookup === undefined ? await consultClaude(c, freeText, loc, user ?? null, body.history) : codeLookup;
      if (ai?.kind === 'reply') return send(ai.reply);
      if (ai?.kind === 'route') {
        intent = ai.route;
      } else {
        const subset = decision.shortlist.length ? decision.shortlist : undefined;
        const shopping = catalogInquiry(freeText) && !ownedPrinter && !understand(freeText).afterSale;
        return send({
          intent: 'clarify',
          text: shopping ? assistText(loc, 'catalog_hint') : tr(loc, subset ? 'clarify_multi' : 'clarify'),
          choices: menuChoices(loc, subset),
        } satisfies AssistantReply);
      }
    }
  } else {
    return send({ intent: 'clarify', text: tr(loc, 'clarify'), choices: menuChoices(loc) } satisfies AssistantReply);
  }

  /**
   * AN ORDER ID IN THE SENTENCE IS THE ANSWER TO "WHICH ORDER?".
   *
   * «وين طلبي ORD-8F21» named the order and still got a picker listing every
   * order on the account, because the id was sitting in the free text and
   * nothing looked for it. It is read from the RAW message, so the hyphen
   * survives, and it is a WEAK default: a chip that carries its own
   * `order_id`, or a pending slot that filled one, both win over it.
   *
   * It grants nothing. `ownOrder` reads `WHERE id = ? AND user_id = ?`, so an
   * id belonging to somebody else answers «لم أجد هذا الطلب في حسابك»,
   * exactly as it did before.
   */
  const spotted = freeText ? extractOrderId(freeText) : null;
  const inferred: Record<string, unknown> = spotted ? { order_id: spotted } : {};

  // A tapped chip's own params win over anything inferred or carried.
  const resolved: Record<string, unknown> = { ...inferred, ...slotParams, ...params };

  /**
   * «تحدث مع الفريق» TYPED OR TAPPED FROM THE MENU, MID-TRIAGE, is the
   * triage's own «talk» step: the ticket opens prefilled with the printer,
   * the symptom and the steps tried instead of a blank form. A GUEST gets the
   * same draft with the sign-in link (the triage's handoff step adds it), not
   * «this information is private to your account»: nothing private is read,
   * and the draft must survive the trip to the sign-in page.
   */
  if ((intent === 'open_ticket' || intent === 'human_handoff') && context.triage) {
    const viewer = viewerFor(c.env.DB, user?.id ?? null, loc);
    const turn = await handleTurn(c.env.DB, viewer, { chip: { step: 'talk' }, context }, CARD_RENDERER);
    if (turn) {
      const drafted = { ...(turn.reply as AssistReply), context: turn.context } as AssistantReply;
      return c.json({ success: true, reply: withFollowups(drafted, loc) });
    }
  }

  // A guest asking about the warranty is asking about the shop's terms, not their devices.
  if (intent === 'warranty_status' && !user) {
    return send(withFollowups(await handleWarrantyGeneral(c, loc), loc));
  }
  // A guest asking «how long is delivery to Erbil» is asking about the shop's delivery times, not an order.
  if (intent === 'delivery_estimate' && !user) {
    return send(withFollowups(await handleDeliveryGeneral(c, loc), loc));
  }

  if (ACCOUNT_INTENTS.has(intent) && !user) {
    return send(signInReply(intent, loc));
  }

  let reply: AssistantReply;
  switch (intent) {
    case 'order_status':
      reply = await handleOrderStatus(c, user!, resolved, loc);
      break;
    case 'delivery_estimate':
      reply = await handleDeliveryEstimate(c, user!, resolved, loc);
      break;
    case 'my_devices':
    case 'warranty_status':
      reply = await handleDevices(c, user!, loc, intent);
      break;
    case 'points_balance':
      reply = await handlePoints(c, user!, loc);
      break;
    case 'membership_status':
      reply = await handleMembership(c, user!, loc);
      break;
    case 'return_help':
      reply = handleReturnHelp(loc, !!user);
      break;
    case 'password_help':
      reply = handlePasswordHelp(loc, !!user);
      break;
    case 'product_search':
      // An owned printer named alone («طابعتي A1 من عندكم»): live's «لم أجد», never that printer for sale.
      // A fault told («نوزل الطابعه انسد» with nothing read) is looked up strongly (`tellsFault`, review round 5.7).
      reply = ownedPrinter
        ? { intent: 'product_search', text: tr(loc, 'search_none') }
        : await handleProductSearch(c, resolved, freeText, loc, tellsFault(freeText) ? { strong: true } : {});
      break;
    case 'compare_products':
      reply = await handleCompareProducts(c, resolved, freeText, loc);
      break;
    case 'power_usage':
      reply = await handlePowerUsage(c, resolved, freeText, loc);
      break;
    case 'policy_question':
      reply = await handlePolicyQuestion(c, resolved, loc);
      break;
    case 'open_ticket':
    case 'human_handoff':
      // Mid-triage, the prefilled draft above has already answered.
      reply = handleHandoff(intent, loc);
      break;
    case 'greeting':
      reply = { intent, text: tr(loc, 'greeting_reply'), choices: menuChoices(loc) };
      break;
    case 'thanks':
      reply = { intent, text: tr(loc, 'thanks_reply'), choices: menuChoices(loc) };
      break;
    case 'bot_identity':
      reply = handleIdentity(loc);
      break;
    case 'choose_printer':
      reply = await handleChoosePrinter(c, loc);
      break;
    case 'price_question':
    case 'stock_question':
    case 'materials_help':
      reply = await handleSubjectSearch(c, intent, resolved, freeText, loc);
      break;
    // THE SHOP'S OWN LIVE DATA ANSWERS THESE FOUR, and the published document
    // rides along as a card. Routing them straight into the policy archive
    // returned a legal preamble with no fee, no method, no address and no
    // opening hours in it — see `policyReadMore` for the whole story.
    case 'shipping_cost':
      reply = await handleShippingCost(c, loc);
      break;
    case 'payment_methods':
      reply = await handlePaymentMethods(c, loc);
      break;
    case 'offers_help':
      reply = await handleOffers(c, loc);
      break;
    case 'contact_info':
      reply = await handleContactInfo(c, loc);
      break;
    case 'wallet_help':
      reply = handleWallet(loc);
      break;
    case 'studio_help':
      reply = handleStudio(loc);
      break;
    case 'account_help':
      reply = handleAccount(loc, !!user);
      break;
    case 'cancel_order':
      reply = handleCancelOrder(loc);
      break;
    case 'printer_problem':
      // Reached only if the orchestrator declined, which a start never does.
      reply = { intent, text: tr(loc, 'clarify'), choices: menuChoices(loc) };
      break;
    case 'price_estimate':
      // Public, and the same words for everyone (§5.4); «التحدث مع الفريق» follows (`contextualChoices`).
      reply = { intent, text: tr(loc, 'price_estimate_answer') };
      break;
    case 'product_condition':
      reply = handleProductCondition(loc);
      break;
    case 'how_to_order':
      reply = handleHowToOrder(loc);
      break;
    case 'print_service':
      reply = await handlePrintService(c, user ?? null, loc);
      break;
    case 'delivery_deposit':
      reply = await handleDeliveryDeposit(c, loc);
      break;
  }
  return send(withFollowups(reply, loc));
});

// ================================================================== tickets

const TICKET_STATES = ['open', 'waiting_customer', 'waiting_staff', 'resolved'] as const;

interface TicketRow extends Record<string, unknown> {
  id: string;
  user_id: string;
  subject: string;
  order_id: string | null;
  unit_id: string | null;
  priority: number;
  state: string;
  source: string;
  assigned_staff: string | null;
  created_at: string;
  updated_at: string;
  last_customer_msg_at: string | null;
  last_staff_msg_at: string | null;
  resolved_at: string | null;
  email?: string | null;
  username?: string | null;
  message_count?: number;
}

function ticketPublic(t: TicketRow, opts: { admin?: boolean } = {}) {
  return {
    id: t.id,
    subject: t.subject,
    order_id: t.order_id,
    unit_id: t.unit_id,
    priority: t.priority,
    state: t.state,
    created_at: t.created_at,
    updated_at: t.updated_at,
    last_customer_msg_at: t.last_customer_msg_at,
    last_staff_msg_at: t.last_staff_msg_at,
    resolved_at: t.resolved_at,
    message_count: typeof t.message_count === 'number' ? t.message_count : undefined,
    ...(opts.admin
      ? {
          user_id: t.user_id,
          email: t.email ?? null,
          username: t.username ?? null,
          assigned_staff: t.assigned_staff ?? null,
          source: t.source,
          // The inbox's row (admin redesign, 2026-12-14): who, who holds it, and the last line.
          ...('customer_name' in t ? { customer_name: (t.customer_name as string | null) ?? null } : {}),
          ...('assigned_name' in t ? { assigned_name: (t.assigned_name as string | null) ?? null } : {}),
          ...('last_body' in t
            ? {
                last_line: {
                  body: typeof t.last_body === 'string' ? t.last_body.slice(0, 160) : '',
                  kind: typeof t.last_kind === 'string' && t.last_kind ? t.last_kind : 'text',
                  is_staff: Number(t.last_is_staff) === 1,
                },
              }
            : {}),
        }
      : {}),
  };
}

function messagePublic(m: Record<string, unknown>, viewerId: string) {
  // Customer-safe: staff identity stays internal; only the is_staff flag ships.
  //
  // THE KEY NEVER SHIPS — THE URL DOES. `file_key` is the R2 object name and
  // it is the thing the delivery route authorises against; handing it to a
  // client would invite somebody to compose their own `/files/<key>` for a
  // neighbouring ticket. `/files/…` is composed HERE so there is exactly one
  // spelling of a support attachment's address in the product, and the
  // delivery route in uploads.ts stays the only thing that decides who may
  // read it.
  const fileKey = typeof m.file_key === 'string' && m.file_key ? m.file_key : null;
  return {
    id: m.id,
    body: m.body,
    is_staff: !!m.is_staff,
    created_at: m.created_at,
    kind: typeof m.kind === 'string' && m.kind ? m.kind : 'text',
    file_url: fileKey ? `/files/${fileKey}` : null,
    // Only on the reader's own lines: it matches their pending bubble to what was stored.
    client_id: ownClientId(m, viewerId),
  };
}

/** The line a repeated send had already stored, and where its ticket stands now. */
const storedTicketLine = (db: D1Database, ticketId: string, senderId: string, clientId: string | null) =>
  db
    .prepare(
      `SELECT m.*, t.state AS ticket_state, t.updated_at AS ticket_updated_at
         FROM support_ticket_messages m JOIN support_tickets t ON t.id = m.ticket_id
        WHERE m.ticket_id = ? AND m.sender_id = ? AND m.client_id = ?`
    )
    .bind(ticketId, senderId, clientId)
    .first<Record<string, unknown>>();

const repeatedTicketLine = (line: Record<string, unknown>, viewerId: string) => ({
  success: true,
  message: messagePublic(line, viewerId),
  ticket_state: line.ticket_state,
  updated_at: line.ticket_updated_at,
  replayed: true,
});

/**
 * WHAT A TICKET MESSAGE MAY SAY, AND WHAT IT MAY CARRY.
 *
 * One parser for both POST handlers — the customer's and the staff's — because
 * the two used to share nothing but a copied line, and a rule enforced on one
 * door is not a rule. It answers three questions at once:
 *
 *   1. IS THERE ANYTHING HERE AT ALL. `body` was `{ min: 1 }` and that was the
 *      whole validation, which is correct while text is the only thing a
 *      message can be. An attachment-only message has no text, so the minimum
 *      moves off `body` and onto the message: text OR a file, never neither.
 *
 *   2. IS THIS FILE ACTUALLY THIS TICKET'S FILE. The key is built by
 *      `buildMediaKey` as `support/<ticket id>/<kind>/<object>.<ext>` and the
 *      upload route proved ownership of that ticket before a byte was stored.
 *      Re-checking the prefix here is what stops a caller who obtained a key
 *      for their OWN ticket from stapling it onto someone else's thread — the
 *      upload check and this check are about two different tickets, and both
 *      have to hold.
 *
 *   3. DOES THE KIND MATCH THE KEY. `kind` decides which element the client
 *      renders, and an `<img>` pointed at an mp4 is a broken bubble. It is
 *      derived from the key's own folder rather than trusted from the body, so
 *      the row cannot disagree with the object it names.
 */
function ticketMessageInput(body: Record<string, unknown>, ticketId: string): { body: string; kind: 'text' | 'image' | 'video'; fileKey: string | null } {
  const text = str(body.body, 'body', { min: 0, max: 4000, required: false });
  const rawKey = body.fileKey;
  if (rawKey === undefined || rawKey === null || rawKey === '') {
    if (!hasVisibleText(text)) throw badRequest('Message is empty');
    return { body: text, kind: 'text', fileKey: null };
  }
  if (!isSafeMediaKey(rawKey)) throw badRequest('Invalid file reference');
  const key = rawKey;
  if (!key.startsWith(`support/${ticketId}/`)) throw badRequest('That file does not belong to this ticket');
  const folder = key.split('/')[2] ?? '';
  if (folder !== 'attachments' && folder !== 'video') throw badRequest('Invalid file reference');
  return { body: text, kind: folder === 'video' ? 'video' : 'image', fileKey: key };
}

/**
 * THE KEY NAMES A FILE THAT IS ACTUALLY THERE.
 *
 * `ticketMessageInput` proves the key is shaped like this ticket's and sits in
 * a folder the upload route writes to; it cannot prove the upload happened. A
 * key built by hand — or one whose upload died half way — used to be accepted
 * and saved as a message that renders as a broken picture in both consoles
 * for ever. The order chat has asked R2 the same question since its image
 * messages shipped (worker/routes/chats.ts); a ticket now asks it too, before
 * anything is written.
 */
export async function assertAttachmentStored(c: { env: Parameters<typeof headMediaObject>[0] }, fileKey: string | null): Promise<void> {
  if (!fileKey) return;
  const head = await headMediaObject(c.env, 'private', fileKey);
  if (!head) throw badRequest('That attachment was not uploaded — attach it again', 'ATTACHMENT_NOT_FOUND');
}

supportRoutes.get('/tickets', requireAuth, async (c) => {
  const user = c.get('user')!;
  const { results } = await c.env.DB.prepare(
    `SELECT t.*, (SELECT COUNT(*) FROM support_ticket_messages m WHERE m.ticket_id = t.id) AS message_count
       FROM support_tickets t WHERE t.user_id = ? ORDER BY t.updated_at DESC LIMIT 100`
  )
    .bind(user.id)
    .all<TicketRow>();
  return c.json({ success: true, tickets: results.map((t) => ticketPublic(t)) });
});

/**
 * Ticket creation — the UI runs an explicit confirmation step and sends
 * confirm:true; anything else is refused so an accidental tap cannot file a
 * ticket. Order/device references are ownership-checked server-side.
 */
supportRoutes.post('/tickets', requireAuth, async (c) => {
  await rateLimit(c, 'support-ticket-create', 5, 3600);
  const user = c.get('user')!;
  const body = await c.req.json().catch(() => ({}));
  if (body.confirm !== true) throw badRequest('Explicit confirmation is required before creating a ticket', 'CONFIRM_REQUIRED');
  const subject = str(body.subject, 'subject', { min: 3, max: 200 });
  const message = str(body.body, 'body', { min: 5, max: 4000 });
  if (!hasVisibleText(subject) || !hasVisibleText(message)) throw badRequest('Ticket subject and message must contain text');
  const orderId = str(body.order_id, 'order_id', { max: 40, required: false }).toUpperCase();
  const unitId = str(body.unit_id, 'unit_id', { max: 40, required: false });
  const source = body.source === 'manual' ? 'manual' : 'assistant';
  const idempotencyKey = str(body.idempotencyKey, 'idempotencyKey', { min: 8, max: 80, required: false });
  /**
   * WHAT THE ASSISTANT HANDS THE TEAM (support assistant v2, 0209): the
   * photos, clips and voice notes attached in the assistant chat, and the
   * triage as closed-set values. Keys are checked for shape and ownership
   * before any I/O (worker/lib/assist/attachments.ts); the summary is read
   * with the same closed sets the desk reads it with (worker/lib/assist/handoff.ts).
   */
  const attachmentKeys = readAttachmentKeys(body.attachments, user.id);
  const handoffIn = readHandoff(body.handoff);

  if (orderId) {
    const own = await c.env.DB.prepare('SELECT id FROM orders WHERE id = ? AND user_id = ?').bind(orderId, user.id).first();
    if (!own) throw badRequest('That order was not found in your account', 'ORDER_NOT_FOUND');
  }
  if (unitId) {
    /**
     * THE BUYER, OR WHOEVER HOLDS THE PRINTER NOW.
     *
     * This read `owner_user_id = ?` and nothing else, and `owner_user_id` is
     * the BUYER. A printer that changed hands is held through its active
     * `device_registrations` row, which is exactly how the device card and
     * the formal claim route (worker/routes/devices.ts) already recognise the
     * second-hand owner — so «تواصل مع الدعم» on that very card answered the
     * person holding the machine with «That device was not found in your
     * account». Two warranty doors, disagreeing about who owns the printer.
     * A revoked registration is history, not a holder.
     */
    const own = await c.env.DB.prepare(
      `SELECT u.id FROM order_item_units u
         LEFT JOIN device_registrations r ON r.unit_id = u.id
        WHERE u.id = ?1 AND (u.owner_user_id = ?2 OR (r.user_id = ?2 AND r.revoked_at IS NULL))
        LIMIT 1`
    )
      .bind(unitId, user.id)
      .first();
    if (!own) throw badRequest('That device was not found in your account', 'UNIT_NOT_FOUND');
  }

  /**
   * A DATABASE BEFORE 0209 still takes a plain ticket. Attachments are then
   * refused by name rather than dropped (the customer would believe the team
   * has the photo), and the summary, which is staff convenience, is left out.
   */
  const ticketCols = attachmentKeys.length || handoffIn ? await tableColumns(c.env.DB, 'support_tickets', ['handoff_summary']) : null;
  const assistSchema = !!ticketCols?.has('handoff_summary');
  if (attachmentKeys.length && !assistSchema) {
    throw badRequest('Attachments cannot be sent with a ticket yet — send the ticket without them', 'ATTACHMENTS_UNAVAILABLE');
  }
  const attachments = await checkStoredAttachments(c.env, user.id, attachmentKeys);
  const handoff = handoffIn && assistSchema ? { ...handoffIn, attachments: attachments.length } : null;

  // REAL PRO priority snapshot: eligible active PRO, unless an active
  // restriction case gates the priorityService benefit.
  const tier = await getTierStatus(c.env.DB, user.id);
  const priority = benefits.priorityService(tier) ? 1 : 0;

  /**
   * ONE CONFIRMATION, ONE TICKET — the warranty claim's rule, on the ticket
   * door the device card opens.
   *
   * A ticket carrying a device is announced to the Warranty topic below, and
   * the owner's report of that topic is «تكرار الطلب عند الإرسال أكثر من مرة».
   * `rateLimit` above allows five an hour, which is a flood limit and not an
   * identity: a POST that committed while the phone's deadline fired came back
   * as «خطأ في الشبكة», the customer pressed «تأكيد وإرسال» again — the
   * reasonable thing to do — and staff got two tickets about one printer.
   *
   * The id is DERIVED from the caller and the key the confirm step minted
   * (worker/routes/devices.ts writes the full argument for the claim), so the
   * primary key is the per-user replay memory and `ON CONFLICT DO NOTHING`
   * closes the race between two taps. The FIRST MESSAGE's id is derived from
   * the ticket's, so a replay cannot add a second copy of it either. With no
   * key — a page still running the old bundle — the old random id and the old
   * behaviour stay.
   */
  const ticketId = idempotencyKey
    ? `tkt_${(await sha256Hex(`${user.id}\n${idempotencyKey}`)).slice(0, 20)}`
    : newId('tkt');
  const firstMessageId = idempotencyKey ? `tkm_${(await sha256Hex(`${ticketId}\nfirst`)).slice(0, 20)}` : newId('tkm');
  const now = new Date().toISOString();
  // Linked only onto the ticket THIS request writes (`now` is its created_at): a replay adds nothing.
  const linked = attachmentInsert(c.env.DB, ticketId, user.id, attachments, now);
  const [written] = await c.env.DB.batch([
    handoff
      ? c.env.DB.prepare(
          `INSERT INTO support_tickets (id, user_id, subject, order_id, unit_id, priority, state, source, created_at, updated_at, last_customer_msg_at, handoff_summary)
           VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`
        ).bind(ticketId, user.id, subject, orderId || null, unitId || null, priority, source, now, now, now, JSON.stringify(handoff))
      : c.env.DB.prepare(
          `INSERT INTO support_tickets (id, user_id, subject, order_id, unit_id, priority, state, source, created_at, updated_at, last_customer_msg_at)
           VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`
        ).bind(ticketId, user.id, subject, orderId || null, unitId || null, priority, source, now, now, now),
    c.env.DB.prepare(
      'INSERT INTO support_ticket_messages (id, ticket_id, sender_id, is_staff, body) VALUES (?, ?, ?, 0, ?) ON CONFLICT(id) DO NOTHING'
    ).bind(firstMessageId, ticketId, user.id, message),
    ...(linked ? [linked] : []),
  ]);

  const ticket = await c.env.DB.prepare('SELECT * FROM support_tickets WHERE id = ? AND user_id = ?')
    .bind(ticketId, user.id)
    .first<TicketRow>();
  // A derived id held by somebody else's row is an 80-bit collision, not a
  // replay: refused by name rather than answered with their ticket.
  if (!ticket) throw conflict('That ticket could not be recorded; please try again', 'TICKET_KEY_COLLISION');
  /**
   * A REPLAY IS SILENT, AND IT RETURNS BEFORE THE ANNOUNCEMENT. The customer is
   * shown the ticket they already have — in whatever state staff have since
   * moved it to — and the group hears about it once.
   */
  if (!written?.meta?.changes) {
    return c.json({ success: true, ticket: ticketPublic(ticket), replay: true });
  }
  // Open screens hear of it: the desk's queue, and the customer's other devices (row 390). Never its text.
  await afterResponse(c, 'ticket event', () => publishTicket(c.env, 'ticket', ticket.id, user.id));

  /**
   * THE TICKET DESK IS TOLD A TICKET EXISTS.
   *
   * It was not, by anything. A ticket opened at 23:00 sat in the admin console
   * until somebody happened to load the queue, and the customer — who had just
   * been asked to confirm explicitly that they wanted to open it — heard
   * nothing back until then. The owner's group has a «‼️ Support» topic and a
   * «🔥 Warranty support» topic precisely so that does not happen; `unit_id`
   * is what decides between them, because a ticket opened against a serialized
   * device the customer owns IS the warranty conversation.
   *
   * WHAT IS IN THE MESSAGE, AND WHAT IS NOT. The id, the subject the customer
   * typed, whether PRO priority applies (that is what reorders the queue), and
   * the order or device it hangs off. No name, no email, no phone: this lands
   * in a group chat, and whoever picks the ticket up opens it in the admin
   * panel where the identity belongs. The subject is clipped because a lock
   * screen shows one line and a 200-character subject would push the priority
   * flag off it.
   *
   * It runs after the response and cannot throw — an unreachable Telegram must
   * never turn a successfully opened ticket into an error the customer sees.
   */
  announceAfterResponse(
    c,
    ticketTopic(unitId),
    `${unitId ? '🔥' : '‼️'} ${unitId ? 'Warranty ticket' : 'Support ticket'} ${ticketId}` +
      `\nSubject: ${subject.slice(0, 120)}` +
      (priority ? '\nPriority: PRO' : '') +
      (orderId ? `\nOrder: ${orderId}` : '') +
      (unitId ? `\nDevice: ${unitId}` : '') +
      // Closed-set tokens only (a model token, a symptom key) and a count.
      (handoff ? `\nAssistant: ${[handoff.model, handoff.symptom].filter(Boolean).join(' · ')}` : '') +
      (attachments.length ? `\nAttachments: ${attachments.length}` : '') +
      `\nSource: ${source}`
  );

  // A ticket on a STORE order freezes its money — its merchant is told why (W2-E).
  if (orderId) await notifyStoreOrderComplaint(c.env, { orderId, ticketId });
  return c.json({ success: true, ticket: ticketPublic(ticket) });
});

supportRoutes.get('/tickets/:id', requireAuth, async (c) => {
  const user = c.get('user')!;
  const ticket = await c.env.DB.prepare('SELECT * FROM support_tickets WHERE id = ? AND user_id = ?')
    .bind(c.req.param('id'), user.id)
    .first<TicketRow>();
  if (!ticket) throw notFound('Ticket not found');
  const { results: messages } = await c.env.DB.prepare(
    'SELECT * FROM support_ticket_messages WHERE ticket_id = ? ORDER BY created_at ASC LIMIT 500'
  )
    .bind(ticket.id)
    .all<Record<string, unknown>>();
  // The files the assistant chat handed to this ticket; the summary stays with staff.
  const attachments = await ticketAttachments(c.env.DB, ticket.id);
  return c.json({ success: true, ticket: ticketPublic(ticket), messages: messages.map((m) => messagePublic(m, user.id)), attachments });
});

supportRoutes.post('/tickets/:id/messages', requireAuth, async (c) => {
  await rateLimit(c, 'support-ticket-msg', 30, 3600);
  const user = c.get('user')!;
  const ticket = await c.env.DB.prepare('SELECT * FROM support_tickets WHERE id = ? AND user_id = ?')
    .bind(c.req.param('id'), user.id)
    .first<TicketRow>();
  if (!ticket) throw notFound('Ticket not found');
  const body = await c.req.json().catch(() => ({}));
  const input = ticketMessageInput(body, ticket.id);
  await assertAttachmentStored(c, input.fileKey);
  const message = input.body;
  const now = new Date().toISOString();
  /**
   * THE ID AND THE TIMESTAMP ARE MINTED HERE, NOT LEFT TO THE COLUMN DEFAULT.
   *
   * The response now carries the row that was just written, because the client
   * appends it instead of re-fetching the thread. That is only honest if the
   * id and the time in the response are the id and the time in the database —
   * so `created_at` is bound explicitly rather than letting
   * `strftime(...,'now')` pick a second value nobody can see. A bubble whose
   * timestamp is a guess sorts wrongly the moment the thread is reloaded.
   */
  const msgId = newId('tkm');
  // A customer reply on a resolved ticket honestly reopens it (waiting_staff).
  const clientId = clientIdFrom(body.client_id);
  // Keep ordinary repeated replies, but stop a fourth identical line on the
  // same ticket within 30 seconds. A staff response starts a new turn.
  // Use the indexed ticket/time range inside
  // the insert so simultaneous sends share one decision. A known client_id
  // still reaches the unique constraint and the normal outbox replay path.
  const since = new Date(Date.parse(now) - 30_000).toISOString();
  const repeat = await onceByClientId(
    clientId,
    async (withId) => {
      const [written] = await c.env.DB.batch([
        c.env.DB.prepare(
          `INSERT INTO support_ticket_messages (id, ticket_id, sender_id, is_staff, body, kind, file_key, created_at${withId ? ', client_id' : ''})
           SELECT ?1, ?2, ?3, 0, ?4, ?5, ?6, ?7${withId ? ', ?9' : ''}
           WHERE NOT EXISTS (
             SELECT 1 FROM support_ticket_messages
              WHERE ticket_id = ?2 AND created_at >= ?8 AND sender_id = ?3 AND is_staff = 0
                AND body = ?4 AND file_key IS ?6
                AND rowid > COALESCE((SELECT MAX(staff.rowid) FROM support_ticket_messages staff
                                      WHERE staff.ticket_id = ?2 AND staff.created_at >= ?8 AND staff.is_staff = 1), 0)
              LIMIT 1 OFFSET 2
           )${withId ? ' OR EXISTS (SELECT 1 FROM support_ticket_messages WHERE ticket_id = ?2 AND sender_id = ?3 AND client_id = ?9)' : ''}`
        ).bind(msgId, ticket.id, user.id, message, input.kind, input.fileKey, now, since, ...(withId ? [clientId] : [])),
        c.env.DB.prepare(
          `UPDATE support_tickets SET state = 'waiting_staff', updated_at = ?, last_customer_msg_at = ?, resolved_at = NULL, resolved_by = NULL
            WHERE id = ? AND EXISTS (SELECT 1 FROM support_ticket_messages WHERE id = ?)`
        ).bind(now, now, ticket.id, msgId),
      ]);
      if (written.meta.changes === 0) throw tooMany();
    },
    () => storedTicketLine(c.env.DB, ticket.id, user.id, clientId)
  );
  // A repeated send is answered and nothing else: no event, no announcement, no notice, no audit row.
  if (repeat) return c.json(repeatedTicketLine(repeat, user.id));
  await afterResponse(c, 'ticket event', () => publishTicket(c.env, 'ticket', ticket.id, user.id));

  /**
   * A REPLY IS THE EVENT THAT MOVES THE TICKET BACK TO US.
   *
   * The write above puts the ticket in `waiting_staff` and, on a ticket that
   * had been resolved, reopens it — a state change staff are supposed to act
   * on and, until now, could learn about only by reloading the queue. A
   * reopened ticket is the worst case of the two: it has already dropped off
   * the "open tickets" view somebody was watching.
   *
   * THE BODY IS DELIBERATELY NOT HERE. The customer wrote it to support, not
   * to a group chat, and it can contain anything — an address, a serial, a
   * photo description, a complaint about a named person. The line says a reply
   * arrived and on which ticket; the reply itself stays where the customer put
   * it. The same topic rule as the opening message, from the ticket's own
   * `unit_id`, so a conversation never changes topic halfway through.
   */
  /**
   * ONLY WHEN THE REPLY ACTUALLY MOVES THE TICKET — the guard the comment
   * above promised and did not have.
   *
   * `ticket.state` is read BEFORE the UPDATE, so the pre-reply state is
   * already in hand. Without this test the announcement fired on EVERY
   * customer message: the rate limit here is thirty per hour per customer, so
   * one person typing four consecutive lines into a ticket that was already
   * `waiting_staff` put four identical lines into «‼️ Support», none of them
   * telling staff anything the first had not. That is the exact failure the
   * topics were opened to end — a feed nobody reads, and then a muted topic.
   *
   * The two transitions that survive the guard are the two the comment above
   * describes: 'open' → the customer adds to a ticket staff have not answered
   * yet, and 'resolved' → a reopen, which is the worse of the two because the
   * ticket had already dropped off the queue somebody was watching.
   *
   * The SUBJECT is not repeated here. It went out with the opening message and
   * it is customer-typed free text in a group chat that gets screenshotted;
   * the ticket id is what staff paste into the admin panel anyway.
   */
  if (ticket.state !== 'waiting_staff') {
    announceAfterResponse(
      c,
      ticketTopic(ticket.unit_id),
      `${ticket.unit_id ? '🔥' : '‼️'} Customer replied on ticket ${ticket.id}` +
        (ticket.priority ? '\nPriority: PRO' : '') +
        (ticket.state === 'resolved' ? '\nThis reopens a resolved ticket' : '')
    );
  }

  /**
   * THE ROW, NOT JUST `{success:true}`.
   *
   * The client used to answer its own send by throwing the thread away and
   * asking for it again — `setThread(null)`, a spinner over every bubble, two
   * more round trips — because a bare `{success:true}` gave it nothing to
   * append. It has the row now: the same id, the same instant and the same
   * shape the GET would have returned for it, so a reply lands as one new
   * bubble under the last one.
   *
   * `ticket` carries the PRE-update state, so the state that ships is the one
   * the batch above actually wrote, spelled out rather than re-read.
   */
  return c.json({
    success: true,
    message: messagePublic(
      { id: msgId, sender_id: user.id, client_id: clientId, body: message, is_staff: 0, created_at: now, kind: input.kind, file_key: input.fileKey },
      user.id
    ),
    ticket_state: 'waiting_staff',
    updated_at: now,
  });
});

// ============================================================ admin surface

supportRoutes.use('/admin/*', requireAdmin);

/**
 * Support queue with REAL priority ordering: priority DESC then created_at
 * ASC (oldest first). Age is part of the payload so the console shows it
 * prominently — no invisible starvation of ordinary customers.
 */
supportRoutes.get('/admin/tickets', async (c) => {
  const admin = c.get('user')!;
  const stateFilter = str(c.req.query('state'), 'state', { max: 20, required: false });
  /**
   * THE INBOX'S QUESTIONS (admin redesign, 2026-12-14), all optional so the
   * old console's `?state=` reads exactly as before:
   *   state=waiting   the ball is on the desk (`open` + `waiting_staff`);
   *   assigned=me|none|<staff id>   «Mine», the unassigned, one colleague's;
   *   q=…             customer name, username, email, phone, ticket or order
   *                   id, the subject, or any line of the thread;
   *   user_id=…       one customer's tickets (the context panel);
   *   sort=waiting    longest-waiting customer line first (PRO still first);
   *   sort=recent     last changed first («Closed»);
   *   limit / offset  pages, so no ticket is out of reach (`has_more`).
   */
  const assigned = str(c.req.query('assigned'), 'assigned', { max: 64, required: false });
  const q = str(c.req.query('q'), 'q', { max: 100, required: false }).trim();
  const userId = str(c.req.query('user_id'), 'user_id', { max: 64, required: false });
  const sort = str(c.req.query('sort'), 'sort', { max: 10, required: false });
  const limit = int(c.req.query('limit'), 'limit', { min: 1, max: 200, def: 200 });
  const offset = int(c.req.query('offset'), 'offset', { min: 0, max: 100_000, def: 0 });
  const where: string[] = [];
  const params: unknown[] = [];
  if (stateFilter && (TICKET_STATES as readonly string[]).includes(stateFilter)) {
    where.push('t.state = ?');
    params.push(stateFilter);
  } else if (stateFilter === 'waiting') {
    where.push("t.state IN ('open','waiting_staff')");
  } else if (stateFilter !== 'all') {
    where.push("t.state <> 'resolved'");
  }
  if (assigned === 'me') {
    where.push('t.assigned_staff = ?');
    params.push(admin.id);
  } else if (assigned === 'none') {
    where.push('t.assigned_staff IS NULL');
  } else if (assigned) {
    where.push('t.assigned_staff = ?');
    params.push(assigned);
  }
  if (userId) {
    where.push('t.user_id = ?');
    params.push(userId);
  }
  const source = str(c.req.query('source'), 'source', { max: 12, required: false });
  if (source === 'assistant' || source === 'manual') {
    where.push('t.source = ?');
    params.push(source);
  }
  if (q) {
    const text = likePattern(q);
    const digits = q.replace(/\D/g, '');
    const phone = digits.length >= 4 ? likePattern(digits.startsWith('0') ? `964${digits.slice(1)}` : digits) : '';
    const cols = ['t.id', 't.subject', 't.order_id', 'u.email', 'u.username', 'u.name'];
    where.push(
      `(${sqlLikeClause(cols)}${phone ? ` OR ${sqlLikeClause(['u.phone_e164'])}` : ''}
        OR EXISTS (SELECT 1 FROM support_ticket_messages sm WHERE sm.ticket_id = t.id AND ${sqlLikeClause(['sm.body'])}))`
    );
    params.push(...cols.map(() => text), ...(phone ? [phone] : []), text);
  }
  const order =
    sort === 'waiting'
      ? 't.priority DESC, COALESCE(t.last_customer_msg_at, t.created_at) ASC'
      : sort === 'recent'
        ? 't.updated_at DESC, t.id'
        : 't.priority DESC, t.created_at ASC';
  const { results } = await c.env.DB.prepare(
    `SELECT t.*, u.email, u.username, u.name AS customer_name,
            COALESCE(NULLIF(a.name, ''), NULLIF(a.username, ''), a.email) AS assigned_name,
            (SELECT COUNT(*) FROM support_ticket_messages m WHERE m.ticket_id = t.id) AS message_count,
            (SELECT lm.body FROM support_ticket_messages lm WHERE lm.ticket_id = t.id ORDER BY lm.created_at DESC, lm.rowid DESC LIMIT 1) AS last_body,
            (SELECT lm.kind FROM support_ticket_messages lm WHERE lm.ticket_id = t.id ORDER BY lm.created_at DESC, lm.rowid DESC LIMIT 1) AS last_kind,
            (SELECT lm.is_staff FROM support_ticket_messages lm WHERE lm.ticket_id = t.id ORDER BY lm.created_at DESC, lm.rowid DESC LIMIT 1) AS last_is_staff
       FROM support_tickets t JOIN users u ON u.id = t.user_id
       LEFT JOIN users a ON a.id = t.assigned_staff
      WHERE ${where.length ? where.join(' AND ') : '1=1'}
      ORDER BY ${order}
      LIMIT ? OFFSET ?`
  )
    .bind(...params, limit + 1, offset)
    .all<TicketRow>();
  // The view tabs' numbers, on the first page only (one indexed read).
  const counts =
    offset === 0
      ? await c.env.DB.prepare(
          `SELECT COALESCE(SUM(CASE WHEN state IN ('open','waiting_staff') THEN 1 ELSE 0 END), 0) AS waiting,
                  COALESCE(SUM(CASE WHEN state <> 'resolved' AND assigned_staff = ? THEN 1 ELSE 0 END), 0) AS mine,
                  COALESCE(SUM(CASE WHEN state <> 'resolved' THEN 1 ELSE 0 END), 0) AS open
             FROM support_tickets`
        )
          .bind(admin.id)
          .first<{ waiting: number; mine: number; open: number }>()
      : null;
  c.header('Cache-Control', 'private, no-store');
  return c.json({
    success: true,
    tickets: results.slice(0, limit).map((t) => ticketPublic(t, { admin: true })),
    has_more: results.length > limit,
    ...(counts ? { counts: { waiting: Number(counts.waiting) || 0, mine: Number(counts.mine) || 0, open: Number(counts.open) || 0 } } : {}),
  });
});

/**
 * WHO CAN TAKE A TICKET: the shop's admins, by the name the desk shows. Only
 * ids and names — the colleague picker in the support inbox needs nothing else.
 */
supportRoutes.get('/admin/staff', async (c) => {
  const me = c.get('user')!.id;
  const { results } = await c.env.DB.prepare(
    `SELECT id, COALESCE(NULLIF(name, ''), NULLIF(username, ''), email) AS name FROM users WHERE role = 'admin' ORDER BY name COLLATE NOCASE LIMIT 200`
  ).all<{ id: string; name: string | null }>();
  c.header('Cache-Control', 'private, no-store');
  return c.json({ success: true, staff: results.map((r) => ({ id: r.id, name: String(r.name ?? r.id), me: r.id === me })) });
});

/**
 * THE CUSTOMER BESIDE THE THREAD: their latest shop orders (ids to open, the
 * state, the day — no money) and their other tickets. Read-only; the inbox's
 * context panel shows it next to /api/admin/users/:id/detail.
 */
supportRoutes.get('/admin/customers/:userId/recent', async (c) => {
  const userId = str(c.req.param('userId'), 'userId', { min: 1, max: 64 });
  const [orders, tickets, totals] = await Promise.all([
    c.env.DB.prepare('SELECT id, status, created_at FROM orders WHERE user_id = ? AND merchant_id IS NULL ORDER BY created_at DESC LIMIT 5')
      .bind(userId)
      .all<{ id: string; status: string; created_at: string }>(),
    c.env.DB.prepare('SELECT id, subject, state, created_at, updated_at FROM support_tickets WHERE user_id = ? ORDER BY created_at DESC LIMIT 10')
      .bind(userId)
      .all<{ id: string; subject: string; state: string; created_at: string; updated_at: string }>(),
    c.env.DB.prepare(
      `SELECT (SELECT COUNT(*) FROM orders WHERE user_id = ?1 AND merchant_id IS NULL) AS orders,
              (SELECT COUNT(*) FROM support_tickets WHERE user_id = ?1) AS tickets`
    )
      .bind(userId)
      .first<{ orders: number; tickets: number }>(),
  ]);
  c.header('Cache-Control', 'private, no-store');
  return c.json({
    success: true,
    orders: orders.results ?? [],
    tickets: tickets.results ?? [],
    orders_total: Number(totals?.orders) || 0,
    tickets_total: Number(totals?.tickets) || 0,
  });
});

supportRoutes.get('/admin/tickets/:id', async (c) => {
  const ticket = await c.env.DB.prepare(
    `SELECT t.*, u.email, u.username, u.name AS customer_name,
            COALESCE(NULLIF(a.name, ''), NULLIF(a.username, ''), a.email) AS assigned_name
       FROM support_tickets t JOIN users u ON u.id = t.user_id LEFT JOIN users a ON a.id = t.assigned_staff
      WHERE t.id = ?`
  )
    .bind(c.req.param('id'))
    .first<TicketRow>();
  if (!ticket) throw notFound('Ticket not found');
  const { results: messages } = await c.env.DB.prepare(
    'SELECT * FROM support_ticket_messages WHERE ticket_id = ? ORDER BY created_at ASC LIMIT 500'
  )
    .bind(ticket.id)
    .all<Record<string, unknown>>();
  /**
   * «من المساعد» — what the triage established, for the agent (0209). Read
   * again through the closed sets, labelled from the curated set in all three
   * languages, with the names of the products the customer was shown. Absent
   * on a ticket the assistant did not prepare, and on a database before 0209.
   */
  const handoff = handoffForStaff(ticket.handoff_summary ?? null);
  const shownProducts = handoff?.shown.length ? await productNames(c.env.DB, handoff.shown) : [];
  const attachments = await ticketAttachments(c.env.DB, ticket.id);
  return c.json({
    success: true,
    ticket: ticketPublic(ticket, { admin: true }),
    messages: messages.map((m) => messagePublic(m, c.get('user')!.id)),
    handoff: handoff ? { ...handoff, products: shownProducts } : null,
    attachments,
  });
});

/** Names for the desk's «products shown» line, in the catalogue's three languages. */
async function productNames(db: D1Database, ids: readonly string[]): Promise<Array<{ id: string; slug: string; name: string; name_ar: string; name_ku: string }>> {
  try {
    const { results } = await db
      .prepare(`SELECT id, slug, name, name_ar, name_ku FROM products WHERE id IN (${ids.map(() => '?').join(', ')})`)
      .bind(...ids)
      .all<{ id: string; slug: string | null; name: string | null; name_ar: string | null; name_ku: string | null }>();
    const byId = new Map((results ?? []).map((r) => [r.id, r]));
    return ids
      .map((id) => byId.get(id))
      .filter((r): r is NonNullable<typeof r> => !!r)
      .map((r) => ({ id: r.id, slug: String(r.slug ?? ''), name: String(r.name ?? ''), name_ar: String(r.name_ar ?? ''), name_ku: String(r.name_ku ?? '') }));
  } catch {
    return [];
  }
}

/** Who holds a ticket now, by id and by the name the desk shows. */
async function ticketHolder(db: D1Database, ticketId: string): Promise<{ assigned_staff: string | null; assigned_name: string | null }> {
  const row = await db
    .prepare(
      "SELECT t.assigned_staff AS id, COALESCE(NULLIF(u.name, ''), NULLIF(u.username, ''), u.email) AS name FROM support_tickets t LEFT JOIN users u ON u.id = t.assigned_staff WHERE t.id = ?"
    )
    .bind(ticketId)
    .first<{ id: string | null; name: string | null }>();
  return { assigned_staff: row?.id ?? null, assigned_name: row?.id ? (row.name ?? null) : null };
}

/** A colleague's name as the desk shows it (name, else @user, else email). */
async function staffName(db: D1Database, id: string): Promise<string | null> {
  const row = await db.prepare("SELECT COALESCE(NULLIF(name, ''), NULLIF(username, ''), email) AS name FROM users WHERE id = ?").bind(id).first<{ name: string | null }>();
  return row?.name ?? null;
}

supportRoutes.post('/admin/tickets/:id/messages', async (c) => {
  const admin = c.get('user')!;
  const ticket = await c.env.DB.prepare('SELECT * FROM support_tickets WHERE id = ?').bind(c.req.param('id')).first<TicketRow>();
  if (!ticket) throw notFound('Ticket not found');
  const body = await c.req.json().catch(() => ({}));
  const input = ticketMessageInput(body, ticket.id);
  await assertAttachmentStored(c, input.fileKey);
  const message = input.body;
  const now = new Date().toISOString();
  // The id is minted into a variable rather than inline because the
  // notification below keys its replay protection on THIS message: one reply,
  // one buzz, however many times the request is retried. It is also what the
  // response hands back, so the console appends the bubble it just sent
  // instead of reloading the thread on top of itself.
  const msgId = newId('tkm');
  const clientId = clientIdFrom(body.client_id);
  /**
   * THE FIRST STAFF REPLY TAKES THE TICKET (owner, 2026-12-15). Whoever answers
   * a ticket nobody holds becomes its holder — in the same batch as the line,
   * so a reply that is refused (or a retried one) takes nothing. The update is
   * conditional on the row still being free: two colleagues answering at once
   * leave the ticket with the one whose batch ran first, and a ticket someone
   * already holds is never moved by a reply.
   */
  let took = false;
  const repeat = await onceByClientId(
    clientId,
    async (withId) => {
      const res = await c.env.DB.batch([
        c.env.DB.prepare(
          `INSERT INTO support_ticket_messages (id, ticket_id, sender_id, is_staff, body, kind, file_key, created_at${withId ? ', client_id' : ''})
           VALUES (?, ?, ?, 1, ?, ?, ?, ?${withId ? ', ?' : ''})`
        ).bind(msgId, ticket.id, admin.id, message, input.kind, input.fileKey, now, ...(withId ? [clientId] : [])),
        c.env.DB.prepare("UPDATE support_tickets SET state = 'waiting_customer', updated_at = ?, last_staff_msg_at = ? WHERE id = ?").bind(
          now,
          now,
          ticket.id
        ),
        c.env.DB.prepare('UPDATE support_tickets SET assigned_staff = ? WHERE id = ? AND assigned_staff IS NULL').bind(admin.id, ticket.id),
      ]);
      took = Number(res[2]?.meta?.changes ?? 0) > 0;
      return res;
    },
    () => storedTicketLine(c.env.DB, ticket.id, admin.id, clientId)
  );
  // A repeated send is answered and nothing else: no event, no announcement, no notice, no audit row.
  // It names the holder as the first answer did, so a retry whose answer was lost still updates the desk.
  if (repeat) return c.json({ ...repeatedTicketLine(repeat, admin.id), ...(await ticketHolder(c.env.DB, ticket.id)) });
  await afterResponse(c, 'ticket event', () => publishTicket(c.env, 'ticket', ticket.id, ticket.user_id));
  await audit(c.env.DB, admin.id, 'support.ticket.reply', ticket.id, { chars: message.length, kind: input.kind });
  // Audited exactly as the ⋯ menu's «خذ التذكرة» is, with how it happened.
  if (took) await audit(c.env.DB, admin.id, 'support.ticket.assign', ticket.id, { from: null, to: admin.id, via: 'first_reply' });
  const holder = took ? { assigned_staff: admin.id, assigned_name: await staffName(c.env.DB, admin.id) } : await ticketHolder(c.env.DB, ticket.id);
  /**
   * THE CUSTOMER IS TOLD THEIR TICKET WAS ANSWERED.
   *
   * Until this line they were not, by anything: no in-app row, no email, no
   * WhatsApp, no Telegram. `grep -c notify worker/routes/support.ts` returned
   * ZERO. The only way to discover that support had replied was to come back
   * and look — while the site was separately offering, on the screen right
   * after the ticket was opened, to send this very news to their phone. That
   * offer was a promise no code path could keep.
   *
   * The message id and not the ticket id is the event key, inside
   * `notifySupportReply`: support may answer three times and each answer is
   * news the customer has not seen.
   *
   * `waitUntil` through the guarded accessor, and the function itself cannot
   * throw — a staff reply must be recorded whether or not anything can be
   * delivered. `c.executionCtx` throws in Hono when there is no context, which
   * is every test in this suite, so it is reached inside the try.
   */
  try {
    c.executionCtx.waitUntil(notifySupportReply(c.env, ticket.id, msgId));
  } catch {
    // No ExecutionContext on this path (a test harness, or a composed
    // context). The send is already in flight and cannot reject; there is
    // simply nothing to keep the isolate alive for.
    void notifySupportReply(c.env, ticket.id, msgId);
  }
  // The row, for the same reason the customer path returns one: the console
  // appends its own reply rather than re-fetching the thread it is looking at.
  return c.json({
    success: true,
    message: messagePublic(
      { id: msgId, sender_id: admin.id, client_id: clientId, body: message, is_staff: 1, created_at: now, kind: input.kind, file_key: input.fileKey },
      admin.id
    ),
    ticket_state: 'waiting_customer',
    updated_at: now,
    // Who holds the ticket now (the desk tells its sender when the reply made it theirs).
    ...holder,
  });
});

/**
 * «مسودة Claude» (admin redesign, 2026-12-14): a first draft of the team's
 * next line on this ticket, for the staff member's own box. Never sent, never
 * stored (worker/lib/assist/ai/staffDraft.ts). The owner's Claude switch and
 * daily budget decide whether there is one.
 */
supportRoutes.get('/admin/draft-status', async (c) => {
  c.header('Cache-Control', 'private, no-store');
  return c.json({ success: true, ...(await draftAvailable(c.env.DB)) });
});

supportRoutes.post('/admin/tickets/:id/draft', async (c) => {
  const admin = c.get('user')!;
  const ticket = await c.env.DB.prepare('SELECT id FROM support_tickets WHERE id = ?').bind(c.req.param('id')).first<{ id: string }>();
  if (!ticket) throw notFound('Ticket not found');
  const { results } = await c.env.DB.prepare(
    `SELECT body, is_staff FROM (
       SELECT body, is_staff, created_at, rowid AS r FROM support_ticket_messages WHERE ticket_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ${DRAFT_LINES_MAX}
     ) ORDER BY created_at ASC, r ASC`
  )
    .bind(ticket.id)
    .all<{ body: string | null; is_staff: number }>();
  const out = await draftStaffReply(
    c.env,
    admin.id,
    (results ?? []).map((m) => ({ from: Number(m.is_staff) === 1 ? ('staff' as const) : ('customer' as const), text: String(m.body ?? '') }))
  );
  return draftAnswer(c, out);
});

supportRoutes.patch('/admin/tickets/:id', async (c) => {
  const admin = c.get('user')!;
  const ticket = await c.env.DB.prepare('SELECT * FROM support_tickets WHERE id = ?').bind(c.req.param('id')).first<TicketRow>();
  if (!ticket) throw notFound('Ticket not found');
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  /**
   * TWO THINGS A COLLEAGUE CAN CHANGE, together or alone (admin redesign,
   * 2026-12-14): the state, and who holds the ticket (`assigned_staff`, the
   * column 0010 made and nothing wrote). A body naming neither is refused as
   * before — by the state check.
   */
  const assigning = Object.hasOwn(body, 'assigned_staff');
  const state = assigning && body.state === undefined ? null : oneOf(body.state, 'state', TICKET_STATES);
  let assignee: string | null = ticket.assigned_staff ?? null;
  if (assigning) {
    const raw = body.assigned_staff;
    if (raw === null || raw === '') assignee = null;
    else if (raw === 'me') assignee = admin.id;
    else {
      const id = str(raw, 'assigned_staff', { min: 1, max: 64 });
      const staff = await c.env.DB.prepare("SELECT id FROM users WHERE id = ? AND role = 'admin'").bind(id).first<{ id: string }>();
      if (!staff) throw badRequest('That person is not on the team', 'ASSIGNEE_NOT_STAFF');
      assignee = staff.id;
    }
  }
  const now = new Date().toISOString();
  if (state === 'resolved') {
    await c.env.DB.prepare("UPDATE support_tickets SET state = 'resolved', updated_at = ?, resolved_at = ?, resolved_by = ? WHERE id = ?")
      .bind(now, now, admin.id, ticket.id)
      .run();
  } else if (state) {
    await c.env.DB.prepare('UPDATE support_tickets SET state = ?, updated_at = ?, resolved_at = NULL, resolved_by = NULL WHERE id = ?')
      .bind(state, now, ticket.id)
      .run();
  }
  if (assigning && assignee !== (ticket.assigned_staff ?? null)) {
    await c.env.DB.prepare('UPDATE support_tickets SET assigned_staff = ? WHERE id = ?').bind(assignee, ticket.id).run();
    await audit(c.env.DB, admin.id, 'support.ticket.assign', ticket.id, { from: ticket.assigned_staff ?? null, to: assignee });
  }
  if (state) await audit(c.env.DB, admin.id, 'support.ticket.state', ticket.id, { from: ticket.state, to: state });
  /**
   * THE DESK SEES IT AT ONCE. A colleague's «resolved» used to reach another
   * screen only on its next 45 s safety read; now every open queue and thread
   * hears it (and the customer's own thread hears a state change).
   */
  if (state || assigning) {
    await afterResponse(c, 'ticket event', () => publishTicket(c.env, 'ticket', ticket.id, state ? ticket.user_id : null));
  }
  const named = assignee ? { name: await staffName(c.env.DB, assignee) } : null;
  return c.json({
    success: true,
    ticket: { id: ticket.id, state: state ?? ticket.state, assigned_staff: assignee, assigned_name: named?.name ?? null, updated_at: state ? now : ticket.updated_at },
  });
});

// --------------------------------------------------------- member console

/**
 * Member search/filter for the PRO-operations console. Returns ONLY the
 * fields the console shows — never password hashes, encrypted identity
 * fields, KYC evidence keys, or internal notes.
 *
 * THE KYC STATE IS THE KYC DESK'S (P1-02, DECISIONS row 261; acceptance 07).
 * An admin outside it (`canReviewKyc` false: an assistant without the owner's
 * KYC_REVIEW grant) gets no `kyc_state` and may not filter by it — a
 * `?kyc=submitted` list would rebuild the queue the desk's door closes — and
 * kyc_cases is never read for them.
 */
supportRoutes.get('/admin/members', async (c) => {
  const q = str(c.req.query('q'), 'q', { max: 100, required: false });
  const tier = str(c.req.query('tier'), 'tier', { max: 10, required: false });
  const status = str(c.req.query('status'), 'status', { max: 20, required: false });
  const kyc = str(c.req.query('kyc'), 'kyc', { max: 20, required: false });
  const restriction = str(c.req.query('restriction'), 'restriction', { max: 10, required: false });
  const expiryDays = int(c.req.query('expiry_days'), 'expiry_days', { min: 1, max: 365, def: 0 });
  const kycDesk = await canReviewKyc(c.env, c.get('user'));
  if (kyc && !kycDesk) throw kycReviewRefusal();

  const nowIso = new Date().toISOString();
  const inner = `
    SELECT u.id, u.email, u.username, u.name, u.created_at,
           m.tier AS m_tier, m.state AS m_state, m.expires_at AS m_expires,
           ${kycDesk ? '(SELECT k.state FROM kyc_cases k WHERE k.user_id = u.id ORDER BY k.created_at DESC LIMIT 1)' : 'NULL'} AS kyc_state,
           (SELECT COUNT(*) FROM restriction_cases r WHERE r.user_id = u.id AND r.state = 'active') AS active_restrictions,
           (SELECT COUNT(*) FROM approved_addresses a WHERE a.user_id = u.id AND a.state = 'approved') AS approved_addresses
      FROM users u
      LEFT JOIN memberships m ON m.id = (
        SELECT mm.id FROM memberships mm WHERE mm.user_id = u.id
         ORDER BY CASE mm.state WHEN 'active' THEN 0 WHEN 'prepaid_pending_launch' THEN 1 ELSE 2 END,
                  CASE mm.tier WHEN 'pro' THEN 0 ELSE 1 END,
                  mm.created_at DESC
         LIMIT 1)`;

  const conds: string[] = [];
  const params: unknown[] = [];
  if (q) {
    const like = likePattern(q);
    conds.push(`(${sqlLikeClause(['email', 'username', 'name'])})`);
    params.push(like, like, like);
  }
  if (tier === 'pro' || tier === 'prime' || tier === 'plus') {
    conds.push('m_tier = ?');
    params.push(tier);
  } else if (tier === 'free') {
    conds.push('m_tier IS NULL');
  }
  if (status === 'active') {
    conds.push("m_state = 'active' AND (m_expires IS NULL OR m_expires >= ?)");
    params.push(nowIso);
  } else if (status === 'expired') {
    conds.push("(m_state = 'expired' OR (m_state = 'active' AND m_expires < ?))");
    params.push(nowIso);
  } else if (status === 'pending_launch') {
    conds.push("m_state = 'prepaid_pending_launch'");
  } else if (status === 'none') {
    conds.push('m_tier IS NULL');
  }
  if (kyc) {
    conds.push('kyc_state = ?');
    params.push(kyc);
  }
  if (restriction === 'active') conds.push('active_restrictions > 0');
  if (expiryDays > 0) {
    conds.push("m_state = 'active' AND m_expires >= ? AND m_expires <= ?");
    params.push(nowIso, new Date(Date.now() + expiryDays * 86_400_000).toISOString());
  }

  const sql = `SELECT * FROM (${inner}) WHERE ${conds.length ? conds.join(' AND ') : '1=1'} ORDER BY created_at DESC LIMIT 100`;
  const { results } = await c.env.DB.prepare(sql).bind(...params).all<Record<string, unknown>>();
  return c.json({
    success: true,
    can_review_kyc: kycDesk,
    members: results.map((r) => ({
      id: r.id,
      email: r.email,
      username: r.username,
      name: r.name,
      created_at: r.created_at,
      tier: r.m_tier ?? 'free',
      membership_state:
        r.m_state === 'active' && typeof r.m_expires === 'string' && r.m_expires < nowIso ? 'expired' : (r.m_state ?? 'none'),
      expires_at: r.m_expires ?? null,
      ...(kycDesk ? { kyc_state: r.kyc_state ?? null } : {}),
      active_restrictions: Number(r.active_restrictions) || 0,
      has_approved_address: (Number(r.approved_addresses) || 0) > 0,
    })),
  });
});

interface RestrictionRow extends Record<string, unknown> {
  id: string;
  user_id: string;
  kind: string;
  case_type: string;
  state: string;
  reason: string;
  evidence: string;
  benefit_flags: string;
  decision: string | null;
  decision_reason: string;
  opened_by: string;
  opened_at: string;
  resolved_by: string | null;
  resolved_at: string | null;
  note: string;
}

function restrictionPublic(r: RestrictionRow) {
  const evidence = safeParse<unknown[]>(r.evidence, []);
  return {
    id: r.id,
    case_type: r.case_type || r.kind,
    kind: r.kind,
    state: r.state,
    reason: r.reason,
    evidence: evidence.filter((e): e is string => typeof e === 'string'),
    benefit_flags: safeParse<unknown[]>(r.benefit_flags, []).filter((f): f is string => typeof f === 'string'),
    decision: r.decision ?? null,
    decision_reason: r.decision_reason ?? '',
    opened_by: r.opened_by,
    opened_at: r.opened_at,
    resolved_by: r.resolved_by ?? null,
    resolved_at: r.resolved_at ?? null,
  };
}

/**
 * Member detail: subscription payment/term, identity STATE (kyc_cases read —
 * no decrypted fields, no evidence keys), benefit-eligibility context, BNPL
 * debt and live BNPL eligibility, plus restriction cases.
 *
 * IDENTITY AND ADDRESS REVIEW ARE THE KYC DESK'S (P1-02, DECISIONS row 261;
 * acceptance 07). For an admin outside it (`canReviewKyc` false) kyc_cases is
 * never read and `kyc_cases` is absent, and `approved_addresses` carries only
 * the current approved version — never a pending request, a rejected one or a
 * reviewer's reason, which is what the desk's address queue serves.
 */
supportRoutes.get('/admin/members/:userId', async (c) => {
  const userId = c.req.param('userId');
  const db = c.env.DB;
  /**
   * §11 IS AN AUTHORIZATION RULE, NOT A DISPLAY PREFERENCE.
   *
   *   «cost وجميع تفاصيل الربح متاحة فقط للمالك/الدور المالي. مساعد الأدمن
   *    العادي لا يراها في API ولا في HTML ولا في export»
   *
   * This endpoint used to be mounted behind `requireAdmin` ALONE and shipped
   * the BNPL credit limit, the outstanding debt, the available credit, every
   * ledger amount and every membership's `price_paid_iqd` to any admin — an
   * assistant included. Hiding those in the browser would have left every one
   * of them in the devtools network tab, in a saved copy of the page and in
   * any export, which is precisely what the rule's wording forbids.
   *
   * So the keys are OMITTED from the payload, exactly as the sibling profile
   * does it (`GET /api/admin/users/:id/detail` returns `can_view_financials:
   * false` with the whole `financial` key absent). The client is already
   * written for that shape: src/components/adminMemberships/types.ts types
   * every figure of money optional and the window's one `Money` call site
   * renders «محجوب» where nothing arrived, so no screen changes here.
   */
  const financial = canMoveMoney(c.env, c.get('user'));
  const kycDesk = await canReviewKyc(c.env, c.get('user'));
  const user = await db
    .prepare('SELECT id, email, username, name, role, created_at FROM users WHERE id = ?')
    .bind(userId)
    .first<Record<string, unknown>>();
  if (!user) throw notFound('User not found');

  const tierStatus = await getTierStatus(db, userId);
  const [memberships, kycCases, addresses, restrictions, bnplAccount, bnplLedger, bnplSum, ticketCount] = await Promise.all([
    db
      .prepare(
        `SELECT id, plan_id, tier, state, duration_months, price_paid_iqd, purchased_at, starts_at, expires_at, source
           FROM memberships WHERE user_id = ? ORDER BY created_at DESC LIMIT 50`
      )
      .bind(userId)
      .all<Record<string, unknown>>(),
    // Identity STATUS only — never the encrypted identity fields or evidence
    // keys — and only for the KYC desk.
    kycDesk
      ? db
          .prepare(
            `SELECT id, case_type, doc_type, state, reason, submitted_at, decided_at, retention_until, created_at
               FROM kyc_cases WHERE user_id = ? ORDER BY created_at DESC LIMIT 20`
          )
          .bind(userId)
          .all<Record<string, unknown>>()
      : null,
    kycDesk
      ? db
          .prepare(
            `SELECT id, version, state, name, address, landmark, reason, requested_at, approved_at
               FROM approved_addresses WHERE user_id = ? ORDER BY version DESC LIMIT 20`
          )
          .bind(userId)
          .all<Record<string, unknown>>()
      : db
          .prepare(
            `SELECT id, version, state, name, address, landmark, requested_at, approved_at
               FROM approved_addresses WHERE user_id = ? AND state = 'approved' ORDER BY version DESC LIMIT 1`
          )
          .bind(userId)
          .all<Record<string, unknown>>(),
    db.prepare('SELECT * FROM restriction_cases WHERE user_id = ? ORDER BY opened_at DESC LIMIT 50').bind(userId).all<RestrictionRow>(),
    db.prepare('SELECT state, credit_limit_iqd FROM bnpl_accounts WHERE user_id = ?').bind(userId).first<Record<string, unknown>>(),
    db
      .prepare('SELECT id, kind, amount_iqd, due_at, note, created_at FROM bnpl_ledger WHERE user_id = ? ORDER BY created_at DESC LIMIT 20')
      .bind(userId)
      .all<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT COALESCE(SUM(CASE kind WHEN 'charge' THEN amount_iqd WHEN 'repayment' THEN -amount_iqd ELSE amount_iqd END), 0) AS outstanding
           FROM bnpl_ledger WHERE user_id = ?`
      )
      .bind(userId)
      .first<{ outstanding: number }>(),
    db.prepare('SELECT COUNT(*) AS n FROM support_tickets WHERE user_id = ?').bind(userId).first<{ n: number }>(),
  ]);

  const gatedFlags = new Set<string>();
  for (const r of restrictions.results) {
    if (r.state === 'active') {
      for (const f of safeParse<unknown[]>(r.benefit_flags, [])) if (typeof f === 'string') gatedFlags.add(f);
    }
  }
  const bnpl = await bnplEligibility(db, userId);

  /** Drop one key rather than zero it: a 0 reads as a FACT («this member owes
   *  nothing»), which is a worse answer than «محجوب» and one the screen cannot
   *  tell apart from the truth. */
  const withoutMoney = <T extends Record<string, unknown>>(row: T, ...keys: string[]): T => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) if (!keys.includes(k)) out[k] = v;
    return out as T;
  };

  return c.json({
    success: true,
    // An alias of MONEY in this response (owner decision 2): the member's
    // wallet and membership money, never a cost.
    can_view_financials: financial,
    can_move_money: financial,
    can_review_kyc: kycDesk,
    member: {
      user: { id: user.id, email: user.email, username: user.username, name: user.name, role: user.role, created_at: user.created_at },
      // 1) Subscription payment/term — separate from everything else. The TERM
      // is operations; the PRICE PAID is revenue attributable to one account,
      // which is the same class of fact as the lifetime value §11 withholds.
      tier_status: tierStatus,
      memberships: financial
        ? memberships.results
        : memberships.results.map((m) => withoutMoney(m, 'price_paid_iqd')),
      // 2) Identity status — states only, evidence stays in the KYC reviewer
      // flow; absent outside the KYC desk.
      ...(kycCases ? { kyc_cases: kycCases.results } : {}),
      // 3) Benefit-eligibility context: independent of login/data access.
      benefit_context: {
        tier: tierStatus.tier,
        tier_active: tierStatus.active,
        gated_benefit_flags: [...gatedFlags],
        restrictable_benefits: RESTRICTABLE_BENEFITS,
        note: 'Address selection is a per-order eligibility condition, never a sanction; restrictions gate benefit computation only.',
      },
      approved_addresses: addresses.results,
      // 4) Debt — the ledger is immutable here; approval lives on the audited
      // memberships admin endpoint.
      //
      // THE SPLIT IS THE POINT. Whether the line EXISTS and whether this member
      // is ELIGIBLE are operational facts an assistant needs in order to answer
      // a customer at all. The SIZE of the line, what is owed against it, what
      // is left and every movement's amount are money.
      debt: {
        bnpl_enabled: benefits.bnpl(tierStatus),
        eligible: bnpl.eligible,
        eligibility_reason: bnpl.reason,
        account_state: bnplAccount?.state ?? 'none',
        ...(financial
          ? {
              available_iqd: bnpl.available_iqd,
              credit_limit_iqd: Number(bnplAccount?.credit_limit_iqd) || 0,
              outstanding_iqd: Number(bnplSum?.outstanding) || 0,
              ledger: bnplLedger.results,
            }
          : {
              // The ledger's KIND and DATE are operations and stay; only the
              // amount goes, so an assistant can still see that a charge was
              // made on the 3rd without seeing what it was for.
              ledger: bnplLedger.results.map((r) => withoutMoney(r, 'amount_iqd')),
            }),
      },
      // 5) Restriction cases.
      restriction_cases: restrictions.results.map(restrictionPublic),
      support_ticket_count: Number(ticketCount?.n) || 0,
    },
  });
});

/**
 * Open a restriction case. Cases gate SPECIFIC benefit flags — never orders,
 * wallet, points, warranty or support access (that separation is structural:
 * nothing here touches those tables). Audited.
 */
supportRoutes.post('/admin/members/:userId/restrictions', async (c) => {
  const admin = c.get('user')!;
  const userId = c.req.param('userId');
  const target = await c.env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(userId).first();
  if (!target) throw notFound('User not found');

  const body = await c.req.json().catch(() => ({}));
  const caseType = oneOf(body.case_type, 'case_type', RESTRICTION_CASE_TYPES);
  const evidence = str(body.evidence, 'evidence', { min: 5, max: 4000 });
  const reason = str(body.reason, 'reason', { min: 3, max: 1000 });
  const decision = oneOf(body.decision, 'decision', ['pause', 'revoke'] as const);
  const rawFlags = Array.isArray(body.benefit_flags) ? body.benefit_flags : [];
  const flags = rawFlags.filter((f: unknown): f is string => typeof f === 'string' && (RESTRICTABLE_BENEFITS as readonly string[]).includes(f));
  if (flags.length === 0) throw badRequest('Select at least one benefit flag to gate', 'FLAGS_REQUIRED');

  const id = newId('rst');
  await c.env.DB.prepare(
    `INSERT INTO restriction_cases (id, user_id, kind, case_type, state, reason, evidence, benefit_flags, decision, opened_by)
     VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)`
  )
    .bind(id, userId, CASE_TYPE_TO_KIND[caseType], caseType, reason, JSON.stringify([evidence]), JSON.stringify(flags), decision, admin.id)
    .run();
  await audit(c.env.DB, admin.id, 'restriction.open', id, { user_id: userId, case_type: caseType, decision, flags, reason });

  const row = (await c.env.DB.prepare('SELECT * FROM restriction_cases WHERE id = ?').bind(id).first<RestrictionRow>())!;
  return c.json({ success: true, case: restrictionPublic(row) });
});

/**
 * Decide on an existing case: resume (resolve — benefits return), or update
 * the gated flags/decision while active. Audited with reason.
 */
supportRoutes.patch('/admin/restrictions/:id', async (c) => {
  const admin = c.get('user')!;
  const row = await c.env.DB.prepare('SELECT * FROM restriction_cases WHERE id = ?').bind(c.req.param('id')).first<RestrictionRow>();
  if (!row) throw notFound('Restriction case not found');
  const body = await c.req.json().catch(() => ({}));
  const action = oneOf(body.action, 'action', ['resume', 'update'] as const);
  const reason = str(body.reason, 'reason', { min: 3, max: 1000 });

  if (action === 'resume') {
    if (row.state !== 'active') throw badRequest('This case is already resolved', 'ALREADY_RESOLVED');
    await c.env.DB.prepare(
      "UPDATE restriction_cases SET state = 'resolved', resolved_by = ?, resolved_at = ?, decision_reason = ? WHERE id = ? AND state = 'active'"
    )
      .bind(admin.id, new Date().toISOString(), reason, row.id)
      .run();
    await audit(c.env.DB, admin.id, 'restriction.resume', row.id, { user_id: row.user_id, reason });
  } else {
    if (row.state !== 'active') throw badRequest('Only active cases can be updated', 'NOT_ACTIVE');
    const decision = body.decision === undefined ? row.decision : oneOf(body.decision, 'decision', ['pause', 'revoke'] as const);
    let flagsJson = row.benefit_flags;
    if (body.benefit_flags !== undefined) {
      const rawFlags = Array.isArray(body.benefit_flags) ? body.benefit_flags : [];
      const flags = rawFlags.filter((f: unknown): f is string => typeof f === 'string' && (RESTRICTABLE_BENEFITS as readonly string[]).includes(f));
      if (flags.length === 0) throw badRequest('Select at least one benefit flag to gate', 'FLAGS_REQUIRED');
      flagsJson = JSON.stringify(flags);
    }
    await c.env.DB.prepare('UPDATE restriction_cases SET decision = ?, benefit_flags = ?, decision_reason = ? WHERE id = ?')
      .bind(decision, flagsJson, reason, row.id)
      .run();
    await audit(c.env.DB, admin.id, 'restriction.update', row.id, { user_id: row.user_id, decision, reason });
  }

  const updated = (await c.env.DB.prepare('SELECT * FROM restriction_cases WHERE id = ?').bind(row.id).first<RestrictionRow>())!;
  return c.json({ success: true, case: restrictionPublic(updated) });
});
