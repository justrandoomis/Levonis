/**
 * THE OWNER'S SECURITY WATCH (security round 2026-12-02, DECISIONS row 384).
 *
 * What the site already recorded but nobody was told about: a role or a scope changed, an admin was bootstrapped, a
 * capability was granted, the AI provider's secret key was set or removed, the books were exported by someone who is
 * not the owner, a burst of refused admin/money requests or rate-limit stops or decoy probes, a wave of sign-in
 * attempts, password tries against the OWNER's own account. Each of those is a row the site writes anyway
 * (`audit_log`, `security_events`, `rate_limits`); this watch reads them on the quarter-hour jobs (worker/lib/jobs.ts)
 * and rings the owner's bell — the channel the deception layer and the cost-context alarm already use
 * (`security_alert`, owner only, no figure, no name, no address).
 *
 * COST. Nothing on a request path. Per tick: the state, MAX(audit_log.id), the new audit rows of the watched actions
 * (an id range, so only the rows written since the last tick are read), one grouped read of the last hour of
 * `security_events` (its last_at index), one range read of the sign-in buckets (the rate_limits primary key), the
 * owner's bucket (one key), the owner's id (memoised), and — only when there is something to say — one bell and the
 * cap count; then the state. About eight statements every fifteen minutes.
 *
 * WHEN IT SPEAKS. An audited change is said once (the cursor moves past it). A burst is said when it crosses its
 * threshold and then not again for SPIKE_QUIET_HOURS, so a long attack is one bell, not one every quarter hour. The
 * first run on a database only sets the cursor: history is not news. Bursts ring at most DAILY_WATCH_BELLS times a
 * Baghdad day; an AUDITED change (role, scope, investor, grant, key, bootstrap) is never capped and never skipped: the
 * cursor moves past it only once a bell has said it, so a flood of cheap bursts cannot use up the day and hide a grant.
 * EXPORTS have their own rhythm, apart from both: an export by someone other than the owner rings once per actor per
 * Baghdad day (the bell says how many), so a person re-downloading a report all day is one bell, not fifty; an
 * employee's download of his own statement (/api/finance-earnings/*) is audited but never rings.
 *
 * NEVER IN THE WAY. A missing table (a database behind a migration), a failed read: that part is skipped, the rest
 * runs, nothing throws.
 */
import type { Env } from './types';
import { baghdadDay } from './baghdadTime';
import { notify } from './notifications';
import { identifierKey, rateLimitKey } from './ratelimit';
import { ownerUserId } from './deception/blocks';
import { EXPORT_AUDIT_ACTION } from './exportAudit';

/** Not a SettingKey: operator bookkeeping, like ops:finance_checks_alert. */
export const SECURITY_WATCH_STATE_KEY = 'ops:security_watch';
export const DAILY_WATCH_BELLS = 12;
export const SPIKE_QUIET_HOURS = 6;
/** Audited rows read per tick at most; the cursor resumes after the last one read. */
export const WATCH_AUDIT_LIMIT = 200;

/** Refusals in the last hour (security_events: admin, money, cost, owner-freshness, record probing). */
export const REFUSAL_SPIKE = 30;
/** 429s on the watched buckets in the last hour. */
export const RATE_LIMIT_SPIKE = 100;
/** Decoy and scanner hits in the last hour. */
export const PROBE_SPIKE = 25;
/** Sign-in buckets (one account each) past their limit in the last two windows. */
export const LOCKED_ACCOUNTS_SPIKE = 5;
/** Sign-in attempts of all accounts in the last two windows. */
export const SIGNIN_ATTEMPTS_SPIKE = 400;
/** Password attempts on the owner's own e-mail in the last two windows. */
export const OWNER_TARGETED = 5;
/** The login buckets of routes/auth.ts: `login-id` per account (10 / 900 s). */
const LOGIN_ID_BUCKET = 'login-id';
const LOGIN_ID_LIMIT = 10;
const LOGIN_WINDOW_S = 900;

export const WATCHED_ACTIONS = [
  'admin.user_update',
  'auth.initial_admin_bootstrap',
  'admin.capability_grant.issued',
  'operations.permission_changed',
  'farm.admin_grant',
  'creative.provider.key_set',
  'creative.provider.key_deleted',
  EXPORT_AUDIT_ACTION,
] as const;

