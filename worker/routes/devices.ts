/**
 * Serialized devices, per-unit warranty and warranty claims (mandate §4).
 *
 * Customer surface (/api/devices/...):
 *   GET  /mine                       registered devices with honest coverage
 *   POST /register { serial }        non-enumerating registration by serial,
 *                                    receipt number or the receipt's QR link —
 *                                    a never-linked device only by its BUYER;
 *                                    anyone else only after a release (transfer);
 *                                    a serial (or box SN) known only to the
 *                                    serial inventory (0139) is attached to the
 *                                    caller's own delivered unit of its product
 *   GET  /eligible                   the caller's delivered units not yet linked
 *   POST /units/:unitId/register     link one of those without typing a serial
 *   DELETE /units/:unitId/registration  unlink (the step before a transfer)
 *   GET  /claims                     the user's warranty claims (legacy incl.),
 *                                    each with its thread's size and whether the
 *                                    warranty team wrote since the customer looked
 *   GET  /claims/:id                 one claim + message thread (the claimant
 *                                    opening it marks the thread seen)
 *   POST /units/:unitId/claims       open a claim from an owned device
 *   POST /claims/:id/messages        thread message (customer or staff); a staff
 *                                    message notifies the claimant
 *   POST /claims/upload              private claim attachment (image/video)
 *   GET  /claim-files/*              authorized delivery of claim attachments
 *
 * Admin surface (/api/devices/admin/..., admin role, all mutations audited):
 *   GET   /admin/orders/:orderId/units      order units + serialized items
 *   GET   /admin/units?email=|user_id=|serial=|receipt=   units by customer or identifier
 *                                           (a customer's units: bought OR held)
 *   GET   /admin/units/:unitId/history     who changed this unit, when, and why
 *   POST  /admin/units/:unitId/unregister    unlink from whichever account holds it
 *   POST  /admin/orders/:orderId/units/backfill   (re)create units, idempotent
 *   POST  /admin/units/backfill-delivered  every delivered printer order with no units
 *   POST  /admin/units/:unitId/serial       assign serial (reassign = explicit)
 *   PATCH /admin/units/:unitId/delivery     correct ONE unit's delivered_at
 *   PATCH /admin/units/:unitId/warranty     change ONE unit's warranty MONTHS
 *                                           (audited; shortening needs a flag)
 *   POST  /admin/units/:unitId/replace      replacement (history preserved)
 *   GET   /admin/claims?stage=&after=      the queue, filtered in SQL, keyset-paged
 *   PATCH /admin/claims/:id                 claim workflow decisions (notifies the claimant)
 *   POST  /admin/products/:id/ops-policy    explicit serialization config
 *   *     /admin/serial-inventory/...       the pre-sale serial store (routes/serialInventory.ts)
 *
 * A serial is an identifier, not an authentication secret. ONE ACCOUNT PER
 * DEVICE: device_registrations.unit_id is the primary key, so a unit can be
 * linked to one account at a time. A device travels between accounts only
 * by being unlinked first — by the account that holds it, or by an admin
 * when that account is lost. Registration never changes who bought the unit
 * (owner_user_id) or any warranty clock.
 *
 * THE ONE ANSWER for a serial that is unknown, not yet delivered, replaced,
 * or already linked to another account: «غير موجود أو مستخدم مسبقًا / Not
 * found or already in use.» Whether the serial exists, and whose it is, are
 * exactly the facts a stranger typing serials must not learn.
 */

import { Hono } from 'hono';
import type { Context } from 'hono';
import type { AppContext } from '../lib/types';
import { safeParse } from '../lib/types';
import {
  requireAuth,
  requireAdmin,
  requireMainHost,
  HttpError,
  badRequest,
  notFound,
  forbidden,
  conflict,
  str,
  int,
  isPlatformAdmin,
} from '../lib/http';
import { newId, sha256Hex } from '../lib/crypto';
import { addMonths } from '../lib/membershipOps';
import { audit } from '../lib/audit';
import { rateLimit, rateLimitKey } from '../lib/ratelimit';
import { getTierStatus, benefits } from '../lib/entitlements';
import { activeEvent as activeWinterEvent, eventPerk } from '../lib/winterEvent';
import { RECEIPT_NO_RE } from '../lib/warranty';
import {
  effectiveDevicePolicy,
  mergeOpsPolicy,
  printerWarrantyRules,
  readOpsWarranty,
  WARRANTY_PLAN_INVALID,
} from '../lib/warrantyPlans';
import { upgradeWarranty } from '../lib/productModel';
import { isPrinterProduct, printerProductIds } from '../lib/printerIdentity';
import { chunk } from '../lib/inventory';
import { announceAfterResponse } from '../lib/adminTopicRouting';
import { notifyClaimReply, notifyClaimStage } from '../lib/engagementNotify';
import { sniff } from './uploads';
import { customerMayViewInspectionFile } from '../lib/serviceTasks';
import { getMediaObject, storeMedia } from '../lib/mediaStorage';
import {
  coverageState,
  normalizeSerial,
  maskSerial,
  createUnitsOnDelivery,
  sweepDeliveredOrdersWithoutUnits,
  recomputeUnitWindow,
  headStartUndoStatements,
  unitTotalMonths,
  effectiveClaimStage,
  effectiveClaimStageSql,
  stageToLegacyStatus,
  CLAIM_STAGES,
  CLAIM_TRANSITIONS,
  claimIsOpen,
  closedClaimSql,
  CLAIM_ALREADY_OPEN_CUSTOMER,
  CLAIM_ALREADY_OPEN_DESK,
  claimFiledColumnsInstalled,
  soldServicesOf,
  servicesSnapshots,
  unitMonthsExact,
  type ClaimStage,
  type SoldServices,
  type UnitRow,
  type WarrantySnapshotLite,
} from '../lib/deviceOps';
import { COVER_VERDICTS, claimCoverVerdicts, deskSummary, unitDeskFacts, type ClaimCover, type CoverVerdict } from '../lib/warrantyDesk';
import { likePattern } from '../lib/sqlLike';
import { linkFromInventory } from '../lib/serialInventory';
import { canonicalSerial, judgeFormat, maskedDetail, refuse as serialRefuse, serialActor, serialAssignmentsInstalled } from '../lib/serialAssignments';
import { formatAudit, ruleForUnit } from '../lib/serialRules';
import { lineDevicePolicy, serializationContext, serializedWriteVerdict } from '../lib/serialPolicy';
import { auditStatements } from '../lib/audit';
import { canViewCost, isOwner } from '../lib/adminScope';
import { assertMoneyAuthority, requireMoneyAuthority } from '../lib/moneyAuthority';
import { fence, isFenceMiss, requireSerialWrite } from '../lib/operations';
import { custodyHistory, originStartFrom, tradedInSql, unitCoverage, unitIdentity, type CustodyStep } from '../lib/deviceCustody';
import { inShopSql } from '../lib/services/myDevices';
import { tradeInV2Installed } from '../lib/tradeInSchema';
import { isLostRace } from '../lib/gifts/fence';
import { serialInventoryRoutes } from './serialInventory';
import { catalogIndexFor } from '../lib/catalogPresentation';
import { MAINTENANCE_ROOT_ID, maintenanceFor } from '../lib/printerFits';
import { warranty as WARRANTY_POLICY } from '../lib/policies/warranty';
import { careBenefitOf, careClaimsInstalled, careEntitlements, carePublic, careQuotePublic, careRefusal, claimMoneySummaries, type CareEntitlement } from '../lib/careClaims';
import { carePerksFor } from '../lib/careDraw';
import { carePartGrantsInstalled, grantsOfClaim, liveOfferCounts } from '../lib/carePartGrants';
import { partGrantViews, type PartGrantPublic } from '../lib/carePartGrantViews';
import { careApprovalPending, careVoidOnReject, mountDeviceCareRoutes, partOffersRevokeOnReject } from './deviceCare';

export const deviceRoutes = new Hono<AppContext>();
deviceRoutes.use('*', requireAuth);
// Admin device routes live under /api/devices, outside the /api/admin/* host
// guard in worker/index.ts — so they carry their own: main host only, then
// admin. A merchant subdomain never serves them, even with the shared cookie.
deviceRoutes.use('/admin/*', requireMainHost, requireAdmin);
// The serial inventory (0139): serials the shop holds before a sale.
deviceRoutes.route('/admin/serial-inventory', serialInventoryRoutes);

// The one non-enumerating answer — unknown, undelivered, replaced, or linked
// to another account all read the same. Never reveals whether the serial
// exists or whose it is. The client shows its own localized copy off the code.
export const SERIAL_NOT_FOUND_OR_IN_USE = 'غير موجود أو مستخدم مسبقًا. / Not found or already in use.';
const SERIAL_NO_MATCH = () => new HttpError(404, SERIAL_NOT_FOUND_OR_IN_USE, 'SERIAL_NOT_FOUND_OR_IN_USE');

/**
 * THE DEVICE CAME BACK TO LEVONIS (owner decision 3, 2026-10-09): a unit
 * returned or traded in is no longer its buyer's — it cannot be linked to the
 * account or claimed from it. Said to the buyer on the doors that already
 * know the unit is theirs (the unit id came from their own list); a typed
 * serial still gets the one non-enumerating answer above. The client shows
 * its own copy by code (src/lib/refusalStrings.ts).
 */
export const DEVICE_NOT_WITH_CUSTOMER_TEXT =
  'هذا الجهاز عاد إلى Levonis (باسترجاع أو استبدال)، فلا يمكن ربطه بهذا الحساب أو المطالبة عليه منه. / This device came back to Levonis (a return or a trade-in), so it cannot be linked to this account or claimed from it.';
const DEVICE_NOT_WITH_CUSTOMER = () => conflict(DEVICE_NOT_WITH_CUSTOMER_TEXT, 'DEVICE_NOT_WITH_CUSTOMER');

/**
 * What the customer typed or scanned: a serial, a receipt number
 * (WR-YYYY-MMDD-NNN), or the receipt's QR link (https://…/warranty/WR-…).
 * Returns the receipt number when the input is one, else null.
 */
export function receiptNoFrom(input: string): string | null {
  let s = input.trim();
  if (/^https?:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      s = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() ?? '');
    } catch {
      return null;
    }
  }
  s = s.toUpperCase();
  return RECEIPT_NO_RE.test(s) ? s : null;
}

/**
 * A closed claim on the `wc` alias (`closedClaimSql`, the one definition the
 * desk, the device and every money fence share — W-5). It no longer binds
 * the device to its holder.
 */
export const CLOSED_CLAIM_SQL = closedClaimSql('wc');

/**
 * An OPEN return case on a device (Services V2 plan §1.3: «one door per
 * defect»), in SQL: a case on the unit itself; or a case that names no device
 * on its line when it cannot be another device (review R2) — the line's open
 * cases and its devices on the repair desk (this one included) needing more
 * devices than the line holds. `line` and `unit` are the parameter markers.
 */
function openReturnOnUnitSql(line: string, unit: string): string {
  const open = `rc.state NOT IN ('rejected','resolved')`;
  return `(EXISTS (SELECT 1 FROM return_cases rc WHERE ${open} AND rc.unit_id = ${unit})
    OR (EXISTS (SELECT 1 FROM return_cases rc WHERE ${open} AND rc.unit_id IS NULL AND rc.order_item_id = ${line})
        AND (SELECT COALESCE(SUM(rc.qty), 0) FROM return_cases rc WHERE ${open} AND rc.order_item_id = ${line})
          + (SELECT COUNT(DISTINCT u.unit_index) FROM order_item_units u
              WHERE u.order_item_id = ${line}
                AND (u.id = ${unit} OR EXISTS (SELECT 1 FROM warranty_claims wc WHERE wc.unit_id = u.id AND NOT ${CLOSED_CLAIM_SQL})))
          > (SELECT qty FROM order_items WHERE id = ${line})))`;
}
/** W-4: a closed claim's thread takes no more messages. The client shows its own copy by code. */
const CLAIM_CLOSED = () =>
  conflict(
    'هذه المطالبة مغلقة ولا تُضاف إليها رسائل. إن عادت المشكلة فافتح مطالبة جديدة من الجهاز. / This claim is closed and takes no more messages. If the problem comes back, open a new claim from the device.',
    'CLAIM_CLOSED'
  );
const RETURN_CASE_OPEN = () =>
  conflict(
    'على هذا الجهاز طلب إرجاع مفتوح؛ يُعالَج العيب هناك. / This device has an open return case; the fault is handled there.',
    'RETURN_CASE_OPEN'
  );
/**
 * W-3 (0191, row 237): a device is followed in ONE open case at a time. The
 * open claim's id rides along only when it is the caller's own (or staff's to
 * see) — never another account's claim id. The client shows its own copy by
 * code, and offers «افتح المطالبة المفتوحة» when the id is there (support
 * otherwise). A customer cannot close a claim, so only the desk is told to.
 */
const CLAIM_ALREADY_OPEN = (claimId: string | undefined, audience: 'customer' | 'desk') =>
  new HttpError(
    409,
    audience === 'desk' ? CLAIM_ALREADY_OPEN_DESK : CLAIM_ALREADY_OPEN_CUSTOMER,
    'CLAIM_ALREADY_OPEN',
    claimId ? { claim_id: claimId } : undefined
  );
/** Another OPEN claim on the unit `unitSql` names, other than `idSql` — the one «open» (W-5). */
const otherOpenClaimOnUnitSql = (unitSql: string, idSql: string) =>
  `EXISTS (SELECT 1 FROM warranty_claims oc WHERE oc.unit_id = ${unitSql} AND oc.id <> ${idSql} AND NOT ${closedClaimSql('oc')})`;

/**
 * WHAT A CLAIM DECISION MAY SAY AT EACH STAGE (G-3): an accepted claim is
 * repaired or replaced; a rejected one is rejected or misuse. A claim still
 * being received or diagnosed carries no decision yet.
 */
const DECISIONS_AT: Record<ClaimStage, readonly string[]> = {
  received: [],
  diagnosing: [],
  approved: ['repair', 'replace'],
  repairing: ['repair', 'replace'],
  replaced: ['replace'],
  resolved: ['repair', 'replace'],
  rejected: ['reject', 'misuse'],
};
/** The decision a stage implies when none is sent and the one on the row does not fit. */
const DEFAULT_DECISION_AT: Partial<Record<ClaimStage, string>> = {
  repairing: 'repair',
  replaced: 'replace',
  rejected: 'reject',
};
/**
 * The stages that DECIDE a claim — whether the shop repairs or replaces at its
 * own cost, or refuses. Owner decision 3: an assistant receives, diagnoses,
 * replies and closes what was decided; the decision itself is a money act.
 */
const MONEY_STAGES: readonly ClaimStage[] = ['approved', 'rejected', 'replaced'];

const UNIT_COLS = `id, order_id, order_item_id, product_id, owner_user_id, unit_index,
  delivered_at, warranty_base_months, warranty_ext_months, warranty_start_at, warranty_end_at,
  policy_version, replaced_by_unit_id, replacement_of_unit_id, created_at`;

function isoOrBad(v: unknown, name: string): string {
  const s = str(v, name, { min: 4, max: 40 });
  const ms = Date.parse(s);
  if (!Number.isFinite(ms)) throw badRequest(`${name} must be an ISO-8601 timestamp`);
  if (ms < Date.parse('2015-01-01T00:00:00Z') || ms > Date.now() + 48 * 3600_000) {
    throw badRequest(`${name} is outside the plausible range`);
  }
  return new Date(ms).toISOString();
}

interface DeviceRow extends UnitRow {
  /** 0178: the unit's warranty was closed (a return); null before the migration. */
  warranty_closed_at?: string | null;
  /** Owner decision 3: when the unit was traded in to Levonis (derived), or null. */
  traded_in_at?: string | null;
  /** S-P2: a trade-in received the device (it is with the shop until handed back or completed). */
  in_shop_at?: string | null;
  registered_at?: string | null;
  revoked_at?: string | null;
  reg_user_id?: string | null;
  receipt_no?: string | null;
  receipt_status?: string | null;
  open_claims?: number | null;
  serial_raw?: string | null;
  name_snapshot?: string | null;
  image_snapshot?: string | null;
  slug?: string | null;
  p_name?: string | null;
  p_name_ar?: string | null;
  p_name_ku?: string | null;
}

function devicePublic(row: DeviceRow, opts: { admin?: boolean; viewerId?: string; history?: CustodyStep[] } = {}) {
  // A returned device reads «closed» — its dates stay on the card (§14). A
  // resale on a used listing is covered while EITHER its original warranty
  // or its used-sale cover is in force (warranty policy v4).
  const cov = unitCoverage(row, Date.now(), row.warranty_closed_at ?? null);
  const identity = unitIdentity(row.policy_version);
  const history = opts.history ?? [];
  // The day the carried warranty runs from (owner decision 3): the origin a
  // resold unit names; for a resale written before the origin was recorded,
  // the first delivery its `resale_of` custody reaches; for a warranty
  // REPLACEMENT, its own stored start (the original device's) — never the
  // replacement's delivery (`originStartFrom`).
  const originStart = identity.carried ? originStartFrom(row, history) : null;
  // The order belongs to the BUYER. A later holder (a transferred device) gets
  // the device and its coverage, never the buyer's order identifiers — the
  // orders routes would 404 them anyway, and an id is still a fact about
  // someone else's purchase.
  const buyerView = !!opts.admin || !opts.viewerId || opts.viewerId === row.owner_user_id;
  return {
    unit_id: row.id,
    order_id: buyerView ? row.order_id : null,
    order_item_id: buyerView ? row.order_item_id : null,
    unit_index: row.unit_index,
    product: {
      id: row.product_id,
      slug: row.slug ?? null,
      name: String(row.p_name ?? row.name_snapshot ?? ''),
      name_ar: String(row.p_name_ar ?? ''),
      name_ckb: String(row.p_name_ku ?? ''),
      // The snapshot column exists on every order since migration 0001. Empty
      // means the sold unit had no image; a later catalogue edit must not fill
      // that historical blank on the warranty/device screens.
      image: String(row.image_snapshot ?? ''),
    },
    serial: row.serial_raw ? (opts.admin ? row.serial_raw : maskSerial(row.serial_raw)) : null,
    delivered_at: row.delivered_at,
    registered_at: row.registered_at ?? null,
    warranty: {
      start_at: originStart ?? row.warranty_start_at,
      end_at: row.warranty_end_at,
      base_months: row.warranty_base_months,
      ext_months: row.warranty_ext_months,
      state: cov.state,
      remaining_days: cov.remaining_days,
      // Which cover the state and the days are about, and THAT cover's end:
      // the used-sale period once it outlasts the original warranty (policy
      // v4) — so a screen draws the dates the days were counted to.
      covered_via: cov.via,
      cover_end_at: cov.end_at,
      // Owner decision 3: the warranty this device carries from its first
      // sale (`carried`, from `origin_start_at`), and the used-sale cover of
      // this sale shown apart from it.
      carried: identity.carried,
      origin_start_at: originStart,
      used_sale: identity.used_sale,
    },
    traded_in_at: row.traded_in_at ?? null,
    // Dates only — no order, no person (a later holder must not learn who had it).
    history,
    replaced_by_unit_id: row.replaced_by_unit_id ?? null,
    replacement_of_unit_id: row.replacement_of_unit_id ?? null,
    // WHO HOLDS IT — admin only. `DEVICE_SELECT` has carried `reg_user_id`
    // all along, but only the serial lookup ever resolved it to a person, so
    // an admin holding an order number or a customer's email saw «مُفعَّل»
    // and a date and could not learn WHOSE account the device sits in
    // without already knowing its serial. The id travels here; the account
    // behind it is resolved by `adminUnitsWithAccounts` below.
    //
    // Gated on `admin` and nothing else: this same function answers GET
    // /mine, where a transferred device deliberately hides the buyer from
    // its later holder. A holder's identity is a fact about someone else.
    ...(opts.admin
      ? {
          registration: row.registered_at
            ? {
                user_id: row.reg_user_id ?? null,
                registered_at: row.registered_at,
                revoked_at: row.revoked_at ?? null,
              }
            : null,
        }
      : null),
    // The live warranty receipt for this unit, when one was issued: the
    // customer may open its public verification page and print it.
    receipt: row.receipt_no ? { receipt_no: row.receipt_no, status: row.receipt_status ?? 'active' } : null,
    open_claims: Number(row.open_claims ?? 0),
  };
}

