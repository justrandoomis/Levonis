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
import { tabOwner } from './assistOwner';
import { accountHeaders, noteRefusal } from './chatAccount';
import { requestErrorText } from './requestErrorText';

/**
 * WHAT WAITS LEAVES UNDER ITS WRITER'S SESSION OR NOT AT ALL. The outbox goes
 * on trying through a sign-out, and the cookie of the next try may be another
 * account's. Asked in the same turn as the request leaves; a refusal counts as
 * «no connection», so the line waits here for its own writer.
 */
export function holdForOwner(owner: string | null): void {
  const tab = tabOwner();
  if (tab !== null && tab !== owner) throw new ApiError(0, '', 'ABORTED');
}

export interface UploadedFile {
  key: string;
  mime?: string;
  url: string;
  width?: number | null;
  height?: number | null;
}

export async function uploadChatFile(
  file: File,
  /** The conversation, ticket or complaint; none for what is filed under its uploader. */
  entityId: string | null,
  opts: { owner: string | null; purpose?: 'chat' | 'support' | 'complaint' | 'assist' | 'community'; onProgress?: (share: number) => void; signal?: AbortSignal }
): Promise<UploadedFile> {
  const { purpose = 'chat' } = opts;
  holdForOwner(opts.owner);
  const cancelled = () => new ApiError(0, requestErrorText('cancelled'), 'ABORTED');
  const { prepareUploadImage } = await import('./imagePreprocess');
  const prepared = await prepareUploadImage(file, purpose);
  if (opts.signal?.aborted) throw cancelled();
  // Preparing a picture takes seconds, and the account may have changed in them.
  holdForOwner(opts.owner);
  const form = new FormData();
  form.append('purpose', purpose);
  if (entityId) form.append('entity_id', entityId);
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
    for (const [name, value] of Object.entries(accountHeaders(opts.owner))) xhr.setRequestHeader(name, value);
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
          noteRefusal(data);
          return reject(new ApiError(xhr.status, data.error || requestErrorText('server', xhr.status), data.code, data.details));
        }
        resolve({
          key: data.key,
          mime: data.mime,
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
