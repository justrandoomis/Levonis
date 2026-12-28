import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Crop, Hand, Pipette, RotateCw, Search, Undo2, ZoomIn, ZoomOut } from 'lucide-react';
import { useLanguage } from '../../LanguageContext';
import type { CameraMode } from './searchPhoto';
import { centre, clamp, clipPoint, neighbourhood, pixelAt, rotateBox, selection, viewport, whole, type Box, type Point } from './visualGeometry';
import { rotatePhoto } from './visualImage';

export interface EditedPhoto { image: HTMLCanvasElement; crop: Box; hex?: string }
interface Props {
  initial: HTMLCanvasElement;
  mode: CameraMode;
  session: AbortSignal;
  onSubmit: (photo: EditedPhoto) => void;
  onError: () => void;
}

type Tool = 'pick' | 'crop' | 'pan';
interface Drag { id: number; start: Point; view: Box; anchor: Point }
interface Sample { image: HTMLCanvasElement; point: Point; crop: Box; hex?: string; noisy: boolean }

function useColour(image: HTMLCanvasElement, point: Point, crop: Box, active: boolean, session: AbortSignal) {
  const [sample, setSample] = useState<Sample>();
  useEffect(() => {
    if (!active || session.aborted) return;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    session.addEventListener('abort', cancel, { once: true });
    const { signal } = controller;
    const frame = requestAnimationFrame(() => {
      const read = async () => {
        const { processPixels } = await import('./visualPixels');
        if (signal.aborted) return;
        const b = neighbourhood(point, crop);
        const pixels = image.getContext('2d')!.getImageData(b.x, b.y, b.width, b.height);
        const { count, median, spread } = await processPixels(pixels, 9, signal);
        if (signal.aborted) return;
        const hex = count ? '#' + median.map(n => n.toString(16).padStart(2, '0')).join('').toUpperCase() : undefined;
        setSample({ image, point, crop, hex, noisy: spread > 32 });
      };
      void read().catch(() => { if (!signal.aborted) setSample({ image, point, crop, noisy: false }); });
    });
    return () => {
      cancelAnimationFrame(frame);
      session.removeEventListener('abort', cancel);
      cancel();
    };
  }, [image, point, crop, active, session]);
  // A tap must invalidate the previous swatch even before the next effect runs.
  return sample?.image === image && sample.point === point && sample.crop === crop ? sample : undefined;
}

