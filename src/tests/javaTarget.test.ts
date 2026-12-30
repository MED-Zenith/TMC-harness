import { describe, it, expect } from 'vitest';
import { parseCompactOpcodeDsl } from '../parser/compactOpcodeParser.js';
import { buildIr } from '../ir/irBuilder.js';
import { generateJava, mapTypeToJava } from '../generator/javaGenerator.js';

/**
 * The Java target.
 *
 * Structural assertions pin the shape of the generated class here. Full dataset
 * verification additionally compiles and runs Java samples with javac/java when
 * a JDK is available (scripts/generate-dataset-20k.ts); without a JDK, dataset
 * rows retain their static_generate_only verification method.
 */

const DSL = [
  'A=sum',
  'A1',
  'A1.2=a:number',
  'A1.2=b:number',
  'A5.1=a+b',
  '',
  'B=classify',
  'B1',
  'B1.2=n:number',
  'B3#1.1=n > 0',
  'B3#1.2=return 1',
  'B3#1.3=return -1',
  '',
  'C=countCells',
  'C1',
  'C1.2=cols:number',
  'C2#1.1=i = 0',
  'C2#1.2=i < cols',
  'C2#1.3=i += 1',
  'C5.1=cols',
  '',
].join('\n');

describe('Java target (structural)', () => {
  it('maps DSL types to their Java counterparts', () => {
    expect(mapTypeToJava('number')).toBe('double');
    expect(mapTypeToJava('n')).toBe('double');
    expect(mapTypeToJava('string')).toBe('String');
    expect(mapTypeToJava('boolean')).toBe('boolean');
    expect(mapTypeToJava('void')).toBe('');
    // Java has no dynamic: a duck-typed parameter can only be Object.
    expect(mapTypeToJava('object')).toBe('Object');
    expect(mapTypeToJava('any')).toBe('Object');
    expect(mapTypeToJava('number[]')).toBe('double[]');
  });

  it('emits one public class with the DSL functions as static methods', () => {
    const ast = parseCompactOpcodeDsl(DSL);
    const java = generateJava(buildIr(ast));

    expect(java).toContain('public class TmcGenerated');
    expect(java).toContain('public static double sum(double a, double b)');
    expect(java).toContain('return a+b;');
    expect(java).toContain('else');
    expect(java).toContain('return -1;');
    // An integer counter with an integer step is an int loop, matching C#.
    expect(java).toContain('for (int i = 0; i < cols; i += 1)');
    expect(java).toContain('return cols;');
  });

  it('renders an else branch without a dangling brace', () => {
    const java = generateJava(buildIr(parseCompactOpcodeDsl(DSL)));
    // The else block must be balanced: every { has a }.
    const opens = (java.match(/\{/g) ?? []).length;
    const closes = (java.match(/\}/g) ?? []).length;
    expect(opens).toBe(closes);
  });

  it('infers local types instead of declaring every local as double', () => {
    const typedDsl = [
      'A=join',
      'A1',
      'A1.2=s:string',
      'A1.2=n:number',
      'A4#1.1=out',
      'A4#1.2=""',
      'A4#2.1=flag',
      'A4#2.2=true',
      'A4#3.1=copy',
      'A4#3.2=s',
      'A4#4.1=count',
      'A4#4.2=0',
      'A5.1=out',
      '',
    ].join('\n');
    const java = generateJava(buildIr(parseCompactOpcodeDsl(typedDsl)));
    expect(java).toContain('String out = "";');
    expect(java).toContain('boolean flag = true;');
    expect(java).toContain('String copy = s;');
    expect(java).toContain('double count = 0;');
  });
});
