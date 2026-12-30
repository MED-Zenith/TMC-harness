import { describe, it, expect } from 'vitest';
import { parseOpcodePatch } from '../patch/opcodePatchParser.js';

/**
 * The block form of +FILE avoids the escaped-newline wire format:
 *
 *   +FILE path="ops.py" lang="python"
 *     A=op_add
 *     A1
 *     A5.1=a+b
 *
 * It is cheaper in tokens and, unlike the inline `dsl="a\nb"` form, it survives
 * a model emitting a real newline instead of the two-character escape.
 */
describe('+FILE block form', () => {
  it('parses a header line followed by compact opcodes', () => {
    const input = [
      '+FILE path="ops.py" lang="python"',
      '  A=op_add',
      '  A1',
      '  A1.2=a:number',
      '  A1.2=b:number',
      '  A5.1=a+b',
      '  B=op_sub',
      '  B1',
      '  B1.2=a:number',
      '  B1.2=b:number',
      '  B5.1=a-b',
    ].join('\n');

    const res = parseOpcodePatch(input);
    expect(res.diagnostics).toEqual([]);
    expect(res.patches).toHaveLength(1);
    const p = res.patches[0] as never as { kind: string; path: string; lang: string; dsl: string };
    expect(p.kind).toBe('create_file');
    expect(p.path).toBe('ops.py');
    expect(p.lang).toBe('python');
    expect(p.dsl).toBe(
      [
        'A=op_add', 'A1', 'A1.2=a:number', 'A1.2=b:number', 'A5.1=a+b',
        'B=op_sub', 'B1', 'B1.2=a:number', 'B1.2=b:number', 'B5.1=a-b',
      ].join('\n'),
    );
  });

  it('keeps a literal double quote in an opcode without escaping', () => {
    const res = parseOpcodePatch(
      ['+FILE path="v.py" lang="python"', '  A=is_email', '  A1', '  A1.2=v:string', '  A5.1="@" in v'].join('\n'),
    );
    expect(res.diagnostics).toEqual([]);
    expect((res.patches[0] as never as { dsl: string }).dsl).toContain('A5.1="@" in v');
  });

  it('infers lang from the path when lang= is omitted', () => {
    const res = parseOpcodePatch(['+FILE path="a.ts"', '  A=f', '  A1', '  A5.1=1'].join('\n'));
    expect(res.diagnostics).toEqual([]);
    expect((res.patches[0] as never as { lang: string }).lang).toBe('typescript');
  });

  it('stops the block at the next patch and parses that too', () => {
    const res = parseOpcodePatch(
      ['+FILE path="a.py" lang="python"', '  A=f', '  A1', '  A5.1=1', '[A.F1.R1 expr=result]'].join('\n'),
    );
    expect(res.diagnostics).toEqual([]);
    expect(res.patches).toHaveLength(2);
    expect(res.patches[0]!.kind).toBe('create_file');
    expect(res.patches[1]!.kind).toBe('update_node');
  });

  it('reports a header with no dsl and no body', () => {
    const res = parseOpcodePatch('+FILE path="a.py" lang="python"');
    expect(res.patches).toHaveLength(0);
    expect(res.diagnostics.some(d => d.severity === 'error')).toBe(true);
  });

  it('reports a missing path', () => {
    const res = parseOpcodePatch('+FILE lang="python"\n  A=f\n  A1');
    expect(res.patches).toHaveLength(0);
    expect(res.diagnostics.some(d => d.message.includes('path='))).toBe(true);
  });

  it('rejects an unsupported lang', () => {
    // ruby is a supported v3 language now; use a genuinely unknown lang keyword
    const res = parseOpcodePatch('+FILE path="a.zzz" lang="klingon"\n  A=f');
    expect(res.patches).toHaveLength(0);
    expect(res.diagnostics.some(d => d.message.includes('lang='))).toBe(true);
  });
});

describe('+FILE legacy bracketed form remains supported', () => {
  it('parses the inline dsl= form', () => {
    const res = parseOpcodePatch(
      '[+FILE path="add.py" lang="python" dsl="A=add\\nA1\\nA1.2=a:number\\nA1.2=b:number\\nA5.1=a+b"]',
    );
    expect(res.diagnostics).toEqual([]);
    expect(res.patches).toHaveLength(1);
    expect((res.patches[0] as never as { dsl: string }).dsl).toBe(
      'A=add\nA1\nA1.2=a:number\nA1.2=b:number\nA5.1=a+b',
    );
  });
});