export type FindingKey =
  | 'role'
  | 'bootstrap'
  | 'grant'
  | 'secret'
  | 'export'
  | 'refusals'
  | 'rate_limited'
  | 'probes'
  | 'signin'
  | 'owner_targeted';
export type Findings = Partial<Record<FindingKey, number>>;

type T3 = { ar: string; en: string; ckb: string };
const n3 = (n: number, f: (n: string) => T3): T3 => f(n.toLocaleString('en-US'));

/** One sentence per finding, in the three languages. Counts only: no name, no amount, no address. */
export const FINDING_WORDS: Record<FindingKey, (n: number) => T3> = {
  role: (n) =>
    n3(n, (x) => ({
      ar: `تغيّر دور أو صلاحيات حساب (${x})`,
      en: `Account role or permission changed (${x})`,
      ckb: `ڕۆڵ یان دەسەڵاتی هەژمارێک گۆڕا (${x})`,
    })),
  bootstrap: (n) =>
    n3(n, (x) => ({
      ar: `صار حساب مديرًا بالتهيئة الأولى (${x})`,
      en: `An account became admin through the first-admin setup (${x})`,
      ckb: `هەژمارێک بە ڕێکخستنی یەکەم بوو بە بەڕێوەبەر (${x})`,
    })),
  grant: (n) =>
    n3(n, (x) => ({
      ar: `مُنحت صلاحية تشغيل أو تغيّرت (${x})`,
      en: `A capability was granted or changed (${x})`,
      ckb: `دەسەڵاتێکی کارپێکردن درا یان گۆڕا (${x})`,
    })),
  secret: (n) =>
    n3(n, (x) => ({
      ar: `تغيّر المفتاح السري لمزوّد الذكاء الاصطناعي (${x})`,
      en: `The AI provider's secret key changed (${x})`,
      ckb: `کلیلی نهێنیی دابینکەری زیرەکیی دەستکرد گۆڕا (${x})`,
    })),
  export: (n) =>
    n3(n, (x) => ({
      ar: `صُدّرت بيانات الإدارة من حساب غير حسابك (${x})`,
      en: `Admin data was exported by an account other than yours (${x})`,
      ckb: `داتای بەڕێوەبردن لە هەژمارێکی جگە لە هی تۆ هەناردە کرا (${x})`,
    })),
  refusals: (n) =>
    n3(n, (x) => ({
      ar: `طلبات إدارية أو مالية مرفوضة في الساعة الأخيرة: ${x}`,
      en: `Refused admin or money requests in the last hour: ${x}`,
      ckb: `داواکاریی بەڕێوەبردن یان پارەی ڕەتکراوە لە کاتژمێری ڕابردوودا: ${x}`,
    })),
  rate_limited: (n) =>
    n3(n, (x) => ({
      ar: `طلبات أوقفها حدّ السرعة في الساعة الأخيرة: ${x}`,
      en: `Requests stopped by rate limits in the last hour: ${x}`,
      ckb: `داواکاری کە سنووری خێرایی لە کاتژمێری ڕابردوودا ڕایگرتن: ${x}`,
    })),
  probes: (n) =>
    n3(n, (x) => ({
      ar: `محاولات استكشاف للموقع في الساعة الأخيرة: ${x}`,
      en: `Probing attempts against the site in the last hour: ${x}`,
      ckb: `هەوڵی پشکنینی ماڵپەڕ لە کاتژمێری ڕابردوودا: ${x}`,
    })),
  signin: (n) =>
    n3(n, (x) => ({
      ar: `محاولات دخول كثيرة: حسابات أُوقف دخولها مؤقتًا خلال آخر 30 دقيقة: ${x}`,
      en: `Many sign-in attempts: accounts temporarily locked in the last 30 minutes: ${x}`,
      ckb: `هەوڵی چوونەژوورەوەی زۆر: هەژماری بۆ ماوەیەک داخراو لە ٣٠ خولەکی ڕابردوودا: ${x}`,
    })),
  owner_targeted: (n) =>
    n3(n, (x) => ({
      ar: `محاولات دخول بكلمة مرور على حسابك أنت خلال آخر 30 دقيقة: ${x}`,
      en: `Password sign-in attempts on your own account in the last 30 minutes: ${x}`,
      ckb: `هەوڵی چوونەژوورەوە بە وشەی نهێنی بۆ هەژمارەکەی خۆت لە ٣٠ خولەکی ڕابردوودا: ${x}`,
    })),
};

