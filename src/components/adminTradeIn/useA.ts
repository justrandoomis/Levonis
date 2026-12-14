/** The desk's words and figures in the reader's language (copy.ts; src/lib/money.ts for dinars). */
import { useCallback } from 'react';
import { useLanguage } from '../../LanguageContext';
import { formatMoney } from '../../lib/money';
import { refusalLang, refusalText } from '../../lib/refusalStrings';
import { adminText, type AdminKey, type AdminVars } from './copy';

export function useA() {
  const { lang, loc, dir } = useLanguage();
  const a = useCallback((key: AdminKey, vars?: AdminVars) => adminText(key, lang, vars), [lang]);
  /** A dinar figure («—» when there is none), the house way for the reader's language. */
  const money = useCallback((n: number | null | undefined) => (n === null || n === undefined ? '—' : formatMoney(n, lang)), [lang]);
  /**
   * A refusal in the reader's language: the sentence its code stands for, or the desk's own
   * fallback — never the server's raw (English) text on the screen.
   */
  const fail = useCallback(
    (e: unknown, fallback: AdminKey = 'failed') => {
      const code = (e as { code?: unknown } | null)?.code;
      return refusalText(typeof code === 'string' ? code : '', refusalLang(lang), adminText(fallback, lang));
    },
    [lang]
  );
  return { a, money, fail, lang, loc, dir };
}
