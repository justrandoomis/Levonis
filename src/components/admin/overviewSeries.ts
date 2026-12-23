export interface OrderDay {
  /** Baghdad calendar day, oldest first, including days without orders. */
  day: string;
  orders: number;
  revenue_iqd?: number;
  sales_orders?: number;
}

export type Measure = 'sales' | 'orders' | 'average';

export function valueFor(rows: OrderDay[], measure: Measure): number | null {
  if (!rows.length) return null;
  if (measure === 'orders') return rows.reduce((sum, row) => sum + row.orders, 0);
  let sales = 0;
  let eligible = 0;
  for (const row of rows) {
    if (row.revenue_iqd == null) return null;
    sales += row.revenue_iqd;
    eligible += row.sales_orders ?? 0;
  }
  if (measure === 'sales') return sales;
  // An average of daily averages would give quiet and busy days equal weight.
  if (!eligible || rows.some((row) => row.sales_orders == null)) return null;
  return Math.round(sales / eligible);
}

export function periods(days: OrderDay[], previous: OrderDay[], length: number) {
  const current = days.slice(-length);
  const history = [...previous, ...days.slice(0, -length)];
  return { current, prior: history.length >= length ? history.slice(-length) : [] };
}

export function chartStep(values: (number | null)[]) {
  const minStep = Math.max(1, ...values.map((v) => (v ?? 0) / 4));
  const magnitude = 10 ** Math.floor(Math.log10(minStep));
  return Math.ceil(minStep / magnitude) * magnitude;
}

// Shape-preserving interpolation. At a turning point use a horizontal tangent,
// so the curve cannot imply a higher peak or negative orders between days.
export function chartPaths(values: (number | null)[], ceiling: number) {
  const width = 100 / Math.max(values.length - 1, 1);
  const ys = values.map((v) => v == null ? null : 100 - v * 100 / ceiling);
  function slope(i: number) {
    const a = ys[i - 1], b = ys[i], c = ys[i + 1];
    if (b == null) return 0;
    if (a == null) return c == null ? 0 : c - b;
    if (c == null) return b - a;
    const left = b - a, right = c - b;
    return left * right <= 0 ? 0 : 2 * left * right / (left + right);
  }
  let line = '', area = '', start = 0;
  ys.forEach((y, i) => {
    if (y == null) return;
    const x = i * width, prev = ys[i - 1];
    if (prev == null) start = x;
    const path = prev == null
      ? `M${x} ${y}h0`
      : `C${x - width * 2 / 3} ${prev + slope(i - 1) / 3} ${x - width / 3} ${y - slope(i) / 3} ${x} ${y}`;
    line += path;
    area += path;
    if (ys[i + 1] == null) area += `L${x} 100 L${start} 100Z`;
  });
  return { line, area, ys };
}