export const WATCH_TITLE: T3 = { ar: 'تنبيه أمني', en: 'Security alert', ckb: 'ئاگاداریی ئاسایش' };
const WATCH_TAIL: T3 = {
  ar: 'التفاصيل في «الأمان» وسجل العمليات.',
  en: 'Details in «Security» and the audit log.',
  ckb: 'وردەکارییەکان لە «ئاسایش» و تۆماری کردارەکاندا.',
};

export interface SecurityWatchState {
  /** The last audit_log id read. */
  cursor: number;
  /** Per burst kind, the epoch ms of the last bell that named it. */
  spikes: Partial<Record<FindingKey, number>>;
  /** The Baghdad day and the actors whose exports already rang that day. */
  exports?: { day: string; actors: string[] };
}

export interface SecurityWatchReport {
  baseline: boolean;
  findings: Findings;
  rang: boolean;
  skipped: string[];
}

function parseState(value: string | undefined | null): SecurityWatchState | null {
  if (!value) return null;
  try {
    const s = JSON.parse(value) as Partial<SecurityWatchState>;
    const cursor = Number(s.cursor);
    if (!Number.isFinite(cursor) || cursor < 0) return null;
    const spikes: SecurityWatchState['spikes'] = {};
    for (const [k, v] of Object.entries(s.spikes ?? {})) if (Number.isFinite(Number(v))) spikes[k as FindingKey] = Number(v);
    const ex = s.exports;
    const exports =
      ex && typeof ex.day === 'string' && Array.isArray(ex.actors) ? { day: ex.day, actors: ex.actors.map(String).slice(0, 200) } : undefined;
    return { cursor, spikes, exports };
  } catch {
    return null;
  }
}

/** Does this `admin.user_update` row change who can do what (role, scope, investor)? */
export function isPrivilegeChange(detail: string): boolean {
  try {
    const d = JSON.parse(detail || '{}') as { fields?: unknown; role?: unknown; admin_scope?: unknown; is_investor?: unknown };
    const fields = Array.isArray(d.fields) ? d.fields.map(String) : [];
    return (
      fields.some((f) => f === 'role' || f === 'admin_scope' || f === 'is_investor') ||
      d.role !== undefined ||
      d.admin_scope !== undefined ||
      d.is_investor !== undefined
    );
  } catch {
    return true; // an unreadable row on a privilege route is worth a look
  }
}

/** Classify the audited rows read this tick. Pure. */
/** The export routes of an employee's OWN data (his commission statement): audited, never rung. */
export const OWN_DATA_EXPORT_PREFIX = '/api/finance-earnings/';

/**
 * Classify the audited rows read this tick. Pure. Exports are counted per actor into `exportsBy` (the owner's own and
 * an employee's own-data downloads left out); the caller turns them into at most one bell per actor a day.
 */
export function classifyAuditRows(
  rows: Array<{ actor_id: string | null; action: string; target?: string; detail: string }>,
  ownerId: string | null,
  exportsBy: Map<string, number> = new Map()
): Findings {
  const out: Findings = {};
  const add = (k: FindingKey) => (out[k] = (out[k] ?? 0) + 1);
  for (const r of rows) {
    switch (r.action) {
      case 'admin.user_update':
        if (isPrivilegeChange(r.detail)) add('role');
        break;
      case 'auth.initial_admin_bootstrap':
        add('bootstrap');
        break;
      case 'admin.capability_grant.issued':
      case 'operations.permission_changed':
      case 'farm.admin_grant':
        add('grant');
        break;
      case 'creative.provider.key_set':
      case 'creative.provider.key_deleted':
        add('secret');
        break;
      case EXPORT_AUDIT_ACTION: {
        if (ownerId && r.actor_id === ownerId) break;
        if (String(r.target ?? '').startsWith(OWN_DATA_EXPORT_PREFIX)) break;
        const who = r.actor_id ?? '';
        exportsBy.set(who, (exportsBy.get(who) ?? 0) + 1);
        break;
      }
    }
  }
  return out;
}

