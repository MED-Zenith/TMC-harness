/**
 * C-family control flow -> Python.
 *
 * The generator received `if n > 0 {`, `for (let i = 0; i < n; i += 1) {` and
 * `n > 0 ? 1 : -1` and emitted them unchanged, producing `if n > 0::` and
 * `return n > 0 ? 1 : -1` — SyntaxErrors, not merely ugly output.
 *
 * Every construct here has an exact Python spelling, so it is translated rather
 * than rejected. `switch` has no Python equivalent and is reported as a
 * comment instead of being silently mis-emitted.
 */

/** Index just past the string literal starting at `openIdx`. */
export function skipStringLiteral(text: string, openIdx: number): number {
  const quote = text[openIdx];
  if (quote !== '"' && quote !== "'" && quote !== '`') return openIdx + 1;
  let i = openIdx + 1;
  while (i < text.length) {
    if (text[i] === '\\') { i += 2; continue; }
    if (text[i] === quote) return i + 1;
    i++;
  }
  return text.length;
}

/**
 * Index of the first `needle` that is not inside a string, a bracket pair or a
 * brace-initialised object, or -1.
 */
export function findTopLevel(text: string, needle: string): number {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"' || ch === "'" || ch === '`') { i = skipStringLiteral(text, i) - 1; continue; }
    if (ch === '(' || ch === '[' || ch === '{') { depth++; continue; }
    if (ch === ')' || ch === ']') { depth--; continue; }
    if (ch === '}' && depth === 0) return -1;
    if (depth === 0 && text.startsWith(needle, i)) return i;
  }
  return -1;
}

/**
 * Strip one layer of wrapping parens: `(n > 0)` -> `n > 0`.
 *
 * Only strips when the opening paren encloses the whole rest, so
 * `(a + b) * c` keeps its parens.
 */
export function unwrapParens(text: string): string {
  const t = text.trim();
  if (!t.startsWith('(') || !t.endsWith(')')) return t;
  // Walk to the matching close and check it is the final character.
  let depth = 0;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i]!;
    if (ch === '"' || ch === "'" || ch === '`') { i = skipStringLiteral(t, i) - 1; continue; }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return i === t.length - 1 ? t.slice(1, -1).trim() : t;
    }
  }
  return t;
}

/**
 * `cond ? a : b` -> `b if cond else a`, recursively.
 *
 * Right-associative on purpose: `a ? b ? c : d : e` has to fold the *inner*
 * ternary first, and a flat left-to-right rewrite produces
 * `d if e if a else b else c`.
 */
/**
 * `cond ? a : b` -> `a if cond else b`, including ternaries nested in calls.
 *
 * A depth-0-only rewrite left `max(a, x > 0 ? 1 : -1)` untouched because the
 * `?` sits inside the call's parens, so a bracketed expression is unwrapped,
 * converted, and put back. A depth-0 `,` ends the ternary — without that,
 * `max(n > 0 ? 1 : -1, a)` swallowed `a` into the else branch.
 */
export function convertTernary(expr: string, translate: (s: string) => string): string {
  // A ternary never spans a depth-0 comma, so segments are converted
  // independently. Without this, `max(a, x > 0 ? 1 : -1)` produced
  // `max(1 if a, x > 0 else -1)` — the comma read as a ternary separator.
  const comma = findMark(expr, ',');
  if (comma && comma.depth === 0) {
    return (
      convertTernary(expr.slice(0, comma.index), translate) +
      translate(',') +
      convertTernary(expr.slice(comma.index + 1), translate)
    );
  }

  const mark = findMark(expr, '?');
  if (!mark) return translate(expr);

  if (mark.depth > 0) {
    const bracket = enclosingBracket(expr, mark.index);
    if (!bracket) return translate(expr);
    const inner = expr.slice(bracket.open + 1, bracket.close);
    // The brackets stay verbatim. `bracket.open` is the index *of* the `(`, so
    // the head slice has to include it — stopping one short gave `maxa, ...`.
    return (
      translate(expr.slice(0, bracket.open + 1)) +
      convertTernary(inner, translate) +
      translate(expr.slice(bracket.close))
    );
  }

  const stop = findTernaryColon(expr, mark);
  if (!stop) return translate(expr);

  const cond = expr.slice(0, mark.index);
  const then = expr.slice(mark.index + 1, stop.index);
  const other = expr.slice(stop.index + 1);

  // Python's conditional expression is right-associative, so
  // `A if C else B if D else E` parses as `A if C else (B if D else E)`. When the
  // *then* branch is itself a ternary the parentheses are mandatory: without them
  // `a ? b ? 1 : 2 : 3` emitted `1 if b else 2 if a else 3`, which returned 1 for
  // (a=false, b=true) where the TypeScript returns 3. Syntactically valid, silently
  // wrong. The else branch needs no parentheses.
  const thenConverted = convertTernary(then, translate);
  const thenOut = hasTopLevelTernary(then) ? `(${thenConverted})` : thenConverted;

  return (
    thenOut +
    ' if ' +
    convertTernary(cond, translate) +
    ' else ' +
    convertTernary(other, translate)
  );
}

