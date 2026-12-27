import { useLayoutEffect, useRef, useState } from 'react';
import { Check, SlidersHorizontal, X } from 'lucide-react';
import { posPrinterLabel, type PosPrinterChoice, type PosPrinterOffer, type PosVariant } from '@levonis/contracts/pos';
import { useLanguage } from '../../LanguageContext';
import { configurePrinter } from './posCart';
import { Money } from './WarehouseReceipt';

type Props = {
  name: string;
  variant: PosVariant;
  offer: PosPrinterOffer;
  choice: PosPrinterChoice;
  onChange: (variant: PosVariant) => void;
};

export default function WarehousePrinterOptions(props: Props) {
  const { loc, lang } = useLanguage();
  const { variant, offer, choice, onChange } = props;
  const [open, setOpen] = useState(false);
  const smart = offer.packages.smart;
  const active = choice.package === 'smart';
  const reset = () => {
    if (!smart || active) return;
    const next = configurePrinter(variant, { ...choice, ...smart.includes, package: 'smart', ack_no_warranty: false }, lang);
    if (next) onChange(next);
  };
  return <div className="wp-block">
    <div className="wp-opt">
      {smart && <button id="wp-smart" aria-pressed={active} onClick={reset}>
        {active && <Check aria-hidden />}{loc('الاختيار الذكي', 'Smart Choice', 'هەڵبژاردنی زیرەک')}
      </button>}
      <button id="wp-customize" aria-pressed={!active} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <SlidersHorizontal aria-hidden />{loc('تخصيص', 'Customize', 'دەستکاری')}
      </button>
    </div>
    <p className="wp-meta wp-small" aria-live="polite">{posPrinterLabel(choice, lang)}</p>
    {open && <OptionsDialog {...props} onClose={() => setOpen(false)} />}
  </div>;
}

