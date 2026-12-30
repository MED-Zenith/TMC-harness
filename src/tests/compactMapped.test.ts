import { describe, it, expect } from 'vitest';
import { buildLayeredRepoMapFromFiles } from '../indexer/layeredRepoMap.js';
import { parseMappedCompactProgram } from '../patch/compactMappedParser.js';

const map = buildLayeredRepoMapFromFiles('.', [
  { path: 'README.md', lang: 'md' },
  { path: 'src/a.py', lang: 'py' },
  { path: 'src/b.ts', lang: 'ts' },
]);

describe('v4 mapped compact program (+F A3)', () => {
  it('resolves the alias to path + lang and parses the body', () => {
    // sorted: README.md=A1, src/a.py=A2, src/b.ts=A3
    const src = '+F A3\nA=add\nA1\nA1.2=a:n,b:n\nA1.5=n\nA5.1=a + b';
    const r = parseMappedCompactProgram(src, map);
    expect(r.ok).toBe(true);
    expect(r.alias).toBe('A3');
    expect(r.path).toBe('src/b.ts');
    expect(r.lang).toBe('typescript');
    const fn: any = r.program!.nodes[0];
    expect(fn.parameters.map((p: any) => p.paramType)).toEqual(['number', 'number']);
  });

  it('+F NEW ph/lg creates a new file without a map alias', () => {
    const src = '+F NEW ph="public/x.py" lg="py"\nA=foo\nA1\nA5.1=1';
    const r = parseMappedCompactProgram(src, map);
    expect(r.ok).toBe(true);
    expect(r.isNewFile).toBe(true);
    expect(r.path).toBe('public/x.py');
    expect(r.lang).toBe('python');
  });

  it('unknown alias -> UNKNOWN_ALIAS diagnostic', () => {
    const r = parseMappedCompactProgram('+F Z9\nA=x\nA1\nA5.1=1', map);
    expect(r.ok).toBe(false);
    expect(r.diagnostics.some(d => d.code === 'UNKNOWN_ALIAS')).toBe(true);
  });

  it('no header -> MISSING_FILE_HEADER', () => {
    const r = parseMappedCompactProgram('A=x\nA1\nA5.1=1', map);
    expect(r.ok).toBe(false);
    expect(r.diagnostics.some(d => d.code === 'MISSING_FILE_HEADER')).toBe(true);
  });
});
