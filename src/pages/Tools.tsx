/**
 * «احسب سعر طباعتك» — the print quote flow.
 *
 * WHAT CHANGED, AND WHY IT MATTERS MORE THAN THE SCREEN.
 *
 * The page this replaces asked the customer for the answer. It had three
 * fields — grams, hours, quantity — and multiplied them by a filament price.
 * A customer who knows how many grams their model weighs does not need a
 * calculator, and one who does not cannot use it. Worse, the material list was
 * built from products carrying a `net_weight`, and no filament product in the
 * catalogue carried one, so the page most visitors actually saw said «لا توجد
 * مواد مسجّلة» and stopped.
 *
 * So the question is turned around: the customer brings the FILE, and the
 * engine answers. Nothing is asked that the file can say.
 *
 * WHERE THE NUMBERS COME FROM, because this page is the one place a visitor
 * decides whether to believe them:
 *
 *   MEASURED    the volume, the surface area, the bounding box, the overhang.
 *               Integrals over the real triangles, computed on the Worker —
 *               shown under «ما يقوله الملف» as facts.
 *   MODELLED    walls, infill, support, minutes. A stated physical model with
 *               named coefficients (worker/lib/printQuote/geometryAdapter.ts).
 *
 * That split is why the price is shown as a RANGE and labelled «تقدير». §50
 * forbids presenting an estimate as a quote, and the engine enforces it by
 * refusing to emit equal range bounds for anything that is not `exact`. This
 * page never computes a price of its own — there is no arithmetic on money
 * here at all — so it cannot drift from the engine that has to defend it.
 *
 * TWO DOORS, ONE ENGINE. «أو من الملف» — the owner's own "or". A customer who
 * already knows they need 100 g of a particular filament in one or two colours
 * should not have to produce a file to be told a price, and sending them away
 * to find one is how they go and ask another shop. So there is a second mode,
 * `src/components/tools/GramsQuotePanel.tsx`, which asks for the WEIGHT.
 *
 * It is a different question, not a different price list: the grams route
 * builds a `PrintAnalysis` and hands it to the same `priceJob`, with the same
 * per-gram rate, the same material correction and the same minimum job that
 * this file path uses. tests/printQuoteGrams.test.ts holds the two together to
 * the dinar, because the day they disagree is the day the number a customer
 * was shown stops being the number the shop charges.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useCommunityAccess } from './community/access';
import { useAuth } from '../AuthContext';
import { useLanguage } from '../LanguageContext';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Box,
  Check,
  FileUp,
  ExternalLink,
  Layers,
  Link2,
  Loader2,
  RefreshCw,
  Ruler,
  Scale,
  Timer,
  Upload,
  Users,
} from 'lucide-react';
import { failureText } from '../lib/api';
import {
  formatDuration,
  formatGrams,
  formatMm,
  loadMaterials,
  loadPrinters,
  measureModel,
  quoteAnalysis,
  uploadModel,
  type AnalysisView,
  type GeometryView,
  type PublicQuoteView,
  type QuoteMaterial,
  type QuotePrinter,
  defaultMaterial,
  pricedFirst,
} from '../lib/printQuote';
import GramsQuotePanel from '../components/tools/GramsQuotePanel';
import { providerName, quoteByLink, type LinkQuoteResponse } from '../components/tools/linkQuoteApi';
import { useMoney } from '../CurrencyContext';
import { IconButton } from '../components/ui/Button';
import { StatusChip } from '../components/ui/Badge';

type Lang = 'ar' | 'en' | 'ckb';
type Quality = 'draft' | 'standard' | 'fine';
type Strength = 'light' | 'standard' | 'strong';

const ACCEPT = '.stl,.3mf,.obj,.step,.stp,.amf,.glb,.gltf';

const STRINGS = {
  ar: {
    stepFile: 'الملف',
    stepSettings: 'الإعدادات',
    stepPrice: 'السعر',
    dropHere: 'أفلت الملف هنا',
    updating: 'يجري تحديث السعر…',
    autoNote: 'يتحدّث السعر وحده عندما تغيّر أي إعداد.',
    hintDraft: 'طبقات أسمك: أسرع وأرخص، والسطح أخشن.',
    hintStandardQ: 'التوازن المعتاد بين نعومة السطح وزمن الطباعة.',
    hintFine: 'طبقات أرقّ: سطح أنعم وزمن أطول.',
    hintLight: 'جدران وحشوة أقل: للمجسمات والديكور.',
    hintStandardS: 'مناسبة لأغلب القطع.',
    hintStrong: 'جدران وحشوة أكثر: للقطع التي تتحمّل حملًا.',
    hintSupportsOn: 'تسند الأجزاء المعلّقة وتُزال بعد الطباعة.',
    hintSupportsOff: 'فقط إن كان المجسم لا يحتاجها.',
    increase: 'زيادة',
    decrease: 'إنقاص',
    title: 'احسب سعر طباعتك',
    lead: 'ارفع ملف المجسم، ونقيسه ونحسب لك تقديرًا للسعر.',
    pick: 'اختر ملف المجسم',
    formats: 'STL · 3MF · OBJ · STEP · AMF — حتى 40 ميغابايت',
    drop: 'أو اسحب الملف إلى هنا',
    change: 'ملف آخر',
    uploading: 'يجري الرفع…',
    measuring: 'يجري قياس المجسم…',
    pricing: 'يجري الحساب…',
    settings: 'إعدادات الطباعة',
    printer: 'الطابعة',
    material: 'المادة',
    quality: 'الدقة',
    strength: 'المتانة',
    quantity: 'عدد القطع',
    supports: 'دعامات',
    supportsOn: 'مفعّلة',
    supportsOff: 'بدون',
    draft: 'سريعة',
    standard: 'قياسية',
    fine: 'ناعمة',
    light: 'خفيفة',
    strongOpt: 'قوية',
    calculate: 'احسب السعر',
    recalc: 'أعد الحساب',
    fromFile: 'ما يقوله الملف',
    volume: 'الحجم الصلب',
    size: 'الأبعاد',
    triangles: 'المثلثات',
    parts: 'الأجزاء',
    overhang: 'المساحة المعلّقة',
    estimated: 'تقدير الطباعة',
    weight: 'وزن المادة',
    waste: 'منها هدر',
    time: 'زمن الطباعة',
    plates: 'عدد الألواح',
    layers: 'الطبقات',
    price: 'السعر التقديري',
    rangeNote: 'النطاق المتوقع',
    estimateBadge: 'تقدير — ليس عرض سعر نهائيًا',
    exactBadge: 'محسوب من تقطيع حقيقي',
    why: 'هذا تقدير لأن حساب المادة والزمن مبني على نموذج للطباعة، لا على تقطيع فعلي للملف. التاجر الذي سيطبع القطعة يعطيك السعر النهائي.',
    noPrice: 'بلا سعر بعد',
    insufficient: 'لا يمكن حساب سعر لهذه المادة بعد: لم يُسجَّل سعرها في المتجر. جرّب مادة أخرى أو أرسل طلبًا وسيسعّره التاجر.',
    unmeasured: 'ما لا يستطيع هذا التقدير قياسه',
    SUPPORT_PLACEMENT: 'موضع الدعامات الفعلي',
    SEAM_AND_TRAVEL: 'زمن التنقّل والخياطة',
    OPEN_MESH_VOLUME: 'حجم شبكة غير مغلقة',
    PART_COUNT: 'عدد الأجزاء المنفصلة',
    sendRequest: 'أرسل طلب طباعة إلى التجّار',
    sendNote: 'التجّار يرون المجسم ويقدّمون عروضهم — سعر نهائي من شخص سيطبعها فعلًا.',
    back: 'رجوع',
    warnHeavyOverhang: 'المجسم فيه مساحات معلّقة كثيرة، لذا كلفة الدعامات مرتفعة. تدوير القطعة قد يخفّض السعر.',
    warnNotWatertight: 'الشبكة غير مغلقة تمامًا، لذا الحجم المقاس قد لا يكون دقيقًا.',
    warnUnitAssumed: 'الصيغة لا تذكر وحدة القياس، فافترضنا الملّيمتر.',
    doesNotFit: 'المجسم أكبر من مساحة طباعة هذه الطابعة. اختر طابعة أكبر أو صغّر المقاس.',
    notMeasurable: 'لا يمكن قياس هذه الصيغة. ارفع STL أو 3MF.',
    zeroVolume: 'الملف لا يحتوي على مجسم مصمت يمكن قياسه.',
    modeFile: 'من ملف',
    modeGrams: 'من الغرامات',
    linkLabel: 'أو الصق رابط المجسم',
    linkHint: 'MakerWorld · Printables · Thingiverse',
    linkBad: 'هذا لا يبدو رابط مجسم. انسخ رابط صفحة المجسم كما هو.',
    linkUnresolved: (site: string, id: string) =>
      id
        ? `هذا المجسم رقم ${id} على ${site}. الموقع لا يعطينا وزن المجسم، فلا يمكن حساب السعر من الرابط وحده.`
        : `هذا رابط من ${site}. الموقع لا يعطينا وزن المجسم، فلا يمكن حساب السعر من الرابط وحده.`,
    linkDownload: 'نزّل الملف (STL أو 3MF) من الموقع',
    linkThenUpload: 'ثم ارفعه هنا',
    linkFromSite: 'الوزن من الموقع',
    linkMaterialOnly: 'السعر للمادة والتجهيز فقط: الموقع لم يذكر زمن الطباعة.',
    printerAllSame: 'السعر لا يعتمد على الطابعة حاليًا: كل الطابعات متطابقة في ما يدخل في الحساب (السرعة، التسخين، كلفة ساعة التشغيل).',
    printerSameAs: (names: string) =>
      `السعر هنا مطابق لـ ${names}: لا تختلف عنها حاليًا في أي شيء يدخل في الحساب (السرعة، التسخين، كلفة ساعة التشغيل).`,
    priceWas: (name: string, price: string) => `مع ${name}: ${price}`,
    priceSame: (name: string) => `السعر نفسه مع ${name}.`,
  },
  en: {
    stepFile: 'File',
    stepSettings: 'Settings',
    stepPrice: 'Price',
    dropHere: 'Drop the file here',
    updating: 'Updating the price…',
    autoNote: 'The price updates by itself when you change a setting.',
    hintDraft: 'Thicker layers: faster and cheaper, with a rougher surface.',
    hintStandardQ: 'The usual balance of surface finish and print time.',
    hintFine: 'Thinner layers: a smoother surface, a longer print.',
    hintLight: 'Fewer walls and less infill: for display pieces.',
    hintStandardS: 'Right for most parts.',
    hintStrong: 'More walls and infill: for parts that carry load.',
    hintSupportsOn: 'They hold up overhangs and are removed after printing.',
    hintSupportsOff: 'Only if the model does not need them.',
    increase: 'Increase',
    decrease: 'Decrease',
    title: 'Print price calculator',
    lead: 'Upload your model — we measure it and work out an estimate.',
    pick: 'Choose a model file',
    formats: 'STL · 3MF · OBJ · STEP · AMF — up to 40 MB',
    drop: 'or drop the file here',
    change: 'Different file',
    uploading: 'Uploading…',
    measuring: 'Measuring the model…',
    pricing: 'Working it out…',
    settings: 'Print settings',
    printer: 'Printer',
    material: 'Material',
    quality: 'Quality',
    strength: 'Strength',
    quantity: 'Quantity',
    supports: 'Supports',
    supportsOn: 'On',
    supportsOff: 'Off',
    draft: 'Draft',
    standard: 'Standard',
    fine: 'Fine',
    light: 'Light',
    strongOpt: 'Strong',
    calculate: 'Calculate',
    recalc: 'Recalculate',
    fromFile: 'What the file says',
    volume: 'Solid volume',
    size: 'Dimensions',
    triangles: 'Triangles',
    parts: 'Parts',
    overhang: 'Overhanging area',
    estimated: 'Print estimate',
    weight: 'Material',
    waste: 'of which waste',
    time: 'Print time',
    plates: 'Plates',
    layers: 'Layers',
    price: 'Estimated price',
    rangeNote: 'Expected range',
    estimateBadge: 'Estimate — not a final quote',
    exactBadge: 'From a real slice',
    why: 'This is an estimate because the material and time come from a printing model, not from slicing your file. The merchant who prints it gives you the final price.',
    noPrice: 'no price yet',
    insufficient: 'This material has no price in the shop yet, so it cannot be costed. Try another material, or send a request and a merchant will price it.',
    unmeasured: 'What this estimate cannot measure',
    SUPPORT_PLACEMENT: 'Where supports actually land',
    SEAM_AND_TRAVEL: 'Travel and seam time',
    OPEN_MESH_VOLUME: 'Volume of an open mesh',
    PART_COUNT: 'Number of separate bodies',
    sendRequest: 'Send a print request to merchants',
    sendNote: 'Merchants see the model and bid — a final price from someone who will actually print it.',
    back: 'Back',
    warnHeavyOverhang: 'This model overhangs a lot, so support costs are high. Rotating it may lower the price.',
    warnNotWatertight: 'The mesh is not fully closed, so the measured volume may not be exact.',
    warnUnitAssumed: 'The format states no unit, so millimetres were assumed.',
    doesNotFit: 'The model is larger than this printer can build. Pick a larger printer or scale it down.',
    notMeasurable: 'This format cannot be measured. Upload an STL or 3MF.',
    zeroVolume: 'The file contains no solid body to measure.',
    modeFile: 'From a file',
    modeGrams: 'By grams',
    linkLabel: 'or paste a model link',
    linkHint: 'MakerWorld · Printables · Thingiverse',
    linkBad: 'That does not look like a model link. Copy the model page’s address as it is.',
    linkUnresolved: (site: string, id: string) =>
      id
        ? `This is model ${id} on ${site}. The site does not share the model’s weight, so a price cannot be worked out from the link alone.`
        : `This is a ${site} link. The site does not share the model’s weight, so a price cannot be worked out from the link alone.`,
    linkDownload: 'Download the file (STL or 3MF) from the site',
    linkThenUpload: 'then upload it here',
    linkFromSite: 'Weight from the site',
    linkMaterialOnly: 'Material and handling only: the site gave no print time.',
    printerAllSame: 'The price does not depend on the printer right now: every printer is identical in what the price is built from (speed, warm-up, the machine-hour cost).',
    printerSameAs: (names: string) =>
      `This price is the same as on ${names}: they do not differ right now in anything the price is built from (speed, warm-up, the machine-hour cost).`,
    priceWas: (name: string, price: string) => `On ${name}: ${price}`,
    priceSame: (name: string) => `The same price as on ${name}.`,
  },
  ckb: {
    stepFile: 'فایل',
    stepSettings: 'ڕێکخستن',
    stepPrice: 'نرخ',
    dropHere: 'فایلەکە لێرە دابنێ',
    updating: 'نرخەکە نوێ دەکرێتەوە…',
    autoNote: 'کاتێک ڕێکخستنێک دەگۆڕیت، نرخەکە خۆی نوێ دەبێتەوە.',
    hintDraft: 'چینی ئەستوورتر: خێراتر و هەرزانتر، ڕووکاری زبرتر.',
    hintStandardQ: 'هاوسەنگیی ئاسایی نێوان نەرمیی ڕووکار و کاتی چاپ.',
    hintFine: 'چینی تەنکتر: ڕووکاری نەرمتر و کاتی درێژتر.',
    hintLight: 'دیوار و پڕکردنەوەی کەمتر: بۆ پارچەی نمایشی.',
    hintStandardS: 'گونجاوە بۆ زۆربەی پارچەکان.',
    hintStrong: 'دیوار و پڕکردنەوەی زیاتر: بۆ ئەو پارچانەی بار هەڵدەگرن.',
    hintSupportsOn: 'بەشە هەڵواسراوەکان ڕادەگرن و دوای چاپ لادەبرێن.',
    hintSupportsOff: 'تەنها ئەگەر مۆدێلەکە پێویستی پێیان نەبێت.',
    increase: 'زیادکردن',
    decrease: 'کەمکردنەوە',
    title: 'ژمێرەری نرخی چاپ',
    lead: 'فایلی مۆدێلەکەت باربکە، دەیپێوین و خەمڵاندنێکی نرخت بۆ دەکەین.',
    pick: 'فایلی مۆدێل هەڵبژێرە',
    formats: 'STL · 3MF · OBJ · STEP · AMF — تا ٤٠ مێگابایت',
    drop: 'یان فایلەکە بێنە ئێرە',
    change: 'فایلێکی تر',
    uploading: 'بارکردن…',
    measuring: 'پێوانی مۆدێل…',
    pricing: 'ژمێرین…',
    settings: 'ڕێکخستنی چاپ',
    printer: 'چاپکەر',
    material: 'ماددە',
    quality: 'وردی',
    strength: 'بەهێزی',
    quantity: 'ژمارەی پارچە',
    supports: 'پاڵپشت',
    supportsOn: 'کارا',
    supportsOff: 'بێ',
    draft: 'خێرا',
    standard: 'ئاسایی',
    fine: 'ناسک',
    light: 'سووک',
    strongOpt: 'بەهێز',
    calculate: 'نرخ بژمێرە',
    recalc: 'دووبارە بژمێرە',
    fromFile: 'ئەوەی فایلەکە دەیڵێت',
    volume: 'قەبارەی ڕەق',
    size: 'ڕەهەندەکان',
    triangles: 'سێگۆشەکان',
    parts: 'بەشەکان',
    overhang: 'ڕووبەری هەڵواسراو',
    estimated: 'خەمڵاندنی چاپ',
    weight: 'ماددە',
    waste: 'لەوانە بەفیڕۆدان',
    time: 'کاتی چاپ',
    plates: 'ژمارەی پلێت',
    layers: 'چینەکان',
    price: 'نرخی خەمڵێنراو',
    rangeNote: 'مەودای چاوەڕوانکراو',
    estimateBadge: 'خەمڵاندن — نرخی کۆتایی نییە',
    exactBadge: 'لە پارچەکردنی ڕاستەقینەوە',
    why: 'ئەمە خەمڵاندنە چونکە ماددە و کات لە مۆدێلێکی چاپەوە دێن، نەک لە پارچەکردنی ڕاستەقینەی فایلەکەت. ئەو بازرگانەی دەیچاپێت نرخی کۆتاییت پێدەدات.',
    noPrice: 'هێشتا بێ نرخ',
    insufficient: 'ئەم ماددەیە هێشتا نرخی لە فرۆشگادا نییە، بۆیە ناژمێردرێت. ماددەیەکی تر تاقی بکەرەوە، یان داواکاری بنێرە و بازرگان نرخی دەکات.',
    unmeasured: 'ئەوەی ئەم خەمڵاندنە ناتوانێت بیپێوێت',
    SUPPORT_PLACEMENT: 'شوێنی ڕاستەقینەی پاڵپشتەکان',
    SEAM_AND_TRAVEL: 'کاتی گواستنەوە و دروو',
    OPEN_MESH_VOLUME: 'قەبارەی تۆڕی کراوە',
    PART_COUNT: 'ژمارەی بەشە جیاکان',
    sendRequest: 'داواکاری چاپ بنێرە بۆ بازرگانان',
    sendNote: 'بازرگانان مۆدێلەکە دەبینن و نرخ دەدەن — نرخی کۆتایی لە کەسێکەوە کە بەڕاستی دەیچاپێت.',
    back: 'گەڕانەوە',
    warnHeavyOverhang: 'ئەم مۆدێلە زۆر هەڵواسراوە، بۆیە تێچووی پاڵپشت بەرزە. سووڕاندنەوەی لەوانەیە نرخ کەم بکاتەوە.',
    warnNotWatertight: 'تۆڕەکە بە تەواوی داخراو نییە، بۆیە قەبارەی پێوراو لەوانەیە ورد نەبێت.',
    warnUnitAssumed: 'فۆرماتەکە یەکەی پێوان ناڵێت، بۆیە میلیمەتر وەرگیرا.',
    doesNotFit: 'مۆدێلەکە لە ڕووبەری چاپی ئەم چاپکەرە گەورەترە. چاپکەرێکی گەورەتر هەڵبژێرە یان بچووکی بکەرەوە.',
    notMeasurable: 'ئەم فۆرماتە ناپێورێت. STL یان 3MF باربکە.',
    zeroVolume: 'فایلەکە هیچ جەستەیەکی ڕەقی تێدا نییە بۆ پێوان.',
    modeFile: 'لە فایلەوە',
    modeGrams: 'بە گرام',
    // Every sentence is Sorani (CLAUDE.md, DECISIONS row 183: a ckb slot
    // never carries a copy of the Arabic). Site names stay as they are.
    linkLabel: 'یان بەستەری مۆدێل دابنێ',
    linkHint: 'MakerWorld · Printables · Thingiverse',
    linkBad: 'ئەمە وەک بەستەری مۆدێل نییە. بەستەری پەڕەی مۆدێلەکە وەک خۆی کۆپی بکە.',
    linkUnresolved: (site: string, id: string) =>
      id
        ? `ئەمە مۆدێلی ژمارە ${id} ـە لە ${site}دا. ماڵپەڕەکە کێشی مۆدێلەکەمان پێنادات، بۆیە تەنها لە بەستەرەکەوە نرخ ناژمێردرێت.`
        : `ئەمە بەستەرێکە لە ${site}دا. ماڵپەڕەکە کێشی مۆدێلەکەمان پێنادات، بۆیە تەنها لە بەستەرەکەوە نرخ ناژمێردرێت.`,
    linkDownload: 'فایلەکە (STL یان 3MF) لە ماڵپەڕەکە دابەزێنە',
    linkThenUpload: 'پاشان لێرە باری بکە',
    linkFromSite: 'کێش لە ماڵپەڕەکەوە',
    linkMaterialOnly: 'نرخەکە تەنها بۆ ماددە و ئامادەکارییە: ماڵپەڕەکە کاتی چاپی نەگوتووە.',
    printerAllSame: 'ئێستا نرخەکە بە گۆڕینی چاپکەر ناگۆڕێت: هەموو چاپکەرەکان لەوەی دەچێتە ناو ژمێرینەوە وەک یەکن (خێرایی، گەرمکردنەوە، تێچووی کاتژمێرێک کارکردن).',
    printerSameAs: (names: string) =>
      `ئەم نرخە وەک نرخی ${names} وایە: ئێستا لە هیچ شتێکی ناو ژمێرینەکەدا جیاواز نین (خێرایی، گەرمکردنەوە، تێچووی کاتژمێرێک کارکردن).`,
    priceWas: (name: string, price: string) => `لەگەڵ ${name}: ${price}`,
    priceSame: (name: string) => `هەمان نرخ لەگەڵ ${name}.`,
  },
} as const;

/** Server refusal codes → the one sentence a customer can act on. */
const REFUSAL_KEY: Record<string, keyof (typeof STRINGS)['ar']> = {
  DOES_NOT_FIT: 'doesNotFit',
  NOT_MEASURABLE: 'notMeasurable',
  ZERO_VOLUME: 'zeroVolume',
};

