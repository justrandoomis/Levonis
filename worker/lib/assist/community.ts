import { printDetails } from './printDetails';
import { normalizeText } from '../assistantNlu';
import { IRAQ_GOVERNORATES, normalizeGovernorate } from '../iraqGovernorates';
import type { Locale } from './types';

const topics = ['menu', 'stores', 'products', 'creators', 'projects', 'requests', 'print', 'offers', 'sell', 'publish', 'saved', 'models', 'work', 'feedback'] as const;
type Topic = (typeof topics)[number];
type Filters = { governorate?: string; tech?: 'resin' | 'fdm'; design?: boolean };
type Discovery = Filters & { type: 'stores' | 'products' | 'creators' | 'projects' | 'requests'; term: string };
type Message = { intent?: unknown; text?: string; params?: unknown; expects?: unknown };
type Link = { label: string; to: string };
type Choice = { label: string; intent: string; params: Record<string, string> };
interface Answer {
  intent: string;
  text: string;
  choices?: Choice[];
  links?: Link[];
  discovery?: Discovery;
  expects?: { intent: string; slot: 'q'; params: Record<string, string> };
}

function record(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
}

function topicOf(v: unknown): Topic | undefined {
  return topics.find(t => t === v);
}

// The directory accepts governorate ids. Match inflected city names as well
// as the official names in all three languages, without guessing a location.
const places = new Map<string, string>();
for (const g of IRAQ_GOVERNORATES) {
  for (const name of [g.ar, g.en, g.ckb, g.ar.replace(/^ال/, '')]) places.set(normalizeText(name), g.id);
}
for (const [city, id] of Object.entries({
  الموصل: 'nineveh', موصل: 'nineveh', mosul: 'nineveh', الحلة: 'babil', الناصرية: 'dhi_qar',
  الديوانية: 'qadisiyyah', الرمادي: 'anbar', تكريت: 'salahuddin', الكوت: 'wasit', العمارة: 'maysan',
})) places.set(normalizeText(city), id);

function governorate(text: string) {
  const words = text.split(' ');
  for (let i = 0; i < words.length; i++) {
    for (const phrase of [words.slice(i, i + 2).join(' '), words[i]]) {
      const found = places.get(phrase) || places.get(phrase.replace(/^[وب]/, ''));
      if (found) return found;
    }
  }
}

const noFile = /(?:ما ?عندي|ما ?عندي اي|بدون|ماعندي|ماكو|بلا) (?:ملف|موديل|تصميم|نموذج|stl)|(?:no|without|don t have a) (?:file|model|stl)|فايلم نيه/;
const switchTopic = /(?:^| )(?:الدعم|دعم|شكاوي|شكوي|استرجاع|ارجاع|استرداد|الضمان|ضمان|طلبي|شحن|توصيل|كلمه المرور|عطل|مشكله|طابعتي|مقارنه|التالي|شكرا|مرحبا|هلو|thanks|hello|support|return|refund|warranty|password|order status|my order|compare)(?: |$)/;
const seller = /(?:^| )(?:ال)?(?:متاجر|متجر|بائعين|بايع|بائع|تاجر|تجار|ورشه|ورش|محل|مطابع|مطبعه|shops?|stores?|sellers?|merchants?|workshops?|فرۆشگا|فرۆشيار)(?: |$)/;
const sellerTask = /(?:يطبعلي|يطبع لي|يطبعون|يطبعولي|يصمملي|يصمم لي|جهزلي|يدزلي عرض|can print|who prints|print shops?)/;
const design = /(?:خدمه تصميم|يصمم|تصميم وطباعه|design service)/;
const directory = /(?:مجتمع|community|کۆمەڵگا|كۆمهڵگا)/;
const handle = /(?:^|\s)@([a-zA-Z0-9][a-zA-Z0-9_.-]{0,59})(?=\s|$|[،؟?!])/;
const privateText = /(?:https?:|www\.|[\w.+-]@|(?:\p{N}[\s-]*){7}|(?:عنواني|رقمي|ايميلي|كلمه السر|كود التحقق|password|my address|my phone))/iu;

