/**
 * ONE INTENTION, ONE NAME (DECISIONS row 390), for what is sent by a button and
 * not through the outbox: a card, a link, a first message to support.
 *
 * When no answer comes, nobody here knows whether it was stored. The same thing
 * asked for again is then the same send: it carries the same name, and the
 * server answers with what it already has. Once it was answered, with a yes or
 * a no, the next one is meant, and has a name of its own.
 */
import { newClientId } from './chatCards';
import { retryPolicy } from './chatOutbox';

export class SendNames {
  private open = new Map<string, { name: string; at: number }>();

  constructor(
    private readonly keepMs = Infinity,
    private readonly now: () => number = Date.now
  ) {}

  async send<T>(what: string, go: (name: string) => Promise<T>): Promise<T> {
    const had = this.open.get(what);
    const name = had && this.now() - had.at < this.keepMs ? had.name : newClientId();
    this.open.set(what, { name, at: this.now() });
    const settle = () => {
      if (this.open.get(what)?.name === name) this.open.delete(what);
    };
    try {
      const answer = await go(name);
      settle();
      return answer;
    } catch (e) {
      if (retryPolicy(e) === 'never') settle();
      throw e;
    }
  }

  clear(): void {
    this.open.clear();
  }
}

type Post = <T>(path: string, body: unknown) => Promise<T>;

/**
 * ONE MESSAGE TO SUPPORT: added to the open ticket, or the first of a new one.
 * The same words go back to the door they first went to. After an opening whose
 * answer was lost the new ticket is found as «open», and asking there would add
 * the same words to it a second time. Answers the ticket's id.
 */
export function supportMessages(post: Post, subjectOf: (body: string) => string): (body: string, openTicket: string | null) => Promise<string> {
  type Attempt = { body: string; ticket: string | null; names: SendNames; pending?: Promise<string> };
  let last: Attempt | null = null;
  return async (body, openTicket) => {
    const ask: Attempt = last?.body === body ? last : (last = { body, ticket: openTicket, names: new SendNames() });
    // Both callers await the first request even before a ticket id exists.
    // On a network failure only its client id survives for the next retry.
    if (ask.pending) return ask.pending;
    const { ticket, names } = ask;
    try {
      ask.pending = names.send('', async (name) => {
        if (ticket) {
          await post(`/api/support/tickets/${encodeURIComponent(ticket)}/messages`, { body, client_id: name });
          return ticket;
        }
        const res = await post<{ ticket: { id: string } }>('/api/support/tickets', { confirm: true, source: 'manual', subject: subjectOf(body), body, idempotencyKey: name });
        if (!res?.ticket?.id) throw new Error('Missing support ticket id');
        return res.ticket.id;
      });
      const id = await ask.pending;
      if (last === ask) last = null;
      return id;
    } catch (e) {
      if (last === ask && retryPolicy(e) === 'never') last = null;
      throw e;
    } finally {
      ask.pending = undefined;
    }
  };
}
