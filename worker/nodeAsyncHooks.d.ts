/**
 * The one piece of `node:async_hooks` the Worker uses (money-fix F3, DECISIONS row 400): the request-scoped store of the
 * finance routes' D1 meter (worker/lib/financeMeter.ts). The runtime provides it under `nodejs_compat` (wrangler.jsonc);
 * the Worker's own typecheck has only the Workers types, so the shape it relies on is declared here. The tests' typecheck
 * has the real Node types and leaves this file out (tests/tsconfig.json `exclude`).
 */
declare module 'node:async_hooks' {
  export class AsyncLocalStorage<T> {
    getStore(): T | undefined;
    run<R>(store: T, callback: () => R): R;
  }
}
