/**
 * THE CUSTOMER BESIDE THE THREAD (admin redesign, 2026-12-14).
 *
 * Who is writing, before answering them: their name and phone (to call), the
 * membership they hold, their latest shop orders — each id opens that order in
 * «الطلبات» — their other tickets, an active restriction, and, for a role that
 * may see money, their wallet. Three reads, all existing staff routes, made
 * only for the thread that is OPEN (never for a row passed over):
 *
 *   GET /api/admin/users/:id/detail          identity, membership, activity, money when allowed
 *   GET /api/support/admin/members/:id       the membership as the shop computes it (tier_status)
 *   GET /api/support/admin/customers/:id/recent   latest shop orders (no money), other tickets
 *
 * The desk passes what belongs to its own thread (`children`: the ticket's
 * details and «من المساعد», or the order thread's) and it is drawn first;
 * `after` (the staff notes) is drawn last, so the contact and orders stay in view.
 */
import { useEffect, useState } from 'react';
import type React from 'react';
import { useLanguage } from '../../LanguageContext';
import { api } from '../../lib/api';
import { statusLabel } from '../orders/format';
import { Avatar, KeyValueList, Section, StatusPill, type KeyValue } from '../adminKit';
import { consoleStrings } from './strings';
import { STRINGS, type S } from '../adminMemberships/strings';
import { useSupportNav } from './supportNav';

interface Detail {
  can_view_financials?: boolean;
  member?: {
    identity?: { name?: string | null; username?: string | null; email?: string | null; phone_e164?: string | null; locale?: string | null; created_at?: string | null };
    activity?: { orders_total?: number; orders_open?: number };
    active_restrictions?: number;
  };
  financial?: { wallet_iqd?: number; wallet_points?: number };
}
interface Members {
  member?: { tier_status?: { tier?: string; active?: boolean; expires_at?: string | null; paused?: unknown } };
}
interface Recent {
  orders: Array<{ id: string; status: string; created_at: string }>;
  tickets: Array<{ id: string; subject: string; state: string; created_at: string }>;
  orders_total: number;
  tickets_total: number;
}
interface Loaded {
  detail: Detail | null;
  members: Members | null;
  recent: Recent | null;
}

/** One answer per customer for a minute: Alt+↓ through a queue and back does not ask again. */
const cache = new Map<string, { at: number; data: Loaded }>();
const FRESH_MS = 60_000;

async function loadContext(userId: string): Promise<Loaded> {
  const hit = cache.get(userId);
  if (hit && Date.now() - hit.at < FRESH_MS) return hit.data;
  const id = encodeURIComponent(userId);
  const quiet = { mascot: 'silent' as const };
  const [detail, members, recent] = await Promise.allSettled([
    api.get<Detail>(`/api/admin/users/${id}/detail`, quiet),
    api.get<Members>(`/api/support/admin/members/${id}`, quiet),
    api.get<Recent>(`/api/support/admin/customers/${id}/recent`, quiet),
  ]);
  const data: Loaded = {
    detail: detail.status === 'fulfilled' ? detail.value : null,
    members: members.status === 'fulfilled' ? members.value : null,
    recent: recent.status === 'fulfilled' ? recent.value : null,
  };
  if (data.detail || data.recent) cache.set(userId, { at: Date.now(), data });
  return data;
}

const TIERS: Record<string, string> = { plus: 'LEVO PLUS', prime: 'LEVO PREMIUM', premium: 'LEVO PREMIUM', pro: 'LEVO PRO' };
const LOCALES: Record<string, Record<string, string>> = {
  ar: { ar: 'العربية', en: 'الإنجليزية', ckb: 'الكردية' },
  en: { ar: 'Arabic', en: 'English', ckb: 'Kurdish' },
  ckb: { ar: 'عەرەبی', en: 'ئینگلیزی', ckb: 'کوردی' },
};

export function dayOf(iso: string | null | undefined, lang: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  try {
    return d.toLocaleDateString(lang === 'en' ? 'en-GB' : lang === 'ckb' ? 'ckb-IQ' : 'ar-IQ', { year: 'numeric', month: 'short', day: 'numeric' });
  } catch {
    return iso.slice(0, 10);
  }
}

export function ticketStateWord(s: S, state: string): string {
  if (state === 'open') return s.stateOpen;
  if (state === 'waiting_customer') return s.stateWaitingCustomer;
  if (state === 'waiting_staff') return s.stateWaitingStaff;
  return s.stateResolved;
}
export const ticketTone = (state: string) =>
  state === 'resolved' ? ('success' as const) : state === 'waiting_customer' ? ('neutral' as const) : state === 'waiting_staff' ? ('warning' as const) : ('info' as const);