/** The unit columns plus, once migration 0178 has applied, its closure (a returned device). */
async function deviceSelect(db: D1Database): Promise<string> {
  const closed = (await serialAssignmentsInstalled(db)) ? 'u.warranty_closed_at' : 'NULL AS warranty_closed_at';
  // S-P2 (§1.3, §6.14): a device a trade-in has RECEIVED is with the shop — no claim, no re-link.
  const inShop = `${inShopSql('u', await tradeInV2Installed(db))} AS in_shop_at`;
  return DEVICE_SELECT.replace('u.replacement_of_unit_id, u.created_at,', `u.replacement_of_unit_id, u.created_at, ${closed}, ${inShop},`);
}

const DEVICE_SELECT = `SELECT u.id, u.order_id, u.order_item_id, u.product_id, u.owner_user_id, u.unit_index,
            u.delivered_at, u.warranty_base_months, u.warranty_ext_months, u.warranty_start_at,
            u.warranty_end_at, u.policy_version, u.replaced_by_unit_id, u.replacement_of_unit_id, u.created_at,
            r.registered_at, r.revoked_at, r.user_id AS reg_user_id, s.serial_raw,
            wr.receipt_no, wr.status AS receipt_status, ${tradedInSql('u')} AS traded_in_at,
            (SELECT COUNT(*) FROM warranty_claims wc WHERE wc.unit_id = u.id AND NOT (${CLOSED_CLAIM_SQL})) AS open_claims,
            oi.name_snapshot, oi.image_snapshot,
            p.slug, p.name AS p_name, p.name_ar AS p_name_ar, p.name_ku AS p_name_ku
       FROM order_item_units u
       LEFT JOIN device_registrations r ON r.unit_id = u.id
       LEFT JOIN device_serials s ON s.unit_id = u.id
       LEFT JOIN warranty_receipts wr ON wr.unit_id = u.id AND wr.status = 'active'
       LEFT JOIN order_items oi ON oi.id = u.order_item_id
       LEFT JOIN products p ON p.id = u.product_id`;

/** Loads one unit with everything devicePublic needs, by unit id. */
async function loadDevice(db: D1Database, unitId: string): Promise<DeviceRow | null> {
  return db.prepare(`${await deviceSelect(db)} WHERE u.id = ?`).bind(unitId).first<DeviceRow>();
}

/** Each unit's custody, dates only (worker/lib/deviceCustody.ts). Contained: a failed read shows no history, never an error. */
async function historiesOf(db: D1Database, rows: DeviceRow[]): Promise<Map<string, CustodyStep[]>> {
  try {
    return await custodyHistory(db, rows);
  } catch (e) {
    console.error('device custody history not read', e instanceof Error ? e.message : String(e));
    return new Map();
  }
}

interface AdminAccount {
  id: string;
  email: string;
  username: string | null;
  name: string | null;
}

/** The house `IN (…)` chunk: D1 stops at 100 bound parameters, and 90 leaves
 *  the caller room for a bound value of its own. */
const ACCOUNT_IN_CHUNK = 90;

/**
 * The admin device payload, with the two accounts named: who BOUGHT the unit
 * and who HOLDS it now. One query for the whole page, not one per row.
 *
 * ADMIN ONLY, for the same reason `devicePublic` gates `registration`: these
 * are two people's identities, and the customer-facing branches of this file
 * must never carry them.
 *
 * `holder` is null for a revoked link — the row survives a release so the
 * unlink keeps a date, but a released device is held by nobody.
 */
async function adminUnitsWithAccounts(db: D1Database, rows: DeviceRow[]) {
  const ids = [...new Set(rows.flatMap((r) => [r.owner_user_id, r.reg_user_id]).filter((x) => !!x))] as string[];
  /**
   * CHUNKED AT 90, because this list is TWO ids per unit and a page of units
   * is 200 (`/admin/units?email=` binds `LIMIT 200`, and the by-order branch
   * binds no LIMIT at all). D1 refuses more than 100 bound parameters in one
   * statement — worker/lib/customerNotify.ts states the rule and five call
   * sites already obey it — so a reseller whose 200 printers sit in 100+
   * different holders' accounts would otherwise 500 the admin search that
   * exists precisely to show who holds them.
   *
   * The suite cannot catch this: node:sqlite allows 999 variables. The
   * ceiling is D1's alone.
   */
  const people: AdminAccount[] = [];
  for (const part of chunk(ids, ACCOUNT_IN_CHUNK)) {
    const { results } = await db
      .prepare(`SELECT id, email, username, name FROM users WHERE id IN (${part.map(() => '?').join(',')})`)
      .bind(...part)
      .all<AdminAccount>();
    people.push(...results);
  }
  const byId = new Map(people.map((x) => [x.id, x]));
  const person = (id: string | null | undefined): AdminAccount | null => (id ? byId.get(id) ?? null : null);
  const histories = await historiesOf(db, rows);
  // Phase 8 (DECISIONS row 364): what each device's line SOLD (warranty 0 / 12 / 24, Levo Care, the inspection),
  // its Care window, and what holds today — so «no warranty bought» never reads as an expired warranty.
  const desk = await unitDeskFacts(db, rows);
  return rows.map((r) => ({
    ...devicePublic(r, { admin: true, history: histories.get(r.id) }),
    buyer: person(r.owner_user_id),
    holder: r.reg_user_id && !r.revoked_at ? person(r.reg_user_id) : null,
    services: desk.get(r.id)?.services ?? null,
    care: desk.get(r.id)?.care ?? null,
    cover: desk.get(r.id)?.cover ?? null,
  }));
}

/**
 * Binds a unit to the caller. The PRIMARY KEY on unit_id is the one-account
 * rule; the conditional UPDATE re-activates only the caller's own revoked
 * link, so a unit held by someone else is left exactly as it was — and the
 * re-read decides what the caller is told.
 */
async function bindUnit(db: D1Database, unitId: string, userId: string) {
  await db
    .prepare(
      `INSERT INTO device_registrations (unit_id, user_id) VALUES (?, ?)
       ON CONFLICT(unit_id) DO UPDATE SET user_id = excluded.user_id, registered_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), revoked_at = NULL
         WHERE device_registrations.revoked_at IS NOT NULL OR device_registrations.user_id = excluded.user_id`
    )
    .bind(unitId, userId)
    .run();
  return db
    .prepare('SELECT user_id, registered_at, revoked_at FROM device_registrations WHERE unit_id = ?')
    .bind(unitId)
    .first<{ user_id: string; registered_at: string; revoked_at: string | null }>();
}

export interface ClaimRow extends Record<string, unknown> {
  id: string;
  user_id: string;
  order_item_id: string | null;
  unit_id: string | null;
  product_name: string;
  subject: string | null;
  description: string;
  status: string;
  stage: string | null;
  decision: string | null;
  decision_reason: string | null;
  admin_note: string;
  evidence: string | null;
  created_at: string;
  priority?: number | null;
  serial_raw?: string | null;
  email?: string | null;
  username?: string | null;
  /** 0111 — when the claimant last opened the thread. Absent before 0111. */
  customer_seen_at?: string | null;
  /** The thread's shape, on the list queries only (`CLAIM_THREAD_COLS`). */
  message_count?: number | null;
  last_message_at?: string | null;
  last_staff_message_at?: string | null;
  last_customer_message_at?: string | null;
  /** 0191 (W-1): the cover the claim was filed under — written once by the claim INSERT. NULL on older claims. */
  filed_cover_state?: string | null;
  filed_cover_via?: string | null;
  filed_cover_end_at?: string | null;
  filed_policy_version?: string | null;
  /** 0236: 'warranty' | 'care' (NULL = filed before phase 3). Absent before 0236. */
  claim_kind?: string | null;
}

/**
 * The thread's size and its last word from each side, per claim, for the
 * lists. Correlated subqueries on `claim_messages (claim_id, is_staff,
 * created_at)` (0111) — a list is at most a hundred claims, each a short
 * index range.
 */
const CLAIM_THREAD_COLS = `
            (SELECT COUNT(*) FROM claim_messages m WHERE m.claim_id = wc.id) AS message_count,
            (SELECT MAX(m.created_at) FROM claim_messages m WHERE m.claim_id = wc.id) AS last_message_at,
            (SELECT MAX(m.created_at) FROM claim_messages m WHERE m.claim_id = wc.id AND m.is_staff = 1) AS last_staff_message_at,
            (SELECT MAX(m.created_at) FROM claim_messages m WHERE m.claim_id = wc.id AND m.is_staff = 0) AS last_customer_message_at`;

/**
 * «رد جديد من الفريق» — the warranty team wrote after the customer last
 * looked. "Looked" is the later of two facts: the claimant opening the thread
 * (`customer_seen_at`, 0111) and the claimant writing in it, because answering
 * a message is proof of having read it. The second is what keeps a claim the
 * customer already replied to from lighting up just because the column is new
 * and every row reads NULL. ISO-8601 in one format on both sides, so the
 * strings compare in time order.
 */
export function claimHasUnreadStaffReply(row: Pick<ClaimRow, 'last_staff_message_at' | 'customer_seen_at' | 'last_customer_message_at'>): boolean {
  const staff = row.last_staff_message_at ?? '';
  if (!staff) return false;
  const seen = [row.customer_seen_at ?? '', row.last_customer_message_at ?? ''].reduce((a, b) => (a > b ? a : b), '');
  return staff > seen;
}

export function claimPublic(row: ClaimRow, opts: { admin?: boolean } = {}) {
  const evidenceKeys = safeParse<unknown[]>(row.evidence, []).filter((k): k is string => typeof k === 'string');
  const thread =
    row.message_count === undefined
      ? null
      : {
          message_count: Number(row.message_count ?? 0),
          last_message_at: row.last_message_at ?? null,
          last_staff_message_at: row.last_staff_message_at ?? null,
          // The claimant's own unread marker. On the admin queue the same
          // fact reads the other way round — the customer spoke last — which
          // is what `awaiting_staff` says.
          ...(opts.admin
            ? { awaiting_staff: !!row.last_customer_message_at && (row.last_customer_message_at ?? '') > (row.last_staff_message_at ?? '') }
            : { unread: claimHasUnreadStaffReply(row) }),
        };
  return {
    id: row.id,
    unit_id: row.unit_id,
    order_item_id: row.order_item_id,
    subject: row.subject || row.product_name,
    product_name: row.product_name,
    description: row.description,
    stage: effectiveClaimStage(row.stage, row.status),
    // Whether the claim is still open (W-5): the server's one answer, so a
    // screen never keeps its own list of closed stages. A closed claim's
    // thread takes no more messages (W-4).
    open: claimIsOpen(row.stage, row.status),
    legacy_status: row.status,
    // Phase 3 (0236): 'warranty' or 'care'; a claim filed before it (or a database without it) reads 'warranty'.
    claim_kind: row.claim_kind === 'care' ? 'care' : 'warranty',
    decision: row.decision ?? null,
    decision_reason: row.decision_reason ?? '',
    admin_note: row.admin_note ?? '',
    evidence: evidenceKeys.map((key) => ({ key, url: `/api/devices/claim-files/${key}` })),
    created_at: row.created_at,
    // W-1 (policy 5.16 counts «the date the claim was filed»): the cover the
    // claim was filed under, as recorded by its INSERT — never recomputed from
    // today's clock. Null for a claim filed before 0191: nothing pretends to
    // know what its cover was.
    coverage_at_filing: row.filed_cover_state
      ? {
          state: row.filed_cover_state,
          via: row.filed_cover_via ?? null,
          end_at: row.filed_cover_end_at ?? null,
          policy_version: row.filed_policy_version ?? null,
        }
      : null,
    priority: Number(row.priority ?? 0) === 1,
    serial: row.serial_raw ? (opts.admin ? row.serial_raw : maskSerial(row.serial_raw)) : null,
    ...(thread ?? {}),
    ...(opts.admin ? { user_id: row.user_id, email: row.email ?? null, username: row.username ?? null } : {}),
  };
}

/**
 * Work that must outlive the response — a customer notification — through
 * the guarded accessor. `c.executionCtx` throws in Hono when there is no
 * context (a test harness, a composed request); the promise is started first,
 * so it runs either way, and every function handed here is total.
 */
function afterResponse(c: Context<AppContext>, work: Promise<void>): void {
  try {
    c.executionCtx.waitUntil(work);
  } catch {
    // No ExecutionContext on this path. The work is already in flight and
    // cannot reject; there is simply nothing to keep the isolate alive for.
  }
}

// ================================================================ customer

deviceRoutes.get('/mine', async (c) => {
  const user = c.get('user')!;
  const { results } = await c.env.DB.prepare(
    `${await deviceSelect(c.env.DB)}
      WHERE r.user_id = ? AND r.revoked_at IS NULL
        -- Owner decision 3: a device traded in to Levonis is no longer the
        -- holder's, even where a trade-in completed before its link was revoked.
        AND ${tradedInSql('u')} IS NULL
      ORDER BY r.registered_at DESC
      LIMIT 100`
  )
    .bind(user.id)
    .all<DeviceRow>();
  const histories = await historiesOf(c.env.DB, results);
  const tier = await getTierStatus(c.env.DB, user.id);
  // 0148 — «مواد الصيانة المتوافقة»: each device's MODEL (a used unit reads as
  // its model) and how many maintenance parts fit it, so the card offers the
  // link only when there is something behind it.
  const maintenance = await maintenanceFor(
    c.env.DB,
    results.map((r) => String(r.product_id ?? '')).filter(Boolean)
  );
  const idx = maintenance.size ? await catalogIndexFor(c.env.DB).catch(() => null) : null;
  // Phase 3 (DECISIONS row 347): each device's Levo Care — its window, what is left, the terms bought.
  // null on a device without Care, and on every device of a database without 0236.
  // A device the user transferred away (still linked, owned by someone else) shows no Care: Care is the holder's.
  const held = results.filter((r) => r.owner_user_id === user.id);
  const care: Map<string, CareEntitlement> = held.length && (await careClaimsInstalled(c.env.DB)) ? await careEntitlements(c.env.DB, held.map((r) => r.id)) : new Map();
  // Phase 5b (DECISIONS row 359): what else Levo Care includes — until when the weekly coupons run, and this
  // month's draw. null without a Care in force; a failed read never costs the page its devices.
  const carePerks = care.size
    ? await carePerksFor(c.env.DB, user.id, care).catch((e) => {
        console.error('care perks not read', e instanceof Error ? e.message : String(e));
        return null;
      })
    : null;
  return c.json({
    success: true,
    devices: results.map((r) => {
      const m = r.product_id ? maintenance.get(String(r.product_id)) : undefined;
      return {
        ...devicePublic(r, { viewerId: user.id, history: histories.get(r.id) }),
        transferred: r.owner_user_id !== user.id,
        maintenance: m ? { printer_slug: m.slug, count: m.count } : null,
        care: r.owner_user_id === user.id ? carePublic(care.get(r.id)) : null,
      };
    }),
    care_perks: carePerks,
    maintenance_path: idx?.byId.has(MAINTENANCE_ROOT_ID) ? `${idx.path(MAINTENANCE_ROOT_ID)}/all` : null,
    // The PRO membership's warranty perk: priority service on claims. Read
    // here so the page can say it without a second request.
    priority_service: benefits.priorityService(tier),
    tier: { tier: tier.tier, active: tier.active },
  });
});

/**
 * The caller's own delivered units that are not linked to any account — the
 * "add from my previous orders" list. A unit another account holds is shown
 * as such (the buyer knows they gave it away; nothing about the holder is
 * revealed) so the list does not silently omit a device they paid for.
 */
deviceRoutes.get('/eligible', async (c) => {
  const user = c.get('user')!;
  // 0178: a device that came back (its unit closed by a return) is no longer
  // the buyer's to add — the shop holds it again.
  const open = (await serialAssignmentsInstalled(c.env.DB)) ? 'AND u.warranty_closed_at IS NULL' : '';
  const { results } = await c.env.DB.prepare(
    `${await deviceSelect(c.env.DB)}
      WHERE u.owner_user_id = ? AND u.delivered_at IS NOT NULL AND u.replaced_by_unit_id IS NULL ${open}
        -- Owner decision 3: a device traded in to Levonis is the shop's again.
        AND ${tradedInSql('u')} IS NULL
        -- "not actively linked by me" — spelled out, because NOT (NULL = ?)
        -- is NULL in SQL and would drop every never-linked unit.
        AND (r.unit_id IS NULL OR r.revoked_at IS NOT NULL OR r.user_id <> ?)
      ORDER BY u.delivered_at DESC, u.unit_index ASC
      LIMIT 100`
  )
    .bind(user.id, user.id)
    .all<DeviceRow>();
  const histories = await historiesOf(c.env.DB, results);
  return c.json({
    success: true,
    units: results.map((r) => ({
      ...devicePublic(r, { history: histories.get(r.id) }),
      linked_elsewhere: !!(r.reg_user_id && r.reg_user_id !== user.id && !r.revoked_at),
    })),
  });
});

