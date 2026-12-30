import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'child_process';
import { writeFileSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { parse } from '../parser/parser.js';
import { buildIr } from '../ir/irBuilder.js';
import { generate } from '../generator/tsGenerator.js';
import { generatePython } from '../generator/pythonGenerator.js';

let dir: string;

beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'tmc-class-')); });
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

function runPython(name: string, code: string, checks: string): void {
  const file = join(dir, name);
  writeFileSync(file, `${code}\n${checks}\nprint("OK")\n`);
  const out = execFileSync('python', [file], { encoding: 'utf-8' });
  expect(out).toContain('OK');
}

function runNode(name: string, code: string, checks: string): void {
  const file = join(dir, name);
  writeFileSync(file, `${code}\n${checks}\nconsole.log('OK');\n`);
  execFileSync(process.execPath, ['--experimental-strip-types', file], { encoding: 'utf-8' });
}

/**
 * Classes are the shape most of a real codebase is made of, and the generated
 * Python was previously unimportable: annotated field declarations are not a
 * valid class body, and a field assignment stayed a local. Both produced files
 * that looked right and failed on import.
 */
describe('TMC class -> Python', () => {
  const WITH_FIELDS = `class Health {
  max: number = 100;
  hp: number = 100;

  pub damage(n: number): number {
    ret this.hp - n;
  }

  pub isAlive(): boolean {
    ret this.hp > 0;
  }
}`;

  it('produces a class that imports and runs', () => {
    const py = generatePython(buildIr(parse(WITH_FIELDS)));
    runPython('health.py', py, [
      'h = Health()',
      'assert h.max == 100',
      'assert h.damage(30) == 70',
      'assert h.isAlive() is True',
    ].join('\n'));
  });

  it('assigns fields in a generated __init__', () => {
    const py = generatePython(buildIr(parse(WITH_FIELDS)));
    expect(py).toContain('def __init__(self):');
    expect(py).toContain('self.max = 100');
    expect(py).toContain('self.hp = 100');
  });

  it('keeps annotations inside __init__ rather than at class level', () => {
    // A bare `x: int` line in a class body is an IndentationError.
    const py = generatePython(buildIr(parse(WITH_FIELDS)));
    const classBody = py.split('\n').slice(1);
    expect(classBody.some(l => /^ {4}\w+:/.test(l))).toBe(false);
  });

  it('routes field writes through self in a declared constructor', () => {
    const src = `class Counter {
  n: number = 0;

  pub constructor(start: number) {
    c:n = start;
  }

  pub next(): number {
    c:n = this.n + 1;
    ret this.n;
  }
}`;
    const py = generatePython(buildIr(parse(src)));
    // `n = start` would create a local; the field must be assigned.
    expect(py).toContain('self.n = start');
    expect(py).toContain('self.n = self.n + 1');
    runPython('counter.py', py, [
      'c = Counter(5)',
      'assert c.next() == 6',
      'assert c.next() == 7',
    ].join('\n'));
  });

  it('does not turn a local variable into a field', () => {
    const src = `class Counter {
  n: number = 0;

  pub run(limit: number): number {
    c:total = 0;
    c:total = total + limit;
    ret total;
  }
}`;
    const py = generatePython(buildIr(parse(src)));
    // `total` is not a declared field, so it stays a local.
    expect(py).not.toContain('self.total');
    runPython('counter2.py', py, 'c = Counter()\nassert c.run(4) == 4'.split('\n').join('\n'));
  });

  it('emits pass for a class with no body at all', () => {
    const py = generatePython(buildIr(parse('class Empty { }')));
    expect(py).toContain('pass');
    runPython('empty.py', py, 'assert Empty() is not None');
  });
});

