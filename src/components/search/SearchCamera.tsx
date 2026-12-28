import React, { useId, useState } from 'react';
import { CameraOff, ChevronDown, ChevronUp, Flashlight, FlashlightOff, Images, RotateCcw, SwitchCamera } from 'lucide-react';
import * as Motion from 'motion/react-m';
import { useLanguage } from '../../LanguageContext';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { useMotion } from '../../lib/motion';
import VariantImg from '../ui/VariantImg';
import type { CameraMode } from './searchPhoto';
import type { VisualCode } from './visualCode';
import { cameraFrame, useSearchCamera } from './useSearchCamera';

interface Props {
  session: AbortSignal;
  scanning: boolean;
  mode: CameraMode;
  onMode: (mode: CameraMode) => void;
  onPhoto: (image: HTMLCanvasElement) => void;
  onCodes: (codes: VisualCode[]) => void;
  onGallery: () => void;
  recent: string[];
  onRecent: (index: number) => void;
  onCancel: () => void;
}

const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus';
const circle = 'grid size-11 shrink-0 place-items-center rounded-full bg-black/60 text-snow ' + focus;

/** Decoration only. The video pixels used for a scan never include the overlay. */
function ScanGrid() {
  const { reduced } = useMotion();
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
      <div className="absolute inset-0" style={{
        backgroundImage: 'radial-gradient(circle, rgb(255 255 255 / .78) .75px, transparent 1.35px)',
        backgroundSize: '26px 24px',
        maskImage: 'linear-gradient(transparent 4%, black 26%, black 65%, transparent 90%)',
      }} />
      <Motion.div className="absolute inset-x-0 "
        style={{ top: "21%", height: "22%",
          background: 'linear-gradient(transparent 42%, rgb(255 142 22 / .04) 62%, rgb(255 139 9 / .42) 94%, rgb(255 129 0 / .86))',
          maskImage: 'linear-gradient(90deg, transparent, black 22%, black 78%, transparent)',
        }}
        initial={false} animate={{ y: reduced ? '0%' : ['-42%', '140%'] }}
        transition={reduced ? { duration: 0 } : { duration: 2.7, repeat: Infinity, repeatType: 'reverse', ease: 'easeInOut' }} />
    </div>
  );
}

function FramingCorners({ colour }: { colour: boolean }) {
  return (
    <>
      {[0, 1, 2, 3].map(i => (
        <span key={i} className="absolute size-6 " style={{
          borderColor: "white",
          top: i < 2 ? 0 : undefined, bottom: i >= 2 ? 0 : undefined,
          left: i % 2 ? undefined : 0, right: i % 2 ? 0 : undefined,
          borderWidth: '2px 0 0 2px', borderTopLeftRadius: 9,
          transform: 'scale(' + (i % 2 ? -1 : 1) + ',' + (i >= 2 ? -1 : 1) + ')',
          filter: 'drop-shadow(0 1px 1px #0006)',
        }} />
      ))}
      {colour && <span className="absolute inset-0 m-auto size-7 rounded-full border-2 border-white" style={{ boxShadow: "0 0 0 1px #0009" }} />}
    </>
  );
}

/** The browser's file picker opens only on request. Only the current
 * session's locally produced raster thumbnails are eligible for the strip. */