/** The bursts in the last hour of security_events, by threshold. Pure. */
export function classifyEventCounts(byKind: Array<{ kind: string; n: number }>): Findings {
  const sum = (kinds: string[]) => byKind.filter((r) => kinds.includes(r.kind)).reduce((a, r) => a + Number(r.n || 0), 0);
  const out: Findings = {};
  const refusals = sum(['admin_denied', 'money_denied', 'cost_denied', 'owner_denied', 'idor_suspected']);
  if (refusals >= REFUSAL_SPIKE) out.refusals = refusals;
  const limited = sum(['rate_limited']);
  if (limited >= RATE_LIMIT_SPIKE) out.rate_limited = limited;
  const probes = sum(['enumeration_suspected']);
  if (probes >= PROBE_SPIKE) out.probes = probes;
  return out;
}

export function watchMessage(findings: Findings): { title: T3; body: T3 } {
  const keys = (Object.keys(FINDING_WORDS) as FindingKey[]).filter((k) => (findings[k] ?? 0) > 0);
  const lines = keys.map((k) => FINDING_WORDS[k](findings[k]!));
  const join = (lang: keyof T3, sep: string) => [...lines.map((l) => l[lang]), WATCH_TAIL[lang]].join(sep);
  return { title: WATCH_TITLE, body: { ar: join('ar', '؛ '), en: join('en', '; '), ckb: join('ckb', '؛ ') } };
}

const BURSTS: readonly FindingKey[] = ['refusals', 'rate_limited', 'probes', 'signin', 'owner_targeted'];
const AUDITED: readonly FindingKey[] = ['role', 'bootstrap', 'grant', 'secret', 'export'];

