/**
 * «نتيجة بلاغك عن السعر» — TELLING THE CUSTOMER WHAT HAPPENED TO THEIR PRICE REPORT
 * (owner decision 2026-12-15, admin redesign round 2; DECISIONS row 403 addendum).
 *
 * Until now a customer who pressed «لكيتها بمكان أرخص» heard «وصلنا بلاغك» and then nothing, whatever the
 * team decided. Staff closing a report as handled («تمت المعالجة» / actioned), reviewed, or rejected (with its
 * reason) now tells the person who filed it.
 *
 * THE CHANNEL IS THE ONE EVERY OTHER OUTCOME NOTICE ALREADY USES, not a new one. A warranty claim's stage
 * (`warranty_stage`), a support reply, a trade-in move and «صار السعر متوفراً» (`price_available`) all write
 * BOTH doors: the in-app bell row (`user_notifications`, worker/lib/notifications.ts — the floor for a
 * customer with no linked channel) and the durable outbox fan-out (`notifyCustomer`,
 * worker/lib/customerNotify.ts — email / WhatsApp / Telegram, whichever the account can be reached on and
 * this deployment can carry). This file does exactly that, with kind `price_report`.
 *
 * WHAT IS NEVER IN IT. The team note (`admin_note`) is internal: it is not read here at all except for its
 * `[reason:x]` prefix, which is mapped to a fixed customer sentence (`REASON_TEXT`) — the staff's own words
 * never travel. No cost, no margin, no price of ours, no staff name, no competitor's name or link.
 *
 * ONCE PER DECISION. The event key is the report id + the state + the moment of the decision
 * (`reviewed_at`, set by the request that WON the state change — the route's conditional UPDATE). A double
 * tap or a retry finds the state already moved and notifies nothing; a reopen and a new decision is a new
 * moment and is news. Both doors are keyed: `user_notifications` (unique per user + key) and `outbox`
 * (unique per key + channel), so even a replay of this function is a no-op.
 *
 * ONE NOTICE PER CUSTOMER PER BULK DECISION. A bulk «روجعت» or reject over several of one customer's reports
 * sends that customer one notice naming how many, not one per row.
 *
 * TOTAL. Called after the response (waitUntil); nothing here may throw into the staff action it follows.
 */

import type { Env } from './types';
import { notify } from './notifications';
import { notifyCustomer, reachFor, type CustomerMessage } from './customerNotify';
import type { EmailLang } from './emailTemplates';

export type DecidedState = 'reviewed' | 'actioned' | 'rejected';
const DECIDED: readonly string[] = ['reviewed', 'actioned', 'rejected'];
export const isDecidedState = (s: unknown): s is DecidedState => typeof s === 'string' && DECIDED.includes(s);

/** The reject reasons the admin screen stores as a `[reason:x]` prefix (src/components/adminPriceReports/model.ts). */
export const PRICE_REPORT_REASONS = ['different_model', 'no_warranty', 'grey_market', 'not_true', 'other'] as const;
export type PriceReportReason = (typeof PRICE_REPORT_REASONS)[number];

/** The reason code at the head of a team note, or null. Nothing else of the note is ever read here. */
export function reasonOfNote(note: string | null | undefined): PriceReportReason | null {
  const m = /^\[reason:([a-z_]+)\]/.exec(String(note ?? ''));
  return m && (PRICE_REPORT_REASONS as readonly string[]).includes(m[1]) ? (m[1] as PriceReportReason) : null;
}

/** One decision's key: report + state + the moment the state was won. */
export const priceReportNoticeKey = (reportId: string, state: DecidedState, at: string) => `price_report:${reportId}:${state}:${at}`;

type L3 = Record<EmailLang, string>;

/**
 * THE REASON IN THE CUSTOMER'S WORDS. Kind and factual — never «your report was false». `other` (and a reject
 * with no reason) says nothing more than that the price stays for now.
 */
