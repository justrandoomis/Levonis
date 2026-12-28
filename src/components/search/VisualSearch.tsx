import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Camera, ImagePlus, LoaderCircle, Pipette, ScanBarcode, ScanSearch, Search, X } from 'lucide-react';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { useMotion } from '../../lib/motion';
import { useLanguage } from '../../LanguageContext';
import { Overlay } from '../ui/Overlay';
import VisualTray from './VisualTray';
import HexField from './HexField';
import { whole } from './visualGeometry';
import SearchCamera from './SearchCamera';
import VisualEditor, { type EditedPhoto } from './VisualEditor';
import VisualResults, { itemHref } from './VisualResults';
import type { CameraMode } from './searchPhoto';
import { drawRegion, productCrop, readPhoto } from './visualImage';
import { productCode, type VisualCode } from './visualCode';
import { searchBarcode, searchColour, searchProduct, type ColourFilters, type VisualAnswer } from './visualClient';

interface Props {
  session?: AbortSignal;
  initialFile?: File;
  initialHex?: string;
  onClose: () => void;
  anchor: React.RefObject<HTMLElement | null>;
  onText: () => void;
}

export default function VisualSearch({ session, initialFile, initialHex, onClose, anchor, onText }: Props) {
  const { loc } = useLanguage();
  const title = useId();
  const text = useRef(false);
  return (
    <Overlay open={!!session} onClose={onClose} labelledBy={title} anchor={anchor} placement="bottom"
      solid panelClassName="w-full max-w-[640px] max-h-[100dvh] overflow-hidden bg-canvas max-sm:!rounded-none"
      testId="visual-search" onExited={() => {
        if (text.current || (!anchor.current && document.activeElement === document.body)) onText();
        text.current = false;
      }}>
      <h2 id={title} className="sr-only">{loc('البحث بالصورة', 'Search by photo', 'گەڕان بە وێنە')}</h2>
      {session && <VisualSession session={session} initialFile={initialFile} initialHex={initialHex} close={onClose}
        onText={() => { text.current = true; onClose(); }} />}
    </Overlay>
  );
}

interface SessionProps { session: AbortSignal; initialFile?: File; initialHex?: string; close: () => void; onText: () => void }
type Task = (signal: AbortSignal) => Promise<void>;
type Progress = 'loading' | 'searching' | 'filtering' | 'more';

// Only explicit selections. Thumbnail pixels and at most three sources are held
// by the open session, never written into browser storage or the search history.
interface Recent { thumb: string; source: File | HTMLCanvasElement }
function thumbnail(image: HTMLCanvasElement) {
  const small = drawRegion(image, whole(image), 160);
  try { return small.toDataURL('image/jpeg', 0.82); }
  finally { small.width = small.height = 0; }
}