function OptionsDialog({ name, variant, offer, choice, onChange, onClose }: Props & { onClose: () => void }) {
  const { loc, lang } = useLanguage();
  const ref = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(choice);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  const update = (change: Partial<Pick<PosPrinterChoice, 'warranty' | 'care' | 'packaging'>>) => {
    const next = { ...draft, ...change };
    if (next.warranty !== draft.warranty) next.ack_no_warranty = false;
    const same = next.warranty === choice.warranty && next.care === choice.care && next.packaging === choice.packaging;
    setDraft({ ...next, package: same ? choice.package : 'custom' });
  };
  const preview = configurePrinter(variant, draft, lang);
  const needsAck = draft.warranty === 'none' && !draft.ack_no_warranty;
  const close = loc('إلغاء', 'Cancel', 'هەڵوەشاندنەوە');
  const field = (id: string, label: string, fee: number | null | undefined, selected: boolean, apply: () => void) =>
    fee != null && <button id={'wp-' + id} aria-pressed={selected} onClick={apply}>
      {label}{fee > 0 && <small><Money amount={fee} /></small>}
    </button>;
  return <dialog id="wp-printer" ref={ref} aria-labelledby="wp-printer-title"
    onCancel={e => { e.preventDefault(); e.stopPropagation(); onClose(); }}>
    <div className="wp-dialogTitle wp-between">
      <h2 id="wp-printer-title">{loc('تخصيص الطابعة', 'Customize printer', 'دەستکاریی پرینتەر')}</h2>
      <button id="wp-cancel" className="wp-ico wp-zero" aria-label={close} onClick={onClose}><X /></button>
    </div>
    <div style={{ padding: '14px 16px' }}>
      <div className="wp-between wp-wrap">
        <strong dir="auto">{[name, variant.model_label, variant.color_label].filter(Boolean).join(' · ')}</strong>
        {variant.printer_base_iqd != null && <small>{loc('سعر الطابعة', 'Base price', 'نرخی پرینتەر')} <Money amount={variant.printer_base_iqd} /></small>}
      </div>
      <h3 id="wp-warranty-label" className="wp-block wp-cap">{loc('الضمان التجاري', 'Commercial warranty', 'گەرەنتی بازرگانی')}</h3>
      <div className="wp-opt" role="group" aria-labelledby="wp-warranty-label">
        {field('w12', loc('12 شهرًا', '12 months', '١٢ مانگ'), offer.warranty?.w12, draft.warranty === 'w12', () => update({ warranty: 'w12' }))}
        {field('w24', loc('24 شهرًا', '24 months', '٢٤ مانگ'), offer.warranty?.w24, draft.warranty === 'w24', () => update({ warranty: 'w24' }))}
        {field('none', loc('بدون ضمان', 'No warranty', 'بێ گەرەنتی'), 0, draft.warranty === 'none', () => update({ warranty: 'none' }))}
      </div>
      {draft.warranty === 'none' && <label className="wp-row wp-block wp-danger">
        <input id="wp-ack" type="checkbox" checked={draft.ack_no_warranty}
          onChange={e => setDraft({ ...draft, ack_no_warranty: e.currentTarget.checked })} />
        {loc('أكّد الزبون اختياره الشراء بلا ضمان تجاري.', 'The customer confirmed purchase without a commercial warranty.', 'کڕیار کڕین بەبێ گەرەنتی بازرگانی پشتڕاست کردەوە.')}
      </label>}
      {offer.care?.c12 != null && <>
        <h3 className="wp-block wp-cap" id="wp-care-label"><bdi dir="ltr">Levo Care</bdi></h3>
        <div className="wp-opt" role="group" aria-labelledby="wp-care-label">
          {field('c12', loc('مع الرعاية', 'Include Care', 'بە چاودێری'), offer.care.c12, draft.care === 'c12', () => update({ care: 'c12' }))}
          {field('noCare', loc('بدون رعاية', 'No Care', 'بێ چاودێری'), 0, draft.care === 'none', () => update({ care: 'none' }))}
        </div>
        {draft.care === 'c12' && <p className="wp-meta wp-small">{loc(
          'ترتبط الرعاية بسيريال الجهاز. القسائم والسحوبات تتطلب حسابًا.',
          'Care follows the device serial. Coupons and draws require an account.',
          'چاودێری بە ژمارەی زنجیرەیی ئامێرەوە بەستراوە. کوپۆن و تیروپشک هەژماریان دەوێت.')}</p>}
      </>}
      {offer.packaging?.extra != null && <>
        <h3 className="wp-block wp-cap" id="wp-pack-label">{loc('التغليف', 'Packaging', 'پێچانەوە')}</h3>
        <div className="wp-opt" role="group" aria-labelledby="wp-pack-label">
          {field('standard', loc('تغليف المصنع', 'Factory box', 'سندووقی کارگە'), 0, draft.packaging === 'standard', () => update({ packaging: 'standard' }))}
          {field('extra', loc('حماية إضافية', 'Extra protection', 'پاراستنی زیادە'), offer.packaging.extra, draft.packaging === 'extra', () => update({ packaging: 'extra' }))}
        </div>
      </>}
      {!!offer.academy?.recorded && <div className="wp-block wp-between wp-small">
        {loc('الدروس المسجّلة', 'Recorded lessons', 'وانە تۆمارکراوەکان')}<span><Money amount={offer.academy.recorded} /></span>
      </div>}
      <div className="wp-dashed" />
      <div className="wp-between wp-wrap" aria-live="polite">
        <b>{loc('سعر القطعة', 'Unit price', 'نرخی دانە')}</b>
        {preview && <strong className="wp-after"><Money amount={preview.unit_price_iqd} /></strong>}
      </div>
      <div className="wp-actions">
        <button id="wp-apply" className="wp-primary" disabled={!preview || needsAck}
          onClick={() => { if (preview && !needsAck) { onChange(preview); onClose(); } }}>
          <Check />{loc('تطبيق التخصيص', 'Apply choices', 'جێبەجێکردن')}
        </button>
        <button onClick={onClose}>{close}</button>
      </div>
    </div>
  </dialog>;
}