deviceRoutes.post('/register', async (c) => {
  // Two limits: per account (the signed-in customer) and per address, so a
  // stranger cannot rotate accounts to walk serials. Both answers are the
  // same 429; both are generous for a person typing their own devices.
  await rateLimit(c, 'serial-register', 10, 600);
  await rateLimit(c, 'serial-register-ip', 40, 600, rateLimitKey('serial-register-ip', null, c.req.header('CF-Connecting-IP') || 'unknown'));
  const user = c.get('user')!;
  const body = await c.req.json().catch(() => ({}));
  const input = str(body.serial, 'serial', { min: 4, max: 300 });

  // A receipt number (typed, or scanned off the receipt's QR link) names the
  // unit through its LIVE receipt; anything else is read as a serial.
  const receiptNo = receiptNoFrom(input);
  let unitId: string | null = null;
  let inventoryLinked = false;
  if (receiptNo) {
    const rec = await c.env.DB.prepare("SELECT unit_id FROM warranty_receipts WHERE receipt_no = ? AND status = 'active'")
      .bind(receiptNo)
      .first<{ unit_id: string | null }>();
    unitId = rec?.unit_id ?? null;
  } else {
    const norm = normalizeSerial(input);
    if (norm.length < 4) throw SERIAL_NO_MATCH();
    const ser = await c.env.DB.prepare('SELECT unit_id FROM device_serials WHERE serial_norm = ?').bind(norm).first<{ unit_id: string }>();
    unitId = ser?.unit_id ?? null;
    if (!unitId) {
      // Not on any unit yet: the serial inventory (0139) may know it — the
      // box the shop recorded before the sale. It attaches the serial to the
      // CALLER'S OWN delivered unit of that product, or refuses; a box SN
      // resolves to its product serial. Every refusal reads as the one answer
      // below; the reason is kept for the manual review the page offers.
      const inv = await linkFromInventory(c.env.DB, user.id, norm);
      if (inv.kind === 'attached') {
        inventoryLinked = true;
        unitId = inv.unit_id;
        await audit(c.env.DB, user.id, 'device.serial_assign', inv.unit_id, { by: 'inventory', serial_norm: inv.serial_norm });
      } else if (inv.kind === 'resolved') {
        unitId = inv.unit_id;
      } else if (inv.serial_norm) {
        await audit(c.env.DB, user.id, 'serial_inventory.link_refused', inv.serial_norm, { reason: inv.reason });
      }
    }
  }
  // The same database work whether or not a unit matched, so a foreign serial
  // that exists and one that does not take the same time to refuse.
  const row = await loadDevice(c.env.DB, unitId ?? '');

  // Unknown, undelivered, replaced, held by another account, OR never released
  // by its buyer → the SAME answer. The holder, the buyer and the order are
  // never revealed.
  // A unit whose warranty was closed (the device came back on a return, 0178)
  // answers exactly like a serial that matches nothing.
  // A unit TRADED IN to Levonis (owner decision 3) is no longer anyone's to
  // take by typing its serial or receipt — the trader's included: its warranty
  // stays with the device for its next buyer, and only that sale links it.
  // S-P2 (review F-5): a device the shop RECEIVED for a trade-in is the shop's until it is handed
  // back — no account takes it by serial meanwhile (the completion would then find it linked elsewhere).
  if (!unitId || !row || !row.delivered_at || row.replaced_by_unit_id || row.warranty_closed_at || row.traded_in_at || row.in_shop_at) throw SERIAL_NO_MATCH();
  // A device that was never linked belongs to the account that bought it. A
  // stranger may take a device only after its holder — or an admin — RELEASED
  // it (a revoked registration), which is the transfer the owner described.
  // Receipt numbers are sequential and serials follow factory patterns, so a
  // typed number alone must never be enough to take a device its buyer never
  // let go of, nor to read the buyer's receipt through it.
  const released = !!row.reg_user_id && !!row.revoked_at;
  if (row.owner_user_id !== user.id && !released) throw SERIAL_NO_MATCH();
  if (row.reg_user_id && row.reg_user_id !== user.id && !row.revoked_at) throw SERIAL_NO_MATCH();

  // Idempotent. Registration NEVER touches warranty dates: an expired device
  // registers with an honest expired state, a duplicate registration returns
  // the existing one, and a device whose previous holder unlinked it is
  // linked to its new holder — the transfer the owner asked for.
  const alreadyMine = row.reg_user_id === user.id && !row.revoked_at;
  const reg = await bindUnit(c.env.DB, row.id, user.id);
  if (!reg || reg.user_id !== user.id || reg.revoked_at) throw SERIAL_NO_MATCH();
  if (!alreadyMine) {
    await audit(c.env.DB, user.id, 'device.register', row.id, {
      by: receiptNo ? 'receipt' : inventoryLinked ? 'inventory' : 'serial',
      transferred: row.owner_user_id !== user.id,
    });
  }

  const fresh = (await loadDevice(c.env.DB, row.id)) ?? row;
  const history = (await historiesOf(c.env.DB, [fresh])).get(fresh.id);
  return c.json({
    success: true,
    device: { ...devicePublic(fresh, { viewerId: user.id, history }), transferred: fresh.owner_user_id !== user.id },
    already_registered: alreadyMine,
  });
});

/** Link one of the caller's OWN delivered units without typing its serial. */
deviceRoutes.post('/units/:unitId/register', async (c) => {
  await rateLimit(c, 'unit-register', 30, 600);
  const user = c.get('user')!;
  const row = await loadDevice(c.env.DB, c.req.param('unitId'));
  // Only the buyer may use this path: the unit id came from their own list.
  if (!row || row.owner_user_id !== user.id) throw notFound('Device not found on your account');
  if (!row.delivered_at) throw badRequest('This device is not delivered yet — it can be linked after delivery', 'NOT_DELIVERED');
  if (row.replaced_by_unit_id) throw badRequest('This device was replaced — the replacement carries the coverage', 'UNIT_REPLACED');
  // Owner decision 3: a device that came back — traded in, or returned (its
  // unit closed, 0178) — is the shop's again; its buyer cannot re-link it.
  if (row.traded_in_at || row.in_shop_at || row.warranty_closed_at) throw DEVICE_NOT_WITH_CUSTOMER();
  if (row.reg_user_id && row.reg_user_id !== user.id && !row.revoked_at) {
    // The buyer already knows this device exists; saying WHY it cannot be
    // linked is honest, and still names nobody.
    throw conflict('This device is linked to another account. That account must unlink it first, or support can.', 'LINKED_ELSEWHERE');
  }
  const alreadyMine = row.reg_user_id === user.id && !row.revoked_at;
  const reg = await bindUnit(c.env.DB, row.id, user.id);
  if (!reg || reg.user_id !== user.id || reg.revoked_at) throw conflict('This device is linked to another account.', 'LINKED_ELSEWHERE');
  if (!alreadyMine) await audit(c.env.DB, user.id, 'device.register', row.id, { by: 'order' });
  const fresh = (await loadDevice(c.env.DB, row.id)) ?? row;
  const history = (await historiesOf(c.env.DB, [fresh])).get(fresh.id);
  return c.json({ success: true, device: { ...devicePublic(fresh, { history }), transferred: false }, already_registered: alreadyMine });
});

/**
 * Unlink — the step before a transfer. Only the account that holds the
 * device may do it, and not while a claim on it is still open: a claim is a
 * conversation about THIS holder's device, and handing the device on
 * mid-claim would leave it about nobody's.
 */
deviceRoutes.delete('/units/:unitId/registration', async (c) => {
  const user = c.get('user')!;
  const row = await loadDevice(c.env.DB, c.req.param('unitId'));
  if (!row || row.reg_user_id !== user.id || row.revoked_at) throw notFound('Device not found on your account');
  if (Number(row.open_claims ?? 0) > 0) {
    throw conflict('This device has an open warranty claim — it can be unlinked once the claim is closed', 'CLAIM_OPEN');
  }
  const res = await c.env.DB.prepare(
    `UPDATE device_registrations SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE unit_id = ? AND user_id = ? AND revoked_at IS NULL`
  )
    .bind(row.id, user.id)
    .run();
  if (res.meta.changes === 0) throw notFound('Device not found on your account');
  await audit(c.env.DB, user.id, 'device.unregister', row.id, { by: 'holder' });
  return c.json({ success: true });
});

// ----------------------------------------------------------------- claims

/**
 * «مطالباتي». Each claim carries its thread's size and whether the warranty
 * team wrote since the customer last looked, so the card can SAY that tapping
 * it opens a conversation and that a new answer is waiting in it — the owner
 * found neither: «لا يوجد هنالك توضيح أو زر معين يظهر أن عند الضغط على
 * مطالباتي … تفتح المحادثة».
 */
deviceRoutes.get('/claims', async (c) => {
  const user = c.get('user')!;
  const { results } = await c.env.DB.prepare(
    `SELECT wc.*, s.serial_raw,${CLAIM_THREAD_COLS}
       FROM warranty_claims wc
       LEFT JOIN device_serials s ON s.unit_id = wc.unit_id
      WHERE wc.user_id = ?
      ORDER BY wc.created_at DESC
      LIMIT 100`
  )
    .bind(user.id)
    .all<ClaimRow>();
  // Phase 5 (0243): how many live Care part offers wait on each claim (0 without the table).
  const offers = await liveOfferCounts(c.env.DB, results.map((r) => r.id));
  return c.json({ success: true, claims: results.map((r) => ({ ...claimPublic(r), part_offers_live: offers.get(r.id) ?? 0 })) });
});

async function loadClaimAuthorized(c: Context<AppContext>, claimId: string) {
  const user = c.get('user')!;
  const claim = await c.env.DB.prepare(
    `SELECT wc.*, s.serial_raw, u.email, u.username
       FROM warranty_claims wc
       LEFT JOIN device_serials s ON s.unit_id = wc.unit_id
       LEFT JOIN users u ON u.id = wc.user_id
      WHERE wc.id = ?`
  )
    .bind(claimId)
    .first<ClaimRow>();
  if (!claim) throw notFound('Claim not found');
  if (claim.user_id !== user.id && !isPlatformAdmin(c)) throw notFound('Claim not found');
  return { claim, isAdmin: isPlatformAdmin(c) };
}

deviceRoutes.get('/claims/:id', async (c) => {
  const { claim, isAdmin } = await loadClaimAuthorized(c, c.req.param('id'));
  // Stamped BEFORE the thread is read, so a staff message that lands while
  // this request is in flight is later than the stamp and stays «جديد».
  const seenAt = new Date().toISOString();
  // Phase 5 (0243): a staff message may carry a Care part offer; a database without the column reads none.
  const partCol = (await carePartGrantsInstalled(c.env.DB)) ? ', part_grant_id' : '';
  const [{ results: messages }, unit] = await Promise.all([
    c.env.DB.prepare(`SELECT id, sender_id, is_staff, body, file_key, created_at${partCol} FROM claim_messages WHERE claim_id = ? ORDER BY created_at ASC LIMIT 500`)
      .bind(claim.id)
      .all<Record<string, unknown>>(),
    claim.unit_id
      ? c.env.DB.prepare(`SELECT ${UNIT_COLS} FROM order_item_units WHERE id = ?`).bind(claim.unit_id).first<UnitRow>()
      : Promise.resolve(null),
  ]);
  // Covered while the original warranty OR a used-sale cover is in force (policy v4).
  const cov = unit ? unitCoverage(unit) : null;
  // Phase 3: the device's Levo Care on the day the claim was filed, and the claim's Care quote
  // (never what the claim cost the shop). null on a database without 0236.
  let careBlock: { entitlement: ReturnType<typeof carePublic>; quote: ReturnType<typeof careQuotePublic>; part_grants: PartGrantPublic[] } | null = null;
  if (claim.unit_id && (await careClaimsInstalled(c.env.DB))) {
    const filedAt = Date.parse(claim.created_at);
    const [ents, benefit, grants] = await Promise.all([
      careEntitlements(c.env.DB, [claim.unit_id], Number.isFinite(filedAt) ? filedAt : Date.now()),
      careBenefitOf(c.env.DB, claim.id),
      grantsOfClaim(c.env.DB, claim.id),
    ]);
    const ent = ents.get(claim.unit_id);
    careBlock = {
      entitlement: carePublic(ent),
      quote: careQuotePublic(benefit, ent?.terms ?? null),
      // Phase 5: the part offers of this claim, each as a product card priced for the claimant. Never who issued it.
      part_grants: await partGrantViews(c.env.DB, grants, claim.user_id),
    };
  }
  /**
   * THE CLAIMANT HAS NOW SEEN THE THREAD — the read marker behind «رد جديد من
   * الفريق» on the claim card (0111). Only the claimant: an admin opening a
   * customer's thread is not the customer reading it.
   *
   * Contained: a database a deploy reached before 0111 has no such column,
   * and the one thing that must not happen is a customer being unable to
   * open their own claim because a badge could not be cleared.
   */
  if (claim.user_id === c.get('user')!.id) {
    try {
      await c.env.DB.prepare('UPDATE warranty_claims SET customer_seen_at = ? WHERE id = ?').bind(seenAt, claim.id).run();
    } catch (e) {
      console.error('claim seen marker not written for', claim.id, e instanceof Error ? e.message : String(e));
    }
  }
  return c.json({
    success: true,
    claim: claimPublic(claim, { admin: isAdmin }),
    // Authorized warranty facts attached automatically — read from the unit,
    // never from client input.
    warranty_facts: unit
      ? {
          // The buyer's order id is the buyer's (and the admin's) to see; a
          // later holder gets the coverage facts alone.
          order_id: isAdmin || unit.owner_user_id === c.get('user')!.id ? unit.order_id : null,
          delivered_at: unit.delivered_at,
          warranty_end_at: unit.warranty_end_at,
          state: cov!.state,
          remaining_days: cov!.remaining_days,
          // The cover in force and its end (the used-sale period once the
          // original warranty is over — policy v4).
          covered_via: cov!.via,
          cover_end_at: cov!.end_at,
        }
      : null,
    care: careBlock,
    messages: messages.map((m) => ({
      id: m.id,
      is_staff: !!m.is_staff,
      mine: m.sender_id === c.get('user')!.id,
      body: m.body,
      file_url: typeof m.file_key === 'string' && m.file_key ? `/api/devices/claim-files/${m.file_key}` : null,
      created_at: m.created_at,
      part_grant_id: typeof m.part_grant_id === 'string' && m.part_grant_id ? m.part_grant_id : null,
      ...(isAdmin ? { sender_id: m.sender_id } : {}),
    })),
  });
});

