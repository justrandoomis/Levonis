/**
 * EVERY CODE THE MEMBER SCREENS READ, AS WORDS — in Arabic, English and real
 * Sorani (DECISIONS row 183). The old profile printed `verified`, `pro`,
 * `whatsapp`, `prepaid_pending_launch` and `debt` straight from the server; a
 * screen that needs a dictionary to read is a screen that gets misread.
 *
 * Also: the dates in the APP's language (never the browser's locale) on
 * Baghdad's clock, and the one way an error becomes a sentence here —
 * `refusalWords`, which says a refusal by its CODE and otherwise a plain
 * sentence of ours, never the server's raw "ar / en" text.
 */
import { useMemo } from 'react';
import { useLanguage } from '../../LanguageContext';
import { apiRefusal } from '../../lib/refusalStrings';
import { tierLabel } from '../subscription/tierMeta';
import { benefitLabel } from '../adminMemberships/strings';
import { adminDate, adminLongDate } from '../adminKit/dates';

export type Lang = 'ar' | 'en' | 'ckb';
type W = readonly [ar: string, en: string, ckb: string];

const ROLE: Record<string, W> = {
  customer: ['زبون', 'Customer', 'کڕیار'],
  merchant: ['تاجر', 'Merchant', 'بازرگان'],
  admin: ['أدمن', 'Admin', 'بەڕێوەبەر'],
};

const MEMBERSHIP_STATE: Record<string, W> = {
  active: ['فعّالة', 'Active', 'چالاکە'],
  prepaid_pending_launch: ['مدفوعة، بانتظار الإطلاق', 'Paid, waiting for launch', 'پارەدراوە، چاوەڕێی دەستپێکردن'],
  pending_payment: ['بانتظار الدفع', 'Awaiting payment', 'چاوەڕێی پارەدان'],
  expired: ['منتهية', 'Expired', 'بەسەرچووە'],
  cancelled: ['ملغاة', 'Cancelled', 'هەڵوەشێنراوەتەوە'],
  none: ['بلا عضوية', 'No membership', 'بێ ئەندامێتی'],
};

const MEMBERSHIP_SOURCE: Record<string, W> = {
  purchase: ['شراء', 'Bought', 'کڕدراوە'],
  gift_printer: ['هدية مع طابعة', 'Printer gift', 'دیاری لەگەڵ پرینتەر'],
  admin: ['منحة من الإدارة', 'Granted by staff', 'بەخشینی بەڕێوەبەرایەتی'],
  migrated: ['من النظام القديم', 'From the old system', 'لە سیستەمی کۆنەوە'],
};

const KYC: Record<string, W> = {
  draft: ['مسودة', 'Draft', 'ڕەشنووس'],
  submitted: ['مُقدَّمة', 'Submitted', 'نێردراوە'],
  reviewing: ['قيد المراجعة', 'In review', 'لە پێداچوونەوەدایە'],
  changes_requested: ['مطلوب تعديل', 'Changes requested', 'گۆڕانکاری داواکراوە'],
  rejected: ['مرفوضة', 'Rejected', 'ڕەتکراوەتەوە'],
  verified: ['موثَّقة', 'Verified', 'پشتڕاستکراوەتەوە'],
};

const ADDRESS: Record<string, W> = {
  pending: ['بانتظار المراجعة', 'Waiting for review', 'چاوەڕێی پێداچوونەوە'],
  approved: ['معتمد', 'Approved', 'پەسەندکراوە'],
  superseded: ['استُبدل بنسخة أحدث', 'Replaced by a newer one', 'بە وەشانێکی نوێتر گۆڕدراوە'],
  rejected: ['مرفوض', 'Rejected', 'ڕەتکراوەتەوە'],
};

const CHANNEL: Record<string, W> = {
  inapp: ['داخل الموقع', 'In the app', 'لەناو ماڵپەڕ'],
  telegram: ['تيليجرام', 'Telegram', 'تێلێگرام'],
  whatsapp: ['واتساب', 'WhatsApp', 'واتسئاپ'],
  email: ['البريد', 'Email', 'ئیمەیڵ'],
  sms: ['رسالة نصية', 'Text message', 'نامەی کورت'],
};

const RESTRICTION_STATE: Record<string, W> = {
  active: ['سارية', 'In force', 'لە کاردایە'],
  resolved: ['انتهت', 'Resolved', 'چارەسەرکراوە'],
};

