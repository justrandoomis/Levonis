/**
 * The kit's small read-only pieces: Kbd, StatusPill, Avatar, Stat,
 * EmptyState, Timeline, KeyValueList. Flat, hairline, RTL by logical
 * properties, both themes by tokens (./admin.css). No Tailwind utility is
 * introduced here (the public sheet has no room): every class is `adm-*`.
 */
import React from 'react';
import { StatusChip, type Tone } from '../ui/Badge';
import { EmptyState as BaseEmpty } from '../ui/AsyncStates';

/** A key on the keyboard: `<Kbd>⌘K</Kbd>`. Always LTR. */
export function Kbd({ children }: { children: React.ReactNode }) {
  return <kbd className="adm-kbd">{children}</kbd>;
}

export type PillTone = Tone;

/**
 * A status as a word on a tint: `<StatusPill tone="warning">بانتظار الرد</StatusPill>`.
 * Tones: neutral · info · success · warning · danger · accent (accent = gold,
 * use it sparingly — gold is the main action's colour). Never truncated.
 */
export function StatusPill({ tone = 'neutral', children, dot = true, icon, className = '' }: {
  tone?: PillTone;
  children: React.ReactNode;
  dot?: boolean;
  icon?: React.ReactNode;
  className?: string;
}) {
  return (
    <StatusChip tone={tone} dot={dot} icon={icon} className={`adm-pill ${className}`}>
      {children}
    </StatusChip>
  );
}

const TINTS = ['var(--color-info)', 'var(--color-success)', 'var(--color-warning)', 'var(--color-iris)', 'var(--color-coral)', 'var(--color-aqua)'];

/** The first letters of up to two words — Arabic and Kurdish included. */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  // «الحسيني» is initialled «ح», not «ا»: the article is not the name.
  const lead = (w: string) => Array.from(w.length > 3 && w.startsWith('ال') ? w.slice(2) : w)[0] ?? '';
  const first = lead(words[0]);
  const second = words.length > 1 ? lead(words[words.length - 1]) : '';
  return (first + second).toUpperCase();
}

/** A person: their photo, or their initials on a tint chosen from the name (stable per name). */
export function Avatar({ name, src, size = 32, className = '' }: { name: string; src?: string | null; size?: number; className?: string }) {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  const style = { '--adm-av': `${size}px`, '--adm-av-tint': TINTS[hash % TINTS.length] } as React.CSSProperties;
  return (
    <span className={`adm-av ${className}`} style={style} aria-hidden="true">
      {src ? <img src={src} alt="" loading="lazy" decoding="async" /> : initialsOf(name)}
    </span>
  );
}

/**
 * A small KPI: label, value, an optional hint line (tone colours the hint).
 * With `onClick` it is a button (a KPI that filters the list below it).
 */
export function Stat({ label, value, hint, tone, onClick, pressed, className = '' }: {
  label: React.ReactNode;
  value: React.ReactNode;
  hint?: React.ReactNode;
  tone?: 'success' | 'warning' | 'danger';
  onClick?: () => void;
  /** With onClick: the filter it stands for is on. */
  pressed?: boolean;
  className?: string;
}) {
  const body = (
    <>
      <div className="adm-stat-l">{label}</div>
      <div className="adm-stat-v">{value}</div>
      {hint != null && <div className="adm-stat-h">{hint}</div>}
    </>
  );
  return onClick ? (
    <button type="button" className={`adm-stat ${className}`} data-tone={tone} onClick={onClick} aria-pressed={pressed}>
      {body}
    </button>
  ) : (
    <div className={`adm-stat ${className}`} data-tone={tone}>
      {body}
    </div>
  );
}

/** «Nothing here» for a successful, empty answer. Errors are ui/AsyncStates ErrorState, never this. */
export function EmptyState({ title, description, action, icon, className = '' }: {
  title?: string;
  description?: string;
  action?: React.ReactNode;
  icon?: React.ReactNode;
  className?: string;
}) {
  return <BaseEmpty compact title={title} description={description} action={action} icon={icon} className={`adm-empty ${className}`} />;
}

export interface TimelineEvent {
  id: string;
  /** What happened: «تمت الموافقة». */
  title: React.ReactNode;
  /** Who and when, already formatted: «سارة · 12 ديسمبر 14:05». */
  meta?: React.ReactNode;
  /** A note, a message excerpt. */
  body?: React.ReactNode;
  icon?: React.ReactNode;
  tone?: PillTone;
}

const TONE_VAR: Record<PillTone, string> = {
  neutral: 'var(--color-text-muted)',
  info: 'var(--color-info)',
  success: 'var(--color-success)',
  warning: 'var(--color-warning)',
  danger: 'var(--color-danger)',
  accent: 'var(--color-gold)',
};

/** Events, oldest or newest first as the caller orders them. */
export function Timeline({ events, label, className = '' }: { events: TimelineEvent[]; label: string; className?: string }) {
  return (
    <ol className={`adm-tl ${className}`} aria-label={label}>
      {events.map((e) => (
        <li key={e.id}>
          <span className="adm-tl-dot" style={{ '--adm-tl': TONE_VAR[e.tone ?? 'neutral'], color: TONE_VAR[e.tone ?? 'neutral'] } as React.CSSProperties} aria-hidden="true">
            {e.icon}
          </span>
          <div>
            <div className="adm-tl-t">{e.title}</div>
            {e.meta != null && <div className="adm-tl-m">{e.meta}</div>}
            {e.body != null && <div className="adm-tl-b">{e.body}</div>}
          </div>
        </li>
      ))}
    </ol>
  );
}

export interface KeyValue {
  /** Stable key; defaults to the label when that is a string. */
  id?: string;
  label: React.ReactNode;
  value: React.ReactNode;
  /** Numbers, phone numbers, codes: LTR and tabular. */
  ltr?: boolean;
}

/** Label / value pairs (a `<dl>`). `stacked` puts each label above its value (narrow panes). */
export function KeyValueList({ items, stacked = false, className = '' }: { items: KeyValue[]; stacked?: boolean; className?: string }) {
  return (
    <dl className={`adm-kv ${className}`} data-stacked={stacked || undefined}>
      {items.map((it, i) => (
        <div key={it.id ?? (typeof it.label === 'string' ? it.label : i)}>
          <dt>{it.label}</dt>
          <dd>{it.ltr ? <bdi dir="ltr" className="adm-num">{it.value}</bdi> : it.value}</dd>
        </div>
      ))}
    </dl>
  );
}
