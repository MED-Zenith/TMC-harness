import { describe, it, expect } from 'vitest';
import { execFileSync } from 'child_process';
import { writeFileSync, mkdirSync, rmSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { parseCompactOpcodeDsl } from '../parser/compactOpcodeParser.js';
import { buildIr } from '../ir/irBuilder.js';
import { generateCSharp, mapTypeToCSharp } from '../generator/csharpGenerator.js';

/**
 * The C# target, verified by actually compiling and running it.
 *
 * A file that has never been through a compiler proves nothing about a language
 * this strict (the Go target is still only structurally checked for exactly that
 * reason). dotnet is available here, so every generated shape below is compiled
 * with the real compiler and its output asserted.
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

function hasDotnet(): boolean {
  try {
    execFileSync('dotnet', ['--version'], { encoding: 'utf-8', stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

const dotnetAvailable = hasDotnet();

/** Build a console project, drop in the generated class plus a driver, run it. */
function runCSharp(cs: string, driverMain: string): string {
  const dir = join(tmpdir(), `tmc-cs-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  try {
    execFileSync('dotnet', ['new', 'console', '-o', dir], { encoding: 'utf-8', stdio: 'pipe' });
    writeFileSync(join(dir, 'Generated.cs'), cs, 'utf-8');
    writeFileSync(join(dir, 'Program.cs'), driverMain, 'utf-8');
    return execFileSync('dotnet', ['run', '--project', dir], { encoding: 'utf-8' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('C# target', () => {
  it('maps DSL types to their C# counterparts', () => {
    expect(mapTypeToCSharp('number')).toBe('double');
    expect(mapTypeToCSharp('n')).toBe('double');
    expect(mapTypeToCSharp('string')).toBe('string');
    expect(mapTypeToCSharp('boolean')).toBe('bool');
    expect(mapTypeToCSharp('void')).toBe('');
    // `object` would refuse member access on a duck-typed parameter at compile
    // time; dynamic resolves it at runtime, which is what the DSL means.
    expect(mapTypeToCSharp('object')).toBe('dynamic');
    expect(mapTypeToCSharp('any')).toBe('dynamic');
    expect(mapTypeToCSharp('number[]')).toBe('double[]');
  });

  it('emits one static class with the DSL functions as static methods', () => {
    const ast = parseCompactOpcodeDsl(DSL);
    const cs = generateCSharp(buildIr(ast));

    expect(cs).toContain('public static class TmcGenerated');
    expect(cs).toContain('public static double sum(double a, double b)');
    expect(cs).toContain('return a+b;');
    expect(cs).toContain('else');
    expect(cs).toContain('return -1;');
    // An integer counter with an integer step reads as int, not double.
    expect(cs).toContain('for (int i = 0; i < cols; i += 1)');
  });

  it('compiles with the real compiler and produces the right answers', () => {
    if (!dotnetAvailable) {
      console.log('dotnet not found; skipping the compile-and-run check');
      return;
    }

    const ast = parseCompactOpcodeDsl(DSL);
    const cs = generateCSharp(buildIr(ast));
    const driver = [
      'using System;',
      '',
      'class Program',
      '{',
      '    static int Main()',
      '    {',
      '        Console.WriteLine(TmcGenerated.sum(2.5, 3.5));',
      '        Console.WriteLine(TmcGenerated.classify(7));',
      '        Console.WriteLine(TmcGenerated.classify(-3));',
      '        Console.WriteLine(TmcGenerated.countCells(5));',
      '        return 0;',
      '    }',
      '}',
      '',
    ].join('\n');

    const out = runCSharp(cs, driver);
    const lines = out.trim().split(/\r?\n/);
    expect(lines[0]).toBe('6');
    expect(lines[1]).toBe('1');
    expect(lines[2]).toBe('-1');
    expect(lines[3]).toBe('5');
  });

  it('compiles a canvas-style loop against a duck-typed context', () => {
    if (!dotnetAvailable) {
      console.log('dotnet not found; skipping the compile-and-run check');
      return;
    }

    const ast = parseCompactOpcodeDsl([
      'A=drawBar',
      'A1',
      'A1.2=ctx:object',
      'A1.2=hp:number',
      "A1.6=ctx.SetColor(\"#22d3ee\")",
      'A1.6=ctx.DrawRect(20, 20, 200 * hp, 12)',
      'A5.1=220',
      '',
      'B=drawRow',
      'B1',
      'B1.2=ctx:object',
      'B1.2=cells:number',
      'B2#1.1=i = 0',
      'B2#1.2=i < cells',
      'B2#1.3=i += 1',
      'B2#1.4=ctx.DrawRect(i * 12, 0, 8, 8)',
      'B5.1=cells',
      '',
    ].join('\n'));
    expect(ast.diagnostics.filter(d => d.severity === 'error')).toEqual([]);

    const cs = generateCSharp(buildIr(ast));
    // The duck-typed context must be dynamic for member calls to compile.
    expect(cs).toContain('dynamic ctx');

    const driver = [
      'using System;',
      'using System.Collections.Generic;',
      '',
      'sealed class Recorder',
      '{',
      '    public readonly List<string> Calls = new();',
      '    public void SetColor(string c) => Calls.Add($"color:{c}");',
      '    public void DrawRect(double x, double y, double w, double h)',
      '        => Calls.Add($"rect:{x},{y},{w},{h}");',
      '}',
      '',
      'class Program',
      '{',
      '    static int Main()',
      '    {',
      '        var r = new Recorder();',
      '        Console.WriteLine(TmcGenerated.drawBar(r, 0.5));',
      '        var row = new Recorder();',
      '        Console.WriteLine(TmcGenerated.drawRow(row, 5));',
      '        Console.WriteLine(string.Join("|", row.Calls));',
      '        return 0;',
      '    }',
      '}',
      '',
    ].join('\n');

    const out = runCSharp(cs, driver);
    const lines = out.trim().split(/\r?\n/);
    expect(lines[0]).toBe('220');
    expect(lines[1]).toBe('5');
    expect(lines[2]).toBe('rect:0,0,8,8|rect:12,0,8,8|rect:24,0,8,8|rect:36,0,8,8|rect:48,0,8,8');
  });
});

describe('C# keyword parameters and accumulator typing', () => {
  it('compiles a loop accumulator and a parameter named `base` with the real compiler', () => {
    if (!dotnetAvailable) {
      console.log('dotnet not found; skipping the compile-and-run check');
      return;
    }

    const ast = parseCompactOpcodeDsl([
      'A=power',
      'A1',
      'A1.2=base:number',
      'A1.2=exp:number',
      'A4#1.1=result',
      'A4#1.2=1',
      'A2#1.1=i = 0',
      'A2#1.2=i < exp',
      'A2#1.3=i += 1',
      'A2#1.4=result *= base',
      'A5.1=result',
    ].join('\n'));
    expect(ast.diagnostics.filter(d => d.severity === 'error')).toEqual([]);

    const cs = generateCSharp(buildIr(ast));
    // `base` is a C# keyword and must be escaped; `result = 1` must be double,
    // otherwise `result *= @base` fails with CS0266.
    expect(cs).toContain('double @base');
    expect(cs).toContain('double result = 1;');

    const driver = [
      'using System;',
      '',
      'class Program',
      '{',
      '    static int Main()',
      '    {',
      '        Console.WriteLine(TmcGenerated.power(2, 10));',
      '        return 0;',
      '    }',
      '}',
      '',
    ].join('\n');

    const out = runCSharp(cs, driver);
    expect(out.trim()).toBe('1024');
  });
});

describe('C# loop counter declarations', () => {
  it('compiles a model-written element type and a reused counter', () => {
    // Regression: `A2#1.1=int i = 1` produced `for (int int i = 1; ...)`, and a
    // second sibling loop reused the first loop's counter, which is out of scope
    // (CS0103). Both shapes come from real teacher output, and only the real
    // compiler proves the fix.
    const cs = generateCSharp(buildIr(parseCompactOpcodeDsl([
      'A=sumSq', 'A1', 'A1.2=n:number',
      'A4#1.1=sum', 'A4#1.2=0', 'A4#2.1=sq', 'A4#2.2=0',
      'A2#1.1=int i = 1', 'A2#1.2=i <= n', 'A2#1.3=i++', 'A2#1.4=sum += i',
      'A2#2.1=int i = 1', 'A2#2.2=i <= n', 'A2#2.3=i++', 'A2#2.4=sq += i * i',
      'A5.1=sum + sq',
    ].join('\n'))));
    expect(cs.match(/for \(int i = 1;/g)).toHaveLength(2);
    expect(cs).not.toMatch(/\bint\s+int\s+\w/);

    const out = runCSharp(cs, [
      'using System;',
      '',
      'class Program',
      '{',
      '    static int Main()',
      '    {',
      '        Console.WriteLine(TmcGenerated.sumSq(5));',
      '        return 0;',
      '    }',
      '}',
      '',
    ].join('\n'));
    expect(out.trim()).toBe('70');
  });
});
