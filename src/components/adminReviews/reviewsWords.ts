/**
 * THE REVIEWS SCREEN'S OWN WORDS (admin redesign 2026-12-14), each
 * [ar, en, ckb]. The Sorani is written, never the Arabic copied (DECISIONS
 * row 183). `{name}` slots are filled by `fill`. The older words of the queue
 * (the pinned refusal sentence among them) stay in AdminReviews.tsx STRINGS.
 */
import { ApiError } from '../../lib/api';
import { formatFigure } from '../../lib/localeNumber';
import { MONEY_AUTHORITY_REFUSALS } from '../../../packages/contracts/src/moneyAuthority';
import { reviewGiftText } from './reviewGiftStrings';

export type Words = readonly [ar: string, en: string, ckb: string];
type Lang = 'ar' | 'en' | 'ckb';

export const RW = {
  title: ['المراجعات', 'Reviews', 'پێداچوونەوەکان'],
  subtitle: [
    'كل مراجعات المتجر: ما يظهر للناس، وقرار هدية المراجعة.',
    'Every store review: what the public sees, and the review-gift decision.',
    'هەموو پێداچوونەوەکانی فرۆشگا: ئەوەی خەڵک دەیبینێت، و بڕیاری دیاریی پێداچوونەوە.',
  ],
  views: ['العرض', 'View', 'پیشاندان'],
  giftQueue: ['طابور الهدايا', 'Gift queue', 'ڕیزی دیارییەکان'],
  allReviews: ['كل المراجعات', 'All reviews', 'هەموو پێداچوونەوەکان'],
  status: ['الحالة', 'Status', 'دۆخ'],
  // gift queue tabs
  gWaiting: ['بانتظار القرار', 'Waiting', 'چاوەڕێی بڕیار'],
  gChanges: ['بحاجة تعديل', 'Needs changes', 'پێویستی بە گۆڕانکارییە'],
  gApproved: ['مقبولة', 'Approved', 'پەسەندکراو'],
  gRejected: ['مرفوضة', 'Rejected', 'ڕەتکراوە'],
  all: ['الكل', 'All', 'هەموو'],
  // public states
  pPublished: ['منشورة', 'Published', 'بڵاوکراوە'],
  pHidden: ['مخفية', 'Hidden', 'شاردراوە'],
  pRejected: ['رُفض نشرها', 'Publication rejected', 'بڵاوکردنەوەی ڕەتکرایەوە'],
  // filters
  stars: ['النجوم', 'Stars', 'ئەستێرەکان'],
  lowStars: ['نجمتان فأقل', '2★ or less', '٢★ و کەمتر'],
  product: ['المنتج', 'Product', 'بەرهەم'],
  allProducts: ['كل المنتجات', 'All products', 'هەموو بەرهەمەکان'],
  source: ['المصدر', 'Source', 'سەرچاوە'],
  fromCustomers: ['من الزبائن', 'From customers', 'لە کڕیارانەوە'],
  automatic: ['تلقائية (Levonis)', 'Automatic (Levonis)', 'خۆکار (Levonis)'],
  withMedia: ['بصور أو فيديو', 'With photos or video', 'بە وێنە یان ڤیدیۆ'],
  more: ['تصفية أخرى', 'More filters', 'پاڵاوتنی تر'],
  search: [
    'ابحث بالزبون أو المنتج أو النص أو رقم المراجعة أو آخر الكود',
    'Search customer, product, text, review id or code tail',
    'گەڕان بە کڕیار، بەرهەم، دەق، ژمارەی پێداچوونەوە یان کۆتایی کۆد',
  ],
  searchShort: ['بحث في المراجعات', 'Search reviews', 'گەڕان لە پێداچوونەوەکان'],
  sortNew: ['الأحدث', 'Newest', 'نوێترین'],
  sortOld: ['الأقدم', 'Oldest', 'کۆنترین'],
  sortLow: ['الأقل نجومًا', 'Fewest stars', 'کەمترین ئەستێرە'],
  sortHigh: ['الأعلى نجومًا', 'Most stars', 'زۆرترین ئەستێرە'],
  clearFilters: ['مسح التصفية', 'Clear filters', 'سڕینەوەی پاڵاوتن'],
  // columns
  customer: ['الزبون', 'Customer', 'کڕیار'],
  review: ['المراجعة', 'Review', 'پێداچوونەوە'],
  media: ['وسائط', 'Media', 'میدیا'],
  score: ['الدرجة', 'Score', 'نمرە'],
  reward: ['المكافأة', 'Reward', 'خەڵات'],
  public: ['النشر', 'Public', 'بڵاوکردنەوە'],
  age: ['منذ', 'Age', 'کات'],
  printerGift: ['هدية طابعة', 'Printer gift', 'دیاری چاپکەر'],
  points: ['نقاط', 'Points', 'خاڵ'],
  noReward: ['بلا مكافأة', 'No reward', 'بێ خەڵات'],
  automaticTag: ['تلقائية', 'Automatic', 'خۆکار'],
  noText: ['(بلا نص)', '(No text)', '(بێ دەق)'],
  noTextAuto: ['(بلا نص — تقييم تلقائي بخمس نجوم بعد سبعة أيام من التسليم)', '(No text — the automatic 5★ rating seven days after delivery)', '(بێ دەق — هەڵسەنگاندنی خۆکاری ٥ ئەستێرە، حەوت ڕۆژ دوای گەیاندن)'],
  // ages
  now: ['الآن', 'now', 'ئێستا'],
  minutes: ['{n} د', '{n}m', '{n} خولەک'],
  hours: ['{n} س', '{n}h', '{n} کاتژمێر'],
  days: ['{n} يوم', '{n}d', '{n} ڕۆژ'],
  // breakdown
  breakdown: ['توزيع النجوم', 'Star breakdown', 'دابەشبوونی ئەستێرەکان'],
  average: ['المعدل', 'Average', 'تێکڕا'],
  nReviews: ['{n} مراجعة', '{n} reviews', '{n} پێداچوونەوە'],
  filterStar: ['اعرض مراجعات {n}★ فقط', 'Show only {n}★ reviews', 'تەنها پێداچوونەوەکانی {n}★ پیشان بدە'],
  // detail
  reviewText: ['نص المراجعة', 'Review', 'دەقی پێداچوونەوە'],
  photoOf: ['صورة {i} من {n}', 'Photo {i} of {n}', 'وێنەی {i} لە {n}'],
  videoOf: ['فيديو {i} من {n}', 'Video {i} of {n}', 'ڤیدیۆی {i} لە {n}'],
  openOriginal: ['فتح الأصل', 'Open original', 'کردنەوەی ڕەسەن'],
  quality: ['الجودة (حساب النظام)', 'Quality (system)', 'کوالیتی (سیستەم)'],
  privateOnly: ['خاص — للفريق فقط', 'Private — staff only', 'تایبەت — تەنها بۆ ستاف'],
  order: ['الطلب', 'Order', 'داواکاری'],
  openOrder: ['فتح الطلب', 'Open order', 'کردنەوەی داواکاری'],
  productPage: ['صفحة المنتج', 'Product page', 'پەڕەی بەرهەم'],
  reviewId: ['رقم المراجعة', 'Review id', 'ژمارەی پێداچوونەوە'],
  sourceUser: ['كتبها الزبون', 'Written by the customer', 'کڕیار نووسیویەتی'],
  sourceSystem: ['تلقائية: لم يكتب الزبون مراجعة خلال سبعة أيام', 'Automatic: the customer wrote none within seven days', 'خۆکار: کڕیار لە ماوەی حەوت ڕۆژدا هیچی نەنووسی'],
  written: ['كُتبت', 'Written', 'نووسرا'],
  loadingGift: ['جارٍ تحميل قرار الهدية…', 'Loading the gift decision…', 'بڕیاری دیاری باردەکرێت…'],
  // public group
  publicTitle: ['النشر في المتجر', 'On the store', 'بڵاوکردنەوە لە فرۆشگا'],
  publicHint: ['قرار مستقل عن المكافأة. يرى الزبون السبب.', 'Separate from the reward. The customer sees the reason.', 'جیایە لە خەڵات. کڕیار هۆکارەکە دەبینێت.'],
  hideAsk: ['إخفاء وطلب تعديل', 'Hide and ask for changes', 'شاردنەوە و داوای گۆڕانکاری'],
  moderationNote: ['ملاحظة الفريق للزبون', 'Team note to the customer', 'تێبینیی تیم بۆ کڕیار'],
  cantRequestChanges: [
    'لا يستطيع الزبون تعديل هذه المراجعة (لا مكافأة مفتوحة لها)، فطلب التعديل كان سيخفيها نهائيًا. ارفض نشرها إن لزم.',
    'The customer cannot edit this review (it has no open reward), so asking for changes would hide it for good. Reject its publication if needed.',
    'کڕیار ناتوانێت ئەم پێداچوونەوەیە دەستکاری بکات (خەڵاتێکی کراوەی نییە)، بۆیە داواکردنی گۆڕانکاری بۆ هەمیشە دەیشاردەوە. ئەگەر پێویست بوو بڵاوکردنەوەکەی ڕەت بکەرەوە.',
  ],
  requestChangesHint: [
    'تُخفى المراجعة حتى يعدّلها الزبون، وتعود منشورة بعد تعديله.',
    'Hidden until the customer edits it; it goes live again after the edit.',
    'دەشاردرێتەوە هەتا کڕیار دەستکاری دەکات، و دوای دەستکاری دووبارە بڵاو دەبێتەوە.',
  ],
  publishQ: ['نشر المراجعة في المتجر؟', 'Publish the review on the store?', 'پێداچوونەوەکە لە فرۆشگا بڵاو بکرێتەوە؟'],
  publishWhy: ['تظهر للجميع على صفحة المنتج. لا يتغيّر شيء في المكافأة.', 'Everyone sees it on the product page. The reward does not change.', 'بۆ هەمووان لە پەڕەی بەرهەمەکە دەردەکەوێت. هیچ لە خەڵاتەکە ناگۆڕێت.'],
  rejectPubWhy: [
    'تُزال من صفحة المنتج ويرى الزبون السبب. يمكن نشرها لاحقًا.',
    'It leaves the product page and the customer sees the reason. You can publish it again later.',
    'لە پەڕەی بەرهەم لادەبرێت و کڕیار هۆکارەکە دەبینێت. دواتر دەتوانیت دووبارە بڵاوی بکەیتەوە.',
  ],
  // reward group
  noRewardRow: ['لا مكافأة لهذه المراجعة: لم تدخل طابور الهدايا.', 'This review has no reward: it never entered the gift queue.', 'ئەم پێداچوونەوەیە خەڵاتی نییە: نەچووەتە ڕیزی دیارییەکان.'],
  systemNoReward: ['المراجعات التلقائية لا تأخذ مكافأة أبدًا.', 'Automatic reviews never receive a reward.', 'پێداچوونەوە خۆکارەکان هەرگیز خەڵات وەرناگرن.'],
  financialOnly: [
    'قرار الهدية يدفع قيمة، فيتخذه المالك أو مسؤول مالي. يمكنك طلب تعديل.',
    'The gift decision pays out, so the owner or a financial admin makes it. You can ask for changes.',
    'بڕیاری دیاری بەها دەدات، بۆیە خاوەن یان بەڕێوەبەری دارایی دەیدات. تۆ دەتوانیت داوای گۆڕانکاری بکەیت.',
  ],
  ownReviewOwner: [
    'هذه مراجعتك أنت: اكتب سببًا يُسجَّل مع القرار (٥ أحرف على الأقل).',
    'This is your own review: write a reason recorded with the decision (at least 5 characters).',
    'ئەمە پێداچوونەوەی خۆتە: هۆکارێک بنووسە کە لەگەڵ بڕیارەکە تۆمار دەکرێت (لانیکەم ٥ پیت).',
  ],
  ownReviewOther: ['هذه مراجعتك أنت: قرار مكافأتها للمالك.', 'This is your own review: its reward is the owner’s decision.', 'ئەمە پێداچوونەوەی خۆتە: بڕیاری خەڵاتەکەی بۆ خاوەنە.'],
  ownerReason: ['سبب المالك (يُسجَّل مع القرار)', 'Owner’s reason (recorded with the decision)', 'هۆکاری خاوەن (لەگەڵ بڕیارەکە تۆمار دەکرێت)'],
  chars: ['{n} من {min} أحرف على الأقل', '{n} of at least {min} characters', '{n} لە لانیکەم {min} پیت'],
  approveNeeds: ['ليُفعَّل الاعتماد: {what}', 'To approve: {what}', 'بۆ پەسەندکردن: {what}'],
  needScore: ['درجة صحيحة تفتح هدية متاحة', 'a valid score that opens an available gift', 'نمرەیەکی دروست کە دیارییەکی بەردەست بکاتەوە'],
  needRubric: ['سبب التقييم ({n}/{min})', 'the rubric reason ({n}/{min})', 'هۆکاری نمرەدان ({n}/{min})'],
  needOwnerReason: ['سبب المالك ({n}/{min})', 'the owner’s reason ({n}/{min})', 'هۆکاری خاوەن ({n}/{min})'],
  approveGiftQ: ['اعتماد الهدية وإصدار الكود؟', 'Approve the gift and issue the code?', 'دیارییەکە پەسەند بکرێت و کۆدەکە دەربکرێت؟'],
  approveGiftWhy: [
    'الدرجة {score} تفتح المستويات {list}. لا تراجع بعدها، ويُبلَّغ الزبون أن كودًا في الطريق.',
    'Score {score} opens levels {list}. It cannot be undone; the customer is told a code is coming.',
    'نمرەی {score} ئاستەکانی {list} دەکاتەوە. ناگەڕێتەوە، و بە کڕیار دەوترێت کۆدێک دێت.',
  ],
  approvePointsQ: ['منح {n} نقطة للزبون؟', 'Award {n} points to the customer?', '{n} خاڵ بە کڕیار ببەخشرێت؟'],
  approvePointsWhy: ['تُضاف إلى محفظته الآن، ولا تراجع بعدها.', 'They go into the wallet now; it cannot be undone.', 'ئێستا دەچنە جزدانەکەی، و ناگەڕێتەوە.'],
  decidedBy: ['قرّرها {name} · {date}', 'Decided by {name} · {date}', '{name} بڕیاری دا · {date}'],
  decidedBySystem: ['قرّرها النظام بعد تعديل الزبون · {date}', 'Decided by the system after the customer’s edit · {date}', 'سیستەم دوای دەستکاریی کڕیار بڕیاری دا · {date}'],
  decidedOn: ['قُرّرت · {date}', 'Decided · {date}', 'بڕیاری لەسەر درا · {date}'],
  // toasts
  tPublished: ['نُشرت المراجعة', 'Review published', 'پێداچوونەوەکە بڵاوکرایەوە'],
  tHidden: ['رُفض نشر المراجعة', 'Publication rejected', 'بڵاوکردنەوەی پێداچوونەوەکە ڕەتکرایەوە'],
  tChanges: ['طُلب التعديل من الزبون', 'Changes requested from the customer', 'داوای گۆڕانکاری لە کڕیار کرا'],
  tApproved: ['اعتُمدت المكافأة', 'Reward approved', 'خەڵاتەکە پەسەندکرا'],
  tRejected: ['رُفضت المكافأة', 'Reward rejected', 'خەڵاتەکە ڕەتکرایەوە'],
  tSentBack: ['أُعيدت للزبون ليعدّلها', 'Sent back to the customer for changes', 'بۆ گۆڕانکاری گەڕێندرایەوە بۆ کڕیار'],
  // bulk
  bulkPublish: ['نشر', 'Publish', 'بڵاوکردنەوە'],
  bulkHide: ['رفض النشر', 'Reject publication', 'ڕەتکردنەوەی بڵاوکردنەوە'],
  bulkPublishQ: ['نشر {n} مراجعة؟', 'Publish {n} reviews?', '{n} پێداچوونەوە بڵاو بکرێنەوە؟'],
  bulkPublishWhy: ['تظهر كلها على صفحات منتجاتها. لا يتغيّر شيء في المكافآت.', 'They all show on their product pages. Rewards do not change.', 'هەموویان لە پەڕەی بەرهەمەکانیان دەردەکەون. هیچ لە خەڵاتەکان ناگۆڕێت.'],
  bulkHideQ: ['رفض نشر {n} مراجعة', 'Reject publication of {n} reviews', 'ڕەتکردنەوەی بڵاوکردنەوەی {n} پێداچوونەوە'],
  bulkHideWhy: [
    'تُزال من صفحات المنتجات، ويرى كل زبون هذا السبب. لا يتغيّر شيء في المكافآت.',
    'They leave the product pages and each customer sees this reason. Rewards do not change.',
    'لە پەڕەی بەرهەمەکان لادەبرێن و هەر کڕیارێک ئەم هۆکارە دەبینێت. هیچ لە خەڵاتەکان ناگۆڕێت.',
  ],
  bulkDone: ['تمّ: {ok} من {n}', 'Done: {ok} of {n}', 'تەواو: {ok} لە {n}'],
  bulkSomeFailed: ['تعذّر تغيير {bad}؛ بقيت محددة.', '{bad} could not be changed; they stay selected.', '{bad} دانە نەگۆڕدران؛ هەڵبژێردراو دەمێننەوە.'],
  // states and errors
  giftEmpty: ['لا مراجعات في هذه الحالة.', 'No reviews in this state.', 'هیچ پێداچوونەوەیەک لەم دۆخەدا نییە.'],
  listEmpty: ['لا مراجعات تطابق هذه التصفية.', 'No reviews match these filters.', 'هیچ پێداچوونەوەیەک لەگەڵ ئەم پاڵاوتنە ناگونجێت.'],
  loadFailed: ['تعذّر تحميل المراجعات.', 'Could not load the reviews.', 'پێداچوونەوەکان بار نەکران.'],
  actionFailed: ['لم يتمّ الإجراء. حاول مرة أخرى.', 'That did not go through. Try again.', 'کارەکە جێبەجێ نەبوو. دووبارە هەوڵ بدەرەوە.'],
  eNotEditable: [
    'لا يستطيع الزبون تعديل هذه المراجعة، فلم تُخفَ. ارفض نشرها إن لزم.',
    'The customer cannot edit this review, so it was not hidden. Reject its publication if needed.',
    'کڕیار ناتوانێت ئەم پێداچوونەوەیە دەستکاری بکات، بۆیە نەشاردرایەوە. ئەگەر پێویست بوو بڵاوکردنەوەکەی ڕەت بکەرەوە.',
  ],
  eDecided: ['قُرّرت هذه المكافأة من قبل؛ حدّث القائمة.', 'This reward was already decided; refresh the list.', 'ئەم خەڵاتە پێشتر بڕیاری لەسەر دراوە؛ لیستەکە نوێ بکەرەوە.'],
  eNotEligible: [
    'لم تعد المراجعة تستوفي شروط الهدية؛ اطلب تعديلًا أو ارفض.',
    'The review no longer meets the gift requirements; ask for changes or reject.',
    'پێداچوونەوەکە ئیتر مەرجەکانی دیاری پڕ ناکاتەوە؛ داوای گۆڕانکاری بکە یان ڕەتی بکەرەوە.',
  ],
  eChecklist: [
    'قائمة التحقق القديمة ناقصة (تسليم، صور، فيديو، دليل)؛ اطلب تعديلًا.',
    'The older checklist is incomplete (delivery, photos, video, evidence); ask for changes.',
    'لیستی پشکنینی کۆن تەواو نییە (گەیاندن، وێنە، ڤیدیۆ، بەڵگە)؛ داوای گۆڕانکاری بکە.',
  ],
  ePointsOff: ['قيمة نقاط المراجعة غير مُعدّة بعد، فلا تُمنح نقاط.', 'The review-points value is not set yet, so no points can be awarded.', 'بەهای خاڵی پێداچوونەوە هێشتا دیاری نەکراوە، بۆیە خاڵ نابەخشرێت.'],
  eGone: ['لم تعد هذه المراجعة موجودة.', 'This review no longer exists.', 'ئەم پێداچوونەوەیە ئیتر بوونی نییە.'],
  eBusy: ['طلبات كثيرة؛ انتظر قليلًا ثم أعد المحاولة.', 'Too many requests; wait a moment and try again.', 'داواکاری زۆرە؛ کەمێک چاوەڕێ بکە و دووبارە هەوڵ بدەرەوە.'],
  eNetwork: ['لا اتصال بالخادم؛ تحقّق من الشبكة.', 'No connection to the server; check the network.', 'پەیوەندی بە ڕاژەکارەوە نییە؛ تۆڕەکە بپشکنە.'],
  eShort: ['السبب قصير جدًا.', 'The reason is too short.', 'هۆکارەکە زۆر کورتە.'],
} as const satisfies Record<string, Words>;

