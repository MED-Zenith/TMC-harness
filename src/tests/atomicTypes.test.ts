import { describe, it, expect } from 'vitest';
import { parse, expandAtomicType } from '../parser/parser.js';
import { buildIr } from '../ir/irBuilder.js';
import { generate } from '../generator/tsGenerator.js';
import { generatePython } from '../generator/pythonGenerator.js';
import { generateGo } from '../generator/goGenerator.js';

describe('Atomic Single-Letter Types (:n, :s, :b, :a, :v)', () => {
  const tmcSource = `
intf UserProfile {
  id: s;
  age: n;
  active: b;
  data: a;
  tags: s[];
  scores: n[];
}

fn calculateMetric(x: n, label: s): n {
  ret x * 2;
}

fn notifyUser(userId: s, msg: s): v {
  ret;
}
`;

  it('parses atomic single-letter types into standard AST types', () => {
    const ast = parse(tmcSource);
    expect(ast.diagnostics.filter(d => d.severity === 'error')).toHaveLength(0);

    const intf = ast.nodes[0] as any;
    expect(intf.name).toBe('UserProfile');
    expect(intf.properties[0].propType).toBe('string');
    expect(intf.properties[1].propType).toBe('number');
    expect(intf.properties[2].propType).toBe('boolean');
    expect(intf.properties[3].propType).toBe('any');
    expect(intf.properties[4].propType).toBe('string[]');
    expect(intf.properties[5].propType).toBe('number[]');

    const fn1 = ast.nodes[1] as any;
    expect(fn1.parameters[0].paramType).toBe('number');
    expect(fn1.parameters[1].paramType).toBe('string');
    expect(fn1.returnType).toBe('number');

    const fn2 = ast.nodes[2] as any;
    expect(fn2.parameters[0].paramType).toBe('string');
    expect(fn2.parameters[1].paramType).toBe('string');
    expect(fn2.returnType).toBe('void');
  });

  it('compiles atomic types to standard TypeScript', async () => {
    const ast = parse(tmcSource);
    const ir = buildIr(ast);
    const tsCode = await generate(ir);

    expect(tsCode).toContain('export interface UserProfile');
    expect(tsCode).toContain('id: string;');
    expect(tsCode).toContain('age: number;');
    expect(tsCode).toContain('active: boolean;');
    expect(tsCode).toContain('data: any;');
    expect(tsCode).toContain('tags: string[];');
    expect(tsCode).toContain('export function calculateMetric(x: number, label: string): number');
  });

  it('compiles atomic types to standard Python', () => {
    const ast = parse(tmcSource);
    const ir = buildIr(ast);
    const pyCode = generatePython(ir);

    expect(pyCode).toContain('class UserProfile(TypedDict):');
    expect(pyCode).toContain('id: str');
    expect(pyCode).toContain('age: float');
    expect(pyCode).toContain('active: bool');
    expect(pyCode).toContain('def calculateMetric(x, label):');
    expect(pyCode).toContain('return x * 2');
  });

  it('compiles atomic types to standard Go', () => {
    const ast = parse(tmcSource);
    const ir = buildIr(ast);
    const goCode = generateGo(ir);

    expect(goCode).toContain('type UserProfile struct');
    expect(goCode).toContain('id string');
    expect(goCode).toContain('age float64');
    expect(goCode).toContain('active bool');
    expect(goCode).toContain('tags []string');
    expect(goCode).toContain('func calculateMetric(x float64, label string) float64');
  });
});

describe('Atomic letter expansion must not touch string-literal types', () => {
  it('leaves quoted literals untouched', () => {
    // Regression: `"n"` was rewritten to `"number"` because the atomic
    // replacement ran over the whole type string, quotes included.
    expect(expandAtomicType('"n" | "s"')).toBe('"n" | "s"');
    expect(expandAtomicType('"v" | "a"')).toBe('"v" | "a"');
  });

  it('still expands atomic letters outside literals', () => {
    expect(expandAtomicType('n | s')).toBe('number | string');
    expect(expandAtomicType('n[]')).toBe('number[]');
    expect(expandAtomicType('"n" | n[]')).toBe('"n" | number[]');
  });

  it('preserves literal unions through the full parse pipeline', () => {
    const ast = parse('intf Task {\n  status: "n" | "s"\n}');
    expect(ast.diagnostics.filter(d => d.severity === 'error')).toHaveLength(0);
    const intf = ast.nodes[0] as any;
    expect(intf.properties[0].propType).toBe('"n" | "s"');
  });
});
