/**
 * Body size caps (`01-TARGET.md` §3.2 step 5).
 *
 * The default is 1 MB. The exceptions are not guessed: each row names the
 * exact call site in `worker/routes/` and the constant that call site checks,
 * and `test/uploadClasses.test.ts` re-reads both out of the source — a new
 * `c.req.formData()` mount, or a raised constant, fails the suite until this
 * table is updated. That is the "generated from the code rather than guessed"
 * requirement, run as a test instead of a codegen step so it cannot go stale.
 *
 * THE CAP IS ON THE ENVELOPE, NOT THE FILE. `Content-Length` counts the whole
 * multipart body: boundaries, part headers, the other fields. The gateway
 * allows `maxBytes + FORM_OVERHEAD_BYTES` for a multipart class and leaves the
 * exact per-file refusal — with its precise "max 40 MB" message — to the route
 * that already produces it. The gateway stops a body that could not possibly
 * be legitimate before an isolate reads it; it does not duplicate validation.
 *
 * JSON CLASSES EXIST FOR THE SAME REASON. `POST /api/admin/template/apply`
 * legitimately carries `MAX_TEMPLATE_CHARS` = 1,500,000 characters, which in
 * Arabic is several megabytes of UTF-8: a flat 1 MB cap would have refused a
 * real admin save at the edge, with no route ever seeing it. Admin bodies are
 * authenticated, apex-only and `admin-write` rate-limited, so a larger cap
 * there costs nothing an anonymous surface would pay.
 *
 * `BODY_LIMIT_MODE=log` is the escape hatch: it counts what it would have
 * refused and forwards anyway. It exists so that a body the dark parity corpus
 * finds and this table did not anticipate is a var change, not an incident.
 */

export const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;
export const FORM_OVERHEAD_BYTES = 256 * 1024;

const MB = 1024 * 1024;

export interface BodyClass {
  /** matched with `startsWith` against the request path */
  prefix: string;
  methods: readonly string[];
  kind: 'multipart' | 'json' | 'binary';
  /** the largest legitimate payload the route accepts */
  maxBytes: number;
  /** `<file>#<constant>` — where the number comes from */
  source: string;
  /** the route file that must still contain the upload call for a multipart row to be justified */
  routeFile?: string;
}

