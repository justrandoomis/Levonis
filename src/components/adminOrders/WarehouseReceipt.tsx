import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, Pencil, Printer, ShieldCheck, X } from 'lucide-react';
import type { PosSaved, PosSubmit } from '@levonis/contracts/pos';
import { useLanguage } from '../../LanguageContext';
import VariantImg from '../ui/VariantImg';
import { PLATFORM_APP_ICON } from '../../lib/siteLogo';
import { api, ApiError } from '../../lib/api';
import { description, lineAmount, pieces, total, type PosSelection } from './posCart';

export type SaleReview = { lines: PosSelection[]; body: PosSubmit; at: string };

export function Money({ amount }: { amount: number }) {
  const { loc } = useLanguage();
  return <><bdi dir="ltr">{amount.toLocaleString('en-US')}</bdi> <span className="wp-currency">{loc('د.ع', 'IQD', 'د.ع')}</span></>;
}

export function Brand() {
  return <div className="wp-center wp-brand" dir="ltr">
    <VariantImg src={PLATFORM_APP_ICON} sizes="36px" loading="eager" alt="" /><span>Levonis</span>
  </div>;
}

function Slip({ sale, saved, preview }: { sale: SaleReview; saved?: PosSaved; preview: boolean }) {
  const { loc, lang } = useLanguage();
  const stamp = new Date(saved?.created_at ?? sale.at);
  const timeZone = 'Asia/Baghdad';
  return (
    <article className="wp-receipt wp-slip">
      <Brand />
      <h3 className="wp-center">{preview ? loc('معاينة وصل البيع', 'Review receipt', 'پێشبینینی پسوولە') : loc('وصل شراء', 'Purchase receipt', 'پسوولەی کڕین')}</h3>
      {!preview && <div className="wp-detail wp-between wp-wrap">
        <span className="wp-muted">{loc('رقم الطلب', 'Order number', 'ژمارەی داواکاری')}</span><b className="wp-orderId" dir="ltr">{saved?.order_id}</b>
      </div>}
      <div className="wp-detail wp-between wp-wrap">
        <span className="wp-muted">{loc('التاريخ', 'Date', 'بەروار')}</span>
        <b dir="ltr">{stamp.toLocaleDateString('en-GB', { timeZone })} {stamp.toLocaleTimeString('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' })}</b>
      </div>
      <div className="wp-detail wp-between wp-wrap">
        <span className="wp-muted">{loc('الزبون', 'Customer', 'کڕیار')}</span>
        <b dir="auto">{sale.body.customer_name || loc('زبون حضوري', 'Walk-in', 'کڕیاری ئامادە')}</b>
      </div>
      <div className="wp-dashed" />
      {sale.lines.map((r, i) => (
        <div className="wp-billitem" key={i}>
          <div className="wp-detail wp-between wp-wrap">
            <b dir="auto">{r.product.name}</b><b><Money amount={lineAmount(r)} /></b>
          </div>
          <div className="wp-small">
            {description(r.variant, lang) && <><bdi>{description(r.variant, lang)}</bdi> · </>}
            <bdi dir="ltr">{r.qty} × {r.variant.unit_price_iqd.toLocaleString('en-US')}</bdi>
          </div>
          {(saved?.serials?.[i] ?? r.serials).map((sn, j) => (
            <div className="wp-detail wp-between wp-wrap" key={j}>
              <span className="wp-small">{r.variant.serial_labels[j % r.variant.serial_labels.length] || loc('السيريال', 'Serial', 'ژمارەی زنجیرەیی')}</span>
              <code>{sn}</code>
            </div>
          ))}
        </div>
      ))}
      <div className="wp-dashed" />
      <div className="wp-detail wp-between wp-wrap">
        <span className="wp-muted">{loc('طريقة الدفع', 'Payment method', 'شێوازی پارەدان')}</span><b>{loc('نقدًا', 'Cash', 'نەقد')}</b>
      </div>
      <div className="wp-between wp-wrap">
        <strong>{loc('الإجمالي', 'Total', 'کۆی گشتی')}</strong>
        <b className="wp-grand"><Money amount={saved?.total_iqd ?? total(sale.lines)} /></b>
      </div>
      {preview && <p className="wp-small wp-center wp-block">{loc('يصدر رقم الطلب بعد التأكيد', 'Order number assigned on confirmation', 'ژمارەی داواکاری دوای پشتڕاستکردنەوە دەردەچێت')}</p>}
    </article>
  );
}

type Stage = 'preview' | 'sending' | 'uncertain' | 'refused' | 'saved';

