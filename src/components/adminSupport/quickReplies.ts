/**
 * «الردود الجاهزة» — the desk's saved replies (DECISIONS row 390).
 *
 * The same twenty questions arrive every day, and docs/CUSTOMER_REPLY_GUIDE.md
 * already holds the owner's answer to each. This file is that guide's sections
 * 2, 3, 5, 6 and 7 as text a person can put in the box: the shop's tone, the
 * answer on the first line, one fact per line, a blank line before a link.
 *
 * WHAT IS NOT HERE, AND WHY.
 *   • No product price, no stock, no delivery fee: they change, and the guide's
 *     first rule is «لا تخترع سعر ولا توفر ولا موعد». The site is the reference.
 *   • Nothing is sent from here. A reply is put in the box for the person to
 *     read and edit; `[…]` marks what only they can fill in, and the first such
 *     gap is selected when the text lands.
 *   • `note` is for staff only (when the answer stops being true). It is shown
 *     in the picker and never inserted.
 *
 * When the guide changes, change it here too: tests/quickReplies.test.ts reads
 * the phone, the address and the links out of the guide and compares.
 */
import { normalizeSearchText } from '../../lib/localeNumber';

export type ReplyLang = 'ar' | 'en' | 'ckb';
type L3 = Record<ReplyLang, string>;

export interface QuickReply {
  id: string;
  /** What the customer asked, in the staff member's language. */
  title: L3;
  /** What goes in the box, in the CUSTOMER's language. */
  text: L3;
  /** Other words it is found by. */
  words?: string;
  /** Whole phrases strong enough to suggest this answer without a manual search. */
  suggest?: readonly string[];
  /** Staff only: when not to use it. Never inserted. */
  note?: L3;
}

const SITE = 'https://levonis-iq.com';
const PHONE = '07838455220';