export type RWKey = keyof typeof RW;

/** A word in the reader's language, its `{slots}` filled. */
export function rw(loc: (ar: string, en: string, ckb?: string) => string, key: RWKey, vars?: Record<string, string | number>): string {
  const w = RW[key];
  let text = loc(w[0], w[1], w[2]);
  if (vars) for (const [k, v] of Object.entries(vars)) text = text.split(`{${k}}`).join(String(v));
  return text;
}

const pick = (lang: Lang, w: Words) => (lang === 'en' ? w[1] : lang === 'ckb' ? w[2] : w[0]);

/**
 * A refusal in the admin's language — never the server's own sentence (often
 * English) and never a bare «Failed». Money refusals read the contract's
 * three-language table; the rest are this screen's.
 */
export function reviewRefusal(err: unknown, lang: Lang, fallback: RWKey = 'actionFailed'): string {
  if (!(err instanceof ApiError)) return pick(lang, RW.eNetwork);
  const code = err.code ?? '';
  const money = (MONEY_AUTHORITY_REFUSALS as Record<string, { ar: string; en: string; ckb: string }>)[code];
  if (money) return money[lang];
  switch (code) {
    case 'GIFT_LEVEL_EMPTY':
      return reviewGiftText(lang, 'allEmpty');
    case 'REVIEW_NOT_EDITABLE':
      return pick(lang, RW.eNotEditable);
    case 'CONFLICT':
      return pick(lang, RW.eDecided);
    case 'REWARD_NOT_ELIGIBLE':
      return pick(lang, RW.eNotEligible);
    case 'CHECKLIST_INCOMPLETE':
      return pick(lang, RW.eChecklist);
    case 'REVIEW_POINTS_UNCONFIGURED':
      return pick(lang, RW.ePointsOff);
    case 'SYSTEM_REVIEW_NO_REWARD':
      return pick(lang, RW.systemNoReward);
    case 'NOT_FOUND':
      return pick(lang, RW.eGone);
    case 'RATE_LIMITED':
      return pick(lang, RW.eBusy);
    default:
      break;
  }
  if (err.status === 0) return pick(lang, RW.eNetwork);
  if (err.status === 429) return pick(lang, RW.eBusy);
  if (err.status === 404) return pick(lang, RW.eGone);
  if (err.status === 400 && /too short|is required/i.test(err.message)) return pick(lang, RW.eShort);
  return pick(lang, RW[fallback]);
}

/** «3 د» / «2h» / «5 ڕۆژ»: how long ago a review was written. */
export function ageWords(iso: string, lang: Lang, now = Date.now()): string {
  const t = Date.parse(iso);
  const loc = (ar: string, en: string, ckb?: string) => (lang === 'en' ? en : lang === 'ckb' ? ckb ?? ar : ar);
  if (!Number.isFinite(t)) return '—';
  const mins = Math.max(0, Math.floor((now - t) / 60_000));
  const n = (v: number) => formatFigure(v, lang);
  if (mins < 1) return rw(loc, 'now');
  if (mins < 60) return rw(loc, 'minutes', { n: n(mins) });
  if (mins < 1440) return rw(loc, 'hours', { n: n(Math.floor(mins / 60)) });
  return rw(loc, 'days', { n: n(Math.floor(mins / 1440)) });
}