export default function WarehouseReceipt({ sale, onClose, onSaved, onOpenOrder }: {
  sale: SaleReview;
  onClose: (sold: boolean) => void;
  onSaved: (id: string) => void;
  onOpenOrder: (id: string) => void;
}) {
  const { loc } = useLanguage();
  const dialog = useRef<HTMLDialogElement>(null);
  const feed = useRef<HTMLDivElement>(null);
  const saving = useRef(false);
  const [stage, setStage] = useState<Stage>('preview');
  const [saved, setSaved] = useState<PosSaved>();
  const [error, setError] = useState('');
  const busy = stage === 'sending';
  const unsettled = busy || stage === 'uncertain';
  const preview = stage === 'preview' || stage === 'refused';

  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useLayoutEffect(() => {
    const el = feed.current;
    if (busy && el) {
      // Commit the parked position before starting the slide. Neither the
      // animation nor a timer controls the POST, success or failure.
      el.getBoundingClientRect();
      el.classList.add('wp-advancing');
    }
    if (dialog.current) dialog.current.scrollTop = 0;
  }, [busy, stage]);
  useEffect(() => {
    if (!unsettled) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsettled]);

  const close = () => { if (!unsettled && !saving.current) onClose(!!saved); };
  const confirm = async () => {
    if (saving.current || saved || (stage !== 'preview' && stage !== 'uncertain')) return;
    saving.current = true;
    setError('');
    setStage('sending');
    let result: PosSaved;
    try {
      // A retry MUST replay the exact same request (including its original key).
      result = await api.post<PosSaved>('/api/admin/pos/sales', sale.body, { mascot: 'silent', timeoutMs: 45000 });
      if (!result?.order_id || !Number.isFinite(result.total_iqd)) throw new Error();
    } catch (e) {
      const refused = e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 408;
      setError(refused ? e.message : loc('لم يصل تأكيد الطلب. تحقق من العملية نفسها قبل تسجيل أي بيع جديد.', 'No confirmation received. Check this same sale before starting another.', 'پشتڕاستکردنەوە نەگەیشت. پێش فرۆشتنێکی تر هەمان داواکاری بپشکنە.'));
      setStage(refused ? 'refused' : 'uncertain');
      saving.current = false;
      return;
    }
    setSaved(result);
    setStage('saved');
    saving.current = false;
    onSaved(result.order_id);
  };

  return (
    <dialog ref={dialog} id="wp-modal" className="wp-paperMode" aria-labelledby="wp-dialogLabel"
      onCancel={e => { e.preventDefault(); close(); }}>
      <div className="wp-between wp-dialogTitle">
        <h2 id="wp-dialogLabel" aria-live="polite">
          {saved ? loc('تم تسجيل الطلب', 'Order recorded', 'داواکاری تۆمارکرا')
            : busy ? loc('جارٍ تسجيل البيع…', 'Recording sale…', 'فرۆشتن تۆمار دەکرێت…')
            : stage === 'refused' ? loc('لم يُسجّل البيع', 'Sale not recorded', 'فرۆشتن تۆمار نەکرا')
            : stage === 'uncertain' ? loc('بانتظار التأكيد', 'Checking sale', 'چاوەڕوانی پشتڕاستکردنەوە')
            : loc('مراجعة البيع', 'Review sale', 'پێداچوونەوەی فرۆشتن')}
        </h2>
        <button className="wp-ico wp-zero" disabled={unsettled} onClick={close} aria-label={loc('إغلاق', 'Close', 'داخستن')}><X /></button>
      </div>
      <div id="wp-body" aria-busy={busy}>
        {preview && <>
          <Slip sale={sale} preview />
          <div className="wp-finalize">
            {stage === 'preview' ? <p>{loc('أكّد البيع بعد قبض المبلغ وتسليم البضاعة.', 'Confirm once payment and goods have changed hands.', 'دوای وەرگرتنی پارە و ڕادەستکردنی کاڵا فرۆشتنەکە پشتڕاست بکەوە.')}</p>
              : <p className="wp-danger" role="alert">{error}</p>}
            <div className="wp-actions">
              {stage === 'preview' && <button id="wp-confirmSale" className="wp-primary" onClick={confirm}><Check />{loc('تأكيد البيع', 'Confirm sale', 'پشتڕاستکردنەوەی فرۆشتن')}</button>}
              <button id="wp-modify" onClick={close}><Pencil />{loc('تعديل', 'Edit', 'دەستکاری')}</button>
            </div>
          </div>
        </>}
        {(busy || saved) && <>
          <div className={'wp-thermal' + (saved ? ' wp-ready' : '')} aria-hidden="true">
            <div className="wp-fascia"><strong>Levonis</strong><i className="wp-ports" /><i className="wp-led" /></div>
          </div>
          <div ref={feed} id="wp-feed" className={saved ? 'wp-ready' : ''} aria-hidden={busy}>
            <Slip sale={sale} saved={saved} preview={false} />
          </div>
        </>}
        {busy && <div id="wp-printingStatus" role="status">{loc('جارٍ التحقق من المخزون وحساب المبلغ…', 'Checking stock and payment…', 'کۆگا و پارەدان دەپشکنرێت…')}</div>}
        {stage === 'uncertain' && <>
          <p role="alert">{error}</p>
          <button className="wp-primary wp-wide wp-block" onClick={confirm}>{loc('التحقق من البيع', 'Check this sale', 'پشکنینی فرۆشتن')}</button>
        </>}
        {saved && <div id="wp-invoiceButtons">
          <div className="wp-notice wp-between wp-wrap"><b><Check />{loc('مدفوع ومسلّم', 'Paid and delivered', 'دراو و ڕادەستکراو')}</b>
            <button className="wp-zero wp-activeLine" onClick={() => onOpenOrder(saved.order_id)}>{loc('فتح الطلب', 'Open order', 'کردنەوەی داواکاری')}</button>
          </div>
          <div className="wp-actions">
            <button onClick={() => window.print()}><Printer />{loc('طباعة أو حفظ PDF', 'Print or save PDF', 'چاپ یان پاشەکەوتی PDF')}</button>
            <button className="wp-primary" onClick={close}>＋ {loc('بيع جديد', 'New sale', 'فرۆشتنی نوێ')}</button>
            {sale.lines.some(line => pieces(line) > 0) && <a className="wp-printlink" target="_blank" rel="noopener noreferrer"
              href={'/api/admin/orders/' + encodeURIComponent(saved.order_id) + '/warranty-receipt?print=1'}>
              <ShieldCheck /> {loc('وصل الضمان', 'Warranty receipt', 'پسوولەی گەرەنتی')}
            </a>}
          </div>
        </div>}
      </div>
    </dialog>
  );
}
