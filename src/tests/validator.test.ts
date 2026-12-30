import { describe, it, expect } from 'vitest';
import { parse } from '../parser/index.js';
import { validate } from '../validator/index.js';

describe('TMC Validator', () => {
  it('should validate correctly for valid programs', () => {
    const ast = parse('fn sum(a:number,b:number):number { ret a + b }');
    const result = validate(ast);
    expect(result.valid).toBe(true);
    expect(result.diagnostics).toHaveLength(0);
  });

  it('should flag duplicate parameter names in function', () => {
    const ast = parse('fn test(a:number,a:string):void { ret }');
    const result = validate(ast);
    expect(result.valid).toBe(false);
    expect(result.diagnostics.some(d => d.code === 'DUPLICATE_PARAMETER')).toBe(true);
  });

  it('should flag duplicate properties in interface', () => {
    const ast = parse('intf User { id: string id: number }');
    const result = validate(ast);
    expect(result.valid).toBe(false);
    expect(result.diagnostics.some(d => d.code === 'DUPLICATE_PROPERTY')).toBe(true);
  });

  it('should flag reserved keyword used as names', () => {
    const ast = parse('fn class():void { ret }');
    const result = validate(ast);
    expect(result.valid).toBe(false);
    expect(result.diagnostics.some(d => d.code === 'RESERVED_KEYWORD_AS_NAME')).toBe(true);
  });

  it('should flag missing return statement for non-void function', () => {
    const ast = parse('fn sum(a:number):number { 1 + 2 }');
    const result = validate(ast);
    expect(result.valid).toBe(false);
    expect(result.diagnostics.some(d => d.code === 'MISSING_RETURN')).toBe(true);
  });

  it('should not mistake identifiers containing "ret" for a return statement', () => {
    // Regression: `body.includes('ret')` matched `retried`, `secret`, `caret`, ...
    for (const name of ['retried', 'secret', 'pret', 'caret']) {
      const ast = parse(`fn compute(a:number):number { c:${name} = add(1, 2) }`);
      const result = validate(ast);
      expect(
        result.diagnostics.some(d => d.code === 'MISSING_RETURN'),
        `expected MISSING_RETURN for '${name}'`,
      ).toBe(true);
    }
  });

  it('should not flag UNSUPPORTED_COMPLEX_LOGIC for identifiers like "before"', () => {
    const ast = parse('fn f(a:number):void { c:before = 1 }');
    const result = validate(ast);
    expect(result.diagnostics.some(d => d.code === 'UNSUPPORTED_COMPLEX_LOGIC')).toBe(false);
  });
});
