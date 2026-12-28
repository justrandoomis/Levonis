import React, { useEffect, useRef, useState } from 'react';
import { Camera, ChevronDown, ChevronUp, ImagePlus, Pencil, Search, X } from 'lucide-react';
import { useMotion } from '../../lib/motion';
import { useLanguage } from '../../LanguageContext';

interface Props {
  preview?: Blob;
  sample?: string;
  children: React.ReactNode;
  close: () => void;
  edit?: () => void;
  onGallery: () => void;
  onCamera: () => void;
  onText: () => void;
}

export default function VisualTray({ preview, sample, children, close, edit, onGallery, onCamera, onText }: Props) {
  const { loc } = useLanguage();
  const container = useRef<HTMLDivElement>(null);
  const gesture = useRef<{ start: number; size: number; id: number } | null>(null);
  const [percent, setPercent] = useState(0);
  const [moving, setMoving] = useState(false);
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    if (!preview) return;
    const url = URL.createObjectURL(preview);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [preview]);
  const expandable = Boolean(preview || sample);
  const down = percent > 0;
  const label = down ? loc('وسّع النتائج', 'Expand results', 'ئەنجامەکان فراوان بکە')
    : loc('اعرض العيّنة', 'Show sample', 'نموونەکە پیشان بدە');
  const refine = sample ? loc('اختر نقطة أخرى', 'Pick another point', 'خاڵێکی تر هەڵبژێرە')
    : loc('عدّل القص', 'Refine crop', 'بڕینەکە بگۆڕە');
  const pointer = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.type === 'pointerdown') {
      if (!e.isPrimary || e.button !== 0) return;
      gesture.current = { start: e.clientY, size: percent, id: e.pointerId };
      e.currentTarget.setPointerCapture(e.pointerId);
      setMoving(true);
      return;
    }
    const start = gesture.current;
    if (!start || start.id !== e.pointerId) return;
    const dy = e.clientY - start.start;
    if (e.type === 'pointermove') {
      setPercent(Math.min(64, Math.max(0, start.size + dy * 100 / (container.current?.clientHeight || 1))));
    } else {
      gesture.current = null;
      setMoving(false);
      if (e.type !== 'pointerup') setPercent(start.size);
      else setPercent(Math.abs(dy) < 6 ? (start.size ? 0 : 60) : Math.abs(dy) > 28 ? (dy > 0 ? 60 : 0) : start.size);
    }
  };
  const icon = 'grid size-11 shrink-0 place-items-center rounded-full hover:bg-surface-selected focus-visible:ring-2 focus-visible:ring-focus';
  const { reduced } = useMotion();
  const transition = moving || reduced ? undefined : 'top 200ms ease-out, height 200ms ease-out';
  return <div ref={container} className="relative h-full overflow-hidden bg-onyx">
    {expandable && <div aria-hidden={!down} className="absolute inset-x-0 top-0 flex items-center justify-center overflow-hidden"
      style={{ transition, height: percent + '%', backgroundColor: sample }}>
      {preview && src && <img src={src} alt="" className="h-full w-full object-contain" />}
      {sample && <bdi dir="ltr" className="rounded-full bg-black/60 px-5 py-2 font-mono text-lg font-bold text-white">{sample}</bdi>}
      {edit && down && <button type="button" onClick={edit} className="absolute bottom-3 flex min-h-11 items-center gap-2 rounded-full bg-black/75 px-4 text-sm font-bold text-white">
        <Pencil size={15} aria-hidden="true" />{refine}
      </button>}
    </div>}
    <section data-testid="visual-search-tray" data-expanded={!down}
      className="absolute inset-x-0 bottom-0 flex flex-col overflow-hidden rounded-t-2xl bg-canvas text-text-primary"
      style={{ transition, top: percent + '%', paddingTop: down ? 0 : 'env(safe-area-inset-top)' }}>
      {expandable && <button type="button" data-testid="visual-search-handle" aria-label={label} aria-expanded={!down}
        style={{ cursor: 'ns-resize' }}
        className="relative grid h-8 w-full shrink-0 touch-none select-none place-items-center focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus"
        onPointerDown={pointer} onPointerMove={pointer} onPointerUp={pointer} onPointerCancel={pointer} onLostPointerCapture={pointer}
        onClick={event => { if (!event.detail) setPercent(down ? 0 : 60); }}
        onKeyDown={event => {
          if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault();
            setPercent(event.key === 'ArrowUp' ? 0 : 60);
          }
        }}>
        <span className="h-1 w-12 rounded-full bg-text-muted opacity-50" />
        {down ? <ChevronUp aria-hidden="true" size={16} className="absolute end-5 text-text-muted" />
          : <ChevronDown aria-hidden="true" size={16} className="absolute end-5 text-text-muted" />}
      </button>}
      <div className="flex shrink-0 items-center gap-1 px-3 pb-2 pt-1">
        {expandable && <button type="button" onClick={edit ?? (() => setPercent(down ? 0 : 60))}
          aria-label={edit ? refine : label} data-testid="visual-search-thumbnail"
          className="relative size-12 shrink-0 rounded-xl border-2 border-current text-accent bg-surface-raised p-0.5">
          {preview && src && <img src={src} alt="" className="size-full rounded-lg object-cover" />}
          {sample && <span className="block size-full rounded-lg" style={{ backgroundColor: sample }} />}
          {edit && <span style={{ bottom: -4 }} className="absolute -end-1 rounded-full bg-primary-fill p-1 text-canvas"><Pencil size={12} /></span>}
        </button>}
        <button type="button" onClick={onText} className="mx-1 flex min-h-11 min-w-0 flex-1 items-center justify-center gap-1 rounded-full border border-border-subtle bg-surface px-2 text-sm font-bold">
          <Search size={17} className="shrink-0" aria-hidden="true" />{loc('بحث بالاسم', 'Search', 'گەڕان')}
        </button>
        <button type="button" className={icon} aria-label={loc('فتح الكاميرا', 'Open camera', 'کامێرا بکەرەوە')} onClick={onCamera} data-testid="visual-search-camera"><Camera size={21} /></button>
        <button type="button" className={icon} aria-label={loc('صورة أخرى', 'Another photo', 'وێنەیەکی تر')} onClick={onGallery} data-testid="visual-search-gallery"><ImagePlus size={21} /></button>
        <button type="button" aria-label={loc('إغلاق', 'Close', 'داخستن')} className={icon} onClick={close}><X size={23} /></button>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-3 pb-[max(1rem,env(safe-area-inset-bottom))] pt-1">
        {children}
      </div>
    </section>
  </div>;
}
