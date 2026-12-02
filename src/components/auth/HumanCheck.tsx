import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { useTheme } from '../../lib/theme';

/**
 * CLOUDFLARE TURNSTILE INSIDE A PROTECTED FORM — the account forms' human
 * check (worker/lib/turnstile.ts): sign-in, sign-up, forgot password and the
 * code request. Nothing else renders it: never checkout, never browsing.
 *
 *   const human = useRef<HumanCheckHandle>(null);
 *   <HumanCheck ref={human} siteKey={caps.turnstileSiteKey} action="signin" lang={lang} />
 *   await api.post(path, body, { headers: await humanHeaders(human) });  // then human.current?.reset()
 *
 * - Renders nothing and loads nothing without a site key (the check is off
 *   until the Worker has its secret: /api/auth/capabilities answers '').
 * - The script (`api.js?render=explicit`) is added to the page once, only by a
 *   form that renders this — never by the storefront's entry.
 * - Managed mode, `appearance: interaction-only`: most visitors never see it;
 *   the slot takes no room until Cloudflare asks for an interaction.
 * - Theme follows the site's; language the page's (Turnstile has no Sorani, so
 *   a Kurdish reader gets Arabic — the nearer script and direction).
 * - A token is spent by one siteverify: `reset()` after every answer.
 */
export interface HumanCheckHandle {
  /** The current token — waits for the widget (up to 30 s); '' when there is no check or none came. */
  token(): Promise<string>;
  /** Ask for a fresh token (the last one was spent). */
  reset(): void;
}

export const TURNSTILE_SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
export const TURNSTILE_TOKEN_HEADER = 'X-Turnstile-Token';
const TOKEN_WAIT_MS = 30_000;

/** The request header carrying the token, or none when there is no check. */
export async function humanHeaders(ref: { current: HumanCheckHandle | null }): Promise<Record<string, string> | undefined> {
  const token = ref.current ? await ref.current.token() : '';
  return token ? { [TURNSTILE_TOKEN_HEADER]: token } : undefined;
}

export const HumanCheck = forwardRef<
  HumanCheckHandle,
  { siteKey: string | null | undefined; action: 'signup' | 'signin' | 'forgot' | 'otp'; lang: string }
>(function HumanCheck({ siteKey, action, lang }, ref) {
  const slot = useRef<HTMLDivElement>(null);
  const widget = useRef<string | null>(null);
  const current = useRef('');
  const waiters = useRef<((t: string) => void)[]>([]);
  const [shown, setShown] = useState(false);
  const { theme } = useTheme();

  const settle = (t: string) => {
    current.current = t;
    if (!t) return;
    const ws = waiters.current;
    waiters.current = [];
    for (const w of ws) w(t);
  };

  useImperativeHandle(
    ref,
    () => ({
      token() {
        if (!siteKey) return Promise.resolve('');
        if (current.current) return Promise.resolve(current.current);
        return new Promise<string>((resolve) => {
          const timer = setTimeout(() => {
            waiters.current = waiters.current.filter((w) => w !== done);
            resolve('');
          }, TOKEN_WAIT_MS);
          const done = (t: string) => {
            clearTimeout(timer);
            resolve(t);
          };
          waiters.current.push(done);
        });
      },
      reset() {
        current.current = '';
        if (widget.current) window.turnstile?.reset(widget.current);
      },
    }),
    [siteKey]
  );

  useEffect(() => {
    if (!siteKey) return;
    let cancelled = false;
    loadTurnstile()
      .then((api) => {
        if (cancelled || !slot.current) return;
        widget.current =
          api.render(slot.current, {
            sitekey: siteKey,
            action,
            appearance: 'interaction-only',
            theme,
            language: lang === 'en' ? 'en' : 'ar',
            'refresh-expired': 'auto',
            callback: (t: string) => settle(t),
            'expired-callback': () => settle(''),
            'error-callback': () => settle(''),
            'before-interactive-callback': () => setShown(true),
            'after-interactive-callback': () => setShown(false),
          }) ?? null;
      })
      .catch(() => {
        // The script did not load (offline, blocked): the form still posts and the server answers HUMAN_CHECK_FAILED.
      });
    return () => {
      cancelled = true;
      const id = widget.current;
      widget.current = null;
      current.current = '';
      if (id) window.turnstile?.remove(id);
    };
  }, [siteKey, action, theme, lang]);

  if (!siteKey) return null;
  return <div ref={slot} data-human-check={action} className={shown ? 'my-3 flex justify-center' : 'pointer-events-none absolute h-0 w-0 overflow-hidden'} />;
});

type TurnstileRenderOptions = {
  sitekey: string;
  action?: string;
  appearance?: 'always' | 'execute' | 'interaction-only';
  theme?: 'light' | 'dark' | 'auto';
  language?: string;
  'refresh-expired'?: 'auto' | 'manual' | 'never';
  callback?: (token: string) => void;
  'expired-callback'?: () => void;
  'error-callback'?: () => void;
  'before-interactive-callback'?: () => void;
  'after-interactive-callback'?: () => void;
};

type TurnstileApi = {
  render(container: HTMLElement, options: TurnstileRenderOptions): string | null | undefined;
  reset(widgetId: string): void;
  remove(widgetId: string): void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let loading: Promise<TurnstileApi> | null = null;

/** The Turnstile API, its script added once per page life; a failed load may be tried again. */
function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (loading) return loading;
  loading = new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = TURNSTILE_SCRIPT_URL;
    script.async = true;
    script.onload = () => {
      if (window.turnstile) resolve(window.turnstile);
      else {
        loading = null;
        reject(new Error('turnstile: no API after load'));
      }
    };
    script.onerror = () => {
      loading = null;
      script.remove();
      reject(new Error('turnstile: script failed to load'));
    };
    document.head.appendChild(script);
  });
  return loading;
}