/** True when `text` contains a `?` outside any bracket or string literal. */
function hasTopLevelTernary(text: string): boolean {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"' || ch === "'" || ch === '`') { i = skipStringLiteral(text, i) - 1; continue; }
    if (ch === '(' || ch === '[' || ch === '{') { depth++; continue; }
    if (ch === ')' || ch === ']' || ch === '}') { depth--; continue; }
    if (depth === 0 && ch === '?') return true;
  }
  return false;
}

interface Mark {
  index: number;
  ch: string;
  depth: number;
}

/**
 * Index of the `:` that matches the `?` at `mark.index`, honouring nesting.
 *
 * A ternary in the *then* branch nests. For `a ? b ? 1 : 2 : 3` the first `:` at
 * depth 0 belongs to the inner `?`, not the outer one; taking it produced
 * `return b ? 1  if a  else  2 : 3`, which is a Python SyntaxError. Every nested
 * `?` must be balanced by its own `:` before the outer one matches, which is what
 * makes the fold right-associative.
 */
function findTernaryColon(expr: string, mark: Mark): Mark | null {
  let depth = 0;
  let nested = 0;

  for (let i = mark.index + 1; i < expr.length; i++) {
    const ch = expr[i]!;
    if (ch === '"' || ch === "'" || ch === '`') { i = skipStringLiteral(expr, i) - 1; continue; }
    if (ch === '(' || ch === '[' || ch === '{') { depth++; continue; }
    if (ch === ')' || ch === ']' || ch === '}') {
      if (depth === 0) return null;
      depth--;
      continue;
    }
    if (depth !== 0) continue;
    if (ch === '?') { nested++; continue; }
    if (ch === ':') {
      if (nested === 0) return { index: i, ch, depth: 0 };
      nested--;
    }
  }

  return null;
}

/**
 * First `needle` at or after `from` that is not inside a string literal.
 *
 * At `wantDepth >= 0` only marks at exactly that bracket depth match, and a
 * shallower `,` or closing bracket ends the search — that is what stops a
 * ternary from swallowing the rest of a call's arguments.
 */
function findMark(text: string, needle: string, from = 0, bounded = false): Mark | null {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (i < from) continue;
    const ch = text[i]!;
    if (ch === '"' || ch === "'" || ch === '`') { i = skipStringLiteral(text, i) - 1; continue; }
    if (ch === '(' || ch === '[' || ch === '{') { depth++; continue; }
    if (ch === ')' || ch === ']' || ch === '}') {
      if (bounded && depth === 0) return null;
      depth--;
      continue;
    }
    if (ch === needle) return { index: i, ch, depth };
  }
  return null;
}

interface Bracket {
  open: number;
  close: number;
}

/** The `(...)` / `[...]` pair that encloses `index`. */
function enclosingBracket(text: string, index: number): Bracket | null {
  const stack: number[] = [];
  for (let i = 0; i < index; i++) {
    const ch = text[i]!;
    if (ch === '"' || ch === "'" || ch === '`') { i = skipStringLiteral(text, i) - 1; continue; }
    if (ch === '(' || ch === '[') stack.push(i);
    else if (ch === ')' || ch === ']') stack.pop();
  }
  const open = stack[stack.length - 1];
  if (open === undefined) return null;
  return { open, close: matchBracket(text, open) };
}

/** Index of the bracket closing the one at `openIdx`. */
function matchBracket(text: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"' || ch === "'" || ch === '`') { i = skipStringLiteral(text, i) - 1; continue; }
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return text.length - 1;
}

export type ForKind = 'range' | 'range-step' | 'iterable' | 'dict' | 'unsupported';

export interface ForHeader {
  kind: ForKind;
  /**
   * The loop head without a trailing colon.
   *
   * There is no prelude: the initialiser is always evaluated inside `range()`,
   * because `range(start, bound)` evaluates `start` exactly once, before the
   * first iteration — the same guarantee a C-style `for` gives.
   */
  head: string;
}

const UNSUPPORTED_FOR = (cond: string): ForHeader => ({
  kind: 'unsupported',
  head: `# unsupported for (${cond})`,
});

/**
 * `i < n` is a *condition*; `range()` wants a *bound*.
 *
 * The test clause has to be turned into a bound before it can be handed to
 * `range`, otherwise the loop becomes `range(0, i < n)` — a TypeError at the
 * first comparison, and one that reads like valid code in review.
 */