deviceRoutes.post('/units/:unitId/claims', async (c) => {
  await rateLimit(c, 'claim-create', 10, 3600);
  const user = c.get('user')!;
  const unitId = c.req.param('unitId');
  const body = await c.req.json().catch(() => ({}));
  const subject = str(body.subject, 'subject', { min: 3, max: 200 });
  const description = str(body.description, 'description', { min: 10, max: 5000 });
  const idempotencyKey = str(body.idempotencyKey, 'idempotencyKey', { min: 8, max: 80, required: false });
  // Phase 5 (D8): the customer applies for Levo Care («ليفو كير — خصم على القطع») or files a warranty fault.
  const kindRaw = body.kind === undefined || body.kind === null || body.kind === '' ? 'warranty' : body.kind;
  if (kindRaw !== 'warranty' && kindRaw !== 'care') throw badRequest("kind must be 'warranty' or 'care'");
  const careKind = kindRaw === 'care';

  // 0178: the unit's warranty was closed by a return (null before it applied).
  const closedCol = (await serialAssignmentsInstalled(c.env.DB)) ? 'u.warranty_closed_at' : 'NULL AS warranty_closed_at';
  const v2 = await tradeInV2Installed(c.env.DB);
  const unit = await c.env.DB.prepare(
    `SELECT u.id, u.order_id, u.order_item_id, u.product_id, u.owner_user_id, u.unit_index,
            u.delivered_at, u.warranty_base_months, u.warranty_ext_months, u.warranty_start_at,
            u.warranty_end_at, u.policy_version, u.replaced_by_unit_id, u.replacement_of_unit_id, u.created_at, ${closedCol},
            r.revoked_at AS reg_revoked, r.user_id AS reg_user, ${tradedInSql('u')} AS traded_in_at, ${inShopSql('u', v2)} AS in_shop_at,
            oi.name_snapshot, p.name AS p_name, p.name_ar AS p_name_ar
       FROM order_item_units u
       LEFT JOIN device_registrations r ON r.unit_id = u.id
       LEFT JOIN order_items oi ON oi.id = u.order_item_id
       LEFT JOIN products p ON p.id = u.product_id
      WHERE u.id = ?`
  )
    .bind(unitId)
    .first<UnitRow & { warranty_closed_at: string | null; reg_revoked: string | null; reg_user: string | null; traded_in_at: string | null; in_shop_at: string | null; name_snapshot: string | null; p_name: string | null; p_name_ar: string | null }>();
  // The account that HOLDS the device (its active registration) may claim on
  // it; the buyer who has not linked it yet is told to link it first; anyone
  // else sees nothing.
  const holds = !!unit && unit.reg_user === user.id && !unit.reg_revoked;
  if (!unit || (!holds && unit.owner_user_id !== user.id)) throw notFound('Device not found on your account');
  // Owner decision 3: a device traded in to Levonis is not claimed from the
  // account that traded it — its warranty goes on with the device. A device
  // RETURNED to Levonis (its warranty closed) is not claimed either, and its
  // buyer is told so (W-6): «register it first» sent them to the register
  // door, which refuses a returned device with this same answer — a loop.
  // S-P2 (§6.14): from the moment the shop RECEIVED it for a trade-in, too — until it is handed back.
  if (unit.traded_in_at || unit.in_shop_at || unit.warranty_closed_at) throw DEVICE_NOT_WITH_CUSTOMER();
  if (!holds) {
    throw badRequest('Register this device first (Warranty → Add device), then open the claim from it.', 'NOT_REGISTERED');
  }
  // Phase 5 (D8): a Care application is taken only while Levo Care is ACTIVE on the device today (its window
  // runs from delivery to the warranty's months + 12; its terms are published). Anything else is refused with
  // the state, and the customer may still file an ordinary claim.
  if (careKind) {
    if (!(await careClaimsInstalled(c.env.DB))) throw careRefusal('CARE_NOT_INSTALLED', 503);
    const ent = (await careEntitlements(c.env.DB, [unit.id])).get(unit.id);
    if (!ent || ent.state !== 'active') throw careRefusal('CARE_NOT_ACTIVE', 409, { state: ent?.state ?? 'none' });
  }
  // PRO priority service, snapshotted at creation exactly as support tickets
  // do — the one warranty perk the membership carries.
  // «مهرجان الشتاء» (DECISIONS row 386): the priority lane is a membership benefit the event gives everyone —
  // unless a restriction case gates `priorityService` on this account, as for a member.
  const [claimTier, winter] = await Promise.all([getTierStatus(c.env.DB, user.id), activeWinterEvent(c.env)]);
  const priority =
    benefits.priorityService(claimTier) || (eventPerk(winter, 'membershipFreeForAll') && !(claimTier.gated_benefits ?? []).includes('priorityService'))
      ? 1
      : 0;

  // Private attachment keys uploaded through POST /claims/upload only.
  const rawAttachments = Array.isArray(body.attachments) ? body.attachments : [];
  if (rawAttachments.length > 6) throw badRequest('At most 6 attachments per claim');
  const attachments: string[] = [];
  for (const k of rawAttachments) {
    if (typeof k !== 'string' || !k.startsWith(`claims/${user.id}/`) || k.includes('..') || k.length > 200) {
      throw badRequest('Invalid attachment reference');
    }
    attachments.push(k);
  }

  /**
   * ONE PRESS, ONE CLAIM — «مطالبة الضمان … وتتكرر عند إعادة الإرسال».
   *
   * THE SAME DEFECT AS THE GENERAL CLAIM, AND THE SAME FIX. The reasoning is
   * written out in full at POST /warranty-claims in worker/routes/profile.ts
   * and is not repeated here; what matters is that this route — the FORMAL
   * claim, the one with stages and evidence — was left with none of it.
   * `rateLimit` above permits ten claims an hour, which is a flood limit and
   * not an identity, and the overlay's own `if (busy) return` only blocks a
   * second press while the first request is still in flight. A customer whose
   * POST appeared to fail pressed send again, which is the reasonable thing to
   * do, and got two claims and two conversations about one broken printer.
   *
   * SCOPED BY USER, INSIDE THE ID ITSELF. The id is DERIVED — `wc_` plus the
   * first 20 hex digits of SHA-256 over the caller's id and the key — so the
   * caller's own id is part of the preimage and this table's PRIMARY KEY
   * already IS the per-user unique index migration 0064's guarantee requires.
   * Two accounts carrying an identical key land on two different rows. NEVER
   * hash the key on its own: that is the global uniqueness 0064 exists to
   * remove, rebuilt by hand.
   *
   * THE RACE IS CLOSED BY THE DATABASE. `ON CONFLICT(id) DO NOTHING` plus
   * `meta.changes === 0` is the entire test, so two taps that arrive in the
   * same instant cannot both win, and unlike a match on the text «UNIQUE» it
   * cannot be confused by some other constraint on the same statement.
   *
   * THE KEY IS OPTIONAL, which is a deployment fact rather than a choice: a
   * caller that sends none keeps the old random id and the old behaviour, and
   * requiring it would 400 every browser still running the page it shipped
   * with. The other half lives in the overlay — mint ONE key per OPEN of the
   * form, never per mount — because a key that outlives the overlay would
   * replay the first claim instead of recording a genuine SECOND claim on the
   * same printer, which is worse than the duplicate it removes.
   *
   * WHAT A REPLAY COSTS, SAID PLAINLY. The stored claim wins: the `subject`,
   * `description` and `attachments` on the retry are NOT written over it. That
   * is the right trade — the alternative is a request that can rewrite a claim
   * staff may already have read, replied to and moved a stage on, from a form
   * the customer thinks failed — but it is a real cost and it has a shape. The
   * customer whose POST committed while their own 20-second deadline fired
   * sees «خطأ في الشبكة», adds the photo of the cracked nozzle they forgot,
   * presses «إرسال» again, and the claim staff open carries neither the photo
   * nor the corrected text while src/components/warranty/ClaimForms.tsx reads
   * the 200 as a submit and closes the form. `replay: true` is on the response
   * so the overlay can say so, and it is the overlay's job to say it; the
   * orphaned `claims/<uid>/…` objects are swept with every other unreferenced
   * upload. EDITING A FILED CLAIM IS A DIFFERENT DOOR and does not exist yet —
   * the reply thread is where a customer adds what they forgot.
   */
  const id = idempotencyKey
    ? `wc_${(await sha256Hex(`${user.id}\n${idempotencyKey}`)).slice(0, 20)}`
    : newId('wc');
  const productName = String(unit.name_snapshot || unit.p_name_ar || unit.p_name || 'Device');
  // The coverage the customer is shown is read from the unit, so it is the
  // same answer on a first submit and on a replay of it — covered while the
  // original warranty or a used-sale cover is in force (policy v4). The same
  // reading is what the claim records as the cover it was filed under (W-1).
  const cov = unitCoverage(unit);
  /**
   * ONE DOOR PER DEFECT (Services V2 plan §1.3): a device with an OPEN return
   * case is handled by that return — the same defect is never on the return
   * desk and the repair desk at once. Asked INSIDE the insert (the return
   * door asks the mirror question of an open claim), so a return opened
   * between any read and this write still wins.
   *
   * ONE OPEN CASE PER DEVICE (W-3, row 237): asked inside the same insert, so
   * two forms sent at once cannot both open one — and it holds on a database
   * without 0191's trigger too. The claim's own id is excluded: a replay of
   * it still lands on ON CONFLICT and answers as a replay.
   *
   * THE COVER AT FILING (W-1): written by this INSERT and by nothing else
   * (0191's trigger forbids any later change), where the columns exist.
   */
  const claimFence = `WHERE NOT ${openReturnOnUnitSql('?3', '?6')} AND NOT ${otherOpenClaimOnUnitSql('?6', '?1')}${
    // S-P2: an intake recorded between the read above and this write keeps the claim out (§6.14).
    v2 ? ` AND NOT EXISTS (SELECT 1 FROM order_item_units iu WHERE iu.id = ?6 AND ${inShopSql('iu', true)} IS NOT NULL)` : ''
  }`;
  const insert = (await claimFiledColumnsInstalled(c.env.DB))
    ? c.env.DB.prepare(
        `INSERT INTO warranty_claims (id, user_id, order_item_id, product_name, description, unit_id, subject, evidence, stage, status, priority,
                                      filed_cover_state, filed_cover_via, filed_cover_end_at, filed_policy_version${careKind ? ', claim_kind' : ''})
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'received', 'submitted', ?9, ?10, ?11, ?12, ?13${careKind ? ", 'care'" : ''}
          ${claimFence}
         ON CONFLICT(id) DO NOTHING`
      ).bind(
        id, user.id, unit.order_item_id, productName, description, unit.id, subject, JSON.stringify(attachments), priority,
        cov.state, cov.via, cov.end_at, `${WARRANTY_POLICY.key}@${WARRANTY_POLICY.version}`
      )
    : c.env.DB.prepare(
        `INSERT INTO warranty_claims (id, user_id, order_item_id, product_name, description, unit_id, subject, evidence, stage, status, priority${careKind ? ', claim_kind' : ''})
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'received', 'submitted', ?9${careKind ? ", 'care'" : ''}
          ${claimFence}
         ON CONFLICT(id) DO NOTHING`
      ).bind(id, user.id, unit.order_item_id, productName, description, unit.id, subject, JSON.stringify(attachments), priority);
  let written: { meta: { changes?: number } };
  try {
    written = await insert.run();
  } catch (e) {
    // 0191's trigger: the same refusal as the fence above, from the database.
    if (!/CLAIM_ALREADY_OPEN/.test(e instanceof Error ? e.message : String(e))) throw e;
    written = { meta: { changes: 0 } };
  }

  const warrantyFacts = {
    // The buyer's order id is the buyer's to see; a later holder gets the
    // coverage facts alone.
    order_id: unit.owner_user_id === user.id ? unit.order_id : null,
    delivered_at: unit.delivered_at,
    warranty_end_at: unit.warranty_end_at,
    state: cov.state,
    remaining_days: cov.remaining_days,
    // The cover in force and its end (policy v4): never «active» beside an
    // end date already past without saying which cover is meant.
    covered_via: cov.via,
    cover_end_at: cov.end_at,
  };

  /**
   * A REPLAY IS SILENT, AND IT RETURNS BEFORE THE ANNOUNCE BELOW. The customer
   * is shown the claim they already have, carrying the stage and the priority
   * actually stored on it rather than a hard-coded 'received' — by the time
   * they retry, staff may already have moved it on.
   */
  if (written.meta.changes === 0) {
    const existing = await c.env.DB.prepare(
      'SELECT id, stage, priority FROM warranty_claims WHERE id = ? AND user_id = ? AND unit_id = ?'
    )
      .bind(id, user.id, unit.id)
      .first<{ id: string; stage: string; priority: number }>();
    /**
     * The replay lookup is scoped by user as well as by id, and this arm is
     * what that scoping is FOR. A derived id taken by a row that is not this
     * caller's is an 80-bit second preimage — not reachable by chance and not
     * reachable by search. It says so with its own code instead of quietly
     * retrying under a random id, because a guard that silently stops guarding
     * is how the duplicate comes back, and instead of returning the row,
     * because returning it would hand one customer another customer's claim.
     *
     * AND BY UNIT, WHICH IS NOT THE SAME QUESTION. The id's preimage is the
     * caller and the key, deliberately: one open of the form is one claim,
     * whatever the customer edits in it before pressing send. The URL's
     * `:unitId` is therefore NOT in the id, so one key posted at two different
     * units lands on the row the first post recorded — and `warrantyFacts`
     * just above is read from the unit in THIS URL. Without this clause the
     * response would carry unit A's claim id and stage beside unit B's
     * `order_id`, `delivered_at`, `warranty_end_at` and `remaining_days`, and
     * the overlay would draw that mixture as one printer's coverage. Today's
     * overlay reseeds its key whenever `unitId` changes so it cannot happen;
     * a guard that depends on a client staying written that way is not a
     * guard. A key reused across units is a caller bug, not a replay, so it
     * gets the collision refusal below rather than a mixed answer.
     */
    if (!existing) {
      // Nothing was written and no claim of this caller's carries the id: the
      // open-return fence above held, or the key collided.
      const returnOpen = await c.env.DB.prepare(`SELECT ${openReturnOnUnitSql('?1', '?2')} AS open`)
        .bind(unit.order_item_id, unit.id)
        .first<{ open: number }>();
      if (returnOpen?.open) throw RETURN_CASE_OPEN();
      // Another open case on this device (W-3). Its id only when it is the caller's own.
      const open = await c.env.DB.prepare(
        `SELECT wc.id, wc.user_id FROM warranty_claims wc
          WHERE wc.unit_id = ?1 AND wc.id <> ?2 AND NOT ${closedClaimSql('wc')}
          ORDER BY (wc.user_id = ?3) DESC, wc.created_at DESC LIMIT 1`
      )
        .bind(unit.id, id, user.id)
        .first<{ id: string; user_id: string }>();
      if (open) throw CLAIM_ALREADY_OPEN(open.user_id === user.id ? open.id : undefined, 'customer');
      throw conflict('That claim could not be recorded; please try again', 'CLAIM_KEY_COLLISION');
    }
    return c.json({
      success: true,
      id: existing.id,
      stage: existing.stage,
      priority: existing.priority === 1,
      replay: true,
      warranty_facts: warrantyFacts,
    });
  }

  /**
   * «تذاكر الضمان» — THE THING THE OWNER ASKED FOR BY NAME, AND THE ONE
   * EVENT THAT WAS STILL TELLING NOBODY.
   *
   * A support ticket that happens to carry a `unit_id` already reaches
   * «🔥 Warranty support». This is the FORMAL claim — a `warranty_claims` row
   * with stages, a decision and up to six pieces of private evidence — and it
   * reached the group by no path at all: it sat in `stage='received'` until
   * somebody happened to open the admin queue. A claim is the customer saying
   * a machine they paid for has stopped working, which is the one message that
   * must not wait for a page refresh.
   *
   * WHAT IS IN IT. The claim id, the device and product it is about, whether
   * PRO priority reorders the queue, and the subject clipped to one lock-screen
   * line. NOT the description and NOT the evidence keys: the description is up
   * to 5000 characters the customer wrote to support, and the attachments are
   * owner-scoped private R2 objects (`claims/<uid>/…`) whose whole point is
   * that they are served only through the authorized route. A key pasted into a
   * group chat is a key in everyone's screenshot.
   *
   * ONLY ON A GENUINE INSERT, WHICH IS WHY IT SITS BELOW THE REPLAY RETURN AND
   * NOT ABOVE THE INSERT. A replayed double-tap returned above without
   * reaching this line; announcing before that return would put two identical
   * messages in the owner's group for the one claim the replay guard exists to
   * collapse — the duplicate moved from the admin queue into Telegram rather
   * than removed.
   *
   * Contained and after the response: the claim row has committed, and an
   * unreachable Telegram must never turn it into an error for a customer whose
   * printer is already broken.
   */
  announceAfterResponse(
    c,
    'warranty',
    `🔥 Warranty claim ${id}` +
      `\nSubject: ${subject.slice(0, 120)}` +
      (priority ? '\nPriority: PRO' : '') +
      `\nProduct: ${productName.slice(0, 80)}` +
      `\nDevice: ${unit.id}` +
      `\nAttachments: ${attachments.length}`
  );

  return c.json({ success: true, id, stage: 'received', priority: priority === 1, claim_kind: careKind ? 'care' : 'warranty', warranty_facts: warrantyFacts });
});

deviceRoutes.post('/claims/:id/messages', async (c) => {
  await rateLimit(c, 'claim-msg', 60, 3600);
  const user = c.get('user')!;
  const { claim, isAdmin } = await loadClaimAuthorized(c, c.req.param('id'));
  const body = await c.req.json().catch(() => ({}));
  const text = str(body.body, 'body', { max: 3000, required: false });
  let fileKey: string | null = null;
  if (body.file_key !== undefined && body.file_key !== null && body.file_key !== '') {
    const k = str(body.file_key, 'file_key', { max: 200 });
    if (!k.startsWith(`claims/${user.id}/`) || k.includes('..')) throw badRequest('Invalid attachment reference');
    fileKey = k;
  }
  if (!text && !fileKey) throw badRequest('Write a message or attach a file');
  /**
   * A CLOSED CLAIM'S THREAD IS CLOSED (W-4). A customer kept writing into a
   * resolved claim: «🔥 Customer replied» fired to the staff group and no
   * queue showed it, because the claim was resolved. Closed means the one
   * definition the desk and the device share (`claimIsOpen`): rejected,
   * replaced or resolved. Both sides are refused — the desk's last word is the
   * reason it gives when it closes the claim, and a rejected claim reopened
   * for another look (policy 5.9) takes messages again. A customer whose
   * problem comes back opens a new request from the device.
   */
  if (!claimIsOpen(claim.stage, claim.status)) throw CLAIM_CLOSED();

  const id = newId('cm');
  // Stamped here rather than by the column default so the row this answers
  // with is the row that was stored, to the millisecond, and the thread can
  // append it instead of reloading itself.
  const createdAt = new Date().toISOString();
  // Asked again INSIDE the insert, so a claim closed between the read above
  // and this write still refuses the message.
  const written = await c.env.DB.prepare(
    `INSERT INTO claim_messages (id, claim_id, sender_id, is_staff, body, file_key, created_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
      WHERE EXISTS (SELECT 1 FROM warranty_claims wc WHERE wc.id = ?2 AND NOT ${closedClaimSql('wc')})`
  )
    .bind(id, claim.id, user.id, isAdmin ? 1 : 0, text, fileKey, createdAt)
    .run();
  if (written.meta.changes === 0) throw CLAIM_CLOSED();
  /**
   * THE CUSTOMER'S SIDE OF THE CLAIM THREAD ONLY.
   *
   * `isAdmin` is already resolved above by `loadClaimAuthorized`, and it is the
   * whole guard: telling the staff group what a member of the staff group just
   * typed is noise, and a topic that fills with noise is a topic the owner
   * mutes — which is the failure the topics were opened to end. This fires when
   * the customer adds evidence or answers a question, which is the half of the
   * thread staff are waiting on.
   *
   * The BODY and the attachment key stay out, for the same reason they stay out
   * of the opening message: the customer wrote to support, not to a group, and
   * the file key is a private R2 path.
   */
  if (!isAdmin) {
    announceAfterResponse(
      c,
      'warranty',
      `🔥 Customer replied on warranty claim ${claim.id}` +
        (fileKey ? '\nA file is attached' : '')
    );
  }
  /**
   * AND THE STAFF SIDE REACHES THE CUSTOMER — «ولا يرسل الإشعار إلى المستخدم
   * بأن هناك رسالة جديدة تخص الضمان».
   *
   * The block above was the only notification this thread ever had, and it
   * points one way: the owner's group heard every customer message, and a
   * staff answer went into `claim_messages` and reached the customer by no
   * path at all. `notifyClaimReply` writes the bell row (linked to
   * `/warranty?claim=…`, which opens this thread) and fans out to whatever
   * channel reaches them, keyed on THIS message so a second answer is a
   * second message.
   *
   * `claim.user_id !== user.id`: an admin writing on a claim they filed
   * themselves is not news to anyone.
   */
  if (isAdmin && claim.user_id !== user.id) {
    afterResponse(c, notifyClaimReply(c.env, claim.id, id));
  }
  return c.json({
    success: true,
    id,
    message: {
      id,
      is_staff: isAdmin,
      mine: true,
      body: text,
      file_url: fileKey ? `/api/devices/claim-files/${fileKey}` : null,
      created_at: createdAt,
    },
  });
});

// Private claim attachments (photo/video). Same owner-scoped R2 pattern as
// receipts (worker/routes/uploads.ts) under the claims/<uid>/ prefix; served
// only through the authorized route below — never via a public R2 path.
const CLAIM_IMAGE_MAX = 8 * 1024 * 1024;
const CLAIM_VIDEO_MAX = 40 * 1024 * 1024;

deviceRoutes.post('/claims/upload', async (c) => {
  await rateLimit(c, 'claim-upload', 30, 3600);
  const user = c.get('user')!;
  const form = await c.req.formData().catch(() => null);
  if (!form) throw badRequest('Expected multipart form data');
  const file = form.get('file');
  if (!(file instanceof File)) throw badRequest('No file uploaded');
  if (file.size > CLAIM_VIDEO_MAX) throw badRequest('File is too large (max 40 MB)');

  const buf = new Uint8Array(await file.arrayBuffer());
  const kind = sniff(buf);
  if (!kind) throw badRequest('Unsupported file type — upload a JPEG, PNG, WebP, GIF image or MP4 video');
  if (!kind.mime.startsWith('video/') && file.size > CLAIM_IMAGE_MAX) {
    throw badRequest('Image is too large (max 8 MB)');
  }

  /**
   * THROUGH THE ONE DOOR. `claims/<userId>/<id>.jpg`, hand-built, unconverted
   * — a warranty claim is photographed by a customer holding a broken printer,
   * so these are full-resolution camera files, and an admin opening a claim
   * downloaded every megabyte of them.
   *
   * A video passes through untouched, because a transform keeps one frame and
   * the whole point of a claim video is the thing that happens over time.
   */
  const isVideo = kind.mime.startsWith('video/');
  const stored = await storeMedia(c.env, {
    placement: {
      visibility: 'private',
      domain: 'claims',
      entityId: user.id,
      kind: isVideo ? 'video' : 'photos',
      objectId: newId(),
    },
    bytes: buf,
    mime: kind.mime,
    ownerId: user.id,
    originalName: file.name,
    cacheControl: 'private, max-age=300',
  });
  return c.json({ success: true, key: stored.key, url: `/api/devices/claim-files/${stored.key}` });
});

