import { describe, it, expect } from 'vitest';
import { parse } from '../parser/index.js';
import { buildIr } from '../ir/index.js';
import { generate } from '../generator/index.js';
import { generatePython } from '../generator/index.js';

describe('TMC TS Generator', () => {
  it('should generate TS for function correctly', async () => {
    const ast = parse('fn sum(a:number,b:number):number { ret a + b }');
    const ir = buildIr(ast);
    const output = await generate(ir);

    expect(output).toContain('export function sum(a: number, b: number): number {');
    expect(output).toContain('return a + b;');
  });

  it('should generate TS for interface correctly', async () => {
    const ast = parse('intf User { id: string name: string }');
    const ir = buildIr(ast);
    const output = await generate(ir);

    expect(output).toContain('export interface User {');
    expect(output).toContain('id: string;');
    expect(output).toContain('name: string;');
  });

  it('should generate TS for type alias correctly', async () => {
    const ast = parse('type UserId = string');
    const ir = buildIr(ast);
    const output = await generate(ir);

    expect(output).toContain('export type UserId = string;');
  });

  it('should format code cleanly using pipeline', async () => {
    const ast = parse('fn test():void {}');
    const ir = buildIr(ast);
    const output = await generate(ir);

    expect(output).toBe('export function test() {}\n');
  });

  it('deterministik generator snapshot testi', async () => {
    const source = `
      fn calculateTotal(price:number,tax:number):number { ret price + tax }
      intf Order { id:string total:number }
      type Status = string
    `;
    const ast = parse(source);
    const ir = buildIr(ast);
    const output = await generate(ir);
    
    expect(output).toMatchSnapshot();
  });

  it('should generate Python for function DSL', () => {
    const ast = parse('fn add(a:number,b:number):number { ret a + b }');
    const ir = buildIr(ast);
    const output = generatePython(ir);

    expect(output).toBe('def add(a, b):\n    return a + b\n');
  });

  it('should generate Python main guard when IR has an entrypoint', () => {
    const ast = parse('fn main():void { ret }');
    const ir = buildIr({ ...ast, entrypoint: 'main' });
    const output = generatePython(ir);

    expect(output).toBe(
      'def main():\n' +
      '    return\n\n\n' +
      'if __name__ == "__main__":\n' +
      '    main()\n'
    );
  });

  it('should generate Python from typed body items when present', () => {
    const output = generatePython({
      diagnostics: [],
      program: {
        nodes: [{
          type: 'function',
          id: 'fn:main',
          name: 'main',
          parameters: [],
          returnType: 'any',
          body: 'legacy body should not be used',
          bodyItems: [
            { kind: 'statement', value: 'print("Hello")' },
            { kind: 'variable', name: 'result', value: 'add(1, 2)' },
            { kind: 'if', condition: 'result == 3', body: 'print("ok")' },
            { kind: 'return', expression: 'result' },
          ],
        }],
        entrypoint: 'main',
      },
    });

    expect(output).toBe(
      'def main():\n' +
      '    print("Hello")\n' +
      '    result = add(1, 2)\n' +
      '    if result == 3:\n' +
      '        print("ok")\n' +
      '    return result\n\n\n' +
      'if __name__ == "__main__":\n' +
      '    main()\n'
    );
  });
});