function convertTestToBound(test: string, name: string, descending: boolean): string | null {
  const t = test.trim();
  const n = escapeRe(name);

  // A bound has to be a single expression. `i < n && flag` matched the `<`
  // pattern and produced `range(n && flag)`, which is not a bound at all.
  const capture = (op: string): string | null => {
    const m = new RegExp(`^${n}\\s*${op}\\s*([\\s\\S]+)$`).exec(t);
    const raw = m?.[1]?.trim();
    return raw && !/[&|]/.test(raw) ? raw : null;
  };

  // `range` is exclusive at the bound, so the operator decides the nudge:
  //   ascending  `i < n`  -> range(0, n)      `i <= n` -> range(0, n + 1)
  //   descending `i > 0`  -> range(n, 0, -1)  `i >= 0` -> range(n, -1, -1)
  //
  // The two-character operator is tried first on purpose: `<=` also satisfies
  // the `<` pattern, whose `\s*` simply steps over nothing and captures `= n`.
  const inclusive = capture(descending ? '>=' : '<=');
  if (inclusive !== null) return descending ? `${inclusive} - 1` : `${inclusive} + 1`;

  const exclusive = capture(descending ? '>' : '<');
  return exclusive;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** `for (i = 0; i < n; i += 1)` / `for (x of xs)` / `for (k in d)`. */
export function convertForHeader(raw: string): ForHeader {
  const cond = raw.trim();

  const cStyle = /^(?:let\s+|const\s+|var\s+)?([A-Za-z_]\w*)\s*=\s*([^;]+);\s*([^;]+);\s*([^;]+)$/.exec(cond);
  if (cStyle) {
    const [, name, init, test, update] = cStyle;
    // The update clause is a whole statement (`x += step`), so the stride has to
    // be read off its operator. `x += step` is a *runtime* value and becomes a
    // `range` step as-is; only its sign is needed here, to know the direction.
    const updateText = update!.trim();
    // Only a constant stride maps to `range`. The operator set is explicit
    // rather than a catch-all, because `i *= 2` and `i = next(i)` would
    // otherwise match a bare `=` and produce a range with a wrong step.
    const op = /^(?:[A-Za-z_]\w*\s*)?(\+\+|--|\+=|-\=)/.exec(updateText)?.[1];
    if (!op) return UNSUPPORTED_FOR(cond);
    const amount = /[-+]=\s*(.+)$/.exec(updateText)?.[1]?.trim();
    const descending = op === '--' || op === '-=';

    // A zero stride loops forever. Only a literal can be proven non-zero here;
    // a variable stride is passed through.
    if (amount !== undefined && /^[\d.]+$/.test(amount) && Number(amount) === 0) {
      return UNSUPPORTED_FOR(cond);
    }

    /** The `range` step, or null when the stride is exactly +1. */
    const stepArg = (): string | null => {
      if (op === '++') return null;
      if (op === '--') return '-1';
      if (amount === undefined) return descending ? '-1' : '1';
      if (amount === '1') return descending ? '-1' : null;
      return descending ? `-${amount}` : amount;
    };

    // The test's meaning depends on the direction: `i < n` bounds an ascending
    // loop, `i > 0` a descending one. Reading `i < n` as a bound for a `i--`
    // loop produced `range(0, n)` with step 1 — an infinite loop.
    const bound = convertTestToBound(test!, name!, descending);
    if (bound === null) return UNSUPPORTED_FOR(cond);

    // The initialiser goes inside `range()`, not in a prelude. `range(start,
    // bound)` evaluates `start` once before the first iteration, which is what
    // a C-style `for` guarantees — and a descending loop whose start lived
    // outside the call became `range(bound, -1)`, counting up and running the
    // body the wrong number of times.
    const rangeArgs = [init!.trim(), bound];
    const step = stepArg();
    if (step !== null) rangeArgs.push(step);

    return {
      kind: step === null ? 'range' : 'range-step',
      head: `for ${name} in range(${rangeArgs.join(', ')})`,
    };
  }

  const ofMatch = /^(?:let\s+|const\s+|var\s+)?([A-Za-z_]\w*)\s+of\s+([\s\S]+)$/.exec(cond);
  if (ofMatch) {
    return { kind: 'iterable', head: `for ${ofMatch[1]} in ${ofMatch[2]!.trim()}` };
  }

  const inMatch = /^(?:let\s+|const\s+|var\s+)?([A-Za-z_]\w*)\s+in\s+([\s\S]+)$/.exec(cond);
  if (inMatch) {
    return { kind: 'dict', head: `for ${inMatch[1]} in ${inMatch[2]!.trim()}` };
  }

  return UNSUPPORTED_FOR(cond);
}