export default function Tools() {
  const { money } = useMoney();
  const navigate = useNavigate();
  const { lang, dir } = useLanguage();
  const L = (lang in STRINGS ? lang : 'ar') as Lang;
  const s = STRINGS[L];
  const Back = dir === 'rtl' ? ArrowRight : ArrowLeft;

  /**
   * WHICH QUESTION THE VISITOR IS ASKING. «أو من الملف» is the owner's own
   * "or", so it is a choice made once at the top rather than a field buried in
   * a form — the two modes need different inputs and say different things
   * about what the answer covers, and a single form pretending to do both
   * would have to leave half its boxes meaningless in either case.
   */
  const [mode, setMode] = useState<'file' | 'grams'>('file');

  const [printers, setPrinters] = useState<QuotePrinter[]>([]);
  const [materials, setMaterials] = useState<QuoteMaterial[]>([]);
  const [catalogError, setCatalogError] = useState('');

  const [file, setFile] = useState<File | null>(null);
  const [analysisId, setAnalysisId] = useState('');
  const [printerId, setPrinterId] = useState('');
  const [materialId, setMaterialId] = useState('');
  const [quality, setQuality] = useState<Quality>('standard');
  const [strength, setStrength] = useState<Strength>('standard');
  const [supports, setSupports] = useState(true);
  const [quantity, setQuantity] = useState(1);

  const [stage, setStage] = useState<'idle' | 'uploading' | 'measuring' | 'pricing'>('idle');
  const [error, setError] = useState('');
  const [analysis, setAnalysis] = useState<AnalysisView | null>(null);
  const [geometry, setGeometry] = useState<GeometryView | null>(null);
  const [quote, setQuote] = useState<PublicQuoteView | null>(null);

  const fileInput = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  /**
   * THE MOMENT THE FILE LANDS, SHOWN AS A MOMENT.
   *
   * «ما في انميشن لما تختار الملف». Picking a model used to change almost
   * nothing on screen: the row swapped to a filename, and then the page sat
   * still for however long a thirty-megabyte 3MF takes on a phone connection
   * with no sign that anything was happening — and when the upload finally
   * finished, the only confirmation was a twelve-pixel tick that had quietly
   * appeared beside the file size. A customer who is not sure their file was
   * accepted picks it again, which starts a second upload.
   *
   * So the row now says which of the three states it is in — chosen, going up,
   * accepted — and the third one ANNOUNCES itself for a second and a half
   * before settling back, because an acceptance that was never visible is the
   * same as no acceptance at all.
   */
  const [justAccepted, setJustAccepted] = useState(false);
  useEffect(() => {
    if (!analysisId) return;
    setJustAccepted(true);
    const t = setTimeout(() => setJustAccepted(false), 1600);
    return () => clearTimeout(t);
  }, [analysisId]);

  useEffect(() => {
    const ac = new AbortController();
    Promise.all([loadPrinters(ac.signal), loadMaterials(ac.signal)])
      .then(([p, m]) => {
        setPrinters(p);
        setMaterials(m);
        if (p.length && !printerId) setPrinterId(p[0].id);
        if (m.length && !materialId) setMaterialId(defaultMaterial(m)?.id ?? m[0].id);
      })
      .catch((e) => !ac.signal.aborted && setCatalogError(failureText(e, s.back)));
    return () => ac.abort();
    // The catalogue is fetched once; the ids are seeded only when empty.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const printer = printers.find((p) => p.id === printerId) ?? null;

  /**
   * Only the materials this machine can actually run.
   *
   * A machine that cannot take ABS is not a cheaper way to print ABS — it is
   * not an option, and offering it produces a quote for a job nobody can
   * deliver. The same rule the engine applies server-side (§28), applied here
   * so the customer never picks a combination that will be refused.
   */
  const usableMaterials = useMemo(() => {
    if (!printer) return pricedFirst(materials);
    const allowed = new Set(printer.materials.map((t) => t.toUpperCase()));
    return pricedFirst(materials.filter((m) => allowed.has(m.material_type.toUpperCase())));
  }, [materials, printer]);
  /** The name as the spool says it, and «no price yet» beside one the shop cannot cost today. */
  const materialLabel = (m: QuoteMaterial) => (m.priced === false ? `${m.name || m.material_type} — ${s.noPrice}` : m.name || m.material_type);

  useEffect(() => {
    if (!usableMaterials.length) {
      // Nothing this machine can run: there is no price to wait for, so the
      // old one must not sit under «يجري تحديث السعر» indefinitely.
      setAutoRecalc(false);
      return;
    }
    if (!usableMaterials.some((m) => m.id === materialId)) setMaterialId(defaultMaterial(usableMaterials)?.id ?? usableMaterials[0].id);
  }, [usableMaterials, materialId]);

  /** A settings change invalidates the answer — it must not sit there looking
   *  current while it describes the previous choice. */
  const invalidate = useCallback(() => {
    setAnalysis(null);
    setGeometry(null);
    setQuote(null);
    setError('');
  }, []);

  /**
   * ONE UPLOAD SPEAKS AT A TIME. A second file dropped while the first was
   * still going up used to let the FIRST upload finish last: its analysis id
   * landed under the second file's name, its `finally` flipped the page back
   * to idle while the second was still uploading, and the price computed next
   * was the wrong model's. Every pick takes a ticket; only the newest ticket
   * may write the analysis, the error or the stage.
   */
  const pickSeq = useRef(0);
  const pickFile = useCallback(
    async (chosen: File) => {
      const seq = ++pickSeq.current;
      invalidate();
      setStale(null);
      setAutoRecalc(false);
      setFile(chosen);
      setAnalysisId('');
      setStage('uploading');
      setError('');
      try {
        const up = await uploadModel(chosen);
        if (seq === pickSeq.current) setAnalysisId(up.analysis_id);
      } catch (e) {
        if (seq === pickSeq.current) setError(failureText(e, s.uploading));
      } finally {
        if (seq === pickSeq.current) setStage('idle');
      }
    },
    [invalidate, s.uploading]
  );

  // A different analysis is a different model: nothing computed for the last
  // one may stay on screen under this one's name.
  useEffect(() => {
    invalidate();
  }, [analysisId, invalidate]);

  const calculate = useCallback(async () => {
    if (!analysisId || !printerId || !materialId) return;
    // A press of the button during the settle wait IS that reprice: the timer
    // must not send the same job a second time afterwards.
    setAutoRecalc(false);
    invalidate();
    setStage('measuring');
    // The measure and the price land TOGETHER: setting the measure first made
    // the price card vanish for the whole pricing call of every reprice.
    let measured: { analysis: AnalysisView; geometry: GeometryView } | null = null;
    try {
      measured = await measureModel(analysisId, {
        printer_model_id: printerId,
        material_id: materialId,
        quality_id: quality,
        strength_id: strength,
        supports,
        quantity,
      });
      setStage('pricing');
      const priced = await quoteAnalysis(analysisId);
      setAnalysis(measured.analysis);
      setGeometry(measured.geometry);
      setQuote(priced.quote);
    } catch (e) {
      scrollToPrice.current = false;
      // A refused price still leaves the measured facts worth showing.
      if (measured) {
        setAnalysis(measured.analysis);
        setGeometry(measured.geometry);
      }
      const code = (e as { code?: string } | null)?.code ?? '';
      const key = REFUSAL_KEY[code];
      setError(key ? (s[key] as string) : failureText(e, s.measuring));
    } finally {
      setStage('idle');
    }
  }, [analysisId, printerId, materialId, quality, strength, supports, quantity, invalidate, s]);

  const busy = stage !== 'idle';

  /**
   * «مهما اخترت الطابعة لا يغير من حساب السعر» — A PRINTER CHANGE THE CUSTOMER
   * CAN SEE.
   *
   * Changing the printer used to wipe the price and wait for another press of
   * «احسب السعر», so the customer compared a number with a memory of one. Now a
   * printer change on a priced model prices it again straight away and keeps
   * the previous printer's figure beside the new one — for exactly the same
   * job (same model, material, quality, strength, supports and quantity), or
   * not at all. The comparison is only ever two numbers the engine produced.
   */
  const jobKey = `${analysisId}|${materialId}|${quality}|${strength}|${supports}|${quantity}`;
  const [comparison, setComparison] = useState<{ name: string; price: number; jobKey: string } | null>(null);
  const [autoRecalc, setAutoRecalc] = useState(false);
  useEffect(() => {
    if (!autoRecalc || busy || !analysisId || !printerId) return;
    // A printer that cannot run the current material swaps it first (the
    // effect above); price only once the pair is one this machine can take.
    if (!usableMaterials.some((m) => m.id === materialId)) return;
    // SETTLE FIRST. Three taps on the quantity stepper are one decision, not
    // three measure calls (the route allows 40 an hour): every settings change
    // gives `calculate` a new identity and so restarts this timer.
    const t = setTimeout(() => {
      setAutoRecalc(false);
      void calculate();
    }, 600);
    return () => clearTimeout(t);
  }, [autoRecalc, busy, analysisId, printerId, usableMaterials, materialId, calculate]);

  /**
   * «غيّرت الدقة فاختفى السعر». Every setting used to wipe the answer and wait
   * for another press of «احسب السعر», so the page collapsed and the customer
   * compared a number with a memory of one. Once a model has been priced, a
   * setting change now prices it again by itself, and while that runs the last
   * answer stays where it was — dimmed, `aria-busy`, and labelled «يجري تحديث
   * السعر» — so it never sits there looking current, and nothing jumps.
   */
  const [stale, setStale] = useState<{
    analysis: AnalysisView | null;
    geometry: GeometryView | null;
    quote: PublicQuoteView | null;
  } | null>(null);
  const changeSetting = (apply: () => void) => {
    const priced = analysis !== null || quote !== null;
    if (priced) setStale({ analysis, geometry, quote });
    apply();
    invalidate();
    if (priced || stale) setAutoRecalc(true);
  };
  useEffect(() => {
    if (stage === 'idle' && !autoRecalc) setStale(null);
  }, [stage, autoRecalc]);
  const fresh = analysis !== null || quote !== null || geometry !== null;
  const repricing = !fresh && stale !== null && (autoRecalc || busy);
  const view = fresh ? { analysis, geometry, quote } : repricing ? stale : null;

  /** The first price of a model is often below the fold on a phone: bring it
   *  into view once, when the customer pressed the button for it. */
  const priceRef = useRef<HTMLElement>(null);
  const scrollToPrice = useRef(false);
  useEffect(() => {
    if (!quote || !scrollToPrice.current) return;
    scrollToPrice.current = false;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    priceRef.current?.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
  }, [quote]);

  /**
   * WHEN THE PRINTER GENUINELY CANNOT MOVE THIS PRICE, SAY SO. `price_group`
   * comes from the Worker: printers sharing one are identical in every input
   * the engine prices one piece in one material with (speed, warm-up, the
   * machine-hour cost), so they quote to the same dinar. On the live catalogue
   * most do — no model carries its own purchase economics yet — and a screen
   * that let the customer keep switching printers in search of a difference
   * that cannot exist would be the bug the owner reported, only quieter. With
   * more than one piece the build volume decides the plates, so no claim.
   */
  const printerHonesty = useMemo(() => {
    if (!printer?.price_group || quantity !== 1) return '';
    const groups = new Set(printers.map((p) => p.price_group ?? p.id));
    if (groups.size === 1 && printers.length > 1) return s.printerAllSame;
    const twins = printers.filter((p) => p.id !== printer.id && p.price_group === printer.price_group);
    if (!twins.length) return '';
    const names = twins.slice(0, 3).map((p) => p.model).join(L === 'en' ? ', ' : '، ') + (twins.length > 3 ? '…' : '');
    return s.printerSameAs(names);
  }, [printer, printers, quantity, s, L]);

  // ---------------------------------------------------------------- a link
  const { access: communityAccess } = useCommunityAccess();
  /** /requests closes with Levo Community (docs/DECISIONS.md); only an explicit
   *  refusal hides the way there — an answer still on its way does not. */
  const requestsClosed = communityAccess?.may_enter === false;
  const { user } = useAuth();
  /** The wizard needs an account. A guest signs in first and comes back to
   *  /requests with the link still filled in: router state does not survive
   *  the sign-in, so the link rides in `?link=` (read by Requests.tsx). */
  const sendLinkAsRequest = (url: string) => {
    if (user) navigate('/requests', { state: { printLink: url } });
    else navigate(`/auth?next=${encodeURIComponent(`/requests?link=${encodeURIComponent(url)}`)}`);
  };
  const [linkUrl, setLinkUrl] = useState('');
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkError, setLinkError] = useState('');
  const [linkResult, setLinkResult] = useState<(LinkQuoteResponse & { pricedFor: string }) | null>(null);
  const linkSeq = useRef(0);
  const checkLink = useCallback(async () => {
    const url = linkUrl.trim();
    if (!url) return;
    const seq = ++linkSeq.current;
    setLinkBusy(true);
    setLinkError('');
    setLinkResult(null);
    try {
      const r = await quoteByLink({ url, printer_model_id: printerId, material_id: materialId });
      if (seq === linkSeq.current) setLinkResult({ ...r, pricedFor: `${printerId}|${materialId}` });
    } catch (e) {
      if (seq !== linkSeq.current) return;
      const code = (e as { code?: string } | null)?.code ?? '';
      setLinkError(code === 'BAD_URL' ? s.linkBad : failureText(e, s.pricing));
    } finally {
      if (seq === linkSeq.current) setLinkBusy(false);
    }
  }, [linkUrl, printerId, materialId, s]);
  /** The first leg on its own: it is the only one that runs before the
   *  Calculate button exists, so it is the only one with nowhere else to show
   *  itself. Measuring and pricing already have that button's spinner. */
  const uploading = stage === 'uploading';
  const shownAnalysis = view?.analysis ?? null;
  const shownGeometry = view?.geometry ?? null;
  const shownQuote = view?.quote ?? null;
  const totalGrams = shownAnalysis?.materials.reduce((n, m) => n + m.grams, 0) ?? 0;
  const wasteGrams = shownAnalysis?.materials.reduce((n, m) => n + m.wasteGrams, 0) ?? 0;
  const totalMinutes = shownAnalysis
    ? shownAnalysis.plate_count * (shownAnalysis.print_minutes_per_plate + shownAnalysis.preparation_minutes)
    : 0;

  /** Where the customer is: 1 the file, 2 the settings, 3 a price on screen. */
  const step = !analysisId ? 1 : shownQuote ? 3 : 2;
  const qualityHint = { draft: s.hintDraft, standard: s.hintStandardQ, fine: s.hintFine }[quality];
  const strengthHint = { light: s.hintLight, standard: s.hintStandardS, strong: s.hintStrong }[strength];

  return (
    <div className="w-full pb-28 text-text-secondary min-h-screen" dir={dir}>
      <header className="sticky top-0 z-40 bg-canvas border-b border-border-subtle px-4 py-3 flex items-center gap-3">
        <IconButton label={s.back} onClick={() => { navigate(-1); }} icon={<Back className="w-5 h-5" />} className="-m-2" />
        <h1 className="text-text-primary font-semibold text-[17px] tracking-tight">{s.title}</h1>
      </header>

      <div className="px-4 pt-5 max-w-2xl mx-auto space-y-5">
        {/*
          The two doors, side by side and equal. Not a link and not a tucked-away
          "advanced" toggle: a customer who knows their weight and a customer who
          holds a file are both ordinary, and hiding either question behind the
          other is how one of them decides the calculator is not for them.
        */}
        <div role="group" aria-label={s.title} className="grid grid-cols-2 gap-0.5 rounded-full lv-well border border-border-subtle p-0.5">
          {([
            { value: 'file' as const, label: s.modeFile, Icon: FileUp },
            { value: 'grams' as const, label: s.modeGrams, Icon: Scale },
          ]).map((o) => (
            <button
              key={o.value}
              type="button"
              aria-pressed={mode === o.value}
              onClick={() => setMode(o.value)}
              className={`h-11 rounded-full border text-[13px] leading-snug flex items-center justify-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${
                mode === o.value ? 'border-border-subtle bg-surface-raised text-text-primary font-medium shadow-1' : 'border-transparent text-text-secondary hover:text-text-primary'
              }`}
            >
              <o.Icon className="w-4 h-4" aria-hidden />
              {o.label}
            </button>
          ))}
        </div>

        {catalogError && <Notice tone="error">{catalogError}</Notice>}

        {mode === 'grams' ? (
          /* The catalogue is already loaded above, so the weight form reuses it
             rather than fetching the same two lists a second time. */
          <GramsQuotePanel
            printers={printers}
            materials={materials}
            onSendRequest={requestsClosed ? undefined : () => navigate('/requests')}
          />
        ) : (
          <>
        {/* WHERE AM I. Three steps the customer can see the end of, so the
            empty page reads as «step 1 of 3», not as a form with no bottom. */}
        <div className="space-y-2.5">
          <p className="text-text-secondary text-[13px] leading-relaxed">{s.lead}</p>
          <StepRail current={step} labels={[s.stepFile, s.stepSettings, s.stepPrice]} />
        </div>

        {/* ---------------------------------------------------------- 1. file */}
        <section
          onDragOver={(e) => {
            // Mid-upload the drop target is shut: a second file would race the
            // first (see `pickSeq`), and the buttons are disabled for the same reason.
            if (busy || !e.dataTransfer.types.includes('Files')) return;
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            if (busy) return;
            const dropped = e.dataTransfer.files?.[0];
            if (dropped) void pickFile(dropped);
          }}
          className={`lv-surface transition-colors duration-300 motion-reduce:transition-none ${
            dragging ? 'border-gold bg-gold/5' : justAccepted ? 'border-emerald-500/60 bg-emerald-500/[0.04]' : ''
          }`}
        >
          {/* Opened by the visible «اختر ملف المجسم» buttons, never reached on its own: out of the tab order (an
              invisible stop), and named like the buttons for a reader that lands on it (Lighthouse label). */}
          <input
            ref={fileInput}
            type="file"
            accept={ACCEPT}
            aria-label={s.pick}
            tabIndex={-1}
            className="sr-only"
            onChange={(e) => {
              const chosen = e.target.files?.[0];
              e.target.value = '';
              if (chosen) void pickFile(chosen);
            }}
          />
          {file ? (
            <div className="p-4 flex items-center gap-3">
              {/* The tile carries the state, because it is the one thing on the
                  row big enough to notice out of the corner of an eye. */}
              <span
                className={`w-11 h-11 rounded-md border grid place-items-center shrink-0 transition-colors duration-300 motion-reduce:transition-none ${
                  uploading
                    ? 'bg-gold/10 border-gold/40'
                    : analysisId
                      ? 'bg-emerald-500/10 border-emerald-500/40'
                      : 'bg-surface-raised border-border-subtle'
                }`}
              >
                {uploading ? (
                  <Loader2 className="w-5 h-5 text-gold animate-spin motion-reduce:animate-none" aria-hidden />
                ) : analysisId ? (
                  <Check
                    className={`w-5 h-5 text-emerald-400 transition-transform duration-300 motion-reduce:transition-none ${
                      justAccepted ? 'scale-125' : 'scale-100'
                    }`}
                    aria-hidden
                  />
                ) : (
                  <Box className="w-5 h-5 text-gold" aria-hidden />
                )}
              </span>
              <div className="min-w-0 flex-1" aria-live="polite">
                <p className="text-text-primary text-[13px] font-medium truncate" dir="ltr">{file.name}</p>
                {/* WHAT IT SAYS WHILE IT IS WORKING. `s.uploading` already
                    exists in all three languages — this screen showed it only
                    on the Calculate button, which is not rendered yet while the
                    first upload is still going. */}
                {uploading ? (
                  <p className="text-gold text-[11px]">{s.uploading}</p>
                ) : (
                  <p className="text-text-muted text-[11px] tabular-nums" dir="ltr">
                    {(file.size / 1024 / 1024).toFixed(1)} MB
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => fileInput.current?.click()}
                disabled={busy}
                className="lv-button lv-button-ghost lv-button-sm"
              >
                {s.change}
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => fileInput.current?.click()}
              disabled={busy}
              className="block w-full p-3 text-center disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus rounded-[inherit]"
            >
              {/* A dashed well inside the card: the shape every visitor already
                  reads as «put a file here», on a phone as much as on a desktop. */}
              <span
                className={`flex flex-col items-center gap-2 rounded-md border border-dashed px-4 py-8 transition-colors duration-200 motion-reduce:transition-none ${
                  dragging ? 'border-gold' : 'border-[var(--clay-field)]'
                }`}
              >
                <span className="w-14 h-14 rounded-full lv-well grid place-items-center">
                  <FileUp className="w-6 h-6 text-gold" aria-hidden />
                </span>
                <span className="text-text-primary text-[15px] font-semibold mt-1">{dragging ? s.dropHere : s.pick}</span>
                <span className="text-text-muted text-[11px]" dir="ltr">{s.formats}</span>
                <span className="text-text-muted text-[11px] hidden sm:block">{s.drop}</span>
              </span>
            </button>
          )}
        </section>

        {/* -------------------------------------------------- 1b. or a link
            «خيار الرابط». A customer often holds a MakerWorld / Printables /
            Thingiverse link rather than a file. The Worker reads the link and,
            when the owner configured that site's API and it gives a weight,
            prices it on the grams engine. Otherwise — the default today — the
            screen says which model it is and why there is no price, and
            offers the two real ways on: download it and upload it here, or
            send it to merchants as a print request (only while that is open). */}
        {!file && (
          <section className="lv-surface p-4 space-y-3" data-link-door>
            <label htmlFor="tools-link" className="flex items-center gap-2 text-[13px] text-text-secondary">
              <Link2 className="w-4 h-4 text-gold" aria-hidden />
              {s.linkLabel}
            </label>
            <div className="flex gap-2">
              <input
                className="lv-input min-w-0 flex-1 text-[13px]"
                id="tools-link"
                type="url"
                inputMode="url"
                dir="ltr"
                autoComplete="off"
                value={linkUrl}
                onChange={(e) => {
                  setLinkUrl(e.target.value);
                  setLinkResult(null);
                  setLinkError('');
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void checkLink();
                  }
                }}
                placeholder="https://makerworld.com/…"
              />
              <button
                type="button"
                onClick={() => void checkLink()}
                disabled={linkBusy || !linkUrl.trim()}
                className="lv-button lv-button-primary shrink-0"
              >
                {linkBusy ? <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none" aria-hidden /> : null}
                {linkBusy ? s.pricing : s.calculate}
              </button>
            </div>
            <p className="text-text-muted text-[11px]" dir="ltr">{s.linkHint}</p>

            {linkError && <Notice tone="error">{linkError}</Notice>}

            {linkResult && linkResult.quote === null && (
              <div className="space-y-3" data-link-unresolved>
                <p className="text-text-secondary text-[12.5px] leading-relaxed">
                  {s.linkUnresolved(providerName(linkResult.link.provider, linkResult.link.host), linkResult.link.external_id)}
                </p>
                <div className="grid gap-2">
                  <a
                    href={linkResult.link.canonical_url}
                    target="_blank"
                    rel="noopener noreferrer nofollow"
                    className="lv-button lv-button-secondary"
                  >
                    <ExternalLink className="w-4 h-4 text-gold" aria-hidden />
                    {s.linkDownload}
                  </a>
                  <button
                    type="button"
                    onClick={() => fileInput.current?.click()}
                    className="lv-button lv-button-secondary"
                  >
                    <FileUp className="w-4 h-4 text-gold" aria-hidden />
                    {s.linkThenUpload}
                  </button>
                  {!requestsClosed && (
                    <button
                      type="button"
                      onClick={() => sendLinkAsRequest(linkResult.link.canonical_url)}
                      className="lv-button lv-button-secondary"
                      data-link-as-request
                    >
                      <Users className="w-4 h-4 text-gold" aria-hidden />
                      {s.sendRequest}
                    </button>
                  )}
                </div>
              </div>
            )}

            {linkResult && linkResult.quote !== null && (
              <div className="space-y-3" data-link-priced>
                {linkResult.info.name && <p className="text-text-primary text-[13px] font-medium truncate">{linkResult.info.name}</p>}
                <div className="-mx-4 divide-y divide-border-subtle border-y border-border-subtle">
                <Field label={s.printer}>
                  <Select
                    label={s.printer}
                    value={printerId}
                    onChange={setPrinterId}
                    disabled={linkBusy}
                    options={printers.map((p) => ({ value: p.id, label: `${p.manufacturer} ${p.model}` }))}
                  />
                </Field>
                <Field label={s.material}>
                  <Select
                    label={s.material}
                    value={materialId}
                    onChange={setMaterialId}
                    disabled={linkBusy}
                    options={usableMaterials.map((m) => ({ value: m.id, label: materialLabel(m) }))}
                  />
                </Field>
                </div>
                {linkResult.quote.confidence === 'insufficient' ? (
                  <Notice tone="warn">{s.insufficient}</Notice>
                ) : (
                  <div className="lv-well rounded-md p-4">
                    <p className="text-[11px] text-text-muted">
                      {s.linkFromSite}: <span dir="ltr" className="tabular-nums text-text-secondary">{formatGrams(linkResult.grams_total ?? 0)}</span>
                    </p>
                    <p className="text-text-primary font-bold text-[26px] leading-tight mt-1 tabular-nums" dir="ltr" data-link-price>
                      {money(linkResult.quote.price_iqd)}
                    </p>
                    {linkResult.covers?.material_only && (
                      <p className="text-amber-300/90 text-[11px] leading-relaxed mt-2">{s.linkMaterialOnly}</p>
                    )}
                    <p className="text-text-muted text-[11px] leading-relaxed mt-2">{s.estimateBadge}</p>
                  </div>
                )}
                {linkResult.pricedFor !== `${printerId}|${materialId}` && (
                  <button
                    type="button"
                    onClick={() => void checkLink()}
                    disabled={linkBusy}
                    className="lv-button lv-button-secondary w-full"
                  >
                    <RefreshCw className="w-4 h-4" aria-hidden />
                    {s.recalc}
                  </button>
                )}
              </div>
            )}
          </section>
        )}

        {/* ------------------------------------------------------ 2. settings */}
        {analysisId && (
          <section className="lv-surface divide-y divide-border-subtle">
            <h2 className="px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-text-muted">{s.settings}</h2>

            <Field label={s.printer}>
              <Select
                label={s.printer}
                value={printerId}
                onChange={(v) => {
                  if (quote && printer && quote.confidence !== 'insufficient') {
                    setComparison({ name: printer.model, price: quote.price_iqd, jobKey });
                    setAutoRecalc(true);
                  } else {
                    setComparison(null);
                  }
                  changeSetting(() => setPrinterId(v));
                }}
                disabled={busy}
                options={printers.map((p) => ({
                  value: p.id,
                  label: `${p.manufacturer} ${p.model} — ${p.build_mm.x}×${p.build_mm.y}×${p.build_mm.z}`,
                }))}
              />
            </Field>
            {printerHonesty && (
              <p className="px-4 pb-3 -mt-1 text-[11px] leading-relaxed text-text-muted" data-printer-honesty>
                {printerHonesty}
              </p>
            )}

            <Field label={s.material}>
              <Select
                label={s.material}
                value={materialId}
                onChange={(v) => changeSetting(() => setMaterialId(v))}
                disabled={busy}
                /**
                 * «اختيار الماده اجعلها بالانجليزي».
                 *
                 * A material name is an identifier, not prose: "PLA Matte",
                 * "PETG-CF", "ASA". It is what is printed on the spool, what
                 * the merchant searches for and what the slicer profile is
                 * named after, and it is the same string in every language —
                 * the rule this codebase already applies to product names
                 * («the product name is English in every language and is never
                 * translated»). An Arabic rendering of it is a second name for
                 * one thing, and the customer then cannot match what they
                 * chose here against what they are buying.
                 */
                options={usableMaterials.map((m) => ({
                  value: m.id,
                  label: materialLabel(m),
                }))}
              />
            </Field>

            {/* Each choice says what it does to the print, in one line: «سريعة»
                alone does not tell a first-time customer it is also rougher. */}
            <Field label={s.quality} hint={qualityHint}>
              <Segmented
                label={s.quality}
                value={quality}
                onChange={(v) => changeSetting(() => setQuality(v))}
                disabled={busy}
                options={[
                  { value: 'draft' as const, label: s.draft },
                  { value: 'standard' as const, label: s.standard },
                  { value: 'fine' as const, label: s.fine },
                ]}
              />
            </Field>

            <Field label={s.strength} hint={strengthHint}>
              <Segmented
                label={s.strength}
                value={strength}
                onChange={(v) => changeSetting(() => setStrength(v))}
                disabled={busy}
                options={[
                  { value: 'light' as const, label: s.light },
                  { value: 'standard' as const, label: s.standard },
                  { value: 'strong' as const, label: s.strongOpt },
                ]}
              />
            </Field>

            <Field label={s.supports} hint={supports ? s.hintSupportsOn : s.hintSupportsOff}>
              <Segmented
                label={s.supports}
                value={supports}
                onChange={(v) => changeSetting(() => setSupports(v))}
                disabled={busy}
                options={[
                  { value: true, label: s.supportsOn },
                  { value: false, label: s.supportsOff },
                ]}
              />
            </Field>

            <Field label={s.quantity}>
              <div className="inline-flex items-center gap-1 rounded-md lv-well border border-[var(--clay-field)] p-1" dir="ltr">
                <Stepper
                  sign="−"
                  label={s.decrease}
                  disabled={busy || quantity <= 1}
                  onClick={() => changeSetting(() => setQuantity((n) => Math.max(1, n - 1)))}
                />
                <span className="w-10 text-center text-text-primary text-[14px] font-medium tabular-nums" aria-live="polite">
                  {quantity}
                </span>
                <Stepper
                  sign="+"
                  label={s.increase}
                  disabled={busy || quantity >= 200}
                  onClick={() => changeSetting(() => setQuantity((n) => Math.min(200, n + 1)))}
                />
              </div>
            </Field>
          </section>
        )}

        {error && <Notice tone="error">{error}</Notice>}

        {analysisId && (
          <div className="space-y-2">
            <button
              type="button"
              onClick={() => {
                scrollToPrice.current = true;
                void calculate();
              }}
              disabled={busy || !printerId || !materialId}
              // Once a price is on screen the next step is the request below,
              // not this button: it steps down so only one thing is primary.
              className={`lv-button w-full h-12 text-[15px] ${shownQuote ? 'lv-button-secondary' : 'lv-button-primary'}`}
            >
              {busy ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none" aria-hidden />
                  {stage === 'uploading' ? s.uploading : stage === 'measuring' ? s.measuring : s.pricing}
                </>
              ) : (
                <>
                  {shownAnalysis ? <RefreshCw className="w-4 h-4" aria-hidden /> : <Upload className="w-4 h-4" aria-hidden />}
                  {shownAnalysis ? s.recalc : s.calculate}
                </>
              )}
            </button>
            {shownQuote && <p className="text-center text-text-muted text-[11px]">{s.autoNote}</p>}
          </div>
        )}

        {/* ----------------------------------------------------- 3. the price
            The answer comes first: it is what the customer came for. The
            numbers behind it follow, for whoever wants to check them. */}
        {shownQuote && shownQuote.confidence === 'insufficient' && !repricing && <Notice tone="warn">{s.insufficient}</Notice>}
        {/* «أرسل طلبًا وسيسعّره التاجر» is what that notice tells the customer to
            do, so the way to do it sits right under it. */}
        {quote && quote.confidence === 'insufficient' && !requestsClosed && (
          <button type="button" onClick={() => navigate('/requests')} className="lv-button lv-button-primary w-full">
            <Users className="w-4 h-4" aria-hidden />
            {s.sendRequest}
          </button>
        )}

        {shownQuote && shownQuote.confidence !== 'insufficient' && (
          <section
            ref={priceRef}
            aria-busy={repricing}
            aria-live="polite"
            className={`lv-surface-raised p-5 scroll-mt-20 transition-opacity duration-200 motion-reduce:transition-none ${
              repricing ? 'opacity-60' : ''
            }`}
          >
            <div className="flex items-center justify-between gap-3">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">{s.price}</p>
              {repricing && (
                <span className="inline-flex items-center gap-1.5 text-[11px] text-gold">
                  <Loader2 className="w-3 h-3 animate-spin motion-reduce:animate-none" aria-hidden />
                  {s.updating}
                </span>
              )}
            </div>
            <p className="text-text-primary font-bold text-[30px] leading-tight mt-1 tabular-nums" dir="ltr" data-quote-price>
              {money(shownQuote.price_iqd)}
            </p>
            {shownQuote.range_iqd.high > shownQuote.range_iqd.low && (
              <p className="text-text-secondary text-[12px] mt-1 tabular-nums">
                {s.rangeNote}: <bdi dir="ltr">{money(shownQuote.range_iqd.low)}</bdi> – <bdi dir="ltr">{money(shownQuote.range_iqd.high)}</bdi>
              </p>
            )}
            <p className="mt-3">
              <StatusChip tone={shownQuote.confidence === 'exact' ? 'success' : 'warning'} icon={<AlertCircle className="w-3 h-3" aria-hidden />}>
                {shownQuote.confidence === 'exact' ? s.exactBadge : s.estimateBadge}
              </StatusChip>
            </p>
            {quote && comparison && comparison.jobKey === jobKey && printer && (
              <p className="text-text-secondary text-[12px] mt-2" data-price-comparison>
                {comparison.price === quote.price_iqd ? (
                  s.priceSame(comparison.name)
                ) : (
                  <span dir="auto">{s.priceWas(comparison.name, money(comparison.price))}</span>
                )}
              </p>
            )}
            {shownQuote.confidence !== 'exact' && (
              <p className="text-text-muted text-[11px] leading-relaxed mt-3">{s.why}</p>
            )}

            {/* ------------------------------- the step that ends in a print
                The print-request marketplace is part of Levo Community and
                closes with it; while it is shut to this viewer the way there is
                not offered at all, rather than leading to a maintenance card. */}
            {quote && !requestsClosed && (
              <div className="mt-4 pt-4 border-t border-border-subtle">
                <button
                  type="button"
                  onClick={() => navigate('/requests')}
                  className="lv-button lv-button-primary w-full"
                >
                  <Users className="w-4 h-4" aria-hidden />
                  {s.sendRequest}
                </button>
                <p className="text-text-muted text-[11px] leading-relaxed mt-2.5 text-center">{s.sendNote}</p>
              </div>
            )}
          </section>
        )}

        {/* -------------------------------------------------- 4. the estimate */}
        {shownAnalysis && (
          <section className={`lv-surface overflow-hidden transition-opacity duration-200 motion-reduce:transition-none ${repricing ? 'opacity-60' : ''}`}>
            <h2 className="px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-text-muted border-b border-border-subtle flex items-center gap-2">
              <Layers className="w-3.5 h-3.5" aria-hidden />
              {s.estimated}
            </h2>
            <dl className="grid grid-cols-2 sm:grid-cols-4 gap-px bg-border-subtle">
              <Fact label={s.weight}>{formatGrams(totalGrams)}</Fact>
              <Fact label={s.time}>
                <span className="inline-flex items-center gap-1">
                  <Timer className="w-3 h-3 text-text-muted" aria-hidden />
                  {formatDuration(totalMinutes, L)}
                </span>
              </Fact>
              <Fact label={s.plates}>{shownAnalysis.plate_count}</Fact>
              <Fact label={s.layers}>{shownAnalysis.layer_count.toLocaleString('en-US')}</Fact>
            </dl>
            {wasteGrams > 0.05 && (
              <p className="px-4 py-2.5 text-[11px] text-text-muted border-t border-border-subtle">
                {s.waste}: <span className="text-text-secondary tabular-nums" dir="ltr">{formatGrams(wasteGrams)}</span>
              </p>
            )}
            {shownAnalysis.unmeasured.length > 0 && (
              <div className="px-4 py-3 border-t border-border-subtle">
                <p className="text-[11px] text-text-muted mb-1.5">{s.unmeasured}</p>
                <ul className="flex flex-wrap gap-1.5">
                  {shownAnalysis.unmeasured.map((u) => (
                    <li key={u} className="text-[11px] text-text-secondary bg-surface-raised border border-border-subtle rounded-full px-2.5 py-1">
                      {(s as unknown as Record<string, string>)[u] ?? u}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        )}

        {/* --------------------------------------------- 5. what the file says */}
        {shownGeometry && (
          <section className={`lv-surface overflow-hidden transition-opacity duration-200 motion-reduce:transition-none ${repricing ? 'opacity-60' : ''}`}>
            <h2 className="px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-text-muted border-b border-border-subtle flex items-center gap-2">
              <Ruler className="w-3.5 h-3.5" aria-hidden />
              {s.fromFile}
            </h2>
            <dl className="grid grid-cols-2 sm:grid-cols-3 gap-px bg-border-subtle">
              <Fact label={s.size}>
                {formatMm(shownGeometry.dimensions_mm.x)} × {formatMm(shownGeometry.dimensions_mm.y)} ×{' '}
                {formatMm(shownGeometry.dimensions_mm.z)} mm
              </Fact>
              <Fact label={s.volume}>{(shownGeometry.volume_mm3 / 1000).toFixed(1)} cm³</Fact>
              <Fact label={s.overhang}>{Math.round(shownGeometry.overhang_ratio * 100)}%</Fact>
              <Fact label={s.triangles}>{shownGeometry.triangle_count.toLocaleString('en-US')}</Fact>
              {shownGeometry.shell_count !== null && <Fact label={s.parts}>{shownGeometry.shell_count}</Fact>}
            </dl>
            {/* Warnings that change what the customer should DO, in their words. */}
            <div className="p-3 space-y-2 empty:hidden">
              {shownGeometry.warnings.some((w) => w.code === 'HEAVY_OVERHANG') && <Hint>{s.warnHeavyOverhang}</Hint>}
              {shownGeometry.watertight === false && <Hint>{s.warnNotWatertight}</Hint>}
              {shownGeometry.unit_source === 'assumed' && <Hint>{s.warnUnitAssumed}</Hint>}
            </div>
          </section>
        )}
          </>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------- pieces

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="px-4 py-3 min-h-[3.25rem]">
      <div className="flex items-center justify-between gap-3">
        <span className="text-text-secondary text-[13px] shrink-0">{label}</span>
        <div className="min-w-0 flex justify-end">{children}</div>
      </div>
      {hint && <p className="mt-1.5 text-[11px] leading-relaxed text-text-muted">{hint}</p>}
    </div>
  );
}

/**
 * «الملف ← الإعدادات ← السعر». Three dots and a line: the step done carries a
 * tick, the current one is gold, the next is quiet. Not a link bar — the steps
 * open in order on their own, so nothing here is clickable.
 */
function StepRail({ current, labels }: { current: number; labels: string[] }) {
  return (
    <ol className="flex items-center gap-2" data-step-rail>
      {labels.map((label, i) => {
        const n = i + 1;
        const done = n < current;
        const now = n === current;
        return (
          <li key={label} className={`flex items-center gap-2 min-w-0 ${n < labels.length ? 'flex-1' : 'flex-none'}`} aria-current={now ? 'step' : undefined}>
            <span
              className={`w-6 h-6 shrink-0 rounded-full grid place-items-center text-[11px] font-semibold tabular-nums border transition-colors duration-300 motion-reduce:transition-none ${
                done
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-400'
                  : now
                    ? 'bg-gold/15 border-gold/50 text-gold'
                    : 'bg-surface-raised border-border-subtle text-text-muted'
              }`}
            >
              {done ? <Check className="w-3.5 h-3.5" aria-hidden /> : n}
            </span>
            <span className={`text-[12px] truncate ${now ? 'text-text-primary font-medium' : 'text-text-muted'}`}>{label}</span>
            {n < labels.length && (
              <span aria-hidden className={`h-px flex-1 ${done ? 'bg-emerald-500/40' : 'bg-border-subtle'}`} />
            )}
          </li>
        );
      })}
    </ol>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="bg-surface px-4 py-3">
      <dt className="text-text-muted text-[10px] uppercase tracking-wider">{label}</dt>
      <dd className="text-text-primary text-[13px] font-medium mt-0.5 tabular-nums" dir="ltr">
        {children}
      </dd>
    </div>
  );
}

function Select({
  label,
  value,
  onChange,
  options,
  disabled,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: Array<{ value: string; label: string }>;
  disabled?: boolean;
}) {
  return (
    <select
      className="lv-input w-auto max-w-[16rem] min-h-10 py-2 text-[13px] disabled:opacity-40 truncate"
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
    >
      {options.map((o) => (
        <option key={String(o.value)} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

/**
 * The selected segment carries ONE cue — a lifted neutral surface — rather than
 * a gold border plus a gold background plus gold text. Selection has to be
 * obvious, not loud.
 */
function Segmented<T extends string | boolean>({
  label,
  value,
  onChange,
  options,
  disabled,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: Array<{ value: T; label: string }>;
  disabled?: boolean;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-full lv-well border border-border-subtle p-0.5 gap-0.5">
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={String(o.value)}
            type="button"
            disabled={disabled}
            aria-pressed={active}
            onClick={() => {
              if (!active) onChange(o.value);
            }}
            className={`px-3 py-1.5 rounded-full border text-[12px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-40 ${
              active ? 'border-border-subtle bg-surface-raised text-text-primary font-medium shadow-1' : 'border-transparent text-text-secondary hover:text-text-primary'
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

function Stepper({ sign, label, onClick, disabled }: { sign: string; label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      className="relative lv-hit w-9 h-9 rounded-sm bg-surface-raised text-text-secondary text-[15px] grid place-items-center shadow-1 no-press hover:text-text-primary active:shadow-press disabled:opacity-35 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
    >
      {sign}
    </button>
  );
}

function Notice({ tone, children }: { tone: 'error' | 'warn'; children: React.ReactNode }) {
  const styles =
    tone === 'error'
      ? 'lv-alert-danger'
      : 'lv-alert-warning';
  return (
    <p role="alert" className={`lv-alert text-[12px] leading-relaxed text-text-primary flex items-start gap-2 ${styles}`}>
      <AlertCircle className="w-4 h-4 shrink-0 mt-px" aria-hidden />
      <span>{children}</span>
    </p>
  );
}

function Hint({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-[11px] leading-relaxed text-text-secondary flex items-start gap-2">
      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px text-amber-400/80" aria-hidden />
      <span>{children}</span>
    </p>
  );
}
