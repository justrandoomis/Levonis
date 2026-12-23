import React, { useId, useState } from 'react';
import { ChartNoAxesCombined, Eye, EyeOff } from 'lucide-react';
import { useLanguage } from '../../LanguageContext';
import { formatIqd } from '../../lib/api';
import { adminDate, adminShortDate, EmptyState, Panel, StatusTabs } from '../adminKit';
import { chartPaths, chartStep, periods, valueFor, type Measure, type OrderDay } from './overviewSeries';

const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 2 });
const short = (date: string, lang: string) => adminShortDate(date, lang).slice(0, 5);

function changeLabel(current: number | null, prior: number | null) {
  if (current == null || !prior) return null;
  const delta = Math.round((current / prior - 1) * 1000) / 10;
  return <bdi dir="ltr" className="adm-ov-change" data-sign={Math.sign(delta)}>
    <span aria-hidden="true">{delta === 0 ? '' : delta > 0 ? '↗ ' : '↘ '}</span>
    <span className="sr-only">{delta > 0 ? '+' : delta < 0 ? '−' : ''}</span>{Math.abs(delta).toLocaleString('en')}%
  </bdi>;
}

export function OverviewTrend({ days, previous = [], showMoney }: {
  days: OrderDay[];
  previous?: OrderDay[];
  showMoney: boolean;
}) {
  const { loc, lang, dir } = useLanguage();
  const [range, setRange] = useState('7');
  const [measure, setMeasure] = useState<Measure>('sales');
  const [compare, setCompare] = useState(true);
  const [cursor, setCursor] = useState<number | null>(null);
  const id = useId();
  const { current, prior } = periods(days, previous, Number(range));
  const sales = showMoney && current.every((d) => d.revenue_iqd != null);
  const measures: Measure[] = sales ? ['sales', 'orders'] : ['orders'];
  if (sales && current.every((d) => d.sales_orders != null)) measures.push('average');
  const metric = measures.includes(measure) ? measure : 'orders';
  const labels = {
    sales: loc('قيمة الطلبات', 'Order value', 'بەهای داواکارییەکان'),
    orders: loc('عدد الطلبات', 'Orders', 'ژمارەی داواکارییەکان'),
    average: loc('متوسط الطلب', 'Average order', 'تێکڕای داواکاری'),
  };
  const previousLabel = loc('الفترة السابقة', 'Previous period', 'ماوەی پێشوو');
  const format = (n: number | null, key: Measure) => n == null ? '—'
    : key === 'orders' ? n.toLocaleString('en') : formatIqd(n);
  const last = current.length - 1;
  const active = Math.min(cursor ?? last, last);
  const primary = current.map((row) => valueFor([row], metric));
  const secondary = prior.map((row) => valueFor([row], metric));
  const comparable = secondary.some((n) => n != null);
  const ToggleIcon = compare ? Eye : EyeOff;
  const hasOrders = current.some((row) => row.orders > 0);
  const showPrior = comparable && compare;
  const step = chartStep(showPrior ? [...primary, ...secondary] : primary);
  const plot = chartPaths(primary, step * 4);
  const reference = showPrior && chartPaths(secondary, step * 4);
  const position = (i: number) => 100 * i / Math.max(1, last) + '%';
  const date = adminDate(current[active].day, lang);
  const value = format(primary[active], metric);
  const priorValue = showPrior ? format(secondary[active], metric) : null;
  const interval = (rows: OrderDay[]) => (
    <bdi dir="ltr">{short(rows[0].day, lang)} – {short(rows.at(-1)!.day, lang)}</bdi>
  );

  return (
    <Panel as="h3" title={loc('أداء المتجر', 'Store performance', 'ئەدای فرۆشگا')} className="adm-ov-trend" actions={
      <StatusTabs
        label={loc('الفترة', 'Period', 'ماوە')}
        options={[
          { id: '7', label: loc('7 أيام', '7 days', '7 ڕۆژ') },
          { id: '30', label: loc('30 يومًا', '30 days', '30 ڕۆژ') },
        ]}
        value={range}
        onChange={(next) => { setRange(next); setCursor(null); }}
      />
    }>
      <div className="adm-ov-metrics" role="group" aria-label={loc('مؤشر الرسم البياني', 'Chart metric', 'پێوەری هێڵکاری')}>
        {measures.map((key) => {
          const total = valueFor(current, key);
          const body = <>
            <span>{labels[key]} {compare && changeLabel(total, valueFor(prior, key))}</span>
            <strong><bdi dir="ltr">{format(total, key)}</bdi></strong>
          </>;
          return measures.length === 1 ? <div key={key}>{body}</div> : (
            <button key={key} type="button" aria-pressed={key === metric} data-measure={key}
              onClick={() => { setMeasure(key); setCursor(null); }}>{body}</button>
          );
        })}
      </div>
      {!hasOrders && !prior.some((row) => row.orders > 0) ? (
        <EmptyState icon={<ChartNoAxesCombined />} title={loc('لا توجد طلبات في هذه الفترة', 'No orders in this period', 'لەم ماوەیەدا هیچ داواکارییەک نییە')} />
      ) : (
        <>
          <div className="adm-ov-plot" dir="ltr" data-long={last > 6 || undefined}>
            {[0, 1, 2, 3, 4].map((i) => (
              <span className="adm-ov-rule" key={i} style={{ bottom: i * 25 + '%' }} aria-hidden="true">
                <b>{compact.format(i * step)}</b>
              </span>
            ))}
            <svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">
              <defs>
                <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
                  <stop stopColor="currentColor" stopOpacity=".22" />
                  <stop offset="1" stopColor="currentColor" stopOpacity=".015" />
                </linearGradient>
              </defs>
              <path fill={`url(#${id})`} d={plot.area} />
              {reference && <path d={reference.line} fill="none" stroke="var(--ov-comparison)" strokeWidth="2" strokeDasharray="5 5" vectorEffect="non-scaling-stroke" />}
              <path d={plot.line} stroke="currentColor" strokeWidth="3" strokeLinecap="round" fill="none" vectorEffect="non-scaling-stroke" />
            </svg>
            {current.map((row, i) => (
              <React.Fragment key={row.day}>
                {(last <= 6 || i === last || i % 6 === 0) && (
                  <small style={{ left: position(i) }} aria-hidden="true">{short(row.day, lang)}</small>
                )}
                {plot.ys[i] != null && (i === active || (last <= 6 && cursor == null)) && (
                  <i aria-hidden="true" data-active={active === i} style={{ left: position(i), top: plot.ys[i] + '%' }} />
                )}
              </React.Fragment>
            ))}
            {cursor != null && (
              <div className="adm-ov-probe" aria-hidden="true" style={{ left: position(active) }}>
                <div dir={dir} data-end={active > last / 2}>
                  {date}
                  <strong><bdi dir="ltr">{value}</bdi></strong>
                  {priorValue && <span>{short(prior[active].day, lang)} · <bdi dir="ltr">{priorValue}</bdi></span>}
                </div>
              </div>
            )}
            <input type="range" min={0} max={last} value={active}
              aria-label={labels[metric]}
              aria-valuetext={`${date} · ${value}${priorValue ? ' · ' + previousLabel + ' ' + priorValue : ''}`}
              onChange={(e) => setCursor(e.currentTarget.valueAsNumber)}
              onFocus={() => setCursor(active)}
              onBlur={() => setCursor(null)}
              onKeyDown={(e) => { if (e.key === 'Escape') setCursor(null); }}
              onPointerDown={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                setCursor(Math.round(last * (e.clientX - rect.left) / rect.width));
              }}
              onPointerMove={(e) => {
                if (e.pointerType !== 'mouse' || e.buttons) return;
                const rect = e.currentTarget.getBoundingClientRect();
                setCursor(Math.min(last, Math.max(0, Math.round((e.clientX - rect.left) * last / rect.width))));
              }}
              onPointerLeave={(e) => { if (e.pointerType === 'mouse') setCursor(null); }}
            />
          </div>
          <div className="adm-ov-key">
            <span>{interval(current)}</span>
            {comparable && <button type="button" aria-pressed={compare} onClick={() => setCompare(!compare)}>
              {previousLabel} {interval(prior)} <ToggleIcon aria-hidden="true" size={14} />
            </button>}
          </div>
        </>
      )}
      <p className="adm-ov-note">
        {metric === 'orders'
          ? loc('يشمل العدد الطلبات الملغاة.', 'The count includes cancelled orders.', 'ژمارەکە داواکارییە هەڵوەشاوەکانیش دەگرێتەوە.')
          : loc('تُستثنى الطلبات الملغاة من القيمة والمتوسط.', 'Order value and average exclude cancelled orders.', 'داواکارییە هەڵوەشاوەکان لە بەها و تێکڕادا هەژمار ناکرێن.')}
      </p>
    </Panel>
  );
}
