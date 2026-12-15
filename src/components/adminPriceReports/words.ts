/**
 * «شكاوى الأسعار» — every word of the screen, [ar, en, ckb]. The Sorani is written, never the Arabic
 * copied (DECISIONS row 183). No sentence here promises to match a price: the shop LOOKS at a report.
 */
import type { Words } from '../adminKit/strings';

export const W = {
  title: ['شكاوى الأسعار', 'Price reports', 'سکاڵاکانی نرخ'],
  subtitle: [
    'بلاغات الزبائن بأن سعرًا لدينا أعلى من مكان آخر. الرابط نص فقط — لا يفتحه النظام ولا يجلبه.',
    'Customer reports that a price of ours is higher elsewhere. The link is text only — the system never opens or fetches it.',
    'ڕاپۆرتی کڕیاران کە نرخێکی ئێمە لە شوێنێکی تر گرانترە. بەستەرەکە تەنها دەقە — سیستەمەکە هەرگیز نایکاتەوە و نایهێنێت.',
  ],
  waiting: ['بانتظار المراجعة', 'waiting for review', 'چاوەڕێی پێداچوونەوە'],
  refresh: ['تحديث', 'Refresh', 'نوێکردنەوە'],

  // states
  all: ['الكل', 'All', 'هەموو'],
  new: ['جديدة', 'New', 'نوێ'],
  reviewed: ['روجعت', 'Reviewed', 'پێداچوونەوەی بۆ کرا'],
  actioned: ['عُولجت', 'Actioned', 'چارەسەر کرا'],
  rejected: ['مرفوضة', 'Rejected', 'ڕەتکرایەوە'],
  status: ['الحالة', 'Status', 'دۆخ'],

  // toolbar
  filters: ['تصفية البلاغات', 'Report filters', 'پاڵاوتنی سکاڵاکان'],
  search: [
    'ابحث برقم البلاغ أو المنتج أو البائع أو المُبلِّغ',
    'Search by report id, product, seller or reporter',
    'بگەڕێ بە ژمارەی سکاڵا، بەرهەم، فرۆشیار یان نێرەر',
  ],
  sort: ['الترتيب', 'Sort', 'ڕیزکردن'],
  sortNew: ['الأحدث أولًا', 'Newest first', 'نوێترین سەرەتا'],
  sortOld: ['الأقدم أولًا', 'Oldest first', 'کۆنترین سەرەتا'],
  sortGapPct: ['أكبر فارق (٪)', 'Widest gap (%)', 'گەورەترین جیاوازی (٪)'],
  sortGapIqd: ['أكبر فارق (د.ع)', 'Widest gap (IQD)', 'گەورەترین جیاوازی (دینار)'],
  gapSize: ['حجم الفارق', 'Gap size', 'قەبارەی جیاوازی'],
  gapAtLeast: ['فارق ≥ {n}%', 'Gap ≥ {n}%', 'جیاوازی ≥ {n}%'],
  date: ['التاريخ', 'Date', 'بەروار'],
  lastDays: ['آخر {n} يومًا', 'Last {n} days', '{n} ڕۆژی ڕابردوو'],
  lastWeek: ['آخر 7 أيام', 'Last 7 days', '7 ڕۆژی ڕابردوو'],
  more: ['المزيد', 'More', 'زیاتر'],
  stillCheaper: ['ما زال أرخص عندهم', 'Still cheaper there', 'هێشتا لای ئەوان هەرزانترە'],
  hasLink: ['فيه رابط', 'Has a link', 'بەستەری هەیە'],
  view: ['العرض', 'View', 'پیشاندان'],
  byReport: ['كل بلاغ', 'Each report', 'هەر سکاڵایەک'],
  byProduct: ['حسب المنتج', 'By product', 'بەپێی بەرهەم'],
  productFilter: ['المنتج: {name}', 'Product: {name}', 'بەرهەم: {name}'],
  clearProduct: ['إزالة تصفية المنتج', 'Remove the product filter', 'لابردنی پاڵاوتنی بەرهەم'],
  clearFilters: ['مسح التصفية', 'Clear filters', 'سڕینەوەی پاڵاوتن'],

  // columns
  list: ['قائمة شكاوى الأسعار', 'Price reports list', 'لیستی سکاڵاکانی نرخ'],
  groups: ['شكاوى الأسعار حسب المنتج', 'Price reports by product', 'سکاڵاکانی نرخ بەپێی بەرهەم'],
  product: ['المنتج', 'Product', 'بەرهەم'],
  theirs: ['سعرهم', 'Their price', 'نرخی ئەوان'],
  ours: ['سعرنا: حينها ← الآن', 'Ours: then → now', 'نرخی ئێمە: ئەوکات ← ئێستا'],
  oursNow: ['سعرنا الآن', 'Our price now', 'نرخی ئێمە ئێستا'],
  oursThen: ['سعرنا وقت البلاغ', 'Our price when filed', 'نرخی ئێمە لە کاتی سکاڵاکە'],
  gap: ['الفارق', 'Gap', 'جیاوازی'],
  gapThen: ['الفارق وقت البلاغ', 'Gap when filed', 'جیاوازی لە کاتی سکاڵاکە'],
  gapNow: ['الفارق الآن', 'Gap now', 'جیاوازی ئێستا'],
  seller: ['البائع', 'Seller', 'فرۆشیار'],
  reporter: ['المُبلِّغ', 'Reporter', 'نێرەر'],
  age: ['منذ', 'Filed', 'کات'],
  reports: ['البلاغات', 'Reports', 'سکاڵاکان'],
  openCount: ['جديدة', 'New', 'نوێ'],
  widest: ['أكبر فارق', 'Widest gap', 'گەورەترین جیاوازی'],
  lowestTheirs: ['أقل سعر عندهم', 'Lowest price seen', 'کەمترین نرخی بینراو'],
  latest: ['آخر بلاغ', 'Latest report', 'دوایین سکاڵا'],
  noSeller: ['بائع غير مذكور', 'Seller not given', 'فرۆشیار نەنووسراوە'],
  link: ['رابط', 'Link', 'بەستەر'],
  needsPricing: ['يحتاج تسعيرًا', 'Needs pricing', 'پێویستی بە نرخدانانە'],

  // empty
  none: ['لا توجد بلاغات هنا', 'No reports here', 'هیچ سکاڵایەک لێرە نییە'],
  noneNew: ['لا بلاغات جديدة — كل شيء روجع.', 'No new reports — everything has been looked at.', 'هیچ سکاڵایەکی نوێ نییە — هەمووی سەیر کراوە.'],
  noneFiltered: ['لا شيء يطابق هذه التصفية.', 'Nothing matches these filters.', 'هیچ شتێک لەگەڵ ئەم پاڵاوتنە ناگونجێت.'],

  // detail
  report: ['بلاغ سعر', 'Price report', 'سکاڵای نرخ'],
  viewProduct: ['صفحة المنتج', 'Product page', 'پەڕەی بەرهەم'],
  priceEditor: ['محرّر السعر', 'Price editor', 'دەستکاریکەری نرخ'],
  inStock: ['في المخزن: {n}', 'In stock: {n}', 'لە کۆگا: {n}'],
  outOfStock: ['نفد من المخزن', 'Out of stock', 'لە کۆگا نەماوە'],
  notTracked: ['المخزون غير متتبَّع', 'Stock not tracked', 'کۆگا بەدواداچوونی بۆ ناکرێت'],
  productHidden: ['المنتج غير ظاهر للزبائن', 'Product hidden from customers', 'بەرهەمەکە بۆ کڕیاران دیار نییە'],
  productGone: ['المنتج لم يعد موجودًا', 'The product no longer exists', 'بەرهەمەکە ئیتر نەماوە'],
  prices: ['الأسعار', 'Prices', 'نرخەکان'],
  moved: [
    'تغيّر سعرنا بعد هذا البلاغ — الفارق وقت البلاغ تاريخ، لا وضعًا قائمًا.',
    'Our price moved after this report — the gap when filed is history, not a standing problem.',
    'نرخی ئێمە دوای ئەم سکاڵایە گۆڕا — جیاوازی کاتی سکاڵاکە مێژووە، نەک کێشەیەکی ئێستا.',
  ],
  theyDearer: ['سعرهم أعلى من سعرنا.', 'Their price is higher than ours.', 'نرخی ئەوان لە هی ئێمە زیاترە.'],
  evidence: ['ما قاله الزبون', 'What the customer said', 'ئەوەی کڕیار گوتی'],
  linkHint: ['يُفتح في نافذة جديدة؛ النظام لا يجلبه.', 'Opens in a new tab; the system never fetches it.', 'لە تابێکی نوێدا دەکرێتەوە؛ سیستەمەکە نایهێنێت.'],
  customerNote: ['ملاحظة الزبون', 'Customer note', 'تێبینی کڕیار'],
  noLink: ['بلا رابط', 'No link', 'بەستەر نییە'],
  reporterReports: ['{n} بلاغ منه حتى الآن', '{n} reports from them so far', 'تا ئێستا {n} سکاڵای ناردووە'],
  theirReports: ['بلاغاته', 'Their reports', 'سکاڵاکانی'],
  others: ['بلاغات أخرى عن هذا المنتج', 'Other reports on this product', 'سکاڵاکانی تر لەسەر ئەم بەرهەمە'],
  noOthers: ['لا بلاغات أخرى عن هذا المنتج.', 'No other reports on this product.', 'هیچ سکاڵایەکی تر لەسەر ئەم بەرهەمە نییە.'],
  showAllProduct: ['عرضها كلها في القائمة', 'Show them all in the list', 'هەموویان لە لیستەکەدا پیشان بدە'],
  history: ['السجل', 'History', 'مێژوو'],
  filed: ['قُدِّم البلاغ', 'Report filed', 'سکاڵا نێردرا'],
  decidedAs: ['صار «{state}»', 'Marked «{state}»', 'کرا بە «{state}»'],
  by: ['بواسطة {name}', 'by {name}', 'لەلایەن {name}'],
  someone: ['مشرف', 'an admin', 'بەڕێوەبەرێک'],
  decision: ['القرار', 'Decision', 'بڕیار'],
  note: ['ملاحظة الفريق', 'Team note', 'تێبینی تیم'],
  notePlaceholder: ['اكتب ما وجدته — لا يراها الزبون', 'Write what you found — the customer never sees it', 'ئەوەی دۆزیتەوە بنووسە — کڕیار نایبینێت'],
  saveNote: ['حفظ الملاحظة', 'Save note', 'پاشەکەوتکردنی تێبینی'],
  noteSaved: ['حُفظت الملاحظة', 'Note saved', 'تێبینییەکە پاشەکەوت کرا'],
  unsaved: ['ملاحظة غير محفوظة', 'Unsaved note', 'تێبینیی پاشەکەوت نەکراو'],
  reason: ['السبب', 'Reason', 'هۆکار'],
  // What the customer hears (round 2, owner decision 2026-12-15: worker/lib/priceReportNotify.ts).
  noteNeverShown: ['لا يرى الزبون هذه الملاحظة أبدًا.', 'The customer never sees this note.', 'کڕیار هەرگیز ئەم تێبینییە نابینێت.'],
  customerTold: [
    'يصل الزبون إشعار قصير بالنتيجة بلغته، بلا ملاحظة الفريق.',
    'The customer gets a short notice of the outcome in their language, never the team note.',
    'کڕیار ئاگادارییەکی کورت لە ئەنجامەکە بە زمانی خۆی وەردەگرێت، بێ تێبینیی تیم.',
  ],
  customerToldReason: [
    'يصل الزبون إشعار قصير بلغته مع السبب بكلمات بسيطة، بلا ملاحظة الفريق.',
    'The customer gets a short notice in their language with the reason in plain words, never the team note.',
    'کڕیار ئاگادارییەکی کورت بە زمانی خۆی لەگەڵ هۆکارەکە بە وشەی سادە وەردەگرێت، بێ تێبینیی تیم.',
  ],
  customerToldOnce: [
    'كل زبون يصله إشعار واحد فقط مهما كان عدد بلاغاته هنا.',
    'Each customer gets one notice, however many of their reports are here.',
    'هەر کڕیارێک تەنها یەک ئاگاداری وەردەگرێت، هەرچەند سکاڵای لێرە هەبێت.',
  ],
  customerNotToldReopen: ['لا يُبلَّغ الزبون بإعادة الفتح.', 'The customer is not told about reopening.', 'کڕیار لە دووبارە کردنەوەکە ئاگادار ناکرێتەوە.'],

  // actions
  markActioned: ['تمت المعالجة', 'Mark actioned', 'وەک چارەسەرکراو دیاری بکە'],
  markReviewed: ['روجع', 'Mark reviewed', 'وەک پێداچوونەوەکراو دیاری بکە'],
  reject: ['رفض…', 'Reject…', 'ڕەتکردنەوە…'],
  rejectShort: ['رفض', 'Reject', 'ڕەتکردنەوە'],
  reopen: ['إعادة فتح', 'Reopen', 'دووبارە کردنەوە'],
  actionedQ: ['تعليم البلاغ «عُولج»؟', 'Mark this report actioned?', 'ئەم سکاڵایە وەک چارەسەرکراو دیاری بکرێت؟'],
  actionedWhy: [
    'يعني أنك غيّرت شيئًا بسببه (السعر أو عرض). يُسجَّل اسمك والوقت.',
    'It means you changed something because of it (the price or an offer). Your name and the time are recorded.',
    'واتە بەهۆیەوە شتێکت گۆڕی (نرخ یان ئۆفەرێک). ناو و کاتەکەت تۆمار دەکرێت.',
  ],
  reviewedQ: ['تعليم البلاغ «روجع»؟', 'Mark this report reviewed?', 'ئەم سکاڵایە وەک پێداچوونەوەکراو دیاری بکرێت؟'],
  reviewedWhy: [
    'يعني أنك نظرت فيه ولم يتطلب تغييرًا الآن. يُسجَّل اسمك والوقت.',
    'It means you looked at it and nothing needs changing now. Your name and the time are recorded.',
    'واتە سەیرت کرد و ئێستا هیچ گۆڕانکارییەک پێویست نییە. ناو و کاتەکەت تۆمار دەکرێت.',
  ],
  reopenQ: ['إعادة البلاغ إلى «جديدة»؟', 'Move this report back to New?', 'ئەم سکاڵایە بگەڕێنرێتەوە بۆ نوێ؟'],
  reopenWhy: [
    'يُمسح اسم من قرّر ووقته، ويعود البلاغ إلى قائمة الجديدة.',
    'Who decided and when are cleared, and the report goes back to the New list.',
    'ناوی بڕیاردەر و کاتەکەی دەسڕدرێتەوە و سکاڵاکە دەگەڕێتەوە بۆ لیستی نوێ.',
  ],
  rejectTitle: ['رفض البلاغ', 'Reject the report', 'ڕەتکردنەوەی سکاڵاکە'],
  rejectWhy: [
    'اختر سببًا؛ يُحفظ مع ملاحظة الفريق. يُسجَّل اسمك والوقت.',
    'Pick a reason; it is saved with the team note. Your name and the time are recorded.',
    'هۆکارێک هەڵبژێرە؛ لەگەڵ تێبینی تیم پاشەکەوت دەکرێت. ناو و کاتەکەت تۆمار دەکرێت.',
  ],
  pickReason: ['اختر سبب الرفض.', 'Pick a reason for the rejection.', 'هۆکاری ڕەتکردنەوەکە هەڵبژێرە.'],
  cancel: ['إلغاء', 'Cancel', 'هەڵوەشاندنەوە'],
  savedAs: ['صار البلاغ «{state}»', 'Report marked «{state}»', 'سکاڵاکە کرا بە «{state}»'],

  // reasons
  r_different_model: ['موديل أو نسخة مختلفة', 'A different model or version', 'مۆدێل یان وەشانێکی جیاواز'],
  r_no_warranty: ['بلا ضمان', 'No warranty', 'بێ گەرەنتی'],
  r_grey_market: ['استيراد غير رسمي', 'Grey import', 'هاوردەی نافەرمی'],
  r_not_true: ['السعر غير صحيح', 'The price is not real', 'نرخەکە ڕاست نییە'],
  r_other: ['سبب آخر', 'Another reason', 'هۆکارێکی تر'],

  // bulk
  bulkReviewed: ['تعليمها «روجعت»', 'Mark reviewed', 'وەک پێداچوونەوەکراو دیاری بکە'],
  bulkReject: ['رفضها…', 'Reject…', 'ڕەتیان بکەوە…'],
  bulkTitleReviewed: ['تعليم {n} بلاغ «روجعت»', 'Mark {n} reports reviewed', 'دیاریکردنی {n} سکاڵا وەک پێداچوونەوەکراو'],
  bulkTitleReject: ['رفض {n} بلاغ', 'Reject {n} reports', 'ڕەتکردنەوەی {n} سکاڵا'],
  bulkWhy: [
    'الملاحظة أدناه تحلّ محل ملاحظة كل بلاغ. يُسجَّل اسمك والوقت على كل واحد.',
    'The note below replaces each report’s note. Your name and the time are recorded on each.',
    'تێبینییەکەی خوارەوە جێگەی تێبینیی هەر سکاڵایەک دەگرێتەوە. ناو و کاتەکەت لەسەر هەر یەکێک تۆمار دەکرێت.',
  ],
  bulkProgress: ['{done} من {n}…', '{done} of {n}…', '{done} لە {n}…'],
  bulkDone: ['تم: {n} بلاغ', 'Done: {n} reports', 'تەواو: {n} سکاڵا'],
  bulkFailed: ['تعذّر حفظ {n}: {ids}', 'Could not save {n}: {ids}', '{n} پاشەکەوت نەکران: {ids}'],

  // errors (never the server's raw text)
  errLoad: ['تعذّر تحميل البلاغات. حاول مجددًا.', 'Could not load the reports. Try again.', 'نەتوانرا سکاڵاکان باربکرێن. دووبارە هەوڵ بدەرەوە.'],
  errSave: ['تعذّر الحفظ. حاول مجددًا.', 'Could not save. Try again.', 'پاشەکەوت نەکرا. دووبارە هەوڵ بدەرەوە.'],
  errChanged: [
    'غيّر شخص آخر هذا البلاغ للتو. حدّث الصفحة وانظر مجددًا.',
    'Someone else just changed this report. Refresh and look again.',
    'کەسێکی تر ئێستا ئەم سکاڵایەی گۆڕی. پەڕەکە نوێ بکەرەوە و دووبارە سەیری بکە.',
  ],
  errGone: ['هذا البلاغ لم يعد موجودًا.', 'This report no longer exists.', 'ئەم سکاڵایە ئیتر نەماوە.'],
  errForbidden: ['ليست لديك صلاحية لهذا.', 'You do not have permission for this.', 'دەسەڵاتی ئەمەت نییە.'],
  errBusy: ['طلبات كثيرة — انتظر قليلًا ثم حاول.', 'Too many requests — wait a moment and try again.', 'داواکاری زۆرە — کەمێک چاوەڕێ بکە و دووبارە هەوڵ بدەرەوە.'],
  errNotFoundLink: ['لم نجد البلاغ {id}.', 'Report {id} was not found.', 'سکاڵای {id} نەدۆزرایەوە.'],
} as const satisfies Record<string, Words>;

export type WordKey = keyof typeof W;

/** `fill(text, { n: 3 })` — the {name} slots of a sentence. */
export function fill(text: string, values: Record<string, string | number>): string {
  return text.replace(/\{(\w+)\}/g, (m, k: string) => (k in values ? String(values[k]) : m));
}
