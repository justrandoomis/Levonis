import React, { useEffect, useId, useState } from 'react';
import { ChevronDown, RotateCcw } from 'lucide-react';
import {
  DIMENSION_KEYS,
  emptyDimensions,
  resolveDimensions,
  type ProductDimensionsV2,
} from '../../../lib/productTypes';
import { Field, Grid, btnGhost } from './formUi';
import { toAsciiDigits } from '../../../lib/localeNumber';
import { useOptionalLanguage } from '../../../LanguageContext';


/** Format a canonical integer without floating-point arithmetic. */
export function formatScaledInteger(value: number | null, scale: 10 | 1000): string {
  if (value === null) return '';
  const whole = Math.floor(value / scale);
  const remainder = value % scale;
  if (remainder === 0) return String(whole);
  return `${whole}.${String(remainder).padStart(String(scale).length - 1, '0').replace(/0+$/, '')}`;
}

/**
 * Parse the visible decimal as digits and a scale, not IEEE-754. Only
 * precision that maps exactly to grams/millimetres is accepted.
 */
export function parseScaledInteger(text: string, scale: 10 | 1000): number | null {
  // Arabic-Indic digits and the Arabic decimal separator are read as typed (owner report 2026-10-10:
  // «٦٠» in a box field was dropped key by key and the box never reached pricing) — and a DECIMAL comma
  // too, as the cost and the CBM read it (typedDecimalText): «60,5» is 60.5; «1,500» stays unreadable
  // (a thousands separator or a decimal comma? never guessed).
  const clean = toAsciiDigits(text).trim().replace(/\u066b/g, '.').replace(/^(\d+),(\d{0,2})$/, '$1.$2');
  if (clean === '') return null;
  const precision = String(scale).length - 1;
  const match = clean.match(new RegExp(`^(\\d+)(?:\\.(\\d{0,${precision}}))?$`));
  if (!match) return null;
  const fraction = (match[2] ?? '').padEnd(precision, '0');
  const exact = BigInt(match[1]) * BigInt(scale) + BigInt(fraction || '0');
  if (exact <= 0n || exact > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(exact);
}

export const gramsToKilograms = (grams: number | null): string => formatScaledInteger(grams, 1000);
export const kilogramsToGrams = (kilograms: string): number | null => parseScaledInteger(kilograms, 1000);
export const millimetresToCentimetres = (millimetres: number | null): string =>
  formatScaledInteger(millimetres, 10);
export const centimetresToMillimetres = (centimetres: string): number | null =>
  parseScaledInteger(centimetres, 10);

/**
 * An inherited measurement is guidance, not input state. Name both its source
 * and visible unit so an empty override cannot be mistaken for missing data.
 */
export function inheritedMeasurementPlaceholder(
  value: number | null | undefined,
  scale: 10 | 1000,
  lang?: string
): string {
  const formatted = formatScaledInteger(value ?? null, scale);
  if (!formatted) return '';
  const unit = scale === 1000 ? 'kg' : 'cm';
  const label = lang === 'ckb' ? 'بۆماوە' : lang === 'en' ? 'Inherited' : lang === 'ar' ? 'موروث' : 'Inherited / من الأعلى';
  return `${label} · ${formatted} ${unit}`;
}

/** Under a measurement whose text cannot be read: never a silent drop (the value stays the last one read). */
const UNREADABLE: Readonly<Record<'ar' | 'en' | 'ckb', (example: string) => string>> = {
  ar: (ex) => `رقم غير مقروء، فلن يُحفظ؛ اكتبه مثل ${ex}`,
  en: (ex) => `This number cannot be read, so it will not be saved; write it like ${ex}`,
  ckb: (ex) => `ئەم ژمارەیە ناخوێندرێتەوە، بۆیە پاشەکەوت ناکرێت؛ وەک ${ex} بینووسە`,
};

export function MeasurementInput({
  value,
  inherited,
  id,
  scale,
  onChange,
}: {
  value: number | null;
  inherited?: number | null;
  id?: string;
  scale: 10 | 1000;
  onChange: (value: number | null) => void;
}) {
  const [text, setText] = useState(() => formatScaledInteger(value, scale));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) setText(formatScaledInteger(value, scale));
  }, [value, focused, scale]);

  const lang = useOptionalLanguage();
  const inheritedText = inheritedMeasurementPlaceholder(inherited, scale, lang);
  const unreadable = focused && text.trim() !== '' && parseScaledInteger(text, scale) === null;
  return (
    <>
    <input
      id={id}
      className="lv-input text-sm"
      dir="ltr"
      inputMode="decimal"
      value={text}
      placeholder={inheritedText}
      onFocus={() => setFocused(true)}
      onChange={(event) => {
        const next = event.target.value;
        setText(next);
        if (next.trim() === '') {
          onChange(null);
          return;
        }
        const parsed = parseScaledInteger(next, scale);
        if (parsed !== null) onChange(parsed);
      }}
      onBlur={() => {
        setFocused(false);
        // Invalid or over-precise text never entered state. Restore the value
        // that will really be saved rather than implying otherwise.
        setText(formatScaledInteger(value, scale));
      }}
      aria-invalid={unreadable || undefined}
    />
    {unreadable && (
      <p className="mt-1 text-[11px] text-red-300" role="status" data-measure-unreadable>
        {(UNREADABLE[lang === 'en' || lang === 'ckb' ? lang : 'ar'])(scale === 10 ? '60.5' : '1.25')}
      </p>
    )}
    </>
  );
}

