/**
 * REQUEST DATA NEVER BECOMES SQL TEXT (security round 2026-12-02, sec-inj).
 *
 * Every value a visitor sends reaches D1 as a BOUND parameter. The SQL text
 * itself is built from constants, closed allowlists (`pickFrom`, a `switch`
 * over a typed union) and `?` placeholders — the September audit and this
 * round both walked the ~3,400 `${…}` splices inside SQL-shaped template
 * literals in worker/ and found no request value among them.
 *
 * This test keeps it that way without reading every splice again. It parses
 * every worker/ source file and, inside each template literal that reads as
 * SQL, refuses a splice that
 *
 *   1. reads the request itself — `c.req.query(…)`, `c.req.param(…)`,
 *      `c.req.header(…)`, `await c.req.json()`, `url.searchParams` …; or
 *   2. names a local that was assigned straight from the request in the same
 *      function (`const sort = c.req.query('sort')` … `ORDER BY ${sort}`),
 *      unless that assignment is a number conversion (`Number(…)`,
 *      `parseInt(…)`, `Math.min(…)` …), which cannot carry SQL.
 *
 * A splice may still DEPEND on the request through a conditional whose
 * branches are constant text — `${c.req.query('status') ? 'WHERE f.status = ?' : ''}`
 * picks between two fixed fragments and the value itself is bound.
 *
 * What a static check cannot see (a value passed through a helper's
 * parameter) is covered by the rule the code follows everywhere: identifiers
 * come from allowlists, values from `.bind()`. A failure here means: bind the
 * value, or map it through an allowlist (worker/lib/http.ts `pickFrom`).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Text that makes a template literal SQL: a statement or clause keyword. */
const SQL_SHAPE = /\b(SELECT|UPDATE|INSERT|DELETE|WHERE|ORDER BY|GROUP BY|LIMIT|OFFSET|FROM|JOIN|VALUES)\b/;
/** Calls that turn anything into a number (or NaN): their result cannot carry SQL. */
const NUMERIC = new Set(['Number', 'parseInt', 'parseFloat', 'Math.min', 'Math.max', 'Math.floor', 'Math.ceil', 'Math.round', 'Math.trunc', 'Math.abs']);
/** Methods of a Request body that hand back what the client sent. */
const BODY_READERS = new Set(['json', 'text', 'formData', 'parseBody', 'arrayBuffer']);

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (full.endsWith('.ts') && !full.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

/** Does this expression read the incoming request directly? */
function readsRequest(node: ts.Node): boolean {
  let hit = false;
  const visit = (n: ts.Node) => {
    if (hit) return;
    // `.bind(c.req.param('id'))` is the one right way to send a request value
    // to D1 — a row read that way is the database's answer, not request text.
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'bind') {
      visit(n.expression.expression);
      return;
    }
    if (ts.isPropertyAccessExpression(n)) {
      const name = n.name.text;
      if (name === 'req' || name === 'searchParams') hit = true;
      // `request.json()`, `c.req.raw.text()` …: the body as the client sent it.
      if (BODY_READERS.has(name) && n.parent && ts.isCallExpression(n.parent) && n.parent.expression === n && /\b(req|request|raw)\b/.test(n.expression.getText())) hit = true;
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return hit;
}

/** A conditional whose every outcome is constant text: the request picks a fragment, never writes one. */
function constantChoice(node: ts.Expression): boolean {
  const e = skipParens(node);
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e) || ts.isNumericLiteral(e)) return true;
  if (ts.isConditionalExpression(e)) return constantChoice(e.whenTrue) && constantChoice(e.whenFalse);
  return false;
}

function skipParens(e: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e)) e = e.expression;
  return e;
}

const COMPARISONS = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.LessThanToken, ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.LessThanEqualsToken, ts.SyntaxKind.GreaterThanEqualsToken, ts.SyntaxKind.InstanceOfKeyword, ts.SyntaxKind.InKeyword,
]);

/**
 * `Number(c.req.query('limit'))`, `c.req.query('x') === 'on'`, `!c.req.query('y')` —
 * the outermost operation makes it a number or a boolean, which cannot carry SQL.
 */
function numericConversion(init: ts.Expression): boolean {
  const e = skipParens(init);
  if (ts.isCallExpression(e)) return NUMERIC.has(e.expression.getText());
  if (ts.isPrefixUnaryExpression(e)) return e.operator === ts.SyntaxKind.PlusToken || e.operator === ts.SyntaxKind.ExclamationToken || e.operator === ts.SyntaxKind.MinusToken;
  if (ts.isBinaryExpression(e)) return COMPARISONS.has(e.operatorToken.kind);
  return false;
}

/**
 * Does the splice use a request-assigned local as TEXT? Its `.length`, and a
 * list it only counts placeholders for (`ids.map(() => '?')`), are not text.
 */
