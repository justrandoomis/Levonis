/**
 * Counter sales use the store's direct-sale rules for an anonymous customer.
 * Search and commit share one projection. Only the latter builds order snapshots
 * and guards. Stock movements and serial claims belong to the order batch.
 */
import { posPrinterLabel, type PosLineInput, type PosPrinterChoice, type PosPrinterOffer, type PosProduct, type PosVariant } from '@levonis/contracts/pos';
import {
  anchorDefaultSelection, EMPTY_SELECTION, encodeSelection, parseSelection, servicesAtCheckout, servicesOffer,
  type PrinterClasses, type PrinterServicesConfig, type ServiceSelection,
} from '@levonis/pricing/printerServices';
import { storedSkuKey } from '@levonis/pricing/skuChannel';
import { loadPricingContext, resolveCartLine } from '../routes/cart';
import { saleAvailability } from '../routes/products';
import { optionValueIdsInRelationOrder } from './cartSelectionIdentity';
import { catalogueSelections, skuEstimated } from './commercialState';
import { badRequest, conflict } from './http';
import { resolveStock, stockRowKey, type StockTarget } from './inventory';
import { sellableSql } from './listing';
import { loadOffers, offerEligible, offerKey, offerUsdSnapshot, subjectOf } from './offers';
import { fence } from './operations';
import { enrolledClasses, servicesForMethod } from './printerServices';
import { parseProductRow } from './productModel';
import { applyRelations, loadRelationsViews, snapshotFrom } from './productOverlay';
import { productImageForSelection } from './productSelectionImage';
import { lineDevicePolicy, serializationContext } from './serialPolicy';
import type { Env } from './types';

export interface ResolvedPosLine extends PosLineInput {
  name: string;
  image: string | null;
  option_label: string | null;
  color_label: string | null;
  color_hex: string | null;
  targets: StockTarget[];
  serial_labels: string[];
  ops_policy: unknown;
  guards: D1PreparedStatement[];
  pricing_snapshot: string;
  warranty_snapshot: string | null;
  services_snapshot: string | null;
  cost_iqd: number | null;
  is_printer: boolean;
  regular_iqd: number;
}

type Row = Record<string, unknown> & {id: string};
type Label = { id: string; name_ar?: string; name_ckb?: string; name_en?: string };
function label(item: Label, lang: string): string {
  return (lang === 'ar' ? item.name_ar : lang === 'ckb' ? item.name_ckb : item.name_en)
    || item.name_en || item.name_ar || item.name_ckb || item.id;
}

const sellable = `${sellableSql('p', true)} AND p.composition = ''`;
const offerVersion = "(SELECT updated_at FROM offer_windows WHERE subject_type='product' AND subject_id=p.id)";

// A cheap prefilter before loading relations. resolveStock below is authoritative.
const stocked = `CASE p.inventory_mode
  WHEN 'OPTION' THEN EXISTS (SELECT 1 FROM product_option_values v WHERE v.product_id=p.id AND v.active=1 AND v.stock>v.reserved)
  WHEN 'COLOR' THEN EXISTS (SELECT 1 FROM product_colors c WHERE c.product_id=p.id AND c.active=1 AND c.stock>c.reserved)
  WHEN 'VARIANT_COMBINATION' THEN EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id=p.id AND v.active=1 AND v.stock>v.reserved)
  ELSE p.stock > p.stock_reserved END`;

async function findRows(db: D1Database, search: string): Promise<Row[]> {
  const q = search.trim().slice(0, 120);
  const terms = q.split(/\s+/).filter(Boolean).slice(0, 8);
  // Use literal substring matches (a scan containing % or _ isn't a wildcard).
  const words = terms.map(() =>
    "instr(lower(p.id || ' ' || p.slug || ' ' || p.name || ' ' || coalesce(p.name_ar,'') || ' ' || coalesce(p.name_ku,'') || ' ' || coalesce(p.sku,'')), lower(?)) > 0"
  ).join(' AND ');
  const code = `(SELECT si.ean FROM serial_inventory si
    WHERE si.product_id=p.id AND si.ean=? AND si.ean<>'' AND si.voided_at IS NULL LIMIT 1)`;
  const matches = `(${words}) OR barcode IS NOT NULL
    OR EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id=p.id AND v.active=1 AND v.sku=? COLLATE NOCASE)
    OR EXISTS (SELECT 1 FROM product_option_values v WHERE v.product_id=p.id AND v.active=1 AND v.sku_part=? COLLATE NOCASE)
    OR EXISTS (SELECT 1 FROM product_colors c WHERE c.product_id=p.id AND c.active=1 AND c.sku_part=? COLLATE NOCASE)`;
  const sql = `SELECT p.*, ${q ? code : 'NULL'} AS barcode FROM products p
    WHERE ${sellable} AND ${stocked}
    AND EXISTS (SELECT 1 FROM product_sku_prices k WHERE k.product_id=p.id AND k.channel='direct_sale')
    ${q ? `AND (${matches})` : ''}
    ORDER BY ${q ? '(p.id=? OR coalesce(p.sku,\'\')=? COLLATE NOCASE OR barcode IS NOT NULL) DESC,' : ''}
      p.display_order, p.name, p.id LIMIT ${q ? 12 : 6}`;
  const stmt = db.prepare(sql);
  return (await (q ? stmt.bind(q, ...terms, q, q, q, q, q) : stmt).all<Row>()).results;
}

