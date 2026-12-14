import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useLanguage } from '../../LanguageContext';
import { useAuth } from '../../AuthContext';
import TicketsDesk from './TicketsDesk';
import MessagesDesk from './MessagesDesk';
import { consoleStrings } from './strings';
import { useSupportCounts } from './supportCounts';
import { CapabilityRefusal, ReviewerGrants } from '../adminScope/CapabilityGrants';
import { DetailPane, Kbd, StatusTabs } from '../adminKit';
import { SupportNavContext, orderHref, readDeskAddress, writeDeskAddress, type DeskId, type DeskTarget, type SupportNav } from './supportNav';

/**
 * THE SUPPORT CONSOLE — the one place an agent answers a customer from.
 *
 * «في لوحة الإدارة لا يوجد صفحة للرد على رسائل المستخدمين ولا على الشكاوى ولا
 * على التذاكر.» The owner named three kinds of waiting customer, and the
 * console held one of them:
 *
 *   • «التذاكر» — support tickets (TicketsDesk.tsx).
 *   • «الرسائل» — a customer's «محادثة حول هذا الطلب». These threads existed and
 *     nothing listed them; staff joined one only by opening that order's modal
 *     (MessagesDesk.tsx, worker/routes/adminChats.ts).
 *   • «الشكاوى» — community-marketplace complaints. They had a reply box, three
 *     menus deep under «مجتمع ليفو» → «النزاعات والشكاوى». That same screen is
 *     mounted here — the component itself, lazily, never a second copy that
 *     could drift from the one the community panel shows.
 *
 * Each desk carries the count of people waiting in it, from the same store the
 * sidebar badge reads (./supportCounts.ts), so the console and the sidebar
 * cannot disagree.
 *
 * THE ADDRESS (admin redesign, 2026-12-14). `?tab=support&desk=tickets&ticket=<id>`
 * (or `desk=messages&chat=<id>`) opens that thread, and the open thread is
 * written back, so a reload or a pasted link lands on it. An order id in the
 * inbox opens that order in «الطلبات» through `onNavigateTab` (the panel is
 * one page; there is no router between its tabs).
 *
 * WHY IT IS ITS OWN SIDEBAR ENTRY. It used to be the SECOND TAB of «الأعضاء
 * والدعم», a membership panel filed under marketing — a feature nobody can
 * find is, to the person looking for it, a feature that does not exist. It is
 * still mounted from the memberships panel too, so a bookmarked tab keeps
 * working; both mount this component, so the console cannot fork.
 *
 * «الشكاوى» IS ITS OWN DESK (P1-02, DECISIONS row 261): the owner, full admins,
 * and an assistant holding the owner's DISPUTES grant (`can_handle_disputes`,
 * read as `=== true`). Anyone else has no complaints tab and no count for it
 * (the server answers 0); the owner manages that grant at the foot of the desk.
 */
const ComplaintsDesk = React.lazy(() =>
  import('../adminCommunity/AdminCommunity').then((m) => ({ default: m.ComplaintsDesk }))
);

type Desk = DeskId;

/** «?» — every key the inbox answers to, in the person's language. */
function Shortcuts({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { lang } = useLanguage();
  const cs = consoleStrings(lang);
  const rows: Array<[React.ReactNode, string]> = [
    [<><Kbd>↑</Kbd> <Kbd>↓</Kbd></>, cs.keyMove],
    [<Kbd>Enter</Kbd>, cs.keyOpen],
    [<Kbd>Esc</Kbd>, cs.keyBack],
    [<><Kbd>J</Kbd> <Kbd>K</Kbd> <Kbd>Alt+↓</Kbd> <Kbd>Alt+↑</Kbd></>, cs.keyNext],
    [<Kbd>R</Kbd>, cs.keyReply],
    [<Kbd>E</Kbd>, cs.keyResolve],
    [<Kbd>A</Kbd>, cs.keyAssign],
    [<Kbd>/</Kbd>, cs.keySearch],
    [<Kbd>]</Kbd>, cs.keyContext],
    [<Kbd>Enter</Kbd>, cs.keySend],
    [<Kbd>?</Kbd>, cs.keyHelp],
  ];
  return (
    <DetailPane open={open} onClose={onClose} title={cs.shortcutsTitle} className="adm-sup-keysheet">
      <dl className="adm-sup-keylist">
        {rows.map(([keys, what], i) => (
          <div key={i}>
            <dt dir="ltr">{keys}</dt>
            <dd>{what}</dd>
          </div>
        ))}
      </dl>
    </DetailPane>
  );
}