function requested(text: string, hasPlace: boolean): Topic | undefined {
  if (directory.test(text) && /اقتراح|اقترح|مقترح|ملاحظ|فكره لتطوير|suggestion|feedback|پيشنيار/.test(text)) return 'feedback';
  if (/اقدم عرض|ادز عرض|ارسل عرض|اعطي عرض|طلبات (?:ال)?طباعه مفتوحه/.test(text)) return 'requests';
  if (/عروضي|عروض (?:الاسعار|طلباتي|طلبي|الطباعه|التجار|علي طلب)|العروض (?:الي|اللي|علي|المقدمه)|عرض (?:علي طلبي|التاجر)|طلبات(?:ي|) (?:الطباعه|بالمجتمع)|طلب الطباعه مالتي|طلباتي بالمجتمع|اشوف العروض|عروض السعر|عرض سعر وصلني|my (?:quotes|print requests)|received offers|پيشنيارهكانم/.test(text)) return 'offers';
  if (/طلبات (?:مفتوحه|الزبائن|العملاء)|شغل للطابعه|open (?:jobs|requests)|submit a (?:bid|quote)|داواكارييه كراوهكان/.test(text)) return 'requests';
  if (/مبيعاتي|طلبات متجري|طلبيات متجري|طلبات الزباين|صندوق التاجر|my sales|merchant inbox|فرۆشتنهكانم/.test(text)) return 'work';
  if (/افتح (?:لي )?(?:متجر|محل)|اصير تاجر|اسجل (?:ك?تاجر|متجري)|اضيف منتج|اعرض منتجاتي|انشر منتج|اريد ابيع|open (?:a |my )?(?:store|shop)|become a seller|sell (?:my |on )|add a product|فرۆشگا بكهمهوه/.test(text)) return 'sell';
  if (/انشر (?:مشروع|منشور|تصميم|شغلي|عملي|صوره)|اشارك (?:مشروع|تصميم|شغلي)|ارفع مشروع|share my (?:project|work)|publish (?:a |my )?(?:post|project)|پڕۆژه بڵاو/.test(text)) return 'publish';
  if (/محفوظاتي|مشاريعي المحفوظه|المنشورات المحفوظه|saved (?:items|projects|posts)|پاشهكهوتكراوهكانم/.test(text)) return 'saved';
  if (/ملفات (?:للطباعه|طباعه|stl)|ملف (?:stl|للطباعه) (?:جاهز|للتحميل)|موديلات (?:للطباعه|جاهزه)|download (?:a )?(?:model|stl)|printable (?:files|models)/.test(text)) return 'models';
  if (/اطلب طباعه|(?:جهزلي|جهز|سويلي|انشئ|حضر|اريد|قدم) (?:لي |انشر )?طلب طباعه|اريد اطبع|اريد طباعه|submit a print request|custom print|^(?:please |i want to )?print (?:a |an |my )|print (?:a |my )?(?:request|model)|داواي چاپ/.test(text)) return 'print';
  if (/^(?:منو |اكو )?(?:احد |شخص )?يطبع|يطبعلي|يصمملي|who can print/.test(text) && !seller.test(text)) return 'stores';
  if (/صناع(?: |$)|صانع|مصمم|مبدع|\b(?:makers?|creators?|designers?)\b|دروستكهر/.test(text) && !seller.test(text)) return 'creators';
  if (/مشاريع|منشورات|ابحث عن مشروع|دورلي مشروع|\b(?:projects|posts)\b|پڕۆژهكان/.test(text)) return 'projects';
  if (directory.test(text) && /منتج|شراء|اشتري|بضاعه|products?|buy|بهرههم/.test(text)) return 'products';
  if (switchTopic.test(text)) return;
  if (/(?:اريد|ادور|ابي|بدي|وين|اكو) (?:اشتري|الكي|الگه|الگي|احصل) .+ (?:من |عند )?(?:بائع|تاجر|متجر|متاجر)|منو يبيع/.test(text)) return 'products';
  if ((seller.test(text) && !/متجر ليفو|levo store|your store|your shop/.test(text)) || sellerTask.test(text) ||
      (hasPlace && /طباعه|ورشه|resin|fdm|print service/.test(text))) return 'stores';
  if (/اطلب طباعه|طلب طباعه|اطبع (?:مجسم|قطعه|تصميم|ملف|موديل|شي)|اريد (?:احد )?اطبع|اريد طباعه|يسويلي (?:قطعه|مجسم)|اطبعلي|عرض سعر (?:ل)?طباعه|custom print|print (?:a |my )?(?:model|request)|داواي چاپ/.test(text)) return 'print';
  if (directory.test(text)) return 'menu';
}

