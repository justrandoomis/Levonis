/**
 * One cell of the owner's trade-in CSV export.
 *
 * Customer text (names, device notes) goes into this file, and staff open it in Excel or Google
 * Sheets. A cell that starts with = + - @ TAB or CR would run there as a formula (=HYPERLINK(...)),
 * so it gets a leading ' first — the same guard the server exports use (`defuse` in
 * worker/lib/importCsv.ts, catalogImport/report.ts, serialInventory.ts). Then the usual quoting:
 * a cell holding a quote, comma or line break is wrapped in quotes with inner quotes doubled.
 */
export const csvCell = (v: unknown): string => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
