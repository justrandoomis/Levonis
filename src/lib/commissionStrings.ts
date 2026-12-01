/**
 * «عمولات الموظفين» and «الفحص قبل الشحن» — the words of service funds stage 2 (DECISIONS row 373) shared by the task
 * window, the Employee Commissions page, «أرباحي» and the customer's inspection report: Arabic, English and Sorani in
 * one table (a key missing a language does not compile; tests/serviceCommissions.test.ts holds that no Sorani slot is the
 * Arabic pasted across — DECISIONS row 183). Placeholders are {name}.
 */
import { INSPECTION_ITEM_WORDS, type InspectionItem } from '../../packages/contracts/src/inspectionChecklist';

type Tri = readonly [ar: string, en: string, ckb: string];
export const CM = {
  // the eight statuses (owner spec §7)
  st_estimated: ['تقديرية', 'Estimated', 'خەمڵێنراو'],
  st_pending_completion: ['بانتظار إكمال المهمة', 'Pending completion', 'چاوەڕێی تەواوبوون'],
  st_pending_payment: ['بانتظار دفع الزبون', 'Pending customer payment', 'چاوەڕێی پارەدانی کڕیار'],
  st_pending_approval: ['بانتظار الموافقة', 'Pending approval', 'چاوەڕێی پەسەندکردن'],
  st_payable: ['مستحقة الدفع', 'Payable', 'شایستەی پارەدان'],
  st_partially_paid: ['مدفوعة جزئيًا', 'Partially paid', 'بەشێکی دراوە'],
  st_paid: ['مدفوعة', 'Paid', 'دراوە'],
  st_reversed: ['معكوسة', 'Reversed', 'هەڵوەشاوە'],
  // services
  svc_packaging: ['التغليف الإضافي', 'Extra packaging', 'پێچانەوەی زیادە'],
  svc_inspection: ['فحص الطابعة قبل الشحن', 'Pre-shipping inspection', 'پشکنینی پێش ناردن'],
  svc_academy: ['ليفو أكاديمي', 'Levo Academy', 'لیڤۆ ئەکادیمی'],
  // the work statuses of a task
  ws_open: ['غير مُسندة', 'Unassigned', 'نەدراوە بە کەس'],
  ws_assigned: ['مُسندة', 'Assigned', 'دراوە بە کەسێک'],
  ws_in_progress: ['قيد التنفيذ', 'In progress', 'لە جێبەجێکردندایە'],
  ws_failed: ['فشل الفحص', 'Failed', 'سەرنەکەوتوو'],
  ws_completed: ['مكتملة', 'Completed', 'تەواوبوو'],
  ws_overridden: ['أُطلقت بقرار المالك', 'Released by the owner', 'بە بڕیاری خاوەن ئازادکرا'],
  ws_cancelled: ['ملغاة', 'Cancelled', 'هەڵوەشێنراوە'],
  // the task window
  assignees: ['المنفّذون', 'Assigned to', 'جێبەجێکاران'],
  nobody: ['لم تُسند لأحد بعد', 'Not assigned yet', 'هێشتا بە کەس نەدراوە'],
  claim: ['استلم المهمة', 'Take this task', 'ئەم ئەرکە وەربگرە'],
  start: ['ابدأ التنفيذ', 'Start', 'دەست پێبکە'],
  assign: ['إسناد', 'Assign', 'دیاریکردن'],
  assignTitle: ['من ينفّذ هذه المهمة؟', 'Who does this task?', 'کێ ئەم ئەرکە جێبەجێ دەکات؟'],
  assignHint: ['نسبة من حصة الموظفين أو مبلغ ثابت لكل شخص؛ المجموع لا يتجاوز الحصة. لا يحدد أحد حصته بنفسه.', 'A percent of the employees’ pool or a fixed amount each; never more than the pool. Nobody sets his own share.', 'ڕێژەیەک لە بەشی کارمەندان یان بڕێکی جێگیر بۆ هەر کەسێک؛ کۆکەی لە بەشەکە زیاتر نابێت. کەس بەشی خۆی دیاری ناکات.'],
  pct: ['نسبة %', 'Percent', 'ڕێژە %'],
  fixed: ['مبلغ ثابت', 'Fixed', 'بڕی جێگیر'],
  addPerson: ['أضف موظفًا', 'Add an employee', 'کارمەندێک زیاد بکە'],
  remove: ['إزالة', 'Remove', 'لابردن'],
  save: ['حفظ', 'Save', 'پاشەکەوت'],
  cancel: ['إلغاء', 'Cancel', 'هەڵوەشاندنەوە'],
  me: ['(أنا)', '(me)', '(من)'],
  approvedBy: ['وافق المالك على العمل', 'The owner approved the work', 'خاوەن کارەکەی پەسەند کرد'],
  rejectedBy: ['رفض المالك العمل', 'The owner rejected the work', 'خاوەن کارەکەی ڕەتکردەوە'],
  // the inspection form
  inspect: ['تقرير الفحص', 'Inspection report', 'ڕاپۆرتی پشکنین'],
  inspectHint: ['أجب عن كل بند، وارفع صور الطابعة وصورة طباعة الاختبار، واكتب الرقم التسلسلي. مجسّم الاختبار يُرسل مع الطلب.', 'Answer every item, upload the printer photos and the test print photo, and write the serial. The test object ships with the order.', 'وەڵامی هەموو بڕگەیەک بدەرەوە، وێنەی پرینتەر و وێنەی چاپی تاقیکردنەوە بار بکە، و ژمارەی زنجیرەیی بنووسە. تەنی تاقیکردنەوە لەگەڵ داواکارییەکەدا دەنێردرێت.'],
  pass: ['سليم', 'Pass', 'سەرکەوتوو'],
  fail: ['فيه عيب', 'Fail', 'کەموکوڕی هەیە'],
  serial: ['الرقم التسلسلي', 'Serial number', 'ژمارەی زنجیرەیی'],
  notes: ['ملاحظات', 'Notes', 'تێبینییەکان'],
  defects: ['العيوب التي وُجدت', 'Defects found', 'ئەو کەموکوڕییانەی دۆزرانەوە'],
  testObject: ['وُضع مجسّم الاختبار في صندوق الطلب', 'The test object is in the order’s box', 'تەنی تاقیکردنەوە خرایە ناو سندووقی داواکارییەکە'],
  photosPrinter: ['صور الطابعة', 'Printer photos', 'وێنەکانی پرینتەر'],
  photoTest: ['صورة طباعة الاختبار', 'Test print photo', 'وێنەی چاپی تاقیکردنەوە'],
  video: ['فيديو (اختياري)', 'Video (optional)', 'ڤیدیۆ (ئارەزوومەندانە)'],
  photosDefect: ['صور العيب', 'Defect photos', 'وێنەکانی کەموکوڕی'],
  upload: ['ارفع', 'Upload', 'بارکردن'],
  uploading: ['جارٍ الرفع…', 'Uploading…', 'بار دەکرێت…'],
  submitPass: ['إرسال التقرير', 'Submit the report', 'ناردنی ڕاپۆرت'],
  attempt: ['المحاولة {n}', 'Attempt {n}', 'هەوڵی {n}'],
  serialMatch: ['يطابق طابعة هذا الطلب', 'matches this order’s printer', 'لەگەڵ پرینتەری ئەم داواکارییە دەگونجێت'],
  serialUnknown: ['غير مسجّل بعد', 'not registered yet', 'هێشتا تۆمار نەکراوە'],
  override: ['أطلق الطابعة رغم الفحص', 'Release despite the inspection', 'پرینتەرەکە ئازاد بکە سەرەڕای پشکنینەکە'],
  overrideReason: ['سبب الإطلاق (يُحفظ في السجل)', 'Why it is released (kept in the log)', 'هۆکاری ئازادکردن (لە تۆمارەکەدا دەمێنێتەوە)'],
  failedHold: ['الفحص غير ناجح: الطلب لا يُسلَّم للمندوب حتى فحص ناجح أو قرار المالك.', 'The inspection failed: the order is not handed to the courier until a passing inspection or the owner’s decision.', 'پشکنینەکە سەرنەکەوت: داواکارییەکە نادرێتە گەیاندنکار تا پشکنینێکی سەرکەوتوو یان بڕیاری خاوەن.'],
  // the commissions page
  pageTitle: ['عمولات الموظفين', 'Employee commissions', 'کۆمیسیۆنی کارمەندان'],
  pageHint: ['العمولة تُستحق فقط بعد إكمال المهمة وموافقة المالك وتحصيل مال الطلب. لا دفع تلقائي أبدًا.', 'A commission is owed only once the task is completed, the owner approved it and the order’s money is collected. Nothing is ever paid automatically.', 'کۆمیسیۆن تەنها دوای تەواوبوونی ئەرک و پەسەندکردنی خاوەن و وەرگرتنی پارەی داواکاری شایستە دەبێت. هەرگیز هیچ شتێک بە خۆکار نادرێت.'],
  approvals: ['بانتظار موافقتك', 'Waiting for your approval', 'چاوەڕێی پەسەندکردنی تۆ'],
  approveSel: ['وافق على المحدد', 'Approve the selected', 'پەسەندکردنی دیاریکراوەکان'],
  rejectSel: ['ارفض المحدد', 'Reject the selected', 'ڕەتکردنەوەی دیاریکراوەکان'],
  rejectNote: ['سبب الرفض', 'Why it is rejected', 'هۆکاری ڕەتکردنەوە'],
  noApprovals: ['لا مهام بانتظار الموافقة.', 'No tasks waiting for approval.', 'هیچ ئەرکێک چاوەڕێی پەسەندکردن نییە.'],
  needsAssignee: ['أسند المهمة لموظف أولًا', 'Assign an employee first', 'سەرەتا بە کارمەندێک بیدە'],
  employees: ['الموظفون', 'Employees', 'کارمەندان'],
  earned: ['المستحق', 'Earned', 'شایستە'],
  payable: ['مستحق الدفع الآن', 'Payable now', 'شایستەی پارەدان ئێستا'],
  pending: ['قيد الانتظار', 'Pending', 'چاوەڕوان'],
  paid: ['المدفوع', 'Paid', 'دراوە'],
  reversed: ['المعكوس', 'Reversed', 'هەڵوەشاوە'],
  debt: ['دين على الموظف', 'Owed by the employee', 'قەرزی سەر کارمەند'],
  tasksDone: ['مهام مكتملة: {n}', 'Completed tasks: {n}', 'ئەرکە تەواوبووەکان: {n}'],
  pay: ['دفع', 'Pay', 'پارەدان'],
  payTitle: ['دفع عمولات {name}', 'Pay {name}’s commissions', 'پارەدانی کۆمیسیۆنەکانی {name}'],
  amount: ['المبلغ', 'Amount', 'بڕ'],
  method: ['طريقة الدفع', 'Method', 'شێوازی پارەدان'],
  m_cash: ['نقدًا', 'Cash', 'کاش'],
  m_bank: ['تحويل مصرفي', 'Bank transfer', 'گواستنەوەی بانکی'],
  m_wallet: ['محفظة Levonis', 'Levonis wallet', 'جزدانی Levonis'],
  m_zaincash: ['زين كاش', 'ZainCash', 'زەین کاش'],
  m_other: ['أخرى', 'Other', 'هی تر'],
  reference: ['المرجع', 'Reference', 'سەرچاوە'],
  day: ['اليوم', 'Day', 'ڕۆژ'],
  statementXlsx: ['الكشف Excel', 'Statement (Excel)', 'کەشف (Excel)'],
  statementPrint: ['الكشف PDF / طباعة', 'Statement (PDF / print)', 'کەشف (PDF / چاپ)'],
  history: ['السجل', 'History', 'مێژوو'],
  colOrder: ['الطلب', 'Order', 'داواکاری'],
  colService: ['الخدمة', 'Service', 'خزمەتگوزاری'],
  colEmployee: ['الموظف', 'Employee', 'کارمەند'],
  colShare: ['الحصة', 'Share', 'بەش'],
  colAmount: ['العمولة', 'Commission', 'کۆمیسیۆن'],
  colStatus: ['الحالة', 'Status', 'دۆخ'],
  none: ['لا عمولات بعد.', 'No commissions yet.', 'هێشتا هیچ کۆمیسیۆنێک نییە.'],
  allStatuses: ['كل الحالات', 'All statuses', 'هەموو دۆخەکان'],
  allEmployees: ['كل الموظفين', 'All employees', 'هەموو کارمەندان'],
  done: ['تم', 'Done', 'تەواو'],
  // «أرباحي»
  mine: ['عمولاتي على الخدمات', 'My service commissions', 'کۆمیسیۆنەکانم لەسەر خزمەتگوزارییەکان'],
  mineHint: ['عمولتك من الفحص والتغليف وغيرهما: تُستحق بعد إكمال المهمة وموافقة الإدارة وتحصيل مال الطلب.', 'Your commission on inspections, packaging and the like: owed once the task is completed, approved and the order’s money collected.', 'کۆمیسیۆنەکەت لە پشکنین و پێچانەوە و هاوشێوەکانیان: دوای تەواوبوونی ئەرک و پەسەندکردن و وەرگرتنی پارەی داواکاری شایستە دەبێت.'],
  // the customer's report
  reportTitle: ['تقرير الفحص قبل الشحن', 'Pre-shipping inspection report', 'ڕاپۆرتی پشکنینی پێش ناردن'],
  reportHint: ['فحصت Levonis طابعتك واختبرتها قبل إرسالها.', 'Levonis inspected and tested your printer before dispatch.', 'Levonis پرینتەرەکەتی پشکنی و تاقیکردەوە پێش ناردنی.'],
  testIncluded: ['مجسّم الاختبار المطبوع على طابعتك موجود في شحنتك.', 'The test object printed on your printer is included in your shipment.', 'ئەو تەنەی تاقیکردنەوە کە لەسەر پرینتەرەکەت چاپکرا لە بارەکەتدایە.'],
  inspectedOn: ['فُحصت في {d}', 'Inspected on {d}', 'لە {d} پشکنرا'],
} as const satisfies Record<string, Tri>;
export type CmKey = keyof typeof CM;