export const QUICK_REPLIES: readonly QuickReply[] = [
  {
    id: 'hello',
    suggest: ['السلام عليكم', 'سلام عليكم', 'هلو', 'مرحبا', 'هلا', 'hello', 'hi', 'سڵاو'],
    title: { ar: 'ترحيب', en: 'Greeting', ckb: 'بەخێرهێنان' },
    words: 'السلام هلو مرحبا hello hi سڵاو',
    text: {
      ar: 'وعليكم السلام أهلاً استاذ، تفضل',
      en: 'Hello and welcome. How can I help?',
      ckb: 'سڵاو، بەخێربێیت. فەرموو، چۆن یارمەتیت بدەم؟',
    },
  },
  {
    id: 'late',
    title: { ar: 'اعتذار عن التأخير', en: 'Sorry for the delay', ckb: 'داوای لێبوردن بۆ دواکەوتن' },
    words: 'تأخير delay',
    text: {
      ar: 'نعتذر عن التأخير استاذ، ',
      en: 'Sorry for the delay. ',
      ckb: 'ببوورە بۆ دواکەوتنەکە، ',
    },
  },
  {
    id: 'price',
    suggest: ['السعر', 'سعرها', 'سعره', 'سعر', 'بكم الطابعة', 'بيش الطابعة', 'price', 'نرخی', 'نرخەکەی'],
    title: { ar: 'السعر', en: 'Price', ckb: 'نرخ' },
    words: 'شكد سعرها بيش price cost چەند',
    text: {
      ar: 'تفضل استاذ، السعر مذكور بالموقع:\n\n[رابط المنتج]',
      en: 'The current price is on the product page:\n\n[product link]',
      ckb: 'فەرموو، نرخەکە لە ماڵپەڕەکە نووسراوە:\n\n[بەستەری بەرهەم]',
    },
  },
  {
    id: 'new-or-used',
    title: { ar: 'جديد لو مستعمل؟', en: 'New or used?', ckb: 'نوێیە یان بەکارهاتوو؟' },
    words: 'مسلفن نسخة عالمية اصلي sealed original',
    text: {
      ar: 'جديد استاذ، مسلفن ونسخة عالمية ومن وكيل حصرًا',
      en: 'It is new and sealed, the global version, bought only from an authorised agent.',
      ckb: 'نوێیە و داخراوە، وەشانی جیهانییە و تەنها لە بریکارەوەیە.',
    },
    note: {
      ar: 'للأجهزة الجديدة فقط. المستعمل والمجدد: حالته وضمانه بصفحته.',
      en: 'New devices only. A used or renewed one has its condition and warranty on its page.',
      ckb: 'تەنها بۆ ئامێری نوێ. دۆخ و گەرەنتی ئامێری بەکارهاتوو لە پەڕەی خۆیدایە.',
    },
  },
  {
    id: 'address',
    suggest: [
      'عنوانكم', 'وين العنوان', 'العنوان وين', 'عنوان المخزن', 'عنوان المحل', 'مكانكم', 'وين موقعكم', 'وين محلكم', 'وين المخزن',
      'اللوكيشن', 'لوكيشن', 'لوكيشنكم', 'your address', 'store address', 'your location',
      'where are you located', 'ناونیشانتان', 'شوێنتان', 'ناونیشانی کۆگا',
    ],
    title: { ar: 'عنوان المخزن', en: 'Warehouse address', ckb: 'ناونیشانی کۆگا' },
    words: 'عنوان لوكيشن موقع location address ناونیشان',
    text: {
      ar: `بابل - الحلة - حي الامير\nللوكيشن راسل الإدارة على واتساب ${PHONE}`,
      en: `Babil, Hilla, Hay Al-Amir.\nFor the map location, message us on WhatsApp: ${PHONE}`,
      ckb: `بابل - حیلە - گەڕەکی ئەمیر\nبۆ شوێنەکە لەسەر نەخشە، لە واتسئەپ نامە بنێرە: ${PHONE}`,
    },
  },
  {
    id: 'hours',
    suggest: [
      'دوامكم', 'ودوامكم', 'وقت الدوام', 'اوقات الدوام', 'دوام المخزن', 'مفتوحين', 'لشوكت موجودين',
      'opening hours', 'business hours', 'when are you open', 'کاتی کارتان', 'کەی لەوێن',
    ],
    title: { ar: 'لشوكت موجودين؟', en: 'When are you there?', ckb: 'کەی لەوێن؟' },
    words: 'دوام مفتوحين وقت hours open کات',
    text: {
      ar: 'إحنا موجودين كل الأيام وبأي وقت',
      en: 'We are here every day, at any time.',
      ckb: 'ئێمە هەموو ڕۆژێک و لە هەر کاتێکدا لێرەین.',
    },
  },
  {
    id: 'order-on-site',
    suggest: [
      'شلون اطلب', 'شلون اطلبها', 'كيف اطلب', 'سويلي طلب', 'تسويلي طلب',
      'how to order', 'how do i order', 'place an order', 'چۆن داوا بکەم',
    ],
    title: { ar: 'سويلي طلب', en: 'Place an order for me', ckb: 'داواکارییەکم بۆ بکە' },
    words: 'اطلب شلون order داواکاری',
    text: {
      ar: `الطلب فقط من الموقع استاذ، علمود الضمان وتتبع حالة الطلب:\n\n${SITE}`,
      en: `Orders are placed on the site only, so you keep the warranty and can follow the order:\n\n${SITE}`,
      ckb: `داواکاری تەنها لە ماڵپەڕەکەوە دەکرێت، بۆ گەرەنتی و بەدواداچوونی داواکارییەکەت:\n\n${SITE}`,
    },
  },
  {
    id: 'delivery-fee',
    suggest: [
      'شكد التوصيل', 'وشكد التوصيل', 'شگد التوصيل', 'بكم التوصيل', 'التوصيل شكد', 'اجور التوصيل',
      'سعر التوصيل', 'سعر الشحن', 'تكلفة التوصيل', 'delivery fee', 'delivery cost', 'delivery price',
      'shipping cost', 'shipping price', 'how much is delivery', 'کرێی گەیاندن', 'گەیاندن بە چەندە',
    ],
    title: { ar: 'شكد التوصيل؟', en: 'How much is delivery?', ckb: 'گەیاندن بە چەندە؟' },
    words: 'اجور fee delivery کرێ',
    text: {
      ar: 'أجور التوصيل تتحسب داخل الموقع حسب المحافظة، وتظهر بشاشة الدفع قبل ما تأكد الطلب',
      en: 'The site works out the delivery fee for your governorate and shows it at checkout before you confirm.',
      ckb: 'کرێی گەیاندن لە ماڵپەڕەکە بەپێی پارێزگا هەژمار دەکرێت و پێش دڵنیاکردنەوە لە پەڕەی پارەدان دەردەکەوێت.',
    },
  },
  {
    id: 'delivery-time',
    title: { ar: 'شوكت توصل؟ (بيع مباشر)', en: 'When does it arrive? (in stock)', ckb: 'کەی دەگات؟ (لە کۆگا)' },
    words: 'موعد وقت يوصل arrive گەیشتن',
    text: {
      ar: 'نجهزها اليوم ونرسلها، توصلك باجر إن شاء الله',
      en: 'We prepare and send it today, and it should reach you tomorrow.',
      ckb: 'ئەمڕۆ ئامادەی دەکەین و دەینێرین، إن شاء الله سبەینێ دەگاتە دەستت.',
    },
    note: {
      ar: 'للمتوفر بالمخزن فقط، وقبل الساعة 7 (موعد المندوب).',
      en: 'Only for items in stock, and before 7 o’clock (the courier’s visit).',
      ckb: 'تەنها بۆ ئەوەی لە کۆگایە، و پێش کاتژمێر 7 (کاتی هاتنی نێردراو).',
    },
  },
  {
    id: 'preorder',
    title: { ar: 'غير متوفر: طلب مسبق', en: 'Not in stock: pre-order', ckb: 'بەردەست نییە: پێش-داواکاری' },
    words: 'متوفر available preorder بەردەست',
    text: {
      ar: 'بالوقت الحالي لا للأسف\nنكدر نوفره لك طلب مسبق، وراح أحوّلك للإدارة حتى تبلغك بالسعر والموعد',
      en: 'It is not in stock right now.\nWe can bring it as a pre-order. I am passing you to management, who will tell you the price and the date.',
      ckb: 'بەداخەوە ئێستا بەردەست نییە.\nدەتوانین بە پێش-داواکاری بۆت دابین بکەین، دەتنێرم بۆ بەڕێوەبەرایەتی تا نرخ و کاتەکەت پێ بڵێن.',
    },
  },
  {
    id: 'deposit',
    title: { ar: 'ليش عربون الطابعة؟', en: 'Why a printer deposit?', ckb: 'بۆچی پێشەکی بۆ پرینتەر؟' },
    words: 'دفع قبل التوصيل مقدم 50 deposit advance',
    text: {
      ar: 'توصيل الطابعة للبيت يحتاج عربون 50 ألف لكل طابعة من المحفظة، وينخصم من سعر الطلب\nالاستلام من المخزن بدون عربون',
      en: 'Home delivery of a printer needs a deposit of 50,000 IQD per printer from your wallet. It is taken off the order total.\nPickup from our warehouse needs no deposit.',
      ckb: 'گەیاندنی پرینتەر بۆ ماڵەوە پێویستی بە 50,000 دینار پێشەکییە بۆ هەر پرینتەرێک لە جزدانەکەتەوە، و لە نرخی داواکارییەکە کەم دەکرێتەوە.\nوەرگرتن لە کۆگا پێشەکی ناوێت.',
    },
    note: {
      ar: 'لا يُطلب أثناء «مهرجان الشتاء» إذا كانت هذه الميزة مفعّلة. شاشة الدفع هي المرجع.',
      en: 'Not asked for during the Winter Event while that benefit is on. Checkout is the reference.',
      ckb: 'لە کاتی فێستیڤاڵی زستاندا داوا ناکرێت ئەگەر ئەو تایبەتمەندییە چالاک بێت. پەڕەی پارەدان سەرچاوەیە.',
    },
  },
  {
    id: 'cash-pickup',
    title: { ar: 'كاش من أستلم من المخزن', en: 'Cash at pickup', ckb: 'کاش لە کاتی وەرگرتن' },
    words: 'استلام نقد cash pickup کۆگا',
    text: {
      ar: 'إي استاذ، تختار «استلام من المخزن» و«الدفع عند الاستلام» بشاشة الدفع\nوتدفع المبلغ كاش وقت تستلم طلبك بالمخزن، بدون ضريبة شركة التوصيل',
      en: 'Yes. At checkout choose warehouse pickup and cash on delivery.\nYou pay in cash when you collect the order, with no courier tax.',
      ckb: 'بەڵێ، لە پەڕەی پارەدان «وەرگرتن لە کۆگا» و «پارەدان لە کاتی وەرگرتن» هەڵبژێرە.\nکاتێک داواکارییەکەت وەردەگریت بە کاش پارە دەدەیت، بەبێ باجی کۆمپانیای گەیاندن.',
    },
  },
  {
    id: 'wallet',
    suggest: ['اعبي المحفظة', 'شحن المحفظة', 'تعبئة المحفظة', 'اشحن رصيدي', 'top up my wallet', 'wallet top up', 'زیادکردنی باڵانس'],
    title: { ar: 'شلون أعبّي المحفظة؟', en: 'How do I top up the wallet?', ckb: 'چۆن جزدانەکەم پڕ بکەمەوە؟' },
    words: 'زين كاش ماستركارد رصيد تحويل دفع zain wallet باڵانس',
    text: {
      ar: 'من الحساب ← الرصيد ← إضافة رصيد:\n1. حوّل المبلغ على زين كاش أو ماستركارد الرافدين\n2. اكتب المبلغ المحوَّل\n3. ارفع صورة التحويل\nبعدها تدفع من المحفظة داخل الموقع',
      en: 'Go to Account, Balance, Add balance:\n1. Transfer the amount by Zain Cash or Rafidain Mastercard\n2. Enter the amount you sent\n3. Upload a photo of the transfer\nThen pay from your wallet on the site.',
      ckb: 'لە هەژمار ← باڵانس ← زیادکردنی باڵانس:\n1. بڕەکە بە زین کاش یان ماستەرکاردی ڕافیدەین بنێرە\n2. بڕی نێردراو بنووسە\n3. وێنەی ناردنەکە باربکە\nدواتر لە جزدانەکەتەوە لە ماڵپەڕەکە پارە بدە.',
    },
  },
  {
    id: 'warranty',
    title: { ar: 'شنو الضمان؟', en: 'What is the warranty?', ckb: 'گەرەنتی چییە؟' },
    words: 'ضمان قطع صيانة warranty repair چاککردنەوە',
    text: {
      ar: '12 شهر ضمان استبدال القطع مجاناً (هاردوير وسوفتوير)\nو12 شهر إضافية دعم وصيانة مجانية\nوخصم على القطع إذا تضررت بسوء استخدام\nواسترجاع مجاني خلال 7 أيام إذا بيها عيب',
      en: '12 months of free part replacement (hardware and software)\nThen 12 more months of free support and maintenance\nA discount on parts damaged by misuse\nFree return within 7 days if it has a fault',
      ckb: '12 مانگ گۆڕینی پارچە بە خۆڕایی (هاردوێر و سۆفتوێر)\nدواتر 12 مانگی تر پشتگیری و چاککردنەوەی خۆڕایی\nداشکاندن لەسەر ئەو پارچانەی بە خراپ بەکارهێنان زیانیان پێدەگات\nگەڕاندنەوەی خۆڕایی لە ماوەی 7 ڕۆژدا ئەگەر کەموکوڕی هەبێت',
    },
    note: {
      ar: 'للطابعات الجديدة. لا تعد بقبول حالة قبل ما يراجعها المختص.',
      en: 'For new printers. Promise nothing on a case before the specialist has looked at it.',
      ckb: 'بۆ پرینتەری نوێ. پێش پشکنینی پسپۆڕ بەڵێنی هیچ مەدە.',
    },
  },
  {
    id: 'return',
    title: { ar: 'الإرجاع', en: 'Returns', ckb: 'گەڕاندنەوە' },
    words: 'ارجع استرجاع عيب return refund',
    text: {
      ar: 'الإرجاع مجاني خلال 7 أيام من الاستلام إذا الغرض بيه عيب، أو مو المطلوب، أو مو مطابق للوصف، أو تضرر بالشحن\nما يوجد إرجاع لتغيير الرأي\n\nدزلنا رقم الطلب وصورة للمشكلة حتى يراجعها المختص',
      en: 'You can return it free within 7 days of receiving it if it is faulty, the wrong item, not as described, or damaged in shipping.\nWe do not take returns for a change of mind.\n\nPlease send the order number and a photo of the problem so the specialist can check it.',
      ckb: 'گەڕاندنەوە بە خۆڕاییە لە ماوەی 7 ڕۆژ لە وەرگرتنەوە، ئەگەر کەموکوڕی هەبێت، هەڵە بێت، وەک وەسفەکە نەبێت، یان لە گواستنەوەدا زیانی پێگەیشتبێت.\nبۆ گۆڕینی بڕیار گەڕاندنەوە نییە.\n\nژمارەی داواکاری و وێنەی کێشەکە بنێرە تا پسپۆڕ بیپشکنێت.',
    },
  },
  {
    id: 'damaged-box',
    title: { ar: 'الكرتون متضرر', en: 'Damaged box', ckb: 'کارتۆنەکە زیانی پێگەیشتووە' },
    words: 'مكسور ضرر صندوق damaged broken شکاو',
    text: {
      ar: 'لا تستلم الكرتون المتضرر من المندوب\nصوّره وبلغنا خلال 24 ساعة مع رقم الطلب',
      en: 'Please do not accept a damaged box from the courier.\nTake photos and tell us within 24 hours, with the order number.',
      ckb: 'کارتۆنی زیانلێکەوتوو لە نێردراوەکە وەرمەگرە.\nوێنەی بگرە و لە ماوەی 24 کاتژمێردا لەگەڵ ژمارەی داواکاری ئاگادارمان بکەوە.',
    },
  },
  {
    id: 'which-order',
    title: { ar: 'اطلب رقم الطلب', en: 'Ask for the order number', ckb: 'داوای ژمارەی داواکاری بکە' },
    words: 'رقم صورة number photo ژمارە',
    text: {
      ar: 'دزلي رقم الطلب استاذ وصورة توضح المشكلة',
      en: 'Please send me the order number and a photo that shows the problem.',
      ckb: 'تکایە ژمارەی داواکاری و وێنەیەک کە کێشەکە ڕوون بکاتەوە بنێرە.',
    },
  },
  {
    id: 'specialist',
    title: { ar: 'تحويل للمختص', en: 'Pass to the specialist', ckb: 'ناردن بۆ پسپۆڕ' },
    words: 'ما اعرف تحويل specialist پسپۆڕ',
    text: {
      ar: 'راح ارسل للمختص، الرد يوصلك العصر او بليل',
      en: 'I am passing this to our specialist. You will have an answer this afternoon or tonight.',
      ckb: 'دەینێرم بۆ پسپۆڕەکە، وەڵامەکەت عەسر یان شەو پێدەگات.',
    },
  },
  {
    id: 'coupons',
    title: { ar: 'وين كوبوناتي؟', en: 'Where are my coupons?', ckb: 'کوپۆنەکانم لە کوێن؟' },
    words: 'كوبون خصم ليفو كير coupon کوپۆن',
    text: {
      ar: 'الحساب ← المكافآت ← كوبوناتي\nالكوبونات الأسبوعية للطابعة اللي اشتريتها ويا ليفو كير: كوبون فلمنت وكوبون توصيل كل أسبوع لمدة 12 شهر من الاستلام',
      en: 'Account, Rewards, My coupons.\nWeekly coupons come with a printer bought with Levo Care: one for filament and one for delivery, every week for 12 months from delivery.',
      ckb: 'هەژمار ← خەڵاتەکان ← کوپۆنەکانم\nکوپۆنی هەفتانە بۆ ئەو پرینتەرەیە کە لەگەڵ لیڤۆ کێر کڕدراوە: کوپۆنێکی فیلامێنت و کوپۆنێکی گەیاندن هەموو هەفتەیەک بۆ 12 مانگ لە وەرگرتنەوە.',
    },
  },
  {
    id: 'no-code',
    title: { ar: 'ما يوصلني رمز', en: 'The code does not arrive', ckb: 'کۆدەکە ناگات' },
    words: 'تسجيل دخول حساب رمز التفعيل code login sign کۆد',
    text: {
      ar: 'إذا أول مرة تسجل بالموقع، اختار «حساب جديد» مو «تسجيل دخول»، ويوصلك الرمز',
      en: 'If this is your first time on the site, choose «New account», not «Sign in», and the code will reach you.',
      ckb: 'ئەگەر یەکەم جارتە لە ماڵپەڕەکە، «هەژماری نوێ» هەڵبژێرە نەک «چوونەژوورەوە»، کۆدەکەت پێدەگات.',
    },
  },
  {
    id: 'telegram',
    suggest: ['قناة التلي', 'قناة التليغرام', 'قناة التليجرام', 'telegram channel', 'کەناڵی تێلێگرام'],
    title: { ar: 'خبر وصول الوجبة', en: 'News of the next shipment', ckb: 'هەواڵی گەیشتنی بار' },
    words: 'تلي قناة وجبة telegram channel کەناڵ',
    text: {
      ar: 'من توصل ننشر خبر بقناة التلي:\n\nhttps://t.me/levonis_iq',
      en: 'When it arrives we post the news on our Telegram channel:\n\nhttps://t.me/levonis_iq',
      ckb: 'کاتێک دەگات، هەواڵەکە لە کەناڵی تێلێگرام بڵاو دەکەینەوە:\n\nhttps://t.me/levonis_iq',
    },
  },
  {
    id: 'anything-else',
    title: { ar: 'سؤال ثاني؟', en: 'Anything else?', ckb: 'پرسیاری تر؟' },
    words: 'ختام else',
    text: {
      ar: 'عندك سؤال ثاني استاذ؟',
      en: 'Is there anything else I can help with?',
      ckb: 'پرسیارێکی ترت هەیە؟',
    },
  },
  {
    id: 'thanks',
    suggest: ['شكرا', 'شكرا جزيلا', 'مشكور', 'تسلم', 'thanks', 'thank you', 'سوپاس', 'زۆر سوپاس'],
    title: { ar: 'بعد الشكر', en: 'After a thank-you', ckb: 'دوای سوپاس' },
    words: 'شكرا العفو thanks سوپاس',
    text: {
      ar: 'بالخدمه استاذ 🌹',
      en: 'You are welcome 🌹',
      ckb: 'لە خزمەتداین 🌹',
    },
  },
];