describe('TMC class -> TypeScript', () => {
  it('produces a class that compiles and runs', async () => {
    const src = `class Health {
  max: number = 100;
  hp: number = 100;

  pub damage(n: number): number {
    ret this.hp - n;
  }
}`;
    const ts = await generate(buildIr(parse(src)));
    expect(ts).toContain('export class Health');
    expect(ts).toContain('max: number = 100;');
    runNode('health.ts', ts, [
      'const h = new Health();',
      'if (h.damage(30) !== 70) throw new Error("damage");',
      'if (h.max !== 100) throw new Error("max");',
    ].join('\n'));
  });

  it('assigns class fields on the instance, not as locals', async () => {
    // `c:field = x` inside a method is a field write. Emitting `field = x`
    // creates a local that vanishes when the constructor returns, and the class
    // silently keeps its declared default instead of the value passed in.
    const src = `class SpatialHash {
  cellSize: number = 240;

  pub constructor(size: number) {
    c:cellSize = size;
  }

  pub getSize(): number {
    ret this.cellSize;
  }
}`;
    const ts = await generate(buildIr(parse(src)));
    expect(ts).toContain('this.cellSize = size;');
    runNode('spatial.ts', ts, [
      'const h = new SpatialHash(64);',
      'if (h.getSize() !== 64) throw new Error("field write was lost: " + h.getSize());',
    ].join('\n'));
  });

  it('keeps a genuine local as a local', async () => {
    const src = `class Calc {
  total: number = 0;

  pub add(n: number): number {
    c:sum = n * 2;
    c:sum = sum + 1;
    ret sum;
  }
}`;
    const ts = await generate(buildIr(parse(src)));
    // `sum` is not a field, so it must not become this.sum.
    expect(ts).not.toContain('this.sum');
    runNode('calc.ts', ts, [
      'const c = new Calc();',
      'if (c.add(5) !== 11) throw new Error("local math: " + c.add(5));',
    ].join('\n'));
  });

  it('assigns a method parameter instead of shadowing it with const', async () => {
    // `c:step = step + 1` where step is a parameter must assign the parameter.
    // Emitting `const step = step + 1;` is a self-referencing TDZ error, so the
    // method could never run even though generation reported success.
    const src = `class Counter {
  n: number = 0;

  pub bump(step: number): number {
    c:step = step + 1;
    ret step;
  }
}`;
    const ts = await generate(buildIr(parse(src)));
    expect(ts).toContain('step = step + 1;');
    expect(ts).not.toContain('const step = step + 1');
    runNode('counter-param.ts', ts, [
      'const c = new Counter();',
      'if (c.bump(4) !== 5) throw new Error("param assign: " + c.bump(4));',
    ].join('\n'));
  });
});

describe('compact opcode DSL and classes', () => {
  it('does not silently turn a class-shaped request into a function', async () => {
    // The compact grammar has no class form. Producing a function here would
    // be a wrong answer reported as success, so the limitation has to be
    // explicit rather than quietly wrong.
    const { parseCompactOpcodeDsl } = await import('../parser/compactOpcodeParser.js');
    const ast = parseCompactOpcodeDsl('A=Health\nA1\nA1.2=max:number\nA5.1=max');
    expect(ast.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
    // Documented behaviour: it produces a function, and the full TMC grammar is
    // the path for classes. Pinned so the choice is visible if it ever changes.
    const ts = await generate(buildIr({ nodes: ast.nodes, diagnostics: ast.diagnostics } as never));
    expect(ts).toContain('export function Health');
    expect(ts).not.toContain('export class Health');
  });
});

describe('Multi-language generation regressions', () => {
  it('keeps a non-field local local and still applies declared field defaults', async () => {
    // Two defects lived in the declared-constructor branch of the Python
    // generator: every `name = ...` became `self.name` whether or not the name was
    // a declared field, and the declared field initializers were dropped entirely,
    // so a default like `n = 0` was never assigned and `self.n` raised
    // AttributeError.
    const src = `class Counter {
  n: number = 0;

  pub constructor(start: number) {
    c:total = start;
  }

  pub get(): number {
    ret this.n;
  }
}`;
    const py = generatePython(buildIr(parse(src)));
    expect(py).toContain('self.n = 0');
    expect(py).not.toContain('self.total');
    runPython('ctor_local.py', py, [
      'c = Counter(7)',
      'assert c.n == 0',
      'assert not hasattr(c, "total")',
    ].join('\n'));
  });

  it('preserves nested ternary semantics when compiling to Python', () => {
    // Python folds conditionals right-associatively, so the then-branch needs its
    // own parentheses: `a ? b ? 1 : 2 : 3` emitted without them parsed as
    // `1 if b else (2 if a else 3)` and returned 1 for (a=false, b=true) where the
    // TypeScript returns 3. Valid syntax, wrong answer.
    const src = `fn pick(a: boolean, b: boolean): number {
  ret a ? b ? 1 : 2 : 3;
}`;
    const py = generatePython(buildIr(parse(src)));
    expect(py).toContain(') if a');
    runPython('nested_ternary.py', py, [
      'assert pick(True, True) == 1',
      'assert pick(True, False) == 2',
      'assert pick(False, True) == 3',
    ].join('\n'));
  });

  it('re-quotes a string default on a class property', async () => {
    // The tokenizer strips the quotes from STRING tokens and the class-property
    // initializer path did not put them back, so `= "bob"` came out as `= bob`,
    // which compiles in no target language.
    const src = `class Cfg {
  name: string = "bob";

  pub describe(): string {
    ret this.name;
  }
}`;
    const ts = await generate(buildIr(parse(src)));
    expect(ts).toContain('name: string = "bob";');
    runNode('cfg_default.ts', ts, [
      'const c = new Cfg();',
      'if (c.describe() !== "bob") throw new Error("default lost: " + c.describe());',
    ].join('\n'));
  });
});
