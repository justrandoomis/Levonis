/**
 * Structured JSON logs (`01-TARGET.md` §11.1). One line per event; `info` is
 * head-sampled per isolate (Workers Logs bills per event), `error` and money/
 * audit outcomes are never sampled. Use static event names and structured fields.
 * Key filtering and common free-text markers are a backstop. Avoid passing
 * raw request data, upstream payloads or customer prose to the logger.
 */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogFields {
  [key: string]: unknown;
}

export interface LoggerOptions {
  svc: string;
  ver?: string;
  env?: string;
  /** 0..1 — share of `info`/`debug` lines emitted; `warn`/`error`/`money` are always emitted */
  sampleRate?: number;
  sink?: (line: string) => void;
  now?: () => string;
  random?: () => number;
  /** static fields on every line: cid, rid, hop, principal … */
  base?: LogFields;
}

// Cover prefixed fields (customerEmail, refresh_token, X-Api-Key) while
// retaining counts and status metadata such as token_count and bodyBytes.
export const REDACTED_KEYS = /(?:authorization|cookies?|tokens?|secret|password(?:[_-]?hash)?|(?:api|private|access|signing)[_-]?key|x-levonis-principal|session(?:[_-]?id)?|otp(?:[_-]?code)?|nonce|receipt|e[_-]?mail(?:[_-]?address)?|phone(?:[_-]?number)?|body|signature|^sid|^csrf|^ip|^cf-connecting-ip|^x-forwarded-for)$/i;
const REDACTED = '[redacted]';

function redactText(value: string): string {
  // Omit the whole field instead of retaining part of a credential or contact.
  if (/\b(?:basic|bearer)\s+\S+|\b(?:authorization|cookie|set-cookie)\s*[:=]|[^\s@]@[^\s@]|\b(?:964|0)[ .-]?7(?:[ .-]?\d){9}\b/i.test(value)) return REDACTED;
  if (/(?:token|secret|password|api[_-]?key|session|otp|signature)["']?\s*[:=]\s*\S/i.test(value)) return REDACTED;
  return value.length > 2000 ? value.slice(0, 2000) + '…' : value;
}

export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[depth]';
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value && typeof value === 'object') {
    if (value instanceof Error) return { name: redactText(value.name), message: redactText(value.message) };
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = REDACTED_KEYS.test(k) ? REDACTED : redact(v, depth + 1);
    return out;
  }
  return typeof value === 'string' ? redactText(value) : value;
}

export interface Logger {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
  /** Money and audit outcomes: level info, never sampled. */
  money(msg: string, fields?: LogFields): void;
  child(fields: LogFields): Logger;
}

export function createLogger(opts: LoggerOptions): Logger {
  const sink = opts.sink ?? ((line: string) => console.log(line));
  const now = opts.now ?? (() => new Date().toISOString());
  const random = opts.random ?? Math.random;
  const rate = opts.sampleRate ?? 1;

  const make = (base: LogFields): Logger => {
    const emit = (level: LogLevel, msg: string, fields: LogFields | undefined, sampled: boolean) => {
      if (sampled && rate < 1 && random() >= rate) return;
      const safeFields = redact({ ...base, ...fields }) as LogFields;
      const line = { ts: now(), level, svc: opts.svc, ver: opts.ver ?? 'dev', env: opts.env ?? 'local', ...safeFields, msg: redactText(msg) };
      sink(JSON.stringify(line));
    };
    return {
      debug: (m, f) => emit('debug', m, f, true),
      info: (m, f) => emit('info', m, f, true),
      warn: (m, f) => emit('warn', m, f, false),
      error: (m, f) => emit('error', m, f, false),
      money: (m, f) => emit('info', m, { ...f, money: true }, false),
      child: (fields) => make({ ...base, ...fields }),
    };
  };
  return make(opts.base ?? {});
}

/** The `PumpReport` line the bus logs after every run (unsampled). */
export interface PumpReport {
  selected: number;
  delivered: number;
  retried: number;
  dead: number;
  budget_hit: boolean;
  statements: number;
  rpc_calls: number;
}
