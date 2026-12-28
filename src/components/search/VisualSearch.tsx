import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Camera, MessageCircle, RotateCcw, ScanLine, Search, Sparkles, X } from 'lucide-react';
import { useLanguage } from '../../LanguageContext';
import { api, ApiError, type ApiProduct } from '../../lib/api';
import { productMainImage } from '../../lib/productImage';
import { useTheme } from '../../lib/theme';
import { Overlay } from '../ui/Overlay';
import SafeImage from '../ui/SafeImage';
import { Skeleton } from '../ui/Skeleton';
import { useAuth } from '../../AuthContext';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { useSignInPrompt } from '../../lib/guest';
import { stageAssistPhoto } from '../../lib/assistOwner';
import { classifyLabel, type DecodedCode } from '../../../packages/catalog/src/deviceSerials';
import { isKitNumber } from '../../../worker/lib/search/kitNumbers';
import { chatFile, photoCodes, type CameraMode } from './searchPhoto';
import SearchCamera from './SearchCamera';
import CardPrice from '../CardPrice';
import AvailabilityLine from '../product/AvailabilityLine';
import type { ScanRead } from '../scanner/BarcodeScanner';
import { COLOUR_WORDS } from './searchKit';
import { linkWithSelection, type LinkSelection } from './resultLink';
/** The server refuses a longer `search` (worker/routes/products.ts); the same bound as ./LiveSearch.tsx. */
const SEARCH_MAX_LENGTH = 100;

/** One camera session. No frames leave the device until a visitor takes or chooses a picture.
 * Scans are decoded locally. The assistant attachment is sent only on submitting the question. */
type Confidence = 'high' | 'medium' | 'low';
interface ImageAnswer {
  verdict: 'same' | 'similar' | 'none';
  via: 'code' | 'photo';
  colour: string | null;
  query: string;
  products: ApiProduct[];
  confidence: Record<string, Confidence>;
  matched: Record<string, LinkSelection>;
}

type Step =
  | { kind: 'camera' }
  | { kind: 'reading'; preview: string }
  | { kind: 'translation'; preview: string; text: string }
  | { kind: 'result'; preview: string; answer: ImageAnswer }
  | { kind: 'error'; preview: string; code: 'unavailable' | 'limit' | 'busy' | 'bad_photo' | 'no_code' | 'failed' };

const productHref = (p: ApiProduct): string => (p.product_slug ? `/bundles/${p.product_slug}` : `/product/${p.slug || p.id}`);

/** A scanned QR that is a link into this shop → its path; anything else → null. */
export function shopPathOf(text: string, origin: string): string | null {
  try {
    const u = new URL(text);
    const own = new URL(origin);
    if (u.protocol !== 'https:' && u.protocol !== own.protocol) return null;
    if (u.host !== own.host && u.host !== 'levonis-iq.com' && u.host !== 'www.levonis-iq.com') return null;
    // «https://levonis-iq.com//evil.com» has the path «//evil.com», which a router reads as another
    // host: only a path with ONE leading slash, and only if it still resolves to this origin.
    if (!/^\/(?![/\\])/.test(u.pathname)) return null;
    const path = `${u.pathname}${u.search}${u.hash}`;
    return new URL(path, own.origin).origin === own.origin ? path : null;
  } catch {
    return null;
  }
}

/** Prefer the retail barcode and printed kit number to a device serial on the same label. */
export function scannedText(read: Pick<ScanRead, 'ean' | 'productSn' | 'raw'>): string {
  const part = read.raw.find(({ text }) => isKitNumber(text));
  return (read.ean ?? part?.text ?? read.productSn ?? read.raw[0]?.text ?? '').trim().slice(0, SEARCH_MAX_LENGTH);
}

