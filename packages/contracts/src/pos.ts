/** Administration only. All money is integer IQD. The browser sends choices,
 * not stock identities, costs, or money movements. */
export interface PosVariant {
  option_value_ids: string[];
  /** Groups all shades of the same model, including swatch option values. */
  option_key: string;
  option_label: string | null;
  color_id: string | null;
  color_label: string | null;
  color_hex: string | null;
  image: string | null;
  unit_price_iqd: number;
  available: number;
  stock_key: string;
  /** Multiple OPTION counters may be shared by different combinations. */
  stock_targets: Array<{ key: string; available: number }>;
  /** In scan order, repeated for each physical unit. */
  serial_labels: string[];
}

export interface PosProduct {
  id: string;
  name: string;
  image: string | null;
  sku?: string | null;
  barcode?: string | null;
  variants: PosVariant[];
}

export interface PosLineInput {
  product_id: string;
  option_value_ids: string[];
  color_id: string | null;
  qty: number;
  /** Rechecked against the server's current price before commit. */
  unit_price_iqd: number;
  serials: string[];
}

export interface PosSubmit {
  idempotency_key: string;
  customer_name: string;
  lines: PosLineInput[];
  payment_method_id: 'cash';
}

export interface PosSaved {
  order_id: string;
  created_at: string;
  total_iqd: number;
  serials?: string[][];
}