// Check these reads inside the SAME D1 batch, before writing any stock rows.
// An optionless SKU is stored as 'o:*' on the shelf and '' in the private result.
function priceGuard(db: D1Database, row: Row, key: string, price: number, revision: number | null) {
  return fence(db, `EXISTS (
    SELECT 1 FROM products p
    JOIN product_sku_prices k ON k.product_id=p.id AND k.combo_key=? AND k.channel='direct_sale'
    JOIN pricing_v2_sku_results r ON r.product_id=p.id AND r.combo_key=? AND r.channel=k.channel AND r.final_price_iqd=k.regular_price_iqd
    WHERE p.id=? AND ${sellable} AND p.updated_at=? AND p.content_rev=? AND k.regular_price_iqd=?
      AND ${offerVersion} IS ?
      AND (SELECT json_extract(value, '$.published.revision') FROM admin_settings WHERE key='printerServices') IS ?
  )`, [storedSkuKey(key), key, row.id, row.updated_at, row.content_rev, price, row.offer_at, revision]);
}

function sameChoice(line: PosLineInput, ids: string[], colorId: string | null): boolean {
  return line.color_id === colorId && line.option_value_ids.length === ids.length
    && ids.every(id => line.option_value_ids.includes(id));
}

// A paid inspection needs a pre-dispatch workflow. Live academy sessions and
// home delivery need contact details. None can be promised on a cash handover.
function counterChoice(s: ServiceSelection): s is PosPrinterChoice {
  return s.confirmed && s.package !== 'complete' && s.delivery === null && s.inspection === 'none'
    && s.academy === 'recorded' && (s.warranty === 'none') === s.ack_no_warranty;
}

export function parsePosServices(raw: unknown, revision: unknown): Pick<PosLineInput, 'services' | 'services_revision'> {
  if (raw === undefined && revision === undefined) return {};
  const choice = parseSelection(raw);
  if (!raw || typeof raw !== 'object' || !choice || !counterChoice(choice)
    || Object.keys(raw).some(k => !Object.hasOwn(choice, k))
    || typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
    throw badRequest('راجع خيارات الطابعة وأكّد اختيار الضمان.', 'POS_INVALID_SERVICES');
  }
  return { services: choice, services_revision: revision };
}

function printerOptions(config: PrinterServicesConfig, classes: PrinterClasses) {
  const { revision, warranty, care, packaging, academy, packages } = servicesOffer(config, classes);
  const preset = anchorDefaultSelection(config);
  const smart = packages.smart && counterChoice(preset) ? preset : null;
  const offer: PosPrinterOffer = {
    revision, warranty: warranty && { w12: warranty.w12, w24: warranty.w24 },
    care: care && { c12: care.c12 }, packaging, academy: academy && { recorded: academy.recorded },
    packages: {
      smart: smart && packages.smart ? {
        price_iqd: packages.smart.price_iqd,
        includes: { warranty: smart.warranty, care: smart.care, packaging: smart.packaging, inspection: smart.inspection },
      } : null,
    },
  };
  // A disabled/unavailable Smart package falls back to an actual warranty.
  // No default can acknowledge a waiver on behalf of the customer.
  const plan = warranty?.w12 != null ? 'w12' : warranty?.w24 != null ? 'w24' : null;
  const fallback: ServiceSelection | null = plan && { ...EMPTY_SELECTION, warranty: plan, confirmed: true };
  const choice = smart ?? (fallback && counterChoice(fallback) ? fallback : null);
  return { offer, choice };
}