deviceRoutes.get('/claim-files/*', async (c) => {
  const user = c.get('user')!;
  const key = c.req.path.replace(/^\/api\/devices\/claim-files\//, '');
  if (!key.startsWith('claims/') || key.includes('..')) throw notFound();

  const isOwnPrefix = key.startsWith(`claims/${user.id}/`);
  if (!isOwnPrefix && !isPlatformAdmin(c)) {
    // A customer may also view staff-uploaded attachments on THEIR claim.
    const viaMessage = await c.env.DB.prepare(
      `SELECT 1 AS x FROM claim_messages m JOIN warranty_claims wc ON wc.id = m.claim_id
        WHERE m.file_key = ? AND wc.user_id = ? LIMIT 1`
    )
      .bind(key, user.id)
      .first();
    // Stage 2 (0248): a printer photo / test print of the PASSING inspection report on the customer's own order.
    if (!viaMessage && !(await customerMayViewInspectionFile(c.env.DB, key, user.id))) throw forbidden('Not your file');
  }

  const obj = await getMediaObject(c.env, 'private', key);
  if (!obj) throw notFound();
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('etag', obj.httpEtag);
  headers.set('Cache-Control', 'private, max-age=300');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Content-Security-Policy', "default-src 'none'; sandbox");
  return new Response(obj.body, { headers });
});

// ================================================================ admin

deviceRoutes.get('/admin/orders/:orderId/units', async (c) => {
  const orderId = c.req.param('orderId');
  const order = await c.env.DB.prepare(
    'SELECT o.id, o.user_id, o.status, o.delivered_at, u.email, u.username FROM orders o LEFT JOIN users u ON u.id = o.user_id WHERE o.id = ?'
  )
    .bind(orderId)
    .first<Record<string, unknown>>();
  if (!order) throw notFound('Order not found');

  const [{ results: items }, { results: units }] = await Promise.all([
    c.env.DB.prepare(
      `SELECT oi.id, oi.product_id, oi.name_snapshot, oi.qty, oi.warranty_snapshot, p.ops_policy
         FROM order_items oi LEFT JOIN products p ON p.id = oi.product_id
        WHERE oi.order_id = ?`
    )
      .bind(orderId)
      .all<Record<string, unknown>>(),
    c.env.DB.prepare(
      `SELECT u.id, u.order_id, u.order_item_id, u.product_id, u.owner_user_id, u.unit_index,
              u.delivered_at, u.warranty_base_months, u.warranty_ext_months, u.warranty_start_at,
              u.warranty_end_at, u.policy_version, u.replaced_by_unit_id, u.replacement_of_unit_id, u.created_at,
              s.serial_raw, r.registered_at, r.revoked_at, r.user_id AS reg_user_id,
              oi.name_snapshot, oi.image_snapshot
         FROM order_item_units u
         LEFT JOIN device_serials s ON s.unit_id = u.id
         LEFT JOIN device_registrations r ON r.unit_id = u.id
         LEFT JOIN order_items oi ON oi.id = u.order_item_id
        WHERE u.order_id = ?
        ORDER BY u.order_item_id, u.unit_index`
    )
      .bind(orderId)
      .all<DeviceRow>(),
  ]);
  const printerIds = await printerProductIds(
    c.env.DB,
    items.map((it) => String(it.product_id ?? ''))
  );

  return c.json({
    success: true,
    order: {
      id: order.id,
      user_id: order.user_id,
      email: order.email ?? null,
      username: order.username ?? null,
      status: order.status,
      delivered_at: order.delivered_at ?? null,
    },
    items: items.map((it) => {
      // The policy AS THE DELIVERY HOOK READS IT (worker/lib/deviceOps.ts): a
      // printer is serialized with a 12-month base unless the owner said
      // otherwise, so this screen never shows "not serialized" for an item
      // whose delivery will create units.
      const policy = effectiveDevicePolicy(it.ops_policy, printerIds.has(String(it.product_id ?? '')));
      const snap = safeParse<WarrantySnapshotLite | null>(it.warranty_snapshot, null);
      return {
        id: it.id,
        name: it.name_snapshot,
        qty: it.qty,
        serialized: policy.serialized,
        base_months: policy.warranty_base_months,
        warranty_plan: snap ? { plan_id: snap.plan_id ?? null, duration_months: snap.duration_months ?? null, duration_kind: snap.duration_kind ?? null } : null,
      };
    }),
    units: await adminUnitsWithAccounts(c.env.DB, units),
  });
});

deviceRoutes.get('/admin/units', async (c) => {
  const q = c.req.query();
  const email = str(q.email, 'email', { max: 320, required: false });
  const userId = str(q.user_id, 'user_id', { max: 60, required: false });
  const serial = str(q.serial, 'serial', { max: 300, required: false });
  if (!email && !userId && !serial) throw badRequest('Provide email, user_id or serial');
  if (serial) {
    // One identifier — a serial, a receipt number or the receipt's QR link —
    // resolves to the unit it names, with who bought it and who holds it.
    const receiptNo = receiptNoFrom(serial);
    const unitRow = receiptNo
      ? await c.env.DB.prepare('SELECT unit_id FROM warranty_receipts WHERE receipt_no = ?').bind(receiptNo).first<{ unit_id: string | null }>()
      : await c.env.DB.prepare('SELECT unit_id FROM device_serials WHERE serial_norm = ?').bind(normalizeSerial(serial)).first<{ unit_id: string }>();
    const row = unitRow?.unit_id ? await loadDevice(c.env.DB, unitRow.unit_id) : null;
    if (!row) return c.json({ success: true, units: [] });
    return c.json({ success: true, units: await adminUnitsWithAccounts(c.env.DB, [row]) });
  }
  let ownerId = userId;
  if (!ownerId) {
    const u = await c.env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email.toLowerCase()).first<{ id: string }>();
    if (!u) return c.json({ success: true, units: [] });
    ownerId = u.id;
  }
  /**
   * A CUSTOMER'S DEVICES ARE THE ONES THEY BOUGHT AND THE ONES THEY HOLD.
   *
   * This read `WHERE u.owner_user_id = ?` alone, so the admin who typed the
   * email of the person on the phone — a second-hand holder the buyer handed
   * the printer to — got an empty table, while the same device answered to
   * the BUYER's email. The holder is exactly the customer who calls about a
   * device; a revoked link is not holding it.
   */
  const { results } = await c.env.DB.prepare(
    `SELECT u.id, u.order_id, u.order_item_id, u.product_id, u.owner_user_id, u.unit_index,
            u.delivered_at, u.warranty_base_months, u.warranty_ext_months, u.warranty_start_at,
            u.warranty_end_at, u.policy_version, u.replaced_by_unit_id, u.replacement_of_unit_id, u.created_at,
            s.serial_raw, r.registered_at, r.revoked_at, r.user_id AS reg_user_id,
            oi.name_snapshot, oi.image_snapshot
       FROM order_item_units u
       LEFT JOIN device_serials s ON s.unit_id = u.id
       LEFT JOIN device_registrations r ON r.unit_id = u.id
       LEFT JOIN order_items oi ON oi.id = u.order_item_id
      WHERE u.owner_user_id = ?1 OR (r.user_id = ?1 AND r.revoked_at IS NULL)
      ORDER BY u.created_at DESC LIMIT 200`
  )
    .bind(ownerId)
    .all<DeviceRow>();
  return c.json({ success: true, units: await adminUnitsWithAccounts(c.env.DB, results) });
});

/**
 * «مَن غيّر ومتى» — EVERY RECORDED CHANGE TO ONE DEVICE, WITH WHO MADE IT.
 *
 * Every mutation on a unit has written an `audit_log` row since these routes
 * existed — the duration lever (`device.unit_warranty_months`) with the old
 * and new months, the old and new end and the reason; the delivery
 * correction; serial assignment and reassignment; replacement; link and
 * unlink — and no route ever read one back. The admin who changed a warranty
 * could not show anyone that they had, and the next admin could not see that
 * anybody had. Same shape as a receipt's history (worker/routes/warranty.ts),
 * joined to the actor so the screen names a person, not an id. A customer's
 * own link or unlink appears too, under their account: that is who did it.
 */
deviceRoutes.get('/admin/units/:unitId/history', async (c) => {
  const unitId = c.req.param('unitId');
  // The serial page's privacy, on the same rows (landing round 3, F5): a
  // `device.serial_reassign` names the OTHER device's serial and the order it
  // came from. The same viewer rules (`serialActor`) and the same filter
  // (`maskedDetail`): the whole serial for every admin (owner decision 1,
  // 2026-10-09), order numbers for the owner and full-scope admins only.
  const actor = serialActor(c.env, c.get('user')!);
  const unit = await c.env.DB.prepare('SELECT id FROM order_item_units WHERE id = ?').bind(unitId).first<{ id: string }>();
  if (!unit) throw notFound('Unit not found');
  const { results } = await c.env.DB.prepare(
    `SELECT a.id, a.action, a.detail, a.created_at, a.actor_id, u.username, u.email, u.name
       FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
      WHERE a.target = ? AND a.action LIKE 'device.%'
      ORDER BY a.created_at DESC, a.id DESC LIMIT 100`
  )
    .bind(unitId)
    .all<Record<string, unknown>>();
  return c.json({
    success: true,
    history: results.map((h) => ({
      id: h.id,
      action: h.action,
      created_at: h.created_at,
      actor: h.actor_id
        ? { id: h.actor_id, email: h.email ?? null, username: h.username ?? null, name: h.name ?? null }
        : null,
      detail: maskedDetail(safeParse<Record<string, unknown>>(h.detail, {}), actor),
    })),
  });
});

/**
 * Admin unlink — for a customer who lost access to the account that holds
 * the device, or a dispute. Reason required and audited; the device is then
 * free to be linked by whoever holds it.
 */
deviceRoutes.post('/admin/units/:unitId/unregister', async (c) => {
  const admin = c.get('user')!;
  const body = await c.req.json().catch(() => ({}));
  const reason = str(body.reason, 'reason', { min: 5, max: 500 });
  const row = await loadDevice(c.env.DB, c.req.param('unitId'));
  if (!row) throw notFound('Unit not found');
  if (!row.reg_user_id || row.revoked_at) throw conflict('This device is not linked to any account', 'NOT_LINKED');
  await c.env.DB.prepare(
    `UPDATE device_registrations SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE unit_id = ? AND revoked_at IS NULL`
  )
    .bind(row.id)
    .run();
  await audit(c.env.DB, admin.id, 'device.unregister', row.id, { by: 'admin', from_user_id: row.reg_user_id, reason });
  return c.json({ success: true, unlinked_from_user_id: row.reg_user_id });
});

deviceRoutes.post('/admin/orders/:orderId/units/backfill', async (c) => {
  const admin = c.get('user')!;
  const orderId = c.req.param('orderId');
  const order = await c.env.DB.prepare('SELECT id, status, delivered_at FROM orders WHERE id = ?')
    .bind(orderId)
    .first<{ id: string; status: string; delivered_at: string | null }>();
  if (!order) throw notFound('Order not found');
  if (order.status !== 'delivered' || !order.delivered_at) {
    throw badRequest('Units are created from the recorded delivery — this order is not delivered yet');
  }
  const result = await createUnitsOnDelivery(c.env, orderId, order.delivered_at);
  await audit(c.env.DB, admin.id, 'device.units_backfill', orderId, result as unknown as Record<string, unknown>);
  return c.json({ success: true, ...result });
});

// The whole history at once: printer orders the courier delivered before its
// door created units (deviceOps.sweepDeliveredOrdersWithoutUnits). The cron runs
// the same pass every tick; this is the button for «now», and it reports
// `has_more` so a large backlog is finished by pressing again.
deviceRoutes.post('/admin/units/backfill-delivered', async (c) => {
  const admin = c.get('user')!;
  const limit = 200;
  const result = await sweepDeliveredOrdersWithoutUnits(c.env, limit);
  await audit(c.env.DB, admin.id, 'device.units_backfill_delivered', 'orders', result as unknown as Record<string, unknown>);
  return c.json({ success: true, ...result, has_more: result.scanned >= limit });
});

// -------------------------------------------------------- serial assignment

/**
 * Assign / reassign a serial on a DELIVERED unit — the post-delivery door.
 *
 * HARDENED for 0178 (§4.13, no second path around the preparation rules):
 *   - the value goes through the ONE canonicaliser (`canonicalSerial`): an
 *     EAN, a box SN nobody filed, a receipt or anything under 6 characters is
 *     refused with its problem — the 4-character floor is gone;
 *   - a serial bound to another order's unit at preparation (a live, not yet
 *     delivered assignment) is refused SERIAL_IN_USE;
 *   - moving a serial OFF a unit whose warranty is open is the owner's call;
 *   - the asset row exists afterwards (serial_inventory, source 'manual') and
 *     an activated `post_delivery` assignment records the binding, releasing
 *     the bindings it displaces — so the one-live-binding indexes cover this
 *     door too; and the audit row is written INSIDE the batch.
 */
deviceRoutes.post('/admin/units/:unitId/serial', async (c) => {
  const admin = c.get('user')!;
  // It ADDS a serial, so it follows `receive` like every intake door (owner
  // decision 1, 2026-10-09); moving a serial off an open warranty stays the owner's.
  await requireSerialWrite(c.env, admin);
  const unitId = c.req.param('unitId');
  const body = await c.req.json().catch(() => ({}));
  str(body.serial, 'serial', { min: 1, max: 80 });
  // The format rule of the unit's product (owner decision 2): a box-shaped
  // value is a box number only under a Bambu rule; any other brand's serial
  // of that shape is the serial itself.
  const rule = await ruleForUnit(c.env.DB, unitId);
  const { norm, raw: serialRaw } = await canonicalSerial(c.env.DB, body.serial, rule);
  const reassign = body.reassign === true;
  const reason = str(body.reason, 'reason', { max: 500, required: false });

  const unit = await c.env.DB.prepare(`SELECT ${UNIT_COLS} FROM order_item_units WHERE id = ?`)
    .bind(unitId)
    .first<UnitRow>();
  if (!unit) throw notFound('Unit not found');
  const installed = await serialAssignmentsInstalled(c.env.DB);

  const [bySerial, byUnit] = await Promise.all([
    c.env.DB.prepare(
      `SELECT d.serial_norm, d.serial_raw, d.unit_id, u.replaced_by_unit_id${installed ? ', u.warranty_closed_at' : ', NULL AS warranty_closed_at'}
         FROM device_serials d JOIN order_item_units u ON u.id = d.unit_id WHERE d.serial_norm = ?`
    )
      .bind(norm)
      .first<{ serial_norm: string; serial_raw: string; unit_id: string; replaced_by_unit_id: string | null; warranty_closed_at: string | null }>(),
    c.env.DB.prepare('SELECT serial_norm, serial_raw, unit_id FROM device_serials WHERE unit_id = ?')
      .bind(unitId)
      .first<{ serial_norm: string; serial_raw: string; unit_id: string }>(),
  ]);

  if (bySerial && bySerial.unit_id === unitId) {
    return c.json({ success: true, serial: bySerial.serial_raw, unchanged: true });
  }
  // `enforce` refuses a serial its rule does not match (nothing written);
  // `warn` assigns it and says so — on the screen and in the audit row.
  const formatWarnings = judgeFormat(norm, rule);
  const format = formatAudit(rule, formatWarnings);
  const owner = isOwner(c.env, admin);
  if (installed) {
    // A DELIVERED order's OPEN unit only (integrity review #5): a cancelled
    // order's closed unit is no device of anyone's, and a delivery moved back
    // to in transit is the preparation rules' (and, with a courier shipment,
    // H2's freeze) — never a side door around them.
    const state = await c.env.DB.prepare(
      `SELECT o.status, u.warranty_closed_at, u.replaced_by_unit_id FROM order_item_units u LEFT JOIN orders o ON o.id = u.order_id WHERE u.id = ?`
    )
      .bind(unitId)
      .first<{ status: string | null; warranty_closed_at: string | null; replaced_by_unit_id: string | null }>();
    if (state?.status !== 'delivered') throw serialRefuse(409, 'ORDER_NOT_PREPARABLE', { status: state?.status ?? null, reason: 'not_delivered' });
    if (state.warranty_closed_at || state.replaced_by_unit_id) throw serialRefuse(409, 'UNIT_NOT_OPEN');
    // A serial promised to another order at preparation is that order's device.
    const pending = await c.env.DB.prepare(
      `SELECT order_id FROM serial_assignments WHERE serial_norm = ? AND released_at IS NULL AND activated_at IS NULL
          AND NOT (order_item_id = ? AND unit_index = ? AND part = 'device')`
    )
      .bind(norm, unit.order_item_id, unit.unit_index)
      .first<{ order_id: string | null }>();
    if (pending) throw serialRefuse(409, 'SERIAL_IN_USE', owner ? { order_id: pending.order_id } : {});
  }

  const conflicting = !!bySerial || !!byUnit;
  if (conflicting && !reassign) {
    throw new HttpError(
      409,
      bySerial
        ? 'This serial is already assigned to another unit. Repeat with the explicit reassign flag and a reason to move it.'
        : 'This unit already has a serial. Repeat with the explicit reassign flag and a reason to change it.',
      'REASSIGN_REQUIRED'
    );
  }
  if (conflicting && reason.length < 5) throw badRequest('A reason (min 5 characters) is required for reassignment');
  // §11: taking a device off a unit whose warranty is still open moves a
  // customer's warranty — Main Admin only. That is BOTH directions: the
  // serial's previous unit, and (integrity review #2) this unit's own serial,
  // which a replacement detaches from an open warranty and frees for sale.
  if (bySerial && !bySerial.warranty_closed_at && !bySerial.replaced_by_unit_id && !owner) {
    throw serialRefuse(403, 'OWNER_ONLY');
  }
  if (installed && byUnit && byUnit.serial_norm !== norm && !owner) throw serialRefuse(403, 'OWNER_ONLY');

  const now = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [];
  if (installed) {
    // Re-asserted INSIDE the write (integrity review #3, #5): still a
    // delivered order's open unit, and no preparation scan bound this serial
    // to another order's unit since the read above.
    stmts.push(
      ...fence(
        c.env.DB,
        `EXISTS (SELECT 1 FROM order_item_units u JOIN orders o ON o.id = u.order_id
                  WHERE u.id = ? AND o.status = 'delivered' AND u.warranty_closed_at IS NULL AND u.replaced_by_unit_id IS NULL)
          AND NOT EXISTS (SELECT 1 FROM serial_assignments WHERE serial_norm = ? AND released_at IS NULL AND activated_at IS NULL
                            AND NOT (order_item_id = ? AND unit_index = ? AND part = 'device'))`,
        [unitId, norm, unit.order_item_id, unit.unit_index]
      )
    );
  }
  if (byUnit && byUnit.serial_norm !== norm) {
    // Detach the unit's previous serial (unit_id is UNIQUE). The removed
    // mapping is preserved in the audit entry below.
    stmts.push(c.env.DB.prepare('DELETE FROM device_serials WHERE unit_id = ? AND serial_norm = ?').bind(unitId, byUnit.serial_norm));
  }
  if (bySerial) {
    stmts.push(
      c.env.DB.prepare(
        `UPDATE device_serials SET unit_id = ?, serial_raw = ?, assigned_by = ?,
            assigned_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), note = ? WHERE serial_norm = ?`
      ).bind(unitId, serialRaw, admin.id, reason, norm)
    );
  } else {
    stmts.push(
      c.env.DB.prepare('INSERT INTO device_serials (serial_norm, serial_raw, unit_id, assigned_by, note) VALUES (?, ?, ?, ?, ?)').bind(
        norm,
        serialRaw,
        unitId,
        admin.id,
        reason
      )
    );
  }
  if (installed) {
    // A pending `carry` binding on this slot for ANOTHER device is displaced
    // below without ever activating: the carried window the delivery hook
    // wrote for it (S8, owner decision 3) leaves with it, and the unit goes
    // back to its own line's window (`headStartUndoStatements`, guarded on
    // the release landing in this same batch).
    const pendingSlot = await c.env.DB.prepare(
      `SELECT id, order_item_id, unit_index, prior_unit_id, warranty_mode, activated_at, serial_norm FROM serial_assignments
        WHERE order_item_id = ? AND unit_index = ? AND part = 'device' AND released_at IS NULL AND activated_at IS NULL`
    )
      .bind(unit.order_item_id, unit.unit_index)
      .first<{ id: string; order_item_id: string; unit_index: number; prior_unit_id: string | null; warranty_mode: string | null; activated_at: string | null; serial_norm: string }>();
    const undoHeadStart = pendingSlot && pendingSlot.serial_norm !== norm ? await headStartUndoStatements(c.env.DB, pendingSlot, admin.id) : [];
    // The bindings this displaces (critique-1 #5): the unit's previous
    // serial and the serial's previous unit — released, never deleted.
    stmts.push(
      c.env.DB.prepare(
        `UPDATE serial_assignments SET released_at = ?1, released_by = ?2,
                release_reason = CASE WHEN unit_id = ?3 THEN 'changed' ELSE 'reassigned' END, release_note = ?4
          WHERE released_at IS NULL AND (unit_id = ?3 OR (serial_norm = ?5 AND activated_at IS NOT NULL)
                OR (order_item_id = ?6 AND unit_index = ?7 AND part = 'device'))`
      ).bind(now, admin.id, unitId, (reason || 'post-delivery entry').slice(0, 500), norm, unit.order_item_id, unit.unit_index),
      // Right after the release, before this serial's own activated binding exists.
      ...undoHeadStart,
      c.env.DB.prepare(
        `INSERT INTO serial_inventory (serial_norm, serial_raw, product_id, source, created_by, note)
         VALUES (?, ?, ?, 'manual', ?, '') ON CONFLICT(serial_norm) DO NOTHING`
      ).bind(norm, serialRaw, unit.product_id, admin.id),
      c.env.DB.prepare(
        `INSERT INTO serial_assignments (id, serial_norm, serial_raw, order_id, order_item_id, order_ref, unit_index, part,
            product_id, source, idempotency_key, linked_by, linked_at, unit_id, activated_at)
         SELECT ?1, ?2, ?3, u.order_id, u.order_item_id, u.order_id, u.unit_index, 'device', u.product_id, 'post_delivery',
                'post:' || ?1, ?4, ?5, u.id, ?5
           FROM order_item_units u WHERE u.id = ?6 AND u.unit_index BETWEEN 1 AND 1000`
      ).bind(newId('sa'), norm, serialRaw, admin.id, now, unitId)
    );
  }
  stmts.push(
    ...(
      await auditStatements(c.env.DB, admin.id, conflicting ? 'device.serial_reassign' : 'device.serial_assign', unitId, {
        serial_norm: norm,
        from_unit: bySerial?.unit_id ?? null,
        detached_serial: byUnit && byUnit.serial_norm !== norm ? byUnit.serial_norm : null,
        detached_serial_raw: byUnit && byUnit.serial_norm !== norm ? byUnit.serial_raw : null,
        reason,
        ...(format ? { format } : {}),
      })
    ).statements
  );
  try {
    await c.env.DB.batch(stmts);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (isLostRace(e)) throw serialRefuse(409, 'SERIAL_RACE');
    if (msg.includes('UNIQUE') || msg.includes('PRIMARY KEY')) {
      throw conflict('The serial assignment changed concurrently — reload and retry');
    }
    throw e;
  }
  return c.json({ success: true, serial: serialRaw, format: format ? { ...format, warnings: formatWarnings } : null });
});

