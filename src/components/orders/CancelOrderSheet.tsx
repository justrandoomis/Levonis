/**
 * The one destructive verb on these screens, confirmed in a sheet rather
 * than a window.confirm: it can be dragged away, it arrives and leaves the
 * same way, and it says what the refund will be made of before asking.
 *
 * No success is claimed until the server returns the cancelled order.
 */
import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import type { ApiOrder } from '../../lib/api';
import { useMoney } from '../../CurrencyContext';
import { useLanguage } from '../../LanguageContext';
import { Sheet } from '../ui/Overlay';
import { Button } from '../ui/Button';
import { asLang } from './format';
import { apiRefusal } from '../../lib/refusalStrings';

const STRINGS = {
  ar: {
    title: 'إلغاء الطلب؟',
    body: (id: string) => `سيُلغى الطلب ${id}. أي رصيد محفظة أو نقاط دُفعت ستُعاد إليك، وستُعاد الكمية المحجوزة إلى المخزون.`,
    confirm: 'إلغاء الطلب',
    cancelling: 'جارٍ الإلغاء…',
    keep: 'الإبقاء على الطلب',
    failed: 'تعذر إلغاء الطلب.',
  },
  en: {
    title: 'Cancel this order?',
    body: (id: string) => `Order ${id} will be cancelled. Any wallet balance or points you paid are refunded, and the reserved stock is released.`,
    confirm: 'Cancel order',
    cancelling: 'Cancelling…',
    keep: 'Keep order',
    failed: 'The order could not be cancelled.',
  },
  ckb: {
    title: 'داواکارییەکە هەڵبوەشێنرێتەوە؟',
    body: (id: string) => `داواکاری ${id} هەڵدەوەشێنرێتەوە. هەر باڵانسی جزدان یان خاڵێک کە دراوە دەگەڕێتەوە، و بڕی حیجزکراو دەگەڕێتەوە بۆ کۆگا.`,
    confirm: 'هەڵوەشاندنەوەی داواکاری',
    cancelling: 'هەڵوەشاندنەوە…',
    keep: 'هێشتنەوەی داواکاری',
    failed: 'داواکارییەکە هەڵنەوەشایەوە.',
  },
} as const;

export default function CancelOrderSheet({
  open,
  terms,
  orderId,
  onClose,
  onCancelled,
}: {
  open: boolean;
  orderId: string | null;
  terms?: Pick<ApiOrder, 'refund_fee_iqd' | 'refundable_iqd' | 'wallet_applied_iqd'> | null;
  onClose: () => void;
  onCancelled: (order: ApiOrder) => void;
}) {
  const { lang, loc } = useLanguage();
  const { money } = useMoney();
  const s = STRINGS[asLang(lang)];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setError('');
      setBusy(false);
    }
  }, [open, orderId]);

  const close = () => {
    if (!busy) onClose();
  };

  const confirm = async () => {
    if (!orderId || busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await api.post<{ order: ApiOrder }>(`/api/orders/${encodeURIComponent(orderId)}/cancel`);
      onCancelled(res.order);
    } catch (e) {
      // §15.3: the code is decoded into the customer's own language.
      // `MYSTERY_REVEALED_NO_CANCEL` used to arrive here as three languages
      // concatenated onto one line, whichever one the customer had chosen.
      setError(apiRefusal(e, asLang(lang), s.failed));
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={close}
      label={s.title}
      dismissOnEscape={!busy}
      dismissOnScrim={!busy}
      panelClassName="w-full sm:max-w-md"
      testId="cancel-order"
    >
      <div className="px-5 pb-6 pt-2">
        <h2 className="text-text-primary font-bold text-[16px]">{s.title}</h2>
        {orderId && (
          <p className="text-text-secondary text-[13px] mt-2 leading-relaxed">
            {terms?.refundable_iqd == null ? s.body(orderId) : (
              <>
                <bdi>{orderId}</bdi>{' · '}
                {terms.wallet_applied_iqd > 0
                  ? loc(`تسترد محفظتك ${money(terms.refundable_iqd)} بعد خصم عمولة ${money(terms.refund_fee_iqd ?? 0)}.`,
                      `Your wallet receives ${money(terms.refundable_iqd)} after a fee of ${money(terms.refund_fee_iqd ?? 0)}.`)
                  : loc('لم تدفع عبر ليفو، لذا لا يوجد مبلغ لاسترداده.', 'No wallet payment was made, so there is no refund.')}
                {' '}{loc('الدفع المباشر للتاجر خارج ضمان ليفو.', 'Levo cannot refund direct payments to the merchant.')}
              </>
            )}
          </p>
        )}
        <p role="alert" aria-live="assertive" className="text-red-400 text-[12.5px] mt-3 min-h-[1.25em]">
          {error}
        </p>
        <div className="mt-3 flex gap-2">
          <Button variant="secondary" onClick={close} disabled={busy} className="flex-1">
            {s.keep}
          </Button>
          <Button variant="danger" onClick={confirm} loading={busy} loadingLabel={s.cancelling} data-confirm-cancel className="flex-1">
            {s.confirm}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