export default function SupportQueue({ onNavigateTab }: { onNavigateTab?: (tab: string) => void } = {}) {
  const { lang, dir } = useLanguage();
  const cs = consoleStrings(lang);
  const counts = useSupportCounts();
  const { user } = useAuth();
  const canHandleDisputes = user?.can_handle_disputes === true;
  const [start] = useState(() => (typeof window === 'undefined' ? null : readDeskAddress(window.location.search)));
  const [desk, setDesk] = useState<Desk>(() =>
    start?.ticket ? 'tickets' : start?.chat ? 'messages' : start?.desk === 'messages' || (start?.desk === 'complaints' && canHandleDisputes) ? start.desk : 'tickets'
  );
  const [target, setTarget] = useState<DeskTarget | null>(() =>
    start?.ticket ? { desk: 'tickets', id: start.ticket, nonce: 0 } : start?.chat ? { desk: 'messages', id: start.chat, nonce: 0 } : null
  );
  const [help, setHelp] = useState(false);

  useEffect(() => writeDeskAddress(desk, desk === 'tickets' || desk === 'messages' ? {} : { ticket: null, chat: null }), [desk]);

  const openTicket = useCallback((id: string) => {
    setDesk('tickets');
    setTarget((prev) => ({ desk: 'tickets', id, nonce: (prev?.nonce ?? 0) + 1 }));
  }, []);
  const openOrder = useCallback(
    (e: React.MouseEvent, orderId: string) => {
      // A new tab or window keeps the ordinary link.
      if (!onNavigateTab || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      try {
        const url = new URL(window.location.href);
        url.searchParams.set('order', orderId);
        for (const k of ['desk', 'ticket', 'chat']) url.searchParams.delete(k);
        window.history.replaceState(window.history.state, '', url);
      } catch {
        /* the orders tab opens without the order; the id is still on screen */
      }
      onNavigateTab('orders');
    },
    [onNavigateTab]
  );
  const setOpen = useCallback(
    (d: Desk, id: string | null) => writeDeskAddress(d, d === 'tickets' ? { ticket: id, chat: null } : { chat: id, ticket: null }),
    []
  );
  const showHelp = useCallback(() => setHelp(true), []);
  const nav = useMemo<SupportNav>(
    () => ({ orderHref, openOrder, openTicket, target, setOpen, help: showHelp }),
    [openOrder, openTicket, target, setOpen, showHelp]
  );

  const tabs: Array<{ id: Desk; label: string; count: number }> = [
    { id: 'tickets', label: cs.tabTickets, count: counts?.tickets_waiting ?? 0 },
    { id: 'messages', label: cs.tabMessages, count: counts?.chats_unread ?? 0 },
    ...(canHandleDisputes ? [{ id: 'complaints' as const, label: cs.tabComplaints, count: counts?.complaints_open ?? 0 }] : []),
  ];

  return (
    <SupportNavContext.Provider value={nav}>
      <div className="adm-sup" data-support-console data-desk={desk} data-fill={desk === 'complaints' ? undefined : true}>
        {/* Choosing a desk changes what this screen is doing: one pressed
            button among three, each with the people waiting in it. */}
        <div className="adm-sup-desks" data-support-desk>
          <StatusTabs
            label={cs.consoleLabel}
            value={desk}
            onChange={(id) => setDesk(id as Desk)}
            options={tabs.map((t) => ({ id: t.id, label: t.label, count: t.count > 0 ? t.count : undefined }))}
          />
        </div>

        {desk === 'tickets' && <TicketsDesk />}
        {desk === 'messages' && <MessagesDesk />}
        {desk === 'complaints' &&
          (canHandleDisputes ? (
            <React.Suspense fallback={<p className="adm-sup-empty">…</p>}>
              <ComplaintsDesk dir={dir} />
              {user?.is_owner === true && <ReviewerGrants grantKey="DISPUTES" />}
            </React.Suspense>
          ) : (
            <CapabilityRefusal code="DISPUTES_FORBIDDEN" />
          ))}
        <Shortcuts open={help} onClose={() => setHelp(false)} />
      </div>
    </SupportNavContext.Provider>
  );
}
