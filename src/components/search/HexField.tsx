import React, { useId, useState } from 'react';
import { Check, Copy, Search } from 'lucide-react';
import { useLanguage } from '../../LanguageContext';
import { normaliseHex } from './visualHex';

export function CopyHex({ hex }: { hex: string }) {
  const { loc } = useLanguage();
  const [copied, setCopied] = useState<'ok' | 'select'>();
  const label = loc('انسخ كود اللون', 'Copy HEX', 'کۆدی ڕەنگ کۆپی بکە');
  return <button type="button" title={label} aria-label={label} data-testid="visual-search-copy"
    className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-xl px-2 text-xs hover:bg-surface-selected focus-visible:ring-2 focus-visible:ring-focus"
    onClick={async event => {
      const button = event.currentTarget;
      try {
        await navigator.clipboard.writeText(hex);
        setCopied('ok');
      } catch {
        const value = button.parentElement?.querySelector('input[type=text], [data-testid=visual-search-sample]');
        if (value instanceof HTMLInputElement) { value.focus(); value.select(); }
        else if (value) window.getSelection()?.selectAllChildren(value);
        setCopied('select');
      }
    }}>
    {copied === 'ok' ? <Check size={17} /> : <Copy size={17} />}
    <span role="status" className={copied === 'select' ? '' : 'sr-only'}>
      {copied === 'ok' ? loc('تم النسخ', 'Copied', 'کۆپی کرا') : copied === 'select' && loc('انسخ النص المحدد', 'Copy selection', 'دیاریکراو کۆپی بکە')}
    </span>
  </button>;
}

/** The draft never changes the committed query until the user submits. */
export default function HexField({ value = '', submit }: { value?: string; submit: (hex: string) => void }) {
  const { loc } = useLanguage();
  const [draft, setDraft] = useState(value);
  const [invalid, setInvalid] = useState(false);
  const id = useId();
  const hex = normaliseHex(draft);
  const label = loc('كود اللون HEX', 'HEX colour code', 'کۆدی ڕەنگی HEX');
  const update = (text: string) => { setDraft(text); setInvalid(false); };
  const search = () => {
    if (!hex) { setInvalid(true); return; }
    update(hex);
    submit(hex);
  };
  return <div>
    <div className="flex items-center gap-1 rounded-2xl border border-border-subtle bg-surface-raised p-1">
      <label className="relative mx-1 grid size-10 shrink-0 cursor-pointer place-items-center overflow-hidden focus-within:ring-2 focus-within:ring-focus rounded-xl border border-border-subtle"
        style={{ background: hex || 'conic-gradient(#e25943,#f1cd5b,#84b677,#46acbe,#7766b8,#e25943)' }}>
        <span className="sr-only">{loc('اختر لوناً', 'Pick a colour', 'ڕەنگێک دیاری بکە')}</span>
        <input type="color" className="absolute inset-0 size-full cursor-pointer opacity-0" value={hex || '#556B2F'}
          data-testid="visual-search-picker" onChange={e => update(e.currentTarget.value.toUpperCase())} />
      </label>
      <input type="text" dir="ltr" className="min-h-11 min-w-0 flex-1 rounded-lg bg-transparent px-1 font-mono text-base font-bold text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-focus"
        aria-label={label} data-testid="visual-search-hex" value={draft} placeholder="#RRGGBB" maxLength={24}
        spellCheck={false} autoComplete="off" aria-invalid={invalid} aria-describedby={invalid ? id : undefined}
        onChange={e => update(e.currentTarget.value)}
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); search(); } }} />
      {hex && <CopyHex key={hex} hex={hex} />}
      <button type="button" data-testid="visual-search-hex-submit" aria-label={loc('ابحث باللون', 'Match colour', 'بە ڕەنگ بگەڕێ')}
        className="grid size-11 shrink-0 place-items-center rounded-xl bg-primary-fill text-canvas focus-visible:ring-2 focus-visible:ring-focus" onClick={search}>
        <Search size={19} aria-hidden="true" />
      </button>
    </div>
    {invalid && <p id={id} role="alert" className="mt-1 text-sm font-semibold text-text-primary">
      {loc('أدخل ٣ أو ٦ خانات مثل ‎#AF5 أو ‎#AAFF55', 'Enter 3 or 6 hex digits, e.g. #AF5 or #AAFF55', '٣ یان ٦ خانە بنووسە وەک ‎#AF5 یان ‎#AAFF55')}
    </p>}
  </div>;
}
