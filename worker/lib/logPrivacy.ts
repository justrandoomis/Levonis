import type { Context } from 'hono';
import { routePath } from 'hono/route';
import type { AppContext } from './types';

// Names, messages and stack traces can all contain application data. Return a
// fixed category even if the caller has attached custom fields to an error.
export function errorKind(error: unknown): string {
  if (error instanceof TypeError) return 'TypeError';
  if (error instanceof RangeError) return 'RangeError';
  if (error instanceof SyntaxError) return 'SyntaxError';
  if (error instanceof ReferenceError) return 'ReferenceError';
  if (error instanceof URIError) return 'URIError';
  return error instanceof Error ? 'Error' : 'unknown';
}

export function requestLogContext(c: Context<AppContext>): { method: string; path: string } {
  const method = c.req.method;
  let path = '(unmatched)';
  try {
    // Read the current handler's template, even if a later catch-all matches too.
    path = routePath(c)?.slice(0, 200) || path;
  } catch {
    // No router context. Never fall back to the raw URL.
  }
  return {
    method: /^(GET|HEAD|POST|PUT|DELETE|PATCH|OPTIONS)$/.test(method) ? method : 'other',
    path,
  };
}
