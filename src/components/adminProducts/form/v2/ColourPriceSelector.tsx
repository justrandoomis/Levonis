/**
 * A COLOUR'S PRICE, IN ITS OWN CARD OF SECTION ٥ (implementation spec §5.2
 * `ColourPriceSelector.tsx`; docs/PRICING-V2.md §1.4, §2.4; owner decision C1).
 *
 *   «السعر [يتبع الموديل | ± $ فوق الموديل]» — one dollar difference added to
 *   EVERY model's price for that colour, so «Red +$2» never erases a model's
 *   premium (C1);
 *   the result per model it shows with — «Standard: مباشر 1,503,000 · بري
 *   1,450,500 (بعد خصم $35.00)», each figure labelled by its channel (a
 *   pre-order-only SKU names its route), and the owner's reasons under it
 *   (`lineNotes`, row 247);
 *   «حدّد» ticks it for «طبّق على الألوان المحددة» (ColourBulkBar);
 *   «التكلفة [تتبع الموديل | تكلفة مختلفة]» — the owner's, in both methods
 *   (DECISIONS row 254): the colour's own supplier price in its own currency
 *   (Iraqi dinars too), which replaces the model's and the product's on every
 *   model in this colour (the chain SKU → colour → model → product). From cost
 *   the colour's prices are computed from it; price-first it moves no price.
 *   Its weight and box are the colour's packaged dimensions, never fields here.
 * The default is «كل الألوان بسعر واحد»: colours follow their model.
 */
import { useState } from 'react';
import {
  cleanUsd,
  COST_CURRENCIES,
  FOLLOW_COLOUR,
  colourLines,
  firstPreorder,
  iqdText,
  nameIn,
  preorderOffOf,
  unreadableAmount,
  usdText,
  type ColourDraft,
  type CostCurrency,
  type V2TableRow,
} from './v2Model';
import { useV2 } from './useV2Pricing';
import { Select, TextInput } from '../formUi';
import { currencyLabel } from './CostCard';
import { lineNotes } from './ResultBar';
import { channelName, Chip, UsdInput, useV2Lang, useV2Strings, V2Field } from './v2Ui';

