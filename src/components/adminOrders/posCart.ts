import { posPrinterFee, posPrinterLabel, type PosPrinterChoice, type PosProduct, type PosSubmit, type PosVariant } from '@levonis/contracts/pos';

export type PosSelection = {
  product: PosProduct;
  variant: PosVariant;
  qty: number;
  serials: string[];
};

export function newSelection(product: PosProduct, variant = product.variants.find(v => v.available > 0) ?? product.variants[0]): PosSelection {
  return { product, variant, qty: 1, serials: [] };
}

/** The catalogue keeps the original Smart price for the next sale and for reset. */
export function sameModel(a: PosVariant, b: PosVariant) {
  return a === b || (a.color_id === b.color_id && a.option_value_ids.length === b.option_value_ids.length
    && a.option_value_ids.every((id, i) => id === b.option_value_ids[i]));
}

export function configurePrinter(variant: PosVariant, choice: PosPrinterChoice, lang: string): PosVariant | null {
  const offer = variant.services_offer;
  if (!offer || variant.printer_base_iqd == null) return null;
  const fee = posPrinterFee(offer, choice);
  if (fee == null) return null;
  return {
    ...variant, services: choice, unit_price_iqd: variant.printer_base_iqd + fee,
    option_label: [variant.model_label, posPrinterLabel(choice, lang)].filter(Boolean).join(' / '),
  };
}

export const description = (v: PosVariant) => [v.option_label, v.color_label].filter(Boolean).join(' • ');
export const lineAmount = (r: PosSelection) => r.variant.unit_price_iqd * r.qty;
export const quantity = (rows: PosSelection[]) => rows.reduce((sum, row) => sum + row.qty, 0);
export const total = (rows: PosSelection[]) => rows.reduce((sum, row) => sum + lineAmount(row), 0);

function targets(v: PosVariant) {
  return v.stock_targets.length ? v.stock_targets : [{ key: v.stock_key, available: v.available }];
}

/** A colour may draw from a shared option or product counter. Only count a
 * selection once per counter, and exclude the original when editing a row. */
export function remaining(v: PosVariant, rows: PosSelection[]) {
  return Math.min(...targets(v).map(({ key, available }) =>
    available - quantity(rows.filter(row => targets(row.variant).some(t => t.key === key)))));
}

export function pieces(line: PosSelection) {
  return line.variant.serial_labels.length * line.qty;
}

export function checkCart(rows: PosSelection[], loc: (ar: string, en: string, ckb?: string) => string): string {
  if (!rows.length) return loc('أضف منتجًا أولًا.', 'Add a product first.', 'سەرەتا بەرهەمێک زیاد بکە.');
  if (rows.length > 25 || quantity(rows) > 1000 || rows.reduce((n, row) => n + pieces(row), 0) > 50) {
    return loc('الحد لكل طلب 25 سطرًا و1000 قطعة و50 سيريالًا.', 'Maximum 25 lines, 1,000 items and 50 serials per order.', 'بۆ هەر داواکارییەک تا ٢٥ ڕیز، ١٠٠٠ دانە و ٥٠ ژمارەی زنجیرەیی.');
  }
  const seen = new Set<string>();
  for (const row of rows) {
    if (!Number.isInteger(row.qty) || row.qty < 1) return loc('أدخل كمية صحيحة.', 'Enter a whole quantity.', 'بڕێکی دروست بنووسە.');
    if (remaining(row.variant, rows) < 0 || row.qty > row.variant.available) {
      return row.product.name + ' — ' + loc('الكمية تتجاوز المتاح.', 'This quantity exceeds available stock.', 'بڕەکە لە کۆگای بەردەست زیاترە.');
    }
    for (let i = 0; i < pieces(row); i++) {
      const serial = row.serials[i]?.replace(/[\s-]/gu, '').toUpperCase();
      if (!serial) return loc('أكمل سيريالات الأجهزة.', 'Enter every device serial.', 'ژمارەی زنجیرەیی هەموو ئامێرەکان بنووسە.');
      if (seen.has(serial)) return loc('هذا السيريال مكرر في الوصل.', 'Duplicate serial on this receipt.', 'ئەم ژمارە زنجیرەییە دووبارەیە.');
      seen.add(serial);
    }
  }
  return '';
}

export function salePayload(idempotency_key: string, customer_name: string, rows: PosSelection[]): PosSubmit {
  return {
    idempotency_key, customer_name, payment_method_id: 'cash',
    lines: rows.map(({ product, variant, qty, serials }) => ({
      product_id: product.id, option_value_ids: variant.option_value_ids, color_id: variant.color_id,
      unit_price_iqd: variant.unit_price_iqd, qty, serials: serials.map(value => value.trim()),
      ...(variant.services && variant.services_offer
        ? { services: variant.services, services_revision: variant.services_offer.revision } : {}),
    })),
  };
}

export const cleanBuyerName = (value: string) =>
  value.replace(/[\n\r\t]+/gu, ' ').replace(/[\u200B\u202A-\u202E\u2066-\u2069]/gu, '').trim().slice(0, 70);

export function parseQuantity(value: string) {
  const digits = value.replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - 1632)).replace(/[۰-۹]/g, c => String(c.charCodeAt(0) - 1776));
  return /^\d+$/.test(digits) ? Number(digits) : 0;
}
