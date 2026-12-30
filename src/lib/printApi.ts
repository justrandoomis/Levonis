/**
 * THE PRINT-REQUEST CLIENT.
 *
 * One place that knows the shapes `/api/marketplace/print/*` returns, so the
 * wizard, the request detail panel and the viewer page cannot drift apart by
 * each re-declaring them slightly differently.
 *
 * WHAT IS DELIBERATELY ABSENT. The server strips `cost_lines`, `cost_iqd`,
 * `floor_iqd` and `margin_percent` from every customer- and merchant-facing
 * response, so those fields do not appear here either. A type that named them
 * would invite a component to read a field that is never sent and render
 * `undefined` — or worse, tempt someone into "fixing" the server to send it.
 * What a customer gets is the range, the confidence, and why.
 */

import { api } from './api';
import type { Estimate, EstimateCoverage } from './printEstimate';

export type PrintProcess = 'fdm' | 'resin';
export type PrintQuality = 'draft' | 'standard' | 'fine' | 'ultra';
export type Confidence = 'high' | 'medium' | 'low';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** Mirrors `ModelWarning` in worker/lib/modelGeometry.ts, code list included:
 *  a union rather than `string` so a UI that words these cannot silently miss
 *  one the analyser can actually emit. */
export type ModelWarningCode =
  | 'NOT_WATERTIGHT'
  | 'ZERO_VOLUME'
  | 'INVERTED_NORMALS'
  | 'VERY_LARGE'
  | 'VERY_SMALL'
  | 'THIN_FEATURES'
  | 'HEAVY_OVERHANG'
  | 'MANY_PARTS'
  | 'TOPOLOGY_NOT_ANALYSED'
  | 'HUGE_MESH'
  | 'UNIT_ASSUMED'
  | 'DEGENERATE_TRIANGLES';

export interface ModelWarning {
  code: ModelWarningCode;
  detail?: Record<string, number | string>;
  severity: 'info' | 'warning' | 'blocking';
}

/** Mirrors `ModelAnalysis` in worker/lib/modelGeometry.ts. */
export interface ModelAnalysis {
  format: string;
  capability: {
    previewable: boolean;
    measurable: boolean;
    sliceable: boolean;
    convertible: boolean;
    reference_only: boolean;
  };
  measured: boolean;
  reason?: string;
  unit: 'mm';
  unit_source: 'declared' | 'assumed';
  dimensions_mm: Vec3;
  bbox_min_mm: Vec3;
  bbox_max_mm: Vec3;
  volume_mm3: number;
  surface_area_mm2: number;
  triangle_count: number;
  shell_count: number | null;
  watertight: boolean | null;
  overhang_area_mm2: number;
  overhang_ratio: number;
  complexity: number;
  warnings: ModelWarning[];
  title?: string;
  suggested_material?: string;
  suggested_colors?: string[];
}

/**
 * Exactly what `publicMaterial` in worker/routes/printRequests.ts sends — no
 * density, no price per kg, no waste factor. Those are the shop's economics
 * and the wizard has no business knowing them; it asks the server for a price
 * instead of computing one.
 */
export interface PrintMaterialInfo {
  id: string;
  process: PrintProcess;
  name_ar: string;
  name_en: string;
  /** ABS/ASA need a chamber. Shown as a hint, enforced by the matcher. */
  needs_enclosure: boolean;
  /** CF/GF fill needs a hardened nozzle. Same: a hint here, a rule there. */
  abrasive: boolean;
}

export interface FormatInfo {
  id: string;
  previewable: boolean;
  measurable: boolean;
  sliceable: boolean;
  convertible: boolean;
  reference_only: boolean;
}

export interface PrintCatalog {
  materials: PrintMaterialInfo[];
  processes: PrintProcess[];
  qualities: Array<{ id: PrintQuality; layer_mm: number }>;
  capabilities: string[];
  formats: FormatInfo[];
  min_job_iqd: number;
}

/** The public half of `Quote` — the shop's cost breakdown is not in it. */
export interface PublicQuote {
  priced: boolean;
  reason?: string;
  process: PrintProcess;
  material_id: string;
  printed_volume_cm3: number;
  material_grams: number;
  print_time_minutes: number;
  total_time_minutes: number;
  price_iqd: number;
  price_low_iqd: number;
  price_high_iqd: number;
  confidence: Confidence;
  confidence_reasons: string[];
  unit_price_iqd: number;
  /** Hardware ids the catalogue no longer has. */
  accessories_unknown?: string[];
  /** Present when the range spans the catalogue because no material was chosen. */
  range_basis?: 'materials';
}

