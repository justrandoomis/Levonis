/** Administration only. All money is integer IQD. The browser sends choices,
 * not stock identities, costs, or money movements. */
/** Counter subset of ServiceSelection. The order fixes delivery to free pickup. */
export interface PosPrinterChoice {
  v: 1;
  package: 'smart' | 'custom' | 'just';
  warranty: 'none' | 'w12' | 'w24';
  care: 'none' | 'c12';
  packaging: 'standard' | 'extra';
  inspection: 'none';
  academy: 'recorded';
  delivery: null;
  confirmed: true;
  ack_no_warranty: boolean;
}

/** Public prices only, for choices that can be fulfilled during a counter handover. */
export interface PosPrinterOffer {
  revision: number;
  warranty: { w12: number | null; w24: number | null } | null;
  care: { c12: number | null } | null;
  packaging: { standard: 0; extra: number | null } | null;
  academy: { recorded: number | null } | null;
  packages: {
    smart: {
      price_iqd: number;
      includes: Pick<PosPrinterChoice, 'warranty' | 'care' | 'packaging' | 'inspection'>;
    } | null;
  };
}

export interface PosVariant {
  option_value_ids: string[];
  /** Groups all shades of the same model, including swatch option values. */
  option_key: string;
  option_label: string | null;
  services_offer?: PosPrinterOffer;
  services?: PosPrinterChoice;
  /** Goods only after any Smart anchor has been removed, before chosen services. */
  printer_base_iqd?: number;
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
  services?: PosPrinterChoice;
  services_revision?: number;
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