/**
 * THE LANGUAGE THE CUSTOMER WROTE IN — «إذا الزبون كتب إنجليزي، الرد إنجليزي.
 * إذا كتب كردي، الرد كردي» (the guide, section 2). Sorani is told from Arabic
 * by the letters only it has; a line with neither script says nothing.
 */
export function replyLangOf(text: string | null | undefined): ReplyLang | null {
  const s = (text ?? '').replace(/https?:\/\/\S+/g, ' ');
  if (/[ڕڵێۆەڤ]/.test(s)) return 'ckb';
  const arabic = (s.match(/[ء-ي]/g) ?? []).length;
  const latin = (s.match(/[A-Za-z]/g) ?? []).length;
  if (!arabic && latin < 2) return null;
  return arabic * 2 >= latin ? 'ar' : 'en';
}

// Match words, never substrings (e.g. "hi" in "shipping"). Put specific
// phrases first so "سعر التوصيل" takes precedence over the generic "سعر".
const prompts = QUICK_REPLIES.flatMap((reply) =>
  (reply.suggest ?? []).map((phrase) => ({ reply, phrase: ` ${normalizeSearchText(phrase)} ` }))
).sort((a, b) => b.phrase.length - a.phrase.length);

/** Reviewed suggestions in question order. Conditional promises stay in the manual picker. */
export function suggestedReplies(customerText: string | null | undefined): QuickReply[] {
  const words = normalizeSearchText((customerText ?? '').replace(/https?:\/\/\S+/gi, ' ')).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (!words) return [];
  let text = ` ${words} `;
  const hits = new Map<QuickReply, number>();
  for (const { reply, phrase } of prompts) {
    if ((reply.id === 'hello' || reply.id === 'thanks') && text !== phrase) continue;
    const at = text.indexOf(phrase);
    if (at === -1) continue;
    hits.set(reply, Math.min(at, hits.get(reply) ?? at));
    // Keep the original offsets and word boundaries for the remaining questions.
    text = text.replaceAll(phrase, ' '.repeat(phrase.length));
  }
  return [...hits]
    .sort(([, a], [, b]) => a - b)
    .slice(0, 3)
    .map(([reply]) => reply);
}

