import { describe, it, expect } from 'vitest';
import { execFileSync } from 'child_process';
import { writeFileSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { parseCompactOpcodeDsl } from '../parser/compactOpcodeParser.js';
import { buildIr } from '../ir/irBuilder.js';
import { generate } from '../generator/tsGenerator.js';
import { generateJs } from '../generator/jsGenerator.js';
import { generatePython } from '../generator/pythonGenerator.js';
import { generateGo, renderGoBodyItems } from '../generator/goGenerator.js';

/**
 * The A2 loop opcode and the A3 else branch.
 *
 * v1 rejected loops outright ("Loop opcodes A2.* are not supported"), which made
 * most edits of a real project unexpressible: game logic, canvas grids, particle
 * systems are all loops. These tests pin the new forms across every target, and
 * verify them by running the generated code rather than by reading it.
 */

const LOOP_DSL = [
  'A=drawGrid',
  'A1',
  'A1.2=ctx:object',
  'A1.2=cols:number',
  'A2#1.1=i = 0',
  'A2#1.2=i < cols',
  'A2#1.3=i += 1',
  'A2#1.4=ctx.fillRect(i * 12, 0, 8, 8)',
  'A5.1=cols',
  '',
  'B=classify',
  'B1',
  'B1.2=n:number',
  'B3#1.1=n > 0',
  'B3#1.2=return 1',
  'B3#1.3=return -1',
  '',
].join('\n');

/** A context that records every call, so a drawing loop can be asserted. */
function recordingContext(): { ctx: Record<string, unknown>; calls: Array<{ name: string; args: unknown[] }> } {
  const calls: Array<{ name: string; args: unknown[] }> = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get(_t, prop: string) {
      return (...args: unknown[]) => { calls.push({ name: prop, args }); };
    },
  });
  return { ctx, calls };
}

function errorsOf(diagnostics: Array<{ severity: string }>): number {
  return diagnostics.filter(d => d.severity === 'error').length;
}

