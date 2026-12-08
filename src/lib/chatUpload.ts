/**
 * ONE ATTACHMENT TO THE SERVER, WITH ITS PROGRESS (DECISIONS row 390).
 *
 * The same door and the same preparation as `uploadFile` (src/lib/api.ts): the
 * picture is shrunk and converted in the browser, then filed under the
 * conversation. The difference is XMLHttpRequest: `fetch` cannot say how much
 * of a body has left, and a photo on mobile data that shows nothing for twenty
 * seconds looks broken. It throws the same `ApiError`s, so the outbox decides
 * about a retry by one rule.
 */
import { ApiError, uploadTimeoutMs } from './api';
import { requestErrorText } from './requestErrorText';

export interface UploadedFile {
  key: string;
  url: string;
  width?: number | null;
  height?: number | null;
}

export async function uploadChatFile(
  file: File,
  chatId: string,
  opts: { onProgress?: (share: number) => void; signal?: AbortSignal } = {}
): Promise<UploadedFile> {
  const cancelled = () => new ApiError(0, requestErrorText('cancelled'), 'ABORTED');
  const { prepareUploadImage } = await import('./imagePreprocess');
  const prepared = await prepareUploadImage(file, 'chat');
  if (opts.signal?.aborted) throw cancelled();
  const form = new FormData();
  form.append('purpose', 'chat');
  form.append('entity_id', chatId);
  form.append('file', prepared.file);
  form.append('originalName', file.name);
  if (prepared.width) form.append('width', String(prepared.width));
  if (prepared.height) form.append('height', String(prepared.height));
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    const done = (fn: () => void) => {
      opts.signal?.removeEventListener('abort', abort);
      fn();
    };
    xhr.open('POST', '/api/uploads');
    xhr.timeout = uploadTimeoutMs(prepared.file.size);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total) opts.onProgress?.(e.loaded / e.total);
    };
    xhr.onload = () =>
      done(() => {
        let data: Partial<UploadedFile> & { success?: boolean; error?: string; code?: string; details?: Record<string, unknown> };
        try {
          data = JSON.parse(xhr.responseText) as typeof data;
        } catch {
          return reject(new ApiError(xhr.status, requestErrorText('server', xhr.status)));
        }
        if (xhr.status < 200 || xhr.status >= 300 || data.success === false || !data.key || !data.url) {
          return reject(new ApiError(xhr.status, data.error || requestErrorText('server', xhr.status), data.code, data.details));
        }
        resolve({
          key: data.key,
          url: data.url,
          width: data.width ?? prepared.width ?? null,
          height: data.height ?? prepared.height ?? null,
        });
      });
    xhr.onerror = () => done(() => reject(new ApiError(0, requestErrorText('network'), 'NETWORK')));
    xhr.ontimeout = () => done(() => reject(new ApiError(0, requestErrorText('timeout'), 'TIMEOUT')));
    xhr.onabort = () => done(() => reject(cancelled()));
    opts.signal?.addEventListener('abort', abort);
    xhr.send(form);
  });
}