export const REASON_TEXT: Record<Exclude<PriceReportReason, 'other'>, L3> = {
  different_model: {
    ar: 'السعر الذي وجدته يخص موديلًا أو نسخة مختلفة عن المنتج الذي نبيعه.',
    en: 'The price you found is for a different model or version than the one we sell.',
    ckb: 'ئەو نرخەی دۆزیتەوە بۆ مۆدێل یان وەشانێکی جیاوازە لەوەی ئێمە دەیفرۆشین.',
  },
  no_warranty: {
    ar: 'السعر الذي وجدته لقطعة بلا ضمان، وسعرنا يشمل ضماننا ودعمنا المحلي.',
    en: 'The price you found is for a unit without a warranty; ours includes our own warranty and local support.',
    ckb: 'ئەو نرخەی دۆزیتەوە بۆ پارچەیەکی بێ گەرەنتییە، نرخی ئێمە گەرەنتی و پشتگیریی ناوخۆیی خۆمان لەخۆ دەگرێت.',
  },
  grey_market: {
    ar: 'السعر الذي وجدته لبضاعة مستوردة بشكل غير رسمي، بلا ضمان أو دعم محلي.',
    en: 'The price you found is for an unofficial import, without a local warranty or support.',
    ckb: 'ئەو نرخەی دۆزیتەوە بۆ کاڵایەکی هاوردەکراوی نافەرمییە، بێ گەرەنتی یان پشتگیریی ناوخۆیی.',
  },
  not_true: {
    ar: 'لم نتمكن من التأكد من هذا السعر عند البائع.',
    en: 'We could not confirm this price with the seller.',
    ckb: 'نەمانتوانی ئەم نرخە لای فرۆشیارەکە پشتڕاست بکەینەوە.',
  },
};

const COPY = {
  ar: {
    title: 'نتيجة بلاغك عن السعر',
    actioned: (p: string) => `راجعنا السعر الذي أبلغت عنه لـ«${p}» واتخذنا إجراءً بناءً عليه. شكرًا لأنك ساعدتنا.`,
    reviewed: (p: string) => `راجعنا السعر الذي أبلغت عنه لـ«${p}». شكرًا لك، بلاغك يساعدنا نتابع أسعار السوق.`,
    rejected: (p: string) => `راجعنا السعر الذي أبلغت عنه لـ«${p}»، ولن نغيّر سعرنا الآن.`,
    actionedMany: (n: number) => `راجعنا بلاغاتك عن الأسعار (${n}) واتخذنا إجراءً بناءً عليها. شكرًا لأنك ساعدتنا.`,
    reviewedMany: (n: number) => `راجعنا بلاغاتك عن الأسعار (${n}). شكرًا لك، بلاغاتك تساعدنا نتابع أسعار السوق.`,
    rejectedMany: (n: number) => `راجعنا بلاغاتك عن الأسعار (${n})، ولن نغيّر أسعارنا الآن.`,
    thanks: 'شكرًا لك على بلاغك.',
  },
  en: {
    title: 'An update on your price report',
    actioned: (p: string) => `We looked at the price you reported for “${p}” and acted on it. Thank you for helping us.`,
    reviewed: (p: string) => `We reviewed the price you reported for “${p}”. Thank you — reports like yours help us follow market prices.`,
    rejected: (p: string) => `We reviewed the price you reported for “${p}” and will not change ours for now.`,
    actionedMany: (n: number) => `We looked at your price reports (${n}) and acted on them. Thank you for helping us.`,
    reviewedMany: (n: number) => `We reviewed your price reports (${n}). Thank you — reports like yours help us follow market prices.`,
    rejectedMany: (n: number) => `We reviewed your price reports (${n}) and will not change our prices for now.`,
    thanks: 'Thank you for telling us.',
  },
  ckb: {
    title: 'ئەنجامی سکاڵاکەت دەربارەی نرخ',
    actioned: (p: string) => `سەیری ئەو نرخەمان کرد کە بۆ «${p}» ناردت و بەپێی ئەوە کارمان کرد. سوپاس بۆ یارمەتیدانت.`,
    reviewed: (p: string) => `پێداچوونەوەمان بەو نرخەدا کرد کە بۆ «${p}» ناردت. سوپاس، سکاڵاکەت یارمەتیمان دەدات نرخەکانی بازاڕ بەدوادا بچین.`,
    rejected: (p: string) => `پێداچوونەوەمان بەو نرخەدا کرد کە بۆ «${p}» ناردت، و ئێستا نرخەکەمان ناگۆڕین.`,
    actionedMany: (n: number) => `سەیری سکاڵاکانت دەربارەی نرخ (${n}) کرد و بەپێیان کارمان کرد. سوپاس بۆ یارمەتیدانت.`,
    reviewedMany: (n: number) => `پێداچوونەوەمان بە سکاڵاکانت دەربارەی نرخ (${n}) کرد. سوپاس، سکاڵاکانت یارمەتیمان دەدەن نرخەکانی بازاڕ بەدوادا بچین.`,
    rejectedMany: (n: number) => `پێداچوونەوەمان بە سکاڵاکانت دەربارەی نرخ (${n}) کرد، و ئێستا نرخەکانمان ناگۆڕین.`,
    thanks: 'سوپاس بۆ ئاگادارکردنەوەت.',
  },
} as const;