const CASE_TYPE: Record<string, W> = {
  dropshipping_suspected: ['اشتباه دروبشيبينغ', 'Suspected dropshipping', 'گومانی دڕۆپشیپینگ'],
  repeated_refusal: ['رفض استلام متكرر', 'Repeated delivery refusal', 'ڕەتکردنەوەی دووبارەی وەرگرتن'],
  abuse: ['إساءة استخدام', 'Abuse', 'بەکارهێنانی خراپ'],
  debt: ['دين غير مسدد', 'Unpaid debt', 'قەرزی نەدراوە'],
  fraud: ['احتيال', 'Fraud', 'فێڵ'],
  kyc: ['الهوية', 'Identity', 'ناسنامە'],
  refusal: ['رفض استلام', 'Delivery refusal', 'ڕەتکردنەوەی وەرگرتن'],
  other: ['أخرى', 'Other', 'هی تر'],
};

const DECISION: Record<string, W> = {
  pause: ['إيقاف مؤقت للمزايا', 'Benefits paused', 'سوودەکان بە کاتی وەستێنراون'],
  revoke: ['سحب المزايا', 'Benefits withdrawn', 'سوودەکان لابراون'],
};

const BNPL_STATE: Record<string, W> = {
  none: ['غير مفعّل', 'Not set up', 'ڕێکنەخراوە'],
  requested: ['مطلوب', 'Requested', 'داواکراوە'],
  approved: ['معتمد', 'Approved', 'پەسەندکراوە'],
  suspended: ['موقوف', 'Suspended', 'ڕاگیراوە'],
};

const LOCALE: Record<string, W> = {
  ar: ['العربية', 'Arabic', 'عەرەبی'],
  en: ['الإنجليزية', 'English', 'ئینگلیزی'],
  ckb: ['الكردية (السورانية)', 'Kurdish (Sorani)', 'کوردی (سۆرانی)'],
  ku: ['الكردية', 'Kurdish', 'کوردی'],
};

const WARRANTY: Record<string, W> = {
  active: ['الضمان سارٍ', 'Under warranty', 'گەرەنتی لە کاردایە'],
  expired: ['انتهى الضمان', 'Warranty ended', 'گەرەنتی تەواوبووە'],
  needs_config: ['الضمان بانتظار الإعداد', 'Warranty needs setting up', 'گەرەنتی پێویستی بە ڕێکخستنە'],
  not_delivered: ['لم يُسلَّم بعد', 'Not delivered yet', 'هێشتا نەگەیەنراوە'],
  closed: ['مغلق', 'Closed', 'داخراوە'],
};

const TRADE_CHIP: Record<string, W> = {
  awaiting_device: ['بانتظار الجهاز', 'Waiting for the device', 'چاوەڕێی ئامێرەکە'],
  inspecting: ['قيد الفحص', 'Being checked', 'لە پشکنیندایە'],
  decision: ['بانتظار القرار', 'Waiting for a decision', 'چاوەڕێی بڕیار'],
  credit_ready: ['الرصيد جاهز', 'Credit ready', 'باڵانس ئامادەیە'],
  awaiting_new_device: ['بانتظار الجهاز الجديد', 'Waiting for the new device', 'چاوەڕێی ئامێری نوێ'],
  completed: ['مكتمل', 'Completed', 'تەواوبوو'],
  closed: ['مغلق', 'Closed', 'داخراو'],
  device_to_collect: ['جهاز بانتظار الاستلام', 'Device to collect', 'ئامێر بۆ وەرگرتنەوە'],
  overdue: ['متأخر', 'Overdue', 'دواکەوتوو'],
};

/** The error sentences of ours, by what went wrong — never the server's own text. */
const ERR: Record<string, W> = {
  generic: ['تعذّر إتمام العملية. حاول مرة أخرى.', 'That did not work. Try again.', 'ئەمە سەرنەکەوت. دووبارە هەوڵ بدەرەوە.'],
  forbidden: ['حسابك لا يملك صلاحية هذا الإجراء.', 'Your account may not do this.', 'هەژمارەکەت دەسەڵاتی ئەم کارەی نییە.'],
  notFound: ['غير موجود — ربما حُذف.', 'Not found — it may have been removed.', 'نەدۆزرایەوە — لەوانەیە سڕابێتەوە.'],
  tooMany: ['محاولات كثيرة. انتظر دقيقة ثم حاول.', 'Too many tries. Wait a minute and try again.', 'هەوڵی زۆر. خولەکێک چاوەڕێ بکە و دووبارە هەوڵ بدەرەوە.'],
  offline: ['لا اتصال بالخادم. تحقّق من الإنترنت.', 'No connection to the server. Check the internet.', 'پەیوەندی بە ڕاژەوە نییە. ئینتەرنێت بپشکنە.'],
  invalid: ['بعض القيم غير صحيحة. راجعها ثم حاول.', 'Some values are not valid. Check them and try again.', 'هەندێک بەها دروست نین. بیانپشکنە و دووبارە هەوڵ بدەرەوە.'],
};

