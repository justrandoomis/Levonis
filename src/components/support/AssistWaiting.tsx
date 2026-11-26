/**
 * The support chat's waiting bubble and its reply reveal (owner, 2026-11-26:
 * «need animation when he think or write or waiting for answer, not just
 * silent»). Imported only by the lazily loaded Support page, so nothing here
 * reaches the storefront's first paint.
 *
 * NO STYLESHEET: the site's CSS is at its gzip gate (tests/bundleBudget.test.ts
 * «the stylesheets stay under their budget»), so the dots bounce and the
 * bubbles fade with the Web Animations API, the way the busy scrim does, and
 * everything else is utility classes the build already carries.
 */
import React, { useEffect, useRef, useState } from 'react';
import { nextPhaseIn, revealedChars, waitPhase, type WaitPhase } from '../../lib/assistWait';

export function prefersReducedMotion(): boolean {
  try {
    return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/** A short fade-and-rise on mount; nothing under reduced motion or without the API. */
export function useFadeIn<T extends HTMLElement>(on = true) {
  const ref = useRef<T | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!on || !el || typeof el.animate !== 'function' || prefersReducedMotion()) return;
    const a = el.animate([{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: 'ease-out' });
    return () => a.cancel();
  }, [on]);
  return ref;
}

/** A div that fades in once when `fade` is set (a reply that just arrived). */
export function FadeBox({ fade, className, children }: { fade: boolean; className?: string; children: React.ReactNode }) {
  const ref = useFadeIn<HTMLDivElement>(fade);
  return (
    <div ref={ref} className={className}>
      {children}
    </div>
  );
}

const DOT_FRAMES: Keyframe[] = [
  { transform: 'translateY(0)', opacity: 0.45 },
  { transform: 'translateY(-4px)', opacity: 1, offset: 0.35 },
  { transform: 'translateY(0)', opacity: 0.45, offset: 0.7 },
  { transform: 'translateY(0)', opacity: 0.45 },
];

function Dots({ label }: { label: string }) {
  const box = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el || prefersReducedMotion()) return;
    const runs = Array.from(el.children).flatMap((dot, i) =>
      typeof (dot as HTMLElement).animate === 'function'
        ? [(dot as HTMLElement).animate(DOT_FRAMES, { duration: 1100, delay: i * 150, iterations: Infinity, easing: 'ease-in-out' })]
        : []
    );
    return () => runs.forEach((a) => a.cancel());
  }, []);
  return (
    <span ref={box} className="inline-flex h-4 items-center gap-1" role="img" aria-label={label} data-assist-dots>
      <span className="h-1.5 w-1.5 rounded-full bg-current opacity-60" />
      <span className="h-1.5 w-1.5 rounded-full bg-current opacity-60" />
      <span className="h-1.5 w-1.5 rounded-full bg-current opacity-60" />
    </span>
  );
}

/**
 * An assistant bubble with three bouncing dots and the phase line. It is a
 * polite status region: a screen reader hears each phase once, not the dots.
 */
export function AssistWaiting({
  lookup,
  words,
  label,
}: {
  lookup: boolean;
  words: Record<WaitPhase, string>;
  /** What the dots are, for a screen reader («المساعد يكتب ردًا»). */
  label: string;
}) {
  const [started] = useState(() => Date.now());
  const [phase, setPhase] = useState<WaitPhase>(() => waitPhase(0, lookup));
  const bubble = useFadeIn<HTMLDivElement>();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      const elapsed = Date.now() - started;
      setPhase(waitPhase(elapsed, lookup));
      const next = nextPhaseIn(elapsed, lookup);
      if (next !== null) timer = setTimeout(tick, next + 20);
    };
    tick();
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [started, lookup]);
  return (
    <div className="flex justify-start" data-assist-waiting={phase}>
      <div ref={bubble} className="inline-flex items-center gap-2.5 rounded-xl bg-surface px-3.5 py-2.5 text-text-muted" role="status" aria-live="polite">
        <Dots label={label} />
        <PhaseLine text={words[phase]} />
      </div>
    </div>
  );
}

function PhaseLine({ text }: { text: string }) {
  const ref = useFadeIn<HTMLSpanElement>();
  return (
    <span key={text} ref={ref} className="text-xs">
      {text}
    </span>
  );
}

/** Never cut a surrogate pair (an emoji such as 🌹) in two. */
function cut(text: string, n: number): string {
  const code = text.charCodeAt(n - 1);
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? n + 1 : n);
}

/**
 * A fresh reply typed out quickly (at most REVEAL_MAX_MS), then left alone.
 * Reduced motion: the whole text at once. A screen reader reads the whole
 * text once (the hidden copy); the growing copy is hidden from it, and the
 * structure stays the same after the typing ends so nothing is read twice.
 */
export function RevealText({ text }: { text: string }) {
  const [shown, setShown] = useState(() => (prefersReducedMotion() ? text.length : 0));
  useEffect(() => {
    if (shown >= text.length) return;
    const start = performance.now() - 16;
    let frame = 0;
    const step = () => {
      const n = revealedChars(text.length, performance.now() - start);
      setShown(n);
      if (n < text.length) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
    // Started once per reply: `shown` only grows inside this effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);
  return (
    <>
      <span aria-hidden="true">{shown >= text.length ? text : cut(text, shown)}</span>
      <span className="sr-only">{text}</span>
    </>
  );
}
