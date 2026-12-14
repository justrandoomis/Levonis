/**
 * TOOLBAR — the row above a list: a search field (debounced), filter chips,
 * status tabs with counts, a sort select. On a phone each control takes its
 * own line and the status tabs scroll sideways rather than wrapping into a
 * wall of pills.
 *
 *   <Toolbar>
 *     <StatusTabs label="الحالة" value={status} onChange={setStatus}
 *       options={[{ id: 'open', label: 'مفتوحة', count: 12 }, …]} />
 *     <SearchInput value={q} onChange={setQ} placeholder="ابحث بالاسم أو الهاتف" />
 *     <SortSelect label="ترتيب" value={sort} onChange={setSort} options={[…]} />
 *   </Toolbar>
 */
import React, { useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { useLanguage } from '../../LanguageContext';
import { K, say } from './strings';

export function Toolbar({ children, label, className = '' }: { children: React.ReactNode; label?: string; className?: string }) {
  return (
    <div className={`adm-tb ${className}`} role={label ? 'group' : undefined} aria-label={label}>
      {children}
    </div>
  );
}

/** The value `ms` after it last changed — for a search that asks the server. */
export function useDebouncedValue<T>(value: T, ms = 300): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return settled;
}

export interface SearchInputProps {
  /** The committed query (after the debounce). */
  value: string;
  /** Called `debounceMs` after typing stops, at once on clear / Enter. */
  onChange: (query: string) => void;
  placeholder?: string;
  /** Accessible name (defaults to the placeholder, then «بحث»). */
  label?: string;
  debounceMs?: number;
  autoFocus?: boolean;
  inputRef?: React.Ref<HTMLInputElement>;
  className?: string;
}

/**
 * A search field: types freely, reports after a pause. Escape clears it (and
 * is then consumed, so a sheet around it stays open); a second Escape on an
 * empty field reaches the sheet.
 */
export function SearchInput({ value, onChange, placeholder, label, debounceMs = 300, autoFocus, inputRef, className = '' }: SearchInputProps) {
  const { loc } = useLanguage();
  const [text, setText] = useState(value);
  const committed = useRef(value);
  const report = useRef(onChange);
  useEffect(() => {
    report.current = onChange;
  });
  // The parent reset the query (a «clear filters» elsewhere): follow it.
  useEffect(() => {
    if (value !== committed.current) {
      committed.current = value;
      setText(value);
    }
  }, [value]);
  useEffect(() => {
    if (text === committed.current) return;
    const t = setTimeout(() => {
      committed.current = text;
      report.current(text);
    }, debounceMs);
    return () => clearTimeout(t);
  }, [text, debounceMs]);
  const commit = (next: string) => {
    committed.current = next;
    setText(next);
    onChange(next);
  };
  const name = label ?? placeholder ?? say(loc, K.search);
  return (
    <div className={`adm-search adm-tb-grow ${className}`} role="search">
      <Search aria-hidden="true" />
      <input
        ref={inputRef}
        type="search"
        value={text}
        placeholder={placeholder ?? say(loc, K.search)}
        aria-label={name}
        autoFocus={autoFocus}
        enterKeyHint="search"
        onChange={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') commit(text);
          if (e.key === 'Escape' && text) {
            e.preventDefault();
            e.stopPropagation();
            commit('');
          }
        }}
      />
      {text && (
        <button type="button" className="adm-icon-btn adm-search-clear" aria-label={say(loc, K.clear)} title={say(loc, K.clear)} onClick={() => commit('')}>
          <X aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export interface FilterOption {
  id: string;
  label: React.ReactNode;
  /** Shown after the label, LTR and tabular. */
  count?: number;
}

function Count({ n }: { n?: number }) {
  return n == null ? null : (
    <span className="adm-n" dir="ltr">
      {n > 999 ? '999+' : n}
    </span>
  );
}

/**
 * Status tabs: ONE of several («الكل / مفتوحة / مغلقة») with counts. They
 * filter the list below; they do not switch panels, so they are pressed
 * buttons, not ARIA tabs.
 */
export function StatusTabs({ options, value, onChange, label, className = '' }: {
  options: FilterOption[];
  value: string;
  onChange: (id: string) => void;
  label: string;
  className?: string;
}) {
  return (
    <div className={`adm-tabs ${className}`} role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" aria-pressed={value === o.id} data-status={o.id} onClick={() => onChange(o.id)}>
          {o.label}
          <Count n={o.count} />
        </button>
      ))}
    </div>
  );
}

/**
 * Filter chips: any number on (`multiple`), or one at a time with a second
 * press turning it off again (value '' = none).
 */
export function FilterChips({ options, value, onChange, label, multiple = false, className = '' }: {
  options: FilterOption[];
  value: string | readonly string[];
  onChange: (next: string | string[]) => void;
  label: string;
  multiple?: boolean;
  className?: string;
}) {
  const on = (id: string) => (Array.isArray(value) ? value.includes(id) : value === id);
  const toggle = (id: string) => {
    if (multiple) {
      const list = Array.isArray(value) ? [...value] : value ? [value as string] : [];
      onChange(on(id) ? list.filter((x) => x !== id) : [...list, id]);
    } else {
      onChange(on(id) ? '' : id);
    }
  };
  return (
    <div className={`adm-chips ${className}`} role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" className="adm-chip" aria-pressed={on(o.id)} data-filter={o.id} onClick={() => toggle(o.id)}>
          {o.label}
          <Count n={o.count} />
        </button>
      ))}
    </div>
  );
}

/** A native select for the sort order — the platform's own picker on a phone. */
export function SortSelect({ options, value, onChange, label, className = '' }: {
  options: Array<{ id: string; label: string }>;
  value: string;
  onChange: (id: string) => void;
  /** Accessible name («ترتيب حسب» by default). */
  label?: string;
  className?: string;
}) {
  const { loc } = useLanguage();
  return (
    <select className={`adm-sort ${className}`} aria-label={label ?? say(loc, K.sortBy)} value={value} onChange={(e) => onChange(e.currentTarget.value)}>
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.label}
        </option>
      ))}
    </select>
  );
}