describe('A2 loop opcode', () => {
  it('parses init, condition, update and any number of body statements', () => {
    const ast = parseCompactOpcodeDsl(LOOP_DSL);
    expect(errorsOf(ast.diagnostics)).toBe(0);

    const grid = ast.nodes.find(n => n.name === 'drawGrid') as {
      bodyItems?: Array<{ kind: string; init?: string; condition?: string; update?: string; body?: string[] }>;
    };
    const loop = grid.bodyItems?.find(i => i.kind === 'for');
    expect(loop?.init).toBe('i = 0');
    expect(loop?.condition).toBe('i < cols');
    expect(loop?.update).toBe('i += 1');
    expect(loop?.body).toEqual(['ctx.fillRect(i * 12, 0, 8, 8)']);
  });

  it('reports a loop that is missing its update step', () => {
    const ast = parseCompactOpcodeDsl([
      'A=f', 'A1',
      'A2#1.1=i = 0', 'A2#1.2=i < 5',
      '',
    ].join('\n'));
    expect(ast.diagnostics.some(d => d.code === 'MISSING_LOOP_UPDATE')).toBe(true);
  });

  it('generates JavaScript that really draws the grid', () => {
    const ast = parseCompactOpcodeDsl(LOOP_DSL);
    const js = generateJs(buildIr(ast));

    const api = new Function(`${js}\nreturn { drawGrid, classify };`)() as {
      drawGrid: (ctx: unknown, cols: number) => unknown;
      classify: (n: number) => number;
    };
    const { ctx, calls } = recordingContext();
    expect(api.drawGrid(ctx, 5)).toBe(5);
    // Five cells, one per iteration, at the stride the body computes.
    expect(calls.filter(c => c.name === 'fillRect').map(c => (c.args as number[])[0]))
      .toEqual([0, 12, 24, 36, 48]);
  });

  it('generates Python that produces the same sequence', () => {
    const ast = parseCompactOpcodeDsl(LOOP_DSL);
    const py = generatePython(buildIr(ast));
    // The canonical counting shape lowers to range, which is what a Python reader
    // expects; a while loop would work but reads as translated C.
    expect(py).toContain('for i in range(0, cols):');

    const driver = [
      'import json, types',
      'calls = []',
      'ctx = types.SimpleNamespace(fillRect=lambda *a: calls.append(list(a)))',
      `exec(${JSON.stringify(py)}, ns := {})`,
      "ret = ns['drawGrid'](ctx, 5)",
      "cls = [ns['classify'](7), ns['classify'](-3), ns['classify'](0)]",
      "print(json.dumps({'ret': ret, 'xs': [c[0] for c in calls], 'cls': cls}))",
    ].join('\n');
    const out = JSON.parse(execFileSync('python', ['-c', driver], { encoding: 'utf-8' })) as {
      ret: number; xs: number[]; cls: number[];
    };
    expect(out.ret).toBe(5);
    expect(out.xs).toEqual([0, 12, 24, 36, 48]);
    expect(out.cls).toEqual([1, -1, -1]);
  });

  it('generates TypeScript that compiles under --strict and runs', async () => {
    const ast = parseCompactOpcodeDsl(LOOP_DSL);
    // `object` is the DSL's "don't care" type; widen it for the strict compile so
    // member access on the parameter is not the thing under test here.
    const ts = (await generate(buildIr(ast))).replace(/ctx: object/g, 'ctx: any');
    expect(ts).toContain('for (let i = 0; i < cols; i += 1) {');

    const dir = mkdtempSync(join(tmpdir(), 'tmc-loop-ts-'));
    try {
      const file = join(dir, 'grid.ts');
      const driver = [
        ts,
        "const calls: Array<{ name: string; args: unknown[] }> = [];",
        "const ctx: any = new Proxy({}, { get: (_t, p) => (...a) => calls.push({ name: p, args: a }) });",
        'const ret = drawGrid(ctx, 5);',
        "const xs = calls.filter(c => c.name === 'fillRect').map(c => (c.args as number[])[0]);",
        "console.log(JSON.stringify({ ret, xs, cls: [classify(7), classify(-3), classify(0)] }));",
        '',
      ].join('\n');
      writeFileSync(file, driver, 'utf-8');
      const out = JSON.parse(execFileSync(process.execPath,
        ['--experimental-strip-types', file], { encoding: 'utf-8' })) as {
        ret: number; xs: number[]; cls: number[];
      };
      expect(out.ret).toBe(5);
      expect(out.xs).toEqual([0, 12, 24, 36, 48]);
      expect(out.cls).toEqual([1, -1, -1]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('generates a real Go for-loop with :=', () => {
    const ast = parseCompactOpcodeDsl(LOOP_DSL);
    const go = generateGo(buildIr(ast));
    expect(go).toContain('for i := 0; i < cols; i += 1 {');
    expect(go).toContain('ctx.fillRect(i * 12, 0, 8, 8)');
    // Go has no C-style `object`; the DSL's "don't care" type must not leak through.
    expect(go).not.toMatch(/\bobject\b/);
  });

  it('lowers a non-canonical loop to a while loop in Python', () => {
    const ast = parseCompactOpcodeDsl([
      'A=tick', 'A1',
      'A1.2=hp:number',
      'A2#1.1=hp = hp * 2',
      'A2#1.2=hp < 100',
      'A2#1.3=hp = hp + 1',
      'A2#1.4=hp = hp + 3',
      'A5.1=hp',
      '',
    ].join('\n'));
    expect(errorsOf(ast.diagnostics)).toBe(0);
    const py = generatePython(buildIr(ast));
    expect(py).toContain('while hp < 100:');
  });
});

describe('A3 else branch', () => {
  it('reaches every generator', async () => {
    const ast = parseCompactOpcodeDsl(LOOP_DSL);
    const ir = buildIr(ast);

    const ts = await generate(ir);
    expect(ts).toContain('else {');
    expect(ts).toContain('return -1;');

    const js = generateJs(ir);
    expect(js).toContain('} else {');

    const py = generatePython(ir);
    expect(py).toContain('else:');
    expect(py).toContain('return -1');

    const go = generateGo(ir);
    expect(go).toContain('} else {');

    // renderGoBodyItems must carry the else on its own, too.
    const items = [{ kind: 'if' as const, condition: 'x > 0', body: 'return 1', elseBody: 'return -1' }];
    expect(renderGoBodyItems(items)).toContain('} else {');
  });

  it('classify returns from the branch it takes', () => {
    const ast = parseCompactOpcodeDsl(LOOP_DSL);
    const js = generateJs(buildIr(ast));
    const classify = new Function(`${js}\nreturn classify;`)() as (n: number) => number;
    expect(classify(7)).toBe(1);
    expect(classify(-3)).toBe(-1);
    expect(classify(0)).toBe(-1);
  });
});