export async function securityWatch(env: Env, now = new Date()): Promise<SecurityWatchReport> {
  const db = env.DB;
  const nowMs = now.getTime();
  const skipped: string[] = [];
  const report: SecurityWatchReport = { baseline: false, findings: {}, rang: false, skipped };
  const attempt = async <T>(name: string, work: () => Promise<T>): Promise<T | null> => {
    try {
      return await work();
    } catch {
      skipped.push(name);
      return null;
    }
  };

  const stored = await attempt('state', async () =>
    parseState((await db.prepare('SELECT value FROM admin_settings WHERE key = ?').bind(SECURITY_WATCH_STATE_KEY).first<{ value: string }>())?.value)
  );
  if (skipped.includes('state')) return report; // no admin_settings: nothing can be remembered, so nothing is said
  const state: SecurityWatchState = stored ?? { cursor: 0, spikes: {} };
  const startCursor = state.cursor;
  const today = baghdadDay(nowMs);
  if (state.exports?.day !== today) state.exports = { day: today, actors: [] };
  const exportsBy = new Map<string, number>();
  const findings: Findings = {};
  const ownerId = await attempt('owner', () => ownerUserId(env, db));

  // 1. The audited changes since the last tick.
  const max = await attempt('audit_max', async () => Number((await db.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM audit_log').first<{ m: number }>())?.m ?? 0));
  if (max !== null) {
    if (!stored) {
      report.baseline = true; // the first run: history is not news
      state.cursor = max;
    } else if (max > state.cursor) {
      const placeholders = WATCHED_ACTIONS.map((_, i) => `?${i + 3}`).join(', ');
      const rows = await attempt('audit_rows', async () =>
        (
          await db
            .prepare(
              `SELECT id, actor_id, action, target, detail FROM audit_log
                WHERE id > ?1 AND id <= ?2 AND action IN (${placeholders})
                ORDER BY id LIMIT ${WATCH_AUDIT_LIMIT}`
            )
            .bind(state.cursor, max, ...WATCHED_ACTIONS)
            .all<{ id: number; actor_id: string | null; action: string; target: string; detail: string }>()
        ).results ?? []
      );
      if (rows) {
        Object.assign(findings, classifyAuditRows(rows, ownerId ?? null, exportsBy));
        // A full page resumes after its last row; otherwise everything up to MAX was seen.
        state.cursor = rows.length >= WATCH_AUDIT_LIMIT ? Number(rows[rows.length - 1]!.id) : max;
      }
    }
  }

  // Exports: once per actor per Baghdad day; the bell says how many this tick brought.
  const exportActors = [...exportsBy.keys()].filter((a) => !state.exports!.actors.includes(a));
  const exportCount = exportActors.reduce((n, a) => n + (exportsBy.get(a) ?? 0), 0);
  if (exportCount > 0) findings.export = exportCount;

  // 2. The last hour of the security log.
  const since = new Date(nowMs - 3600_000).toISOString();
  const byKind = await attempt('security_events', async () =>
    (await db.prepare('SELECT kind, SUM(count) AS n FROM security_events WHERE last_at >= ? GROUP BY kind').bind(since).all<{ kind: string; n: number }>())
      .results ?? []
  );
  if (byKind) Object.assign(findings, classifyEventCounts(byKind));

  // 3. Sign-in waves: the per-account login buckets of the current and the previous window.
  const nowS = Math.floor(nowMs / 1000);
  const fromWindow = nowS - (nowS % LOGIN_WINDOW_S) - LOGIN_WINDOW_S;
  const prefix = `${LOGIN_ID_BUCKET}:k:`;
  const signin = await attempt('signin', () =>
    db
      .prepare(
        `SELECT COUNT(*) AS buckets, COALESCE(SUM(count), 0) AS tries, COALESCE(SUM(CASE WHEN count > ?3 THEN 1 ELSE 0 END), 0) AS locked
           FROM rate_limits WHERE key >= ?1 AND key < ?2 AND window_start >= ?4`
      )
      .bind(prefix, `${LOGIN_ID_BUCKET}:k;`, LOGIN_ID_LIMIT, fromWindow)
      .first<{ buckets: number; tries: number; locked: number }>()
  );
  if (signin) {
    const locked = Number(signin.locked || 0);
    const tries = Number(signin.tries || 0);
    if (locked >= LOCKED_ACCOUNTS_SPIKE || tries >= SIGNIN_ATTEMPTS_SPIKE) findings.signin = Math.max(locked, 1);
  }
  const ownerEmail = String(env.INITIAL_ADMIN_EMAIL ?? '').trim();
  if (ownerEmail) {
    const ownerTries = await attempt('owner_signin', async () => {
      const key = rateLimitKey(LOGIN_ID_BUCKET, null, '', await identifierKey(ownerEmail));
      const row = await db.prepare('SELECT count FROM rate_limits WHERE key = ? AND window_start >= ?').bind(key, fromWindow).first<{ count: number }>();
      return Number(row?.count ?? 0);
    });
    if (ownerTries !== null && ownerTries >= OWNER_TARGETED) findings.owner_targeted = ownerTries;
  }

  // 4. A burst said within the quiet hours is not said again.
  for (const k of BURSTS) {
    if (findings[k] === undefined) continue;
    const last = state.spikes[k];
    if (last !== undefined && nowMs - last < SPIKE_QUIET_HOURS * 3600_000) delete findings[k];
  }
  report.findings = findings;

  // 5. The owner's bell.
  if (Object.keys(findings).length && ownerId) {
    const day = baghdadDay(nowMs);
    const rang = await attempt('bell', async () => {
      const today = await db
        .prepare("SELECT COUNT(*) AS n FROM user_notifications WHERE user_id = ? AND kind = 'security_alert' AND event_key LIKE ?")
        .bind(ownerId, `security_watch:${day}:%`)
        .first<{ n: number }>();
      // The daily cap is for bursts only: an audited change is always said.
      if (Number(today?.n ?? 0) >= DAILY_WATCH_BELLS) for (const k of BURSTS) delete findings[k];
      if (!Object.keys(findings).length) return false;
      const { title, body } = watchMessage(findings);
      const id = await notify(db, {
        userId: ownerId,
        kind: 'security_alert',
        title_ar: title.ar,
        title_en: title.en,
        body_ar: body.ar,
        body_en: body.en,
        link: '/admin?tab=security',
        meta: { title_ckb: title.ckb, body_ckb: body.ckb, reason: 'security_watch', findings: Object.keys(findings) },
        eventKey: `security_watch:${day}:${nowMs}`,
      });
      return id !== null;
    });
    report.rang = rang === true;
    if (report.rang) for (const k of BURSTS) if (findings[k] !== undefined) state.spikes[k] = nowMs;
    if (report.rang && findings.export !== undefined) state.exports!.actors.push(...exportActors);
  }

  // 6. Remember where this tick stopped. An audited change that found an owner to tell but no bell (the write failed)
  // keeps the cursor where it was, so the next tick says it; with no owner row there is nobody to tell, and it moves.
  const auditedUnsaid = AUDITED.some((k) => findings[k] !== undefined) && !!ownerId && !report.rang;
  if (auditedUnsaid) state.cursor = startCursor;
  await attempt('state_write', () =>
    db
      .prepare('INSERT INTO admin_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .bind(SECURITY_WATCH_STATE_KEY, JSON.stringify(state))
      .run()
  );
  return report;
}