async function catalogue(db: D1Database, rows: Row[], lang: string, inputs?: PosLineInput[]) {
  const products: PosProduct[] = [];
  const lines = new Map<PosLineInput, ResolvedPosLine>();
  if (!rows.length) return { products, lines };
  const ids = rows.map(r => r.id);
  const [views, ctx, devices, offers] = await Promise.all([
    loadRelationsViews(db, rows), loadPricingContext(db), serializationContext(db, ids),
    loadOffers(db, ids.map(id => subjectOf(id))),
  ]);
  const nowMs = Date.parse(ctx.nowIso);
  const cfg = ctx.printerServices ?? null;
  const cartStock = new Map<string, number>();

  for (const row of rows) {
    const view = views.get(row.id);
    if (!view || view.sku_prices_unread) continue;
    const doc = applyRelations(parseProductRow(row), view);
    if (!doc.sku_strict) continue;
    const { skus, overflow } = catalogueSelections(doc, view);
    if (overflow) continue;
    const direct = new Map((doc.sku_prices ?? []).filter(r => r.channel === 'direct_sale' && r.v2).map(r => [r.combo_key, r]));
    const offer = offers.get(offerKey(subjectOf(doc.id))) ?? null;
    const eligible = offerEligible(null, offer, nowMs);
    // A counter sale has no account against which to enforce a limited redemption.
    if (eligible.reason === 'MEMBERSHIP_REQUIRED' || (eligible.ok && offer?.window &&
      (offer.limits?.max_per_user || offer.limits?.max_global))) continue;
    const inventory = snapshotFrom(view, {
      stock: doc.stock, reserved: Number(row.stock_reserved ?? 0), low_stock_threshold: Number(row.low_stock_threshold) || null,
    });
    const isPrinter = devices.printers.has(doc.id);
    const serialized = lineDevicePolicy(row.ops_policy, doc.id, devices).serialized;
    const product: PosProduct = {
      id: doc.id, name: label(doc, lang), sku: String(row.sku ?? '') || null, barcode: String(row.barcode ?? '') || null,
      image: productImageForSelection(doc, { optionValueIds: [], colorId: null }, view) || null, variants: [],
    };
    const requests = inputs?.filter(line => line.product_id === doc.id);
    for (const { key, ids, colorId } of skus) {
      const sku = direct.get(key);
      if (!sku || skuEstimated(doc, key)) continue;
      const matches = requests?.filter(line => sameChoice(line, ids, colorId));
      if (matches && !matches.length) continue;
      const optionValueIds = optionValueIdsInRelationOrder(ids, view);
      const stock = resolveStock(inventory, { option_value_ids: optionValueIds, color_id: colorId });
      if (stock.error || !stock.tracked || !stock.available || stock.available < 1) continue;
      const sale = saleAvailability(doc, {
        optionValueIds, colorId, inventory, links: view.links, qty: 1,
        preferredType: 'direct_sale', transportDefaults: ctx.transportDefaults,
      });
      if (!sale.selection.complete || !sale.modes.some(m => m.type === 'direct_sale' && m.usable)) continue;

      const classes = enrolledClasses(cfg, { id: doc.id, condition: doc.condition }, optionValueIds);
      const printer = classes && cfg ? printerOptions(cfg, classes) : null;
      // Identical models can be sold with different services on the same receipt.
      // Price each requested configuration, sharing the physical stock counters.
      for (const line of matches ?? [undefined]) {
        const requested = parsePosServices(line?.services, line?.services_revision);
        if (requested.services && (!printer || requested.services_revision !== printer.offer.revision)) {
          throw conflict('تغيّرت خيارات الطابعة. أعد تخصيصها.', 'POS_SERVICES_CHANGED');
        }
        const choice = requested.services ?? printer?.choice;
        if (printer && !choice) continue;
        const priced = resolveCartLine(row, {
          optionId: optionValueIds[0] ?? '', optionValueIds, colorId: colorId ?? '',
          transportMethod: '', fulfillmentType: 'direct_sale', warrantyPlanId: '', services: choice ? encodeSelection(choice) : '',
        }, 'free', false, ctx, view, 'prepaid', isPrinter, { view: offer, eligible: eligible.ok, nowMs });
        const { resolved, colorTag } = priced;
        const price = resolved.unit_subtotal_iqd;
        if (priced.selectionErrors.length || resolved.errors.length || resolved.price_source !== 'sku'
          || !Number.isSafeInteger(price) || price <= 0) {
          if (line?.services) throw conflict('خيارات الطابعة لم تعد متاحة. أعد تخصيصها.', 'POS_SERVICES_CHANGED');
          continue;
        }
        const model = optionValueIds.filter(id => id !== colorTag?.id);
        const labels = model.map(id => label(doc.options.find(o => o.id === id) ?? { id }, lang));
        const modelLabel = labels.join(' / ') || null;
        if (choice) labels.push(posPrinterLabel(choice, lang));
        const color = colorTag && (doc.colors.find(c => c.id === colorTag.id) ?? doc.options.find(o => o.id === colorTag.id));
        const targets = stock.targets.map(t => ({ key: stockRowKey(doc.id, t), available: Math.max(0, (t.stock ?? 0) - t.reserved) }));
        const variant: PosVariant = {
          option_value_ids: optionValueIds, option_key: JSON.stringify(model), option_label: labels.join(' / ') || null,
          ...(choice && printer && resolved.services ? {
            model_label: modelLabel, services_offer: printer.offer, services: choice,
            printer_base_iqd: price - resolved.services.fee_iqd,
          } : {}),
          color_id: colorId, color_label: color ? label(color, lang) : colorTag?.name ?? null, color_hex: colorTag?.hex || null,
          image: productImageForSelection(doc, { optionValueIds, colorId }, view) || product.image,
          unit_price_iqd: price, available: stock.available, stock_targets: targets,
          stock_key: JSON.stringify(targets.map(t => t.key).sort()), serial_labels: serialized ? ['S/N'] : [],
        };
        if (!line) {
          product.variants.push(variant);
          continue;
        }

        const { cost_iqd, ...pricing } = resolved;
        const appliedOffer = priced.offerId && offer?.window && eligible.ok ? {
          offer_id: priced.offerId, subject_type: 'product', subject_id: doc.id,
          offer_applied_iqd: resolved.applied_iqd, ...offerUsdSnapshot(offer.window, resolved),
        } : null;
        const frozen = resolved.services ? servicesForMethod(servicesAtCheckout(cfg, resolved.services), 'pickup') : null;
        if (resolved.services && !frozen) continue;
        if (line.unit_price_iqd !== price) throw conflict('تغيّر سعر المنتج. أعد إضافته بالسعر الحالي.', 'POS_PRICE_CHANGED');
        if (line.serials.length !== variant.serial_labels.length * line.qty) {
          throw badRequest('تحقق من عدد الأرقام التسلسلية للمنتج.', 'POS_SERIAL_COUNT');
        }
        for (const t of targets) {
          const used = (cartStock.get(t.key) ?? 0) + line.qty;
          if (used > t.available) throw conflict('الكمية المطلوبة تتجاوز المخزون المتاح.', 'POS_STOCK_CHANGED');
          cartStock.set(t.key, used);
        }
        lines.set(line, {
          product_id: doc.id, option_value_ids: optionValueIds, color_id: colorId,
          qty: line.qty, unit_price_iqd: price, serials: line.serials,
          ...(choice && printer ? { services: choice, services_revision: printer.offer.revision } : {}),
          // Printed receipts and the board describe the package from services_snapshot.
          // Keep the stored option limited to the physical model to avoid listing it twice.
          name: product.name, image: variant.image, option_label: modelLabel,
          color_label: variant.color_label, color_hex: variant.color_hex,
          serial_labels: variant.serial_labels, targets: stock.targets, ops_policy: row.ops_policy,
          regular_iqd: resolved.regular_iqd, cost_iqd, is_printer: isPrinter,
          guards: priceGuard(db, row, key, sku.regular_price_iqd, cfg?.revision ?? null),
          pricing_snapshot: JSON.stringify(appliedOffer ? { ...pricing, offer: appliedOffer } : pricing),
          services_snapshot: frozen ? JSON.stringify(frozen) : null,
          warranty_snapshot: resolved.warranty ? JSON.stringify(resolved.warranty) : null,
        });
      }
    }
    if (product.variants.length) products.push(product);
  }
  return { products, lines };
}

