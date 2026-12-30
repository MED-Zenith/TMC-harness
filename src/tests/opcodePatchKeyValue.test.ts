import { describe, it, expect } from 'vitest';
import { parseKeyValuePairs } from '../patch/opcodePatchParser.js';

/**
 * Regression: an unquoted value used to stop at the first space, so
 * `cond=n < 0 body="return 0"` parsed as `cond: "n"` and lost both the rest of
 * the condition and the body. A real model emitted exactly that and the patch
 * silently became `if (n) { ; }`.
 */
describe('parseKeyValuePairs unquoted values', () => {
  it('runs to the next key= boundary, not the next space', () => {
    const r = parseKeyValuePairs('cond=n < 0 body="return 0"');
    expect(r['cond']).toBe('n < 0');
    expect(r['body']).toBe('return 0');
  });

  it('keeps operators and comparisons intact', () => {
    const r = parseKeyValuePairs("cond=n === 0 body=\"return 'none'\"");
    expect(r['cond']).toBe('n === 0');
    expect(r['body']).toBe("return 'none'");
  });

  it('handles a multi-word expression as the last pair', () => {
    const r = parseKeyValuePairs('expr=user === null ? String() : user.name');
    expect(r['expr']).toBe("user === null ? String() : user.name");
  });

  it('still handles a bare value with no spaces', () => {
    expect(parseKeyValuePairs('expr=result')).toEqual({ expr: 'result' });
  });

  it('does not mistake an assignment inside a value for a new key', () => {
    // `x = 1` inside the value must not terminate the value.
    const r = parseKeyValuePairs('init=x = 1 count=2');
    expect(r['init']).toBe('x = 1');
    expect(r['count']).toBe('2');
  });

  it('preserves quoted values containing = signs', () => {
    const r = parseKeyValuePairs('body="return a === b" extra=1');
    expect(r['body']).toBe('return a === b');
    expect(r['extra']).toBe('1');
  });

  it('trims surrounding whitespace from unquoted values', () => {
    expect(parseKeyValuePairs('a=1 b=2  c=3')).toEqual({ a: '1', b: '2', c: '3' });
  });
});
