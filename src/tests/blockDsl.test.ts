import { describe, it, expect } from 'vitest';
import { parseBlockDsl } from '../parser/blockDslParser.js';

describe('v5 block DSL (girinti + tek harf op)', () => {
  it('parses +F 1/orderService.ts + Lg:ts + #1 + indented body', () => {
    const src = [
      '+F 1/orderService.ts',
      'Lg:ts',
      '#1',
      '  add(a:n,b:n)->n',
      '  r=a+b',
      '  R r',
    ].join('\n');
    const r = parseBlockDsl(src);
    expect(r.ok).toBe(true);
    expect(r.file?.lang).toBe('ts');
    const fn: any = r.program.nodes[0];
    expect(fn.name).toBe('add');
    expect(fn.parameters).toEqual([{ name: 'a', paramType: 'number' }, { name: 'b', paramType: 'number' }]);
    expect(fn.returnType).toBe('number');
    expect(fn.bodyItems.map((x: any) => x.kind)).toEqual(['variable', 'return']);
    expect(fn.bodyItems[1].expression).toBe('r');
  });

  it('parses two subsequent if blocks with indentation', () => {
    const src = [
      '+F 1/x.py',
      '#1',
      '  clamp(x:n,lo:n,hi:n)->n',
      '  r=x',
      '  I x<lo',
      '    r=lo',
      '  I x>hi',
      '    r=hi',
      '  R r',
    ].join('\n');
    const r = parseBlockDsl(src);
    expect(r.ok).toBe(true);
    const fn: any = r.program.nodes[0];
    expect(fn.returnType).toBe('number');
    const ifs = fn.bodyItems.filter((x: any) => x.kind === 'if');
    expect(ifs.length).toBe(2);
    expect(ifs[0].condition).toBe('x<lo');
    expect(ifs[0].body.replace(/\s/g, '')).toBe('r=lo');
  });

  it('parses else branches', () => {
    const src = ['+F 1/x.py', '#1', '  f(x:n)->n', '  I x<0', '    R 0', '  E', '    R x'].join('\n');
    const r = parseBlockDsl(src);
    expect(r.ok).toBe(true);
    const fn: any = r.program.nodes[0];
    const ifItem: any = fn.bodyItems.find((x: any) => x.kind === 'if');
    expect(ifItem.body).toBe('return 0');
    expect(ifItem.elseBody).toBe('return x');
  });

  it('parses for loops (F i=1;i<=n;i+=1)', () => {
    const src = ['+F 1/x.ts', '#1', '  sum(n:n)->n', '  r=0', '  F i=1;i<=n;i+=1', '    r=r+i', '  R r'].join('\n');
    const r = parseBlockDsl(src);
    expect(r.ok).toBe(true);
    const fn: any = r.program.nodes[0];
    const loop: any = fn.bodyItems.find((x: any) => x.kind === 'for');
    expect(loop.condition).toBe('i<=n');
    expect(loop.body.map((s: string) => s.replace(/\s/g, ''))).toEqual(['r=r+i']);
  });

  it('supports multiple functions #1 #2 and the name from the signature line', () => {
    const src = ['+F 2/util.ts', '#1', '  a():n', '  R 1', '#2', '  b():n', '  R 2'].join('\n');
    const r = parseBlockDsl(src);
    expect(r.ok).toBe(true);
    expect(r.program.nodes.map((n: any) => n.name)).toEqual(['a', 'b']);
  });

  it('unknown line is reported as INVALID_BLOCK_LINE', () => {
    const r = parseBlockDsl(['+F 1/x.py', '#1', '  f()->n', '  Z ???'].join('\n'));
    expect(r.program.diagnostics.some(d => d.code === 'INVALID_BLOCK_LINE')).toBe(true);
  });
});
