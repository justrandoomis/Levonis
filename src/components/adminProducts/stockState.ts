import type { ListingItem } from './types';

export type StockState = { key: 'preorder' | 'out' | 'low' | 'in'; available: number | null };
export function stockState(p: Pick<ListingItem, 'stock' | 'stock_reserved' | 'low_stock_threshold' | 'has_direct_sale'>): StockState {
  if (p.has_direct_sale === false) return { key: 'preorder', available: null };
  // A direct-sale item without a level is invalid configuration, not
  // unlimited inventory. Render it as sold out until the admin enters stock.
  if (p.stock === null) return { key: 'out', available: 0 };
  const available = p.stock - (p.stock_reserved ?? 0);
  if (available <= 0) return { key: 'out', available };
  if (available <= (p.low_stock_threshold ?? 5)) return { key: 'low', available };
  return { key: 'in', available };
}