function VisualSession({ session, initialFile, initialHex, close, onText }: SessionProps) {
  const { loc } = useLanguage();
  const navigate = useNavigate();
  const { reduced } = useMotion();
  const height = useMediaQuery('(min-width: 640px)') ? '92dvh' : '100dvh';
  const [mode, setMode] = useState<CameraMode>(initialHex ? 'colour' : 'photo');
  const [camera, setCamera] = useState(false);
  const [image, setImage] = useState<HTMLCanvasElement>();
  const [recent, setRecent] = useState<Recent[]>([]);
  const [preview, setPreview] = useState<Blob>();
  const [imageKey, setImageKey] = useState(0);
  const [code, setCode] = useState('');
  const [choices, setChoices] = useState<VisualCode[]>([]);
  const [answer, setAnswer] = useState<VisualAnswer>();
  const [sample, setSample] = useState<string>();
  const [filters, setFilters] = useState<ColourFilters>({});
  const [busy, setBusy] = useState<Progress>();
  const manualId = useId();
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);
  const active = useRef<AbortController | null>(null);
  const retry = useRef<{ task: Task; stage: Progress } | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const scan = mode === 'scan';
  const colour = mode === 'colour';
  const modes = {
    photo: { icon: ScanSearch, label: loc('ابحث عن منتج', 'Find a product', 'بەرهەمێک بدۆزەرەوە') },
    scan: { icon: ScanBarcode, label: loc('امسح باركود', 'Scan barcode', 'بارکۆد بخوێنەرەوە') },
    colour: { icon: Pipette, label: loc('طابق لون فلمنت', 'Match filament colour', 'ڕەنگی فیلامێنت بدۆزەرەوە') },
  };

  const cancel = useCallback(() => {
    active.current?.abort();
    active.current = null;
    retry.current = null;
  }, []);
  useEffect(() => {
    session.addEventListener('abort', cancel, { once: true });
    return () => { session.removeEventListener('abort', cancel); cancel(); };
  }, [session, cancel]);

  const run = useCallback(async (task: Task, stage: Progress = 'searching') => {
    cancel();
    if (session.aborted) return;
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    setError('');
    setCamera(false);
    if (stage !== 'filtering' && stage !== 'more') setAnswer(undefined);
    setChoices([]);
    setBusy(stage);
    try {
      await task(signal);
    } catch (e) {
      if (!signal.aborted) {
        if (stage !== 'more') setAnswer(undefined);
        const preparing = stage === 'loading';
        const message = e instanceof Error ? e.message : '';
        setError(preparing && message !== 'TOO_LARGE' && message !== 'HEIC' ? 'BAD_IMAGE' : message || 'UNAVAILABLE');
        if (!preparing && !['BAD_IMAGE', 'INVALID_CODE', 'NO_CODE', 'DISABLED'].includes(message)) retry.current = { task, stage: stage === 'filtering' ? 'searching' : stage };
      }
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(undefined);
      }
    }
  }, [cancel, session]);

  const reset = useCallback((source?: HTMLCanvasElement) => {
    cancel();
    setBusy(undefined);
    setCamera(false);
    setChoices([]);
    setAnswer(undefined);
    setError('');
    setPreview(undefined);
    setSample(undefined);
    setFilters({});
    setCode('');
    setImage(source);
    setImageKey(n => n + 1);
  }, [cancel]);
  const remember = useCallback((image: HTMLCanvasElement, source: Recent['source']) => {
    try {
      const thumb = thumbnail(image);
      setRecent(list => [{ thumb, source }, ...list.filter(item => item.source !== source)].slice(0, 3));
    } catch { /* A thumbnail failure should not affect image editing. */ }
  }, []);
  const choose = useCallback((next: File) => {
    reset();
    void run(async signal => {
      const loaded = await readPhoto(next, signal);
      if (!signal.aborted) {
        setImage(loaded);
        remember(loaded, next);
      }
    }, 'loading');
  }, [remember, reset, run]);

  useEffect(() => { if (initialFile) choose(initialFile); }, [initialFile, choose]);
  useEffect(() => {
    const paste = (event: ClipboardEvent) => {
      const imageFile = event.clipboardData?.files[0];
      if (session.aborted || !imageFile?.type.startsWith('image/')) return;
      event.preventDefault();
      choose(imageFile);
    };
    document.addEventListener('paste', paste);
    return () => document.removeEventListener('paste', paste);
  }, [choose, session]);
  useEffect(() => {
    if (!scroller.current || busy === 'filtering' || busy === 'more' || session.aborted) return;
    if (panel.current && !document.activeElement?.closest('[data-testid="visual-search-filters"], input[type="text"]')) panel.current.scrollTop = 0;
    if (document.activeElement === document.body || document.activeElement?.closest('[hidden]')) {
      scroller.current.focus({ preventScroll: true });
    }
  }, [mode, image, busy, answer, camera, choices, error, session]);

  const lookup = async (raw: VisualCode, signal: AbortSignal) => {
    const valid = productCode(raw);
    if (!valid) throw new Error('INVALID_CODE');
    const result = await searchBarcode(valid.text, valid.format, signal);
    if (signal.aborted || session.aborted) return;
    setCode(valid.text);
    if (result.status === 'match' && result.items.length === 1) {
      close();
      navigate(itemHref(result.items[0]));
    } else setAnswer(result);
  };
  const onCodes = (codes: VisualCode[]) => {
    if (session.aborted) return;
    setCamera(false);
    if (codes.length === 1) void run(signal => lookup(codes[0], signal));
    else if (codes.length) setChoices(codes);
    else setError('INVALID_CODE');
  };
  const matchColour = useCallback((hex: string, next: ColourFilters, filtering = false, cursor?: string) => {
    setFilters(next);
    setSample(hex);
    void run(async signal => {
      const result = await searchColour(hex, next, signal, cursor);
      if (signal.aborted) return;
      if (!cursor) setAnswer(result);
      else setAnswer(previous => {
        if (!previous || previous.next_cursor !== cursor) return previous;
        const key = (item: VisualAnswer['items'][number]) => [itemHref(item), item.selection?.variant_id, item.hex].join('/');
        const seen = new Set(previous.items.map(key));
        const added = result.items.filter(item => !seen.has(key(item)));
        const items = [...previous.items, ...added];
        return { ...previous, status: items.length ? 'similar' : 'none', items, next_cursor: result.next_cursor };
      });
    }, cursor ? 'more' : filtering ? 'filtering' : 'searching');
  }, [run]);
  useEffect(() => {
    if (!initialHex || initialFile) return;
    // One explicit tap on the text panel's swatch starts a single private POST.
    const frame = requestAnimationFrame(() => matchColour(initialHex, {}));
    return () => cancelAnimationFrame(frame);
  }, [initialFile, initialHex, matchColour]);
  const submit = ({ image: source, crop, hex }: EditedPhoto) => {
    if (colour && hex) return matchColour(hex, {});
    if (scan) {
      void run(async signal => {
        const { readCodes } = await import('./visualBarcode');
        if (signal.aborted) return;
        const frame = drawRegion(source, crop);
        try {
          const { codes, excluded } = await readCodes(frame, signal);
          if (signal.aborted) return;
          if (!codes.length) throw new Error(excluded ? 'INVALID_CODE' : 'NO_CODE');
          if (codes.length === 1) await lookup(codes[0], signal);
          else setChoices(codes);
        } finally { frame.width = frame.height = 0; }
      });
      return;
    }
    if (mode === 'photo') void run(async signal => {
      const blob = await productCrop(source, crop, signal);
      if (signal.aborted) return;
      // Read only a single unambiguous kit number or GTIN on the confirmed
      // crop. Never include a filename, arbitrary text or a QR payload.
      setPreview(blob);
      let printed: string | null = null;
      const url = URL.createObjectURL(blob);
      try {
        const { localProductCode } = await import('./localProductCode');
        if (!signal.aborted) printed = await localProductCode(url);
      } catch { /* the CPU matcher works without a local label */ }
      finally { URL.revokeObjectURL(url); }
      if (signal.aborted) return;
      const result = await searchProduct(blob, signal, printed ?? undefined);
      if (!signal.aborted) setAnswer(result);
    });
  };
  const manual = () => {
    if (code.trim()) void run(signal => lookup({ text: code, format: 'manual' }, signal));
  };
  const edit = () => {
    cancel();
    setError('');
    setBusy(undefined);
    setAnswer(undefined);
    setChoices([]);
  };
  const modeChange = (next: CameraMode, keep?: HTMLCanvasElement) => {
    if (next === mode) return;
    reset(keep);
    setRecent([]);
    setMode(next);
  };
  const reviewing = !!busy || !!answer || choices.length > 0 || !!error;
  const gallery = loc('اختر صورة', 'Choose photo', 'وێنە هەڵبژێرە');
  const empty = !image && !camera && !reviewing;
  const openCamera = () => { reset(); setCamera(true); };
  const openFile = () => file.current?.click();
  const onRecent = (index: number) => {
    const source = recent[index]?.source;
    if (source instanceof File) choose(source);
    else if (source) reset(source);
  };

  const tabs = (
      <div className="grid grid-cols-3 gap-1 rounded-2xl bg-surface p-1" role="group" aria-label={loc('طريقة البحث', 'Search mode', 'شێوازی گەڕان')}>
        {(Object.keys(modes) as CameraMode[]).map(key => {
          const { icon: Icon, label } = modes[key];
          return <button type="button" key={key} aria-pressed={mode === key} data-testid={'visual-search-' + key}
            onClick={() => modeChange(key, image)}
            className={'flex min-h-12 flex-col items-center justify-center gap-1 rounded-lg px-1 py-1.5 text-center text-[13px] font-bold leading-snug focus-visible:ring-2 focus-visible:ring-focus ' +
              (mode === key ? 'bg-surface-raised text-accent shadow-sm' : 'text-text-secondary')}>
            <Icon size={18} aria-hidden="true" />{label}
          </button>;
        })}
      </div>
  );
  const closeLabel = loc('إغلاق', 'Close', 'داخستن');
  const errors = <>
      {error && <Problem code={error} />}
      {error && retry.current && (
        <button type="button" className="lv-button lv-button-primary w-full" onClick={() => { if (retry.current) void run(retry.current.task, retry.current.stage); }}>
          {loc('إعادة المحاولة', 'Retry', 'دووبارە هەوڵ بدەرەوە')}
        </button>
      )}
  </>;

  return (
    <div ref={scroller} tabIndex={-1} className="relative overflow-hidden text-text-primary focus:outline-none"
      style={{ height: camera || answer ? height : undefined }}
      data-camera-mode={mode}
      onDragOver={e => { e.preventDefault(); setDragging(true); }}
      onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false); }}
      onDrop={e => {
        e.preventDefault();
        setDragging(false);
        const dropped = e.dataTransfer.files[0];
        if (dropped) choose(dropped);
        else { reset(); setError('BAD_IMAGE'); }
      }}>
      <input hidden type="file" ref={file} accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif"
        onChange={e => { const next = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (next) choose(next); }} />
      {camera ? <>
        <button type="button" aria-label={closeLabel} onClick={close}
          style={{ top: 'calc(env(safe-area-inset-top) + 12px)' }}
          className="absolute start-3 z-20 grid size-11 place-items-center rounded-full bg-black/55 text-white focus-visible:ring-2 focus-visible:ring-focus">
          <X size={24} aria-hidden="true" />
        </button>
        <SearchCamera key={mode} mode={mode} session={session} scanning={scan}
          onPhoto={photo => { remember(photo, photo); reset(photo); }} onCodes={onCodes} onCancel={() => setCamera(false)}
          onMode={next => { if (next !== mode) { modeChange(next); setCamera(true); } }}
          recent={recent.map(entry => entry.thumb)} onRecent={onRecent} onGallery={openFile} />
      </> : answer ? (
        <VisualTray preview={preview} sample={sample} close={close} edit={image ? edit : undefined}
          onText={onText} onCamera={openCamera} onGallery={openFile}>
          {tabs}
          {colour && sample && <HexField key={sample} value={sample} submit={hex => matchColour(hex, filters, true)} />}
          {errors}
          <VisualResults mode={mode} answer={answer} sample={sample} filters={filters} close={close}
            refreshing={busy === 'filtering' || busy === 'more'} loadingMore={busy === 'more'}
            more={sample && answer.next_cursor ? () => matchColour(sample, filters, true, answer.next_cursor!) : undefined}
            change={next => { if (sample) matchColour(sample, next, true); }} />
          {answer.status === 'none' && !answer.next_cursor && <>
            {image && <button type="button" className="lv-button lv-button-secondary w-full" onClick={edit}>
              {colour ? loc('اختر نقطة أخرى', 'Pick another point', 'خاڵێکی تر هەڵبژێرە') : loc('عدّل القص', 'Refine crop', 'بڕینەکە بگۆڕە')}
            </button>}
            {scan && <button type="button" className="lv-button lv-button-secondary w-full" onClick={edit}>
              {loc('عدّل الباركود', 'Edit barcode', 'بارکۆد بگۆڕە')}
            </button>}
          </>}
        </VisualTray>
      ) : null}
      <div ref={panel} hidden={!!answer || camera} style={{ maxHeight: height, paddingTop: 'env(safe-area-inset-top)' }}
        className="space-y-3 overflow-y-auto overscroll-contain px-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-5">
        <div className="flex items-center justify-between gap-3 pt-2">
          <div className="flex items-center gap-2 ps-2 text-base font-bold">
            <ScanSearch size={21} className="text-accent" aria-hidden="true" />
            {loc('البحث بالصورة', 'Search by photo', 'گەڕان بە وێنە')}
          </div>
          <button type="button" aria-label={closeLabel} onClick={close}
            className="grid size-11 place-items-center rounded-full text-text-secondary hover:bg-surface-selected focus-visible:ring-2 focus-visible:ring-focus">
            <X size={21} aria-hidden="true" />
          </button>
        </div>
        {!camera && !answer && tabs}
        <p className="text-[13px] leading-relaxed text-text-secondary">
        {mode === 'photo' ? loc('عند تأكيد البحث نرسل نسخة مصغّرة من القصاصة إلى خادم ليفونيس للمقارنة.', 'When you confirm, we send a resized crop to the Levonis server for comparison.', 'کاتێک پشتڕاست دەکەیتەوە، وێنەی بچووککراوەی بەشە دیاریکراوەکە بۆ بەراورد دەنێرین بۆ ڕاژەکاری لیڤۆنیس.')
          : scan ? loc('نقرأ الباركود على جهازك ونرسل الرمز فقط. لن نفتح روابط QR.', 'We scan on your device and send only the code. QR links stay closed.', 'بارکۆد لەسەر ئامێرەکەت دەخوێنینەوە و تەنها کۆدەکە دەنێرین. بەستەرەکانی QR ناکەینەوە.')
          : loc('نرسل قيمة اللون فقط. الإضاءة والشاشة واللمعان والشفافية قد تغيّر مظهر اللون.', 'We send only the colour value. Lighting, displays, gloss and transparency can change how it looks.', 'تەنها بەهای ڕەنگ دەنێرین. ڕووناکی، شاشە، بریقە و شەفافی دەکرێت دەرکەوتنی ڕەنگ بگۆڕن.')}
      </p>
      {empty && (
        <button type="button" style={{ minHeight: 'clamp(150px, 27dvh, 280px)' }} className={'flex w-full flex-col items-center justify-center gap-2 rounded-3xl border border-dashed px-4 py-6 text-center focus-visible:ring-2 focus-visible:ring-focus ' + (dragging ? 'border-accent bg-surface-selected' : 'border-text-muted bg-surface hover:bg-surface-selected')}
          onClick={() => file.current?.click()}>
          <span className="mb-1 grid size-16 place-items-center rounded-2xl bg-surface-raised text-accent shadow-sm">
            {scan ? <ScanBarcode size={32} /> : colour ? <Pipette size={32} /> : <ScanSearch size={32} />}
          </span>
          <span className="font-bold">{loc('اسحب صورة هنا أو الصقها', 'Drop or paste a photo here', 'وێنەیەک بۆ ئێرە ڕابکێشە یان بیلکێنە')}</span>
          <span dir="ltr" className="text-xs text-text-muted">JPEG · PNG · WebP · 20 MB</span>
        </button>
      )}
      {image && <div hidden={reviewing}>
        <VisualEditor key={imageKey} initial={image} mode={mode} session={session} onSubmit={submit} onError={() => setError('BAD_IMAGE')} />
      </div>}
        {!answer && <>
      {busy && busy !== 'filtering' && busy !== 'more' && <div className="flex items-center justify-center gap-2 py-6 text-sm font-bold" role="status">
        <LoaderCircle size={18} aria-hidden="true" className={reduced ? undefined : 'animate-spin'} />
        {busy === 'loading' ? loc('تجهيز الصورة…', 'Preparing photo…', 'ئامادەکردنی وێنە…')
          : loc('نبحث في المتجر…', 'Searching the shop…', 'لە فرۆشگا دەگەڕێین…')}
      </div>}
          {errors}
      {choices.length > 0 && <div className="space-y-2">
        <p role="status" className="text-sm font-bold">{loc('اختر الرمز المطبوع على العلبة', 'Choose the code printed on the box', 'کۆدی چاپکراوی سەر قوتووەکە هەڵبژێرە')}</p>
        {choices.map(item => <button type="button" key={item.text} className="lv-button lv-button-secondary w-full [overflow-wrap:anywhere]"
          onClick={() => onCodes([item])}><bdi>{item.text}</bdi><bdi className="text-xs">{item.format.replace('_', '-')}</bdi></button>)}
      </div>}
      {reviewing && (image || busy) && (
        <button type="button" className="lv-button lv-button-secondary w-full" onClick={edit}>
          {busy ? loc('إلغاء', 'Cancel', 'هەڵوەشاندنەوە') : colour ? loc('اختر نقطة أخرى', 'Pick another point', 'خاڵێکی تر هەڵبژێرە') : loc('عدّل القص', 'Refine crop', 'بڕینەکە بگۆڕە')}
        </button>
      )}
      {scan && error && (
        <button type="button" className="lv-button lv-button-secondary w-full" onClick={() => modeChange('photo', image)}>
          {loc('تابع بصورة المنتج', 'Continue with product photo', 'بە وێنەی بەرهەمەکە بەردەوام بە')}
        </button>
      )}
        </>}
        {colour && !image && !busy && !answer && <HexField value={sample} submit={hex => matchColour(hex, {})} />}
      <div className="flex flex-wrap gap-2">
        {!camera && <button type="button" className={'lv-button flex-1 ' + (empty ? 'lv-button-primary' : 'lv-button-secondary')}
          data-testid="visual-search-camera" onClick={openCamera}>
          <Camera size={18} aria-hidden="true" />{loc('فتح الكاميرا', 'Open camera', 'کامێرا بکەرەوە')}
        </button>}
        <button type="button" className="lv-button lv-button-secondary flex-1" data-testid="visual-search-gallery"
          onClick={() => file.current?.click()}>
          <ImagePlus size={18} aria-hidden="true" />{image ? loc('صورة أخرى', 'Another photo', 'وێنەیەکی تر') : gallery}
        </button>
      </div>
      {scan && !busy && <div className="text-sm font-bold">
        <label htmlFor={manualId}>{loc('اكتب الباركود يدوياً', 'Enter a barcode', 'بارکۆد بە دەست بنووسە')}</label>
        <div className="mt-1 flex gap-2">
          <input id={manualId} type="text" dir="ltr" autoComplete="off" maxLength={100} value={code} className="lv-input min-w-0 flex-1 text-base"
            onChange={e => { setCode(e.target.value); setCamera(false); if (reviewing) edit(); }}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); manual(); } }} />
          <button type="button" aria-label={loc('بحث', 'Search', 'گەڕان')} className="lv-button lv-button-primary" disabled={!code.trim()} onClick={manual}>
            <Search size={18} aria-hidden="true" />
          </button>
        </div>
      </div>}
      <button type="button" className="lv-button lv-button-ghost w-full text-text-secondary" onClick={onText}>
        {loc('البحث بالاسم', 'Search by name', 'گەڕان بە ناو')}
      </button>
      </div>
    </div>
  );
}