// Only pass a short public search term to discovery. Never turn the whole
// conversation, a phone number or a private request description into a URL.
function searchTerm(raw: string, type: Discovery['type'], filters: Filters): string {
  if (privateText.test(raw) || raw.length > 120 || (type === 'requests' && /عرض|اقتباس|bid|quote/.test(normalizeText(raw)))) return '';
  if (type === 'stores' || type === 'creators') {
    const named = raw.match(handle);
    if (named) return named[1];
  }
  if (type === 'stores' && (filters.governorate || filters.design || filters.tech || sellerTask.test(normalizeText(raw)))) return '';
  const words = raw.match(/[\p{L}\p{M}\p{N}_-]+/gu) ?? [];
  const skip = /^(?:ال)?(?:اريد|ادور|ادورلي|ابحث|دور|دورلي|ابحثلي|دلني|وين|اكو|منو|شلون|عن|علي|لي|يا|من|في|مال|لوسمحت|باسم|اسمه|اسم|بالاسم|اسمهه|اشوف|شوفلي|اشتري|احجي|احچي|اتواصل|تواصل|مع|ويا|احصل|الكي|الگه|الگي|اشوفلي|اكلم|راسل|اراسل|مراسله|مجتمع|بالمجتمع|بمجتمع|ليفو|مصمم|مصممين|صانع|صناع|مبدع|مبدعين|منشورات|مشاريع|مشروع|منتجات|منتج|طلبات|مفتوحه|خدمه|طباعه|ثلاثيه|الابعاد|للطباعه|تطبع|يبيع|يبيعون|يبيعلي|find|i|want|a|for|to|in|with|me|show|search|named|the|levo|community|message|contact|open|buy|creators?|makers?|designers?|projects?|posts?|products?|requests?|jobs?|دروستكهر|پڕۆژهكان|فرۆشگا|بهرههم|كۆمهڵگا)$/;
  const content = words.filter(word => {
    const folded = normalizeText(word);
    if (word === 'علي') return true;
    return folded && !skip.test(folded) && !seller.test(folded);
  });
  const q = content.join(' ');
  return content.length <= 5 && q.length <= 60 ? q : '';
}

/** A chip or one pending question can select a topic, never a destination,
 * a viewer id or a row. Every result is read through the community API. */
