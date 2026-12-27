import { useState } from 'react';
import { useLanguage } from '../../LanguageContext';
import { formatIqd, type AdminOrderRow } from '../../lib/api';
import CopyField from './CopyField';
import { countText } from './OrderBoardBadges';
import { courierReceipt } from './cashHandoff';

/** Read-only handoff from one page of the archive to the owner's courier screen.
 * The clipboard carries order IDs only. No customer data, writes or financial access. */
export default function CourierReceiptMatch({ orders }: { orders: AdminOrderRow[] }) {
  const receipts = Array.from(new Map(orders.filter(courierReceipt).map((o) => [o.id, o])).values());
  if (!receipts.length) return null;
  // A new page or a refreshed amount starts a fresh draft. Never count hidden orders.
  return <ReceiptList key={JSON.stringify(receipts.map((o) => [o.id, o.due_on_delivery_iqd]))} receipts={receipts} />;
}

function ReceiptList({ receipts }: { receipts: AdminOrderRow[] }) {
  const { loc, lang } = useLanguage();
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const selected = receipts.filter((o) => picked.has(o.id));
  const amount = selected.reduce((sum, o) => sum + o.due_on_delivery_iqd, 0);
  const ids = selected.map((o) => o.id).join('\n');
  const all = selected.length === receipts.length;
  const count = (n: number) => countText(n, lang === 'en');

  return (
    <details data-courier-receipts className="min-w-0 rounded-xl border border-border-subtle bg-surface px-3 text-[13px] leading-relaxed">
      <summary className="cursor-pointer py-3 font-bold text-text-primary">
        {loc('مطابقة وصولات شركة التوصيل', 'Match courier receipts', 'بەراوردکردنی پسوولەکانی کۆمپانیای گەیاندن')} · {count(receipts.length)}
      </summary>
      <div className="space-y-3 pb-3">
        <p className="text-text-secondary">
          {loc(
            'اختر من هذه الصفحة ما يطابق كشف الشركة. المبالغ هي قيم الوصولات قبل الأجور وقد تشمل طلبات محسومة سابقًا. النسخ لا يسجّل تحصيلًا.',
            'Match this page to the courier statement. Original receipt amounts are before fees and may include settled orders. Copying records no payment.',
            'لە ئەم پەڕەیە ئەوانە هەڵبژێرە کە لەگەڵ لیستی کۆمپانیا دەگونجێن. بڕەکان پێش کرێن و لەوانەیە داواکاریی یەکلاکراوەشی تێدا بێت. لەبەرگرتنەوە هیچ وەرگرتنێکی پارە تۆمار ناکات.'
          )}
        </p>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button" data-receipt-all className="lv-button lv-button-secondary lv-button-sm"
            onClick={() => setPicked(new Set(all ? [] : receipts.map((o) => o.id)))}
          >
            {all ? loc('إلغاء التحديد', 'Clear selection', 'لابردنی هەڵبژاردن')
              : loc('تحديد الصفحة', 'Select this page', 'هەڵبژاردنی ئەم پەڕەیە')}
          </button>
          <output aria-live="polite" className="font-bold tabular-nums">
            {loc('المحدّد', 'Selected', 'هەڵبژێردراو')} {count(selected.length)} · <bdi>{formatIqd(amount)}</bdi>
          </output>
        </div>
        <div className="max-h-72 overflow-y-auto">
          {receipts.map((o) => (
            <label key={o.id} className="flex min-h-12 cursor-pointer items-center gap-3 border-t border-border-subtle py-2">
              <input
                type="checkbox" className="size-5 shrink-0" checked={picked.has(o.id)} data-receipt={o.id}
                onChange={(e) => {
                  const checked = e.currentTarget.checked;
                  setPicked((previous) => {
                    const next = new Set(previous);
                    if (checked) next.add(o.id);
                    else next.delete(o.id);
                    return next;
                  });
                }}
              />
              <span className="min-w-0 flex-1 break-words">
                <bdi dir="ltr" className="block font-mono">{o.id}</bdi>
                <span className="text-xs text-text-muted">
                  {o.done_label} {o.tracking_no && <bdi dir="ltr">{o.tracking_no}</bdi>}
                </span>
              </span>
              <bdi className="shrink-0 font-semibold tabular-nums">{formatIqd(o.due_on_delivery_iqd)}</bdi>
            </label>
          ))}
        </div>
        {ids && (
          <div className="max-h-40 overflow-y-auto">
            <CopyField
              key={ids}
              label={loc('أرقام الطلبات للمالك لمراجعتها في تحصيل شركة التوصيل', 'Order IDs for the owner to review in courier collections', 'ژمارەکانی داواکاری بۆ پێداچوونەوەی خاوەن لە بەشی پارەی کۆمپانیای گەیاندن')}
              value={ids} mono multiline
            />
          </div>
        )}
      </div>
    </details>
  );
}
