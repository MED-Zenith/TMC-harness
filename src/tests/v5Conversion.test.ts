import { describe, it, expect } from 'vitest';
import { parseCompactOpcodeDsl } from '../parser/compactOpcodeParser.js';
import { parseBlockDsl } from '../parser/blockDslParser.js';
import { programToV5, codesEqual } from '../parser/v5Encoder.js';

const V3_SAMPLE = `A=tallyQueueResult
A1
A1.2=a:number
A1.2=b:number
A1.5=number
A5.1=(a + b) / 5`;

const V3_COMPLEX = `A=clampValue
A1
A1.2=x:number
A1.2=lo:number
A1.2=hi:number
A1.5=number
A4#1.1=r
A4#1.2=x
A3#1.1=x < lo
A3#1.2=r = lo
A3#2.1=x > hi
A3#2.2=r = hi
A5.1=r
B=applyRate
B1
B1.2=amount:number
B1.2=rate:number
B1.5=number
B4#1.1=t
B4#1.2=amount * rate / 100
B5.1=amount + t`;

describe('v3 -> v5 block DSL conversion (deterministic, no LLM)', () => {
  it('converts the simple record into v5 with +F 1/<file> and #1 block', () => {
    const prog = parseCompactOpcodeDsl(V3_SAMPLE);
    const v5 = programToV5(prog, '1/tallyQueueResult.py');
    expect(v5).toContain('+F 1/tallyQueueResult.py');
    expect(v5).toContain('#1');
    expect(v5).toContain('tallyQueueResult(a:n,b:n)->n');
    expect(v5).toContain('R (a + b) / 5');
    // round-trip: the v5 text parses with the block parser back to the same function
    const back = parseBlockDsl(v5);
    expect(back.ok).toBe(true);
    const fn: any = back.program.nodes[0];
    expect(fn.name).toBe('tallyQueueResult');
    expect(fn.parameters.map((p: any) => p.paramType)).toEqual(['number', 'number']);
    expect(fn.returnType).toBe('number');
  });

  it('converts the complex record with two functions and control flow', () => {
    const prog = parseCompactOpcodeDsl(V3_COMPLEX);
    const v5 = programToV5(prog, '1/charge.ts');
    expect(v5).toContain('#1');
    expect(v5).toContain('#2');
    expect(v5).toContain('I x < lo');
    expect(v5).toContain('  I x > hi');
    const back = parseBlockDsl(v5);
    expect(back.ok).toBe(true);
    expect(back.program.nodes.length).toBe(2);
    // v3 and v5 produce the same body items
    const a: any = prog.nodes[0];
    const b: any = back.program.nodes[0];
    expect(b.bodyItems.length).toBe(a.bodyItems.length);
    expect(b.bodyItems.filter((x: any) => x.kind === 'if').length).toBe(2);
  });

  it('codesEqual normalises whitespace and CRLF', () => {
    expect(codesEqual('def f():\n    return 1\n', 'def f():\r\n    return 1  ')).toBe(true);
    expect(codesEqual('a', 'b')).toBe(false);
  });
});
