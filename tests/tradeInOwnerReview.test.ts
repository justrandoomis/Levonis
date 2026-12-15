/**
 * ROUND 2 OF THE TRADE-IN DESK (owner decisions 2026-12-15; DECISIONS row 403 addendum).
 *
 *   «بانتظار مراجعة المالك»   ONE definition: `ownerReviewOf` (packages/pricing/src/tradeInOwnerReview.ts)
 *                             and the queue's `OWNER_REVIEW_SQL` (worker/lib/tradeInAdminQueue.ts) agree
 *                             on every combination of status × intake × serial × credit order; the chip,
 *                             its count and the row flag read the SQL, the detail pane the function
 *   Sorani AI reasons         the look writes reason_ckb beside reason_ar / reason_en (schema, prompt,
 *                             parse); Arabic passed off as Sorani is dropped; the desk shows the Sorani,
 *                             falling back to the Arabic for an older look; the customer sees only their
 *                             own language
 *
 * LOCAL ONLY. Run: TZ=UTC node --import tsx --test tests/tradeInOwnerReview.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { ownerReviewOf, type OwnerReviewFacts } from '../packages/pricing/src/tradeInOwnerReview';
import { OWNER_REVIEW_SQL } from '../worker/lib/tradeInAdminQueue';
import { ASSESS_SCHEMA, ASSESS_SYSTEM, publicAiNote, soraniReason, validateVerdict, type AiVerdict } from '../worker/lib/tradeInAi';
import { aiReasonText } from '../src/components/tradeIn/model';
import { ownerReviewOfView } from '../src/components/adminTradeIn/types';
import { ADMIN_COPY } from '../src/components/adminTradeIn/copy';
import { get, json, post } from './fixtures/app';
import { OWNER, STAFF, adminApp, restoreFetch, seed, submitted } from './sv2_tradein_fixture';

test.after(restoreFetch);

const src = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

const STATUSES = ['draft', 'submitted', 'under_review', 'value_changed', 'approved_as_estimated', 'customer_accepted', 'awaiting_payment', 'completed', 'cancelled', 'customer_rejected'];
const INTAKES = [null, '2026-12-10T09:00:00.000Z'];
const SERIALS = [null, 'match', 'mismatch', 'unrecorded', 'not_applicable'];
/** The credit's order: none, an active redemption on an order in some status, or a released one. */
const CREDITS: Array<{ state: 'active' | 'released'; order: string } | null> = [
  null,
  { state: 'active', order: 'delivered' },
  { state: 'active', order: 'shipped' },
  { state: 'active', order: 'cancelled' },
  { state: 'released', order: 'delivered' },
];