function usesTainted(expr: ts.Expression, tainted: (id: ts.Identifier) => boolean): boolean {
  let hit = false;
  const visit = (n: ts.Node) => {
    if (hit) return;
    if (ts.isIdentifier(n) && tainted(n)) {
      const p = n.parent;
      const prop = p && ts.isPropertyAccessExpression(p) && p.expression === n ? p.name.text : null;
      if (prop === 'length') return;
      if (prop === 'map' && p.parent && ts.isCallExpression(p.parent) && p.parent.arguments.length === 1 && constantArrow(p.parent.arguments[0])) return;
      // A property NAME (`x.sort`) is not the local `sort`.
      if (p && ts.isPropertyAccessExpression(p) && p.name === n) return;
      hit = true;
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(expr);
  return hit;
}

/** `() => '?'` / `(_, i) => \`?${i + 2}\`` — a callback that writes a placeholder, never the element. */
function constantArrow(arg: ts.Expression): boolean {
  if (!ts.isArrowFunction(arg) || !ts.isExpression(arg.body)) return false;
  const first = arg.parameters[0]?.name;
  if (!first) return true;
  if (!ts.isIdentifier(first)) return false;
  let used = false;
  const visit = (n: ts.Node) => {
    if (ts.isIdentifier(n) && n.text === first.text && n !== first) used = true;
    ts.forEachChild(n, visit);
  };
  visit(arg.body);
  return !used;
}

/** The innermost function (or the file) a node belongs to. */
function scopeOf(node: ts.Node): ts.Node {
  let n: ts.Node | undefined = node.parent;
  while (n && !ts.isFunctionLike(n) && !ts.isSourceFile(n)) n = n.parent;
  return n ?? node.getSourceFile();
}

export interface Splice {
  file: string;
  line: number;
  text: string;
  why: string;
}

/** Every SQL splice in one source text that carries request data. Exported for the self-test below. */
export function requestSplices(file: string, text: string): Splice[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  // Locals assigned straight from the request, per function scope.
  const tainted = new Map<ts.Node, Set<string>>();
  const collect = (n: ts.Node) => {
    if (ts.isVariableDeclaration(n) && n.initializer && ts.isIdentifier(n.name) && readsRequest(n.initializer) && !numericConversion(n.initializer)) {
      const scope = scopeOf(n);
      if (!tainted.has(scope)) tainted.set(scope, new Set());
      tainted.get(scope)!.add(n.name.text);
    }
    ts.forEachChild(n, collect);
  };
  collect(sf);

  const taintedName = (id: ts.Identifier): boolean => {
    for (let s: ts.Node | undefined = scopeOf(id); s; s = s.parent ? scopeOf(s) : undefined) {
      if (tainted.get(s)?.has(id.text)) return true;
      if (ts.isSourceFile(s)) break;
    }
    return false;
  };

  const out: Splice[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isTemplateExpression(n)) {
      const literal = n.head.text + n.templateSpans.map((s) => ` ${s.literal.text}`).join('');
      if (SQL_SHAPE.test(literal)) {
        for (const span of n.templateSpans) {
          const e = span.expression;
          const line = sf.getLineAndCharacterOfPosition(e.getStart(sf)).line + 1;
          const textOf = e.getText(sf).replace(/\s+/g, ' ').slice(0, 120);
          const inner = skipParens(e);
          if (ts.isConditionalExpression(inner) && constantChoice(inner.whenTrue) && constantChoice(inner.whenFalse)) continue;
          if (readsRequest(e)) {
            out.push({ file, line, text: textOf, why: 'reads the request' });
            continue;
          }
          if (usesTainted(e, taintedName)) out.push({ file, line, text: textOf, why: 'a local assigned from the request' });
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

test('no SQL template literal in worker/ splices request data into the SQL text', () => {
  const files = sourceFiles(join(ROOT, 'worker'));
  assert.ok(files.length > 500, `expected the whole worker tree, found ${files.length} files`);
  const found = files.flatMap((f) => requestSplices(relative(ROOT, f).replace(/\\/g, '/'), readFileSync(f, 'utf8')));
  assert.deepEqual(
    found.map((s) => `${s.file}:${s.line} \${${s.text}} — ${s.why}`),
    [],
    'bind the value with .bind(), or map it through an allowlist (worker/lib/http.ts pickFrom)'
  );
});

test('the guard catches the shapes it promises to catch', () => {
  const src = `
    app.get('/a', async (c) => {
      const sort = c.req.query('sort') ?? 'newest';
      const limit = Number(c.req.query('limit') ?? 20);
      const body = await c.req.json();
      await db.prepare(\`SELECT * FROM t ORDER BY \${sort} LIMIT \${limit}\`).all();
      await db.prepare(\`SELECT * FROM t WHERE name = '\${c.req.param('name')}'\`).all();
      await db.prepare(\`SELECT * FROM t WHERE id IN (\${body.ids.join(',')})\`).all();
      await db.prepare(\`SELECT * FROM t \${c.req.query('s') ? 'WHERE s = ?' : ''}\`).bind(c.req.query('s')).all();
      await db.prepare(\`SELECT * FROM t WHERE id IN (\${ids.map(() => '?').join(',')})\`).bind(...ids).all();
      const review = c.req.query('review') === 'on';
      const row = await db.prepare('SELECT kind FROM k WHERE id = ?').bind(c.req.param('id')).first();
      await db.prepare(\`SELECT * FROM t \${review ? 'WHERE r = 1' : ''} ORDER BY \${orderFor(row.kind)}\`).all();
    });`;
  const found = requestSplices('fixture.ts', src).map((s) => s.text);
  assert.deepEqual(found, ['sort', "c.req.param('name')", "body.ids.join(',')"]);
});
