/** Reading a chosen code does not require loading the checkout form. */
export const PROMO_STORAGE_KEY = 'levonis.promo_code';

export function readStoredPromo(): string {
  try {
    return sessionStorage.getItem(PROMO_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

export function storePromo(code: string): void {
  try {
    if (code) sessionStorage.setItem(PROMO_STORAGE_KEY, code);
    else sessionStorage.removeItem(PROMO_STORAGE_KEY);
  } catch {
    /* Private browsing can disable storage. */
  }
}
