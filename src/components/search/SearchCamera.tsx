import React, { useState } from 'react';
import { Camera, CameraOff, Flashlight, FlashlightOff, SwitchCamera } from 'lucide-react';
import { useLanguage } from '../../LanguageContext';
import type { VisualCode } from './visualCode';
import { cameraFrame, useSearchCamera } from './useSearchCamera';

interface Props {
  session: AbortSignal;
  scanning: boolean;
  onPhoto: (image: HTMLCanvasElement) => void;
  onCodes: (codes: VisualCode[]) => void;
  onCancel: () => void;
}

const circle = 'grid size-11 place-items-center rounded-full bg-black/60 text-white focus-visible:ring-2 focus-visible:ring-focus';

/** Mounted only after an explicit request. The same frame guides live scan and capture. */
export default function SearchCamera({ session, scanning, onPhoto, onCodes, onCancel }: Props) {
  const { loc } = useLanguage();
  const [failed, setFailed] = useState(false);
  const camera = useSearchCamera(session, scanning, onCodes);
  const ready = camera.state === 'ready';
  const capture = () => {
    if (!ready || !camera.video.current || !camera.guide.current || session.aborted) return;
    try { onPhoto(cameraFrame(camera.video.current, camera.guide.current)); }
    catch { setFailed(true); }
  };

  return (
    <div data-camera-state={camera.state}>
      <div data-theme="dark" className="relative grid h-[clamp(185px,39dvh,340px)] place-items-center overflow-hidden rounded-xl bg-onyx text-center text-snow">
        <video ref={camera.video} playsInline muted autoPlay aria-hidden="true"
          className="absolute inset-0 h-full w-full object-cover"
          style={{ transform: camera.mirrored ? 'scaleX(-1)' : undefined }} />
        <div ref={camera.guide} aria-hidden="true" className="pointer-events-none absolute inset-x-[6%] rounded-lg border-2 border-white/90"
          style={{ height: scanning ? '52%' : '86%', boxShadow: '0 0 0 100vmax rgb(0 0 0 / .42)' }}>
          {scanning && ready && <div className="absolute inset-x-2 top-1/2 h-0.5 bg-success" />}
        </div>
        {!ready ? (
          <div role="status" className="relative m-3 flex flex-col items-center gap-2 rounded-xl bg-black/75 p-3 text-sm">
            {camera.state === 'starting'
              ? loc('بانتظار إذن الكاميرا…', 'Waiting for camera access…', 'چاوەڕێی کامێراین…')
              : <>
                <CameraOff aria-hidden="true" />
                {camera.state === 'denied'
                  ? loc('اسمح بالكاميرا من إعدادات المتصفح أو اختر صورة.', 'Allow camera access in your browser or choose a picture.', 'ڕێگە بە کامێرا بدە یان وێنەیەک هەڵبژێرە.')
                  : loc('الكاميرا غير متاحة. اختر صورة من جهازك.', 'Camera unavailable. Choose a picture instead.', 'کامێرا بەردەست نییە. وێنەیەک لە ئامێرەکەت هەڵبژێرە.')}
                <button type="button" onClick={camera.retry} className="min-h-11 font-bold underline">
                  {loc('إعادة المحاولة', 'Retry', 'دووبارە هەوڵ بدەرەوە')}
                </button>
              </>}
          </div>
        ) : (
          <div className="absolute end-2 top-2 flex gap-2">
            {camera.torch !== null && (
              <button type="button" className={circle} aria-pressed={camera.torch} aria-label={loc('المصباح', 'Flashlight', 'گڵۆپ')} onClick={camera.toggleTorch}>
                {camera.torch ? <FlashlightOff size={20} /> : <Flashlight size={20} />}
              </button>
            )}
            {camera.canFlip && (
              <button type="button" className={circle} aria-label={loc('تبديل الكاميرا', 'Flip camera', 'کامێرا بگۆڕە')} onClick={camera.flip}>
                <SwitchCamera size={22} />
              </button>
            )}
          </div>
        )}
      </div>
      {ready && <p role="status" className="mt-2 text-center text-sm text-text-secondary">
        {failed || camera.scanFailed
          ? loc('تعذّرت القراءة. جرّب صورة أو التقطها مجدداً.', 'Could not read the frame. Choose or take a picture.', 'خوێندنەوە سەرکەوتوو نەبوو. وێنەیەک هەڵبژێرە یان بگرە.')
          : scanning ? loc('وجّه الإطار نحو الباركود أو رمز QR.', 'Frame the barcode or QR code.', 'بارکۆد یان کۆدی QR بخەرە چوارچێوەکەوە.')
          : loc('ضع الغرض داخل الإطار.', 'Place the item inside the frame.', 'شتەکە بخەرە چوارچێوەکەوە.')}
      </p>}
      <div className="mt-2 flex flex-wrap justify-center gap-2">
        <button type="button" className="lv-button lv-button-secondary" onClick={onCancel}>
          {loc('إيقاف الكاميرا', 'Stop camera', 'کامێرا بوەستێنە')}
        </button>
        {ready && <button type="button" className="lv-button lv-button-primary" onClick={capture} data-testid="visual-search-capture">
          <Camera size={18} aria-hidden="true" />{loc('التقط صورة', 'Take a photo', 'وێنەیەک بگرە')}
        </button>}
      </div>
    </div>
  );
}
