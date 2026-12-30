import { describe, it, expect } from 'vitest';
import { renderPythonBody } from '../generator/pythonGenerator.js';
import { convertForHeader, convertTernary, findTopLevel, unwrapParens } from '../generator/pyControlFlow.js';

/**
 * The Python generator used to run a statement split in one pass, convert
 * control-flow headers in a second, and convert them *again* in a third. Each
 * pass disagreed with the others about who owned the `:` and the `;`, so:
 *
 *   - `if n > 0 {`    became `if n > 0::`   (colon appended twice)
 *   - `for (i=0;...)` became three fragments (split before conversion)
 *   - `else`          lost its block
 *   - `ret a ? b : c` became `-1 if return a else 1` (branches swapped)
 *
 * The cases below pin each of those to the exact construct that broke it.
 */

const noop = (s: string): string => s;

describe('Python control-flow conversion', () => {
  it('emits exactly one colon after an if header', () => {
    expect(renderPythonBody('if (n > 0) { ret 1 }', 1)).toContain('if n > 0:');
    expect(renderPythonBody('if (n > 0) { ret 1 }', 1)).not.toContain('::');
  });

  it('keeps the else block instead of reporting it unsupported', () => {
    const out = renderPythonBody("if (n > 0) { ret 'pos' } else { ret 'neg' }", 1);
    expect(out).toBe("    if n > 0:\n        return 'pos'\n    else:\n        return 'neg'");
  });

  it('folds else-if into a single elif chain', () => {
    const out = renderPythonBody('if (a) { ret 1 } else if (b) { ret 2 } else { ret 3 }', 1);
    expect(out).toContain('elif b:');
    expect(out).toContain('else:');
    expect(out).not.toContain('unsupported');
  });

  it('keeps a C-style for header in one piece', () => {
    const out = renderPythonBody('v:t = 0; for (c:i = 0; i < n; i += 1) { c:t = t + i } ret t', 1);
    expect(out).toContain('for i in range(0, n):');
    expect(out).toContain('return t');
  });

  it('converts the loop test into a range bound, not a condition', () => {
    // `range(0, i < n)` compiles and looks right but raises TypeError on the
    // first comparison, so the bound conversion has to be pinned.
    expect(convertForHeader('i = 0; i < n; i++')).toEqual({
      kind: 'range',
      head: 'for i in range(0, n)',
    });
  });

  it('keeps a non-literal initialiser inside the range call', () => {
    // `range(start, bound)` evaluates `start` once, before the first
    // iteration, which is the guarantee a C-style `for` gives.
    expect(convertForHeader('i = step(); i < n; i++').head).toBe('for i in range(step(), n)');
  });

  it('keeps the start as the first argument of a descending range', () => {
    // Regression: the start moved out to a prelude, so `range(bound, -1)`
    // counted *up* from the bound. For `i = len(xs) - 1; i >= 0; i--` that is
    // zero iterations and the function silently does nothing.
    expect(convertForHeader('i = len(xs) - 1; i >= 0; i--').head).toBe(
      'for i in range(len(xs) - 1, 0 - 1, -1)',
    );
  });

  it('preserves the step of a strided loop', () => {
    expect(convertForHeader('i = 0; i < n; i += 2').head).toBe('for i in range(0, n, 2)');
    expect(convertForHeader('i = 10; i > 0; i -= 2').head).toBe('for i in range(10, 0, -2)');
  });

  it('keeps a descending loop descending', () => {
    // Regression: `i--` was treated as step 1, so a descending loop became
    // `range(n, 0)` — ascending, and it never terminates.
    expect(convertForHeader('i = 10; i > 0; i--').head).toBe('for i in range(10, 0, -1)');
  });

  it('passes a variable stride through to range', () => {
    // `x += step` is the real shape in JJR (grid drawing). The stride is a
    // runtime value, so it has to survive as the step argument.
    expect(convertForHeader('x = 0; x <= W; x += step').head).toBe('for x in range(0, W + 1, step)');
  });

  it('nudges the bound for an inclusive comparison', () => {
    // `<=` also satisfies the `<` pattern, whose `\s*` steps over nothing and
    // captures `= n` — that produced `range(0, = n)`.
    expect(convertForHeader('i = 0; i <= n; i++').head).toBe('for i in range(0, n + 1)');
    expect(convertForHeader('i = 10; i >= 0; i--').head).toBe('for i in range(10, 0 - 1, -1)');
  });

  it('refuses a loop whose test is not a simple bound', () => {
    // `i % 2 == 0` cannot become a range(); emitting one would silently change
    // how many times the body runs.
    expect(convertForHeader('i = 0; i % 2 == 0; i += 1').kind).toBe('unsupported');
    // `i < n && flag` used to match the `<` pattern and yield `range(n && flag)`.
    expect(convertForHeader('i = 0; i < n && flag; i += 1').kind).toBe('unsupported');
  });

  it('refuses a stride it cannot express', () => {
    // `i *= 2` and `i = next(i)` are not constant strides; a `range()` would
    // change how many times the body runs.
    expect(convertForHeader('i = 0; i < n; i *= 2').kind).toBe('unsupported');
    expect(convertForHeader('i = 0; i < n; i = next(i)').kind).toBe('unsupported');
    // A literal zero stride never terminates.
    expect(convertForHeader('i = 0; i < n; i += 0').kind).toBe('unsupported');
  });

  it('nests loops at increasing depth', () => {
    const out = renderPythonBody(
      'v:k = 0; for (c:i = 0; i < 3; i += 1) { for (c:j = 0; j < 3; j += 1) { c:k = k + 1 } } ret k',
      1,
    );
    expect(out).toContain('    for i in range(0, 3):\n        for j in range(0, 3):\n            k = k + 1');
  });

  it('keeps an if inside a loop at the loop body level', () => {
    const out = renderPythonBody('v:s = 0; for (c:x of xs) { if (x > 0) { c:s = s + x } } ret s', 1);
    expect(out).toContain('for x in xs:\n        if x > 0:\n            s = s + x');
  });

  it('refuses switch rather than running every branch', () => {
    const out = renderPythonBody("switch (n) { case 1: ret 'a'; default: ret 'b' }", 1);
    expect(out).toContain('# unsupported: switch (n)');
    expect(out).not.toContain("return 'a'");
  });

  it('leaves braces inside a string literal alone', () => {
    expect(renderPythonBody("ret 'a{b}c'", 1)).toContain("return 'a{b}c'");
  });
});