test('«بانتظار مراجعة المالك»: the queue SQL and ownerReviewOf agree on every status × intake × serial × credit order (500 cases)', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE trade_in_requests (id TEXT PRIMARY KEY, status TEXT, intake_at TEXT, intake_serial_match TEXT, coupon_id TEXT);
           CREATE TABLE coupon_redemptions (coupon_id TEXT, order_id TEXT, state TEXT);
           CREATE TABLE orders (id TEXT PRIMARY KEY, status TEXT);`);
  const facts = new Map<string, OwnerReviewFacts>();
  let n = 0;
  for (const status of STATUSES)
    for (const intake of INTAKES)
      for (const serial of SERIALS)
        for (const credit of CREDITS) {
          const id = `tin_${++n}`;
          const coupon = credit ? `cp_${n}` : null;
          db.prepare('INSERT INTO trade_in_requests VALUES (?, ?, ?, ?, ?)').run(id, status, intake, serial, coupon);
          if (credit) {
            db.prepare('INSERT INTO orders VALUES (?, ?)').run(`o_${n}`, credit.order);
            db.prepare('INSERT INTO coupon_redemptions VALUES (?, ?, ?)').run(coupon, `o_${n}`, credit.state);
          }
          // What the detail view carries (worker/lib/tradeIn.ts requestView): the active, not cancelled order.
          const live = credit && credit.state === 'active' && credit.order !== 'cancelled' ? credit.order : null;
          facts.set(id, { status, intake_at: intake, serial_match: serial, credit_order_status: live });
        }
  const rows = db.prepare(`SELECT r.id AS id, (${OWNER_REVIEW_SQL}) AS why FROM trade_in_requests r`).all() as Array<{ id: string; why: string | null }>;
  assert.equal(rows.length, 500);
  let waiting = 0;
  for (const r of rows) {
    const want = ownerReviewOf(facts.get(r.id)!);
    assert.equal(r.why, want, `${r.id} ${JSON.stringify(facts.get(r.id))}`);
    if (want) waiting++;
  }
  // 2 deciding statuses × received × 2 owner serials × 5 credits = 20; awaiting_payment with a live delivered order: 2 intakes × 5 serials = 10.
  assert.equal(waiting, 30);
  assert.equal(ownerReviewOf({ status: 'under_review', intake_at: 'x', serial_match: 'mismatch', credit_order_status: null }), 'serial');
  assert.equal(ownerReviewOf({ status: 'awaiting_payment', intake_at: 'x', serial_match: 'match', credit_order_status: 'delivered' }), 'complete');
  assert.equal(ownerReviewOf({ status: 'value_changed', intake_at: 'x', serial_match: 'mismatch', credit_order_status: null }), null, 'the customer answers next');
  assert.equal(ownerReviewOf({ status: 'submitted', intake_at: null, serial_match: null, credit_order_status: null }), null, 'not received yet');
});

test('the chip, its count, the row flag and the detail pane agree on a real request: received with no serial on record → «serial»; approved by the owner → nothing', async () => {
  const raw = seed();
  const id = await submitted(raw);
  const res = await post(adminApp(raw, STAFF), `/api/admin/trade-in/requests/${id}/intake`, { serial: 'SCANNED00042', handover: 'store', hours: 0 });
  assert.equal(res.status, 200, await res.clone().text());
  const queue = async () => (await json(await get(adminApp(raw, STAFF), '/api/admin/trade-in/requests?chip=needs_owner'))) as { requests: Array<Record<string, any>>; counts: Record<string, number> };
  const detail = async () => (await json(await get(adminApp(raw, STAFF), `/api/admin/trade-in/requests/${id}`))).request;
  let q = await queue();
  assert.deepEqual(q.requests.map((r) => r.id), [id]);
  assert.equal(q.counts.needs_owner, 1);
  assert.equal(q.requests[0].flags.needs_owner, true);
  assert.equal(q.requests[0].flags.owner_review, 'serial');
  assert.equal(ownerReviewOfView(await detail()), 'serial', 'the pane reads the same definition from the view');
  assert.equal((await post(adminApp(raw, OWNER), `/api/admin/trade-in/requests/${id}/approve`, { owner_reason: 'serial read off the plate' })).status, 200);
  q = await queue();
  assert.equal(q.counts.needs_owner, 0);
  assert.deepEqual(q.requests, []);
  assert.equal(ownerReviewOfView(await detail()), null);
  // Every row carries the reason (null when nothing waits on the owner).
  const all = (await json(await get(adminApp(raw, STAFF), '/api/admin/trade-in/requests'))) as { requests: Array<Record<string, any>> };
  assert.ok(all.requests.every((r) => r.flags.owner_review === null && r.flags.needs_owner === false));
});

test('the desk reads the one definition: no copy of the rule in the pane or the decision bar; the label in three languages, real Sorani', () => {
  const detail = src('src/components/adminTradeIn/TradeInDetail.tsx');
  const bar = src('src/components/adminTradeIn/ValuePanel.tsx');
  assert.match(detail, /ownerReviewOfView\(r\)/);
  assert.match(bar, /ownerReviewOfView\(req\) === 'complete'/);
  for (const s of [detail, bar]) assert.doesNotMatch(s, /credit_order\?\.status === 'delivered'/, 'the delivered-not-completed rule lives in ownerReviewOf only');
  assert.match(src('worker/lib/tradeInAdminQueue.ts'), /NEEDS_OWNER_SQL = `\(\(\$\{OWNER_REVIEW_SQL\}\) IS NOT NULL\)`/, 'the chip filter and the count read OWNER_REVIEW_SQL');
  const [ar, en, ckb] = ADMIN_COPY['chip.needs_owner'];
  assert.equal(ar, 'بانتظار مراجعة المالك');
  assert.equal(en, 'Waiting for the owner’s review');
  assert.notEqual(ckb, ar);
  assert.match(ckb, /[ەێۆڵڕ]/, 'Sorani, not Arabic');
  for (const k of ['ownerReview.ownerNote', 'ownerReview.staffNote', 'next.ownerReviewSerial'] as const) {
    const [a, e, k3] = ADMIN_COPY[k] as readonly string[];
    assert.ok(a && e && k3 && k3 !== a, k);
    assert.match(k3, /[ەێۆڵڕ]/, k);
  }
  // The StaffNotes block sits in a kit Panel like its neighbours (round-1 merged browser check).
  assert.match(detail, /<Panel>\s*<StaffNotes subjectType="trade_in" subjectId=\{r\.id\} \/>\s*<\/Panel>/);
});

const LOOK = { grade: 'good', confidence: 'high', model_match: 'yes', hours_seen: 240, issues: ['dirty'], adjustment_pct: -5, reason_ar: 'الجهاز نظيف مع خدوش خفيفة', reason_en: 'Clean with light scratches', staff_note: 'Check the plate.' };
const CKB = 'ئامێرەکە پاکە و ڕووشانی سووکی هەیە';

test('the AI look writes a Sorani reason: in the schema (required), in the prompt, kept by the parser; Arabic passed off as Sorani is dropped', () => {
  assert.ok((ASSESS_SCHEMA.required as string[]).includes('reason_ckb'));
  assert.equal(((ASSESS_SCHEMA.properties as Record<string, { type: string }>).reason_ckb).type, 'string');
  assert.match(ASSESS_SYSTEM, /reason_ckb/);
  assert.match(ASSESS_SYSTEM, /Sorani/);
  assert.equal(validateVerdict({ ...LOOK, reason_ckb: CKB })!.reason_ckb, CKB);
  assert.equal(validateVerdict({ ...LOOK, reason_ckb: `${CKB} https://x.co` })!.reason_ckb, CKB, 'cleaned like the others');
  assert.equal(validateVerdict(LOOK)!.reason_ckb, '', 'none given: empty, the look still counts');
  assert.equal(validateVerdict({ ...LOOK, reason_ckb: LOOK.reason_ar })!.reason_ckb, '', 'the Arabic copied over is not Sorani');
  assert.equal(validateVerdict({ ...LOOK, reason_ckb: 'چان الجهاز نظيف وگاع زين' })!.reason_ckb, '', 'Iraqi Arabic with چ/گ is still Arabic');
  assert.equal(validateVerdict({ ...LOOK, reason_ckb: 42 })!.reason_ckb, '');
  assert.equal(soraniReason('  ', 'x'), '');
  // The customer's note carries it; an older stored verdict (no reason_ckb) reads ''.
  const v = validateVerdict({ ...LOOK, reason_ckb: CKB })!;
  assert.equal(publicAiNote(v, -500).reason_ckb, CKB);
  const old = { ...v } as Partial<AiVerdict>;
  delete old.reason_ckb;
  assert.equal(publicAiNote(old as AiVerdict, 0).reason_ckb, '');
});

