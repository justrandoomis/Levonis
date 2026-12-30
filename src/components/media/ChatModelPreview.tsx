import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Box, Loader2, X } from 'lucide-react';
import { useLanguage } from '../../LanguageContext';
import { api } from '../../lib/api';
import { requestFileExtension, requestFileKind } from '../../../packages/contracts/src/requestFiles';

const Viewer = lazy(() => import('../../pages/ModelViewer'));

const requestPath = /^\/api\/marketplace\/requests\/([a-zA-Z0-9_-]+)\/files\/([a-zA-Z0-9_-]+)$/;
const messagePath = /^\/files\/chat\/[a-zA-Z0-9_-]+\/files\/[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+$/;

/** A model opens over its conversation without navigating away, even for a
 * request card. Only an explicit click loads the viewer or requests a grant. */
export function ChatModelPreview({ url, name }: { url: string; name?: string }) {
  const { lang, dir } = useLanguage();
  const [opened, setOpened] = useState(false);
  const [token, setToken] = useState('');
  const [failed, setFailed] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const direct = messagePath.test(url);
  const filename = direct ? url : name ?? '';
  const label = lang === 'ar' ? 'معاينة المجسّم' : lang === 'ckb' ? 'پێشبینینی مۆدێل' : 'Preview model';
  const unavailable = lang === 'ar' ? 'المعاينة غير متاحة لهذا الملف.' : lang === 'ckb' ? 'پێشبینین بەردەست نییە.' : 'Preview unavailable for this file.';

  useEffect(() => {
    if (!opened) return;
    const modal = dialog.current;
    modal?.showModal();
    const controller = new AbortController();
    const request = requestPath.exec(url);
    if (request) {
      const [, requestId, fileId] = request;
      api.post<{ token: string }>(`/api/marketplace/print/requests/${requestId}/files/${fileId}/viewer-token`, undefined, { signal: controller.signal })
        .then((response) => { if (!controller.signal.aborted) setToken(response.token); })
        .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    }
    return () => {
      controller.abort();
      modal?.close();
    };
  }, [opened, url]);

  if ((!direct && !requestPath.test(url)) || requestFileKind(filename) !== 'model') return null;
  const loader = <Loader2 aria-label={label} className="m-auto h-6 w-6 animate-spin" />;
  return <>
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        setFailed(false);
        setToken('');
        setOpened(true);
      }}
      className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl bg-surface px-2 text-xs font-bold"
      aria-haspopup="dialog"
    >
      <Box aria-hidden className="h-4 w-4" />{label}
    </button>
    {opened && createPortal(
      <dialog
        ref={dialog}
        onCancel={() => setOpened(false)}
        onClick={(e) => e.stopPropagation()}
        dir={dir}
        aria-label={label}
        style={{ height: '100dvh', maxHeight: 'none' }}
        className="fixed inset-0 m-0 w-full max-w-none bg-black p-0 text-white open:flex"
      >
        <button
          type="button"
          className="absolute start-3 top-3 z-[60] inline-flex h-11 w-11 items-center justify-center rounded-xl bg-surface-raised"
          aria-label={lang === 'ar' ? 'إغلاق' : lang === 'ckb' ? 'داخستن' : 'Close'}
          onClick={() => setOpened(false)}
        ><X aria-hidden className="h-5 w-5" /></button>
        {failed ? <p className="m-auto" role="status">{unavailable}</p> :
          <Suspense fallback={loader}>
            {direct ? <Viewer chatUrl={url} chatFormat={requestFileExtension(url)} /> : token ? <Viewer viewerToken={token} /> : loader}
          </Suspense>}
      </dialog>, document.body)}
  </>;
}