/** A local draft is only appropriate for a single, unconditional match.
 * Never fill a gap or guess how to answer a compound question. */
export function localDraft(matches: readonly QuickReply[], lang: ReplyLang): string | null {
  const reply = matches[0];
  return matches.length === 1 && !reply.note && !reply.text[lang].includes('[') ? reply.text[lang] : null;
}

/** A whole question can find a reply too, even when its wording differs from the title. */
export function findReplies(query: string, all: readonly QuickReply[] = QUICK_REPLIES): QuickReply[] {
  const q = normalizeSearchText(query);
  if (!q) return [...all];
  const suggested = suggestedReplies(query);
  const has = (s: string) => normalizeSearchText(s).includes(q);
  const rank = (r: QuickReply): number => {
    const index = suggested.indexOf(r);
    if (index !== -1) return index - suggested.length;
    if (Object.values(r.title).some((t) => normalizeSearchText(t).startsWith(q))) return 0;
    if (r.id.startsWith(q) || Object.values(r.title).some(has)) return 1;
    if (has(r.words ?? '') || r.suggest?.some(has)) return 2;
    if (Object.values(r.text).some(has)) return 3;
    return 9;
  };
  return all
    .map((r, i) => ({ r, i, n: rank(r) }))
    .filter((x) => x.n < 9)
    .sort((a, b) => a.n - b.n || a.i - b.i)
    .map((x) => x.r);
}

