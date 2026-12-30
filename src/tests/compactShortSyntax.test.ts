import { describe, it, expect } from 'vitest';
import { parseCompactOpcodeDsl, normalizeShortType, splitCompactHeader } from '../parser/compactOpcodeParser.js';

describe('v4 short type dictionary', () => {
  it('maps n/s/b/i/v/a to long type names and passes long forms through', () => {
    expect(normalizeShortType('n')).toBe('number');
    expect(normalizeShortType('s')).toBe('string');
    expect(normalizeShortType('b')).toBe('boolean');
    expect(normalizeShortType('i')).toBe('int');
    expect(normalizeShortType('v')).toBe('void');
    expect(normalizeShortType('a')).toBe('any');
    expect(normalizeShortType('number')).toBe('number');
    expect(normalizeShortType('list[n]')).toBe('list[number]');
    expect(normalizeShortType('dict[s,n]')).toBe('dict[string,number]');
  });
});

describe('v4 splitCompactHeader (+F)', () => {
  it('extracts alias only', () => {
    const r = splitCompactHeader('+F A1\nA=foo\nA1\nA5.1=1');
    expect(r.alias).toBe('A1');
    expect(r.newFile).toBeUndefined();
    expect(r.body.startsWith('A=foo')).toBe(true);
  });
  it('extracts NEW file with ph/lg', () => {
    const r = splitCompactHeader('+F NEW ph="src/x.py" lg="py"\nA=foo\nA5.1=1');
    expect(r.alias).toBeUndefined();
    expect(r.newFile).toEqual({ path: 'src/x.py', lang: 'py' });
  });
  it('keeps legacy +FILE untouched', () => {
    const src = '+FILE path="x.py" lang="python"\nA=foo\nA5.1=1';
    const r = splitCompactHeader(src);
    expect(r.body).toBe(src);
    expect(r.alias).toBeUndefined();
  });
});

describe('v4 compact DSL parsing', () => {
  it('parses short types in params and return type', () => {
    const src = 'A=add\nA1\nA1.2=a:n\nA1.2=b:n\nA1.5=n\nA5.1=a + b';
    const prog = parseCompactOpcodeDsl(src);
    const fn = prog.nodes[0] as any;
    expect(fn.parameters).toEqual([
      { name: 'a', paramType: 'number' },
      { name: 'b', paramType: 'number' },
    ]);
    expect(fn.returnType).toBe('number');
  });

  it('parses one-line param lists: A1.2=a:n,b:s', () => {
    const src = 'A=greet\nA1\nA1.2=name:s,tag:n\nA1.5=s\nA5.1=name';
    const prog = parseCompactOpcodeDsl(src);
    const fn = prog.nodes[0] as any;
    expect(fn.parameters).toEqual([
      { name: 'name', paramType: 'string' },
      { name: 'tag', paramType: 'number' },
    ]);
  });

  it('still parses the v3 legacy long forms unchanged', () => {
    const src = 'A=add\nA1\nA1.2=a:number\nA1.2=b:number\nA1.5=number\nA5.1=(a + b) / 2';
    const prog = parseCompactOpcodeDsl(src);
    const fn = prog.nodes[0] as any;
    expect(fn.parameters.map((p: any) => p.paramType)).toEqual(['number', 'number']);
    expect(fn.returnType).toBe('number');
  });
});
