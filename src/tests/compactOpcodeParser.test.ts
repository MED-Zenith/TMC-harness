import { describe, expect, it } from 'vitest';
import { buildIr } from '../ir/irBuilder.js';
import { generatePython } from '../generator/pythonGenerator.js';
import { isCompactOpcodeDsl, parseCompactOpcodeDsl } from '../parser/compactOpcodeParser.js';

describe('compact opcode DSL', () => {
  it('accepts parameters numbered sequentially, not only a repeated slot 2', () => {
    // The documented form repeats slot 2 (`A1.2=a:n`, `A1.2=b:n`), but models
    // commonly number parameters one after another. Rejecting `A1.3` turned a
    // correct +FILE patch into INVALID_CREATE_FILE_DSL.
    const source = `A=mean
A1
A1.2=a:n
A1.3=b:n
A5.1=(a+b)/2`;

    const ast = parseCompactOpcodeDsl(source);
    expect(ast.diagnostics.filter(d => d.severity === 'error')).toHaveLength(0);
    const node = ast.nodes[0] as { name: string; parameters: { name: string }[] };
    expect(node.name).toBe('mean');
    expect(node.parameters.map(p => p.name)).toEqual(['a', 'b']);

    const py = generatePython(buildIr(ast));
    expect(py).toContain('def mean(a, b):');
  });

  it('parses minimal function intent and generates Python', () => {
    const source = `A=add
A1
A1.2=a:number
A1.2=b:number
A5.1=a+b`;

    expect(isCompactOpcodeDsl(source)).toBe(true);

    const ast = parseCompactOpcodeDsl(source);
    expect(ast.diagnostics).toHaveLength(0);
    expect(ast.nodes[0]).toMatchObject({
      type: 'function',
      name: 'add',
      returnType: 'number',
      body: 'ret a+b',
      bodyItems: [{ kind: 'return', expression: 'a+b' }],
    });

    const ir = buildIr(ast);
    expect(ir.diagnostics).toHaveLength(0);
    expect(ir.program.nodes[0]).toMatchObject({
      bodyItems: [{ kind: 'return', expression: 'a+b' }],
    });
    expect(generatePython(ir)).toBe('def add(a, b):\n    return a+b\n');
  });

  it('parses v1 statements, variables, if blocks, and main entrypoint', () => {
    const source = `A=main
A1
A1.6=print("Hello")
A4#1.1=result
A4#1.2=add(1, 2)
A3#1.1=result == 3
A3#1.2=print("ok")
A5.1=result
@main=A`;

    const ast = parseCompactOpcodeDsl(source);
    expect(ast.diagnostics).toHaveLength(0);
    expect(ast.entrypoint).toBe('main');
    expect(ast.nodes[0]).toMatchObject({
      type: 'function',
      name: 'main',
      body: 'print("Hello")\nresult = add(1, 2)\nif result == 3:\n    print("ok")\nret result',
      bodyItems: [
        { kind: 'statement', value: 'print("Hello")' },
        { kind: 'variable', name: 'result', value: 'add(1, 2)' },
        { kind: 'if', condition: 'result == 3', body: 'print("ok")' },
        { kind: 'return', expression: 'result' },
      ],
    });

    const ir = buildIr(ast);
    expect(ir.program.nodes[0]).toMatchObject({
      bodyItems: [
        { kind: 'statement', value: 'print("Hello")' },
        { kind: 'variable', name: 'result', value: 'add(1, 2)' },
        { kind: 'if', condition: 'result == 3', body: 'print("ok")' },
        { kind: 'return', expression: 'result' },
      ],
    });
    expect(generatePython(ir)).toBe(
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

  it('accepts unnumbered variable and if sugar as #1', () => {
    const source = `A=main
A1
A4.1=result
A4.2=1
A3.1=result == 1
A3.2=print("ok")`;

    const ast = parseCompactOpcodeDsl(source);
    expect(ast.diagnostics).toHaveLength(0);
    const node = ast.nodes[0];
    expect(node?.type).toBe('function');
    if (node?.type === 'function') {
      expect(node.body).toBe('result = 1\nif result == 1:\n    print("ok")');
    }
  });

  it('reports targeted diagnostics for missing variable and if fields', () => {
    const ast = parseCompactOpcodeDsl(`A=main
A1
A4#1.1=result
A3#1.1=result == 1`);

    expect(ast.diagnostics.some(d => d.code === 'MISSING_VARIABLE_VALUE')).toBe(true);
    expect(ast.diagnostics.some(d => d.code === 'MISSING_IF_BODY')).toBe(true);
  });

  it('reports targeted diagnostics for unsupported compact opcodes', () => {
    const ast = parseCompactOpcodeDsl(`A=main
A1
A2.1=+1
A3#1.4=print("not a field")
+EXECUTE entry=A
A1.6=import os`);

    // A2 without a slot number is still the unsupported form; the loop opcode
    // itself (A2#n.k=) is supported now.
    expect(ast.diagnostics.some(d => d.code === 'UNSUPPORTED_COMPACT_OPCODE_LOOP')).toBe(true);
    // If fields stop at .3 (else); a fourth field is genuinely unsupported.
    expect(ast.diagnostics.some(d => d.code === 'UNSUPPORTED_COMPACT_OPCODE_IF_BRANCH')).toBe(true);
    expect(ast.diagnostics.some(d => d.code === 'FORBIDDEN_COMPACT_OPCODE_EXECUTE')).toBe(true);
    expect(ast.diagnostics.some(d => d.code === 'UNSUPPORTED_COMPACT_STATEMENT')).toBe(true);
  });

  it('treats A3#1.3 as the else branch, not as an error', () => {
    const ast = parseCompactOpcodeDsl(`A=grade
A1
A1.2=n:number
A3#1.1=n > 0
A3#1.2=return 1
A3#1.3=return -1`);

    expect(ast.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
    const fn = ast.nodes[0] as { bodyItems: Array<{ kind: string; elseBody?: string }> };
    expect(fn.bodyItems.find(i => i.kind === 'if')?.elseBody).toBe('return -1');
  });

  it('reports unknown main entrypoint alias', () => {
    const ast = parseCompactOpcodeDsl(`A=main
A1
@main=B`);

    expect(ast.diagnostics.some(d => d.code === 'UNKNOWN_ENTRYPOINT_ALIAS')).toBe(true);
  });

  it('reports a repeated non-repeatable slot key instead of resolving it last-wins', () => {
    // Regression: a model packing two declarations into `A2#1.1` lost the first one
    // silently and the emitted code then referenced an undeclared variable.
    const ast = parseCompactOpcodeDsl(`A=buildStrCounts
A1
A1.2=s:string
A1.2=n:number
A2#1.1=result=""
A2#1.1=c=0
A2#1.2=c<n
A2#1.3=c+=1
A2#1.4=result+=s
A5.1=result`);

    const codes = ast.diagnostics.filter(d => d.severity === 'error').map(d => d.code);
    expect(codes.filter(c => c === 'DUPLICATE_COMPACT_SLOT')).toHaveLength(1);
  });

  it('lets parameter, statement and loop-body slots repeat', () => {
    // `A2#1.4` written twice appends a second body statement; a runtime-verified
    // approved record relies on it, so it must not be diagnosed.
    const ast = parseCompactOpcodeDsl(`A=f
A1
A1.2=a:number
A1.2=b:number
A1.6=print(a)
A1.6=print(b)
A2#1.1=i = 0
A2#1.2=i < a
A2#1.3=i += 1
A2#1.4=b += 1
A2#1.4=b += 2
A5.1=a+b`);

    expect(ast.diagnostics.filter(d => d.severity === 'error')).toHaveLength(0);
  });
});