export default function ColourPriceSelector({ id, table }: { id: string; table: readonly V2TableRow[] }) {
  const v2 = useV2();
  const s = useV2Strings();
  const lang = useV2Lang();
  if (!v2 || !v2.mode) return null;
  const d = v2.draft;
  const c: ColourDraft = d?.colours[id] ?? FOLLOW_COLOUR;
  const lines = colourLines(table, id);
  const owner = v2.owner;
  const fig = (row: V2TableRow) =>
    row.blocked ? (
      <span className="font-bold text-text-primary">{s.noPriceYet}</span>
    ) : (
      <span dir="ltr" className="font-bold tabular-nums text-text-primary">
        {iqdText(row.price_iqd)}
      </span>
    );
  const notes = owner ? [...new Set(lines.flatMap((l) => lineNotes(l, s)))] : [];
  const result = lines.length ? (
    <div className="grid min-w-0 gap-0.5">
      <ul className="grid gap-0.5 text-[11px] text-text-secondary" dir="auto" data-v2-colour-result={id}>
        {lines.map((l) => {
          const direct = l.channels.direct_sale ?? null;
          const pre = firstPreorder(l);
          const off = owner ? preorderOffOf(pre, direct) : null;
          return (
            <li key={l.combo_key} className="min-w-0">
              <span className="font-bold">{nameIn(l.names, lang)}:</span>{' '}
              {direct ? (
                <>
                  {s.direct} {fig(direct)}
                </>
              ) : null}
              {direct && pre ? ' · ' : null}
              {/* A pre-order-only SKU is labelled with its route, never shown as an unlabelled figure. */}
              {pre ? (
                <>
                  {channelName(pre.channel, lang)} {fig(pre)}
                  {off ? ` (${s.preorderAfterOff(usdText(off))})` : null}
                </>
              ) : null}
            </li>
          );
        })}
      </ul>
      {notes.length ? (
        <ul className="grid gap-0.5 text-[11px] text-amber-300" data-v2-colour-notes={id}>
          {notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      ) : null}
    </div>
  ) : null;
  if (!d || !v2.money) {
    return result ? <div className="mt-2 border-t border-border-subtle pt-2 min-w-0" data-v2-colour={id}>{result}</div> : null;
  }
  const set = (patch: Partial<ColourDraft>) => v2.setDraft((x) => ({ ...x, colours: { ...x.colours, [id]: { ...(x.colours[id] ?? FOLLOW_COLOUR), ...patch } } }));
  // Row 254: the colour's own cost — the owner's alone, in both methods.
  const ownCost = owner && c.cost === 'own';
  const followCost = (): Partial<ColourDraft> => ({ cost: 'follow', supplier_amount: '', supplier_currency: '' });
  const productCost = d.cost.supplier_amount ? `${d.cost.supplier_amount} ${d.cost.supplier_currency || ''}`.trim() : null;
  const amountCurrency = c.supplier_currency || d.cost.supplier_currency;
  const unreadable = unreadableAmount(c.supplier_amount, amountCurrency);
  const currencyMissing = !c.supplier_currency && !d.cost.supplier_currency && c.supplier_amount.trim() !== '';
  return (
    <div className="mt-2 border-t border-border-subtle pt-2 min-w-0 grid gap-2" data-v2-colour={id}>
      <div className="grid min-w-0 gap-2 [grid-template-columns:minmax(0,1fr)] sm:[grid-template-columns:minmax(0,1fr)_minmax(0,1fr)] sm:items-end">
        <V2Field label={s.price}>
          {(fid) => (
            <Select id={fid} value={c.price} onChange={(e) => set({ price: e.target.value === 'delta' ? 'delta' : 'follow' })} data-v2-field={`colour-price:${id}`}>
              <option value="follow">{s.followsModel}</option>
              <option value="delta">{s.overModel}</option>
            </Select>
          )}
        </V2Field>
        {c.price === 'delta' ? (
          <V2Field label={s.overModel}>
            {(fid) => <UsdInput id={fid} signed value={c.usd} onChange={(usd) => set({ usd })} data={`colour-usd:${id}`} />}
          </V2Field>
        ) : (
          <span />
        )}
      </div>
      {owner ? (
        <V2Field label={s.costLabel} hint={ownCost ? (d.method === 'cost' ? s.colourCostHint : s.colourCostPriceFirstHint) : undefined}>
          {(fid) => (
            <Select id={fid} value={c.cost} onChange={(e) => set(e.target.value === 'own' ? { cost: 'own' } : followCost())} data-v2-field={`colour-cost:${id}`}>
              <option value="follow">{s.costFollowsModel}</option>
              <option value="own">{s.ownCost}</option>
            </Select>
          )}
        </V2Field>
      ) : null}
      {ownCost ? (
        <div className="grid min-w-0 gap-2 [grid-template-columns:minmax(0,1fr)] sm:[grid-template-columns:minmax(0,1fr)_minmax(0,1fr)]">
          <V2Field label={s.supplier} hint={unreadable ? s.amountUnreadable : amountCurrency === 'IQD' ? s.iqdHint : productCost ? s.inheritedProduct(productCost) : undefined}>
            {(fid) => (
              <TextInput
                id={fid}
                inputMode="decimal"
                value={c.supplier_amount}
                placeholder={productCost ?? undefined}
                aria-invalid={unreadable || undefined}
                onChange={(e) => set({ supplier_amount: e.target.value.replace(/[^\d.٠-٩٫]/g, '') })}
                data-v2-field={`colour-supplier:${id}`}
              />
            )}
          </V2Field>
          <V2Field label={s.supplierCurrency} hint={currencyMissing ? s.currencyRequired : undefined}>
            {(fid) => (
              <Select id={fid} value={c.supplier_currency} onChange={(e) => set({ supplier_currency: e.target.value as CostCurrency | '' })} data-v2-field={`colour-currency:${id}`}>
                {/* Empty: the product's currency, named by the request beside an amount (as a model's). */}
                <option value="">{d.cost.supplier_currency ? `${s.followsProduct}: ${d.cost.supplier_currency}` : s.currencyChoose}</option>
                {COST_CURRENCIES.map((x) => (
                  <option key={x} value={x}>
                    {currencyLabel(x, s.iqdName)}
                  </option>
                ))}
              </Select>
            )}
          </V2Field>
        </div>
      ) : null}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        {result}
        {c.price === 'delta' || ownCost ? (
          <span className="flex flex-wrap items-center gap-2">
            <Chip tone="info" data="exception">{s.exception}</Chip>
            {/* One reset per choice: the price and the cost are two decisions (row 254). */}
            {c.price === 'delta' ? (
              <button type="button" className="inline-flex min-h-11 items-center px-2 text-[11px] font-bold underline underline-offset-2 text-text-secondary" onClick={() => set({ price: 'follow', usd: '' })} data-v2-inherit={id}>
                {s.backToInherited}
              </button>
            ) : null}
            {ownCost ? (
              <button type="button" className="inline-flex min-h-11 items-center px-2 text-[11px] font-bold underline underline-offset-2 text-text-secondary" onClick={() => set(followCost())} data-v2-inherit-cost={id}>
                {s.resetCost}
              </button>
            ) : null}
          </span>
        ) : null}
      </div>
    </div>
  );
}

// Only visible, selected scopes can be sent by draftWire. Preserve every other
// draft entry and every colour's independent cost settings.
export function ColourBulkBar({ colourIds }: { colourIds: readonly string[] }) {
  const v2 = useV2();
  const s = useV2Strings();
  const lang = useV2Lang();
  const [amount, setAmount] = useState('');
  if (!v2?.mode || !v2.money || !v2.draft) return null;
  const ticked = colourIds.filter(id => v2.selectedColours.has(id));
  if (!ticked.length) return null;
  const usd = cleanUsd(amount, { signed: true });
  const apply = (restore: boolean) => {
    if (!restore && !usd) return;
    if (restore && !window.confirm(lang === 'ar' ? `إزالة فروق الأسعار والعودة إلى سعر الموديل لـ ${ticked.length} من الألوان؟`
      : lang === 'ckb' ? `جیاوازی نرخ بۆ ${ticked.length} ڕەنگ بسڕدرێتەوە و نرخ بگەڕێتەوە بۆ مۆدێل؟`
      : `Remove adjustments and restore the model price for ${ticked.length} colours?`)) return;
    v2.setDraft(x => ({
      ...x, colours: { ...x.colours, ...Object.fromEntries(ticked.map(id => [id, restore
        ? { ...(x.colours[id] ?? FOLLOW_COLOUR), price: 'follow' as const, usd: '' }
        : { ...(x.colours[id] ?? FOLLOW_COLOUR), price: 'delta' as const, usd: usd! }])) },
    }));
    setAmount('');
    v2.clearColours();
  };
  return <div className="vm-bar" data-v2-colour-bulk>
    <div className="vm-amount"><UsdInput signed value={amount} onChange={setAmount} label={s.overModel} placeholder="± 0.00" data="colour-bulk-usd" /></div>
    <button type="button" className="vm-text" disabled={!usd} onClick={() => apply(false)}>{s.applySelected} ({ticked.length})</button>
    <button type="button" className="vm-text" onClick={() => apply(true)} data-v2-colours-follow>{s.backToInherited}</button>
    {v2.selectedColours.size > ticked.length && <small>{lang === 'ar' ? 'تُطبّق الأسعار على الألوان المعروضة فقط' :
      lang === 'ckb' ? 'نرخ تەنها بۆ ڕەنگە دیارەکانە' : 'Pricing applies only to visible colours'}</small>}
  </div>;
}