// ------------------------------------------------------ delivery correction

deviceRoutes.patch('/admin/units/:unitId/delivery', async (c) => {
  const admin = c.get('user')!;
  const unitId = c.req.param('unitId');
  const body = await c.req.json().catch(() => ({}));
  const deliveredAt = isoOrBad(body.delivered_at, 'delivered_at');
  const reason = str(body.reason, 'reason', { min: 5, max: 500 });

  const unit = await c.env.DB.prepare(`SELECT ${UNIT_COLS} FROM order_item_units WHERE id = ?`)
    .bind(unitId)
    .first<UnitRow>();
  if (!unit) throw notFound('Unit not found');

  // Recomputes ONLY this unit's window (partial-shipment correction). No
  // duplicate grants: dates are recomputed in place, nothing is re-issued.
  // A unit that carries a warranty keeps its start and end (owner decision 3,
  // S9): only its own used-sale cover moves with the corrected date.
  const win = recomputeUnitWindow(unit, deliveredAt);
  // A LATER DATE IS MORE WARRANTY (G-2). The window slides with the delivery
  // date, so moving it later gives cover the shop sells — the owner's act
  // alone (decision 3), recorded with the reason above. An earlier date (a
  // correction that shortens) keeps today's door.
  const laterDate = !!unit.delivered_at && Date.parse(deliveredAt) > Date.parse(unit.delivered_at);
  const laterEnd = !!win.end_at && (!unit.warranty_end_at || Date.parse(win.end_at) > Date.parse(unit.warranty_end_at));
  const authority = laterDate || laterEnd || (!unit.delivered_at && !!win.end_at)
    ? assertMoneyAuthority(c, { act: 'warranty_delivery_later' })
    : null;
  await c.env.DB.prepare(
    'UPDATE order_item_units SET delivered_at = ?, warranty_start_at = ?, warranty_end_at = ?, policy_version = COALESCE(?, policy_version) WHERE id = ?'
  )
    .bind(deliveredAt, win.start_at, win.end_at, win.policy_version ?? null, unitId)
    .run();
  await audit(c.env.DB, admin.id, 'device.unit_delivery_correct', unitId, {
    reason,
    old_delivered_at: unit.delivered_at,
    new_delivered_at: deliveredAt,
    old_end_at: unit.warranty_end_at,
    new_end_at: win.end_at,
    ...(authority ? { authority: authority.audit } : {}),
  });
  const cov = coverageState(deliveredAt, win.end_at);
  return c.json({ success: true, delivered_at: deliveredAt, warranty_end_at: win.end_at, state: cov.state });
});

// ------------------------------------------------------ warranty duration

/**
 * THE ONE LEVER ON A UNIT'S WARRANTY CLOCK.
 *
 * A warranty clock is otherwise IMMUTABLE. It is written once, at delivery,
 * by `createUnitsOnDelivery` — start = delivered_at, months = whatever the
 * checkout's `warranty_snapshot` sold — and after that only the delivered_at
 * correction above moves it, and only by moving the delivery date. Nothing
 * else in this codebase rewrites `warranty_base_months` or
 * `warranty_ext_months` on a unit that already exists, and the product-level
 * ops policy applies to FUTURE deliveries only.
 *
 * This route exists for exactly two situations the owner actually has:
 * a deliberate goodwill decision («امنحه ستة أشهر إضافية»), and a base
 * period that was mis-imported or mis-configured at the time of sale. It is
 * not a bulk tool and it is not part of any automatic flow.
 *
 * WHAT IT DOES NOT TOUCH, on purpose:
 *   · `order_items.warranty_snapshot` — a PLACEMENT-TIME snapshot of what was
 *     sold. It is never recomputed, here or anywhere; rewriting it would
 *     falsify the record of the sale itself.
 *   · `warranty_receipts` — the paper is a snapshot by design (see the
 *     contract at the head of worker/routes/warranty.ts). Moving a clock
 *     never reissues a receipt; the order screen already computes a `drift`
 *     flag for the divergence this creates (warranty.ts), and reissuing is a
 *     separate, deliberate admin act.
 *   · the replacement chain, the serial, and the registration.
 *
 * SHORTENING IS THE DANGEROUS DIRECTION. `warranty_end_at` is what the
 * customer's device card renders, what a claim attaches as `warranty_facts`,
 * and what the public receipt verification answers with — so pulling it in
 * can silently end coverage someone was already told they had. A shorter
 * window therefore needs an EXPLICIT `confirm_shorter`, the same shape the
 * serial reassignment uses for the same reason. Either direction is audited
 * with who, when, why, and both windows.
 */
deviceRoutes.patch('/admin/units/:unitId/warranty', async (c) => {
  const admin = c.get('user')!;
  const unitId = c.req.param('unitId');
  const body = await c.req.json().catch(() => ({}));
  const reason = str(body.reason, 'reason', { min: 5, max: 500 });

  const unit = await c.env.DB.prepare(`SELECT ${UNIT_COLS} FROM order_item_units WHERE id = ?`)
    .bind(unitId)
    .first<UnitRow>();
  if (!unit) throw notFound('Unit not found');

  const oldTotal = unitTotalMonths(unit);
  /**
   * A PRINTER SOLD WITH THE SERVICES (phase 8, DECISIONS row 364). Its warranty is a TOTAL the customer bought —
   * 0, 12 or 24 months, nothing stacked on it (row 339) — so this door takes no base + extension for it. What it
   * takes is the OWNER'S GOODWILL: `total_months` with a reason, never below what was sold (the customer paid for
   * that), audited with both. Levo Care's «only cover from» then follows the device's real warranty end
   * (worker/lib/careClaims.ts `careWindow`), so the two can no longer drift apart.
   */
  const sold = soldServicesOf((await servicesSnapshots(c.env.DB, { itemId: unit.order_item_id })).get(unit.order_item_id) ?? null);
  if (sold) return servicesUnitWarranty(c, unit, sold, body, reason);
  /**
   * THE DEFAULT IS NOT EXEMPT FROM THE FLOOR. `int(v, name, { def })` returns
   * `def` BEFORE it compares against `min` (worker/lib/http.ts) — the early
   * return sits above the range check — so passing the stored value straight
   * in would let a unit whose `warranty_base_months` is 0 sail past a guard
   * that reads as if it forbids 0. `warranty_base_months` is a plain nullable
   * INTEGER with no CHECK (migrations/0003_final_phase.sql), so 0 is a value a
   * row can really hold, and an admin who submitted only `ext_months` would
   * then have written `total = ext_months` and moved the customer's end date
   * on the strength of a base the form never showed them.
   *
   * A stored base below the floor is therefore NOT offered as a default: the
   * admin is asked to state the base they mean. That is the whole point of a
   * screen whose every write is audited with a reason.
   */
  const storedBase = Number(unit.warranty_base_months);
  const baseDefault = Number.isInteger(storedBase) && storedBase >= 1 ? storedBase : undefined;
  const baseMonths = int(body.base_months, 'base_months', { min: 1, max: 240, def: baseDefault });
  const extMonths = int(body.ext_months, 'ext_months', { min: 0, max: 240, def: Number(unit.warranty_ext_months) || 0 });
  if (baseMonths + extMonths > 240) throw badRequest('base_months + ext_months must not exceed 240');

  /**
   * A replacement unit that CARRIES the original device's end date keeps that
   * date through `recomputeUnitWindow` by design — the customer's coverage
   * follows the machine they bought, not the box they were handed second.
   * Writing months here would therefore change the stored numbers and move
   * nothing, which is the one outcome worth refusing outright: the admin
   * would read "saved" and the coverage would not budge. Say where the lever
   * actually is instead.
   */
  const pv = safeParse<Record<string, unknown>>(unit.policy_version, {});
  if (pv.carried === 'original_end') {
    throw conflict(
      'This replacement unit carries the ORIGINAL device\'s warranty end date — its months are not the lever. Change the original unit\'s warranty instead.',
      'CARRIED_END'
    );
  }

  // The months live in TWO places: the columns, and `policy_version.total`,
  // which `unitTotalMonths` reads FIRST. Writing only the columns would leave
  // the stored total in charge and the window unchanged — the same silent
  // no-op the check above refuses. Both move together or neither does.
  const nextPolicy = JSON.stringify({
    ...pv,
    base: baseMonths,
    ext: extMonths,
    total: baseMonths + extMonths,
  });
  const nextUnit: UnitRow = {
    ...unit,
    warranty_base_months: baseMonths,
    warranty_ext_months: extMonths,
    policy_version: nextPolicy,
  };

  // No delivery, no clock: units are created with a window only once a
  // delivery date exists. The months are still recorded — the delivery
  // correction above recomputes the window from them when the date lands.
  const win = unit.delivered_at
    ? recomputeUnitWindow(nextUnit, unit.warranty_start_at ?? unit.delivered_at)
    : { start_at: unit.warranty_start_at, end_at: unit.warranty_end_at };

  const oldEndMs = unit.warranty_end_at ? Date.parse(unit.warranty_end_at) : NaN;
  const newEndMs = win.end_at ? Date.parse(win.end_at) : NaN;
  const shortens = Number.isFinite(oldEndMs) && Number.isFinite(newEndMs) && newEndMs < oldEndMs;
  // LENGTHENING IS THE OWNER'S (G-1, decision 3). Extra months are a product
  // the shop sells (7.5–10% of the printer, row 91) and they lift the
  // trade-in bonus too: more months than the unit has, or a later end, is
  // the owner's act alone. Shortening keeps `confirm_shorter` below.
  const lengthens =
    baseMonths + extMonths > (oldTotal ?? 0) ||
    (Number.isFinite(newEndMs) && (!Number.isFinite(oldEndMs) || newEndMs > oldEndMs));
  const authority = lengthens ? assertMoneyAuthority(c, { act: 'warranty_lengthen' }) : null;
  if (shortens && body.confirm_shorter !== true) {
    throw new HttpError(
      409,
      'This shortens a warranty the customer may already have been told about. Repeat with the explicit confirm_shorter flag to record the decision.',
      'CONFIRM_SHORTER_REQUIRED'
    );
  }

  await c.env.DB.prepare(
    `UPDATE order_item_units
        SET warranty_base_months = ?, warranty_ext_months = ?, warranty_start_at = ?, warranty_end_at = ?, policy_version = ?
      WHERE id = ?`
  )
    .bind(baseMonths, extMonths, win.start_at, win.end_at, nextPolicy, unitId)
    .run();

  await audit(c.env.DB, admin.id, 'device.unit_warranty_months', unitId, {
    reason,
    shortened: shortens,
    old_base_months: unit.warranty_base_months,
    new_base_months: baseMonths,
    old_ext_months: Number(unit.warranty_ext_months) || 0,
    new_ext_months: extMonths,
    old_total_months: oldTotal,
    new_total_months: baseMonths + extMonths,
    old_end_at: unit.warranty_end_at,
    new_end_at: win.end_at,
    ...(authority ? { authority: authority.audit } : {}),
  });

  const cov = coverageState(unit.delivered_at, win.end_at);
  return c.json({
    success: true,
    base_months: baseMonths,
    ext_months: extMonths,
    months: baseMonths + extMonths,
    warranty_start_at: win.start_at,
    warranty_end_at: win.end_at,
    shortened: shortens,
    state: cov.state,
  });
});

/** The goodwill door of a services unit — see the PATCH above. */
async function servicesUnitWarranty(
  c: Context<AppContext>,
  unit: UnitRow,
  sold: SoldServices,
  body: Record<string, unknown>,
  reason: string
) {
  const admin = c.get('user')!;
  const pv = safeParse<Record<string, unknown>>(unit.policy_version, {});
  // A RESOLD device carries its first sale's warranty (owner decision 3): its months are not this door's.
  // A warranty REPLACEMENT is the device the customer holds now for the same sale: the owner's goodwill is
  // granted on it (the replaced unit is history), counted from the original start it carries.
  if (pv.carried === 'original_end' && !(typeof pv.replacement_of === 'string' && pv.replacement_of && !pv.resale_of)) {
    throw conflict(
      'This unit carries the ORIGINAL device\'s warranty end date — its months are not the lever. Change the original unit\'s warranty instead.',
      'CARRIED_END'
    );
  }
  const refuse = (code: 'SERVICES_WARRANTY_NO_EXTENSION' | 'SERVICES_WARRANTY_BELOW_SOLD', text: string) =>
    new HttpError(code === 'SERVICES_WARRANTY_NO_EXTENSION' ? 400 : 409, text, code, { sold_months: sold.warranty_months });
  // No «extension» on a total: a page that still sends the two old fields is told, never guessed at.
  if (Number(body.ext_months) > 0 || (body.total_months === undefined && body.base_months !== undefined)) {
    throw refuse(
      'SERVICES_WARRANTY_NO_EXTENSION',
      'ضمان هذه الطابعة مدة كاملة اشتراها الزبون مع خدماتها (بلا تمديد فوقها). المالك وحده يغيّرها منحةً: أرسل المدة الكاملة الجديدة مع السبب. / This printer\'s warranty is one total the customer bought with its services (nothing is stacked on it). Only the owner changes it, as goodwill: send the new total with a reason. / گەرەنتی ئەم چاپکەرە یەک ماوەی تەواوە کە کڕیار لەگەڵ خزمەتگوزارییەکانیدا کڕیویەتی (هیچ درێژکردنەوەیەکی لەسەر نییە). تەنها خاوەن وەک بەخشین دەیگۆڕێت: ماوە تەواوە نوێیەکە لەگەڵ هۆکار بنێرە.'
    );
  }
  const total = int(body.total_months, 'total_months', { min: 0, max: 240 });
  const before = unitMonthsExact(unit) ?? sold.warranty_months;
  if (total < sold.warranty_months) {
    throw refuse(
      'SERVICES_WARRANTY_BELOW_SOLD',
      'لا يُقصَّر الضمان عمّا اشتراه الزبون مع الطابعة. / The warranty cannot go below what the customer bought with the printer. / گەرەنتی لەوەی کڕیار لەگەڵ چاپکەرەکە کڕیویەتی کەمتر ناکرێتەوە.'
    );
  }
  // Every change on a sold total is the owner's alone — more months (goodwill) or taking goodwill back.
  const authority = assertMoneyAuthority(c, { act: 'warranty_lengthen' });
  const nextPolicy = JSON.stringify({
    ...pv,
    base: total,
    ext: 0,
    total,
    sold_total: sold.warranty_months,
    ...(total > sold.warranty_months ? { goodwill: { months: total - sold.warranty_months, by: admin.id, at: new Date().toISOString() } } : { goodwill: undefined }),
  });
  const start = unit.warranty_start_at ?? unit.delivered_at;
  const win = unit.delivered_at && start ? { start_at: start, end_at: addMonths(start, total) } : { start_at: unit.warranty_start_at, end_at: unit.warranty_end_at };
  const oldEndMs = unit.warranty_end_at ? Date.parse(unit.warranty_end_at) : NaN;
  const newEndMs = win.end_at ? Date.parse(win.end_at) : NaN;
  const shortens = Number.isFinite(oldEndMs) && Number.isFinite(newEndMs) && newEndMs < oldEndMs;
  if (shortens && body.confirm_shorter !== true) {
    throw new HttpError(
      409,
      'This shortens a warranty the customer may already have been told about. Repeat with the explicit confirm_shorter flag to record the decision.',
      'CONFIRM_SHORTER_REQUIRED'
    );
  }
  await c.env.DB.prepare(
    `UPDATE order_item_units
        SET warranty_base_months = ?, warranty_ext_months = 0, warranty_start_at = ?, warranty_end_at = ?, policy_version = ?
      WHERE id = ?`
  )
    .bind(total, win.start_at, win.end_at, nextPolicy, unit.id)
    .run();
  await audit(c.env.DB, admin.id, 'device.unit_warranty_months', unit.id, {
    reason,
    services_unit: true,
    goodwill: total > sold.warranty_months,
    sold_total_months: sold.warranty_months,
    shortened: shortens,
    old_base_months: unit.warranty_base_months,
    new_base_months: total,
    old_ext_months: Number(unit.warranty_ext_months) || 0,
    new_ext_months: 0,
    old_total_months: before,
    new_total_months: total,
    old_end_at: unit.warranty_end_at,
    new_end_at: win.end_at,
    authority: authority.audit,
  });
  const cov = coverageState(unit.delivered_at, win.end_at);
  return c.json({
    success: true,
    base_months: total,
    ext_months: 0,
    months: total,
    sold_months: sold.warranty_months,
    goodwill: total > sold.warranty_months,
    warranty_start_at: win.start_at,
    warranty_end_at: win.end_at,
    shortened: shortens,
    state: total === 0 ? 'none' : cov.state,
  });
}