export function communityAnswer(msg: Message, locale: Locale): Answer | null {
  const tr = (ar: string, en: string, ku: string) => locale === 'ar' ? ar : locale === 'ckb' ? ku : en;
  const chip = msg.intent === 'community_help';
  if (!chip && (typeof msg.intent === 'string' || !msg.text)) return null;

  const raw = chip ? '' : msg.text!.trim();
  const text = normalizeText(raw);
  const expecting = record(msg.expects);
  const previous = !chip && expecting.intent === 'community_help' && expecting.slot === 'q' ? record(expecting.params) : {};
  const prior = topicOf(previous.topic);
  const place = governorate(text);
  const tech = /ريزن|ريزين|رزين|رزن|\bresin\b|\bsla\b/.test(text) ? 'resin' : /\bfdm\b|فلمنت|فيلامنت/.test(text) ? 'fdm' : undefined;
  const wantDesign = design.test(text);
  let topic = chip ? topicOf(record(msg.params).topic) : requested(text, !!place);
  const restart = prior === 'print' && /^(?:طلب (?:طباعه )?جديد|من البدايه|new print request|start over)(?: |$)/.test(text);
  if (restart) topic = 'print';
  const continuing = prior === 'print' && !restart;
  let detailsInTurn = continuing || topic === 'print'
    ? printDetails(raw, text, place, continuing ? previous : {}) : null;
  // A fresh instruction for a different object starts its own brief. Ordinary
  // corrections and replies to follow-up questions still inherit the other fields.
  if (continuing && topic === 'print' && previous.item && detailsInTurn?.values.item &&
      detailsInTurn.values.item !== previous.item && /اريد اطبع|اريد (?:اطلب )?طباعه|طلب طباعه|print (?:a |an |my |request)|داواي چاپ/.test(text)) {
    detailsInTurn = printDetails(raw, text, place, {});
  }
  const review = /جهز (?:لي )?(?:ال)?طلب|جهزلي الطلب|راجع الطلب|للمراجعه|شوف الطلب|انشره|انشر الطلب|اعرض الطلب|review|publish|prepare (?:my |the )?request/.test(text);
  // Delivery can be a print choice. A question about a shipment or
  // existing order must still leave the print flow, even with a city.
  if (continuing && !switchTopic.test(text.replace(/توصيل/g, '')) &&
      (!topic || (topic === 'stores' && !seller.test(text) && !sellerTask.test(text))) &&
      (review || detailsInTurn?.specified)) topic = 'print';
  // A city given alone before any measurements can also show nearby
  // shops, but it must not throw away the customer's pending brief.
  const nearby = continuing && !topic && place && !previous.qty && !previous.dimension && !previous.material && !previous.x && !switchTopic.test(text);
  if (nearby) topic = 'print';
  if (!topic && handle.test(raw) && !privateText.test(raw) && !switchTopic.test(text)) topic = prior === 'creators' ? 'creators' : 'stores';
  if (!topic && prior && !switchTopic.test(text)) {
    if (prior === 'print' && ((place && (previous.qty || previous.dimension || previous.material)) || detailsInTurn?.specified || noFile.test(text) || /عندي ملف|عندي صوره|عندي تصميم|اكو ملف|بكم|بشكد|شكد|كلفه|تكلفه|ميزاني|كم سعر|i have a file|how much|price/.test(text))) topic = 'print';
    else if ((prior === 'stores' || prior === 'print') && (place || tech || wantDesign)) topic = 'stores';
    else if (previous.ask === 'name' && text && text.length <= 60 && !privateText.test(raw) &&
      !/سعر|كم |ضمان|طلب|ارجع|متوفر|حساب|نقاط|طابعه|سله|order|printer|price|stock/.test(text)) topic = prior;
  }
  if (!topic) return null;

  const labels: Record<Topic, string> = {
    menu: tr('استكشف المجتمع', 'Explore community', 'گەڕان لە کۆمەڵگا'),
    stores: tr('البائعون', 'Sellers', 'فرۆشیاران'),
    creators: tr('الصنّاع', 'Makers', 'دروستکەران'),
    projects: tr('المشاريع', 'Projects', 'پڕۆژەکان'),
    products: tr('منتجات المجتمع', 'Community products', 'بەرهەمەکانی کۆمەڵگا'),
    print: tr('طلب طباعة', 'Print request', 'داوای چاپ'),
    requests: tr('طلبات مفتوحة', 'Open requests', 'داواکارییە کراوەکان'),
    offers: tr('عروض طلباتي', 'My quotes', 'پێشنیارەکانم'),
    sell: tr('البيع بالمجتمع', 'Start selling', 'فرۆشتن لە کۆمەڵگا'),
    work: tr('مبيعاتي', 'My sales', 'فرۆشتنەکانم'),
    saved: tr('محفوظاتي', 'Saved items', 'پاشەکەوتکراوەکانم'),
    publish: tr('نشر مشروع', 'Share a project', 'بڵاوکردنەوەی پڕۆژە'),
    models: tr('ملفات للطباعة', 'Printable files', 'فایلی چاپ'),
    feedback: tr('اقتراح للمجتمع', 'Community feedback', 'پێشنیار بۆ کۆمەڵگا'),
  };
  const base = { intent: 'community_help' };
  const choices = (...all: Topic[]) => all.map(topic => ({ ...base, label: labels[topic], params: { topic } }));
  const link = (to: string, label: string): Link => ({ to, label });
  const wait = (params: Record<string, string>) => ({ ...base, slot: 'q' as const, params });
  const board = link('/requests', labels.requests);
  const start = link('/requests/new', tr('ابدأ طلب طباعة', 'Start a print request', 'داوای چاپ دەست پێ بکە'));
  const mine = link('/requests?view=mine', tr('طلباتي والعروض', 'My requests and quotes', 'داواکاری و پێشنیارەکانم'));

  switch (topic) {
    case 'menu':
      return { ...base, text: tr(
        'شنو تدور عليه؟ اكتب مثلًا «أريد متجر ريزن بالبصرة» أو «مشاريع ديكور». إذا تريد تبيع أو تنشر شغلك، اختار من الأزرار أدناه.',
        'What would you like to do? Try “Resin shops in Basra” or “Community projects about lamps”. You can also sell or share your work.',
        'دەتەوێت چی بکەیت؟ بۆ نموونە بنووسە «فرۆشگا لە هەولێر» یان بۆ فرۆشتن و بڵاوکردنەوەی کارت هەڵبژێرە.'),
        choices: choices('stores', 'creators', 'products', 'projects', 'print', 'requests', 'sell', 'publish', 'models', 'saved', 'feedback') };
    case 'print': {
      const fields: Record<string, string> = detailsInTurn?.values ?? {};
      const missing = noFile.test(text) || fields.missing === '1';
      if (missing) fields.missing = '1';
      const specs = [
        fields.qty && tr('العدد ', 'Quantity ', 'ژمارە ') + fields.qty,
        fields.dimension || (fields.x && '\u2066' + [fields.x, fields.y, fields.z].join(' × ') + ' mm\u2069'), fields.material,
        IRAQ_GOVERNORATES.find(g => g.id === fields.gov)?.[locale],
      ].filter(Boolean).join(' · ');
      const cost = /بكم|شكد|تكلفه|كلفه|سعر|how much|price/.test(text);
      const hint = missing && !cost ? tr(
        'عادي، تگدر تبدأ بدون ملف. اكتب وصف القطعة واستخدامها وقياسها التقريبي، وأرفق صورة أو رسمة إذا عندك. وضّح إنك تحتاج تصميم وطباعة حتى يحسب التاجر الاثنين بالعرض.',
        'You can start without a model. Describe the part, what it is for and its size. Add a photo or sketch if you have one. Ask for design and printing in the quote.',
        'بەبێ فایل دەکرێت. وەسف، بەکارهێنان و قەبارەی پارچەکە بنووسە و ئەگەر وێنەت هەیە زیاد بکە. بۆ دیزاین و چاپ پێکەوە داوای نرخ بکە.')
        : cost ? tr(
          'السعر يعتمد على الحجم والكمية والخامة. اذكر القياسات واللون والمحافظة وميزانيتك بالطلب حتى تحصل على عروض تگدر تقارنها. السعر يحدده التاجر بعد المراجعة.',
          'Include dimensions, quantity, material, colour, location and budget so sellers can quote. Each seller sets their price after review.',
          'قەبارە، ژمارە، ماددە، ڕەنگ، پارێزگا و بودجە بنووسە. فرۆشیار دوای پێداچوونەوە نرخ دیاری دەکات.')
        : tr(
          'عندك ملف جاهز لو مجرد فكرة؟ بالطلب أضف ملف أو صورة أو وصف، وحدّد القياسات والعدد والمحافظة والموعد. راجعه قبل النشر حتى يستلمه التجار. إذا تفضّل ورشة قريبة، اكتب محافظتك.',
          'Do you have a model or just an idea? Add a file, photo or description, dimensions, quantity, location and deadline. Review before publishing. To find a nearby workshop, tell me your governorate.',
          'فایلت هەیە یان تەنها بیرۆکە؟ فایل، وێنە یان وەسف زیاد بکە. قەبارە، ژمارە، پارێزگا و کات بنووسە. پێش بڵاوکردنەوە پێداچوونەوەی بۆ بکە.');
      let message = hint;
      if (specs && !cost && !noFile.test(text)) {
        const next = !fields.qty ? tr('كم قطعة تحتاج؟', 'How many pieces do you need?', 'چەند پارچە پێویستە؟')
          : !fields.dimension && !fields.x ? tr('شنو القياس التقريبي بالسنتيمتر أو المليمتر؟', 'What is the approximate size in cm or mm?', 'قەبارەکە بە سم یان ملم چەندە؟')
          : !fields.gov ? tr('بأي محافظة تحتاج الطلب؟', 'Which governorate do you need it in?', 'لە کام پارێزگا پێویستتە؟')
          : tr('راجع المواصفات وأضف موعد التسليم في نموذج الطلب قبل نشره.', 'Check these details and add a deadline in the request form before publishing.', 'پێش بڵاوکردنەوە وردەکارییەکان بپشکنە و کاتی گەیاندن زیاد بکە.');
        message = (missing ? tr('أضف للطلب أن القطعة تحتاج تصميم من وصف أو صورة. ', 'Mention that you need a design from a description or photo. ', 'داوای دیزاین لە وەسف یان وێنە بکە. ') : '') + next;
      }
      if (review || fields.deadline || (!specs && !noFile.test(text) && !cost)) {
        message = tr(
          'هذه معاينة خاصة. راجع التفاصيل وعدّلها إذا تحتاج. ما ينرسل الطلب للتجار إلا بعد موافقتك على النشر من شاشة المراجعة.',
          'This preview is private. Check and edit the details. Only your approval on the review screen publishes the request to sellers.',
          'ئەم پێشبینینە تایبەتە. وردەکارییەکان بپشکنە و دەستکارییان بکە. تەنها بە ڕەزامەندی تۆ لە پەڕەی پێداچوونەوە داواکارییەکە بڵاو دەبێتەوە.');
      }
      if (!Object.keys(fields).length && !cost) message = tr(
        'شنو تحب تطبع؟ اكتب اسم القطعة والعدد والقياس إذا تعرفه. مثلاً «حامل هاتف، ٣ قطع، ١٥ سم».',
        'What would you like to print? Give me the item, quantity and size if known. For example, “phone holder, 3 pieces, 15 cm”.',
        'چی دەوێت چاپ بکەیت؟ ناوی پارچەکە، ژمارە و قەبارەکە بنووسە ئەگەر دەیزانیت. بۆ نموونە «پایەی مۆبایل، ٣ دانە، ١٥ سم».');
      const designers = '/community/stores?design=1' + (fields.gov ? '&gov=' + fields.gov : '');
      return { ...base, text: specs ? specs + '\n' + message : message, links: [start, ...(missing ? [link(designers, tr('متاجر تقدّم التصميم', 'Design services', 'خزمەتگوزاری دیزاین'))] : [mine])],
        ...(nearby ? { discovery: { type: 'stores' as const, term: '', governorate: place } } : {}),
        expects: wait({ topic, ...fields }), choices: choices('stores', 'offers', 'models') };
    }
    case 'offers':
      return { ...base, text: tr(
        'افتح «طلباتي والعروض» واختار طلب الطباعة. قارن السعر ووقت التجهيز والتوصيل، واسأل التاجر عن التفاصيل قبل ما تقبل. إذا قبلت عرض، تابع التنفيذ من طلباتك الجارية.',
        'Open a print request to compare quotes, lead times and delivery. Ask the seller before accepting. Accepted quotes appear under active orders.',
        'داواکاریی چاپەکەت بکەرەوە. نرخ و ماوەی ئامادەکردن و گەیاندن بەراورد بکە. دوای قبوڵکردن لە داواکارییە چالاکەکان بەدواداچوون بکە.'),
        links: [mine, link('/requests?view=orders', tr('طلبات قيد التنفيذ', 'Active orders', 'داواکارییە چالاکەکان'))], choices: choices('print', 'stores') };
    case 'work':
      return { ...base, text: tr('افتح مبيعات المتجر لمراجعة الطلبات، أو صندوق الرسائل للرد على الزبائن. شغل الطباعة المقبول له قائمة منفصلة.',
        'Review store orders, reply to customers or follow accepted print jobs.', 'داواکارییەکان ببینە، وەڵامی کڕیار بدەرەوە یان بەدواداچوونی کاری چاپ بکە.'),
        links: [link('/merchant/orders', labels.work), link('/merchant/inbox', tr('رسائل الزبائن', 'Inbox', 'پەیامەکان')),
          link('/merchant/requests/orders', tr('أعمال الطباعة', 'Print jobs', 'کارەکانی چاپ'))], choices: choices('requests', 'sell') };
    case 'sell':
      return { ...base, text: tr('إذا بعدك ما عندك متجر، ابدأ بتسجيله. عندك متجر؟ أضف صور المنتج وسعره وتفاصيل التجهيز، أو قدّم عرض على طلب طباعة مفتوح.',
        'Register a shop, or add photos, price and lead time to a product in your existing store. You can also quote on open print requests.',
        'فرۆشگاکەت تۆمار بکە یان وێنە و نرخ و ماوەی ئامادەکردنی بەرهەم زیاد بکە. دەتوانیت بۆ داواکارییە کراوەکان نرخ پێشنیار بکەیت.'),
        links: [link('/merchant/start', tr('تسجيل متجر', 'Register a shop', 'تۆمارکردنی فرۆشگا')),
          link('/merchant/products?new=1', tr('إضافة منتج', 'Add a product', 'زیادکردنی بەرهەم')), board], choices: choices('work', 'publish') };
    case 'publish':
      return { ...base, text: tr('أضف صورة لشغلك وعنوان ووصف لطريقة التنفيذ. تقدر تحفظه مسودة وتراجعه قبل ما تنشره. إذا هدفك تاخذ عروض سعر، استخدم طلب طباعة.',
        'Add a photo, title and description of your process. Review the draft before publishing. For quotes, use a print request.',
        'وێنە، ناونیشان و وەسفی کارەکەت زیاد بکە. پێش بڵاوکردنەوە پێداچوونەوە بکە. بۆ نرخ داوای چاپ بکە.'),
        links: [link('/community/projects/new', labels.publish), start], choices: choices('projects', 'sell') };
    case 'models':
      return { ...base, text: tr('تصفّح المشاريع المرفق بيها ملفات. افتح المشروع حتى تشوف الملفات وشروط استخدامها، وبعدها اختار إذا تريد تطبع.',
        'Browse projects with files. Open a project to check available files and usage terms before printing.',
        'پڕۆژە فایلیەکان ببینە و پێش چاپ مەرجەکانی بەکارهێنان بخوێنەرەوە.'),
        links: [link('/community/projects?has_files=1', labels.models), start], choices: choices('creators', 'projects') };
    case 'saved':
      return { ...base, text: tr('تلكى العناصر اللي حفظتها بحسابك هنا.', 'Open the items saved in your account.', 'لێرە ئەو بابەتانە دەبینیت کە پاشەکەوتت کردوون.'),
        links: [link('/community/saved', labels.saved)], choices: choices('projects', 'products') };
    case 'feedback':
      return { ...base, text: tr('حتى توصل فكرتك لفريق ليفو، افتح الدعم واكتب شنو تريد يتغيّر بالمجتمع وشلون يفيد الأعضاء. ما أرسلت شي بالنيابة عنك.',
        'Open Support and describe the change and how it helps members. Nothing has been sent on your behalf.',
        'پشتگیری بکەرەوە و گۆڕانکاری و سوودەکەی بۆ ئەندامان بنووسە. هیچ پەیامێک نەنێردراوە.'),
        links: [link('/support?tab=team', tr('راسل الفريق', 'Message the team', 'پەیام بۆ تیم'))] };
  }

  const filters: Filters = {};
  if (topic === 'stores') {
    // Remember filters, never the customer's words or a store identifier.
    const carry = prior === 'stores' && !handle.test(raw) && !/كل المحافظات|بدون فلتر|reset|anywhere/.test(text);
    const gov = place || (carry ? normalizeGovernorate(previous.gov) : '');
    if (gov) filters.governorate = gov;
    const earlier = carry && (previous.tech === 'resin' || previous.tech === 'fdm') ? previous.tech : undefined;
    if (tech || earlier) filters.tech = tech || earlier;
    if (wantDesign || (carry && previous.design === '1')) filters.design = true;
  }

  const term = searchTerm(raw, topic, filters);
  const discover = !!term || !!Object.keys(filters).length;
  const params = new URLSearchParams();
  const roots = { stores: '/community/stores', projects: '/community/projects', creators: '/community/makers', products: '/community', requests: '/requests' };
  if (topic === 'products') params.set('list', 'products');
  if (term && topic !== 'requests') params.set('q', term);
  if (filters.governorate) params.set('gov', filters.governorate);
  if (filters.tech) params.set('tech', filters.tech);
  if (filters.design) params.set('design', '1');
  const url = roots[topic] + (params.size ? '?' + params : '');
  const more = link(url, labels[topic]);
  const area = IRAQ_GOVERNORATES.find(g => g.id === filters.governorate);
  const details = [term, area?.[locale], filters.tech?.toUpperCase(), filters.design && tr('تصميم', 'Design', 'دیزاین')].filter(Boolean).join(' · ');
  const prompt = {
    stores: tr('اكتب اسم المتجر أو معرّفه أو محافظتك. تگدر تحدد نوع الطباعة، مثل «ريزن ببغداد».', 'Enter a store name, @handle or governorate. You can add a process, such as resin in Baghdad.', 'ناوی فرۆشگا یان پارێزگاکەت بنووسە. دەتوانیت جۆری چاپیش زیاد بکەیت.'),
    projects: tr('شنو موضوع المشاريع اللي تريد تشوفها؟ مثل «ديكور» أو «سيارات».', 'What kind of projects would you like to see?', 'چ جۆرە پڕۆژەیەک دەگەڕێیت؟'),
    creators: tr('اكتب اسم الصانع أو معرّفه أو اختصاصه حتى أبحث بحسابات المجتمع.', 'Give me the maker’s name, username or specialty.', 'ناوی دروستکەر، ناوی بەکارهێنەر یان پسپۆڕییەکەی بنووسە.'),
    products: tr('شنو المنتج اللي تدور عليه بمتاجر المجتمع؟ اكتب اسمه مثل «مزهرية».', 'What product should I look for in community shops?', 'لە فرۆشگاکانی کۆمەڵگا بەدوای چ بەرهەمێکدا دەگەڕێیت؟'),
    requests: tr('اكتب كلمة من الشغل اللي تدور عليه، أو تصفّح الطلبات المفتوحة. افتح الطلب وراجع المواصفات والموعد قبل تقديم عرضك كتاجر.', 'Name a job or browse open requests. Review details and deadlines before submitting a quote as a seller.', 'داواکارییە کراوەکان ببینە یان وشەیەک بنووسە. پێش پێشنیارکردنی نرخ وردەکاری و کات ببینە.'),
  };
  const next: Record<string, string> = { topic };
  if (!discover) next.ask = 'name';
  if (filters.governorate) next.gov = filters.governorate;
  if (filters.tech) next.tech = filters.tech;
  if (filters.design) next.design = '1';
  const summary = tr('أبحث ضمن ', 'Searching ', 'گەڕان لە ') + labels[topic] + ' · ' + details;
  return {
    ...base,
    text: !discover ? prompt[topic] : summary + (topic === 'stores'
      ? tr('\nافتح المتجر أو اضغط على رمز الرسالة لمراسلة البائع. تگدر تغيّر المحافظة أو التقنية هنا.', '\nOpen a store or use its message button. You can change the location or process here.', '\nفرۆشگا بکەرەوە یان پەیام بنێرە. دەتوانیت پارێزگا و جۆری چاپ بگۆڕیت.') : ''),
    ...(discover ? { discovery: { type: topic, term, ...filters } } : {}),
    links: topic === 'stores' ? [more, link('/chats?start=seller' + (term ? '&q=' + encodeURIComponent(term) : ''), tr('مراسلة بائع', 'Message seller', 'پەیام بۆ فرۆشیار'))] : [more],
    expects: wait(next),
    choices: topic === 'requests' ? choices('work', 'offers', 'menu') : choices('print', 'menu'),
  };
}