function Problem({ code }: { code: string }) {
  const { loc } = useLanguage();
  const messages: Record<string, string> = {
    TOO_LARGE: loc('الصورة كبيرة. اختر صورة حتى 20 ميغابايت و36 مليون بكسل.', 'Image too large. Choose a photo up to 20 MB and 36 megapixels.', 'وێنەکە گەورەیە. وێنەیەک تا ٢٠ مێگابایت و ٣٦ مێگاپیکسڵ هەڵبژێرە.'),
    HEIC: loc('جهازك لا يفتح HEIC هنا. حوّل الصورة إلى JPEG أو PNG.', 'This browser cannot open HEIC. Convert it to JPEG or PNG.', 'ئەم وێبگەڕە HEIC ناکاتەوە. بیگۆڕە بۆ JPEG یان PNG.'),
    BAD_IMAGE: loc('تعذّر فتح الصورة. اختر صورة ثابتة بصيغة JPEG أو PNG أو WebP.', 'Cannot read this image. Choose a still JPEG, PNG or WebP.', 'وێنەکە نەکرایەوە. وێنەیەکی جێگیری JPEG یان PNG یان WebP هەڵبژێرە.'),
    INVALID_CODE: loc('تحقّق من باركود المنتج. لا نقبل الروابط أو أرقام الأجهزة التسلسلية.', 'Check the retail barcode. Links and device serials are unsupported.', 'بارکۆدی بەرهەمەکە بپشکنە. بەستەر و ژمارەی زنجیرەیی وەرناگیرێن.'),
    NO_CODE: loc('ما لكينا باركود واضح. قرّب الرمز أو اكتبه يدوياً.', 'No clear barcode. Move closer or type the code.', 'بارکۆدێکی ڕوون نەدۆزرایەوە. نزیک ببەوە یان کۆدەکە بنووسە.'),
    INDEX_NOT_READY: loc('فهرس الصور غير جاهز بعد. جرّب لاحقاً أو ابحث بالاسم.', 'The image index is not ready yet. Retry later or search by name.', 'پێڕستی وێنەکان هێشتا ئامادە نییە. دواتر هەوڵ بدە یان بە ناو بگەڕێ.'),
    RATE_LIMIT: loc('طلبات كثيرة. انتظر قليلاً ثم حاول مجدداً.', 'Too many searches. Wait a moment and retry.', 'گەڕان زۆرە. کەمێک چاوەڕێ بکە و دووبارە هەوڵ بدە.'),
    DISABLED: loc('البحث بالصورة غير متاح الآن. ابحث بالاسم.', 'Photo search is unavailable. Search by name.', 'گەڕان بە وێنە بەردەست نییە. بە ناو بگەڕێ.'),
  };
  return <p role="alert" className="rounded-xl bg-surface p-3 text-sm font-semibold">
    {messages[code] ?? loc('تعذّر الاتصال بخدمة البحث. حاول مجدداً أو ابحث بالاسم.', 'Could not reach search. Retry or search by name.', 'پەیوەندی بە گەڕان نەکرا. دووبارە هەوڵ بدە یان بە ناو بگەڕێ.')}
  </p>;
}