export async function searchPosCatalog(env: Env, q: string, lang = 'ar'): Promise<PosProduct[]> {
  return (await catalogue(env.DB, await findRows(env.DB, q), lang)).products;
}

export async function resolvePosLines(env: Env, inputs: PosLineInput[]): Promise<ResolvedPosLine[]> {
  if (!Array.isArray(inputs) || !inputs.length || inputs.length > 25 || inputs.some(line =>
    !line || typeof line.product_id !== 'string' || !line.product_id ||
    !Array.isArray(line.option_value_ids) || line.option_value_ids.some(id => typeof id !== 'string') ||
    !(line.color_id === null || typeof line.color_id === 'string') ||
    !Number.isSafeInteger(line.qty) || line.qty < 1 || !Number.isSafeInteger(line.unit_price_iqd) ||
    !Array.isArray(line.serials) || line.serials.some(sn => typeof sn !== 'string' || !sn.trim())
  ) || inputs.reduce((n, l) => n + l.qty, 0) > 1000 || inputs.reduce((n, l) => n + l.serials.length, 0) > 50) {
    throw badRequest('راجع المنتجات والكميات والأرقام التسلسلية.', 'POS_INVALID_LINES');
  }
  const ids = [...new Set(inputs.map(line => line.product_id))];
  const rows = await env.DB.prepare(`SELECT p.*, ${offerVersion} AS offer_at FROM products p
    WHERE p.id IN (SELECT value FROM json_each(?)) AND ${sellable}`).bind(JSON.stringify(ids)).all<Row>();
  const { lines } = await catalogue(env.DB, rows.results, 'ar', inputs);
  return inputs.map(line => {
    const resolved = lines.get(line);
    if (!resolved) throw conflict('المنتج أو الخيار غير متاح للبيع الفوري. أعد البحث عنه.', 'POS_ITEM_UNAVAILABLE');
    return resolved;
  });
}
