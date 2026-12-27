import { normalizeText } from '../assistantNlu';
import { normalizeGovernorate } from '../iraqGovernorates';

// This structure can be sent back by a browser. It is an allowlist of
// editable suggestions, never a request id, audience, attachment or action.
const colors = {
  black: 'اسود سوداء سوده رهش', white: 'ابيض بيضاء بيضه سپي', red: 'احمر حمراء حمره سوور',
  blue: 'ازرق زرقاء زرك ازرك شين', green: 'اخضر خضراء خضره سهوز', yellow: 'اصفر صفراء صفرا زهرد',
  orange: 'برتقالي نارنجي', purple: 'بنفسجي مۆر', pink: 'وردي زهري پهمهيي',
  grey: 'رمادي رصاصي gray خۆڵهمێشي', brown: 'بني قاوه‌يي', transparent: 'شفاف روون',
};
const colorNames = new Map<string, string>();
for (const [key, names] of Object.entries(colors)) for (const word of [key, ...names.split(' ')]) colorNames.set(normalizeText(word), key);
const countUnit = '(?:قطع|قطعه|نسخ|نسخه|حبات|حبه|pieces?|copies|pcs|دانه)';
const unit = '(?:سم|ملم|مم|cm|mm)';
const quantity = new RegExp('(?:^| )(?:عدد|العدد|كميه|الكميه|qty|quantity|ژماره) (?:الي |خليها |to )?(\\d{1,4})(?= |$)|(?:^| )(\\d{1,4}) *' + countUnit + '(?= |$)');
const triple = new RegExp('(?:^| )(\\d{1,4}) *(' + unit + ')? *[×x*] *(\\d{1,4}) *(' + unit + ')? *[×x*] *(\\d{1,4}) *(' + unit + ')(?= |$)');
const single = new RegExp('(?:^| )(\\d{1,4}) *(' + unit + ')(?= |$)');
const privateWords = /عنواني|هاتفي|رقمي|الواتس|واتساب|ايميل|بريدي|البريد|اسمي|حسابي|كلمه (?:السر|المرور)|كود التحقق|رمز التحقق|telegram|my phone|phone (?:number|no)|address|password|whatsapp|email|my name|https?|www|ناوم|ناونيشانم|ژماره مۆبايل/;
const plainItem = (v: unknown): v is string => typeof v === 'string' && v.length >= 2 && v.length <= 60 &&
  /^[\p{L}\p{M}]+(?: [\p{L}\p{M}]+){0,4}$/u.test(v) && !privateWords.test(normalizeText(v));

// Capture a short product name after an explicit printing cue. Do not
// repurpose a message or its history as text visible to merchants.
function itemName(raw: string, text: string) {
  if (privateWords.test(text) || /[@:/]|\p{N}{7}/u.test(raw)) return;
  const fragment = raw.match(/(?:طباع[ةه]|[اأ]طبع(?:لي)?|القطع[ةه] (?:هي|اسمها)|اسم القطع[ةه]|اسم المنتج|print(?: request)?(?: for)?|چاپی?)\s+([^,.?!؛،؟\n]+)/iu)?.[1];
  if (!fragment) return;
  const words: string[] = [];
  for (const token of fragment.trim().split(/\s+/)) {
    const word = normalizeText(token);
    if (!words.length && /^(?:لي|a|an|the|my|of|request|جديد|ل|for)$/.test(word)) continue;
    if (!words.length && /^(?:\d{1,4}|قطع|نسخ|copies|pieces|pcs|من)$/.test(word)) continue;
    if (/\d/.test(word) || /^(?:و?ب?(?:ال)?(?:لون|قياس|قياسات|ابعاد|حجم|عدد|خامه|ماده|سعر|كميه|ميزانيه|ميزانيتي|توصيل|طريقه|ملف|تصميمي)|ريزن|ريزين|resin|pla|petg|abs|fdm|tpu|في|بغداد|من|عندي|ما|بدون|للمراجعه|بعد|اريد|احتاج|in|with|using|for|made|size|color|colour|quantity|budget|بێ|به)$/.test(word)
      || colorNames.has(word) || normalizeGovernorate(token) || normalizeGovernorate(token.replace(/^ب/, ''))) break;
    words.push(token);
  }
  const result = words.join(' ');
  if (plainItem(result)) return result;
}

const edge = (v: unknown): v is string => typeof v === 'string' && /^[1-9]\d{0,3}$/.test(v) && Number(v) <= 5000;
const date = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) &&
  Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
function millimetres(value: string, u: string): string {
  return String(Number(value) * (/^(?:سم|cm)$/.test(u) ? 10 : 1));
}

function parseBudget(raw: string) {
  const clean = normalizeText(raw.replace(/(\p{N})[,٬](?=\p{N}{3}(?:\D|$))/gu, '$1'));
  const m = clean.match(/(?:^| )(?:(?:ال)?ميزاني(?:ه|تي)|budget(?: of)?|بودجه)(?: هي| is)? (\d{1,10})(?: *(الف|الاف|k|ههزار))?(?= |$)/)
    ?? clean.match(/(?:^| )(\d{1,10}) *(الف|الاف|k)? *(?:دينار|iqd|دينار عراقي)(?= |$)/);
  if (!m || /\p{N}[٫.]\p{N}|دولار|usd|\$/iu.test(raw)) return;
  return String(Number(m[1]) * (m[2] ? 1000 : 1));
}

