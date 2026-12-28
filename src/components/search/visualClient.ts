import type { ApiProduct } from '../../lib/api';

export interface ColourFilters { brand?: string; material?: string; finish?: string; available?: boolean }
export interface VisualItem {
  product: ApiProduct;
  selection?: { option_value_ids: string[]; color_id: string | null; variant_id: string | null };
  label?: string;
  hex?: string;
  code?: string;
  colour_name?: string;
  source?: 'official' | 'catalog' | 'label';
  exact?: boolean;
  brand?: string;
  material?: string;
  finish?: string;
  pack?: string;
  multicolour?: boolean;
  estimated?: boolean;
  delta?: number;
  available?: boolean;
  preorder?: boolean;
}
export interface VisualAnswer {
  status: 'match' | 'similar' | 'none' | 'choose';
  items: VisualItem[];
  next_cursor?: string | null;
  hex?: string;
  facets?: { brand: string[]; material: string[]; finish: string[] };
}

const base = '/api/search/visual/';
export async function visualEnabled(): Promise<boolean> {
  // A slow first request or a reconnect should not disable the button for
  // the rest of the session. An explicit off response always wins.
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(base + 'status', { cache: 'no-store', signal: controller.signal });
      if (response.ok) return (await response.json() as { enabled?: boolean }).enabled === true;
      if (response.status < 500) return false;
    } catch { /* retry a transport error once */ }
    finally { clearTimeout(timeout); }
  }
  return false;
}

async function search(mode: string, data: object, signal: AbortSignal, code?: string): Promise<VisualAnswer> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal.aborted) cancel();
  signal.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, 25_000);
  try {
    const binary = data instanceof Blob;
    const response = await fetch(base + mode, {
      method: 'POST', cache: 'no-store', redirect: 'error', mode: 'same-origin', signal: controller.signal,
      headers: { 'Content-Type': binary ? data.type : 'application/json', ...(code && /^[a-z0-9-]{1,40}$/i.test(code) ? { 'X-Product-Code': code } : {}) },
      body: binary ? data : JSON.stringify(data),
    });
    const result = await response.json() as VisualAnswer & {code?:string};
    if (!response.ok) throw new Error(response.status === 429 ? 'RATE_LIMIT' : result.code || 'UNAVAILABLE');
    if (!Array.isArray(result.items)) throw new Error('UNAVAILABLE');
    return result;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}
export const searchProduct = (blob: Blob, signal: AbortSignal, photoCode?: string) => search('product', blob, signal, photoCode);
export const searchBarcode = (code: string, format: string, signal: AbortSignal) => search('barcode', { code, format }, signal);
export const searchColour = (hex: string, filters: ColourFilters, signal: AbortSignal, cursor?: string) => search('colour', { hex, filters, cursor }, signal);
