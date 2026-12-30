/**
 * THE ORDER, IN THE CONVERSATION — a store order and a custom order, as their
 * system cards record each move (docs/COMMUNITY_COMMERCE_CHAT.md §4.3, D8).
 *
 * The next step each side takes is offered here — the store starts and
 * delivers custom work, the customer confirms receipt — and each one is the
 * order's own existing door. A dispute is opened on the order's page, where
 * its reason is written; the card links there.
 */
import { useState } from 'react';
import { isCommunityPaymentPlan } from '@levonis/contracts/communityPayment';
import { planLabel } from '../../community/requests/PaymentTerms';
import { useNavigate } from 'react-router-dom';
import { Receipt, Hammer } from 'lucide-react';
import { useLanguage } from '../../../LanguageContext';
import { useMoney } from '../../../CurrencyContext';
import { ApiError } from '../../../lib/api';
import { toast } from '../../../lib/toastStore';
import { chatCommerceApi } from '../../../lib/chatCommerceApi';
import { merchantHref } from '../../../lib/merchantRoutes';
import type { ChatCard } from '../../../lib/chatCards';
import { useConfirm } from '../../ui/ConfirmDialog';
import { useCardActions } from './cardContext';
import { customOrderChips, customOrderReminder, daysText, statusText } from './cardWords';
import { CardActions, CardButton, CardKicker, CardShell, StatusLine, toneOf } from './parts';
import VariantImg from '../../ui/VariantImg';

function OrderAmounts({ snapshot }: { snapshot: Record<string, unknown> }) {
  const { lang, loc } = useLanguage();
  const { moneyBoth } = useMoney();
  const plan = isCommunityPaymentPlan(snapshot.payment_plan) ? snapshot.payment_plan : null;
  if (!plan && !(Number(snapshot.remaining_iqd) > 0)) return null;
  return (
    <div className="space-y-1 text-xs text-text-secondary">
      {plan && <p>{planLabel(plan, lang === 'en' || lang === 'ckb' ? lang : 'ar')}</p>}
      <p>{loc('عبر محفظة ليفو', 'Through Levo wallet', 'لە جزدانی لیڤۆ')} · {moneyBoth(Number(snapshot.paid_iqd))}</p>
      {Number(snapshot.remaining_iqd) > 0 && (
        <p>{loc('للتاجر عند الاستلام', 'To merchant on receipt', 'بۆ بازرگان لە کاتی وەرگرتن')} · {moneyBoth(Number(snapshot.remaining_iqd))}</p>
      )}
    </div>
  );
}

interface Props {
  card: ChatCard;
  mine: boolean;
}

function useRun() {
  const { lang, loc } = useLanguage();
  const actions = useCardActions();
  const [busy, setBusy] = useState<string | null>(null);
  async function run(name: string, work: () => Promise<unknown>, done: string) {
    setBusy(name);
    try {
      await work();
      toast.success(done);
      await actions?.refresh();
    } catch (e) {
      const fallback = loc('تعذّر إتمام العملية', 'That could not be done', 'ئەوە نەکرا');
      const { apiRefusal } = await import('../../../lib/refusalStrings');
      toast.error(e instanceof ApiError ? apiRefusal(e, lang, fallback) : fallback);
      if (e instanceof ApiError && e.status === 409) await actions?.refresh();
    } finally {
      setBusy(null);
    }
  }
  return { busy, run };
}