/** Codes these screens meet that the shared refusal table does not carry. */
const LOCAL_REFUSALS: Record<string, W> = {
  INSUFFICIENT_BALANCE: ['الخصم أكبر من الرصيد الحالي.', 'The deduction is larger than the current balance.', 'کەمکردنەوەکە لە باڵانسی ئێستا زیاترە.'],
  INSUFFICIENT_POINTS: ['الخصم أكبر من النقاط الحالية.', 'The deduction is larger than the current points.', 'کەمکردنەوەکە لە خاڵەکانی ئێستا زیاترە.'],
  AMOUNT_TOO_SMALL: ['المبلغ أصغر من أن يُسجَّل.', 'The amount is too small to record.', 'بڕەکە زۆر بچووکە بۆ تۆمارکردن.'],
  AMOUNT_UNREPRESENTABLE: ['لا يمكن تسجيل هذا المبلغ بدقة. جرّب مبلغًا مقرّبًا.', 'This amount cannot be recorded exactly. Try a rounded amount.', 'ئەم بڕە بە وردی تۆمار ناکرێت. بڕێکی خڕکراوە تاقی بکەرەوە.'],
  UNREPRESENTABLE: ['لا يمكن تسجيل هذا المبلغ بدقة. جرّب مبلغًا مقرّبًا.', 'This amount cannot be recorded exactly. Try a rounded amount.', 'ئەم بڕە بە وردی تۆمار ناکرێت. بڕێکی خڕکراوە تاقی بکەرەوە.'],
  IDEMPOTENCY_KEY_REUSED: ['تغيّر التعديل بعد المراجعة. راجعه من جديد.', 'The adjustment changed after review. Review it again.', 'گۆڕانکارییەکە دوای پێداچوونەوە گۆڕا. دووبارە پێیدا بچۆرەوە.'],
  NO_RATE: ['سعر الصرف غير مضبوط بعد.', 'The exchange rate is not set yet.', 'نرخی ئاڵوگۆڕ هێشتا دانەنراوە.'],
  NO_EXCHANGE_RATE: ['سعر الصرف غير مضبوط بعد.', 'The exchange rate is not set yet.', 'نرخی ئاڵوگۆڕ هێشتا دانەنراوە.'],
  SCHEMA_BEHIND: ['الخادم يُحدَّث الآن. حاول بعد دقائق.', 'The server is being updated. Try again in a few minutes.', 'ڕاژە نوێ دەکرێتەوە. چەند خولەکێکی تر هەوڵ بدەرەوە.'],
  ALREADY_SUBSCRIBED: ['لهذا الحساب عضوية قائمة. ألغها أولًا من «الأعضاء والدعم» ثم امنح من جديد.', 'This account already holds a live membership. Cancel it first in «Members & support», then grant again.', 'ئەم هەژمارە ئەندامێتییەکی چالاکی هەیە. سەرەتا لە «ئەندامان و پشتگیری» هەڵیبوەشێنەوە، پاشان دووبارە بیبەخشە.'],
  ALREADY_PREPAID: ['لهذا الحساب عضوية مدفوعة بانتظار الإطلاق. ألغها أولًا ثم امنح من جديد.', 'This account holds a paid membership waiting for launch. Cancel it first, then grant again.', 'ئەم هەژمارە ئەندامێتییەکی پارەدراوی چاوەڕێی دەستپێکردنی هەیە. سەرەتا هەڵیبوەشێنەوە، پاشان دووبارە بیبەخشە.'],
  PRO_PAUSED: ['عضوية PRO متوقفة الآن، فلا تُمنح.', 'PRO is paused right now, so it cannot be granted.', 'PRO ئێستا ڕاگیراوە، بۆیە نابەخشرێت.'],
  MEMBERSHIP_NOT_OFFERED: ['العضويات متوقفة الآن (مهرجان أو إيقاف).', 'Memberships are paused right now (an event or a pause).', 'ئەندامێتییەکان ئێستا ڕاگیراون (بۆنەیەک یان وەستان).'],
  NOT_ADMIN: ['الحساب ليس أدمن على الموقع.', 'That account is not a site admin.', 'ئەو هەژمارە بەڕێوەبەری ماڵپەڕ نییە.'],
  RATE_LIMITED: ERR.tooMany,
};