// ------------------------------------------------------------- replacement

/** A WHOLE-UNIT REPLACEMENT is the owner's act alone (owner decision 3, row 223): a new device for an old one. */
deviceRoutes.post('/admin/units/:unitId/replace', requireMoneyAuthority('warranty_replace'), async (c) => {
  const admin = c.get('user')!;
  const unitId = c.req.param('unitId');
  const body = await c.req.json().catch(() => ({}));
  const reason = str(body.reason, 'reason', { min: 5, max: 500 });
  const typedNewSerial = str(body.new_serial, 'new_serial', { max: 80, required: false });
  // Naming a NEW serial adds it (its asset row and an activated binding), so
  // that half follows `receive` like every intake door (owner decision 1,
  // 2026-10-09; DECISIONS row 192). The replacement itself — a unit closed
  // and carried over with no serial — keeps the gate it always had.
  if (typedNewSerial) await requireSerialWrite(c.env, admin);
  // 0178: the one canonicaliser, as at preparation (an EAN or a box SN is not
  // a device) — under the format rule of the replaced unit's product (owner
  // decision 2): the replacement is the same product.
  const rule = typedNewSerial ? await ruleForUnit(c.env.DB, unitId) : null;
  const canonical = typedNewSerial && rule ? await canonicalSerial(c.env.DB, typedNewSerial, rule) : null;
  const newSerialRaw = canonical?.raw ?? '';
  const newSerialNorm = canonical?.norm ?? '';
  const formatWarnings = canonical && rule ? judgeFormat(canonical.norm, rule) : [];
  const format = canonical && rule ? formatAudit(rule, formatWarnings) : null;
  const installed = await serialAssignmentsInstalled(c.env.DB);
  const deliveredAt = body.delivered_at ? isoOrBad(body.delivered_at, 'delivered_at') : new Date().toISOString();

  const unit = await c.env.DB.prepare(`SELECT ${UNIT_COLS} FROM order_item_units WHERE id = ?`)
    .bind(unitId)
    .first<UnitRow>();
  if (!unit) throw notFound('Unit not found');
  if (unit.replaced_by_unit_id) throw conflict('This unit was already replaced');

  // Phase 8 (DECISIONS row 364): LEVO CARE IS A DISCOUNT ON PARTS, NOT A FREE REPLACEMENT. A device whose warranty
  // is not in force (none was bought, or it ended) and that is held only by Levo Care is replaced only when the
  // owner says so on purpose — the flag is the second, explicit yes; the reason is already required above.
  const deskFacts = (await unitDeskFacts(c.env.DB, [unit])).get(unitId);
  if (deskFacts?.cover.now === 'care' && body.confirm_care_only !== true) {
    throw new HttpError(
      409,
      'هذا الجهاز خارج الضمان وعليه ليفو كير فقط: ليفو كير خصم على القطع وليس استبدالاً مجانياً. إن قرّر المالك الاستبدال رغم ذلك فليؤكّده صراحةً مع السبب. / This device is out of warranty and held by Levo Care only: Levo Care is a discount on parts, not a free replacement. If the owner still decides to replace it, confirm it explicitly with the reason. / ئەم ئامێرە لە دەرەوەی گەرەنتییە و تەنها لیڤۆ کێری لەسەرە: لیڤۆ کێر داشکاندنە لەسەر پارچەکان، نەک گۆڕینی بەخۆڕایی. ئەگەر خاوەن هێشتا بڕیاری گۆڕین بدات، با بە ڕوونی لەگەڵ هۆکار پشتڕاستی بکاتەوە.',
      'REPLACE_CARE_ONLY',
      { care_end_at: deskFacts.care?.end_at ?? null }
    );
  }

  if (newSerialNorm) {
    const taken = await c.env.DB.prepare('SELECT unit_id FROM device_serials WHERE serial_norm = ?').bind(newSerialNorm).first();
    if (taken) throw conflict('The replacement serial is already assigned — resolve that first');
    // Critique M4: a serial promised to another order at preparation is not
    // a spare to hand out — the same device would be promised twice.
    if (installed) {
      const pending = await c.env.DB.prepare('SELECT order_id FROM serial_assignments WHERE serial_norm = ? AND released_at IS NULL')
        .bind(newSerialNorm)
        .first<{ order_id: string | null }>();
      if (pending) throw serialRefuse(409, 'SERIAL_IN_USE', isOwner(c.env, admin) ? { order_id: pending.order_id } : {});
    }
  }

  const activeReg = await c.env.DB.prepare(
    'SELECT user_id FROM device_registrations WHERE unit_id = ? AND revoked_at IS NULL'
  )
    .bind(unitId)
    .first<{ user_id: string }>();

  const newUnitId = newId('unit');
  const nowIso = new Date().toISOString();
  // Remaining-vs-new warranty on replacement is decision-register material.
  // HONEST DEFAULT until the owner decides: the replacement carries the
  // ORIGINAL warranty window (same start and end) — no invented reset period.
  const policyVersion = JSON.stringify({
    v: 1,
    carried: 'original_end',
    replacement_of: unit.id,
    base: unit.warranty_base_months,
    ext: unit.warranty_ext_months,
    // The zero kept (phase 8): a device bought with NO warranty is replaced by one with no warranty — `null`
    // («not configured») let the replacement be handed the shop's default months on its receipt.
    total: unitMonthsExact(unit),
  });

  const guard = 'EXISTS (SELECT 1 FROM order_item_units WHERE id = ?1)'; // new unit was created in this batch
  const stmts: D1PreparedStatement[] = [
    // 0178 (integrity review #3): the replacement serial is still bound to no
    // order unit — checked IN the write, not only by the read above.
    ...(installed && newSerialNorm
      ? fence(c.env.DB, 'NOT EXISTS (SELECT 1 FROM serial_assignments WHERE serial_norm = ? AND released_at IS NULL)', [newSerialNorm])
      : []),
    // Conditional create: no-op if a concurrent replacement won the race.
    c.env.DB.prepare(
      `INSERT INTO order_item_units (id, order_id, order_item_id, product_id, owner_user_id, unit_index,
          delivered_at, warranty_base_months, warranty_ext_months, warranty_start_at, warranty_end_at,
          policy_version, replacement_of_unit_id)
       SELECT ?1, ou.order_id, ou.order_item_id, ou.product_id, ou.owner_user_id,
              (SELECT COALESCE(MAX(x.unit_index), 0) + 1 FROM order_item_units x WHERE x.order_item_id = ou.order_item_id),
              ?2, ou.warranty_base_months, ou.warranty_ext_months, ou.warranty_start_at, ou.warranty_end_at,
              ?3, ou.id
         FROM order_item_units ou
        WHERE ou.id = ?4 AND ou.replaced_by_unit_id IS NULL`
    ).bind(newUnitId, deliveredAt, policyVersion, unitId),
    c.env.DB.prepare(
      `UPDATE order_item_units SET replaced_by_unit_id = ?1 WHERE id = ?2 AND replaced_by_unit_id IS NULL AND ${guard}`
    ).bind(newUnitId, unitId),
    c.env.DB.prepare(
      `UPDATE device_registrations SET revoked_at = ?2 WHERE unit_id = ?3 AND revoked_at IS NULL AND ${guard}`
    ).bind(newUnitId, nowIso, unitId),
    // The warranty PAPER for the replaced device stops being the live one in
    // the same batch that replaces the device. Doing it here rather than when
    // the next receipt is printed matters: otherwise the old serial keeps
    // verifying as covered on the public page for a device that is gone, and
    // it would keep holding the one-live-receipt-per-unit index. The row is
    // not deleted — 'replaced' is a history state, and the successor receipt
    // fills in replaced_by_receipt_id when it is issued.
    c.env.DB.prepare(
      `UPDATE warranty_receipts
          SET status = 'replaced', replacement_reason = ?2, replaced_at = ?3, updated_at = ?3
        WHERE unit_id = ?4 AND status IN ('draft','active') AND ${guard}`
    ).bind(newUnitId, reason, nowIso, unitId),
  ];
  if (activeReg) {
    // The customer already activated the old device; the replacement stays
    // activated for them (registration never affects any clock).
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO device_registrations (unit_id, user_id) SELECT ?1, ?2 WHERE ${guard} ON CONFLICT(unit_id) DO NOTHING`
      ).bind(newUnitId, activeReg.user_id)
    );
  }
  if (newSerialNorm) {
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO device_serials (serial_norm, serial_raw, unit_id, assigned_by, note) SELECT ?2, ?3, ?1, ?4, ?5 WHERE ${guard}`
      ).bind(newUnitId, newSerialNorm, newSerialRaw, admin.id, `replacement of ${unitId}: ${reason}`)
    );
    stmts.push(
      c.env.DB.prepare(`UPDATE device_serials SET replaced_by_serial = ?2 WHERE unit_id = ?3 AND ${guard}`).bind(
        newUnitId,
        newSerialNorm,
        unitId
      )
    );
  }
  if (installed) {
    // 0178: the replaced device's binding ends ('replaced'); the replacement
    // device gets its asset row and an activated binding to the new unit, so
    // the one-live-binding indexes cover this door too.
    stmts.push(
      c.env.DB.prepare(
        `UPDATE serial_assignments SET released_at = ?2, released_by = ?3, release_reason = 'replaced', release_note = ?4
          WHERE unit_id = ?5 AND released_at IS NULL AND ${guard}`
      ).bind(newUnitId, nowIso, admin.id, reason.slice(0, 500), unitId)
    );
    if (newSerialNorm) {
      stmts.push(
        c.env.DB.prepare(
          `INSERT INTO serial_inventory (serial_norm, serial_raw, product_id, source, created_by, note)
           SELECT ?2, ?3, ?4, 'manual', ?5, '' WHERE ${guard} ON CONFLICT(serial_norm) DO NOTHING`
        ).bind(newUnitId, newSerialNorm, newSerialRaw, unit.product_id, admin.id),
        c.env.DB.prepare(
          `INSERT INTO serial_assignments (id, serial_norm, serial_raw, order_id, order_item_id, order_ref, unit_index, part,
              product_id, source, idempotency_key, linked_by, linked_at, unit_id, activated_at)
           SELECT ?2, ?3, ?4, u.order_id, u.order_item_id, u.order_id, u.unit_index, 'device', u.product_id, 'replacement',
                  'replace:' || ?1, ?5, ?6, u.id, ?6
             FROM order_item_units u WHERE u.id = ?1 AND u.unit_index BETWEEN 1 AND 1000`
        ).bind(newUnitId, newId('sa'), newSerialNorm, newSerialRaw, admin.id, nowIso)
      );
    }
  }

  // The unit insert's own result, wherever the fence put it.
  const createIndex = installed && newSerialNorm ? 2 : 0;
  let results: D1Result[];
  try {
    results = await c.env.DB.batch(stmts);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (isLostRace(e)) throw serialRefuse(409, 'SERIAL_IN_USE', {});
    if (msg.includes('UNIQUE') || msg.includes('PRIMARY KEY')) {
      throw conflict('A conflicting serial/unit change happened concurrently — reload and retry');
    }
    throw e;
  }
  if ((results[createIndex]?.meta?.changes ?? 0) === 0) throw conflict('This unit was already replaced');

  await audit(c.env.DB, admin.id, 'device.unit_replace', unitId, {
    reason,
    new_unit_id: newUnitId,
    new_serial: newSerialNorm || null,
    revoked_registration: !!activeReg,
    warranty_rule: 'carried_original_end',
    ...(deskFacts?.cover.now === 'care' ? { care_only_confirmed: true } : {}),
    ...(format ? { format } : {}),
  });
  return c.json({
    success: true,
    new_unit_id: newUnitId,
    warranty_rule: 'carried_original_end',
    format: format ? { ...format, warnings: formatWarnings } : null,
    // Owner decision 3 (DECISIONS row 193): a warranty is never restarted; the
    // replacement runs on to the original device's end date.
    note: 'The replacement carries the ORIGINAL warranty end date: a warranty is never restarted (owner decision 3).',
  });
});

// ----------------------------------------------------------- claim workflow

/**
 * The admin claims queue: filtered IN SQL, then limited, then paged.
 *
 * It used to be `ORDER BY … LIMIT 300` followed by a JavaScript filter on the
 * stage, so past three hundred claims the «received» tab silently dropped
 * every received claim below the cut — the oldest ones, which are exactly the
 * ones still waiting. The stage is now `effectiveClaimStageSql`, the same
 * legacy rules `effectiveClaimStage` applies to each row, so a pre-0006 claim
 * is filtered under the stage it is listed under.
 *
 * `counts` is the whole queue per stage (not the page), so each filter can say
 * how many claims it holds before the admin taps it.
 *
 * «عرض المزيد» pages by KEYSET, not offset: `after` is the last row's
 * (priority, created_at, id) as the previous response's `next_cursor`. With an
 * OFFSET, a claim that left the filtered stage while page 1 was open (another
 * admin moved it) shifted every later row up by one and the claim at the page
 * boundary was never shown. A keyset continues from the last row the admin
 * actually saw, whatever moved in between. `page` still works for callers
 * that want a numbered page.
 */
const ADMIN_CLAIMS_PAGE = 50;

/** `after` = a previous page's `next_cursor`: JSON [priority, created_at, id]. */
function parseClaimsCursor(raw: string | undefined): { priority: number; created_at: string; id: string } | null {
  if (!raw) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    throw badRequest('after must be a cursor returned by this endpoint');
  }
  if (
    !Array.isArray(v) ||
    v.length !== 3 ||
    typeof v[0] !== 'number' ||
    !Number.isInteger(v[0]) ||
    typeof v[1] !== 'string' ||
    typeof v[2] !== 'string' ||
    v[1].length > 40 ||
    v[2].length > 80
  ) {
    throw badRequest('after must be a cursor returned by this endpoint');
  }
  return { priority: v[0], created_at: v[1], id: v[2] };
}

deviceRoutes.get('/admin/claims', async (c) => {
  const raw = str(c.req.query('stage'), 'stage', { max: 20, required: false });
  const stageFilter = raw === 'all' ? '' : raw;
  if (stageFilter && !(CLAIM_STAGES as readonly string[]).includes(stageFilter)) {
    throw badRequest(`stage must be one of: all, ${CLAIM_STAGES.join(', ')}`);
  }
  const limit = int(c.req.query('limit'), 'limit', { min: 1, max: 100, def: ADMIN_CLAIMS_PAGE });
  const page = int(c.req.query('page'), 'page', { min: 1, max: 100_000, def: 1 });
  const after = parseClaimsCursor(c.req.query('after'));
  const stageSql = effectiveClaimStageSql('wc');
  // Phase 8 (DECISIONS row 364): the queue is searched and filtered where it is paged — in the database.
  //   kind   warranty | care           the claim's own kind (0236; ignored on a database before it)
  //   q      serial / customer / order one box: the serial, the customer's email, username or name, an order id
  //   cover  one of the four situations — judged per claim at its filing, so it is applied while the pages are
  //          read (a bounded scan, the keyset continuing from the last row READ, never an offset)
  const kindRaw = str(c.req.query('kind'), 'kind', { max: 20, required: false });
  if (kindRaw && kindRaw !== 'all' && kindRaw !== 'warranty' && kindRaw !== 'care') throw badRequest('kind must be one of: all, warranty, care');
  const kindFilter = kindRaw === 'warranty' || kindRaw === 'care' ? kindRaw : '';
  const coverRaw = str(c.req.query('cover'), 'cover', { max: 20, required: false });
  if (coverRaw && coverRaw !== 'all' && !(COVER_VERDICTS as readonly string[]).includes(coverRaw)) {
    throw badRequest(`cover must be one of: all, ${COVER_VERDICTS.join(', ')}`);
  }
  const coverFilter = coverRaw && coverRaw !== 'all' ? (coverRaw as CoverVerdict) : '';
  const search = likePattern(str(c.req.query('q'), 'q', { max: 120, required: false }));
  const careInstalled = await careClaimsInstalled(c.env.DB);
  const filterConds: string[] = [];
  const filterBinds: unknown[] = [];
  if (kindFilter && careInstalled) {
    filterConds.push(kindFilter === 'care' ? "wc.claim_kind = 'care'" : "COALESCE(wc.claim_kind, 'warranty') <> 'care'");
  }
  if (search) {
    const like = "LIKE ? ESCAPE '\\'";
    filterConds.push(
      `(s.serial_raw ${like} OR s.serial_norm ${like} OR u.email ${like} OR u.username ${like} OR u.name ${like} OR wc.id ${like} OR ou.order_id ${like})`
    );
    for (let i = 0; i < 7; i++) filterBinds.push(search);
  }
  const conds: string[] = [...filterConds];
  const binds: unknown[] = [...filterBinds];
  if (stageFilter) {
    conds.push(`${stageSql} = ?`);
    binds.push(stageFilter);
  }
  const FROM = `FROM warranty_claims wc
         LEFT JOIN device_serials s ON s.unit_id = wc.unit_id
         LEFT JOIN users u ON u.id = wc.user_id
         LEFT JOIN order_item_units ou ON ou.id = wc.unit_id`;
  const pageOf = (cursor: { priority: number; created_at: string; id: string } | null, take: number, offset: number) => {
    const w = [...conds];
    const b = [...binds];
    if (cursor) {
      w.push('(wc.priority, wc.created_at, wc.id) < (?, ?, ?)');
      b.push(cursor.priority, cursor.created_at, cursor.id);
    }
    return c.env.DB.prepare(
      `SELECT wc.*, s.serial_raw, u.email, u.username, u.name AS customer_name, ou.order_id AS unit_order_id,${CLAIM_THREAD_COLS}
         ${FROM}
        ${w.length ? `WHERE ${w.join(' AND ')}` : ''}
        ORDER BY wc.priority DESC, wc.created_at DESC, wc.id DESC
        LIMIT ? OFFSET ?`
    )
      .bind(...b, take, offset)
      .all<ClaimRow>();
  };
  const cursorOf = (r: ClaimRow) => ({ priority: Number(r.priority) || 0, created_at: r.created_at, id: r.id });

  let rows: ClaimRow[];
  let hasMore: boolean;
  let lastRow: ClaimRow | undefined;
  const verdicts = new Map<string, ClaimCover>();
  if (!coverFilter) {
    // One row past the page tells a keyset page whether another follows.
    const { results } = await pageOf(after, limit + 1, after ? 0 : (page - 1) * limit);
    rows = results.slice(0, limit);
    hasMore = results.length > limit;
    lastRow = rows[rows.length - 1];
    for (const [k, v] of await claimCoverVerdicts(c.env.DB, rows)) verdicts.set(k, v);
  } else {
    rows = [];
    hasMore = false;
    let cursor = after;
    // At most 6 reads of 100: «عرض المزيد» continues from the last row read, matched or not.
    for (let read = 0; read < 6 && rows.length < limit; read++) {
      const { results } = await pageOf(cursor, 101, 0);
      const batch = results.slice(0, 100);
      const got = await claimCoverVerdicts(c.env.DB, batch);
      hasMore = results.length > 100;
      for (const r of batch) {
        lastRow = r;
        if (got.get(r.id)?.verdict === coverFilter) {
          rows.push(r);
          verdicts.set(r.id, got.get(r.id)!);
          if (rows.length >= limit) {
            hasMore = hasMore || r !== batch[batch.length - 1];
            break;
          }
        }
      }
      if (!batch.length || results.length <= 100) break;
      cursor = cursorOf(lastRow!);
    }
  }
  const byStage = await c.env.DB.prepare(
    `SELECT ${stageSql} AS stage, COUNT(*) AS n ${FROM} ${filterConds.length ? `WHERE ${filterConds.join(' AND ')}` : ''} GROUP BY 1`
  )
    .bind(...filterBinds)
    .all<{ stage: string; n: number }>();
  const counts: Record<string, number> = Object.fromEntries(CLAIM_STAGES.map((st) => [st, 0]));
  for (const r of byStage.results) counts[r.stage] = Number(r.n) || 0;
  const all = Object.values(counts).reduce((a, b) => a + b, 0);
  const total = stageFilter ? counts[stageFilter] ?? 0 : all;
  /**
   * «تفيد في صيانة وطلب صيانة الطابعة» (0148): the spare parts that fit the
   * claimed printer — its MODEL's, for a used unit — so the team handling the
   * request sees what the shop stocks for it without searching. Two reads for
   * the whole page.
   */
  const unitIds = [...new Set(rows.map((r) => String(r.unit_id ?? '')).filter(Boolean))];
  const unitProduct = new Map<string, string>();
  if (unitIds.length) {
    const { results: units } = await c.env.DB.prepare(
      'SELECT id, product_id FROM order_item_units WHERE id IN (SELECT value FROM json_each(?))'
    )
      .bind(JSON.stringify(unitIds))
      .all<{ id: string; product_id: string | null }>();
    for (const u of units ?? []) if (u.product_id) unitProduct.set(String(u.id), String(u.product_id));
  }
  const maintenance = await maintenanceFor(c.env.DB, [...new Set(unitProduct.values())]);
  const idx = maintenance.size ? await catalogIndexFor(c.env.DB).catch(() => null) : null;
  const maintenancePath = idx?.byId.has(MAINTENANCE_ROOT_ID) ? `${idx.path(MAINTENANCE_ROOT_ID)}/all` : null;
  // Phase 3: each claim's Care benefit and what it cost (one statement; empty without 0236). The cost
  // total is a general expense, so cost (owner decision 2): only a cost reader sees it (others read null).
  const money = await claimMoneySummaries(c.env.DB, rows.map((r) => r.id));
  const seesMoney = canViewCost(c.env, c.get('user'));
  return c.json({
    success: true,
    claims: rows.map((r) => {
      const m = r.unit_id ? maintenance.get(unitProduct.get(String(r.unit_id)) ?? '') : undefined;
      const sum = money.get(r.id);
      return {
        ...claimPublic(r, { admin: true }),
        // Phase 8: which of the four situations the claim was filed in, and the two doors a claim leads to.
        cover: verdicts.get(r.id) ?? null,
        order_id: typeof r.unit_order_id === 'string' ? r.unit_order_id : null,
        customer_name: typeof r.customer_name === 'string' && r.customer_name ? r.customer_name : null,
        maintenance: m ? { printer_slug: m.slug, count: m.count, path: maintenancePath } : null,
        care_benefit: sum?.benefit ?? null,
        costs_total_iqd: seesMoney && sum ? sum.costs_total_iqd : null,
      };
    }),
    page,
    limit,
    total,
    has_more: hasMore,
    next_cursor: lastRow ? JSON.stringify([Number(lastRow.priority) || 0, lastRow.created_at, lastRow.id]) : null,
    counts: { all, ...counts },
    // The desk's strip, on the first page only (it is the whole desk, not the filtered queue).
    ...(!after && page === 1 ? { summary: await deskSummary(c.env.DB) } : {}),
  });
});