export default function VisualEditor({ initial, mode, session, onSubmit, onError }: Props) {
  const { loc } = useLanguage();
  const colour = mode === 'colour';
  const [image, setImage] = useState(initial);
  const [tool, setTool] = useState<Tool>(colour ? 'pick' : 'crop');
  const [crop, setCrop] = useState(() => whole(initial));
  const [point, setPoint] = useState(() => centre(whole(initial)));
  const [zoom, setZoom] = useState(1);
  const [focus, setFocus] = useState(() => centre(whole(initial)));
  const canvas = useRef<HTMLCanvasElement>(null);
  const loupe = useRef<HTMLCanvasElement>(null);
  const drag = useRef<Drag | null>(null);
  const help = useId();
  const sample = useColour(image, point, crop, colour, session);
  const view = viewport(image, focus, zoom);
  const pick = colour && tool === 'pick';
  const px = (point.x + 0.5 - view.x) / view.width;
  const py = (point.y + 0.5 - view.y) / view.height;
  const ratio = image.width / image.height;
  const width = Math.max(1, Math.round(1080 * Math.min(1, ratio)));
  const height = Math.max(1, Math.round(1080 / Math.max(1, ratio)));

  useEffect(() => { canvas.current?.focus({ preventScroll: true }); }, []);

  // The preview is never sampled or uploaded. Guides draw over a bounded copy.
  useLayoutEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx) return;
    const area = viewport(image, focus, zoom);
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(image, area.x, area.y, area.width, area.height, 0, 0, width, height);
    const x = (crop.x - area.x) * width / area.width;
    const y = (crop.y - area.y) * height / area.height;
    const w = crop.width * width / area.width;
    const h = crop.height * height / area.height;
    ctx.fillStyle = 'rgba(0,0,0,.58)';
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    ctx.rect(x, y, w, h);
    ctx.fill('evenodd');
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#fff';
    ctx.strokeRect(x, y, w, h);
    if (tool === 'crop') {
      ctx.lineWidth = 7;
      ctx.shadowColor = '#111';
      ctx.shadowBlur = 5;
      for (const dx of [0, 1]) for (const dy of [0, 1]) {
        const left = x + w * dx;
        const top = y + h * dy;
        ctx.beginPath();
        ctx.moveTo(left + (dx ? -1 : 1) * Math.min(w / 3, 40), top);
        ctx.lineTo(left, top);
        ctx.lineTo(left, top + (dy ? -1 : 1) * Math.min(h / 3, 40));
        ctx.stroke();
      }
      ctx.shadowBlur = 0;
    }
    const lens = loupe.current?.getContext('2d');
    if (lens && pick) {
      lens.clearRect(0, 0, 90, 90);
      lens.imageSmoothingEnabled = false;
      lens.drawImage(image, point.x - 7, point.y - 7, 15, 15, 0, 0, 90, 90);
      lens.strokeStyle = '#000';
      lens.strokeRect(41.5, 41.5, 7, 7);
      lens.strokeStyle = '#fff';
      lens.strokeRect(40.5, 40.5, 9, 9);
    }
  }, [image, focus, zoom, crop, point, pick, width, height, tool]);

  const select = (box: Box) => {
    setCrop(box);
    setPoint(clipPoint(point, box));
  };
  const pointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const bounds = e.currentTarget.getBoundingClientRect();
    const at = pixelAt({ x: e.clientX, y: e.clientY }, bounds, drag.current?.view ?? view);
    if (e.type === 'pointerdown') {
      if (e.button !== 0 || drag.current) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      const last = { x: crop.x + crop.width - 1, y: crop.y + crop.height - 1 };
      const near = Math.min(Math.abs(at.x - crop.x), Math.abs(at.x - last.x)) / view.width * bounds.width < 22
        && Math.min(Math.abs(at.y - crop.y), Math.abs(at.y - last.y)) / view.height * bounds.height < 22;
      const anchor = near ? {
        x: at.x < crop.x + crop.width / 2 ? last.x : crop.x,
        y: at.y < crop.y + crop.height / 2 ? last.y : crop.y,
      } : at;
      drag.current = { id: e.pointerId, start: at, view, anchor };
    }
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    if (tool === 'pan') {
      setFocus({ x: d.view.x + d.view.width / 2 + d.start.x - at.x, y: d.view.y + d.view.height / 2 + d.start.y - at.y });
    } else if (pick) {
      setPoint(clipPoint(at, crop));
    } else if (e.type !== 'pointerdown') {
      const box = selection(d.anchor, at, image);
      if (box.width > 2 && box.height > 2) select(box);
    }
    if (e.type === 'pointerup') drag.current = null;
  };
  const keyboard = (e: React.KeyboardEvent) => {
    const dx = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    const dy = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!dx && !dy) return;
    e.preventDefault();
    const step = Math.max(1, Math.round(Math.max(view.width, view.height) / 50));
    if (tool === 'pan') {
      setFocus(clipPoint({ x: centre(view).x + dx * step, y: centre(view).y + dy * step }, whole(image)));
    } else if (pick) {
      const next = clipPoint({ x: point.x + dx * (e.shiftKey ? step : 1), y: point.y + dy * (e.shiftKey ? step : 1) }, crop);
      setPoint(next);
      if (zoom > 1) setFocus(next);
    } else {
      const last = { x: crop.x + crop.width - 1, y: crop.y + crop.height - 1 };
      const corner = e.shiftKey ? crop : last;
      const next = { x: corner.x + dx * step, y: corner.y + dy * step };
      select(selection(e.shiftKey ? last : crop, next, image));
    }
  };
  const rotate = () => {
    try {
      setImage(rotatePhoto(image));
      setCrop(rotateBox(crop, image));
      setPoint({ x: image.height - point.y - 1, y: point.x });
      setFocus({ x: image.height - focus.y - 1, y: focus.x });
    } catch { onError(); }
  };
  const changeZoom = (next: number) => {
    if (zoom === 1 || pick) setFocus(pick ? point : centre(crop));
    setZoom(clamp(next, 1, 6));
    if (next <= 1 && tool === 'pan') setTool(colour ? 'pick' : 'crop');
  };
  const reset = () => {
    setImage(initial);
    setCrop(whole(initial));
    setPoint(centre(whole(initial)));
    setFocus(centre(whole(initial)));
    setTool(colour ? 'pick' : 'crop');
    setZoom(1);
  };
  const buttons = [
    { icon: Crop, label: loc('قص', 'Crop', 'بڕین'), active: tool === 'crop', run: () => setTool('crop') },
    ...(colour ? [{ icon: Pipette, label: loc('قطّارة', 'Pick colour', 'ڕەنگ هەڵبژێرە'), active: pick, run: () => setTool('pick') }] : []),
    { icon: Hand, label: loc('تحريك', 'Pan', 'جوڵاندن'), active: tool === 'pan', run: () => setTool('pan'), disabled: zoom === 1 },
    { icon: ZoomIn, label: loc('تكبير', 'Zoom in', 'گەورەکردن'), run: () => changeZoom(zoom + 1), disabled: zoom >= 6 },
    { icon: ZoomOut, label: loc('تصغير', 'Zoom out', 'بچووککردن'), run: () => changeZoom(zoom - 1), disabled: zoom <= 1 },
    { icon: RotateCw, label: loc('تدوير', 'Rotate', 'سووڕاندن'), run: rotate },
    { icon: Undo2, label: loc('إعادة ضبط', 'Reset', 'گەڕاندنەوە'), run: reset },
  ];

  return (
    <div className="space-y-2">
      <div className="relative grid place-items-center overflow-hidden rounded-xl bg-surface-selected" dir="ltr">
        <div className="relative w-full" style={{ maxWidth: 'min(100%, ' + (ratio * 36) + 'dvh)' }}>
          <canvas ref={canvas} width={width} height={height} tabIndex={0} role="application" data-testid="visual-search-editor"
            aria-label={loc('تحرير الصورة', 'Edit photo', 'دەستکاریکردنی وێنە')} aria-describedby={help}
            onKeyDown={keyboard} onPointerDown={pointer} onPointerMove={pointer} onPointerUp={pointer}
            onPointerCancel={() => { drag.current = null; }} onLostPointerCapture={() => { drag.current = null; }}
            className={'block w-full touch-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus ' + (tool === 'pan' ? 'cursor-grab' : 'cursor-crosshair')} />
          {pick && px >= 0 && py >= 0 && px <= 1 && py <= 1 && (
            <div aria-hidden="true" className="pointer-events-none absolute size-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-snow ring-2 ring-onyx"
              style={{ left: px * 100 + '%', top: py * 100 + '%' }} />
          )}
        </div>
        {pick && <canvas ref={loupe} width={90} height={90} aria-hidden="true"
          className={'pointer-events-none absolute top-2 size-16 rounded-full border-2 border-snow shadow-lg sm:size-20 ' + (px < .5 ? 'right-2' : 'left-2')} />}
        {zoom > 1 && <span className="pointer-events-none absolute bottom-1 left-1 rounded bg-onyx/70 px-1.5 text-xs text-snow">{zoom}×</span>}
      </div>
      <div className="flex flex-wrap justify-center gap-0.5" role="group" aria-label={loc('أدوات الصورة', 'Photo tools', 'ئامرازەکانی وێنە')}>
        {buttons.map(({ icon: Icon, label, active, run, disabled }) => (
          <button key={label} type="button" onClick={run} aria-label={label} title={label} aria-pressed={active} disabled={disabled}
            className="grid size-11 place-items-center rounded-lg text-text-primary hover:bg-surface aria-pressed:bg-primary-fill aria-pressed:text-canvas focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-35">
            <Icon aria-hidden="true" size={19} />
          </button>
        ))}
      </div>
      <p className="text-center text-[13px] leading-relaxed text-text-secondary" id={help}>
        {pick ? loc('المس اللون أو حرّك القطّارة بالأسهم.', 'Touch a colour or move the picker with the arrow keys.', 'دەست لە ڕەنگەکە بدە یان بە تیرەکان بیجوڵێنە.')
          : tool === 'pan' ? loc('اسحب الصورة أو حرّكها بالأسهم.', 'Drag the picture or use the arrow keys.', 'وێنەکە ڕابکێشە یان بە تیرەکان بیجوڵێنە.')
          : loc('اسحب لتحديد المنطقة أو عدّل زواياها.', 'Drag to select an area or adjust its corners.', 'بۆ دیاریکردنی ناوچەکە ڕابکێشە یان گۆشەکانی بگۆڕە.')}
        <span className="sr-only" aria-live="polite" dir="ltr">
          {pick ? point.x + ', ' + point.y : crop.x + ', ' + crop.y + ' · ' + crop.width + ' × ' + crop.height}
        </span>
        {tool === 'crop' && <span className="sr-only">{loc('الأسهم لتعديل الزاوية السفلى، ومع Shift لتعديل العليا.', 'Arrows adjust the bottom corner. Hold Shift for the top corner.', 'بە تیرەکان گۆشەی خوارەوە بگۆڕە. بۆ سەرەوە Shift دابگرە.')}</span>}
      </p>
      {colour && <div role="status" className="flex flex-wrap items-center justify-center gap-2 text-sm">
        {sample?.hex ? <>
          <span className="size-8 rounded-full border border-border-subtle" style={{ backgroundColor: sample.hex }} />
          <bdi dir="ltr" data-testid="visual-search-sample">{sample.hex}</bdi>
          {sample.noisy && <span className="text-warning">{loc('العينة فيها ألوان متباينة. جرّب نقطة أخرى.', 'The sample contains several colours. Try another spot.', 'نموونەکە چەند ڕەنگێکی تێدایە. خاڵێکی تر تاقی بکەرەوە.')}</span>}
        </> : sample ? loc('اختر نقطة غير شفافة.', 'Pick an opaque area.', 'خاڵێکی ناشەفاف هەڵبژێرە.') : loc('نقرأ اللون…', 'Reading colour…', 'ڕەنگەکە دەخوێنینەوە…')}
      </div>}
      <button type="button" data-testid="visual-search-submit" className="lv-button lv-button-primary w-full" disabled={colour && !sample?.hex}
        onClick={() => onSubmit({ image, crop, hex: sample?.hex })}>
        <Search size={18} aria-hidden="true" />
        {mode === 'scan' ? loc('اقرأ الباركود', 'Read barcode', 'بارکۆد بخوێنەرەوە')
          : colour ? loc('اعرض أقرب الألوان', 'Find closest colours', 'نزیکترین ڕەنگەکان بدۆزەرەوە')
          : loc('ابحث بهذه القصاصة', 'Search this crop', 'بەم بەشە بگەڕێ')}
      </button>
    </div>
  );
}