export function StoreOrderCardView({ card, mine }: Props) {
  const { loc } = useLanguage();
  const { moneyBoth } = useMoney();
  const navigate = useNavigate();
  const actions = useCardActions();
  const { busy, run } = useRun();
  const [confirm, dialog] = useConfirm();
  const s = card.original;
  const cur = card.current;
  const side = actions?.role === 'merchant' ? 'merchant' : actions?.role === 'customer' ? 'customer' : 'other';
  const lines = (Array.isArray(s.lines) ? s.lines : []) as Array<{ name: string; qty: number }>;
  const items = Number(s.items ?? 0);
  const orderId = String(s.order_id ?? card.ref);
  const can = new Set(cur.actions ?? []);

  const received = async () => {
    const yes = await confirm({
      title: loc('وصلك الطلب؟', 'Did your order arrive?', 'داواکارییەکەت گەیشت؟'),
      consequence: s.paid_iqd === 0
        ? loc('أكّد بعد استلام الطلب كاملًا. الدفع مباشر للتاجر.', 'Confirm after receiving all items. Pay the merchant directly.', 'دوای وەرگرتنی هەموو داواکارییەکە پشتڕاستی بکەرەوە. پارەدان ڕاستەوخۆیە.')
        : loc(
        'تأكيد الاستلام يُفرج عن مستحق المتجر. لا تؤكّد قبل أن يصلك الطلب كاملًا.',
        'Confirming releases the store’s share. Do not confirm before the whole order has arrived.', 'پشتڕاستکردنەوە بەشی فرۆشگا ئازاد دەکات. پێش ئەوەی هەموو داواکارییەکەت بگات پشتڕاستی مەکەوە.'
      ),
      confirmLabel: loc('نعم، استلمته', 'Yes, I received it', 'بەڵێ، وەرمگرت'),
    });
    if (yes) await run('confirm_receipt', () => chatCommerceApi.confirmReceipt(orderId), loc('شكرًا — سُجّل استلامك', 'Thanks — your receipt is recorded', 'سوپاس، وەرگرتنەکەت تۆمار کرا'));
  };

  return (
    <CardShell mine={mine} kind="order" label={loc(`طلب ${orderId}`, `Order ${orderId}`, `داواکاری ${orderId}`)}>
      <div className="p-3 flex gap-3">
        {typeof s.image === 'string' && s.image && (
          <VariantImg sizes="56px" referrerPolicy="no-referrer" src={s.image} alt="" loading="lazy" className="w-14 h-14 rounded-lg object-cover bg-surface-raised shrink-0" />
        )}
        <div className="min-w-0 flex-1 flex flex-col gap-1.5">
          <CardKicker icon={Receipt}>{loc('طلب من المتجر', 'Store order', 'داواکاری لە فرۆشگا')}</CardKicker>
          <p dir="ltr" className="text-sm font-bold tabular-nums break-all">{orderId}</p>
          {lines.length > 0 && (
            <ul className="text-sm text-text-secondary">
              {lines.map((l, i) => (
                <li key={i} dir="auto" className="truncate">{l.qty > 1 ? `${l.qty}× ` : ''}{l.name}</li>
              ))}
              {items > lines.reduce((n, l) => n + (Number(l.qty) || 0), 0) && <li>{loc('وغيرها…', 'and more…', 'و هی تر…')}</li>}
            </ul>
          )}
          <p className="text-xl font-extrabold tabular-nums">{moneyBoth(Number(s.total_iqd ?? 0))}</p>
          <OrderAmounts snapshot={s} />
          <StatusLine tone={toneOf(cur.status)}>{s.paid_iqd === 0 && cur.status === 'cancelled' ? loc('أُلغي الطلب', 'Order cancelled', 'داواکاری هەڵوەشێنرایەوە') : statusText('order', cur.status, loc, side)}</StatusLine>
        </div>
      </div>
      {can.size > 0 && (
        <div className="px-3 pb-3">
          <CardActions>
            {can.has('confirm_receipt') && (
              <CardButton action="confirm_receipt" variant="primary" busy={busy === 'confirm_receipt'} onClick={() => void received()}>
                {loc('استلمت طلبي', 'I received it', 'وەرمگرت')}
              </CardButton>
            )}
            {can.has('view') && (
              <CardButton action="view" onClick={() => navigate(side === 'merchant' ? merchantHref.order(orderId) : `/orders/${encodeURIComponent(orderId)}`)}>
                {loc('تفاصيل الطلب', 'Order details', 'وردەکاری داواکاری')}
              </CardButton>
            )}
          </CardActions>
        </div>
      )}
      {dialog}
    </CardShell>
  );
}