const LANGS: readonly EmailLang[] = ['ar', 'en', 'ckb'];

/** One lock-screen name, clipped. */
function clip(name: string): string {
  const n = name.replace(/\s+/g, ' ').trim();
  return n.length > 60 ? `${n.slice(0, 59)}…` : n;
}

export interface NoticeProduct {
  name: string | null;
  name_ar: string | null;
  name_ku: string | null;
}

/** The product's name in each language: Sorani falls back to the Arabic, never to nothing. */
function productNames(p: NoticeProduct | null): L3 {
  const en = clip(p?.name || p?.name_ar || '');
  const ar = clip(p?.name_ar || p?.name || '');
  const ckb = clip(p?.name_ku || p?.name_ar || p?.name || '');
  const fallback: L3 = { ar: 'المنتج', en: 'the product', ckb: 'بەرهەمەکە' };
  // A Latin name inside Arabic / Sorani («eSUN PLA+») is isolated (FSI … PDI), as the brand is elsewhere: without
  // it a trailing «+» or digit jumps to the wrong side of the guillemets on an RTL lock screen.
  const iso = (t: string) => `\u2068${t}\u2069`;
  return { ar: ar ? iso(ar) : fallback.ar, en: en || fallback.en, ckb: ckb ? iso(ckb) : fallback.ckb };
}

/**
 * The notice's text in all three languages. `count` > 1 is the bulk form (one notice for several of one
 * customer's reports). A pure function, so the no-leak rule is tested on it directly.
 */
export function priceReportNoticeText(input: {
  state: DecidedState;
  reason: PriceReportReason | null;
  product: NoticeProduct | null;
  count?: number;
}): { title: L3; body: L3 } {
  const count = Math.max(1, Math.floor(input.count ?? 1));
  const names = productNames(input.product);
  const title = {} as L3;
  const body = {} as L3;
  for (const lang of LANGS) {
    const c = COPY[lang];
    title[lang] = c.title;
    let line =
      count > 1
        ? input.state === 'actioned'
          ? c.actionedMany(count)
          : input.state === 'reviewed'
            ? c.reviewedMany(count)
            : c.rejectedMany(count)
        : c[input.state](names[lang]);
    if (input.state === 'rejected') {
      const why = input.reason && input.reason !== 'other' ? REASON_TEXT[input.reason][lang] : '';
      line = `${line}${why ? ` ${why}` : ''} ${c.thanks}`;
    }
    body[lang] = line;
  }
  return { title, body };
}

