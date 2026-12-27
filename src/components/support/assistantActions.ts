/** The team is a message composer, not an assistant intent. A link to a
 * specific reply always wins, including a notification opened over a sheet. */
export function supportTeamRequested(tab: string | null, ticket: string, complaint: string) {
  return tab === 'team' && !ticket && !complaint;
}

const shopping = ['product_search', 'compare_products', 'order_status', 'return_help'] as const;

/** Promote choices only in the initial menu. A follow-up can name a specific
 * order or product; keep its full payload and position in the conversation. */
export function shoppingShortcuts<T extends { intent: string }>(choices: readonly T[], initialMenu: boolean) {
  const promoted: T[] = [];
  if (initialMenu) {
    for (const intent of shopping) {
      const found = choices.find(choice => choice.intent === intent);
      if (found) promoted.push(found);
    }
  }
  return { promoted, remaining: choices.filter(choice => !promoted.includes(choice)) };
}

/** Keep questions in the draft while a previous turn is pending, including
 * Enter pressed to confirm a word in an input method editor. */
export function questionToSend(input: string, waiting: boolean, composing: boolean) {
  return waiting || composing ? '' : input.trim();
}
