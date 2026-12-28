import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Crop, Hand, Pipette, RotateCw, Scan, Search, Undo2, ZoomIn, ZoomOut } from 'lucide-react';
import { useLanguage } from '../../LanguageContext';
import type { CameraMode } from './searchPhoto';
import { centre, clamp, clipPoint, fittedSize, moveCrop, neighbourhood, pixelAt, rotateBox, selection, viewport, visibleSelection, whole, type Box, type Point, type Size } from './visualGeometry';
import { rotatePhoto } from './visualImage';
import { CopyHex } from './HexField';
import { suggestedCrop } from './visualSubject';

export interface EditedPhoto { image: HTMLCanvasElement; crop: Box; hex?: string }
interface Props {
  initial: HTMLCanvasElement;
  mode: CameraMode;
  session: AbortSignal;
  onSubmit: (photo: EditedPhoto) => void;
  onError: () => void;
}

type Tool = 'pick' | 'crop' | 'pan';
interface Drag { id: number; start: Point; view: Box; anchor: Point; move?: Box }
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
  const photo = mode === 'photo';
  const [image, setImage] = useState(initial);
  const [tool, setTool] = useState<Tool>(colour ? 'pick' : 'crop');
  const [crop, setCrop] = useState(() => whole(initial));
  // Keep the tool row and help text stable during a gesture. Changing their
  // height would move the centred dialog and the canvas under the pointer.
  const [draft, setDraft] = useState<Box>();
  const preview = draft ?? crop;
  const [point, setPoint] = useState(() => centre(whole(initial)));
  const [zoom, setZoom] = useState(1);
  const [frame, setFrame] = useState<Size>();
  const [suggestion, setSuggestion] = useState<Box | null>(null);
  const [focus, setFocus] = useState(() => centre(whole(initial)));
  const canvas = useRef<HTMLCanvasElement>(null);
  const loupe = useRef<HTMLCanvasElement>(null);
  const drag = useRef<Drag | null>(null);
  const help = useId();
  const sample = useColour(image, point, crop, colour, session);
  const view = viewport(image, focus, zoom, frame);
  const wholeImage = crop.width === image.width && crop.height === image.height;
  const enlarged = zoom > 1 || !!frame;
  const visible = visibleSelection(view);
  const suggested = !!suggestion && crop.x === suggestion.x && crop.y === suggestion.y &&
    crop.width === suggestion.width && crop.height === suggestion.height;
  const outsideView = crop.x < view.x || crop.y < view.y ||
    crop.x + crop.width > view.x + view.width || crop.y + crop.height > view.y + view.height;
  const pick = colour && tool === 'pick';
  const px = (point.x + 0.5 - view.x) / view.width;
  const py = (point.y + 0.5 - view.y) / view.height;
  const ratio = view.width / view.height;
  const width = Math.max(1, Math.round(1080 * Math.min(1, ratio)));
  const height = Math.max(1, Math.round(1080 / Math.max(1, ratio)));

  useEffect(() => { canvas.current?.focus({ preventScroll: true }); }, []);

  // Offer an optional frame without modifying the original selection or
  // racing a manual edit. Barcode and colour never run this analysis.
  useEffect(() => {
    if (!photo || session.aborted) return;
    const id = requestAnimationFrame(() => {
      if (session.aborted) return;
      try { setSuggestion(suggestedCrop(image)); }
      catch { setSuggestion(null); }
    });
    return () => cancelAnimationFrame(id);
  }, [photo, image, session]);

  // The preview is never sampled or uploaded. Guides draw over a bounded copy.
  useLayoutEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx) return;
    const area = viewport(image, focus, zoom, frame);
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(image, area.x, area.y, area.width, area.height, 0, 0, width, height);
    const x = (preview.x - area.x) * width / area.width;
    const y = (preview.y - area.y) * height / area.height;
    const w = preview.width * width / area.width;
    const h = preview.height * height / area.height;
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
  }, [image, focus, zoom, frame, preview, point, pick, width, height, tool]);

  const select = (box: Box) => {
    setCrop(box);
    setPoint(clipPoint(point, box));
  };
  const reframe = (box: Box, fit: boolean) => {
    select(box);
    setTool('crop');
    setFrame(fit ? fittedSize(image, box) : undefined);
    setFocus(centre(box));
    setZoom(1);
  };

  const endGesture = () => {
    drag.current = null;
    setDraft(undefined);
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
      const inside = at.x >= crop.x && at.y >= crop.y && at.x <= last.x && at.y <= last.y;
      const move = photo && !wholeImage && !near && inside ? crop : undefined;
      drag.current = { id: e.pointerId, start: at, view, anchor, move };
    }
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    if (tool === 'pan') {
      setFocus({ x: d.view.x + d.view.width / 2 + d.start.x - at.x, y: d.view.y + d.view.height / 2 + d.start.y - at.y });
    } else if (pick) {
      setPoint(clipPoint(at, crop));
    } else if (e.type !== 'pointerdown') {
      const box = d.move ? moveCrop(d.move, at.x - d.start.x, at.y - d.start.y, image) : selection(d.anchor, at, image);
      if (box.width > 2 && box.height > 2) {
        if (photo && e.type === 'pointermove') setDraft(box);
        else select(box);
      }
    }
    if (e.type === 'pointerup') endGesture();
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
      if (enlarged) setFocus(next);
    } else if (photo && e.altKey) {
      select(moveCrop(crop, dx * step, dy * step, image));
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
      setSuggestion(null);
      if (frame) setFrame({ width: frame.height, height: frame.width });
      setCrop(rotateBox(crop, image));
      setPoint({ x: image.height - point.y - 1, y: point.x });
      setFocus({ x: image.height - focus.y - 1, y: focus.x });
    } catch { onError(); }
  };
  const changeZoom = (next: number) => {
    if (next < 1) setFrame(undefined);
    if ((zoom === 1 && !frame) || pick) setFocus(pick ? point : centre(crop));
    setZoom(clamp(next, 1, 6));
    if ((next < 1 || (!frame && next === 1)) && tool === 'pan') setTool(colour ? 'pick' : 'crop');
  };
  const reset = () => {
    if (image !== initial) setSuggestion(null);
    setImage(initial);
    setFrame(undefined);
    setCrop(whole(initial));
    setPoint(centre(whole(initial)));
    setFocus(centre(whole(initial)));
    setTool(colour ? 'pick' : 'crop');
    setZoom(1);
  };
  const cropChoice = (selected: boolean) =>
    'lv-button lv-button-ghost min-h-11 flex-1 text-[13px]' + (selected ? ' bg-surface-raised text-accent' : '');
  const buttons = [
    { icon: Crop, label: loc('قص', 'Crop', 'بڕین'), active: tool === 'crop', run: () => setTool('crop') },
    ...(colour ? [{ icon: Pipette, label: loc('قطّارة', 'Pick colour', 'ڕەنگ هەڵبژێرە'), active: pick, run: () => setTool('pick') }] : []),
    { icon: Hand, label: loc('تحريك', 'Pan', 'جوڵاندن'), active: tool === 'pan', run: () => setTool('pan'), disabled: !enlarged },
    { icon: ZoomIn, label: loc('تكبير', 'Zoom in', 'گەورەکردن'), run: () => changeZoom(zoom + 1), disabled: zoom >= 6 },
    { icon: ZoomOut, label: loc('تصغير', 'Zoom out', 'بچووککردن'), run: () => changeZoom(zoom - 1), disabled: !enlarged },
    { icon: RotateCw, label: loc('تدوير', 'Rotate', 'سووڕاندن'), run: rotate },
    { icon: Undo2, label: loc('إعادة ضبط', 'Reset', 'گەڕاندنەوە'), run: reset },
  ];

  return (
    <div className="space-y-2">
      <div className="relative grid place-items-center overflow-hidden rounded-2xl bg-onyx" dir="ltr">
        <div className="relative w-full" style={{ maxWidth: 'min(100%, ' + (ratio * 46) + 'dvh)' }}>
          <canvas ref={canvas} width={width} height={height} tabIndex={0} role="application" data-testid="visual-search-editor"
            aria-label={loc('تحرير الصورة', 'Edit photo', 'دەستکاریکردنی وێنە')} aria-describedby={help}
            onKeyDown={keyboard} onPointerDown={pointer} onPointerMove={pointer} onPointerUp={pointer}
            onPointerCancel={endGesture} onLostPointerCapture={endGesture}
            style={{ cursor: tool === 'pan' ? 'grab' : 'crosshair' }}
            className="block w-full touch-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus"  />
          {pick && px >= 0 && py >= 0 && px <= 1 && py <= 1 && (
            <div aria-hidden="true" className="pointer-events-none absolute size-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white"
              style={{ boxShadow: '0 0 0 2px #0009', left: px * 100 + '%', top: py * 100 + '%' }} />
          )}
        </div>
        {pick && <canvas ref={loupe} width={90} height={90} aria-hidden="true"
          className={'pointer-events-none absolute top-2 size-16 rounded-full border-2 border-white shadow-lg ' + (px < .5 ? 'right-2' : 'left-2')} />}
        {zoom > 1 && <span className="pointer-events-none absolute bottom-1 left-1 rounded bg-onyx/70 px-1.5 text-xs text-snow">{zoom}×</span>}
      </div>
      {photo && (suggestion || !wholeImage || enlarged) && (
        <div className="flex flex-wrap justify-center gap-1 rounded-lg bg-surface p-1" role="group" aria-label={loc('منطقة البحث', 'Search area', 'ناوچەی گەڕان')}>
          <button type="button" data-testid="visual-search-full" aria-pressed={wholeImage}
            className={cropChoice(wholeImage)}
            onClick={() => reframe(whole(image), false)}>
            {loc('الصورة كاملة', 'Whole photo', 'تەواوی وێنە')}
          </button>
          {suggestion && <button type="button" data-testid="visual-search-suggestion" aria-pressed={suggested}
            className={cropChoice(suggested)}
            onClick={() => reframe(suggestion, true)}>
            <Scan aria-hidden="true" size={17} />{loc('قصّ مقترح', 'Suggested crop', 'بڕینی پێشنیارکراو')}
          </button>}
          {enlarged && outsideView && visible && <button type="button" data-testid="visual-search-visible"
            className="lv-button lv-button-ghost min-h-11 flex-1 text-[13px]" onClick={() => { select(visible); setTool('crop'); }}>
            {loc('قصّ الجزء الظاهر', 'Crop to view', 'بەشی دیار ببڕە')}
          </button>}
          {!wholeImage && !suggested && !outsideView && <button type="button" data-testid="visual-search-fit"
            className="lv-button lv-button-ghost min-h-11 flex-1 text-[13px]" onClick={() => reframe(crop, !frame)}>
            {frame ? loc('عرض الكل', 'Fit photo', 'هەمووی پیشان بدە') : loc('كبّر التحديد', 'Fit selection', 'دیاریکراو گەورە بکە')}
          </button>}
        </div>
      )}
      <div className="flex flex-wrap justify-center gap-0.5" role="group" aria-label={loc('أدوات الصورة', 'Photo tools', 'ئامرازەکانی وێنە')}>
        {buttons.map(({ icon: Icon, label, active, run, disabled }) => (
          <button key={label} type="button" onClick={run} aria-label={label} title={label} aria-pressed={active} disabled={disabled}
            className={'grid size-11 place-items-center rounded-lg focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-35 ' +
              (active ? 'bg-primary-fill text-canvas' : 'text-text-primary hover:bg-surface')}>
            <Icon aria-hidden="true" size={19} />
          </button>
        ))}
      </div>
      <p className="text-center text-[13px] leading-relaxed text-text-secondary" id={help}>
        {pick ? loc('المس اللون أو حرّك القطّارة بالأسهم.', 'Touch a colour or move the picker with the arrow keys.', 'دەست لە ڕەنگەکە بدە یان بە تیرەکان بیجوڵێنە.')
          : tool === 'pan' ? loc('اسحب الصورة أو حرّكها بالأسهم.', 'Drag the picture or use the arrow keys.', 'وێنەکە ڕابکێشە یان بە تیرەکان بیجوڵێنە.')
          : photo && !wholeImage ? loc('اسحب التحديد لتحريكه، أو اسحب زواياه لتعديل حجمه.', 'Drag the selection to move it, or drag its corners to resize.', 'بۆ جوڵاندن دیاریکراو ڕابکێشە، بۆ گۆڕینی قەبارە گۆشەکانی ڕابکێشە.')
          : loc('اسحب لتحديد المنطقة أو عدّل زواياها.', 'Drag to select an area or adjust its corners.', 'بۆ دیاریکردنی ناوچەکە ڕابکێشە یان گۆشەکانی بگۆڕە.')}
        <span className="sr-only" aria-live="polite" dir="ltr">
          {pick ? point.x + ', ' + point.y : crop.x + ', ' + crop.y + ' · ' + crop.width + ' × ' + crop.height}
        </span>
        {photo && !wholeImage && <span className="sr-only">{loc('حرّك التحديد باستخدام Alt والأسهم.', 'Use Alt and arrows to move the selection.', 'بە Alt و تیرەکان دیاریکراو بجوڵێنە.')}</span>}
        {tool === 'crop' && <span className="sr-only">{loc('الأسهم لتعديل الزاوية السفلى، ومع Shift لتعديل العليا.', 'Arrows adjust the bottom corner. Hold Shift for the top corner.', 'بە تیرەکان گۆشەی خوارەوە بگۆڕە. بۆ سەرەوە Shift دابگرە.')}</span>}
      </p>
      {colour && <div role="status" className="flex flex-wrap items-center justify-center gap-2 text-sm">
        {sample?.hex ? <>
          <span className="size-8 rounded-full border border-border-subtle" style={{ backgroundColor: sample.hex }} />
          <bdi dir="ltr" data-testid="visual-search-sample" className="select-all font-mono text-base font-bold">{sample.hex}</bdi>
          <CopyHex key={sample.hex} hex={sample.hex} />
          {sample.noisy && <span className="text-warning">{loc('العينة فيها ألوان متباينة. جرّب نقطة أخرى.', 'The sample contains several colours. Try another spot.', 'نموونەکە چەند ڕەنگێکی تێدایە. خاڵێکی تر تاقی بکەرەوە.')}</span>}
        </> : sample ? loc('اختر نقطة غير شفافة.', 'Pick an opaque area.', 'خاڵێکی ناشەفاف هەڵبژێرە.') : loc('نقرأ اللون…', 'Reading colour…', 'ڕەنگەکە دەخوێنینەوە…')}
      </div>}
      <button type="button" data-testid="visual-search-submit" className="lv-button lv-button-primary w-full" disabled={!!draft || (colour && !sample?.hex)}
        onClick={() => onSubmit({ image, crop, hex: sample?.hex })}>
        <Search size={18} aria-hidden="true" />
        {mode === 'scan' ? loc('اقرأ الباركود', 'Read barcode', 'بارکۆد بخوێنەرەوە')
          : colour ? loc('اعرض أقرب الألوان', 'Find closest colours', 'نزیکترین ڕەنگەکان بدۆزەرەوە')
          : wholeImage ? loc('ابحث بالصورة كاملة', 'Search the whole photo', 'بە تەواوی وێنەکە بگەڕێ')
          : loc('ابحث بهذه القصاصة', 'Search this crop', 'بەم بەشە بگەڕێ')}
      </button>
    </div>
  );
}