/** What the route hands over: one report whose state this request moved to a decision, and when. */
export interface DecidedReport {
  id: string;
  state: DecidedState;
  at: string;
}

interface ReportFacts {
  id: string;
  user_id: string;
  state: string;
  admin_note: string;
  reviewed_at: string;
  slug: string | null;
  status: string | null;
  name: string | null;
  name_ar: string | null;
  name_ku: string | null;
}

/**
 * Tell each customer about the decisions just made on their reports — one notice per customer per decision
 * (a bulk over three of their reports is one notice). Never throws.
 */
export async function notifyPriceReportDecisions(env: Env, decided: readonly DecidedReport[]): Promise<void> {
  try {
    const wanted = decided.filter((d) => isDecidedState(d.state) && d.id && d.at);
    if (!wanted.length) return;
    const { results } = await env.DB.prepare(
      `SELECT r.id, r.user_id, r.state, r.admin_note, r.reviewed_at,
              p.slug, p.status, p.name, p.name_ar, p.name_ku
         FROM price_reports r LEFT JOIN products p ON p.id = r.product_id
        WHERE r.id IN (SELECT value FROM json_each(?))`
    )
      .bind(JSON.stringify(wanted.map((d) => d.id)))
      .all<ReportFacts>();
    const facts = new Map((results ?? []).map((r) => [r.id, r]));

    // Still the decision this request made (not reopened or re-decided since): grouped per customer + decision.
    const groups = new Map<string, { d: DecidedReport; f: ReportFacts }[]>();
    for (const d of wanted) {
      const f = facts.get(d.id);
      if (!f || !f.user_id || f.state !== d.state || f.reviewed_at !== d.at) continue;
      const key = `${f.user_id}|${d.state}|${d.at}`;
      const list = groups.get(key) ?? [];
      list.push({ d, f });
      groups.set(key, list);
    }

    for (const list of groups.values()) {
      try {
        await notifyOne(env, list);
      } catch (e) {
        console.error('price report notice failed for', list[0]?.d.id, e instanceof Error ? e.message : String(e));
      }
    }
  } catch (e) {
    console.error('price report notices failed', e instanceof Error ? e.message : String(e));
  }
}

async function notifyOne(env: Env, list: { d: DecidedReport; f: ReportFacts }[]): Promise<void> {
  const sorted = [...list].sort((a, b) => (a.d.id < b.d.id ? -1 : a.d.id > b.d.id ? 1 : 0));
  const head = sorted[0];
  const userId = head.f.user_id;
  const state = head.d.state;
  const count = sorted.length;
  // A bulk reject shares one reason; a single report has its own.
  const reason = state === 'rejected' ? reasonOfNote(head.f.admin_note) : null;
  const { title, body } = priceReportNoticeText({ state, reason, product: count === 1 ? head.f : null, count });
  const eventKey = priceReportNoticeKey(head.d.id, state, head.d.at);
  // The product page when there is one product and it is on display; the home page otherwise.
  const link = count === 1 && head.f.slug && head.f.status === 'active' ? `/product/${encodeURIComponent(head.f.slug)}` : '/';

  // The in-app row first and unconditionally — the floor for a customer with no linked channel.
  await notify(env.DB, {
    userId,
    kind: 'price_report',
    title_ar: title.ar,
    title_en: title.en,
    body_ar: body.ar,
    body_en: body.en,
    link,
    entity_type: 'price_report',
    entity_id: head.d.id,
    meta: { state, count, reports: sorted.map((x) => x.d.id), title_ckb: title.ckb, body_ckb: body.ckb },
    eventKey,
  });

  const lang = (await reachFor(env, userId)).lang;
  const msg: CustomerMessage = { subject: title[lang], body: body[lang] };
  await notifyCustomer(env, userId, eventKey, msg);
}