describe('Python ternary conversion', () => {
  it('keeps `ret` out of the condition', () => {
    // `ret a ? b : c` was rewritten as `-1 if return a else 1`: the statement
    // keyword was swallowed as the condition and the branches were swapped.
    expect(renderPythonBody('ret n > 0 ? 1 : -1', 1).replace(/\s+/g, ' ').trim()).toBe(
      'return 1 if n > 0 else -1',
    );
  });

  it('folds the inner ternary first when nested', () => {
    expect(convertTernary('n > 10 ? 2 : n > 0 ? 1 : 0', s => s.replace(/\s+/g, ' ').trim())).toBe(
      '2 if n > 10 else 1 if n > 0 else 0',
    );
  });

  it('converts a ternary nested inside a call, keeping the parens', () => {
    // Regression: `max(a, 1 if n > 0 else -1)` — the depth-0 comma was read as
    // a ternary separator, swallowing the first argument.
    expect(convertTernary('max(a, n > 0 ? 1 : -1)', s => s.replace(/\s+/g, ' ').trim())).toBe(
      'max(a,1 if n > 0 else -1)',
    );
  });

  it('does not treat a comma-separated argument list as a ternary', () => {
    expect(convertTernary('g(h(1, 2), 3)', s => s.replace(/\s+/g, ' ').trim())).toBe('g(h(1, 2), 3)');
  });

  it('leaves a `?` inside a string literal untouched', () => {
    expect(convertTernary("'a?b'", noop)).toBe("'a?b'");
  });
});

describe('Python expression helpers', () => {
  it('unwraps only parens that enclose the whole expression', () => {
    expect(unwrapParens('(n > 0)')).toBe('n > 0');
    expect(unwrapParens('(a + b) * c')).toBe('(a + b) * c');
  });

  it('finds a top-level mark without tripping on nested ones', () => {
    // Only depth 0 counts, so a comma inside `f(...)` is not a split point.
    expect(findTopLevel('f(a, b)', ',')).toBe(-1);
    expect(findTopLevel('a, b', ',')).toBe(1);
  });
});

describe('JavaScript members have no Python spelling', () => {
  it('rewrites .length as len()', () => {
    // Regression: `xs.length` was emitted verbatim, so every translated
    // function died on its first line with
    // `AttributeError: 'list' object has no attribute 'length'`.
    expect(renderPythonBody('ret tasks.length', 1)).toContain('return len(tasks)');
    expect(renderPythonBody('ret a.b.length', 1)).toContain('return len(a.b)');
  });

  it('rewrites splice as a deletion', () => {
    // `tasks.splice(i, 1)` inside a reverse loop is the JJR cleanup pattern.
    expect(renderPythonBody('tasks.splice(i, 1);', 1)).toContain('del tasks[i:i + 1]');
    expect(renderPythonBody('tasks.splice(0);', 1)).toContain('del tasks[0:0 + 1]');
  });

  it('leaves splice alone when its value is returned', () => {
    // `del` is a statement, so a returned splice cannot be translated. Leaving
    // it intact fails loudly at runtime; rewriting it would return `None`.
    expect(renderPythonBody('ret tasks.splice(0, 1)', 1)).toContain('return tasks.splice(0, 1)');
  });
});
