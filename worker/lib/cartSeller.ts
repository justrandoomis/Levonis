/**
 * A cart holds platform items or community items. Community shops share
 * checkout but receive separate orders. The scope still names the first
 * shop for compatibility. Price and dispatch always use each line's store.
 */

export interface SellerScope {
  seller_type: 'levonis' | 'merchant';
  merchant_id: string | null;
  store_id: string | null;
}

/** A cart line, reduced to just what decides its seller. */
export interface SellerLine {
  seller_type?: unknown;
  merchant_id?: unknown;
  store_id?: unknown;
}

export const PLATFORM_SCOPE: SellerScope = { seller_type: 'levonis', merchant_id: null, store_id: null };

export function merchantScope(merchantId: string, storeId: string): SellerScope {
  return { seller_type: 'merchant', merchant_id: merchantId, store_id: storeId };
}

/**
 * The seller a cart currently belongs to, or null when it is empty.
 *
 * Derived from the lines. An empty cart has NO scope — it is not "a Levonis
 * cart with nothing in it" — so the first item added, from either side,
 * decides without a conflict.
 */
export function cartSellerScope(lines: readonly SellerLine[]): SellerScope | null {
  if (!lines.length) return null;
  const first = lines[0];
  const type = first.seller_type === 'merchant' ? 'merchant' : 'levonis';
  if (type === 'levonis') return PLATFORM_SCOPE;
  return {
    seller_type: 'merchant',
    merchant_id: first.merchant_id == null ? null : String(first.merchant_id),
    store_id: first.store_id == null ? null : String(first.store_id),
  };
}

/** Do two scopes settle with the same seller? */
export function sameSeller(a: SellerScope, b: SellerScope): boolean {
  if (a.seller_type !== b.seller_type) return false;
  if (a.seller_type === 'levonis') return true;
  return a.merchant_id === b.merchant_id;
}

export type SellerConflict = {
  /** What the cart holds today. */
  current: SellerScope;
  /** What was just asked for. */
  incoming: SellerScope;
};

/**
 * Would adding `incoming` to a cart holding `lines` mix sellers?
 * Returns the conflict to report, or null when the add is fine.
 */
export function sellerConflict(
  lines: readonly SellerLine[],
  incoming: SellerScope
): SellerConflict | null {
  const current = cartSellerScope(lines);
  if (!current) return null;
  if (current.seller_type === incoming.seller_type) return null;
  return { current, incoming };
}

/**
 * The error code the API returns and the frontend switches on.
 *
 * Deliberately distinct from CART_SHIPPING_CONFLICT: both mean "your cart
 * must be emptied first", but they need different words and offer different
 * choices, and one shared code would make them impossible to tell apart in
 * the UI.
 */
export const CART_SELLER_CONFLICT = 'CART_SELLER_CONFLICT';

/**
 * Details attached to the 400, so the dialogue can name both shops rather
 * than saying "another seller". The names are resolved by the caller — this
 * module does no I/O.
 */
export function conflictDetails(
  conflict: SellerConflict,
  names: { current?: string | null; incoming?: string | null } = {}
) {
  return {
    cart_seller_type: conflict.current.seller_type,
    cart_merchant_id: conflict.current.merchant_id,
    cart_store_id: conflict.current.store_id,
    cart_seller_name: names.current ?? null,
    incoming_seller_type: conflict.incoming.seller_type,
    incoming_merchant_id: conflict.incoming.merchant_id,
    incoming_store_id: conflict.incoming.store_id,
    incoming_seller_name: names.incoming ?? null,
  };
}

/**
 * Did a write abort on the DATABASE's cart-type guard (migration 0276)?
 *
 * The add doors read the cart and decide before they insert, but two adds
 * from two tabs can both pass that read. The trigger refuses the second one
 * inside its own statement with `RAISE(ABORT, 'CART_SELLER_CONFLICT')`, and
 * the door answers exactly as its read-then-decide check would have — the
 * message is matched rather than the whole string because D1 wraps SQLite's
 * text in its own prefix.
 */
export function isCartSellerAbort(e: unknown): boolean {
  return (e instanceof Error ? e.message : String(e)).includes(CART_SELLER_CONFLICT);
}
