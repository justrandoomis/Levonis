import { GOVERNORATES } from '../../lib/governorates';
import type { Catalog, V3Body } from '../community/requests/api';
import { blankState, editorBody, namedColour } from '../community/requests/editor/state';
import { REQUEST_COLOURS } from '../community/requests/mirrors';

type Language = 'ar' | 'en' | 'ckb';
export type PrintFields = Partial<Record<
  'item' | 'qty' | 'dimension' | 'x' | 'y' | 'z' | 'material' | 'gov' | 'missing' | 'color' | 'budget' | 'delivery' | 'deadline' | 'process',
  string
>>;

const colors = new Map([
  ...REQUEST_COLOURS,
  { hex: '', en: 'Orange', ar: 'برتقالي', ckb: 'پرتەقاڵی' },
  { hex: '', en: 'Purple', ar: 'بنفسجي', ckb: 'مۆر' },
  { hex: '', en: 'Pink', ar: 'وردي', ckb: 'پەمەیی' },
  { hex: '', en: 'Brown', ar: 'بني', ckb: 'قاوەیی' },
  { hex: '', en: 'Transparent', ar: 'شفاف', ckb: 'ڕوون' },
].map(c => [c.en.toLowerCase(), c] as const));

export function printColor(code: string, lang: Language): string {
  return colors.get(code)?.[lang] ?? '';
}

// Keep a short object name only. Do not lift chat sentences, contacts, a date
// or the customer's price into the title or merchant-facing description.
function objectName(value: string): string {
  const item = value.trim().replace(/ +/g, ' ');
  if (item.length < 2 || item.length > 60 || !/^[\p{L}\p{M}]+(?: [\p{L}\p{M}]+){0,4}$/u.test(item)) return '';
  if (/دينار|ميزاني|دفع|سعر|ألف|الف|عنواني|رقم[ي ]|اتصل|واتس|تلي[جغ]رام|[إا]يميل|هاتفي|بريدي|اسمي|حسابي|كلم[هة] (?:السر|المرور)|رمز التحقق|بودجە|ژمارەی|نرخ|ناوم|ناونيشانم|\b(iqd|budget|contact|email|whatsapp|address|telegram|price|my phone|my name|phone number|password)\b/iu.test(item)) return '';
  return item;
}

/** Only the assistant's bounded print fields may survive a restored tab.
 * Never carry a request id, a file reference, an audience, or publish state. */
export function readPrintFields(raw: unknown): PrintFields {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const get = (key: keyof PrintFields) => {
    const value = Object.prototype.hasOwnProperty.call(raw, key) ? (raw as Record<string, unknown>)[key] : undefined;
    return typeof value === 'string' && value.length <= 100 ? value : '';
  };
  const fields: PrintFields = {};
  const item = objectName(get('item'));
  if (item) fields.item = item;
  const qty = get('qty');
  if (/^[1-9]\d{0,4}$/.test(qty) && Number(qty) <= 10000) fields.qty = qty;
  const material = get('material');
  if (/^(PLA|PETG|ABS|TPU|RESIN)$/.test(material)) fields.material = material;
  const process = get('process');
  if (process === 'fdm' || process === 'resin') fields.process = process;
  if (colors.has(get('color'))) fields.color = get('color');
  if (get('missing') === '1') fields.missing = '1';
  const x = get('x'), y = get('y'), z = get('z');
  if ([x, y, z].every(n => /^[1-9]\d{0,3}(?:\.\d)?$/.test(n) && Number(n) <= 5000)) {
    Object.assign(fields, { x, y, z });
  } else {
    const size = /^(\d{1,4}(?:\.\d{1,2})?) (سم|مم|ملم|cm|mm)$/.exec(get('dimension'));
    if (size) {
      const mm = Number(size[1]) * (size[2] === 'سم' || size[2] === 'cm' ? 10 : 1);
      if (mm >= 1 && mm <= 5000) fields.dimension = size[0];
    }
  }
  const gov = get('gov');
  if (GOVERNORATES.some(g => g.id === gov)) fields.gov = gov;
  const delivery = get('delivery');
  if (delivery === 'delivery' || delivery === 'pickup') fields.delivery = delivery;
  const budget = get('budget');
  if (/^[1-9]\d{0,9}$/.test(budget) && Number(budget) <= 1_000_000_000) fields.budget = budget;
  const day = get('deadline');
  const now = Date.now();
  if (/^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day &&
    day >= new Date(now).toISOString().slice(0, 10) && day <= new Date(now + 366 * 86_400_000).toISOString().slice(0, 10)) fields.deadline = day;
  return fields;
}