export function DimensionsSection({
  dimensions,
  onChange,
  inherited,
  collapsible = false,
  label,
  flags = false,
}: {
  dimensions: ProductDimensionsV2;
  onChange: (next: ProductDimensionsV2) => void;
  /** Placeholder values only; never copied into override state. */
  inherited?: ProductDimensionsV2;
  collapsible?: boolean;
  label?: string;
  /**
   * The PRODUCT's own measures (not a model's override): the packaged weight
   * and the box sides carry the central required-field flags («ناقص», owner
   * brief 2026-10-10).
   */
  flags?: boolean;
}) {
  const lang = useOptionalLanguage();
  const t = (ar: string, en: string, ckb: string) => lang === 'en' ? en : lang === 'ckb' ? ckb : ar;
  const customCount = DIMENSION_KEYS.filter((key) => dimensions[key] !== null).length;
  // Selection-level editors stay compact on first render even when they
  // already contain overrides; the badge still makes that state visible.
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const effective = resolveDimensions(inherited ?? emptyDimensions(), dimensions);
  const set = (key: keyof ProductDimensionsV2, value: number | null) =>
    onChange({ ...dimensions, [key]: value });
  const impossible =
    effective.net_weight_g !== null &&
    effective.package_weight_g !== null &&
    effective.package_weight_g < effective.net_weight_g;

  const body = (
    <div className="grid gap-5">
      <div>
        <h4 className="mb-2.5 text-[13px] font-bold text-text-primary">
          {t('المنتج نفسه','Product','بەرهەم')}
        </h4>
        {!collapsible && (
          <p className="mb-3 text-[11.5px] leading-[1.6] text-text-secondary">
            {t('أبعاد المنتج من دون التغليف','Product dimensions without packaging','ڕەهەندەکانی بەرهەم بەبێ پێچانەوە')}
          </p>
        )}
        <Grid cols={2}>
          <Field ar="الوزن الصافي" en="Net weight" ckb="کێشی پوخت" hint={t('كيلوغرام','kg','کیلۆگرام')}>
            <MeasurementInput value={dimensions.net_weight_g} inherited={inherited?.net_weight_g} scale={1000} onChange={(value) => set('net_weight_g', value)} />
          </Field>
          <div />
          <Field ar="العرض" en="Width" ckb="پانی" hint={t('سنتيمتر','cm','سانتیمەتر')}>
            <MeasurementInput value={dimensions.width_mm} inherited={inherited?.width_mm} scale={10} onChange={(value) => set('width_mm', value)} />
          </Field>
          <Field ar="العمق" en="Depth" ckb="قووڵایی" hint={t('سنتيمتر','cm','سانتیمەتر')}>
            <MeasurementInput value={dimensions.depth_mm} inherited={inherited?.depth_mm} scale={10} onChange={(value) => set('depth_mm', value)} />
          </Field>
          <Field ar="الارتفاع" en="Height" ckb="بەرزی" hint={t('سنتيمتر','cm','سانتیمەتر')}>
            <MeasurementInput value={dimensions.height_mm} inherited={inherited?.height_mm} scale={10} onChange={(value) => set('height_mm', value)} />
          </Field>
        </Grid>
      </div>

      {/* The product's own box (not a model's override) is where the estimate confirmation sends the owner (§4.9). */}
      <div data-package-measures={collapsible ? undefined : ''}>
        <h4 className="mb-2.5 text-[13px] font-bold text-text-primary">
          {t('صندوق الشحن','Shipping box','سندووقی گواستنەوە')}
        </h4>
        {!collapsible && (
          <p className="mb-3 text-[11.5px] leading-[1.6] text-text-secondary">
            {t('يستخدم الناقل أبعاد الصندوق ووزنه مع التغليف','The carrier uses the packed weight and box dimensions.','گواستەرەوە کێشی پێچراو و ڕەهەندەکانی سندووق بەکاردەهێنێت.')}
          </p>
        )}
        <Grid cols={2}>
          <Field ar="الوزن مع التغليف" en="Packaged weight" ckb="کێش لەگەڵ پێچانەوە" hint={t('كيلوغرام','kg','کیلۆگرام')} need={flags ? 'PACKAGE_WEIGHT' : undefined} error={impossible ? t('الصندوق أخف من محتواه — راجع أحد الرقمين','Packed weight is below net weight','کێشی سندووق لە کێشی ناوەڕۆکەکەی کەمترە') : null}>
            <MeasurementInput value={dimensions.package_weight_g} inherited={inherited?.package_weight_g} scale={1000} onChange={(value) => set('package_weight_g', value)} />
          </Field>
          <div />
          <Field ar="عرض الصندوق" en="Box width" ckb="پانی سندووق" hint={t('سنتيمتر','cm','سانتیمەتر')} need={flags && !dimensions.package_width_mm ? 'PACKAGE_BOX' : undefined}>
            <MeasurementInput value={dimensions.package_width_mm} inherited={inherited?.package_width_mm} scale={10} onChange={(value) => set('package_width_mm', value)} />
          </Field>
          <Field ar="عمق الصندوق" en="Box depth" ckb="قووڵایی سندووق" hint={t('سنتيمتر','cm','سانتیمەتر')} need={flags && !dimensions.package_depth_mm ? 'PACKAGE_BOX' : undefined}>
            <MeasurementInput value={dimensions.package_depth_mm} inherited={inherited?.package_depth_mm} scale={10} onChange={(value) => set('package_depth_mm', value)} />
          </Field>
          <Field ar="ارتفاع الصندوق" en="Box height" ckb="بەرزی سندووق" hint={t('سنتيمتر','cm','سانتیمەتر')} need={flags && !dimensions.package_height_mm ? 'PACKAGE_BOX' : undefined}>
            <MeasurementInput value={dimensions.package_height_mm} inherited={inherited?.package_height_mm} scale={10} onChange={(value) => set('package_height_mm', value)} />
          </Field>
        </Grid>
        <BoxVolume d={effective} />
      </div>

      {customCount > 0 && collapsible && (
        <button type="button" className={`${btnGhost} justify-self-start`} onClick={() => {
            if (window.confirm(t('مسح الأبعاد المخصصة والرجوع للقيم الموروثة؟','Clear custom measurements and inherit all dimensions?','پێوانە تایبەتەکان بسڕدرێنەوە و نرخە بۆماوەکان بەکاربهێنرێن؟'))) onChange(emptyDimensions());
          }} data-dimensions-clear>
          <RotateCcw className="h-3.5 w-3.5" /> {t('مسح التخصيص','Inherit all','سڕینەوەی تایبەتمەندی')}
        </button>
      )}
    </div>
  );

  if (!collapsible) return body;

  return (
    <div className="mt-2.5 min-w-0 rounded-lg border border-border-subtle" data-dimensions-editor>
      <button
        type="button"
        className="flex min-h-10 w-full min-w-0 items-center gap-2 px-2.5 text-start"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
      >
        <ChevronDown className={`h-4 w-4 shrink-0 text-text-muted transition-transform ${open ? 'rotate-180' : ''}`} />
        <span className="min-w-0 flex-1 truncate text-[12px] font-bold text-text-secondary">
          {label ?? 'الأبعاد والوزن / Dimensions & weight'}
        </span>
        <span
          className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${customCount > 0 ? 'lv-chip [--chip:var(--color-info)]' : 'bg-surface-selected text-text-muted'}`}
          data-dimensions-mode={customCount > 0 ? 'custom' : 'inherit'}
        >
          {customCount > 0 ? `${t('مخصص','Custom','تایبەت')} ${customCount}` : t('موروث','Inherited','بۆماوە')}
        </span>
      </button>
      <div id={panelId} inert={!open} className={`grid min-w-0 transition-[grid-template-rows] duration-200 ${open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'}`}>
        <div className="min-h-0 min-w-0 overflow-hidden">
          <div className="border-t border-border-subtle p-2.5">
            <p className="mb-3 text-[10px] leading-relaxed text-text-muted">
              {t('اترك الحقل فارغًا ليرث الرقم الظاهر من المستوى السابق.','Leave blank to inherit the value shown.','بەتاڵی بهێڵەوە بۆ بەکارهێنانی بەهای پیشاندراو.')}
            </p>
            {body}
          </div>
        </div>
      </div>
    </div>
  );
}

function BoxVolume({ d }: { d: ProductDimensionsV2 }) {
  const lang = useOptionalLanguage();
  const { package_width_mm: width, package_depth_mm: depth, package_height_mm: height } = d;
  if (width === null || depth === null || height === null) return null;
  const litres = Math.round((width * depth * height) / 100_000) / 10;
  return (
    <p className="mt-3 text-[11.5px] leading-[1.6] text-text-secondary">
      {lang === 'en' ? 'Calculated volume' : lang === 'ckb' ? 'قەبارەی هەژمارکراو' : 'حجم الصندوق المحسوب'} <span className="font-semibold text-text-primary tabular-nums">{litres}</span> {lang === 'en' ? 'L' : 'لتر'}
    </p>
  );
}