export const UPLOAD_CLASSES: readonly BodyClass[] = [
  // The whole-body door: since 0156 its per-kind limits are admin settings (`uploadLimits`), but the
  // route buffers the body and caps every request at SIMPLE_UPLOAD_HARD_CAP whatever they say.
  { prefix: '/api/uploads', methods: ['POST'], kind: 'multipart', maxBytes: 40 * MB, source: 'worker/routes/uploads.ts#SIMPLE_UPLOAD_HARD_CAP', routeFile: 'uploads.ts' },
  // Resumable sessions (0156): `PUT /api/uploads/sessions/:id/parts/:n` is ONE raw part (application/octet-stream,
  // no multipart envelope) of at most `chunk_bytes`, whose admin ceiling is SESSION_PART_MAX_BYTES. The
  // multipart kind's 256 KB allowance is slack here, not a need; the route refuses over `chunk_bytes` itself.
  { prefix: '/api/uploads/sessions', methods: ['PUT'], kind: 'multipart', maxBytes: 40 * MB, source: 'worker/lib/uploadEntity.ts#SESSION_PART_MAX_BYTES', routeFile: 'uploadSessions.ts' },
  { prefix: '/api/kyc/upload', methods: ['POST'], kind: 'multipart', maxBytes: 8 * MB, source: 'worker/routes/kyc.ts#IMAGE_MAX', routeFile: 'kyc.ts' },
  { prefix: '/api/merchant-application/photo', methods: ['POST'], kind: 'multipart', maxBytes: 8 * MB, source: 'worker/routes/merchantApplication.ts#PHOTO_MAX', routeFile: 'merchantApplication.ts' },
  { prefix: '/api/marketplace/requests', methods: ['POST'], kind: 'multipart', maxBytes: 40 * MB, source: 'packages/contracts/src/requestFiles.ts#WHOLE_BODY_MAX_BYTES', routeFile: 'marketplace.ts' },
  { prefix: '/api/reviews/uploads', methods: ['POST'], kind: 'multipart', maxBytes: 40 * MB, source: 'worker/routes/reviews.ts#VIDEO_MAX', routeFile: 'reviews.ts' },
  { prefix: '/api/devices/claims/upload', methods: ['POST'], kind: 'multipart', maxBytes: 40 * MB, source: 'worker/routes/devices.ts#CLAIM_VIDEO_MAX', routeFile: 'devices.ts' },
  { prefix: '/api/admin/import', methods: ['POST'], kind: 'multipart', maxBytes: 40 * MB, source: 'worker/routes/adminImport.ts#MAX_ZIP_BYTES', routeFile: 'adminImport.ts' },
  { prefix: '/api/admin/template/parse-zip', methods: ['POST'], kind: 'multipart', maxBytes: 15 * MB, source: 'worker/routes/template.ts#MAX_ZIP_BYTES', routeFile: 'template.ts' },
  // Trade-in photos: one image per POST to /api/trade-in/requests/:id/photos,
  // converted to WebP by the route; its own 8 MB cap is the ceiling.
  { prefix: '/api/trade-in/requests', methods: ['POST'], kind: 'multipart', maxBytes: 8 * MB, source: 'worker/routes/tradeIn.ts#PHOTO_MAX_BYTES', routeFile: 'tradeIn.ts' },
  // Photo search (DECISIONS row 350): ONE JSON body carrying the shopper's photo as a data URL,
  // at most IMAGE_MAX_BYTES of picture, i.e. ~4/3 of that in base64 plus the envelope (~2.0 MB).
  // The route re-checks the real byte length itself; this only lets a legitimate photo past the edge.
  // Explicit binary crop and a transient resized attachment inside the existing assistant envelope.
  { prefix: '/api/search/visual/product', methods: ['POST'], kind: 'binary', maxBytes: 2 * MB, source: 'worker/routes/searchImage.ts#CROP_BYTES', routeFile: 'searchImage.ts' },
  { prefix: '/api/support/assistant', methods: ['POST'], kind: 'json', maxBytes: 2 * MB, source: 'worker/lib/search/imageSearch.ts#IMAGE_MAX_BYTES', routeFile: 'support.ts' },
  { prefix: '/api/search/image', methods: ['POST'], kind: 'json', maxBytes: 2 * MB, source: 'worker/lib/search/imageSearch.ts#IMAGE_MAX_BYTES', routeFile: 'searchImage.ts' },
  { prefix: '/api/print-quote/uploads', methods: ['POST'], kind: 'multipart', maxBytes: 40 * MB, source: 'worker/routes/printQuote.ts#MODEL_MAX_BYTES', routeFile: 'printQuote.ts' },
  // Levonis Print Cloud (0215): a customer's model, STL/3MF/OBJ; the owner may lower the limit in settings, never raise it past this.
  { prefix: '/api/print-cloud/v1/files', methods: ['POST'], kind: 'multipart', maxBytes: 40 * MB, source: 'worker/lib/printCloud/settings.ts#MODEL_UPLOAD_CEILING_BYTES', routeFile: 'printCloud.ts' },
  // Main-page brand marks and service icons. Small by design and WebP-only —
  // the route refuses anything else by magic bytes — so the gateway's ceiling
  // is the route's own limit rather than the generic 40 MB upload class.
  { prefix: '/api/admin/site-media', methods: ['POST'], kind: 'multipart', maxBytes: 2 * MB, source: 'worker/lib/siteMedia.ts#SITE_MEDIA_MAX_BYTES', routeFile: 'admin.ts' },
  /**
   * The picture an admin puts on a section's home-page card (migration 0100).
   *
   * The SAME ceiling and the same constant as the brand marks beside it, and
   * deliberately not a second number: both are main-page artwork, both are
   * refused unless the magic bytes say WebP, and both land in
   * `UiUx/MainPage/`. A separate limit here would be a second answer to one
   * question, and the one that drifted would be found by an owner whose upload
   * was refused for a reason the panel could not explain.
   *
   * The prefix carries `/catalogs` rather than being the whole taxonomy mount:
   * everything else under `/api/admin/taxonomy` is JSON and must stay on the
   * 4 MB admin class, and the suffix `/image` cannot be expressed here because
   * a class matches a prefix, not a pattern.
   */
  { prefix: '/api/admin/taxonomy/catalogs', methods: ['POST'], kind: 'multipart', maxBytes: 2 * MB, source: 'worker/lib/siteMedia.ts#SITE_MEDIA_MAX_BYTES', routeFile: 'adminTaxonomy.ts' },
  /**
   * The Creative Studio's two upload doors (DECISIONS row 270): a picture for
   * the asset library (`POST …/assets`) and an export the editor rendered in
   * the browser (`POST …/documents/:id/exports`). Both read one multipart file
   * through the route's `formFile`, capped by MAX_FILE_BYTES; without a class
   * here the 4 MB admin JSON class would refuse a legitimate 5–15 MB picture
   * at the edge. Two prefixes rather than the whole mount, so every other
   * studio mutation keeps the admin JSON cap (`/documents` also takes the JSON
   * saves; they are authenticated and apex-only, as the policy row says).
   */
  { prefix: '/api/admin/creative-studio/assets', methods: ['POST'], kind: 'multipart', maxBytes: 15 * MB, source: 'worker/lib/creative/files.ts#MAX_FILE_BYTES', routeFile: 'adminCreativeStudio.ts' },
  { prefix: '/api/admin/creative-studio/documents', methods: ['POST'], kind: 'multipart', maxBytes: 15 * MB, source: 'worker/lib/creative/files.ts#MAX_FILE_BYTES', routeFile: 'adminCreativeStudio.ts' },
];

export const JSON_CLASSES: readonly BodyClass[] = [
  // 1,500,000 chars × up to 4 bytes/char, rounded up: the template text itself.
  { prefix: '/api/admin/template', methods: ['POST'], kind: 'json', maxBytes: 6 * MB, source: 'worker/routes/template.ts#MAX_TEMPLATE_CHARS' },
  // Every other admin mutation: apex-only, admin-authenticated, admin-write
  // limited. A product save with every option, colour, variant and translation
  // is the biggest of them and stays far below this.
  { prefix: '/api/admin', methods: ['POST', 'PUT', 'PATCH'], kind: 'json', maxBytes: 4 * MB, source: 'policy: admin surfaces are authenticated and apex-only' },
];

export const BODY_CLASSES: readonly BodyClass[] = [...UPLOAD_CLASSES, ...JSON_CLASSES];

/** The largest body the gateway will forward for this request. */
export function maxBodyBytes(path: string, method: string, classes: readonly BodyClass[] = BODY_CLASSES): number {
  let best: BodyClass | null = null;
  for (const u of classes) {
    if (!path.startsWith(u.prefix)) continue;
    if (!u.methods.includes(method.toUpperCase())) continue;
    if (!best || u.prefix.length > best.prefix.length || (u.prefix.length === best.prefix.length && u.maxBytes > best.maxBytes)) best = u;
  }
  return best ? best.maxBytes + (best.kind === 'multipart' ? FORM_OVERHEAD_BYTES : 0) : DEFAULT_MAX_BODY_BYTES;
}
