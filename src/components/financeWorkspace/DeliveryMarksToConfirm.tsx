import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { useLanguage } from '../../LanguageContext';
import { Button, Money, Surface } from './ui';
import { WORKSPACE_API } from './types';

/**
 * «المال والأرباح» → المحاسبة → «تسليمات تنتظر تأكيدك» (owner decision D39, 2026-12-13; DECISIONS row 396;
 * GET/POST /api/admin/finance-workspace/delivery-marks, worker/lib/deliveryMarks.ts).
 *
 * An order whose wage, investor profit or capital goes to the person who marked it «تم التوصيل» is delivered all the
 * same, but that person's own share of it waits here. Each row: the order (opens its sheet), who marked it and when
 * (Baghdad time), what is held for them, and «تأكيد», which releases exactly those amounts — nothing is recomputed.
 * Nothing waiting: the card says so in one line. The same row and list classes as the books' checks above it.
 */
export interface DeliveryMarkRow { id: string; order_id: string; actor_id: string; actor_name: string | null; marked_at: string; wage_iqd: number; investor_profit_iqd: number; capital_iqd: number }

const whenOf = (at: string) => { const t = Date.parse(at); return Number.isFinite(t) ? new Date(t + 3 * 3600000).toISOString().slice(0, 16).replace('T', ' ') : at; };

export default function DeliveryMarksToConfirm({ onOpenOrder, onChanged }: { onOpenOrder: (orderId: string) => void; onChanged?: () => void }) {
  const { loc } = useLanguage();
  const [rows, setRows] = useState<DeliveryMarkRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const live = useRef<AbortController | null>(null);

  const read = useCallback(() => {
    live.current?.abort();
    const controller = new AbortController();
    live.current = controller;
    setFailed(false);
    api.get<{ marks: DeliveryMarkRow[] }>(`${WORKSPACE_API}/delivery-marks`, { signal: controller.signal })
      .then((r) => { if (!controller.signal.aborted) setRows(r.marks); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
  }, []);
  useEffect(() => { read(); return () => live.current?.abort(); }, [read]);

  const confirm = async (row: DeliveryMarkRow) => {
    setBusy(row.id);
    setError(null);
    try {
      await api.post(`${WORKSPACE_API}/delivery-marks/${encodeURIComponent(row.id)}/confirm`, {});
      setRows((old) => (old ?? []).filter((r) => r.id !== row.id));
      onChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : loc('تعذّر التأكيد.', 'The confirmation failed.', 'پشتڕاستکردنەوەکە سەرنەکەوت.'));
    } finally {
      setBusy(null);
    }
  };

  // Nothing to say while it loads or when nothing waits: the accounting page stays as it was.
  if (!failed && (rows === null || rows.length === 0)) return null;
  return <Surface title={loc('تسليمات تنتظر تأكيدك', 'Deliveries waiting for you', 'گەیاندنە چاوەڕوانکراوەکان')}
    subtitle={loc('طلبات علّمها «تم التوصيل» من يأخذ أجرها أو ربحها. سُلِّمت، وحصته منها محجوزة حتى تؤكد.', 'Orders marked delivered by the person their wage or profit goes to. They are delivered; that person’s share waits until you confirm.', 'ئەو داواکارییانەی کەسێک وەک «گەیەندرا» نیشانی کردوون کە کرێ یان قازانجەکەیان بۆ خۆیەتی. گەیەندراون، بەڵام بەشی ئەو کەسە ڕادەگیرێت تا پشتڕاستی دەکەیتەوە.')}>
    <div data-delivery-marks>
      {failed ? <p className="fw-note" role="alert">{loc('تعذّر تحميل القائمة.', 'The list could not load.', 'لیستەکە بار نەکرا.')}</p>
        : <ul className="fw-att">{(rows ?? []).map((r) => <li key={r.id} data-delivery-mark={r.id}>
          <small dir="ltr">{whenOf(r.marked_at).slice(5)}</small>
          <div>
            <strong><button type="button" className="fw-link" onClick={() => onOpenOrder(r.order_id)}>{r.order_id}</button></strong>
            <small>{loc('علّمه', 'Marked by', 'نیشانکراوە لەلایەن')} {r.actor_name || r.actor_id}
              {r.wage_iqd > 0 && <> · {loc('أجر', 'Wage', 'کرێ')} <Money value={r.wage_iqd} /></>}
              {r.investor_profit_iqd > 0 && <> · {loc('ربح استثمار', 'Investor profit', 'قازانجی وەبەرهێنان')} <Money value={r.investor_profit_iqd} /></>}
              {r.capital_iqd > 0 && <> · {loc('رأس مال', 'Capital', 'سەرمایە')} <Money value={r.capital_iqd} /></>}
            </small>
          </div>
          <span><Button variant="primary" busy={busy === r.id} disabled={busy !== null} onClick={() => confirm(r)} data-delivery-mark-confirm>{loc('تأكيد', 'Confirm', 'پشتڕاستکردنەوە')}</Button></span>
        </li>)}</ul>}
      {error && <p className="fw-note" role="alert">{error}</p>}
    </div>
  </Surface>;
}
