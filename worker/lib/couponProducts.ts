import type { CouponSelection } from '@levonis/pricing/coupons';
import { couponRuleOf, isCouponSelection } from './couponLines';
import { badRequest } from './http';
import { colorVisibility, type ColorLinkRow } from './productRelations';
import { likePattern, sqlLikeClause } from './sqlLike';

type Name = { id: string; name_en: string; name_ar: string; name_ckb: string };
type Product = Name & { sku: string | null; status: string };
type Child = Name & { product_id: string };

const productFields = 'id, name AS name_en, name_ar, name_ku AS name_ckb, sku, status';

// Project only labels and compatibility, never inventory, prices or costs.
// One set of reads per page, regardless of how many products are selected.
async function withChoices(db: D1Database, products: Product[]) {
  if (!products.length) return [];
  const ids = JSON.stringify(products.map(p => p.id));
  const [groups, values, colors, links] = await Promise.all([
    // Group translations were added in 0194. Read the available columns
    // and project only labels below, as for the product relations editor.
    db.prepare(`SELECT * FROM product_option_groups
      WHERE active = 1 AND product_id IN (SELECT value FROM json_each(?)) ORDER BY sort, id`).bind(ids).all<Child>(),
    db.prepare(`SELECT id, product_id, group_id, name_en, name_ar, name_ckb FROM product_option_values
      WHERE active = 1 AND product_id IN (SELECT value FROM json_each(?)) ORDER BY sort, id`).bind(ids).all<Child & { group_id: string }>(),
    db.prepare(`SELECT id, product_id, name_en, name_ar, name_ckb, hex FROM product_colors
      WHERE active = 1 AND product_id IN (SELECT value FROM json_each(?)) ORDER BY sort, id`).bind(ids).all<Child & { hex: string }>(),
    db.prepare(`SELECT c.product_id, l.color_id, l.group_id, l.option_value_id FROM product_color_option_links l
      JOIN product_colors c ON c.id = l.color_id WHERE c.active = 1 AND c.product_id IN (SELECT value FROM json_each(?))`)
      .bind(ids).all<ColorLinkRow & { product_id: string }>(),
  ]);
  return products.map(p => ({
    ...p,
    groups: groups.results.filter(g => g.product_id === p.id).map(g => ({
      id: g.id, name_en: g.name_en, name_ar: g.name_ar ?? '', name_ckb: g.name_ckb ?? '',
      values: values.results.filter(v => v.group_id === g.id && v.product_id === p.id),
    })).filter(g => g.values.length),
    colors: colors.results.filter(c => c.product_id === p.id),
    links: links.results.filter(l => l.product_id === p.id),
  }));
}

export async function searchCouponProducts(db: D1Database, search: string, offset: number) {
  const pattern = likePattern(search);
  const match = sqlLikeClause(['name', 'name_ar', 'name_ku', 'slug', 'sku'], '?1');
  const { results } = await db.prepare(`SELECT ${productFields} FROM products
    WHERE ?1 = '' OR ${match}
    ORDER BY (status = 'active') DESC, name COLLATE NOCASE, id LIMIT 9 OFFSET ?2`).bind(pattern, offset).all<Product>();
  return { products: await withChoices(db, results.slice(0, 8)), more: results.length > 8 };
}

export async function selectedCouponProducts(db: D1Database, ids: string[]) {
  if (!ids.length) return [];
  const { results } = await db.prepare(`SELECT ${productFields} FROM products WHERE id IN (SELECT value FROM json_each(?))`)
    .bind(JSON.stringify([...new Set(ids)])).all<Product>();
  return withChoices(db, results);
}

// null is an explicit store-wide choice. undefined is a legacy scope this
// editor cannot express. Never render a category or brand as "All products".
export function couponTargets(row: Record<string, unknown>): readonly CouponSelection[] | null | undefined {
  const rule = couponRuleOf(row);
  if (rule.scope === 'product' && rule.product_id) {
    return [{ product_id: rule.product_id, color_id: rule.color_id, option_value_ids: rule.option_value_id ? [rule.option_value_id] : [] }];
  }
  if (rule.option_value_id || rule.color_id) return undefined;
  if (rule.scope === 'global') return null;
  if (rule.scope === 'selections') return rule.selections;
  if (rule.scope === 'products') return rule.product_ids?.map(product_id => ({ product_id, color_id: null, option_value_ids: [] }));
  return undefined;
}

export async function validateCouponTargets(db: D1Database, input: unknown) {
  if (input === null) return { scope: 'global', product_ids: '[]' };
  const invalid = () => badRequest('Check selected products, options and colours', 'INVALID_COUPON_TARGET');
  if (!Array.isArray(input) || !input.length || input.length > 50 || !input.every(isCouponSelection)) throw invalid();
  const ids = input.map(t => t.product_id);
  if (new Set(ids).size !== ids.length || ids.some(id => id.length > 200)) throw invalid();
  const products = await selectedCouponProducts(db, ids);
  for (const target of input) {
    const p = products.find(product => product.id === target.product_id);
    if (!p || target.option_value_ids.length > p.groups.length) throw invalid();
    const selection: Record<string, string> = Object.create(null);
    for (const id of target.option_value_ids) {
      const group = p.groups.find(g => g.values.some(v => v.id === id));
      if (!group || selection[group.id]) throw invalid();
      selection[group.id] = id;
    }
    // A group left on "Any" can still match one of the colour's linked values.
    if (target.color_id !== null && (!p.colors.some(color => color.id === target.color_id) ||
        colorVisibility(target.color_id, p.links, selection).conflictingGroups.length)) throw invalid();
  }
  const stored = input.map(({ product_id, option_value_ids, color_id }) => ({ product_id, option_value_ids, color_id }));
  return { scope: 'selections', product_ids: JSON.stringify(stored) };
}
