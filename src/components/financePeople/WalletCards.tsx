/**
 * THE TWO WALLETS (owner rulings 2026-12-01; DECISIONS row 379): the work wallet (wages and service commissions) and
 * the investor wallet (investment profit, with returned capital beside it), each by status — Available, Pending (why,
 * and the day the hold ends), Reserved for a withdrawal, Withdrawn — and every earning row with its status, filtered.
 * Every figure is the server's (`summary.wallets`, `entries[].status`): the same ledger People, Payroll and the
 * withdrawal dialog read.
 */
import { useMemo, useState } from 'react';
import { ArrowDownToLine, BriefcaseBusiness, TrendingUp } from 'lucide-react';
import { Button, dateLabel, Empty, Money, Surface, useLanguage } from './shared';

export type WalletKey = 'work' | 'investor';
export type WalletFigures = { earned_iqd: number; net_iqd: number; available_iqd: number; held_iqd: number; withdrawn_iqd: number; debt_iqd: number; pending_iqd: number; waiting_collection_iqd: number; waiting_hold_iqd: number; next_release_day: string | null; capital_available_iqd?: number };
export type WalletEntry = { id: string; kind: 'staff' | 'investor_profit' | 'investor_capital'; title: string; day: string; accrued_iqd?: number; amount_iqd: number; paid_iqd: number; held_iqd: number; available_iqd: number; status?: string; status_reason?: string | null; release_day?: string | null; tags?: string[] };

type Loc = (ar: string, en: string, ckb?: string) => string;
export function statusName(loc: Loc, status: string): string {
  const names: Record<string, [string, string, string]> = {
    pending: ['قيد الانتظار', 'Pending', 'چاوەڕوان'],
    available: ['متاح', 'Available', 'بەردەست'],
    withdrawn: ['مسحوب', 'Withdrawn', 'ڕاکێشراو'],
    held: ['محجوز للسحب', 'Reserved', 'گیراو بۆ ڕاکێشان'],
    cancelled: ['ملغى', 'Cancelled', 'هەڵوەشاوە'],
    refunded: ['مسترجع', 'Refunded', 'گەڕێندراوە'],
    adjusted: ['معدَّل', 'Adjusted', 'ڕاستکراوە'],
  };
  return names[status] ? loc(...names[status]) : status;
}
function reasonName(loc: Loc, reason: string | null | undefined, day: string | null | undefined, lang: string): string {
  const until = day ? ` · ${loc('حتى', 'until', 'تا')} ${dateLabel(day, lang)}` : '';
  switch (reason) {
    case 'collection': return loc('بانتظار استلام نقد الطلب', 'Waiting for the order’s cash', 'چاوەڕێی پارەی داواکارییەکە');
    case 'hold': return loc('في مهلة الإرجاع', 'In the return window', 'لە ماوەی گەڕاندنەوەدایە') + until;
    case 'self_marked': return loc('بانتظار تأكيد المالك للتسليم', 'Waiting for the owner to confirm the delivery', 'چاوەڕێی پشتڕاستکردنەوەی گەیاندن لەلایەن خاوەنەکەوە');
    case 'cost': return loc('بانتظار تثبيت التكلفة', 'Waiting for the final cost', 'چاوەڕێی تێچووی کۆتایی');
    case 'recalculation': return loc('يُعاد حسابه', 'Being recalculated', 'دووبارە حیساب دەکرێتەوە');
    case 'not_ready': return loc('لم يكتمل استحقاقه بعد', 'Not earned in full yet', 'هێشتا بە تەواوی شایستە نییە');
    default: return '';
  }
}

export function WalletCards({ wallets, hasWork, hasInvestor, onWithdraw }: { wallets: { work: WalletFigures; investor: WalletFigures }; hasWork: boolean; hasInvestor: boolean; onWithdraw: (wallet: WalletKey) => void }) {
  const { loc, lang } = useLanguage();
  const card = (key: WalletKey, w: WalletFigures) => <section className="fp-hero" key={key} data-wallet={key} aria-label={key === 'work' ? loc('محفظة العمل', 'Work wallet', 'جزدانی کار') : loc('محفظة الاستثمار', 'Investor wallet', 'جزدانی وەبەرهێنان')}>
    <div>
      <p className="flex items-center gap-2">{key === 'work' ? <BriefcaseBusiness size={17} aria-hidden="true" /> : <TrendingUp size={17} aria-hidden="true" />}
        {key === 'work' ? loc('محفظة العمل', 'Work wallet', 'جزدانی کار') : loc('محفظة الاستثمار', 'Investor wallet', 'جزدانی وەبەرهێنان')}</p>
      <Money value={w.available_iqd} />
      <ul className="fp-hero-facts">
        <li><span>{loc('قيد الانتظار', 'Pending', 'چاوەڕوان')}</span><Money value={w.pending_iqd} /></li>
        {w.held_iqd > 0 && <li><span>{loc('محجوز للسحب', 'Reserved', 'گیراو بۆ ڕاکێشان')}</span><Money value={w.held_iqd} /></li>}
        <li><span>{loc('مسحوب', 'Withdrawn', 'ڕاکێشراو')}</span><Money value={w.withdrawn_iqd} /></li>
        {w.debt_iqd > 0 && <li className="fp-hero-wait"><span>{loc('دين يُسدَّد من الأرباح القادمة', 'Debt covered by future earnings', 'قەرز لە قازانجی داهاتوو دەدرێتەوە')}</span><Money value={w.debt_iqd} /></li>}
      </ul>
      {w.waiting_collection_iqd > 0 && <p className="text-xs mt-1">{loc('بانتظار استلام نقد الطلبات: ', 'Waiting for the orders’ cash: ', 'چاوەڕێی پارەی داواکارییەکان: ')}<Money value={w.waiting_collection_iqd} /></p>}
      {w.waiting_hold_iqd > 0 && <p className="text-xs mt-1">{loc('في مهلة الإرجاع (7 أيام للطابعات): ', 'In the return window (7 days for printers): ', 'لە ماوەی گەڕاندنەوە (7 ڕۆژ بۆ پرینتەر): ')}<Money value={w.waiting_hold_iqd} />
        {w.next_release_day && <> · {loc('أول إتاحة ', 'next release ', 'یەکەم بەردەستبوون ')}{dateLabel(w.next_release_day, lang)}</>}</p>}
    </div>
    <div className="fp-row-actions"><Button variant="primary" icon={<ArrowDownToLine size={17} />} disabled={w.available_iqd <= 0} onClick={() => onWithdraw(key)}>
      {key === 'work' ? loc('سحب من محفظة العمل', 'Withdraw from work', 'ڕاکێشان لە جزدانی کار') : loc('سحب من محفظة الاستثمار', 'Withdraw from investment', 'ڕاکێشان لە جزدانی وەبەرهێنان')}</Button></div>
  </section>;
  return <div className="fp-stack" data-wallets>{hasWork && card('work', wallets.work)}{hasInvestor && card('investor', wallets.investor)}</div>;
}