/** What `POST /quote` answers: the engine's public half, and BESIDE it the
 *  `Estimate` contract every pricing surface converges on (E3). */
export interface PublicQuoteAnswer {
  quote: PublicQuote;
  estimate: Estimate;
}

export interface PrintSpec {
  process: PrintProcess;
  material_id: string;
  color_hex: string;
  color_name: string;
  quality: PrintQuality;
  infill_percent: number;
  supports: boolean;
  colors_count: number;
  post_processing_minutes: number;
  quantity: number;
}

/** What `GET /api/marketplace/print/requests/:id` returns under `print`. */
export interface PrintFacts extends PrintSpec {
  primary_file_id: string | null;
  source_kind: string;
  source_provider: string;
  source_url: string;
  source_meta: Record<string, unknown>;
  analysis: ModelAnalysis | null;
  estimate: Partial<PublicQuote> & { coverage?: EstimateCoverage };
  estimate_low_iqd: number | null;
  estimate_high_iqd: number | null;
  estimate_confidence: Confidence | null;
  completeness: number;
  required_capabilities: string[];
  /** R10 (P1-05): the model files of the request the estimate did not price. */
  models_unpriced?: number;
}

/** A part as every reader of the request sees it (P1-05; the public projection of the model). */
export interface RequestPartV3 {
  id: string;
  position: number;
  name: string;
  quantity: number;
  process: '' | 'fdm' | 'resin';
  process_unsure: boolean;
  stated_dims: Vec3 | null;
  measured_file_id: string | null;
  notes: string;
  review_state: string;
  review_reasons: string[];
  materials: Array<{
    id: string;
    position: number;
    material_id: string;
    material_unsure: boolean;
    colors: Array<{ mode: string; hex: string; label: string; palette: string; ref: string }>;
    finish: string;
  }>;
}

/** What `GET /api/marketplace/print/requests/:id` adds beside `print` (P1-05). */
export interface RequestModelSummary {
  parts_count: number;
  pieces_per_set: number;
  sets: number;
  materials: string[];
  processes: string[];
  review_state: string;
  review_reasons: string[];
}

/**
 * A row of the customer's own list. Richer than the public board's shape on
 * purpose — this route is owner-scoped in SQL, the board's is a whitelist.
 */
export interface MyRequestRow {
  id: string;
  title: string;
  state: string;
  quantity: number;
  material: string;
  color: string;
  budget_iqd: number | null;
  deadline: string | null;
  governorate: string;
  offer_count: number;
  file_count: number;
  /**
   * The owner's own first picture, as its authorised route
   * (`/api/marketplace/requests/:id/files/:fileId`, plan B3); null without
   * one, absent on an older Worker.
   */
  cover_url?: string | null;
  created_at: string;
  /** P1-05: the parts, pieces a set, review and R10 — absent on an older Worker. */
  summary?: { parts_count: number; pieces_per_set: number; review_state: string; estimate_complete: boolean; models_unpriced: number };
  /** null for a request made before the print system, or never published. */
  print: {
    process: PrintProcess;
    material_id: string;
    color_hex: string;
    color_name: string;
    quality: PrintQuality;
    estimate_low_iqd: number | null;
    estimate_high_iqd: number | null;
    estimate_confidence: Confidence | null;
    completeness: number;
    primary_file_id: string | null;
    primary_file_name: string;
    primary_format: string;
    has_preview: boolean;
    source_kind: string;
    source_provider: string;
  } | null;
  /** Present only after the customer picked an offer. */
  accepted: {
    offer_id: string;
    order_id: string | null;
    merchant_name: string;
    price_iqd: number | null;
    /** Offers V2 (0159): the chosen offer's delivery fee, 0 for a pickup; absent on an older Worker. */
    delivery_fee_iqd?: number;
    /** What the escrow holds: price + delivery fee (the offers list's `total_iqd`); absent on an older Worker. */
    total_iqd?: number | null;
    completion_days: number | null;
    /** P1-05 review 6: the order makes only some parts (absent for a whole order or an older Worker). */
    covers_all?: false;
    uncovered_count?: number;
    /** The order carries substitutes the customer accepted. */
    substitutes?: true;
  } | null;
}

export interface LinkInfo {
  resolved: boolean;
  reason?: string;
  name?: string;
  creator?: string;
  description?: string;
  images?: string[];
  license?: string;
  material?: string;
  colors?: string[];
  weight_g?: number;
  print_minutes?: number;
  plates?: number;
}

