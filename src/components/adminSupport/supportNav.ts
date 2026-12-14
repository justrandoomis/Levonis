/**
 * WHERE THE INBOX CAN TAKE YOU (admin redesign, 2026-12-14).
 *
 * Provided by ./SupportQueue.tsx: an order id opens that order in «الطلبات»
 * (`/admin?tab=orders&order=<id>`, the same address the Telegram order line
 * uses — src/components/adminOrders/OrdersBoard.tsx reads it once), a ticket
 * named in the customer panel opens in the tickets desk, and the thread that
 * is open is written to the address (`?tab=support&desk=…&ticket=…|chat=…`) so
 * a reload or a shared link lands on it.
 *
 * Without the provider (the inbox mounted from the memberships panel) an
 * order link is an ordinary link and a ticket link does nothing.
 */
import { createContext, useContext } from 'react';
import type React from 'react';

export type DeskId = 'tickets' | 'messages' | 'complaints';
export interface DeskTarget {
  desk: DeskId;
  id: string;
  /** A new request for the same id opens it again. */
  nonce: number;
}

export interface SupportNav {
  orderHref: (orderId: string) => string;
  openOrder: (e: React.MouseEvent, orderId: string) => void;
  openTicket: (ticketId: string) => void;
  /** What the address or a link asked to open. */
  target: DeskTarget | null;
  /** The open thread, for the address. */
  setOpen: (desk: DeskId, id: string | null) => void;
  /** «?»: the shortcut sheet. */
  help?: () => void;
}

export const orderHref = (orderId: string) => `/admin?tab=orders&order=${encodeURIComponent(orderId)}`;

const FALLBACK: SupportNav = {
  orderHref,
  openOrder: () => undefined,
  openTicket: () => undefined,
  target: null,
  setOpen: () => undefined,
};

export const SupportNavContext = createContext<SupportNav>(FALLBACK);
export const useSupportNav = (): SupportNav => useContext(SupportNavContext);

/** What `?tab=support&desk=…&ticket=…|chat=…` asks to open. */
export function readDeskAddress(search: string): { desk: DeskId | null; ticket: string | null; chat: string | null } {
  const q = new URLSearchParams(search);
  const d = q.get('desk');
  const id = (k: string) => {
    const v = q.get(k) ?? '';
    return /^[A-Za-z0-9_-]{1,80}$/.test(v) ? v : null;
  };
  return { desk: d === 'tickets' || d === 'messages' || d === 'complaints' ? d : null, ticket: id('ticket'), chat: id('chat') };
}

/** The address for the desk and its open thread (a key not named stays), keeping every other parameter and the history entry's state. */
export function writeDeskAddress(desk: DeskId, open: { ticket?: string | null; chat?: string | null }): void {
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.get('tab') !== 'support') return;
    url.searchParams.set('desk', desk);
    for (const k of ['ticket', 'chat'] as const) {
      // A key not named is left as it is; null removes it.
      if (!(k in open)) continue;
      const v = open[k];
      if (v) url.searchParams.set(k, v);
      else url.searchParams.delete(k);
    }
    const next = `${url.pathname}${url.search}${url.hash}`;
    if (next !== `${window.location.pathname}${window.location.search}${window.location.hash}`) window.history.replaceState(window.history.state, '', next);
  } catch {
    /* no history API: the inbox still works, the address just does not follow */
  }
}