export function printCopy(fields: PrintFields, lang: Language): { title: string; description: string } {
  const { item, dimension, missing } = readPrintFields(fields);
  const tr = (ar: string, en: string, ckb: string) => ({ ar, en, ckb })[lang];
  const title = item ? tr('طباعة ' + item, 'Print ' + item, 'چاپکردنی ' + item) :
    tr('طلب طباعة ثلاثية الأبعاد', '3D printing request', 'داوای چاپی سێ ڕەهەندی');
  const description = [
    item ? tr('أحتاج طباعة ' + item + ' حسب المواصفات أدناه.', 'Please print ' + item + ' to the specifications below.', 'داوای چاپکردنی ' + item + ' دەکەم بەپێی ئەم تایبەتمەندییانە.') :
      tr('أحتاج عرض سعر للطباعة حسب المواصفات أدناه.', 'Please quote for printing to the specifications below.', 'بەپێی ئەم تایبەتمەندییانە پێشنیاری نرخی چاپم بۆ بنێرە.'),
    dimension && tr('القياس المطلوب ' + dimension + '.', 'Requested size ' + dimension + '.', 'قەبارەی خوازراو ' + dimension + '.'),
    missing && tr('ما عندي ملف جاهز وأحتاج تصميم القطعة قبل الطباعة.', 'I need the model designed before printing because I have no file.', 'فایلی ئامادەم نییە و پێش چاپ پێویستم بە دیزاینی پارچەکەیە.'),
  ].filter(Boolean).join(' ');
  return { title, description };
}

/** Start from a fresh private job. Only the two editable texts come from
 * the review form. The audience and source list are never inherited. */
export function seedPrintDraft(fields: PrintFields, copy: { title: string; description: string }, catalog: Catalog): V3Body {
  const f = readPrintFields(fields);
  const state = blankState();
  state.title = copy.title.trim();
  state.description = copy.description.trim();
  state.sets = Number(f.qty ?? 1);
  const part = state.parts[0];
  const material = part.materials[0];
  if (f.x && f.y && f.z) part.dims = { x: Number(f.x), y: Number(f.y), z: Number(f.z) };
  // A single measurement remains in the editable description. It is not
  // evidence of three equal edges, and should never feed a volume estimate.
  if (f.process === 'resin' || f.process === 'fdm') part.process = f.process;
  if (f.material === 'RESIN') part.process = 'resin';
  else if (f.material) {
    const active = catalog.materials.find(m => m.id === f.material?.toLowerCase() && m.process === 'fdm');
    if (active && part.process !== 'resin') {
      part.process = active.process;
      material.materialId = active.id;
    } else {
      material.requirements = f.material;
    }
  }
  const color = f.color && colors.get(f.color);
  if (color) material.colours = [namedColour(color.en, color.hex)];
  if (f.gov) state.delivery.governorate = f.gov;
  if (f.delivery) state.delivery.handover = f.delivery;
  if (f.deadline) state.delivery.deadline = f.deadline;
  if (f.budget) state.delivery.budget = Number(f.budget);
  const body = editorBody(state);
  if (f.budget) body.budget_visible = false;
  return body;
}