export interface LinkResult {
  link: { provider: string; external_id: string; canonical_url: string; host: string };
  info: LinkInfo;
}

export interface ViewerMeta {
  name: string;
  format: string;
  dimensions_mm: Vec3 | null;
  volume_mm3: number;
  triangle_count: number;
  shell_count: number | null;
  expires_at: string;
}

const BASE = '/api/marketplace/print';

export const printApi = {
  catalog: () => api.get<PrintCatalog>(`${BASE}/catalog`),

  /** `analysis` is null with `measure: 'later'` when the model is above the size a Worker measures (R3). */
  analyze: (requestId: string, fileId: string) =>
    api.post<{ analysis: ModelAnalysis | null; measure?: 'later'; code?: string; limit_bytes?: number }>(
      `${BASE}/requests/${requestId}/files/${fileId}/analyze`
    ),

  link: (url: string) => api.post<LinkResult>(`${BASE}/link`, { url }),

  quote: (body: Record<string, unknown>) => api.post<PublicQuoteAnswer>(`${BASE}/quote`, body),

  publish: (requestId: string, body: Record<string, unknown>) =>
    api.post<{ notified: number; matched: number; estimate: PublicQuote }>(
      `${BASE}/requests/${requestId}/publish`,
      body
    ),

  /** A page of the customer's own requests (plan B3: `cursor`, `limit`); `next_cursor` is absent on an older Worker. */
  myRequests: (cursor: string | null = null, limit?: number, filters?: { q?: string; states?: string; governorate?: string; process?: string }) => {
    const p = new URLSearchParams();
    for (const [field, value] of Object.entries(filters ?? {})) if (value) p.set(field, value);
    if (cursor) p.set('cursor', cursor);
    if (limit) p.set('limit', String(limit));
    const qs = p.toString();
    return api.get<{ requests: MyRequestRow[]; next_cursor?: string | null }>(`${BASE}/my-requests${qs ? `?${qs}` : ''}`);
  },

  facts: (requestId: string) =>
    api.get<{
      print: PrintFacts | null;
      is_owner: boolean;
      /** P1-05: absent on an older Worker. */
      model?: { parts: RequestPartV3[] } | null;
      summary?: RequestModelSummary | null;
      /** P1-05 review 4: the revision these parts belong to — an offer sends it back. */
      revision_hash?: string;
    }>(`${BASE}/requests/${requestId}`),

  viewerToken: (requestId: string, fileId: string) =>
    api.post<{ token: string; url: string; expires_at: string }>(
      `${BASE}/requests/${requestId}/files/${fileId}/viewer-token`
    ),

  /**
   * Copy a request and PUBLISH the copy (it goes through matching). When the
   * publish step fails the copy is kept as a draft and `published` says so —
   * the caller must tell the customer rather than assume it went live.
   */
  repeat: (requestId: string) =>
    api.post<{
      request_id: string;
      files: number;
      published: boolean;
      publish_error?: string;
      matching?: { considered: number; eligible: number; notified: number };
    }>(`${BASE}/requests/${requestId}/repeat`),
};

/**
 * A range reads as one price when both ends round to the same number, which is
 * what happens on small jobs. Say it once rather than "18,000 – 18,000".
 */
export function priceRange(low: number | null, high: number | null, fmt: (n: number) => string): string {
  if (low === null && high === null) return '';
  if (low === null) return fmt(high as number);
  if (high === null || high === low) return fmt(low);
  return `${fmt(low)} – ${fmt(high)}`;
}

export function mmSize(d: Vec3 | null | undefined): string {
  if (!d) return '';
  const r = (n: number) => (n >= 100 ? Math.round(n) : Math.round(n * 10) / 10);
  return `${r(d.x)} × ${r(d.y)} × ${r(d.z)}`;
}

export function cm3(volumeMm3: number): number {
  return Math.round((volumeMm3 / 1000) * 10) / 10;
}

/** Minutes → "2 س 15 د" / "2h 15m", never "135 minutes". */
export function duration(minutes: number, ar: boolean): string {
  const m = Math.max(0, Math.round(minutes));
  const h = Math.floor(m / 60);
  const rest = m % 60;
  if (!h) return ar ? `${rest} د` : `${rest}m`;
  if (!rest) return ar ? `${h} س` : `${h}h`;
  return ar ? `${h} س ${rest} د` : `${h}h ${rest}m`;
}