function Album({ recent, onGallery, onRecent, compact }: Pick<Props, 'recent' | 'onGallery' | 'onRecent'> & { compact: boolean }) {
  const { loc } = useLanguage();
  const [expanded, setExpanded] = useState(!compact);
  const id = useId();
  const photos = recent.flatMap((src, index) => /^data:image\/(jpeg|png|webp);base64,/i.test(src) ? [{ src, index }] : []);
  const gallery = loc('اختر صورة', 'Choose photo', 'وێنە هەڵبژێرە');
  return (
    <div className="relative z-10 -mt-1 shrink-0 rounded-t-xl bg-onyx pb-[env(safe-area-inset-bottom)] text-snow">
      <div className="flex min-h-11 items-center gap-1 px-2">
        <button type="button" data-testid="visual-search-gallery" aria-label={gallery} onClick={onGallery}
          className={'inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-lg px-2 text-sm font-bold ' + focus}>
          <Images aria-hidden="true" size={19} />
          {photos.length ? loc('الألبوم', 'Album', 'ئەلبووم') : gallery}
        </button>
        {photos.length > 0 ? (
          <button type="button" className={'flex min-h-11 min-w-0 flex-1 items-center justify-between gap-2 rounded-lg px-2 text-start text-[13px] text-white opacity-80 ' + focus}
            aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>
            <span>{loc('صور الجلسة', 'Session photos', 'وێنەکانی ئەم دانیشتنە')}</span>
            {expanded ? <ChevronDown className="shrink-0" aria-hidden="true" size={18} /> : <ChevronUp className="shrink-0" aria-hidden="true" size={18} />}
          </button>
        ) : (
          <span className="ms-auto px-2 text-end text-xs leading-tight text-white opacity-70">JPEG · PNG · WebP</span>
        )}
      </div>
      <div id={id} hidden={!expanded || !photos.length}>
        <div className="flex gap-0.5 overflow-x-auto overscroll-x-contain">
          {photos.map(({ src, index }) => (
            <button type="button" key={index} style={{ width: 'min(25%, 13dvh)' }} onClick={() => onRecent(index)} data-testid={'visual-search-recent-' + index}
              aria-label={loc('استخدم الصورة', 'Use photo', 'وێنە بەکاربهێنە') + ' ' + (index + 1)}
              className={'relative aspect-square shrink-0 overflow-hidden ' + focus}>
              <VariantImg src={src} sizes="120px" alt="" className="pointer-events-none absolute inset-0 size-full object-cover" />
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** The same centred guide drives capture and live scan. The parent owns the
 * close button at the start of the safe area. Stop returns to the launcher. */
export default function SearchCamera({
  session, mode, scanning, onMode, onPhoto, onCodes, onCancel, onGallery, recent, onRecent,
}: Props) {
  const { loc } = useLanguage();
  const compact = useMediaQuery('(max-height: 520px)');
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState(1);
  const camera = useSearchCamera(session, scanning, onCodes, zoom, mode);
  const ready = camera.state === 'ready';
  const prompt = useId();
  const capture = () => {
    if (!ready || !camera.video.current || !camera.guide.current || session.aborted) return;
    try { onPhoto(cameraFrame(camera.video.current, camera.guide.current)); }
    catch { setFailed(true); }
  };
  const modes = {
    scan: loc('باركود', 'Barcode', 'بارکۆد'),
    photo: loc('صورة', 'Photo', 'وێنە'),
    colour: loc('لون فلمنت', 'Filament colour', 'ڕەنگی فیلامێنت'),
  };
  const zoomControl = (
    <label style={{ maxWidth: 148 }} className="relative mx-auto flex h-11 w-full items-center gap-2 rounded-full px-3 text-xs font-bold" dir="ltr">
      <span className="pointer-events-none absolute inset-x-0 inset-y-2 rounded-full bg-black/60" aria-hidden="true" />
      <span className="sr-only">{loc('تكبير إطار الكاميرا', 'Camera zoom', 'گەورەکردنی چوارچێوەی کامێرا')}</span>
      <input data-testid="visual-search-camera-zoom" type="range" min={1} max={3} step={0.1}
        value={zoom} aria-valuetext={zoom.toFixed(1) + '×'} onChange={e => setZoom(e.currentTarget.valueAsNumber)}
        style={{ accentColor: "white" }} className="relative h-11 min-w-0 flex-1 cursor-pointer focus-visible:ring-2 focus-visible:ring-focus" />
      <bdi aria-hidden="true" className="relative tabular-nums">{zoom.toFixed(1)}×</bdi>
    </label>
  );
  return (
    <div data-theme="dark" data-camera-state={camera.state} data-camera-mode={mode}
      className="relative isolate flex h-full w-full flex-col overflow-y-auto overscroll-contain bg-onyx text-snow">
      <div className="relative isolate flex flex-1 flex-col overflow-hidden" style={{ minHeight: compact ? 286 : 408 }}>
        <video ref={camera.video} playsInline muted autoPlay aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full object-cover"
          style={{ zIndex: -20, transform: 'scale(' + (camera.mirrored ? -zoom : zoom) + ',' + zoom + ')' }} />
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10"
          style={{ background: 'linear-gradient(rgb(4 7 15 / .55), transparent 24%, transparent 53%, rgb(4 7 15 / .72))' }} />
        {ready && scanning && <ScanGrid />}
        <div className="relative flex min-h-11 shrink-0 items-center justify-end gap-1.5 pe-3"
          style={{ paddingInlineStart: 66, marginTop: 'calc(env(safe-area-inset-top) + 12px)' }}>
          <button type="button" onClick={onCancel} data-testid="visual-search-stop-camera"
            className={'inline-flex min-h-11 min-w-0 items-center justify-center gap-2 rounded-full bg-black/60 px-3 text-center text-[13px] font-semibold leading-tight ' + focus}>
            <CameraOff aria-hidden="true" size={17} className="shrink-0" />
            {loc('إيقاف الكاميرا', 'Stop camera', 'کامێرا بوەستێنە')}
          </button>
          {ready && camera.torch !== null && (
            <button type="button" className={circle} aria-pressed={camera.torch} aria-label={loc('المصباح', 'Flashlight', 'گڵۆپ')} onClick={camera.toggleTorch}>
              {camera.torch ? <FlashlightOff size={21} /> : <Flashlight size={21} />}
            </button>
          )}
          {ready && camera.canFlip && (
            <button type="button" className={circle} aria-label={loc('تبديل الكاميرا', 'Flip camera', 'کامێرا بگۆڕە')} onClick={camera.flip}>
              <SwitchCamera size={23} />
            </button>
          )}
        </div>

        <div className="relative my-2 min-h-0 flex-1">
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center" aria-hidden="true">
            <div ref={camera.guide} className="relative h-full w-full"
              style={scanning ? undefined : { width: 'min(89%, 48dvh)', maxHeight: 'min(89vw, 48dvh)' }}>
              {ready && !scanning && <FramingCorners colour={mode === 'colour'} />}
            </div>
          </div>
          {!ready && (
            <div role="status" className="absolute inset-0 flex flex-col items-center justify-center gap-3 overflow-y-auto px-6 text-center text-sm">
              {camera.state === 'starting'
                ? loc('بانتظار إذن الكاميرا…', 'Waiting for camera access…', 'چاوەڕێی مۆڵەتی کامێراین…')
                : <>
                  <CameraOff size={30} aria-hidden="true" className="shrink-0 text-white opacity-70" />
                  <p className="max-w-xs leading-relaxed">{camera.state === 'denied'
                    ? loc('اسمح بالكاميرا من إعدادات المتصفح أو اختر صورة.', 'Allow camera access in your browser or choose a picture.', 'ڕێگە بە کامێرا بدە یان وێنەیەک هەڵبژێرە.')
                    : loc('الكاميرا غير متاحة. اختر صورة من جهازك.', 'Camera unavailable. Choose a picture instead.', 'کامێرا بەردەست نییە. وێنەیەک لە ئامێرەکەت هەڵبژێرە.')}</p>
                  <button type="button" onClick={camera.retry} className={'inline-flex min-h-11 shrink-0 items-center gap-2 rounded-full bg-black/60 px-5 font-bold ' + focus}>
                    <RotateCcw size={16} aria-hidden="true" />{loc('إعادة المحاولة', 'Retry', 'دووبارە هەوڵ بدەرەوە')}
                  </button>
                </>}
            </div>
          )}
        </div>

        {ready && <div className="relative shrink-0 px-3 text-center">
          {!compact && zoomControl}
          <p role="status" id={prompt} className="mx-auto w-fit max-w-full rounded-lg bg-black/75 px-3 py-1.5 text-sm font-medium leading-snug">
            {failed || camera.scanFailed
              ? loc('تعذّرت القراءة. جرّب صورة أخرى.', 'Could not read this frame. Try another picture.', 'خوێندنەوە سەرکەوتوو نەبوو. وێنەیەکی تر تاقی بکەرەوە.')
              : scanning ? loc('وجّه الكاميرا نحو الباركود أو رمز QR', 'Point at a barcode or QR code', 'کامێرا بەرەو بارکۆد یان کۆدی QR بگرە')
              : mode === 'colour' ? loc('صوّر الغرض ثم المس اللون', 'Take a photo, then tap a colour', 'وێنە بگرە، پاشان دەست لە ڕەنگەکە بدە')
              : loc('ضع المنتج داخل الإطار ثم صوّره', 'Frame the product and tap to capture', 'بەرهەمەکە بخەرە چوارچێوەکەوە و وێنە بگرە')}
          </p>
          <div className={'relative grid place-items-center ' + (compact ? 'mt-1' : 'mt-3')}>
            <button type="button" data-testid="visual-search-capture" aria-describedby={prompt}
              aria-label={loc('التقط صورة', 'Take a photo', 'وێنەیەک بگرە')} onClick={capture}
              style={{ width: 'clamp(54px, 9dvh, 76px)', borderWidth: 3 }}
              className="no-press aspect-square touch-manipulation rounded-full border-white p-1 shadow-lg motion-safe:transition-transform active:scale-95 focus-visible:ring-2 focus-visible:ring-focus">
              <span aria-hidden="true" className="block size-full rounded-full bg-snow" />
            </button>
            {compact && <div style={{ width: '36%' }} className="absolute end-0">{zoomControl}</div>}
          </div>
        </div>}

        <div role="group" aria-label={loc('طريقة البحث', 'Search mode', 'شێوازی گەڕان')}
          className={'relative mx-auto grid w-full max-w-sm shrink-0 grid-cols-3 px-2 ' + (compact ? 'pb-1' : 'pb-5 pt-2')}>
          {(Object.keys(modes) as CameraMode[]).map(option => (
            <button key={option} style={{ opacity: mode === option ? 1 : 0.76, textShadow: '0 1px 4px #000' }} type="button" data-testid={'visual-search-' + option} aria-pressed={option === mode}
              onClick={() => { if (option !== mode) { setFailed(false); onMode(option); } }}
              className={'relative min-h-11 rounded-lg px-1 pb-1 text-center text-base font-bold leading-tight text-white ' + focus}>
              {modes[option]}
              {mode === option && <span className="absolute inset-x-0 bottom-0 mx-auto h-[3px] w-3.5 rounded-full bg-snow" />}
            </button>
          ))}
        </div>
      </div>
      <Album recent={recent} onGallery={onGallery} onRecent={onRecent} compact={compact} />
    </div>
  );
}