const FILTERS = ['all', 'available', 'pending', 'held', 'withdrawn', 'refunded', 'cancelled', 'adjusted'] as const;
/** Every earning row of one wallet with its status; a filter keeps the rows whose status (or tag) matches. */
export function WalletEntries({ entries }: { entries: WalletEntry[] }) {
  const { loc, lang } = useLanguage();
  const [wallet, setWallet] = useState<WalletKey>(entries.some((e) => e.kind === 'staff') ? 'work' : 'investor');
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('all');
  const rows = useMemo(() => entries.filter((e) => (wallet === 'work' ? e.kind === 'staff' : e.kind === 'investor_profit'))
    .filter((e) => filter === 'all' || e.status === filter || (e.tags ?? []).includes(filter)).slice().reverse(), [entries, wallet, filter]);
  if (!entries.some((e) => e.kind !== 'investor_capital')) return null;
  return <Surface title={loc('أرباحي حسب الحالة', 'My earnings by status', 'قازانجەکانم بەپێی دۆخ')} hint={loc('كل استحقاق بحالته وسبب انتظاره وموعد إتاحته.', 'Every earning with its status, why it waits and when it is released.', 'هەموو شایستەیەک بە دۆخ و هۆی چاوەڕوانی و کاتی بەردەستبوونی.')}>
    <div className="fp-chips mb-3" role="group" aria-label={loc('المحفظة', 'Wallet', 'جزدان')}>
      {(['work', 'investor'] as const).map((k) => <button type="button" key={k} className="fp-chip" aria-pressed={wallet === k} onClick={() => setWallet(k)}>{k === 'work' ? loc('العمل', 'Work', 'کار') : loc('الاستثمار', 'Investment', 'وەبەرهێنان')}</button>)}
    </div>
    <div className="fp-chips mb-5" role="group" aria-label={loc('الحالة', 'Status', 'دۆخ')}>
      {FILTERS.map((f) => <button type="button" key={f} className="fp-chip" aria-pressed={filter === f} onClick={() => setFilter(f)}>{f === 'all' ? loc('الكل', 'All', 'هەموو') : statusName(loc, f)}</button>)}
    </div>
    {!rows.length ? <Empty>{loc('لا شيء بهذه الحالة.', 'Nothing with this status.', 'هیچ شتێک بەم دۆخە نییە.')}</Empty> : <div className="fp-rows">{rows.slice(0, 200).map((e) => <div className="fp-row" key={e.id} data-status={e.status}>
      <div className="min-w-0"><div className="fp-row-title">{e.title}</div>
        <div className="fp-row-meta">{dateLabel(e.day, lang)}{e.status === 'pending' && e.status_reason ? ` · ${reasonName(loc, e.status_reason, e.release_day, lang)}` : ''}</div>
        <div className="mt-1"><span className={`fp-status fp-status-${e.status}`}>{statusName(loc, e.status ?? '')}</span>{(e.tags ?? []).map((t) => <span key={t} className="fp-status ms-2">{statusName(loc, t)}</span>)}</div></div>
      <div className="text-end"><Money value={e.accrued_iqd ?? e.amount_iqd} />{e.paid_iqd > 0 && e.status !== 'withdrawn' && <p className="fp-row-meta">{loc('المسحوب: ', 'Withdrawn: ', 'ڕاکێشراو: ')}<Money value={e.paid_iqd} /></p>}</div>
    </div>)}</div>}
  </Surface>;
}

export function walletLabel(loc: Loc, wallet: string | undefined): string | null {
  switch (wallet) {
    case 'work': return loc('محفظة العمل', 'Work wallet', 'جزدانی کار');
    case 'investor': return loc('محفظة الاستثمار', 'Investor wallet', 'جزدانی وەبەرهێنان');
    case 'mixed': return loc('العمل + الاستثمار', 'Work + investment', 'کار + وەبەرهێنان');
    case 'capital': return loc('رأس المال', 'Capital', 'سەرمایە');
    default: return null;
  }
}
