/**
 * WHAT A LINE'S TEXT IS MADE OF: plain words, links, phone numbers and order
 * ids. No HTML is ever built: the screen draws each piece as its own element,
 * so whatever somebody types stays text (DECISIONS row 390).
 *
 * No look-behind in the patterns: iPhones before iOS 16.4 refuse the whole
 * file over one, so what stands before a match is checked by hand.
 */
export type TextPiece =
  | { t: 'text'; v: string }
  | { t: 'url'; v: string; href: string }
  | { t: 'phone'; v: string; href: string }
  | { t: 'order'; v: string; id: string };

const PIECES =
  /(https?:\/\/[^\s<>"«»]+|www\.[^\s<>"«»]+\.[^\s<>"«»]+)|((?:\+|00)?[0-9٠-٩۰-۹][0-9٠-٩۰-۹ -]{7,16}[0-9٠-٩۰-۹])|(ORD-[A-Z0-9]{4,16})/gi;
const TAIL = /[.,!?:;'*_~…،؛؟٪)\]}]+$/;
const WORD = /[\p{L}\p{N}_@/]/u;

/** http and https only, and never an address with a name in front of the host (`https://bank.com@evil.site`). */
export function safeHref(raw: string): string | null {
  try {
    const u = new URL(/^www\./i.test(raw) ? `https://${raw}` : raw);
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password || !u.hostname.includes('.')) return null;
    return u.href;
  } catch {
    return null;
  }
}

const latin = (s: string) => s.replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) & 15));

/** An Iraqi mobile however it is spaced, or any number written with its country code. */
function phoneHref(raw: string): string | null {
  const n = latin(raw).replace(/[ -]/g, '').replace(/^00/, '+');
  if (/^07\d{9}$/.test(n)) return `tel:+964${n.slice(1)}`;
  if (/^9647\d{9}$/.test(n)) return `tel:+${n}`;
  return /^\+[1-9]\d{7,14}$/.test(n) ? `tel:${n}` : null;
}

/** The punctuation after an address is the sentence's; a bracket the address opened is its own. */
function trimTail(url: string): string {
  const tail = TAIL.exec(url)?.[0] ?? '';
  let cut = url.length - tail.length;
  for (const ch of tail) {
    const body = url.slice(0, cut);
    if (ch !== ')' || body.split('(').length <= body.split(')').length) break;
    cut += 1;
  }
  return url.slice(0, cut);
}

export function parseText(text: string): TextPiece[] {
  const out: TextPiece[] = [];
  let from = 0;
  const plain = (to: number) => {
    if (to > from) out.push({ t: 'text', v: text.slice(from, to) });
  };
  PIECES.lastIndex = 0;
  for (let m = PIECES.exec(text); m; m = PIECES.exec(text)) {
    const start = m.index;
    let v = m[0];
    let piece: TextPiece | null = null;
    const cleanStart = start === 0 || !WORD.test(text[start - 1]);
    if (m[1]) {
      v = trimTail(v);
      const href = cleanStart ? safeHref(v) : null;
      if (href) piece = { t: 'url', v, href };
    } else if (cleanStart && !WORD.test(text[start + v.length] ?? ' ')) {
      if (m[2]) {
        const href = phoneHref(v);
        if (href) piece = { t: 'phone', v, href };
      } else piece = { t: 'order', v, id: v.toUpperCase() };
    }
    if (!piece) continue;
    plain(start);
    out.push(piece);
    from = start + v.length;
    PIECES.lastIndex = from;
  }
  plain(text.length);
  return out;
}

const EMOJI =
  /(?:\p{Regional_Indicator}{2}|[0-9#*]️?⃣|\p{Extended_Pictographic}(?:️|\p{Emoji_Modifier})?(?:‍\p{Extended_Pictographic}(?:️|\p{Emoji_Modifier})?)*)/gu;

/** How many emoji a line is made of when it is one to three emoji and nothing else; otherwise 0. */
export function emojiOnly(text: string | null | undefined): number {
  const t = (text ?? '').replace(/\s+/g, '');
  if (!t || t.length > 40) return 0;
  const found = t.match(EMOJI);
  return found && found.length <= 3 && found.join('') === t ? found.length : 0;
}