export function word(w: W | undefined, lang: Lang, fallback: string): string {
  if (!w) return fallback;
  return lang === 'en' ? w[1] : lang === 'ckb' ? w[2] : w[0];
}

/**
 * THE ONE WAY AN ERROR BECOMES A SENTENCE ON THESE SCREENS.
 *
 * A refusal the shared table knows (REFUSAL_STRINGS, through `apiRefusal` with
 * an EMPTY fallback, so its raw message can never come back) is said by its
 * code; then the codes these screens meet; then a sentence chosen by the HTTP
 * status; then the caller's own fallback. The server's "ar / en" text never
 * reaches the screen.
 */
export function refusalWords(err: unknown, lang: Lang, fallback: string): string {
  const e = err as { code?: unknown; status?: unknown; message?: unknown } | null;
  const code = e && typeof e.code === 'string' ? e.code : '';
  if (code) {
    const shared = apiRefusal({ code }, lang, '');
    if (shared) return shared;
    const local = LOCAL_REFUSALS[code];
    if (local) return word(local, lang, fallback);
  }
  const status = e && typeof e.status === 'number' ? e.status : -1;
  if (status === 403) return word(ERR.forbidden, lang, fallback);
  if (status === 404) return word(ERR.notFound, lang, fallback);
  if (status === 429) return word(ERR.tooMany, lang, fallback);
  if (status === 400 || status === 422) return word(ERR.invalid, lang, fallback);
  if (status === 0 || err instanceof TypeError) return word(ERR.offline, lang, fallback);
  return fallback || word(ERR.generic, lang, '');
}

const CKB_DATES = (() => {
  try {
    return Intl.DateTimeFormat.supportedLocalesOf(['ckb']).length > 0;
  } catch {
    return false;
  }
})();

/** The app language's locale for dates and numbers, western digits (the admin's habit). */
export function localeOf(lang: Lang): string {
  if (lang === 'en') return 'en-GB';
  // A browser without Sorani data would fall back to ENGLISH month names; the
  // Iraqi Arabic calendar words are the ones a Sorani reader also uses.
  if (lang === 'ckb') return CKB_DATES ? 'ckb-IQ-u-nu-latn' : 'ar-IQ-u-nu-latn';
  return 'ar-IQ-u-nu-latn';
}

const BAGHDAD = 'Asia/Baghdad';

