/**
 * «المال والأرباح» → المحاسبة — THE WORDS OF THE BOOKS' OWN CHECKS (the owner's brief, 2026-11-12, part 4: «automated
 * consistency checks»; worker/lib/financeChecks.ts). One table in Arabic, English and Sorani: a key missing a language does
 * not compile, and tests/accountingChecksPage.test.ts holds the Sorani rules of DECISIONS row 183 — the Sorani slot is
 * neither the Arabic nor the English pasted across, has a Sorani letter and no Arabic-only one, and its placeholders agree.
 * Each check has its name and one sentence: what it found and what to do about it. Never an amount here: the page shows
 * the server's money beside the words. Placeholders are {name}; numbers stay Latin, as on every money screen.
 */
import type { FinanceCheckKey } from './types';

type Tri = readonly [ar: string, en: string, ckb: string];
type Loc = (ar: string, en: string, ckb?: string) => string;

export const AS = {
  title: ['فحص الدفاتر', 'Books check', 'پشکنینی دەفتەرەکان'],
  sub: ['يُعاد كل صباح تلقائيًا، وتُبلَّغ مجموعة الإدارة بما يجده دون مبالغ.', 'It runs again every morning, and the admin group is told what it finds, without amounts.', 'هەموو بەیانییەک خۆکارانە دووبارە دەبێتەوە، و گرووپی بەڕێوەبردن بێ بڕی پارە ئاگادار دەکرێتەوە لەوەی دەیدۆزێتەوە.'],
  clear: ['لا شيء يحتاج مراجعة: القيود متوازنة، ولا خطأ ترحيل، ولا تحصيل زائد.', 'Nothing needs a look: the journal balances, no posting failed and nothing was over-collected.', 'هیچ شتێک پێویستی بە پێداچوونەوە نییە: تۆمارەکان هاوسەنگن، هیچ تۆمارکردنێک شکستی نەهێناوە و هیچ پارەیەک زیادە وەرنەگیراوە.'],
  checked: ['فُحص {time}', 'Checked {time}', 'پشکنرا {time}'],
  again: ['افحص الآن', 'Check now', 'ئێستا بپشکنە'],
  failed: ['تعذّر الفحص. أعد المحاولة.', 'The check could not run. Try again.', 'پشکنین نەکرا. دووبارە هەوڵ بدەرەوە.'],
  fault: ['خلل', 'Fault', 'هەڵە'],
  look: ['للمراجعة', 'To review', 'بۆ پێداچوونەوە'],
  more: ['و{n} غيرها', 'and {n} more', 'و {n} دانەی تر'],
  count: ['{n}', '{n}', '{n}'],

  journal_unbalanced: ['قيود مدينها لا يساوي دائنها', 'Journal entries whose debits differ from their credits', 'تۆمارەکانی ڕۆژنامە کە قەرزار و بەستانکارییان یەکسان نییە'],
  journal_unbalancedNote: ['لا يحدث إلا بتعديل يدوي على قاعدة البيانات؛ راجع القيد وصحّحه بقيد عكسي.', 'Only a hand edit to the database makes one; review the entry and correct it with a reversal.', 'تەنها بە دەستکاریی دەستیی بنکەی زانیاری ڕوودەدات؛ تۆمارەکە بپشکنە و بە تۆمارێکی پێچەوانە ڕاستی بکەرەوە.'],
  posting_errors: ['أخطاء ترحيل تنتظر الإعادة', 'Postings that failed and wait to be retried', 'تۆمارکردنی شکستخواردوو کە چاوەڕێی دووبارەکردنەوەن'],
  posting_errorsNote: ['تمنع إغلاق شهرها؛ أعِدها من «دفتر القيود وميزان المراجعة» أدناه.', 'They keep their month from closing; retry them from «Journal and trial balance» below.', 'ڕێگری لە داخستنی مانگەکەیان دەکەن؛ لە «دەفتەری تۆمارەکان و هاوسەنگیی پێداچوونەوە» لە خوارەوە دووبارەیان بکەرەوە.'],
  collections_over_due: ['تحصيل أكثر من المستحق', 'More cash recorded than was due', 'پارەی وەرگیراو زیاترە لە شایستە'],
  collections_over_dueNote: ['سُجّل على الطلب أكثر مما يستحق عند التسليم أو من Gini؛ راجع تحصيلاته.', 'The order has more recorded than was due on delivery or from Gini; review its collections.', 'لەسەر داواکارییەکە زیاتر لەوەی لە کاتی گەیاندن یان لە Gini شایستە بوو تۆمارکراوە؛ وەرگرتنەکانی بپشکنە.'],
  undated_delivered: ['طلبات مسلَّمة بلا تاريخ تسليم صالح', 'Delivered orders with no valid delivery date', 'داواکاریی گەیەنراو بێ ڕێکەوتی گەیاندنی دروست'],
  undated_deliveredNote: ['لا تدخل أي فترة ولا أي رقم حتى يُصحَّح تاريخ تسليمها.', 'They count in no period and no figure until their delivery date is corrected.', 'تا ڕێکەوتی گەیاندنیان ڕاست نەکرێتەوە لە هیچ ماوە و هیچ ژمارەیەکدا ناژمێردرێن.'],
  staff_payment_overallocated: ['دفعات موظفين وُزّع منها أكثر من مبلغها', 'Staff payments shared out beyond their amount', 'پارەدانی کارمەندان کە زیاتر لە بڕەکەیان دابەشکراوە'],
  staff_payment_overallocatedNote: ['ما خُصّص من الدفعة على الأجور أكبر من الدفعة نفسها.', 'What the payment was set against in wages adds up to more than the payment.', 'ئەوەی لە پارەدانەکە بۆ کرێ تەرخانکراوە زیاترە لە خودی پارەدانەکە.'],
  delivered_without_sale: ['طلبات مسلَّمة لم يصل بيعها إلى القيود', 'Delivered orders whose sale never reached the journal', 'داواکاریی گەیەنراو کە فرۆشتنەکەی نەگەیشتووەتە تۆمارەکان'],
  delivered_without_saleNote: ['منذ أول بيع في القيود؛ افتح الطلب وأعد حسابه.', 'Since the journal’s first sale; open the order and recompute it.', 'لە یەکەم فرۆشتنی ناو تۆمارەکانەوە؛ داواکارییەکە بکەرەوە و دووبارە بیژمێرەوە.'],
  cancelled_after_delivery_in_journal: ['طلبات أُلغيت بعد التسليم وما زال بيعها في القيود', 'Orders cancelled after delivery whose sale is still in the journal', 'داواکاریی هەڵوەشێنراو دوای گەیاندن کە فرۆشتنەکەی هێشتا لە تۆمارەکاندایە'],
  cancelled_after_delivery_in_journalNote: ['خرجت من كل الشاشات، ويبقى بيعها في دفتر القيود حتى يُعكس كالمرتجع.', 'They are out of every screen; their sale stays in the journal until it is reversed like a return.', 'لە هەموو پەڕەکان دەرچوون؛ فرۆشتنەکەیان لە دەفتەری تۆمارەکان دەمێنێتەوە تا وەک گەڕاندنەوە پێچەوانە دەکرێتەوە.'],
  walk_backs: ['طلبات أُرجعت من «تم التوصيل» ولم تُلغَ', 'Orders moved back from «delivered» and not cancelled', 'داواکاری کە لە «گەیەنرا» گەڕێنرانەوە و هەڵنەوەشێنرانەوە'],
  walk_backsNote: ['خرجت من أرقام الفترة؛ سلّمها من جديد أو ألغها.', 'They left the period’s figures; deliver them again or cancel them.', 'لە ژمارەکانی ماوەکە دەرچوون؛ دووبارە بیانگەیەنە یان هەڵیانبوەشێنەوە.'],
  cash_on_cancelled: ['طلبات ملغاة عليها تحصيل مسجَّل', 'Cancelled orders with cash recorded on them', 'داواکاریی هەڵوەشێنراو کە پارەی وەرگیراوی لەسەر تۆمارکراوە'],
  cash_on_cancelledNote: ['المال المحصَّل عليها يُردّ للزبون أو يُعاد تصنيفه.', 'The cash collected on them is to be paid back or reclassified.', 'ئەو پارەیەی لەسەریان وەرگیراوە بۆ کڕیار دەگەڕێندرێتەوە یان پۆلێنەکەی دەگۆڕدرێت.'],
  pending_cost_months: ['أشهر لا تُغلق لأن تكاليف فيها معلّقة', 'Months that cannot close while costs wait', 'ئەو مانگانەی داناخرێن چونکە تێچووی هەڵپەسێردراویان تێدایە'],
  pending_cost_monthsNote: ['أكمل التكاليف الناقصة لتلك الأشهر من «التكاليف الناقصة».', 'Complete those months’ missing costs from «Missing costs».', 'تێچووە کەمەکانی ئەو مانگانە لە «تێچووە کەمەکان» تەواو بکە.'],
  expenses_counting_nowhere: ['مصاريف مربوطة بطلبات لا يُحتسب فيها شيء', 'Expenses linked to orders that never count them', 'خەرجی بەستراو بە داواکارییەک کە هەرگیز نایژمێرێت'],
  expenses_counting_nowhereNote: ['مربوطة بطلب ملغى أو طلب متجر أو طلب بلا تاريخ تسليم؛ اربطها بمركز تكلفة أو اجعلها مصروفًا عامًا.', 'Linked to a cancelled order, a store’s order or one with no delivery date; link it to a cost centre or make it a general expense.', 'بەستراوە بە داواکارییەکی هەڵوەشێنراو یان هی فرۆشگایەک یان بێ ڕێکەوتی گەیاندن؛ بە ناوەندی تێچوو بیبەستەرەوە یان بیکە بە خەرجیی گشتی.'],
  courier_money_overdue: ['نقد لدى شركة التوصيل منذ أكثر من 14 يومًا', 'Cash with the courier for over 14 days', 'پارە لای کۆمپانیای گەیاندن زیاتر لە 14 ڕۆژە'],
  courier_money_overdueNote: ['طرود سُلّمت ولم يدفع نقدَها أي تحويل؛ سجّل تحويل الزعيم من «أموال لدى شركة التوصيل» أو طالِب به.', 'Parcels delivered whose cash no transfer has paid yet; record Al-Zaeem’s transfer under «Money with the courier», or ask for it.', 'پاکەتی گەیەنراو کە هێشتا هیچ گواستنەوەیەک پارەکەی نەداوە؛ گواستنەوەکە لە «پارە لای کۆمپانیای گەیاندن» تۆمار بکە، یان داوای بکە.'],
  courier_transfers_unchecked: ['تحويلات من شركة التوصيل لم تُطابَق منذ أكثر من 7 أيام', 'Courier transfers not checked for over 7 days', 'گواستنەوەی کۆمپانیای گەیاندن کە زیاتر لە 7 ڕۆژە بەراورد نەکراون'],
  promotion_linked_to_order: ['مصاريف ترويج شهري مربوطة بطلب تُحسب مرتين', 'Monthly promotion expenses linked to an order, counted twice', 'خەرجیی بانگەشەی مانگانە کە بە داواکارییەکەوە بەستراون و دوو جار دەژمێردرێن'],
  promotion_linked_to_orderNote: ['رُبطت قبل منع الربط: تُحسب في ترويج الشهر وفي تكاليف الطلب معًا، وتنقص حصص موظفيه ومستثمريه. قرّر فك ربط كل واحدة.', 'Linked before such links were refused: each counts in the month’s promotion and again in the order’s costs, and cuts its staff and investor shares. Decide on unlinking each one.', 'پێش ڕێگرتن لە بەستنەوە بەستراون: هەریەکەیان لە بانگەشەی مانگەکە و دیسان لە تێچووی داواکارییەکەدا دەژمێردرێت و پشکی کارمەند و وەبەرهێنەرەکانی کەم دەکاتەوە. بڕیار بدە لەسەر لابردنی بەستنەوەی هەریەکەیان.'],
  manual_system_category_expenses: ['مصاريف مُدخلة يدويًا في فئة يكتبها النظام وحده', 'Hand-entered expenses in a category only the system writes', 'خەرجیی دەستی لە پۆلێکدا کە تەنها سیستەم دەینووسێت'],
  manual_system_category_expensesNote: ['ترويج الشهر وعمولات الخدمات والمطالبات والأجور تُكتب من صفحاتها؛ انقل كل واحدة إلى فئة عادية أو ألغها وأدخلها من صفحتها.', 'The monthly promotion, service commissions, claims and wages are written from their own pages; move each to an ordinary category, or void it and enter it from its page.', 'بانگەشەی مانگانە و کۆمیسیۆنی خزمەتگوزاری و داواکارییەکان و کرێ لە پەڕەی خۆیانەوە دەنووسرێن؛ هەریەکەیان بگوازەرەوە بۆ پۆلێکی ئاسایی، یان هەڵیبوەشێنەوە و لە پەڕەکەی خۆیەوە تۆماری بکە.'],
  courier_transfers_uncheckedNote: ['طابِق كل تحويل مع كشف الزعيم، ثم اضغط «تمت المطابقة» في «أموال لدى شركة التوصيل».', 'Check each transfer against Al-Zaeem’s statement, then press «Mark checked» under «Money with the courier».', 'هەر گواستنەوەیەک لەگەڵ کەشفی کۆمپانیاکە بەراورد بکە، پاشان لە «پارە لای کۆمپانیای گەیاندن» «بەراوردکرا» دابگرە.'],

  // Money-fix F4 (DECISIONS row 401): the people ledgers against the journal, money waiting unrecorded, 2990, ended orders.
  staff_ledger_vs_journal: ['موظفون لا يطابق حسابهم في القيود كشف أجورهم', 'Staff whose journal balance differs from their wage ledger', 'کارمەندانێک کە باڵانسیان لە تۆمارەکاندا لەگەڵ لیستی کرێیان یەک ناگرێتەوە'],
  staff_ledger_vs_journalNote: ['لكل موظف: رصيد 2100 ناقص السلف (1400) مقابل أجوره الفعلية ناقص ما دُفع له. «unattributed» سطر على 2100 أو 1400 لا يفسّره أي مستند، كقيد يدوي؛ اعكسه بقيد عكسي.', 'Per person: 2100 less advances (1400) against effective wages less what was paid. «unattributed» is a 2100 or 1400 line no document explains, such as a hand entry; reverse it.', 'بۆ هەر کەسێک: 2100 کەمکراوە لە پێشەکییەکان (1400) بەراورد بە کرێی ڕاستەقینە کەمکراوە لەوەی دراوە. «unattributed» هێڵێکی 2100 یان 1400ـە کە هیچ بەڵگەیەک ڕوونی ناکاتەوە، وەک تۆمارێکی دەستی؛ پێچەوانەی بکەرەوە.'],
  investor_profit_vs_journal: ['ربح المستثمرين في القيود (2450) لا يطابق ما يستحقونه', 'Investor profit in the journal (2450) differs from what is owed', 'قازانجی وەبەرهێنەران لە تۆمارەکاندا (2450) لەگەڵ شایستەکەیان یەک ناگرێتەوە'],
  investor_profit_vs_journalNote: ['لكل اتفاق: قيود ربحه ناقص ما سُحب منه، مقابل الربح المستحق ناقص المدفوع. «unattributed» سطر على 2450 لا يفسّره أي مستند.', 'Per agreement: its profit postings less its payouts, against profit accrued less paid. «unattributed» is a 2450 line no document explains.', 'بۆ هەر ڕێککەوتنێک: تۆماری قازانجەکەی کەمکراوە لە پارە دراوەکان، بەراورد بە قازانجی شایستە کەمکراوە لە دراو. «unattributed» هێڵێکی 2450ـە کە هیچ بەڵگەیەک ڕوونی ناکاتەوە.'],
  investor_capital_vs_journal: ['رأس مال المستثمرين في القيود (3100) لا يطابق ما يستحقونه', 'Investor capital in the journal (3100) differs from what is owed', 'سەرمایەی وەبەرهێنەران لە تۆمارەکاندا (3100) لەگەڵ شایستەکەیان یەک ناگرێتەوە'],
  investor_capital_vs_journalNote: ['المموَّل في الاتفاقات وفائض الدفعات المردود ناقص الخسائر المسجَّلة وما سُحب من رأس المال. راجع القيود اليدوية على 3100.', 'Funded into agreements plus purchase surplus given back, less booked capital losses and capital paid out. Review hand entries on 3100.', 'ئەوەی لە ڕێککەوتنەکاندا دارایی کراوە و زیادەی کڕینەکان کە گەڕێنراوەتەوە، کەمکراوە لە زیانە تۆمارکراوەکان و سەرمایەی دراو. تۆمارە دەستییەکانی سەر 3100 بپشکنە.'],
  withdrawal_payments_mismatch: ['طلبات سحب لا تتطابق مخصصاتها ودفعاتها', 'Withdrawals whose allocations and payments disagree', 'داواکاریی ڕاکێشان کە تەرخانکردن و پارەدانەکانیان یەک ناگرنەوە'],
  withdrawal_payments_mismatchNote: ['مجموع المخصصات يساوي المبلغ، والمدفوع بحسبها وبحسب الدفعات وبحسب الطلب نفسه واحد، وسطور كل دفعة تساويها. افتح الطلب وراجع دفعاته.', 'Allocations add up to the amount; what they, the payments and the withdrawal say was paid agree; each payment’s lines add up to it. Open the withdrawal and review its payments.', 'کۆی تەرخانکردنەکان یەکسانە بە بڕەکە؛ ئەوەی ئەوان و پارەدانەکان و خودی داواکارییەکە دەڵێن دراوە یەک دەگرنەوە؛ هێڵەکانی هەر پارەدانێک یەکسانن پێی. داواکارییەکە بکەرەوە و پارەدانەکانی بپشکنە.'],
  pickup_cash_unrecorded: ['نقد استلام من المخزن لم يُسجَّل منذ أكثر من 3 أيام', 'Store pickup cash not recorded for over 3 days', 'پارەی وەرگرتن لە کۆگا کە زیاتر لە 3 ڕۆژە تۆمار نەکراوە'],
  pickup_cash_unrecordedNote: ['سجّل ما قبضه المخزن من «التحصيل»، أو تأكد أن الزبون دفع.', 'Record what the store took under «Collections», or check that the customer paid.', 'ئەوەی کۆگاکە وەریگرتووە لە «وەرگرتنەکان» تۆمار بکە، یان دڵنیابە کە کڕیار پارەی داوە.'],
  personal_cash_unrecorded: ['نقد توصيل شخصي لم يُسجَّل منذ أكثر من 7 أيام', 'Personal delivery cash not recorded for over 7 days', 'پارەی گەیاندنی کەسی کە زیاتر لە 7 ڕۆژە تۆمار نەکراوە'],
  personal_cash_unrecordedNote: ['سجّل ما سلّمه من وصّل الطلب من «التحصيل».', 'Record what the person who delivered handed in, under «Collections».', 'ئەوەی گەیێنەرەکە ڕادەستی کردووە لە «وەرگرتنەکان» تۆمار بکە.'],
  vip_cash_unrecorded: ['نقد توصيل VIP لم يُسجَّل منذ أكثر من 7 أيام', 'VIP delivery cash not recorded for over 7 days', 'پارەی گەیاندنی VIP کە زیاتر لە 7 ڕۆژە تۆمار نەکراوە'],
  vip_cash_unrecordedNote: ['طرود VIP ليست في «أموال لدى شركة التوصيل» بعد؛ سجّل نقدها من «التحصيل».', 'VIP parcels are not under «Money with the courier» yet; record their cash under «Collections».', 'پاکەتەکانی VIP هێشتا لە «پارە لای کۆمپانیای گەیاندن» نین؛ پارەکەیان لە «وەرگرتنەکان» تۆمار بکە.'],
  gini_bank_unrecorded: ['تحويلات Gini لم تُسجَّل في البنك منذ أكثر من 14 يومًا', 'Gini transfers not recorded at the bank for over 14 days', 'گواستنەوەکانی Gini کە زیاتر لە 14 ڕۆژە لە بانک تۆمار نەکراون'],
  gini_bank_unrecordedNote: ['ما دفعته Gini ناقص مردوداتها ولم يُسجَّل تحصيلًا من البنك؛ طابِق كشف البنك وسجّله.', 'What Gini paid less its refunds, with no bank collection recorded; check the bank statement and record it.', 'ئەوەی Gini دای کەمکراوە لە گەڕاندنەوەکان و هیچ وەرگرتنێکی بانکی بۆ تۆمار نەکراوە؛ لەگەڵ کەشفی بانک بەراوردی بکە و تۆماری بکە.'],
  settlement_2990_unexplained: ['قيود على حساب التسويات 2990 بلا سبب معروف', 'Entries on settlement account 2990 with no known reason', 'تۆمارەکانی سەر هەژماری ڕێکخستنەکان 2990 بێ هۆکاری زانراو'],
  settlement_2990_unexplainedNote: ['كل سطر على 2990 هو الطرف الآخر لتصحيح على طلب؛ هذا لا يقابله تصحيح، كقيد يدوي. راجعه.', 'Every 2990 line is the other side of an order correction; this one matches none, like a hand entry. Review it.', 'هەموو هێڵێکی 2990 لایەنی بەرامبەری ڕاستکردنەوەیەکی داواکارییە؛ ئەمە بەرامبەری هیچ ڕاستکردنەوەیەک نییە، وەک تۆمارێکی دەستی. بیپشکنە.'],
  costs_on_ended_orders: ['تكاليف باقية على طلبات أُلغيت بعد التسليم', 'Costs left on orders cancelled after delivery', 'تێچووی ماوە لەسەر داواکاریی هەڵوەشێنراو دوای گەیاندن'],
  costs_on_ended_ordersNote: ['لا تدخل أي فترة (الصف 318): أجور ومواد ورسوم بقيت عليها. للعلم، أو اعكس ما لا يجب أن يبقى.', 'They count in no period (row 318): wages, materials and fees left on them. For your information, or reverse what should not stay.', 'لە هیچ ماوەیەکدا ناژمێردرێن (ڕیزی 318): کرێ و کەرەستە و تێچووی گەیاندن کە لەسەریان ماوە. بۆ زانیاری، یان ئەوەی نابێت بمێنێتەوە پێچەوانەی بکەرەوە.'],
  nightly_recompute_mismatch: ['طلبات لا يطابق رقمها المعروض إعادة الحساب الليلية', 'Orders whose shown figure differs from the nightly recompute', 'داواکارییەک کە ژمارە پیشاندراوەکەی لەگەڵ دووبارە ژماردنی شەوانە یەک ناگرێتەوە'],
  nightly_recompute_mismatchNote: ['رقم مخزَّن لم يعد يطابق بياناته الخام؛ الفروق في «إعادة الحساب الليلية» أدناه. افتح الطلب وأعد حسابه.', 'A stored figure no longer matches its raw rows; the differences are under «Nightly recompute» below. Open the order and recompute it.', 'ژمارەیەکی پاشەکەوتکراو ئیتر لەگەڵ داتا خاوەکانی یەک ناگرێتەوە؛ جیاوازییەکان لە «دووبارە ژماردنی شەوانە» لە خوارەوەن. داواکارییەکە بکەرەوە و دووبارە بیژمێرەوە.'],
  unrecorded_cash_opening: ['نقد وتحويلات Gini قديمة لم تُسجَّل — للمراجعة', 'Older cash and Gini money never recorded — to review', 'پارە و گواستنەوەی Giniی کۆن کە تۆمار نەکراون — بۆ پێداچوونەوە'],
  unrecorded_cash_openingNote: ['طلبات سُلِّمت قبل بدء هذه الفحوص (14 كانون الأول 2026) أو في شهر مغلق، وما زال نقدها أو تحويل Gini لها غير مسجَّل. راجعها مرة واحدة؛ لا تدخل في رسالة الصباح.', 'Orders delivered before these checks began (14 December 2026) or in a closed month whose cash or Gini transfer is still not recorded. Review them once; they are not in the morning message.', 'ئەو داواکارییانەی پێش دەستپێکردنی ئەم پشکنینانە (14ی کانوونی یەکەمی 2026) یان لە مانگێکی داخراودا گەیەنراون و هێشتا پارەکەیان یان گواستنەوەی Ginیان تۆمار نەکراوە. یەک جار پێیاندا بچۆرەوە؛ لە نامەی بەیانیدا نین.'],

  // The nightly recompute (worker/lib/financeRecompute.ts) and the statement of 2990, under the checks.
  nightTitle: ['إعادة الحساب الليلية', 'Nightly recompute', 'دووبارە ژماردنی شەوانە'],
  nightSub: ['كل ليلة من الثالثة بتوقيت بغداد يُعاد حساب كل طلب له تسليم من بياناته الخام ويُقارن بما تعرضه الشاشات، دون أن يتغير أي رقم.', 'Every night from 03:00 Baghdad every order with a delivery is recomputed from its raw rows and compared with what the screens show; no figure changes.', 'هەموو شەوێک لە کاتژمێر 03:00ی بەغداوە هەموو داواکارییەکی گەیەنراو لە داتا خاوەکانییەوە دووبارە دەژمێردرێتەوە و لەگەڵ ئەوەی پەڕەکان پیشانی دەدەن بەراورد دەکرێت؛ هیچ ژمارەیەک ناگۆڕێت.'],
  nightNever: ['لم تكتمل أي ليلة بعد.', 'No night has finished yet.', 'هێشتا هیچ شەوێک تەواو نەبووە.'],
  nightRunning: ['الليلة الجارية: {n} طلبًا حتى الآن.', 'Tonight’s run: {n} orders so far.', 'شەوی ئێستا: تا ئێستا {n} داواکاری.'],
  nightDone: ['آخر ليلة ({day}): {n} طلبًا، {d} فرقًا.', 'Last night ({day}): {n} orders, {d} differences.', 'دوایین شەو ({day}): {n} داواکاری، {d} جیاوازی.'],
  nightClean: ['كل الأرقام تطابق إعادة الحساب.', 'Every figure matches the recompute.', 'هەموو ژمارەکان لەگەڵ دووبارە ژماردنەکە یەک دەگرنەوە.'],
  nightUnchecked: ['{n} طلبًا لم تُفحص وتحتاج مراجعة.', '{n} orders could not be checked and need a review.', '{n} داواکاری نەپشکنران و پێویستیان بە پێداچوونەوە هەیە.'],
  nightKnown: ['معروف، يُصلَح في {stage}', 'Known, fixed in {stage}', 'زانراوە، لە {stage} چاک دەکرێت'],
  colOrder: ['الطلب', 'Order', 'داواکاری'],
  colFigure: ['الرقم', 'Figure', 'ژمارە'],
  colShown: ['المعروض', 'Shown', 'پیشاندراو'],
  colRecomputed: ['بإعادة الحساب', 'Recomputed', 'دووبارە ژمێردراو'],
  figOwner: ['صافي المالك', 'Owner net', 'پوختەی خاوەن'],
  figWage: ['أجر', 'Wage', 'کرێ'],
  figWageNew: ['أجر غير مسجَّل', 'Wage not recorded', 'کرێی تۆمارنەکراو'],
  figInvestorProfit: ['ربح المستثمر', 'Investor profit', 'قازانجی وەبەرهێنەر'],
  figInvestorCapital: ['رأس مال المستثمر', 'Investor capital', 'سەرمایەی وەبەرهێنەر'],
  figInvestorLoss: ['خسارة المستثمر', 'Investor loss', 'زیانی وەبەرهێنەر'],
  figUnchecked: ['لم يُفحص', 'Not checked', 'نەپشکنرا'],
  s2990Title: ['حساب التسويات 2990 حسب السبب', 'Settlement account 2990 by reason', 'هەژماری ڕێکخستنەکان 2990 بەپێی هۆکار'],
  s2990Sub: ['الطرف الآخر لكل تصحيح مالي على طلب. الرصيد دائن ناقص مدين.', 'The other side of every money correction on an order. Balance is credit less debit.', 'لایەنی بەرامبەری هەموو ڕاستکردنەوەیەکی دارایی لەسەر داواکارییەک. باڵانس بەستانکارە کەمکراوە لە قەرزار.'],
  colReason: ['السبب', 'Reason', 'هۆکار'],
  colOrders: ['الطلبات', 'Orders', 'داواکارییەکان'],
  colSince: ['منذ', 'Since', 'لە'],
  colBalance: ['الرصيد', 'Balance', 'باڵانس'],
  total: ['المجموع', 'Total', 'کۆی گشتی'],
  cls_price: ['تصحيح السعر', 'Price correction', 'ڕاستکردنەوەی نرخ'],
  cls_goods_cost: ['كلفة بضاعة محفوظة أو مكتوبة', 'Goods cost saved or typed', 'تێچووی کاڵای پاشەکەوتکراو یان نووسراو'],
  cls_delivery_income: ['دخل التوصيل', 'Delivery income', 'داهاتی گەیاندن'],
  cls_fees: ['رسوم التوصيل والدفع', 'Courier and payment fees', 'تێچووی گەیاندن و پارەدان'],
  cls_direct_cost: ['تكلفة مباشرة', 'Direct cost', 'تێچووی ڕاستەوخۆ'],
  cls_correction: ['تصحيح معتمد من مكتب التصحيحات', 'Correction approved on the corrections desk', 'ڕاستکردنەوەی پەسەندکراو لە مێزی ڕاستکردنەوەکان'],
  cls_unexplained: ['بلا سبب معروف', 'No known reason', 'بێ هۆکاری زانراو'],
} as const satisfies Record<string, Tri>;

export type AsKey = keyof typeof AS;

export function acs(loc: Loc, key: AsKey, vars: Record<string, string | number> = {}): string {
  const [ar, en, ckb] = AS[key];
  return loc(ar, en, ckb).replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? `{${k}}`));
}

/** A check's name and its one sentence. */
export const checkWords = (loc: Loc, key: FinanceCheckKey) => ({ title: acs(loc, key), note: acs(loc, `${key}Note` as AsKey) });