deviceRoutes.patch('/admin/claims/:id', async (c) => {
  const admin = c.get('user')!;
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => ({}));
  const claim = await c.env.DB.prepare('SELECT * FROM warranty_claims WHERE id = ?').bind(id).first<ClaimRow>();
  if (!claim) throw notFound('Claim not found');

  const nextStage = str(body.stage, 'stage', { max: 20 }) as ClaimStage;
  if (!(CLAIM_STAGES as readonly string[]).includes(nextStage)) {
    throw badRequest(`stage must be one of: ${CLAIM_STAGES.join(', ')}`);
  }
  const current = effectiveClaimStage(claim.stage, claim.status);
  if (current !== nextStage && !CLAIM_TRANSITIONS[current].includes(nextStage)) {
    throw badRequest(`Cannot move a claim from "${current}" to "${nextStage}"`);
  }

  // Decisions are explicit admin acts with a recorded reason — misuse is
  // never auto-covered and nothing pays out automatically.
  const decisionStages: ClaimStage[] = ['approved', 'rejected', 'replaced', 'resolved'];
  const reason = str(body.reason, 'reason', { max: 1000, required: false });
  if (decisionStages.includes(nextStage) && reason.length < 5) {
    throw badRequest('A reason (min 5 characters) is required for this decision');
  }
  const stored: string | null = claim.decision ?? null;
  let sent: string | null = null;
  if (body.decision !== undefined && body.decision !== null && body.decision !== '') {
    const d = str(body.decision, 'decision', { max: 20 });
    if (!['repair', 'replace', 'reject', 'misuse'].includes(d)) {
      throw badRequest('decision must be one of: repair, replace, reject, misuse');
    }
    sent = d;
  }

  /**
   * DECIDING IS A MONEY ACT (owner decision 3, row 223). Accepting a claim
   * commits the shop to a repair or a replacement at its own cost; rejecting
   * it ends the customer's claim. An assistant receives, diagnoses, moves an
   * accepted claim into repair and closes it; the decision is a financial
   * admin's (403 FINANCIAL_SCOPE_REQUIRED, the same answer for every stage).
   */
  const decides = (MONEY_STAGES.includes(nextStage) && current !== nextStage) || (sent !== null && sent !== stored);
  // Accepting commits the shop's money to the claimant: an admin who IS the
  // claimant leaves that to the owner (a conflict, with a reason).
  const accepts = nextStage === 'approved' || nextStage === 'replaced' || sent === 'repair' || sent === 'replace';
  const authority = decides
    ? assertMoneyAuthority(c, { act: 'warranty_claim_decision', beneficiaryUserId: accepts ? claim.user_id : null, reason })
    : null;

  // G-3: THE DECISION SAYS WHAT THE STAGE SAYS. A decision sent with the move
  // must fit the stage; the one on the row is kept only while it still fits
  // (a claim reopened from «rejected» drops its «reject»), else the stage's
  // own (repairing → repair, replaced → replace, rejected → reject).
  const allowed = DECISIONS_AT[nextStage];
  if (sent !== null && !allowed.includes(sent)) {
    throw badRequest(
      'The decision does not match the stage: approved means repair or replace; rejected means reject or misuse.',
      'CLAIM_DECISION_MISMATCH'
    );
  }
  const decision: string | null = sent ?? (stored && allowed.includes(stored) ? stored : (DEFAULT_DECISION_AT[nextStage] ?? null));

  // Phase 3 (DECISIONS row 347): a claim with a LIVE Care quote is accepted by approving that quote (POST
  // /admin/claims/:id/care-approve — a financial admin's, caps re-checked), never by moving the stage. A voided
  // Care leaves an ordinary warranty claim, decided here as any other.
  if (nextStage === 'approved' && current !== 'approved' && (await careApprovalPending(c.env.DB, id))) {
    throw careRefusal('CARE_APPROVAL_REQUIRED');
  }
  // A rejected claim keeps no Care: its live benefit is voided in the same batch as the move (never once the
  // co-pay was collected — CARE_REJECT_COPAY_COLLECTED). [] without 0236 or without a live benefit.
  const careVoid = nextStage === 'rejected'
    ? [
        ...(await careVoidOnReject(c.env.DB, id, admin.id, reason || claim.decision_reason || 'rejected')),
        // Phase 5: …and no part offer the customer has not used yet ([] without 0243 or without one).
        ...(await partOffersRevokeOnReject(c.env.DB, id, admin.id, reason || claim.decision_reason || 'rejected')),
      ]
    : [];
  // Phase 8 (DECISIONS row 364): NOTHING OF LEVO CARE IS TAKEN BACK IN SILENCE. Rejecting used to void the claim's
  // Care quote and take back its part offers without a word — and misuse is exactly what Levo Care covers. The
  // move into «rejected» is refused until the desk says it means it (`confirm_care_void: true`) whenever
  //   · the claim is a Levo Care claim, or
  //   · it holds a live Care quote or an unused part offer (whatever the decision — or none: an older page), or
  //   · the decision is misuse and Levo Care was in force at the filing;
  // and so is turning an already rejected claim's decision into misuse on a device whose Care was in force.
  // The right door is the Care panel. Nothing changes for a device without Care.
  if (nextStage === 'rejected' && body.confirm_care_void !== true) {
    const entering = current !== 'rejected';
    const toMisuse = decision === 'misuse' && (entering || stored !== 'misuse');
    const careActive = async () => !!claim.unit_id && (await claimCoverVerdicts(c.env.DB, [claim])).get(id)?.care === 'active';
    const needs = (entering && (claim.claim_kind === 'care' || careVoid.length > 0)) || (toMisuse && (await careActive()));
    if (needs) {
      const cover = claim.unit_id ? (await claimCoverVerdicts(c.env.DB, [claim])).get(id) : undefined;
      throw new HttpError(
        409,
        'على هذا الجهاز ليفو كير سارية، وسوء الاستخدام هو ما تغطيه ليفو كير: اعرض على الزبون خصم ليفو كير من لوحة «ليفو كير والتكاليف» بدل الرفض. إن كان الرفض مقصوداً فأكّده، وسيُلغى عرض ليفو كير وعروض القطع غير المستخدمة. / Levo Care is in force on this device, and misuse is what Levo Care covers: offer the customer the Levo Care discount from the «Levo Care and costs» panel instead of rejecting. If the rejection is intended, confirm it — the Levo Care quote and any unused part offers will be cancelled. / لیڤۆ کێر لەسەر ئەم ئامێرە کارایە، و خراپ بەکارهێنان ئەوەیە کە لیڤۆ کێر دەیگرێتەوە: لەبری ڕەتکردنەوە، لە پانێڵی «لیڤۆ کێر و تێچووەکان»ەوە داشکاندنی لیڤۆ کێر پێشکەشی کڕیار بکە. ئەگەر ڕەتکردنەوەکە مەبەستە، پشتڕاستی بکەرەوە — پێشنیاری لیڤۆ کێر و پێشنیارە بەکارنەهاتووەکانی پارچە هەڵدەوەشێنرێنەوە.',
        'CLAIM_MISUSE_CARE_ACTIVE',
        { care_end_at: cover?.care_end_at ?? null, would_void: careVoid.length > 0 }
      );
    }
  }

  // G-4: «REPLACED» NEEDS THE REPLACEMENT. The customer is told the device was
  // replaced, so the unit must carry the replacement the owner recorded
  // (POST /admin/units/:unitId/replace) — asked here for the honest refusal,
  // and again inside the update.
  const toReplaced = nextStage === 'replaced' && current !== 'replaced';
  if (toReplaced) {
    const replaced = claim.unit_id
      ? await c.env.DB.prepare('SELECT 1 AS x FROM order_item_units WHERE id = ? AND replaced_by_unit_id IS NOT NULL')
          .bind(claim.unit_id)
          .first<{ x: number }>()
      : null;
    if (!replaced) {
      throw conflict('Record the replacement unit first (Replace unit), then set the stage to replaced.', 'CLAIM_REPLACEMENT_REQUIRED');
    }
  }

  // W-3 (row 237): reopening a closed claim (a rejected one, for another look)
  // beside another OPEN case on the same device is refused — asked inside the
  // update, so it also holds on a database without 0191's trigger. Moves
  // between open stages, and closing, are never refused: duplicate open
  // claims from before 0191 stay workable until each is closed.
  const reopening = !claimIsOpen(claim.stage, claim.status) && claimIsOpen(nextStage, stageToLegacyStatus(nextStage));
  const openBeside = async () =>
    claim.unit_id
      ? c.env.DB.prepare(
          `SELECT oc.id FROM warranty_claims oc WHERE oc.unit_id = ?1 AND oc.id <> ?2 AND NOT ${closedClaimSql('oc')} ORDER BY oc.created_at DESC LIMIT 1`
        )
          .bind(claim.unit_id, id)
          .first<{ id: string }>()
      : null;
  let res: { meta: { changes?: number } };
  try {
    const move = c.env.DB.prepare(
      `UPDATE warranty_claims
          SET stage = ?, status = ?, decision = ?, decision_reason = ?, assigned_staff = ?, admin_note = ?
        WHERE id = ? AND COALESCE(stage, '') = COALESCE(?, '')
          AND (? = 0 OR EXISTS (SELECT 1 FROM order_item_units u WHERE u.id = warranty_claims.unit_id AND u.replaced_by_unit_id IS NOT NULL))
          AND (? = 0 OR NOT ${otherOpenClaimOnUnitSql('warranty_claims.unit_id', 'warranty_claims.id')})`
    )
      .bind(
        nextStage,
        stageToLegacyStatus(nextStage),
        decision,
        reason || claim.decision_reason || '',
        admin.id,
        reason || claim.admin_note || '',
        id,
        claim.stage,
        toReplaced ? 1 : 0,
        reopening ? 1 : 0
      );
    res = careVoid.length ? ((await c.env.DB.batch([move, ...careVoid]))[0] as { meta: { changes?: number } }) : await move.run();
  } catch (e) {
    // The co-pay was collected between the read and this batch: the claim stays where it was.
    if (careVoid.length && isFenceMiss(e)) throw careRefusal('CARE_REJECT_COPAY_COLLECTED');
    if (!/CLAIM_ALREADY_OPEN/.test(e instanceof Error ? e.message : String(e))) throw e;
    res = { meta: { changes: 0 } };
  }
  if (res.meta.changes === 0) {
    const other = reopening ? await openBeside() : null;
    // Staff may see which claim holds the device.
    if (other) throw CLAIM_ALREADY_OPEN(other.id, 'desk');
    throw conflict('The claim changed while you were editing — reload and retry');
  }

  await audit(c.env.DB, admin.id, 'warranty.claim_stage', id, {
    from: current,
    to: nextStage,
    decision,
    reason,
    user_id: claim.user_id,
    unit_id: claim.unit_id,
    ...(nextStage === 'rejected' && body.confirm_care_void === true ? { care_void_confirmed: true } : {}),
    ...(authority ? { authority: authority.audit } : {}),
  });
  /**
   * THE CLAIMANT HEARS WHERE THEIR CLAIM NOW STANDS. A decision with its reason
   * was recorded here and in the audit log and told to nobody; the customer
   * found out by opening «مطالباتي» on the off chance. Only a real MOVE is
   * news — re-saving the stage a claim already has (to amend the reason) is
   * not a second announcement. The conditional UPDATE above already proved
   * this request won, so a retry that raced it never reaches this line.
   */
  if (current !== nextStage && claim.user_id !== admin.id) {
    afterResponse(
      c,
      notifyClaimStage(c.env, id, nextStage, { at: new Date().toISOString(), reason })
    );
  }
  return c.json({ success: true, stage: nextStage });
});

// ------------------------------------------------- Levo Care and the claim's money (phase 3)
mountDeviceCareRoutes(deviceRoutes);

// ------------------------------------------------- explicit serialization config

/**
 * Explicit per-product serialization/warranty configuration (never inferred
 * from the product name). Only merges the device-relevant keys; other
 * ops_policy keys (size_class etc.) are preserved untouched.
 */
deviceRoutes.post('/admin/products/:id/ops-policy', async (c) => {
  const admin = c.get('user')!;
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => ({}));
  const product = await c.env.DB.prepare('SELECT id, ops_policy, warranty_plans FROM products WHERE id = ?')
    .bind(id)
    .first<{ id: string; ops_policy: string | null; warranty_plans: string | null }>();
  if (!product) throw notFound('Product not found');

  const stored = safeParse<Record<string, unknown>>(product.ops_policy, {});
  const changes: { serialized?: boolean; warranty_base_months?: number | null } = {};
  if (body.serialized !== undefined) {
    if (typeof body.serialized !== 'boolean') throw badRequest('serialized must be true or false');
    // §29: whether a product needs a serial at preparation is the owner's.
    // Only a CHANGE of the effective answer is an attempt — echoing it is
    // not, and an echo is not written down as the product's own word either
    // (S1 review #4): a product that inherits its answer from its section
    // keeps inheriting it. The one rule: `serializedWriteVerdict`.
    if (!isOwner(c.env, admin)) {
      const verdict = await serializedWriteVerdict(c.env.DB, { prev: product, requested: body.serialized });
      if (verdict.refuse) throw serialRefuse(403, 'OWNER_ONLY', { field: 'serialized', via: verdict.refuse });
    } else {
      changes.serialized = body.serialized;
    }
  }
  if (body.warranty_base_months !== undefined) {
    // null = explicitly NOT configured → units render honest needs_config.
    changes.warranty_base_months =
      body.warranty_base_months === null ? null : int(body.warranty_base_months, 'warranty_base_months', { min: 1, max: 240 });
  }
  if (Object.keys(changes).length === 0 && body.serialized === undefined) {
    throw badRequest('Nothing to update — send serialized and/or warranty_base_months');
  }
  // The ONE writer of these keys — shared with the product document's own
  // serializer (worker/lib/productModel.ts), so the admin form, the TXT/CSV
  // imports and this route can never spell them differently.
  const policy = mergeOpsPolicy(stored, changes);

  // The same rule every product writer applies (worker/lib/warrantyPlans.ts):
  // a printer offering an active extended-warranty plan must stay serialized,
  // or the units its delivery creates cannot record the coverage it sold.
  // Judged against the plans actually STORED, with the policy as it would be
  // written — so this route cannot switch off what the product form refuses.
  // A non-printer's stored plans are legacy data the product editor owns;
  // its device keys are not held hostage to them here.
  if (await isPrinterProduct(c.env.DB, id)) {
    const next = readOpsWarranty(policy);
    const issues = printerWarrantyRules(
      {
        warranty_plans: upgradeWarranty(product.warranty_plans),
        serialized: next.serialized,
        warranty_base_months: next.warranty_base_months,
      },
      true
    );
    if (issues.length) throw badRequest(issues.join(' | '), WARRANTY_PLAN_INVALID);
  }

  // A non-owner's echo alone changes nothing, so nothing is written or audited.
  if (Object.keys(changes).length > 0) {
    await c.env.DB.prepare("UPDATE products SET ops_policy = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?")
      .bind(JSON.stringify(policy), id)
      .run();
    await audit(c.env.DB, admin.id, 'device.ops_policy', id, changes);
  }
  // Applies to FUTURE deliveries only — existing units keep their snapshots.
  // `serialized` is the EFFECTIVE answer (the product's word, else its
  // printer flag or section), the one preparation and delivery read.
  const effective = lineDevicePolicy(policy, id, await serializationContext(c.env.DB, [id])).serialized;
  return c.json({ success: true, ops_policy: { serialized: effective, warranty_base_months: policy.warranty_base_months ?? null } });
});