/**
 * «/» AT THE START OF A WORD opens the picker, and what follows narrows it.
 * Not inside one: «1/2», a date and a link are ordinary text.
 */
export function slashQuery(value: string, caret: number): { from: number; query: string } | null {
  const m = /(^|\s)\/([^\s/]{0,24})$/.exec(value.slice(0, caret));
  return m ? { from: caret - m[2].length - 1, query: m[2] } : null;
}

/**
 * Where a chosen reply goes. From «/…» it takes that token's place; from the
 * button it goes at the caret, on its own line when there is text before it.
 * What the person already wrote is never replaced. The selection is the first
 * `[gap]` to fill in, else the end of what was inserted.
 */
export function insertReply(
  value: string,
  caret: number,
  text: string,
  slashFrom: number | null
): { value: string; selectionStart: number; selectionEnd: number } {
  const from = slashFrom ?? caret;
  const before = value.slice(0, from);
  const after = value.slice(caret);
  const lead = slashFrom === null && before && !/\s$/.test(before) ? '\n' : '';
  const start = before.length + lead.length;
  const gap = /\[[^\]]+\]/.exec(text);
  return {
    value: before + lead + text + after,
    selectionStart: gap ? start + gap.index : start + text.length,
    selectionEnd: gap ? start + gap.index + gap[0].length : start + text.length,
  };
}
