/**
 * The shapes the reviews screen reads (worker/routes/reviews.ts):
 *   GET /api/reviews/admin/queue  → QueueRow (a review WITH its reward row, evidence included)
 *   GET /api/reviews/admin/list   → ListRow  (every review; staff-safe, no evidence)
 * Both share ReviewBase, so the detail pane draws either; a list row with a
 * reward fetches its QueueRow (`?review=<id>`) for the gift decision.
 */
import type { LevelOffer } from './ReviewGiftDecision';

export type RewardState = 'submitted' | 'revision_needed' | 'approved' | 'rejected';
export type PublicState = 'pending' | 'published' | 'rejected';
export type RewardKind = 'printer_gift' | 'points';

export interface ProductRef {
  id: string | null;
  name: string | null;
  name_ar: string | null;
  name_ckb?: string | null;
  /** The product page's address (absent from an older server). */
  slug?: string | null;
}

export interface ReviewBase {
  review_id: string;
  created_at: string;
  stars: number;
  body: string;
  media: Array<{ url: string; kind: 'image' | 'video' }>;
  review_status: PublicState;
  moderation_note: string;
  /** 'system' = the automatic seven-day «Levonis» review. */
  source?: string;
  customer: { id?: string; email: string; username: string | null; name?: string; lang?: string };
  product: ProductRef;
  order_id: string | null;
  /** The author can still edit (absent from an older server: treated as no). */
  customer_can_edit?: boolean;
}

export interface QualitySnapshot {
  score: number;
  tier: 1 | 2 | 3 | 4 | 5 | null;
  reasons: string[];
  textQuality: number;
  imageCount: number;
  imageQuality: number;
  videoPresent: boolean;
  videoQuality: number;
  suspiciousSignals: string[];
  rewardEligible: boolean;
}

export interface QueueRow extends ReviewBase {
  reward_id: string;
  kind: RewardKind;
  reward_state: RewardState;
  quality_score: number | null;
  quality: QualitySnapshot | null;
  /** The confirmed score and the code (DECISIONS row 301); null on a reward approved before them. */
  final_score: number | null;
  levels: number[];
  code: string | null;
  code_issued_at: string | null;
  code_redeemed_at: string | null;
  /** Row 303 R1: the reviewed printer went back, or its order was cancelled; absent from an older server. */
  code_void?: 'returned' | 'cancelled' | null;
  reason: string;
  points_awarded: number;
  decided_at?: string | null;
  decided_by?: { id: string; name: string } | null;
  entitlement_id: string | null;
  instagram: { link: string; file_url: string | null } | null;
  facts: {
    delivered: boolean;
    is_printer: boolean;
    photos: number;
    has_video: boolean;
    has_instagram: boolean;
    text_chars: number;
    written_detail: boolean;
  };
}

export interface ListRow extends ReviewBase {
  quality_score: number | null;
  reward: { kind: RewardKind; state: RewardState } | null;
}

export interface QueueAnswer {
  queue: QueueRow[];
  review_points_configured: number | null;
  gift_levels?: LevelOffer[];
  /** Per reward state; absent from an older server. */
  counts?: Partial<Record<RewardState | 'all', number>>;
}

export interface ListAnswer {
  rows: ListRow[];
  total: number;
  page: number;
  page_count: number;
  counts: Record<'all' | PublicState, number>;
  stars: { counts: Record<string, number>; total: number; avg: number | null };
  products: Array<ProductRef & { count: number }>;
}