export function CustomOrderCardView({ card, mine }: Props) {
  const { loc } = useLanguage();
  const { moneyBoth } = useMoney();
  const navigate = useNavigate();
  const actions = useCardActions();
  const { busy, run } = useRun();
  const [confirm, dialog] = useConfirm();
  const s = card.original;
  const cur = card.current;
  const side = actions?.role === 'merchant' ? 'merchant' : actions?.role === 'customer' ? 'customer' : 'other';
  const orderId = String(s.order_id ?? card.ref);
  const requestId = String(cur.request_id ?? s.request_id ?? '');
  const can = new Set(cur.actions ?? []);

  const direct = s.payment_plan === 'direct' || s.paid_iqd === 0;
  const deliver = async () => {
    const yes = await confirm({
      title: loc('سلّمت الطلب للزبون؟', 'Did you hand the order over?', 'داواکارییەکەت ڕادەستی کڕیار کرد؟'),
      consequence: direct
        ? loc('سيُطلب من الزبون تأكيد الاستلام. الدفع بينكما مباشرةً.', 'The customer will confirm receipt. Payment is direct.', 'کڕیار وەرگرتن پشتڕاست دەکاتەوە. پارەدان ڕاستەوخۆیە.')
        : loc('سيُطلب من الزبون تأكيد الاستلام، والمبلغ يبقى في الضمان حتى يؤكّد.', 'The customer is asked to confirm; the money stays held until they do.', 'داوا لە کڕیار دەکرێت پشتڕاستی بکاتەوە؛ تا ئەو کاتە پارەکە ڕاگیراو دەمێنێت.'),
      confirmLabel: loc('نعم، سلّمته', 'Yes, delivered', 'بەڵێ، ڕادەستم کرد'),
    });
    if (yes) await run('deliver', () => chatCommerceApi.markDelivered(orderId), loc('سُجّل التسليم', 'Delivery recorded', 'ڕادەستکردن تۆمار کرا'));
  };
  // A partial or substituted order says so where it is confirmed (P1-05 review 5).
  const chips = customOrderChips(s, loc);
  const reminder = customOrderReminder(s, loc);
  const confirmIt = async () => {
    const yes = await confirm({
      title: loc('وصلك العمل كما اتفقتما؟', 'Did you get what you agreed?', 'کارەکە وەک ڕێککەوتنەکەتان گەیشت؟'),
      consequence: [reminder, direct
        ? loc('سيكتمل الطلب. لا توجد دفعة محجوزة لدى ليفو.', 'This completes the order. There are no funds held by Levo.', 'داواکاری تەواو دەبێت. لە لیڤۆ پارە ڕانەگیراوە.')
        : loc(
        'تأكيد الاستلام يُفرج عن المبلغ للمتجر ولا يمكن التراجع عنه. إن كانت هناك مشكلة، افتح نزاعًا من صفحة الطلب بدلًا من ذلك.',
        'Confirming releases the money to the store and cannot be undone. If something is wrong, open a dispute from the order page instead.', 'پشتڕاستکردنەوە پارەکە بۆ فرۆشگا ئازاد دەکات و ناگەڕێتەوە. ئەگەر کێشەیەک هەیە، لەبری ئەوە لە پەڕەی داواکارییەوە ناکۆکی بکەرەوە.'
      )].filter(Boolean).join(' '),
      confirmLabel: loc('نعم، أؤكّد الاستلام', 'Yes, confirm', 'بەڵێ، پشتڕاستی دەکەمەوە'),
    });
    if (yes) await run('confirm', () => chatCommerceApi.confirmCustomOrder(orderId), loc('شكرًا — اكتمل الطلب', 'Thanks — the order is complete', 'سوپاس، داواکارییەکە تەواو بوو'));
  };

  return (
    <CardShell mine={mine} kind="custom_order" label={loc(`طلب مخصص: ${String(s.title ?? '')}`, `Custom order: ${String(s.title ?? '')}`, `داواکاریی تایبەت: ${String(s.title ?? '')}`)}>
      <div className="p-3 flex flex-col gap-1.5">
        <CardKicker icon={Hammer}>{loc('طلب طباعة', 'Print order', 'داواکاری چاپ')}</CardKicker>
        <h3 dir="auto" className="text-base font-bold leading-snug">{String(s.title ?? '')}</h3>
        {chips.length > 0 && (
          <p className="flex flex-wrap gap-1.5" data-custom-order-coverage>
            {chips.map((c) => (
              <span key={c} className="rounded-full border border-border-subtle px-2 py-0.5 text-xs font-semibold text-text-secondary">{c}</span>
            ))}
          </p>
        )}
        <p className="text-xl font-extrabold tabular-nums">{moneyBoth(Number(s.price_iqd ?? 0))}</p>
        <OrderAmounts snapshot={s} />
        {Number(s.completion_days ?? 0) > 0 && (
          <p className="text-sm text-text-secondary">{loc('مدة التنفيذ: ', 'Ready in: ', 'ماوەی جێبەجێکردن: ')}{daysText(Number(s.completion_days), loc)}</p>
        )}
        <StatusLine tone={toneOf(cur.status)}>{direct && cur.status === 'cancelled' ? loc('أُلغي الطلب', 'Order cancelled', 'داواکاری هەڵوەشێنرایەوە') : statusText('custom_order', cur.status, loc, side)}</StatusLine>
        {can.size > 0 && (
          <CardActions>
            {can.has('start') && (
              <CardButton action="start" variant="primary" busy={busy === 'start'} onClick={() => void run('start', () => chatCommerceApi.startWork(orderId), loc('بدأ العمل — أُبلغ الزبون', 'Work started — the customer is told', 'کار دەستی پێکرد و کڕیار ئاگادار کرایەوە'))}>
                {loc('ابدأ العمل', 'Start the work', 'دەست بە کار بکە')}
              </CardButton>
            )}
            {can.has('deliver') && <CardButton action="deliver" variant="primary" busy={busy === 'deliver'} onClick={() => void deliver()}>{loc('تم التسليم', 'Mark delivered', 'ڕادەست کرا')}</CardButton>}
            {can.has('confirm') && <CardButton action="confirm" variant="primary" busy={busy === 'confirm'} onClick={() => void confirmIt()}>{loc('أكّد الاستلام', 'Confirm receipt', 'وەرگرتن پشتڕاست بکەوە')}</CardButton>}
            {can.has('view') && (
              <CardButton action="view" onClick={() => navigate(side === 'merchant' ? merchantHref.customOrder(orderId) : `/requests/${encodeURIComponent(requestId)}`)}>
                {loc('صفحة الطلب', 'Order page', 'پەڕەی داواکاری')}
              </CardButton>
            )}
          </CardActions>
        )}
      </div>
      {dialog}
    </CardShell>
  );
}