export default function VisualSearch({
  open,
  onClose,
  anchor,
  onQuery,
}: {
  open: boolean;
  onClose: () => void;
  anchor: React.RefObject<HTMLElement | null>;
  /** Put this text in the search field and open its panel. */
  onQuery: (text: string) => void;
}) {
  const { loc, lang } = useLanguage();
  const { user } = useAuth();
  const { signIn } = useSignInPrompt();
  const { theme } = useTheme();
  const navigate = useNavigate();
  const wide = useMediaQuery('(min-width: 560px) and (max-height: 520px)');
  const narrow = useMediaQuery('(max-width: 639px)');
  const [step, setStep] = useState<Step>({ kind: 'camera' });
  const fullscreen = step.kind === 'camera' && (wide || narrow);
  const [mode, setMode] = useState<CameraMode>('photo');
  const [recent, setRecent] = useState<string[]>([]);
  const active = useRef<AbortController | null>(null);
  const pendingQuery = useRef('');
  const closed = useRef(false);

  useEffect(() => {
    closed.current = !open;
    if (!open) {
      setStep({ kind: 'camera' });
      setMode('photo');
      setRecent([]);
    } else pendingQuery.current = '';
    return () => { closed.current = true; active.current?.abort(); };
  }, [open]);

  const close = () => {
    closed.current = true;
    active.current?.abort();
    onClose();
  };
  const search = (text: string) => {
    // A focus transfer before the modal releases its trap can silently close the live results.
    pendingQuery.current = text.trim().slice(0, SEARCH_MAX_LENGTH);
    close();
  };
  const back = () => {
    active.current?.abort();
    setStep({ kind: 'camera' });
  };
  const onCodes = (raw: DecodedCode[]) => {
    if (closed.current) return;
    const path = shopPathOf(raw[0]?.text ?? '', window.location.origin);
    if (path) {
      close();
      navigate(path);
    } else search(scannedText({ ...classifyLabel(raw), raw }));
  };
  const ask = (preview: string) => {
    close();
    if (!user) return signIn();
    navigate('/support', { state: { assistPhoto: stageAssistPhoto(chatFile(preview), user.id) } });
  };
  const readPhoto = async (preview: string, target: CameraMode, original?: File) => {
    if (closed.current) return;
    if (target === 'ask') return ask(preview);
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    setMode(target);
    setStep({ kind: 'reading', preview });
    setRecent(old => [preview, ...old.filter(url => url !== preview)].slice(0, 6));
    if (target === 'scan') {
      const codes = await photoCodes(preview).catch(() => []);
      if (signal.aborted) return;
      if (codes.length) onCodes(codes);
      else setStep({ kind: 'error', preview, code: 'no_code' });
      return;
    }

    // Allow both recognition and comparison to finish. Each can exceed the ordinary HTTP deadline.
    const options = { mascot: 'silent' as const, signal, timeoutMs: 65_000 };
    try {
      if (target === 'translate') {
        const { translation } = await api.post<{ translation: string }>('/api/search/image', { image: preview, mode: 'translate', lang }, options);
        if (!signal.aborted) setStep({ kind: 'translation', preview, text: translation });
        return;
      }
      const photoCode = await import('./localProductCode')
        .then(({ localProductCode }) => localProductCode(original?.type === 'image/webp' ? original : preview))
        .catch(() => null);
      if (signal.aborted) return;
      const answer = await api.post<ImageAnswer>('/api/search/image', { image: preview, lang, ...(photoCode ? { photoCode } : {}) }, options);
      if (signal.aborted) return;
      setStep({ kind: 'result', preview, answer: { ...answer, products: answer.products ?? [], confidence: answer.confidence ?? {}, matched: answer.matched ?? {} } });
    } catch (err) {
      if (signal.aborted) return;
      const code = err instanceof ApiError ? err.code : '';
      const status = err instanceof ApiError ? err.status : 0;
      setStep({ kind: 'error', preview, code:
        code === 'IMAGE_SEARCH_UNAVAILABLE' ? 'unavailable'
          : code === 'IMAGE_SEARCH_DAILY_LIMIT' ? 'limit'
          : code === 'IMAGE_SEARCH_BUSY' || status === 429 ? 'busy'
          : code === 'INVALID_INPUT' || code === 'IMAGE_TOO_LARGE' ? 'bad_photo' : 'failed' });
    }
  };
  const previewSrc = step.kind !== 'camera' ? step.preview : null;
  const title = mode === 'translate' ? loc('ترجمة الملصق', 'Label translation', 'وەرگێڕانی لیبێڵ')
    : mode === 'scan' ? loc('مسح الباركود', 'Scan a barcode', 'سکانکردنی بارکۆد')
    : loc('البحث بالصورة', 'Photo search', 'گەڕان بە وێنە');
  return (
    <Overlay
      open={open}
      onClose={close}
      onExited={() => {
        if (!pendingQuery.current) return;
        onQuery(pendingQuery.current);
        pendingQuery.current = '';
      }}
      labelledBy="visual-search-title"
      anchor={anchor}
      solid={step.kind === 'camera'}
      testId="visual-search"
      placement={fullscreen ? 'dock' : 'center'}
      panelMotion={step.kind === 'camera' ? { style: fullscreen
        ? { borderRadius: 0, maxHeight: '100%' }
        : { maxWidth: 480, maxHeight: 880 } } : undefined}
      panelClassName={step.kind === 'camera' ? 'h-full w-full overflow-hidden' : 'w-full max-w-md overflow-y-auto'}
    >
      {step.kind === 'camera' ? (
        <SearchCamera wide={wide} mode={mode} changeMode={setMode} recent={recent} onPhoto={readPhoto} onCodes={onCodes} onClose={close}
          signedIn={!!user} signIn={() => { close(); signIn(); }} />
      ) : (
        <div className="flex items-center justify-between gap-2 px-4 pb-1 pt-3">
          <h2 id="visual-search-title" className="text-[16px] font-bold text-text-primary">
            {title}
          </h2>
          <button
            type="button"
            onClick={close}
            aria-label={loc('إغلاق', 'Close', 'داخستن')}
            className="flex size-11 items-center justify-center rounded-full text-text-muted hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          >
            <X className="size-5" aria-hidden="true" />
          </button>
        </div>
      )}

      {previewSrc && (
        <div className="px-4 pb-2">
          <div className="flex items-center gap-3">
            <img
              src={previewSrc}
              alt={loc('صورتك', 'Your photo', 'وێنەکەت')}
              className="size-16 shrink-0 rounded-xl border border-border-subtle object-cover"
            />
            <div className="min-w-0 flex-1" aria-live="polite">
              {step.kind === 'reading' && (
                <p className="flex items-center gap-2 text-[14px] font-semibold text-text-primary">
                  <Sparkles className="size-4 shrink-0 animate-pulse text-text-secondary" aria-hidden="true" />
                  {mode === 'scan' ? loc('نقرأ الرمز…', 'Reading the code…', 'کۆدەکە دەخوێنینەوە…')
                    : mode === 'translate' ? loc('نترجم النص…', 'Translating…', 'وەردەگێڕین…')
                    : loc('نتعرّف على المنتج ونطابقه مع المتجر…', 'Recognising it and matching it with the shop…', 'دەیناسینەوە و لەگەڵ فرۆشگا بەراوردی دەکەین…')}
                </p>
              )}
              {step.kind === 'translation' && (
                <p dir="auto" className="whitespace-pre-line break-words text-sm text-text-primary">
                  {step.text || loc('لم يظهر نص واضح. قرّب الملصق وجرّب مجددًا', 'No clear text. Move closer and try again', 'دەقەکە ڕوون نییە. نزیک ببەوە و دووبارە تاقی بکەرەوە')}
                </p>
              )}
              {step.kind === 'result' && <Headline answer={step.answer} />}
              {step.kind === 'error' && <ErrorLine code={step.code} />}
            </div>
          </div>
        </div>
      )}

      {step.kind === 'reading' && (
        <div className="space-y-1 px-4 pb-5 pt-2" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex min-h-[60px] items-center gap-3 py-1.5">
              <Skeleton className="h-12 w-12 shrink-0 rounded-lg" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-3.5 w-3/5" />
                <Skeleton className="h-3 w-1/4" />
              </div>
            </div>
          ))}
        </div>
      )}

      {step.kind === 'result' && (
        <div className="px-2.5 pb-4 pt-1">
          {step.answer.products.length > 0 && (
            <ul className="space-y-0.5" data-testid="visual-search-results">
              {step.answer.products.map((p) => {
                const conf = step.answer.confidence[p.id] ?? 'low';
                const sel = step.answer.matched[p.id];
                return (
                  <li key={p.id}>
                    <Link
                      to={linkWithSelection(productHref(p), sel)}
                      onClick={close}
                      className="flex min-h-[64px] items-center gap-3 rounded-xl px-1.5 py-1.5 transition-colors hover:bg-white/[0.05] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                    >
                      <SafeImage
                        sizes="56px"
                        src={productMainImage(p, theme)}
                        alt=""
                        aspect="auto"
                        className="h-14 w-14 shrink-0 overflow-hidden rounded-lg"
                        fallbackIconClassName="h-4 w-4"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="line-clamp-2 text-[14px] font-medium leading-snug text-text-primary">{p.name}</p>
                        <div className="mt-0.5">
                          <CardPrice p={p} compact />
                        </div>
                        <div className="mt-0.5 flex items-center gap-2">
                          <ConfidenceTag c={conf} verdict={step.answer.verdict} />
                          {sel && step.answer.colour && <ColourTag colour={step.answer.colour} />}
                          <AvailabilityLine product={p} className="min-w-0 flex-1" />
                        </div>
                      </div>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="mt-2 flex flex-wrap gap-2 px-1.5">
            {step.answer.query && (
              <button
                type="button"
                className="lv-button lv-button-ghost lv-button-sm text-text-primary"
                onClick={() => search(step.answer.query)}
              >
                <Search className="h-4 w-4" aria-hidden="true" />
                <span className="max-w-xs truncate">
                  {loc('ابحث عن', 'Search for', 'بگەڕێ بۆ')} <bdi dir="ltr">«{step.answer.query}»</bdi>
                </span>
              </button>
            )}
          </div>
        </div>
      )}
      {step.kind !== 'camera' && (
        <div className="flex flex-wrap gap-2 px-4 pb-5 pt-2">
          <button type="button" className="lv-button lv-button-ghost lv-button-sm text-text-primary" onClick={back}>
              <Camera className="h-4 w-4" aria-hidden="true" />
              {loc('صورة أخرى', 'Another photo', 'وێنەیەکی تر')}
            </button>
          {step.kind === 'error' && (step.code === 'busy' || step.code === 'failed') && (
            <button type="button" className="lv-button lv-button-ghost lv-button-sm text-text-primary" onClick={() => readPhoto(step.preview, mode)}>
              <RotateCcw className="size-4" aria-hidden="true" />
              {loc('إعادة المحاولة', 'Retry', 'دووبارە هەوڵ بدەرەوە')}
            </button>
          )}
          {step.kind !== 'reading' && mode !== 'photo' && (
            <button type="button" className="lv-button lv-button-ghost lv-button-sm text-text-primary" onClick={() => readPhoto(step.preview, 'photo')}>
              <Search className="size-4" aria-hidden="true" />
              {loc('ابحث بهذه الصورة', 'Search this photo', 'بەم وێنەیە بگەڕێ')}
            </button>
          )}
          {mode !== 'scan' && (step.kind === 'error' || (step.kind === 'result' && !step.answer.products.length)) && (
            <button type="button" className="lv-button lv-button-ghost lv-button-sm text-text-primary" onClick={() => readPhoto(step.preview, 'scan')}>
              <ScanLine className="size-4" aria-hidden="true" />
              {loc('اقرأ الباركود من الصورة', 'Read barcode in photo', 'بارکۆدی وێنەکە بخوێنەرەوە')}
            </button>
          )}
          {step.kind !== 'reading' && user && (
            <button type="button" className="lv-button lv-button-ghost lv-button-sm text-text-primary" onClick={() => ask(step.preview)}>
              <MessageCircle className="size-4" aria-hidden="true" />
              {loc('اسأل الروبوت', 'Ask AI', 'لە زیرەکی بپرسە')}
            </button>
          )}
          {!user && step.kind !== 'reading' && <Link to="/support" onClick={close} className="lv-button lv-button-ghost lv-button-sm text-text-primary">
            {loc('اسأل الدعم', 'Ask support', 'پرسیار لە پشتگیری بکە')}
          </Link>}
        </div>
      )}
    </Overlay>
  );
}

function Headline({ answer }: { answer: ImageAnswer }) {
  const { loc } = useLanguage();
  const [ar, en, ckb] =
    answer.verdict === 'same'
      ? answer.via === 'code'
        ? ['وجدناه من الرمز المطبوع عليه', 'Found it from the code printed on it', 'لە کۆدە چاپکراوەکەی سەری دۆزرایەوە']
        : ['وجدناه في المتجر', 'Found it in the shop', 'لە فرۆشگادا دۆزرایەوە']
      : answer.verdict === 'similar'
        ? ['لم نجد نفس المنتج بالضبط — هذه الأقرب له في المتجر', 'Not this exact product — these are the closest in the shop', 'هەمان بەرهەم نەدۆزرایەوە — ئەمانە نزیکترینن لە فرۆشگادا']
        : answer.via === 'code' && answer.query
          ? [`قرأت الرمز ${answer.query} ولم أجد تطابقًا دقيقًا. تحقّق من الرمز أو صوّر الملصق عن قرب.`,
              `I read ${answer.query} but found no exact match. Check the code or take a closer picture.`,
              `کۆدی ${answer.query}م خوێندەوە، بەڵام هاوتایەکی وردم نەدۆزییەوە. کۆدەکە بپشکنە یان لە نزیکەوە وێنە بگرە.`]
          : ['لم نجد هذا المنتج في المتجر', 'We could not find this product in the shop', 'ئەم بەرهەمە لە فرۆشگادا نەدۆزرایەوە'];
  return (
    <p data-visual-verdict={answer.verdict} className={`text-[14px] font-bold leading-snug ${answer.verdict === 'same' ? 'text-success' : 'text-text-primary'}`}>
      {loc(ar, en, ckb)}
    </p>
  );
}

function ErrorLine({ code }: { code: Extract<Step, { kind: 'error' }>['code'] }) {
  const { loc } = useLanguage();
  const [ar, en, ckb] =
    code === 'no_code' ? ['لم نجد رمزًا واضحًا. قرّب الباركود أو ابحث بالصورة', 'No clear code. Move closer or search this photo', 'کۆدێکی ڕوون نەدۆزرایەوە. نزیک ببەوە یان بە وێنە بگەڕێ']
      : code === 'unavailable'
      ? ['البحث بالصورة غير متاح الآن — امسح الباركود أو اكتب اسم المنتج', 'Search by photo is not available right now — scan the barcode or type the name', 'گەڕان بە وێنە ئێستا بەردەست نییە — بارکۆدەکە بخوێنەرەوە یان ناوەکەی بنووسە']
      : code === 'limit'
        ? ['وصلت إلى حد البحث بالصور لهذا اليوم — جرّب لاحقًا أو امسح الباركود', 'You have reached today’s photo search limit — try later or scan the barcode', 'گەیشتیتە سنووری گەڕان بە وێنە بۆ ئەمڕۆ — دواتر هەوڵ بدەرەوە یان بارکۆد بخوێنەرەوە']
        : code === 'busy'
          ? ['الخدمة مشغولة الآن، حاول بعد لحظات', 'The service is busy, try again in a moment', 'خزمەتگوزارییەکە ئێستا قەرەباڵغە، دوای چەند ساتێک هەوڵ بدەرەوە']
          : code === 'bad_photo'
            ? ['تعذّر فتح هذه الصورة، جرّب صورة أخرى', 'This picture could not be opened, try another one', 'ئەم وێنەیە نەکرایەوە، وێنەیەکی تر تاقی بکەرەوە']
            : ['تعذّر قراءة الصورة، حاول مرة أخرى', 'The photo could not be read, try again', 'وێنەکە نەخوێندرایەوە، دووبارە هەوڵ بدەرەوە'];
  return <p className="text-[14px] font-semibold leading-snug text-text-secondary">{loc(ar, en, ckb)}</p>;
}

function ConfidenceTag({ c, verdict }: { c: Confidence; verdict: ImageAnswer['verdict'] }) {
  const { loc } = useLanguage();
  if (verdict === 'same' && c === 'high') {
    return (
      <span data-visual-confidence="high" className="shrink-0 rounded-full bg-success/15 px-1.5 text-[10.5px] font-bold leading-[16px] text-success">
        {loc('تطابق', 'Match', 'هاوتا')}
      </span>
    );
  }
  return (
    <span data-visual-confidence={c} className="shrink-0 rounded-full bg-surface-selected px-1.5 text-[10.5px] font-bold leading-[16px] text-text-muted">
      {c === 'medium' ? loc('مرجّح', 'Likely', 'لەوانەیە') : loc('مشابه', 'Similar', 'هاوشێوە')}
    </span>
  );
}

function ColourTag({ colour }: { colour: string }) {
  const { loc } = useLanguage();
  const w = COLOUR_WORDS[colour];
  if (!w) return null;
  return (
    <span data-visual-colour={colour} className="shrink-0 rounded-full bg-surface-selected px-1.5 text-[10.5px] font-bold leading-[16px] text-text-secondary">
      {loc(`اللون: ${w[0]}`, `Colour: ${w[1]}`, `ڕەنگ: ${w[2]}`)}
    </span>
  );
}
