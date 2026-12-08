/**
 * A TICKET NEEDS A SUBJECT; THE CUSTOMER NEED NOT WRITE ONE (DECISIONS row
 * 390). Left empty, it is the start of the message: about 60 characters, cut
 * between words. The server asks for 3 to 200 characters of subject and at
 * least 5 of message, and five characters on one line always give three.
 */
const SUBJECT_MAX = 60;

export function ticketSubject(subject: string, body: string): string {
  const typed = subject.trim();
  if (typed) return typed;
  const line = body.trim().replace(/\s+/g, ' ');
  // By code point: an emoji is never cut in half.
  const chars = [...line];
  if (chars.length <= SUBJECT_MAX) return line;
  const cut = chars.slice(0, SUBJECT_MAX).join('');
  const space = cut.lastIndexOf(' ');
  return `${(space > SUBJECT_MAX / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
