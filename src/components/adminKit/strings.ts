/**
 * The kit's own words — the few a generic control needs when the page does
 * not pass its own (a search field's clear button, «load more», a back
 * button). Every page string is still the page's, passed in as a prop.
 * Each is [ar, en, ckb]; the Sorani is written, never the Arabic copied
 * (DECISIONS row 183).
 */
export type Words = readonly [ar: string, en: string, ckb: string];

export const K = {
  search: ['بحث', 'Search', 'گەڕان'],
  clear: ['مسح', 'Clear', 'سڕینەوە'],
  close: ['إغلاق', 'Close', 'داخستن'],
  back: ['رجوع', 'Back', 'گەڕانەوە'],
  more: ['المزيد', 'More', 'زیاتر'],
  moreActions: ['إجراءات أخرى', 'More actions', 'کرداری تر'],
  actions: ['إجراءات', 'Actions', 'کردارەکان'],
  loadMore: ['عرض المزيد', 'Load more', 'زیاتر پیشان بدە'],
  loading: ['جارٍ التحميل…', 'Loading…', 'باردەکرێت…'],
  selectAll: ['تحديد الكل', 'Select all', 'هەمووی هەڵبژێرە'],
  clearSelection: ['إلغاء التحديد', 'Clear selection', 'پاککردنەوەی هەڵبژاردن'],
  sortBy: ['ترتيب حسب', 'Sort by', 'ڕیزکردن بەپێی'],
  filters: ['التصفية', 'Filters', 'پاڵاوتن'],
  prev: ['السابق', 'Previous', 'پێشوو'],
  next: ['التالي', 'Next', 'دواتر'],
  noResults: ['لا نتائج', 'No results', 'هیچ ئەنجامێک نییە'],
} as const satisfies Record<string, Words>;

/** `say(loc, K.close)` — the word in the reader's language. */
export function say(loc: (ar: string, en: string, ckb?: string) => string, w: Words): string {
  return loc(w[0], w[1], w[2]);
}