type Loc = (ar: string, en: string, ckb?: string) => string;
export function cm(loc: Loc, key: CmKey, vars: Record<string, string | number> = {}): string {
  const [ar, en, ckb] = CM[key];
  return loc(ar, en, ckb).replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? `{${k}}`));
}
export const statusWord = (loc: Loc, status: string) => (`st_${status}` in CM ? cm(loc, `st_${status}` as CmKey) : status);
export const serviceWord = (loc: Loc, service: string) => (`svc_${service}` in CM ? cm(loc, `svc_${service}` as CmKey) : service);
export const workWord = (loc: Loc, ws: string) => (`ws_${ws}` in CM ? cm(loc, `ws_${ws}` as CmKey) : ws);
export const itemWord = (loc: Loc, key: string) => {
  const t = INSPECTION_ITEM_WORDS[key as InspectionItem];
  return t ? loc(t[0], t[1], t[2]) : key;
};
/** A status's tone in the shared badges: money owed, money moved, waiting, reversed. */
export const statusTone = (status: string): 'positive' | 'warning' | 'neutral' | 'danger' =>
  status === 'paid' || status === 'payable' || status === 'partially_paid' ? 'positive' : status === 'reversed' ? 'danger' : status === 'pending_approval' ? 'warning' : 'neutral';
