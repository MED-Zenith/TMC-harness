import { describe, it, expect } from 'vitest';
import { parseCompactOpcodeDsl } from '../parser/compactOpcodeParser.js';
import { buildIr } from '../ir/irBuilder.js';
import { generate } from '../generator/tsGenerator.js';
import { generateJs } from '../generator/jsGenerator.js';
import { generateCSharp } from '../generator/csharpGenerator.js';
import { generateJava } from '../generator/javaGenerator.js';
import { generatePython, renderPythonBody } from '../generator/pythonGenerator.js';
import { parse } from '../parser/parser.js';

function irFromCompact(dsl: string) {
  const ast = parseCompactOpcodeDsl(dsl);
  expect(ast.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
  return buildIr({ nodes: ast.nodes, diagnostics: ast.diagnostics } as never);
}

describe('Compact opcode DSL -> TypeScript', () => {
  it('emits a real if block, not a Python-style `if cond:`', async () => {
    // Regression: compact `if` items were rendered into the legacy body text as
    // `if <cond>:` (Python), and the TS generator only ever read that text,
    // producing `if !user:` which does not compile.
    const ir = irFromCompact(
      ['A=f', 'A1', 'A1.2=user:string', 'A3#1.1=!user', "A3#1.2=throw new Error('x')"].join('\n'),
    );
    const ts = await generate(ir);

    expect(ts).toContain('if (!user) {');
    expect(ts).toMatch(/throw new Error\(["']x["']\);/);
    expect(ts).not.toMatch(/if\s*\([^)]*\)\s*:/);
    expect(ts).not.toMatch(/^\s*if\s+[^({].*:/m);
  });

  it('emits statements, variables and returns as statements', async () => {
    const ir = irFromCompact(
      ['A=main', 'A1', 'A1.6=print("Hello")', 'A4#1.1=result', 'A4#1.2=add(1, 2)', 'A5.1=result'].join('\n'),
    );
    const ts = await generate(ir);

    expect(ts).toContain('print("Hello");');
    expect(ts).toContain('const result = add(1, 2);');
    expect(ts).toContain('return result;');
  });
});

describe('Compact opcode DSL -> Python', () => {
  it('translates the JS-flavoured shorthand into valid Python', () => {
    // Regression: renderPythonBodyItems emitted the raw DSL text, so `!x`,
    // `throw`, `&&` and `null` leaked into the generated Python.
    const ir = irFromCompact(
      ['A=f', 'A1', 'A1.2=user:string', 'A3#1.1=!user', "A3#1.2=throw new Error('x')"].join('\n'),
    );
    const py = generatePython(ir);

    expect(py).toContain('if not user:');
    expect(py).not.toContain('if !user');
  });

  it('translates logical and null operators', () => {
    expect(generatePython(irFromCompact(
      ['A=g', 'A1', 'A1.2=a:boolean', 'A1.2=b:boolean', 'A5.1=a && b'].join('\n'),
    ))).toContain('return a and b');

    expect(generatePython(irFromCompact(
      ['A=h', 'A1', 'A1.2=v:any', 'A5.1=v == null'].join('\n'),
    ))).toContain('return v == None');
  });

  it('imports TypedDict/Any when they are needed', () => {
    // Regression: no import was ever emitted, so every generated module that
    // used an interface failed at import time with NameError.
    const py = generatePython(buildIr(parse('intf UserConfig {\n  id: string\n}')));
    expect(py).toContain('from typing import Any, TypedDict');
  });

  it('does not add a typing import when it is unused', () => {
    const py = generatePython(buildIr(parse('fn add(a:number,b:number):number {\n  ret a+b\n}')));
    expect(py).not.toContain('from typing import');
  });
});

describe('Python statement splitting', () => {
  it('does not split on a semicolon inside a single-quoted string', () => {
    // Regression: `split(/;(?![^"']*")/)` always split inside `'...'`
    // because the character class forbade crossing the closing quote.
    expect(renderPythonBody("ret print('a;b')", 1)).toContain("print('a;b')");
  });

  it('still splits real top-level semicolons', () => {
    const out = renderPythonBody('c:a = 1; c:b = 2', 1);
    expect(out.split('\n')).toHaveLength(2);
  });

  it('does not split on a semicolon inside a double-quoted string', () => {
    expect(renderPythonBody('ret print("a;b")', 1)).toContain('print("a;b")');
  });
});

describe('String literals must survive Python shorthand translation', () => {
  const gen = (dsl: string): string => {
    const ast = parseCompactOpcodeDsl(dsl);
    expect(ast.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
    return generatePython(buildIr({ nodes: ast.nodes, diagnostics: ast.diagnostics } as never));
  };

  it('does not rewrite a bang inside a string literal', () => {
    // Regression: the `!x` -> `not x` rewrite ran over the whole text, so
    // `"!"` became `"not "` and produced broken Python.
    const py = gen('A=greet\nA1\nA1.2=name:str\nA5.1="Hello, " + name + "!"');
    expect(py).toContain('return "Hello, " + name + "!"');
    expect(py).not.toContain('"not "');
  });

  it('does not rewrite keywords or operators inside a string literal', () => {
    const py = gen('A=f\nA1\nA1.2=s:str\nA5.1="true false null && || ret this. x.push( c:y"');
    expect(py).toContain('"true false null && || ret this. x.push( c:y"');
  });

  it('still translates outside string literals', () => {
    expect(gen('A=g\nA1\nA1.2=a:any\nA1.2=b:any\nA5.1=!a && b')).toContain('return not a and b');
    const py = gen('A=m\nA1\nA1.2=flag:any\nA3#1.1=!flag\nA3#1.2=print("bang!")\nA5.1=1');
    expect(py).toContain('if not flag:');
    expect(py).toContain('print("bang!")');
  });
});

describe('Nested return opcodes and late alias bindings', () => {
  it('expands a return opcode used as an if body', () => {
    // A real model wrote `D3#1.2=D5.1=a / b` for "a / b if b != 0 else 0",
    // which used to emit the literal text `D5.1=a / b` into the Python.
    const ast = parseCompactOpcodeDsl(
      [
        'A=op_div',
        'A1',
        'A1.2=a:number',
        'A1.2=b:number',
        'A3#1.1=b != 0',
        'A3#1.2=A5.1=a / b',
        'A5.1=0',
      ].join('\n'),
    );
    expect(ast.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
    const py = generatePython(buildIr({ nodes: ast.nodes, diagnostics: ast.diagnostics } as never));
    expect(py).toContain('if b != 0:');
    expect(py).toContain('return a / b');
    expect(py).toContain('return 0');
    expect(py).not.toMatch(/A5\.1/);
  });

  it('names the function correctly when the binding line comes after the body', () => {
    // Regression: the name was frozen at first use, so `A1` before `A=add`
    // produced a function called `a`.
    const ast = parseCompactOpcodeDsl(['A1', 'A5.1=1', 'A=add'].join('\n'));
    const fn = ast.nodes[0] as never as { name: string };
    expect(fn.name).toBe('add');
  });
});

describe('Compact opcode parameter types', () => {
  it('accepts bracketed/generic parameter types', () => {
    // Regression: only bare identifiers were accepted, so a perfectly normal
    // `list[number]` annotation was rejected as an invalid opcode line.
    const ast = parseCompactOpcodeDsl('A=total\nA1\nA1.2=numbers:list[number]\nA5.1=sum(numbers)');
    expect(ast.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
    const py = generatePython(buildIr({ nodes: ast.nodes, diagnostics: ast.diagnostics } as never));
    expect(py).toContain('def total(numbers):');
    expect(py).toContain('return sum(numbers)');
  });

  it('accepts plain and nested-bracket types', () => {
    for (const t of ['number', 'int', 'str', 'dict[str,int]', 'Optional[int]', 'Array<string>']) {
      const ast = parseCompactOpcodeDsl(`A=f\nA1\nA1.2=v:${t}\nA5.1=v`);
      expect(
        ast.diagnostics.filter(d => d.severity === 'error'),
        `type ${t} should be accepted`,
      ).toEqual([]);
    }
  });
});

describe('Compact opcode loops: <= condition and mutable variables', () => {
  it('lowers a Python loop with `i <= n` to range(start, n + 1)', () => {
    // Regression: the canonical-loop shortcut matched `i <= n` as `i < (= n)`,
    // generating invalid Python `for i in range(2, = n):`.
    const py = generatePython(irFromCompact(
      ['A=factorial', 'A1', 'A1.2=n:number', 'A4#1.1=result', 'A4#1.2=1', 'A2#1.1=i = 2', 'A2#1.2=i <= n', 'A2#1.3=i += 1', 'A2#1.4=result *= i', 'A5.1=result'].join('\n'),
    ));
    expect(py).toContain('for i in range(2, n + 1):');
    expect(py).not.toContain('= n');
  });

  it('declares a TypeScript variable as let when the loop mutates it', () => {
    // Regression: A4 variables were always emitted as `const`, so an
    // accumulator updated inside a for-loop failed with TS2588.
    const ir = irFromCompact(
      ['A=sumTo', 'A1', 'A1.2=n:number', 'A4#1.1=s', 'A4#1.2=0', 'A2#1.1=i = 1', 'A2#1.2=i <= n', 'A2#1.3=i += 1', 'A2#1.4=s += i', 'A5.1=s'].join('\n'),
    );
    return generate(ir).then(ts => {
      expect(ts).toContain('let s = 0;');
      expect(ts).toContain('let i = 1');
    });
  });
});

describe('Host-language habits inside DSL declarations', () => {
  it('splits an inline name:type variable annotation out of the identifier', async () => {
    const lines = ['A=s', 'A1', 'A1.2=n:number', 'A4#1.1=sum:number', 'A4#1.2=0', 'A2#1.1=i = 1', 'A2#1.2=i <= n', 'A2#1.3=i += 1', 'A2#1.4=sum += i', 'A5.1=sum'];
    const code = await generate(buildIr(parseCompactOpcodeDsl(lines.join('\n'))));
    expect(code).toContain('let sum = 0');
    expect(code).not.toContain('sum:number');
    expect(code).toContain('for (let i = 1; i <= n; i += 1)');
    expect(code).not.toContain('const sum');
  });

  it('drops a model-written declaration keyword and type from the loop init', async () => {
    const withKeyword = ['A=s', 'A1', 'A1.2=n:number', 'A4#1.1=sum', 'A4#1.2=0', 'A2#1.1=let i = 1', 'A2#1.2=i <= n', 'A2#1.3=i++', 'A2#1.4=sum = sum + i', 'A5.1=sum'];
    const withType = [...withKeyword];
    withType[5] = 'A2#1.1=i:number = 1';
    for (const lines of [withKeyword, withType]) {
      const ir = buildIr(parseCompactOpcodeDsl(lines.join('\n')));
      const ts = await generate(ir);
      expect(ts).toContain('for (let i = 1;');
      expect(ts).not.toContain('let let');
      expect(ts).not.toContain('i:number');
    }
    const js = generateJs(buildIr(parseCompactOpcodeDsl(withType.join('\n'))));
    expect(js).toContain('for (let i = 1;');
    expect(js).not.toContain('i:number');
  });

  it('strips an annotation from a loop init that has no initializer', () => {
    const js = generateJs(buildIr(parseCompactOpcodeDsl(['A=p', 'A1', 'A1.2=a:number', 'A1.2=b:number', 'A4#1.1=r', 'A4#1.2=1', 'A2#1.1=i:number', 'A2#1.2=i <= b', 'A2#1.3=i++', 'A2#1.4=r *= i', 'A5.1=r'].join('\n'))));
    expect(js).toContain('for (let i; i <= b; i++)');
    expect(js).not.toContain('i:number');
  });

  it('reports a declaration pushed into the condition or update slot', () => {
    const ast = parseCompactOpcodeDsl(['A=s', 'A1', 'A1.2=n:number', 'A2#1.1=let sum:number=0', 'A2#1.2=let i:number = n', 'A2#1.3=i -= 1', 'A2#1.4=sum += i', 'A5.1=sum'].join('\n'));
    expect(ast.diagnostics.filter(d => d.severity === 'error').map(d => d.code)).toContain('COMPACT_OPCODE_DECLARATION_IN_LOOP_SLOT');
  });

  it('re-declares a counter reused by a sibling loop', async () => {
    // Regression: the loop counter was added to the function-scope `declared`
    // set, so a second loop using `i` emitted `for (i = 1; ...)`. That for-init
    // name belongs to the first statement's scope, so the reference compiled to
    // TS2304 / threw ReferenceError in JavaScript.
    const lines = ['A=sq', 'A1', 'A1.2=n:number', 'A4#1.1=sum', 'A4#1.2=0', 'A4#2.1=sq2', 'A4#2.2=0',
      'A2#1.1=i = 1', 'A2#1.2=i <= n', 'A2#1.3=i += 1', 'A2#1.4=sum += i',
      'A2#2.1=i = 1', 'A2#2.2=i <= n', 'A2#2.3=i += 1', 'A2#2.4=sq2 += i * i', 'A5.1=sum + sq2'];
    const ir = buildIr(parseCompactOpcodeDsl(lines.join('\n')));
    const ts = await generate(ir);
    expect(ts.match(/for \(let i = 1;/g)).toHaveLength(2);
    expect(ts).not.toMatch(/\n  for \(i = 1;/);
    const js = generateJs(ir);
    expect(js.match(/for \(let i = 1;/g)).toHaveLength(2);
    expect(js).not.toMatch(/\n  for \(i = 1;/);
  });

  it('re-declares a reused counter in the C# and Java targets', () => {
    const lines = ['A=sq', 'A1', 'A1.2=n:number', 'A4#1.1=sum', 'A4#1.2=0',
      'A2#1.1=i = 1', 'A2#1.2=i <= n', 'A2#1.3=i += 1', 'A2#1.4=sum += i',
      'A2#2.1=i = 1', 'A2#2.2=i <= n', 'A2#2.3=i += 1', 'A2#2.4=sum += i', 'A5.1=sum'];
    const ir = buildIr(parseCompactOpcodeDsl(lines.join('\n')));
    for (const code of [generateCSharp(ir), generateJava(ir)]) {
      expect(code.match(/for \(int i = 1;/g)).toHaveLength(2);
      expect(code).not.toMatch(/\n {8}for \(i = 1;/);
    }
  });

  it('drops a C-style element type from the loop init in typed targets', () => {
    // Regression: `A2#1.1=int i = 1` became `for (int int i = 1; ...)` in C# and
    // `for (double int i = ...)` in Java. Those targets already declare the
    // counter, so the model-written element type is a host habit to drop. Java
    // output is never compiled here, so the defect reached the dataset silently.
    const lines = ['A=sq', 'A1', 'A1.2=n:number', 'A4#1.1=sum', 'A4#1.2=0', 'A4#2.1=sq2', 'A4#2.2=0',
      'A2#1.1=int i = 1', 'A2#1.2=i <= n', 'A2#1.3=i++', 'A2#1.4=sum += i', 'A2#1.5=sq2 += i * i', 'A5.1=sum + sq2'];
    const ir = buildIr(parseCompactOpcodeDsl(lines.join('\n')));
    for (const code of [generateCSharp(ir), generateJava(ir)]) {
      expect(code).toContain('for (int i = 1; i <= n; i++)');
      expect(code).not.toMatch(/\b(int|double)\s+(int|double)\s+\w/);
    }
  });

  it('keeps a single return keyword when the model repeats it in A5.1', async () => {
    // Regression: A5.1 already means "return", but body slots teach the model to
    // write `return 1`, so the keyword got copied into A5.1 too and the generator
    // emitted `return return -1`.
    const lines = ['A=classify', 'A1', 'A1.2=x:number',
      'A3#1.1=x<3', 'A3#1.2=return 1',
      'A3#2.1=x>9', 'A3#2.2=return -3', 'A5.1=return -1'];
    const ir = buildIr(parseCompactOpcodeDsl(lines.join('\n')));
    for (const code of [await generate(ir), generateJs(ir), generateCSharp(ir), generateJava(ir), generatePython(ir)]) {
      expect(code).toMatch(/return\s+1\b/);
      expect(code).toMatch(/return\s+-1\b/);
      expect(code).not.toMatch(/return\s+return\b/);
    }
  });
});