export function useMemberWords() {
  const { lang: raw } = useLanguage();
  const lang = (raw === 'en' || raw === 'ckb' ? raw : 'ar') as Lang;
  // ONE IDENTITY PER LANGUAGE: the context's `loc` is a new function on every
  // provider render, and the pane's loaders depend on these words — keyed on
  // it, they would refetch whenever anything above re-rendered.
  return useMemo(() => {
    const loc = (ar: string, en: string, ckb?: string) => (lang === 'en' ? en : lang === 'ckb' ? (ckb ?? ar) : ar);
    const day = new Intl.DateTimeFormat(localeOf(lang), { day: 'numeric', month: 'short', year: 'numeric', timeZone: BAGHDAD });
    const short = new Intl.DateTimeFormat(localeOf(lang), { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: BAGHDAD });
    const long = new Intl.DateTimeFormat(localeOf(lang), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: BAGHDAD });
    const dayTime = new Intl.DateTimeFormat(localeOf(lang), { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: BAGHDAD });
    const valid = (iso: string | number | null | undefined): Date | null => {
      if (iso === null || iso === undefined || iso === '' || iso === 0) return null;
      const d = new Date(iso);
      return Number.isNaN(d.getTime()) ? null : d;
    };
    let regions: Intl.DisplayNames | null = null;
    try {
      regions = new Intl.DisplayNames([lang === 'ckb' ? 'ckb' : lang], { type: 'region' });
    } catch {
      regions = null;
    }
    return {
      lang,
      loc,
      /** «12 Dec 2026» in the app's language, on Baghdad's calendar. */
      date: (iso: string | number | null | undefined, none: string) => {
        const d = valid(iso);
        if (!d) return none;
        // Sorani month names from the kit (a browser's own ckb data is not everywhere, and ar-IQ is Arabic).
        return lang === 'ckb' ? adminDate(d, 'ckb') : day.format(d);
      },
      /** «23/01/2027» — for a table cell, where a month's name would wrap. */
      shortDate: (iso: string | number | null | undefined, none: string) => {
        const d = valid(iso);
        if (!d) return none;
        // Built from the parts: the Arabic locale's own string carries direction
        // marks that reorder «23/01/2027» inside an LTR cell.
        const part = (t: string) => short.formatToParts(d).find((x) => x.type === t)?.value ?? '';
        return `${part('day')}/${part('month')}/${part('year')}`;
      },
      /** «Monday 15 March 2027» — a date said in words (an end date on a confirm step). */
      longDate: (iso: string | number | null | undefined, none: string) => {
        const d = valid(iso);
        // Direction marks out: they reorder the parts inside a mixed-direction sentence.
        if (!d) return none;
        return lang === 'ckb' ? adminLongDate(d, 'ckb') : long.format(d).replace(/[\u200e\u200f\u061c]/g, '');
      },
      dateTime: (iso: string | number | null | undefined, none: string) => {
        const d = valid(iso);
        if (!d) return none;
        return lang === 'ckb' ? adminDate(d, 'ckb', { time: true }) : dayTime.format(d);
      },
      role: (r: string) => word(ROLE[r], lang, loc('دور غير معروف', 'Unknown role', 'ڕۆڵی نەناسراو')),
      tier: (t: string | null | undefined) =>
        !t || t === 'free' ? loc('مجاني', 'Free', 'بەخۆڕایی') : tierLabel(t),
      membershipState: (s: string | null | undefined) => word(MEMBERSHIP_STATE[s ?? 'none'], lang, loc('حالة أخرى', 'Other state', 'دۆخی تر')),
      membershipSource: (s: string) => word(MEMBERSHIP_SOURCE[s], lang, loc('مصدر آخر', 'Other source', 'سەرچاوەی تر')),
      kyc: (s: string) => word(KYC[s], lang, loc('حالة أخرى', 'Other state', 'دۆخی تر')),
      address: (s: string) => word(ADDRESS[s], lang, loc('حالة أخرى', 'Other state', 'دۆخی تر')),
      channel: (c: string) => word(CHANNEL[c], lang, loc('قناة أخرى', 'Other channel', 'کەناڵی تر')),
      restrictionState: (s: string) => word(RESTRICTION_STATE[s], lang, loc('حالة أخرى', 'Other state', 'دۆخی تر')),
      caseType: (c: string) => word(CASE_TYPE[c], lang, loc('قضية أخرى', 'Other case', 'کەیسی تر')),
      decision: (d: string | null | undefined) => (d ? word(DECISION[d], lang, loc('قرار آخر', 'Other decision', 'بڕیاری تر')) : ''),
      benefit: (f: string) => {
        const w = benefitLabel(f, lang);
        return w === f ? loc('ميزة أخرى', 'Another benefit', 'سوودێکی تر') : w;
      },
      bnplState: (s: string) => word(BNPL_STATE[s], lang, loc('حالة أخرى', 'Other state', 'دۆخی تر')),
      /** A BNPL eligibility reason is a refusal code: said by the shared table. */
      bnplReason: (code: string | null | undefined) =>
        code ? apiRefusal({ code }, lang, '') || loc('غير مؤهل حاليًا', 'Not eligible right now', 'ئێستا گونجاو نییە') : '',
      locale: (l: string | null | undefined) => (l ? word(LOCALE[l], lang, loc('لغة أخرى', 'Other language', 'زمانی تر')) : loc('غير محددة', 'Not set', 'دیاری نەکراوە')),
      country: (code: string | null | undefined) => {
        if (!code) return loc('غير محددة', 'Not set', 'دیاری نەکراوە');
        if (code.toUpperCase() === 'IQ') return loc('العراق', 'Iraq', 'عێراق');
        const name = regions?.of(code.toUpperCase());
        return name && name.toUpperCase() !== code.toUpperCase() ? name : loc('دولة أخرى', 'Another country', 'وڵاتێکی تر');
      },
      warranty: (s: string) => word(WARRANTY[s], lang, loc('حالة أخرى', 'Other state', 'دۆخی تر')),
      tradeChip: (c: string) => word(TRADE_CHIP[c], lang, loc('مرحلة أخرى', 'Other stage', 'قۆناغی تر')),
      error: (err: unknown, fallback?: string) => refusalWords(err, lang, fallback ?? word(ERR.generic, lang, '')),
      loadFailed: word(ERR.generic, lang, ''),
    };
  }, [lang]);
}

export type MemberWords = ReturnType<typeof useMemberWords>;