export function printDetails(raw: string, text: string, place: string | undefined, previous: Record<string, unknown>) {
  const values: Record<string, string> = {};
  const digits = raw.replace(/[٠-٩۰-۹]/g, d => normalizeText(d));
  const bareCount = /^\d{1,4}$/.test(text) && previous.topic === 'print' && !previous.qty ? text : undefined;
  const count = quantity.exec(text);
  const qty = count?.[1] || count?.[2] || bareCount || previous.qty;
  if (typeof qty === 'string' && /^[1-9]\d{0,3}$/.test(qty)) values.qty = qty;
  const gov = place || normalizeGovernorate(previous.gov);
  if (gov) values.gov = gov;
  // The print chip is often followed by just a noun. Limit this shorthand
  // to object names so a new question cannot be interpreted as a title.
  const noun = /^(?:حامل|مجسم|مزهرية|مزهريه|علبه|ستاند|قطعه|ترس|قاعده|صندوق|غطاء|قالب|ميداليه|صحن|تمثال|لعبه|راس|هيكل|رف|ملحق|كفر|درع|phone holder|phone case|stand|figurine|vase|case|box|bracket|gear)(?: |$)/;
  const name = itemName(raw, text) || (previous.topic === 'print' && noun.test(text) ? itemName('اطبع ' + raw, text) : undefined);
  const item = name || previous.item;
  if (plainItem(item)) values.item = item;

  // A single size conveys no choice of axis. A partial, ranged or decimal
  // measurement cannot safely become one of three integer edges.
  const measure = digits.toLowerCase().replace(/[،,؛?!؟]/g, ' ');
  const ambiguous = /\d\s*[.٫–-]\s*\d/.test(measure.replace(/\d{4}-\d\d-\d\d/g, ''));
  const axes = !ambiguous && triple.exec(measure);
  const size = !ambiguous && !/\d\s*(?:سم|ملم|مم|cm|mm)?\s*[×x*]\s*\d/.test(measure) && single.exec(measure);
  if (axes) {
    const dims = [1, 3, 5].map(i => millimetres(axes[i], axes[i + 1] || axes[6]));
    if (dims.every(edge)) [values.x, values.y, values.z] = dims;
  } else if (size && edge(millimetres(size[1], size[2]))) {
    values.dimension = size[1] + ' ' + size[2];
  } else if (edge(previous.x) && edge(previous.y) && edge(previous.z)) {
    values.x = previous.x; values.y = previous.y; values.z = previous.z;
  } else if (typeof previous.dimension === 'string' && /^[1-9]\d{0,3} (?:سم|ملم|مم|cm|mm)$/.test(previous.dimension)) {
    values.dimension = previous.dimension;
  }

  const material = /(?:^| )(pla|petg|abs|tpu|resin|ريزن|ريزين)(?: |$)/.exec(text)?.[1];
  const tech = /(?:^| )(fdm|sla|resin|ريزن|ريزين)(?: |$)/.exec(text)?.[1];
  const mat = material ? (/ريزن|ريزين/.test(material) ? 'RESIN' : material.toUpperCase()) : previous.material;
  if (typeof mat === 'string' && /^(?:PLA|PETG|ABS|TPU|RESIN)$/.test(mat)) values.material = mat;
  if (tech) values.process = tech === 'fdm' ? 'fdm' : 'resin';
  else if (previous.process === 'resin' || previous.process === 'fdm') values.process = previous.process;
  if (values.material && values.process && (values.material === 'RESIN') !== (values.process === 'resin')) {
    if (material) delete values.process;
    else delete values.material;
  }
  const color = text.split(' ').map(w => colorNames.get(w.replace(/^(?:بال|ال)/, ''))).find(Boolean);
  const shade = color || previous.color;
  if (typeof shade === 'string' && Object.hasOwn(colors, shade)) values.color = shade;
  const amount = parseBudget(raw);
  const budget = amount || previous.budget;
  if (typeof budget === 'string' && /^[1-9]\d{0,9}$/.test(budget) && Number(budget) <= 1_000_000_000) values.budget = budget;
  const handover = /استلام|استلم|بدون توصيل|pickup|pick up|وهرگرتن/.test(text) ? 'pickup'
    : /توصيل|دليفري|delivery|گهياندن/.test(text) ? 'delivery' : undefined;
  const delivery = handover || previous.delivery;
  if (delivery === 'pickup' || delivery === 'delivery') values.delivery = delivery;
  const day = digits.match(/(?:^|\D)(\d{4}-\d\d-\d\d)(?!\d)/)?.[1];
  const deadline = day || previous.deadline;
  if (date(deadline)) values.deadline = deadline;
  if (previous.missing === '1' && !/عندي (?:ملف|تصميم|موديل)|have a file/.test(text)) values.missing = '1';
  return { values, specified: !!(count || bareCount || name || axes || size || material || tech || color || amount || handover || day) };
}
