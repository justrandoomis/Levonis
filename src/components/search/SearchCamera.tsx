import { useEffect, useRef, useState } from 'react';
import { Camera, CameraOff, ChevronUp, Flashlight, FlashlightOff, Images, Keyboard, RefreshCw, ScanLine, Search, SwitchCamera, X } from 'lucide-react';
import { useLanguage } from '../../LanguageContext';
import type { DecodedCode } from '../../../packages/catalog/src/deviceSerials';
import { capturePhoto, scaledPhoto, type CameraMode } from './searchPhoto';
import { useSearchCamera } from './useSearchCamera';
import VariantImg from '../ui/VariantImg';

interface Props {
  wide: boolean;
  mode: CameraMode;
  changeMode: (next: CameraMode) => void;
  recent: string[];
  onPhoto: (preview: string, mode: CameraMode, original?: File) => void;
  onCodes: (codes: DecodedCode[]) => void;
  onClose: () => void;
  signedIn: boolean;
  signIn: () => void;
}

const circle = 'grid size-11 shrink-0 place-items-center rounded-full bg-black/50 text-white hover:bg-surface-selected';

export default function SearchCamera({ wide, mode, changeMode, recent, onPhoto, onCodes, onClose, signedIn, signIn }: Props) {
  const { loc } = useLanguage();
  const [manual, setManual] = useState(false);
  const [code, setCode] = useState('');
  const [expanded, setExpanded] = useState(true);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null);
  const hold = useRef<number | undefined>(undefined);
  const active = useRef(true);
  const scanning = mode === 'scan';
  const camera = useSearchCamera(scanning && !manual && !loading, onCodes);
  const ready = camera.state === 'ready';
  const unavailable = !ready && camera.state !== 'starting';
  const needsLogin = mode === 'ask' && !signedIn;
  const modes = {
    scan: loc('مسح', 'Scan', 'سکان'),
    photo: loc('تصوير', 'Photo', 'وێنە'),
    ask: loc('اسأل الروبوت', 'Ask AI', 'لە زیرەکی بپرسە'),
    translate: loc('ترجمة', 'Translate', 'وەرگێڕان'),
  };
  const hints = {
    scan: camera.scanFailed
      ? loc('تعذّر المسح التلقائي. التقط صورة أو اكتب الرمز', 'Capture a picture or type the code', 'وێنە بگرە یان کۆدەکە بنووسە')
      : loc('وجّه الإطار نحو الباركود أو رمز QR', 'Frame the barcode or QR code', 'بارکۆد یان کۆدی QR بخەرە چوارچێوەکەوە'),
    photo: signedIn
      ? loc('اضغط للبحث، أو اضغط مطوّلًا للسؤال', 'Tap to search, hold to ask', 'بۆ گەڕان دابگرە، بۆ پرسیار بەردەوام دایبگرە')
      : loc('ضع المنتج داخل الإطار واضغط للبحث', 'Frame the product and tap to search', 'بەرهەمەکە بخەرە چوارچێوەکەوە و بگەڕێ'),
    ask: loc('صوّر المنتج ثم اكتب سؤالك', 'Take a photo, then ask your question', 'وێنە بگرە و پرسیارەکەت بنووسە'),
    translate: loc('صوّر النص على علبة المنتج لترجمته', 'Photograph the label to translate it', 'بۆ وەرگێڕان وێنەی دەقی سەر قوتووەکە بگرە'),
  };
  const album = loc('اختر صورة', 'Choose a picture', 'وێنەیەک هەڵبژێرە');
  const enterCode = loc('اكتب الرمز', 'Type a code', 'کۆدەکە بنووسە');
  const retry = loc('إعادة تشغيل الكاميرا', 'Restart camera', 'کامێرا دووبارە پێبکە');
  const cancelHold = () => window.clearTimeout(hold.current);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; window.clearTimeout(hold.current); };
  }, []);

  const choose = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    setLoading(true);
    try {
      const preview = await scaledPhoto(file);
      if (active.current) onPhoto(preview, mode, file);
    } catch {
      if (active.current) setError(true);
    } finally {
      if (active.current) setLoading(false);
    }
  };
  const capture = (target: CameraMode) => {
    if (!ready || !camera.video.current || !camera.guide.current) return fileRef.current?.click();
    try {
      onPhoto(capturePhoto(camera.video.current, camera.guide.current), target);
    } catch {
      setError(true);
    }
  };
  const submitCode = () => {
    if (code.trim()) onCodes([{ text: code.trim() }]);
  };

  return (
    <div
      data-theme="dark"
      data-camera-state={camera.state}
      data-camera-mode={mode}
      className={`relative isolate h-full overflow-hidden bg-surface text-white ${wide
        ? 'grid'
        : 'flex flex-col'}`}
      style={{ paddingTop: 'env(safe-area-inset-top)', gridTemplate: wide ? 'auto minmax(0, 1fr) / minmax(0, 1fr) 310px' : undefined }}
    >
      <input ref={fileRef} type="file" hidden accept="image/*" capture="environment" onChange={choose} />
      <input ref={gallery} type="file" hidden accept="image/*" onChange={choose} />
      <video
        ref={camera.video} playsInline muted autoPlay aria-hidden="true"
        className={`pointer-events-none absolute inset-y-0 start-0 h-full object-cover ${ready ? '' : 'invisible'}`}
        style={{ zIndex: -2, width: wide ? 'calc(100% - 310px)' : '100%', transform: camera.mirrored ? 'scaleX(-1)' : undefined }}
      />
      <div aria-hidden="true" className="pointer-events-none absolute inset-0"
        style={{ zIndex: -1, background: 'linear-gradient(color-mix(in srgb, var(--color-onyx) 55%, transparent), transparent 32%, transparent 50%, color-mix(in srgb, var(--color-onyx) 85%, transparent))' }} />
      <div className="flex shrink-0 items-center gap-2 px-4 pt-3">
        <button type="button" onClick={onClose} className={circle} aria-label={loc('إغلاق', 'Close', 'داخستن')}><X /></button>
        <h2 id="visual-search-title" className="flex-1 text-center text-base font-bold text-white">
          {loc('ابحث بالكاميرا', 'Camera search', 'بە کامێرا بگەڕێ')}
        </h2>
        <div className="flex min-w-11 gap-1">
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
      </div>

      <div className="relative grid min-h-0 flex-1 place-items-center overflow-y-auto px-5 py-3">
        <div ref={camera.guide} aria-hidden="true" className="pointer-events-none absolute mx-auto"
          style={{ insetInline: '6%', height: scanning ? '53%' : '88%', maxHeight: scanning ? 240 : '110vw' }}>
          {['0 auto auto 0', '0 0 auto auto', 'auto 0 0 auto', 'auto auto 0 0'].map((corner, i) =>
            <svg key={corner} viewBox="0 0 28 28" fill="none" className="absolute size-7 opacity-90"
              style={{ inset: corner, transform: `rotate(${i * 90}deg)` }}>
              <path d="M2 28V16Q2 2 16 2H28" stroke="currentColor" strokeWidth="3" />
            </svg>)}
          {scanning && ready && !manual && <div className="absolute inset-x-3 top-1/2 h-0.5 bg-success" />}
        </div>
        {manual ? (
          <div className="relative w-full max-w-sm rounded-2xl bg-surface p-3">
            <label htmlFor="camera-manual" className="mb-1 block text-sm font-bold">{enterCode}</label>
            <div className="flex items-center gap-2">
              <input id="camera-manual" dir="ltr" value={code} autoFocus autoComplete="off" maxLength={100}
                className="lv-input min-w-0 flex-1 text-base"
                onChange={e => setCode(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); submitCode(); } }} />
              <button type="button" className={circle} aria-label={loc('بحث', 'Search', 'گەڕان')} disabled={!code.trim()} onClick={submitCode}><Search size={21} /></button>
            </div>
          </div>
        ) : needsLogin || !ready ? (
          <div role="status" className="relative mx-auto flex max-w-sm flex-col items-center gap-2 rounded-2xl bg-black/70 px-4 py-3 text-center text-sm font-medium">
            {unavailable && !needsLogin && <CameraOff size={28} aria-hidden="true" />}
            {needsLogin ? (
              <>
                <p>{loc('سجّل الدخول لإرفاق صورة بسؤالك', 'Sign in to attach a photo to your question', 'بچۆ ژوورەوە بۆ هاوپێچکردنی وێنە بە پرسیارەکەت')}</p>
                <button type="button" onClick={signIn} className="lv-button lv-button-primary">
                  {loc('تسجيل الدخول', 'Sign in', 'چوونە ژوورەوە')}
                </button>
              </>
            ) : unavailable ? (
              <>
                <p>{camera.state === 'denied'
                  ? loc('اسمح بالكاميرا من إعدادات المتصفح أو اختر صورة', 'Allow camera access in your browser or choose a picture', 'ڕێگە بە کامێرا بدە یان وێنەیەک هەڵبژێرە')
                  : loc('الكاميرا غير متاحة. اختر صورة أو افتح كاميرا الجهاز', 'No live camera. Choose a picture or use the device camera', 'کامێرا بەردەست نییە. وێنە هەڵبژێرە یان کامێرای ئامێرەکە بکەرەوە')}</p>
                <button type="button" onClick={camera.retry} className="inline-flex min-h-11 items-center gap-2 font-bold">
                  <RefreshCw size={16} />{retry}
                </button>
              </>
            ) : loc('بانتظار إذن الكاميرا…', 'Waiting for the camera…', 'چاوەڕێی کامێراین…')}
          </div>
        ) : null}
      </div>
      <div className={`shrink-0 text-center ${wide
        ? 'flex flex-col justify-center overflow-y-auto bg-surface pt-2'
        : ''}`} style={wide ? { gridArea: '1 / 2 / 3 / 3' } : undefined}>
        <p role="status" className="mx-auto w-fit max-w-full rounded-lg bg-black/70 px-3 py-1 text-[13px] font-medium">
          {loading ? loc('تجهيز الصورة…', 'Preparing image…', 'ئامادەکردنی وێنە…')
            : error ? loc('تعذّر فتح الصورة. جرّب صورة أخرى', 'Cannot read this picture. Try another', 'وێنەیەکی تر تاقی بکەرەوە')
            : needsLogin ? loc('المحادثة متاحة بعد تسجيل الدخول', 'Sign in to ask about a photo', 'بۆ پرسیار لەسەر وێنە بچۆ ژوورەوە')
            : !ready ? loc('التقط صورة أو اخترها من الألبوم', 'Take a photo or choose one from your album', 'وێنە بگرە یان لە ئەلبووم هەڵیبژێرە')
            : hints[mode]}
        </p>
        <div className="my-2 flex shrink-0 items-center justify-center gap-7">
          <button type="button" data-testid="visual-search-gallery" aria-label={album} className={circle}
            disabled={loading} onClick={() => needsLogin ? signIn() : gallery.current?.click()}><Images size={24} /></button>
          <button
            type="button" data-testid="visual-search-camera" disabled={loading}
            aria-label={scanning ? loc('امسح الباركود', 'Scan a barcode', 'بارکۆد بخوێنەرەوە') : loc('صوّر المنتج', 'Take a photo', 'وێنەی بەرهەمەکە بگرە')}
            className="grid select-none place-items-center rounded-full border-2 border-current p-1 active:scale-95"
            style={{ width: 'clamp(54px,9dvh,78px)', aspectRatio: '1', touchAction: 'manipulation' }}
            onPointerDown={event => {
              if (mode === 'photo' && ready && signedIn && event.button === 0) {
                cancelHold();
                hold.current = window.setTimeout(() => capture('ask'), 600);
              }
            }}
            onPointerUp={cancelHold} onPointerCancel={cancelHold} onPointerLeave={cancelHold}
            onContextMenu={e => e.preventDefault()}
            onClick={() => needsLogin ? signIn() : capture(mode)}
          >
            <span className="grid size-full place-items-center rounded-full bg-white text-black">
              {scanning ? <ScanLine size={26} /> : !ready && <Camera size={24} />}
            </span>
          </button>
          {scanning
            ? <button type="button" onClick={() => setManual(!manual)} className={circle} aria-label={enterCode} aria-pressed={manual}><Keyboard size={24} /></button>
            : <span className="size-11" />}
        </div>
        <div role="group" aria-label={loc('طريقة البحث', 'Search mode', 'شێوازی گەڕان')} className="mx-auto flex w-full max-w-sm items-stretch justify-between px-3 pb-2">
          {(Object.keys(modes) as CameraMode[]).map(option => (
            <button key={option} type="button" disabled={loading} data-testid={`visual-search-${option}`}
              aria-pressed={mode === option} onClick={() => { setManual(false); setError(false); changeMode(option); }}
              className={`relative min-h-11 px-2 text-[15px] font-bold ${mode === option ? 'text-white' : 'text-white/70'}`}>
              {modes[option]}
              {mode === option && <span className="absolute inset-x-0 bottom-0 mx-auto h-0.5 w-5 rounded-full bg-white" />}
            </button>
          ))}
        </div>
        <div className="rounded-t-2xl bg-surface px-4" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
          <div className="flex items-center justify-between gap-3">
            <button type="button" className="inline-flex min-h-12 items-center gap-2 font-bold" disabled={loading}
              onClick={() => needsLogin ? signIn() : gallery.current?.click()}><Images size={18} />{album}</button>
            {recent.length > 0 && (
              <button type="button" className="inline-flex min-h-12 items-center gap-2 text-sm text-white/70" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>
                {loc('صور الجلسة', 'Recent photos', 'وێنە نوێکان')}<ChevronUp size={16} className={expanded ? 'rotate-180' : ''} />
              </button>
            )}
          </div>
          {expanded && !manual && recent.length > 0 && (
            <div className="flex gap-1.5 overflow-x-auto pb-2">
              {recent.map((src, i) => (
                <button type="button" key={i} disabled={loading} className="size-16 shrink-0 rounded-lg overflow-hidden"
                  aria-label={`${album} ${i + 1}`} onClick={() => needsLogin ? signIn() : onPhoto(src, mode)}>
                  <VariantImg alt="" src={src} sizes="64px" className="size-full object-cover" />
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