test('the reason shown: the desk gives a Sorani reader the Sorani, else the Arabic of an older look; the customer only their own language', () => {
  const both = { reason_ar: 'عربي', reason_en: 'English', reason_ckb: 'کوردی' };
  const older = { reason_ar: 'عربي', reason_en: 'English' };
  assert.equal(aiReasonText(both, 'ckb', 'arabic'), 'کوردی');
  assert.equal(aiReasonText(older, 'ckb', 'arabic'), 'عربي', 'an older look: the Arabic on the desk');
  assert.equal(aiReasonText({ ...older, reason_ckb: '' }, 'ckb', 'arabic'), 'عربي');
  assert.equal(aiReasonText({ reason_ar: '', reason_en: 'English' }, 'ckb', 'arabic'), 'English');
  assert.equal(aiReasonText(both, 'ar', 'arabic'), 'عربي');
  assert.equal(aiReasonText(both, 'en', 'arabic'), 'English');
  assert.equal(aiReasonText({ reason_ar: 'عربي', reason_en: '' }, 'en', 'arabic'), 'عربي');
  assert.equal(aiReasonText(both, 'ckb', 'none'), 'کوردی');
  assert.equal(aiReasonText(older, 'ckb', 'none'), '', 'a customer reading Sorani never gets the Arabic');
  assert.equal(aiReasonText(both, 'en', 'none'), 'English');
  assert.match(src('src/components/adminTradeIn/AiCheck.tsx'), /aiReasonText\(v, lang, 'arabic'\)/);
  assert.match(src('src/components/tradeIn/WhyPrice.tsx'), /aiReasonText\(ai, lang, 'none'\)/);
});

test('the desk view carries a stored Sorani reason to the pane', async () => {
  const raw = seed();
  const id = await submitted(raw);
  const v = validateVerdict({ ...LOOK, reason_ckb: CKB })!;
  const detail = { status: 'ok', fingerprint: 'fpk', at: '2026-12-15T10:00:00.000Z', photos: 3, verdict: v };
  raw
    .prepare(`INSERT INTO trade_in_events (id, request_id, actor_id, actor_role, action, from_status, to_status, detail_json, created_at) VALUES ('tie_ckb_1', ?, NULL, 'system', 'ai_assessment', NULL, NULL, ?, ?)`)
    .run(id, JSON.stringify(detail), '2026-12-15T10:00:00.000Z');
  const view = (await json(await get(adminApp(raw, STAFF), `/api/admin/trade-in/requests/${id}`))).request;
  const look = view.ai_assessments.find((a: { fingerprint?: string }) => a.fingerprint === 'fpk');
  assert.equal(look.verdict.reason_ckb, CKB);
  assert.equal(aiReasonText(look.verdict, 'ckb', 'arabic'), CKB);
});
