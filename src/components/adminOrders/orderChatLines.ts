/**
 * WHOSE SIDE A LINE STANDS ON, for staff (DECISIONS row 390).
 *
 * The server says `mine` of one account. In an order's thread the customer
 * talks to the shop, whoever answers, so a colleague's line stands on the
 * team's side with mine. What may be done with it stays what the server said
 * (`can`): a colleague's line can be answered, never edited.
 *
 * A changed copy is made once per line, so a row that did not change is the
 * same object on the next draw and is not drawn again.
 */
import type { ChatLine, ReplyPreview } from '../../lib/chatThread';

/** Who wrote the quoted line; it need not be among the lines loaded here. */
type Quote = ReplyPreview & { sender_id?: string };

const copies = new WeakMap<ChatLine, ChatLine>();

export function teamLines(lines: ChatLine[], customerId: string | undefined): ChatLine[] {
  if (!customerId) return lines;
  return lines.map((m) => {
    const quoted = m.reply_to as Quote | null | undefined;
    const mine = m.sender_id !== customerId;
    const quotedMine = quoted?.sender_id ? quoted.sender_id !== customerId : quoted?.mine;
    if (m.system || (mine === m.mine && quotedMine === m.reply_to?.mine)) return m;
    const had = copies.get(m);
    if (had && had.mine === mine && had.reply_to?.mine === quotedMine) return had;
    const copy: ChatLine = { ...m, mine, ...(m.reply_to ? { reply_to: { ...m.reply_to, mine: !!quotedMine } } : {}) };
    copies.set(m, copy);
    return copy;
  });
}