export default function CustomerContext({
  userId,
  name,
  children,
  after,
  currentTicketId,
}: {
  userId: string;
  /** The name the row already showed, until the detail arrives. */
  name: string;
  children?: React.ReactNode;
  /** Drawn under everything else: the staff notes (row 403). */
  after?: React.ReactNode;
  currentTicketId?: string;
}) {
  const { lang } = useLanguage();
  const cs = consoleStrings(lang);
  const s: S = STRINGS[lang as keyof typeof STRINGS] ?? STRINGS.ar;
  const nav = useSupportNav();
  const [data, setData] = useState<Loaded | null>(() => cache.get(userId)?.data ?? null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    setFailed(false);
    void loadContext(userId).then((d) => {
      if (!live) return;
      setData(d);
      setFailed(!d.detail && !d.recent);
    });
    return () => {
      live = false;
    };
  }, [userId]);

  const id = data?.detail?.member?.identity;
  const tier = data?.members?.member?.tier_status;
  const recent = data?.recent;
  const shownName = id?.name || id?.username || id?.email || name;

  const contact: KeyValue[] = [];
  if (id?.phone_e164)
    contact.push({
      label: cs.ctxPhone,
      value: (
        <a href={`tel:${id.phone_e164}`} className="adm-sup-link">
          <bdi dir="ltr">{id.phone_e164}</bdi>
        </a>
      ),
    });
  if (id?.email) contact.push({ label: cs.ctxEmail, value: id.email, ltr: true });
  if (id?.created_at) contact.push({ label: cs.ctxSince, value: dayOf(id.created_at, lang) });
  if (id?.locale && LOCALES[lang === 'en' || lang === 'ckb' ? lang : 'ar'][id.locale])
    contact.push({ label: cs.ctxLang, value: LOCALES[lang === 'en' || lang === 'ckb' ? lang : 'ar'][id.locale] });
  const tierName = tier?.tier && TIERS[tier.tier];
  contact.push({
    label: cs.ctxMembership,
    value: tierName ? (
      <span className="adm-row" data-wrap>
        <StatusPill tone="accent">{tierName}</StatusPill>
        {tier?.paused ? <span className="adm-muted adm-small">{cs.ctxPaused}</span> : tier?.expires_at ? <span className="adm-muted adm-small">{cs.ctxUntil(dayOf(tier.expires_at, lang))}</span> : null}
      </span>
    ) : (
      cs.ctxNoMembership
    ),
  });
  const fin = data?.detail?.can_view_financials ? data.detail.financial : undefined;
  if (fin && typeof fin.wallet_iqd === 'number') contact.push({ label: cs.ctxWallet, value: `${fin.wallet_iqd.toLocaleString('en-US')} IQD`, ltr: true });
  if (fin && typeof fin.wallet_points === 'number') contact.push({ label: cs.ctxPoints, value: fin.wallet_points.toLocaleString('en-US'), ltr: true });

  const restrictions = Number(data?.detail?.member?.active_restrictions) || 0;
  const otherTickets = (recent?.tickets ?? []).filter((t) => t.id !== currentTicketId);

  return (
    <div className="adm-sup-ctx" data-support-context>
      <div className="adm-sup-ctx-who">
        <Avatar name={shownName} size={40} />
        <div className="adm-grow">
          <p className="adm-sup-ctx-name" dir="auto">
            {shownName}
          </p>
          {id?.username && id.username !== shownName && (
            <p className="adm-muted adm-small" dir="ltr">
              @{id.username}
            </p>
          )}
        </div>
      </div>
      {restrictions > 0 && (
        <p className="adm-sup-warn" role="note">
          {cs.ctxRestrictions(restrictions)}
        </p>
      )}
      {children}
      {failed && (
        <p role="alert" className="adm-muted adm-small">
          {cs.ctxLoadError}
        </p>
      )}
      {data ? <KeyValueList items={contact} /> : <div className="adm-sup-skel" aria-busy="true" />}
      <Section
        title={cs.ctxOrders}
        as="h3"
        actions={recent ? <span className="adm-muted adm-small">{cs.ctxOrdersSummary(recent.orders_total, Number(data?.detail?.member?.activity?.orders_open) || 0)}</span> : undefined}
      >
        {!recent ? (
          <div className="adm-sup-skel" aria-busy="true" />
        ) : recent.orders.length === 0 ? (
          <p className="adm-muted adm-small">{cs.ctxNoOrders}</p>
        ) : (
          <ul className="adm-sup-mini">
            {recent.orders.map((o) => (
              <li key={o.id}>
                <a href={nav.orderHref(o.id)} onClick={(e) => nav.openOrder(e, o.id)} className="adm-sup-link adm-num" dir="ltr">
                  {o.id}
                </a>
                <span className="adm-muted adm-small">{dayOf(o.created_at, lang)}</span>
                <StatusPill tone={o.status === 'cancelled' ? 'neutral' : o.status === 'delivered' ? 'success' : 'info'} dot={false}>
                  {statusLabel(lang, o.status)}
                </StatusPill>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title={cs.ctxTickets} as="h3">
        {!recent ? (
          <div className="adm-sup-skel" aria-busy="true" />
        ) : otherTickets.length === 0 ? (
          <p className="adm-muted adm-small">{cs.ctxNoOtherTickets}</p>
        ) : (
          <ul className="adm-sup-mini">
            {otherTickets.map((t) => (
              <li key={t.id}>
                <button type="button" className="adm-sup-link adm-trunc" dir="auto" onClick={() => nav.openTicket(t.id)}>
                  {t.subject}
                </button>
                <span className="adm-muted adm-small">{dayOf(t.created_at, lang)}</span>
                <StatusPill tone={ticketTone(t.state)} dot={false}>
                  {ticketStateWord(s, t.state)}
                </StatusPill>
              </li>
            ))}
          </ul>
        )}
      </Section>
      {after}
    </div>
  );
}
