/**
 * The desk's shapes (worker/lib/tradeInAdminQueue.ts `adminQueue`, worker/lib/tradeIn.ts
 * `requestView(…, 'staff' | 'owner')`). Staff read the offer, the ceiling and the final value —
 * never a cost, a margin or a parameter; the owner's valuation record is its own door.
 */
import type { PhotoView, RequestView, TradeInFamily, TradeInStage, TradeInStatus } from '../tradeIn/model';
import { ownerReviewOf, type OwnerReviewReason } from '../../../packages/pricing/src/tradeInOwnerReview';

export type QueueChip =
  | 'awaiting_device'
  | 'inspecting'
  | 'decision'
  | 'credit_ready'
  | 'awaiting_new_device'
  | 'completed'
  | 'closed'
  | 'device_to_collect'
  | 'overdue'
  | 'needs_owner';
/** The stage tabs of the queue, in the order the work flows (server chips). */
export const QUEUE_CHIPS: readonly QueueChip[] = ['awaiting_device', 'inspecting', 'decision', 'credit_ready', 'awaiting_new_device', 'device_to_collect', 'completed', 'closed'];
/** The work filters across the stages: what is late, what only the owner can move on. */
export const WORK_FILTERS: readonly QueueChip[] = ['overdue', 'needs_owner'];
/** Tabs where what waited longest comes first. */
export const OLDEST_FIRST: ReadonlySet<string> = new Set(['awaiting_device', 'inspecting', 'decision', 'device_to_collect', 'overdue', 'needs_owner']);

/** The owner's settings, one sub-page each (TradeInSettings, its own lazy chunk). */
export type SettingsSection = 'pnl' | 'values' | 'policy' | 'ai' | 'refs' | 'rules';
export const SETTINGS_SECTIONS: readonly SettingsSection[] = ['pnl', 'values', 'policy', 'ai', 'refs', 'rules'];

export type SerialMatch = 'match' | 'mismatch' | 'unrecorded' | 'not_applicable';

export interface QueueRow {
  id: string;
  status: TradeInStatus;
  stage: TradeInStage;
  chip: QueueChip;
  family: TradeInFamily;
  scope: string;
  order_id: string;
  name: string;
  image: string;
  target_name: string;
  offer_iqd: number | null;
  ceiling_iqd: number | null;
  final_value_iqd: number | null;
  customer_name: string | null;
  customer_phone: string | null;
  flags: {
    serial: SerialMatch | null;
    hours: boolean;
    above_ceiling: boolean;
    overdue: boolean;
    cutover: boolean;
    /** «بانتظار مراجعة المالك» (server: the same definition as `ownerReviewOf`). */
    needs_owner?: boolean;
    /** Why it waits for the owner (round 2; absent from an older server). */
    owner_review?: OwnerReviewReason | null;
  };
  created_at: string;
  submitted_at: string | null;
  /** When the device reached the shop (redesign 2026-12-14; absent from an older server). */
  intake_at?: string | null;
  offer_expires_at: string | null;
  updated_at: string;
}

export interface QueueAnswer {
  requests: QueueRow[];
  counts: Partial<Record<QueueChip, number>> & Record<string, number>;
  next_cursor: string | null;
}

export interface StaffIntake {
  received_at: string;
  serial_matched: boolean;
  by: string | null;
  by_name: string | null;
  serial_norm: string | null;
  serial_match: SerialMatch | null;
  hours_seen: number | null;
  hours_declared: number | null;
  hours_flag: boolean;
  findings: string;
  serial_override: boolean;
}

export interface AdminRequestView extends Omit<RequestView, 'intake' | 'components'> {
  previews?: number;
  offer_expires_at?: string | null;
  ceiling_iqd?: number | null;
  ceiling_at?: string | null;
  above_ceiling?: boolean;
  intake: StaffIntake | null;
  intake_photos?: Array<PhotoView & { proves: string }>;
  declared_vs_intake?: Array<{ role: string; field: string; declared: unknown; seen: unknown }>;
  device_returned_at?: string | null;
  cutover?: boolean;
  components: Array<RequestView['components'][number] & { intake_inputs?: Record<string, unknown> }>;
  /** Row 369: what the AI look saw, newest first (staff). */
  ai_assessments?: AiAssessment[];
  /** The serial on record for the unit sold (owner decision 2026-12-14: the desk sees it at intake). */
  expected_serial?: string | null;
  /** The owner's view carries the rules instead of the questions. */
  rules?: Partial<Record<TradeInFamily, unknown>>;
}

export interface AiAssessment {
  status: 'ok' | 'failed' | 'skipped' | 'pending';
  code?: string;
  photos?: number;
  at: string;
  verdict?: {
    grade: string;
    confidence: string;
    model_match: string;
    hours_seen: number | null;
    issues: string[];
    asked_bp: number;
    adjust_bp: number;
    reason_ar: string;
    reason_en: string;
    /** The Sorani reason (round 2, 2026-12-15); absent from a look made before it. */
    reason_ckb?: string;
    staff_note: string;
    /** The issues in words (redesign 2026-12-14; absent from an older server). */
    issue_labels?: Array<{ code: string; ar: string; en: string; ckb: string }>;
  };
}

export interface DetailResponse {
  request: AdminRequestView;
  customer: { id: string; name: string; email: string; phone_e164: string | null; username: string | null } | null;
  financial_scope: boolean;
  owner_scope?: boolean;
}

/**
 * «بانتظار مراجعة المالك» for the open request — the queue's own definition (`ownerReviewOf`,
 * packages/pricing/src/tradeInOwnerReview.ts), read from the detail's facts.
 */
export function ownerReviewOfView(r: Pick<AdminRequestView, 'status' | 'intake' | 'credit_order'>): OwnerReviewReason | null {
  return ownerReviewOf({ status: r.status, intake_at: r.intake?.received_at ?? null, serial_match: r.intake?.serial_match ?? null, credit_order_status: r.credit_order?.status ?? null });
}
