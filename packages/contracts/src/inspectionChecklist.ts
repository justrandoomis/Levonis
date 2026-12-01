/**
 * «الفحص قبل الشحن» — THE PRE-SHIPPING INSPECTION CHECKLIST (owner spec «Service Funds … V1.0», 2026-12-01, §6;
 * DECISIONS row 373). One list for the worker (what a report must answer) and the two screens (the staff form and the
 * customer's report on the order page), in Arabic, English and Sorani.
 *
 * MODEL-ADAPTIVE: the AMS / multi-material item is asked only of a printer that has one — a Combo, an AMS / CFS / MMU
 * unit, or a printer built for several materials (H2C) — read from the line's own name and option as sold
 * (`isMultiMaterialLine`), the same «combo» reading the trade-in desk uses (worker/lib/tradeIn.ts COMBO_RE).
 */
export type Tri = readonly [ar: string, en: string, ckb: string];

export const INSPECTION_ITEMS = [
  'external_condition', 'assembly', 'power_on', 'firmware', 'screen', 'axis_movement', 'calibration', 'bed_leveling',
  'extrusion', 'filament_feeding', 'multi_material', 'test_print', 'print_quality', 'error_codes', 'final_preparation',
] as const;
export type InspectionItem = (typeof INSPECTION_ITEMS)[number];
export const INSPECTION_ANSWERS = ['pass', 'fail'] as const;
export type InspectionAnswer = (typeof INSPECTION_ANSWERS)[number];

export const INSPECTION_ITEM_WORDS: Record<InspectionItem, Tri> = {
  external_condition: ['الحالة الخارجية', 'External condition', 'دۆخی دەرەوە'],
  assembly: ['التجميع', 'Assembly', 'کۆکردنەوە'],
  power_on: ['التشغيل', 'Power-on', 'هەڵکردن'],
  firmware: ['البرنامج الثابت (Firmware)', 'Firmware', 'فێرموێر'],
  screen: ['الشاشة', 'Screen', 'شاشە'],
  axis_movement: ['حركة المحاور', 'Axis movement', 'جووڵەی تەوەرەکان'],
  calibration: ['المعايرة', 'Calibration', 'ڕێکخستن'],
  bed_leveling: ['تسوية السرير', 'Bed leveling', 'ڕێکخستنی ڕووی چاپ'],
  extrusion: ['البثق', 'Extrusion', 'دەرهێنانی فیلامێنت'],
  filament_feeding: ['تغذية الفيلامنت', 'Filament feeding', 'پێدانی فیلامێنت'],
  multi_material: ['AMS / تعدد المواد', 'AMS / multi-material', 'AMS / چەند ماددە'],
  test_print: ['طباعة الاختبار', 'Test print', 'چاپی تاقیکردنەوە'],
  print_quality: ['جودة الطباعة', 'Print quality', 'کوالیتی چاپ'],
  error_codes: ['رموز الأخطاء', 'Error codes', 'کۆدەکانی هەڵە'],
  final_preparation: ['التجهيز النهائي', 'Final preparation', 'ئامادەکاریی کۆتایی'],
};

/** A Combo, an AMS / CFS / MMU unit, or a multi-material printer, from the line's own words as sold. */
const MULTI_MATERIAL_RE = /combo|كومبو|\bams\b|\bcfs\b|\bmmu\b|\bh2c\b|multi[- ]?material|متعدد المواد/i;
export function isMultiMaterialLine(name: unknown, option: unknown): boolean {
  return MULTI_MATERIAL_RE.test(`${String(name ?? '')} ${String(option ?? '')}`);
}

/** The items this printer's report must answer, in order. */
export function inspectionChecklistFor(multiMaterial: boolean): InspectionItem[] {
  return INSPECTION_ITEMS.filter((k) => k !== 'multi_material' || multiMaterial);
}

/** The customer copy of the service (owner spec §6). */
export const INSPECTION_SERVICE_COPY: Tri = [
  'فحص احترافي وطباعة اختبار قبل الشحن: تفحص Levonis طابعتك وتختبرها قبل إرسالها، وتطبع مجسّم اختبار حقيقيًا يصلك مع شحنتك.',
  'Professional Pre-shipping Inspection & Test Print. Levonis professionally inspects and tests your printer before dispatch, including printing a physical test object that will be included with your shipment.',
  'پشکنینی پیشەیی و چاپی تاقیکردنەوە پێش ناردن: Levonis پرینتەرەکەت بە شێوەیەکی پیشەیی دەپشکنێت و تاقیی دەکاتەوە پێش ناردنی، و تەنێکی تاقیکردنەوەی ڕاستەقینە چاپ دەکات کە لەگەڵ بارەکەتدا دەگاتە دەستت.',
];
