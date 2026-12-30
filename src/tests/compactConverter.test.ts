import { describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  convertToCompactDsl,
  validateCompactContract,
  toCompactFilePatch,
  buildMinimalOpcodePatch,
  type CompactLanguage,
} from '../converter/compactConverter.js';
import { parseOpcodePatch } from '../patch/opcodePatchParser.js';
import { parseCompactOpcodeDsl } from '../parser/compactOpcodeParser.js';
import { buildIr } from '../ir/irBuilder.js';
import { validate } from '../validator/index.js';
import { generate, generatePython, generateJs } from '../generator/index.js';
import { generateCSharp } from '../generator/csharpGenerator.js';
// @ts-ignore - this test intentionally imports the CLI fetch helpers outside tsconfig rootDir.
import { cloneShallowGit, mineLocalRepo, type Candidate } from '../../scripts/fetch-open-code.js';

const execFileP = promisify(execFile);
const ROOT = process.cwd();

function safeEnv(): Record<string, string> {
  const keys = [
    'PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'COMSPEC', 'ComSpec', 'TEMP', 'TMP',
    'USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'ProgramFiles',
    'ProgramFiles(x86)', 'HOMEDRIVE', 'HOMEPATH', 'DOTNET_ROOT', 'NUGET_PACKAGES',
  ];
  const env: Record<string, string> = {};
  for (const k of keys) {
    const v = process.env[k];
    if (v !== undefined) env[k] = v;
  }
  return env;
}

async function generateFromDsl(lang: CompactLanguage, dsl: string): Promise<string> {
  const ast = parseCompactOpcodeDsl(dsl);
  const validation = validate(ast);
  const ir = buildIr(ast);
  const errors = [...ast.diagnostics, ...validation.diagnostics, ...ir.diagnostics].filter(d => d.severity === 'error');
  expect(errors, `unexpected diagnostics: ${errors.map(e => `${e.code}:${e.message}`).join('; ')}`).toHaveLength(0);
  if (lang === 'python') return generatePython(ir);
  if (lang === 'javascript') return generateJs(ir);
  if (lang === 'csharp') return generateCSharp(ir);
  return await generate(ir);
}

const MARKER = 'TMC_RESULT:';

function extractResult(stdout: string): unknown {
  const line = stdout.split(/\r?\n/).find(l => l.startsWith(MARKER));
  if (!line) throw new Error(`no result marker in stdout: ${stdout.slice(0, 200)}`);
  return JSON.parse(line.slice(MARKER.length));
}

async function runHarness(lang: CompactLanguage, source: string, fnName: string, inputs: unknown[][], dir: string, tag: string): Promise<unknown> {
  fs.mkdirSync(dir, { recursive: true });
  if (lang === 'python') {
    const harness = `\nimport json as _json\n_T = ${JSON.stringify(inputs)}\n_R = []\nfor _a in _T:\n    try:\n        _R.append({"g": ${fnName}(*_a)})\n    except Exception as _e:\n        _R.append({"e": str(_e)})\nprint("${MARKER}" + _json.dumps(_R))\n`;
    const file = path.join(dir, `${tag}.py`);
    fs.writeFileSync(file, source + harness);
    const { stdout } = await execFileP('python', ['-I', file], { timeout: 15000, env: safeEnv() });
    return extractResult(stdout);
  }
  if (lang === 'javascript') {
    const harness = `\nconst _T = ${JSON.stringify(inputs)};\nconst _R = _T.map((a) => { try { return { g: ${fnName}(...a) }; } catch (e) { return { e: String(e) }; } });\nconsole.log("${MARKER}" + JSON.stringify(_R));\n`;
    const file = path.join(dir, `${tag}.mjs`);
    // .mjs: keep the function body as-is; generated JS uses plain function declarations.
    fs.writeFileSync(file, source + harness);
    const { stdout } = await execFileP(process.execPath, [file], { timeout: 20000, env: safeEnv() });
    return extractResult(stdout);
  }
  if (lang === 'csharp') {
    const sub = path.join(dir, tag);
    fs.mkdirSync(sub, { recursive: true });
    const ver = await execFileP('dotnet', ['--version'], { timeout: 30000, env: safeEnv() });
    const tfm = `net${String(ver.stdout).trim().split('.')[0]}.0`;
    const wrapped = /static\s+class\s+\w+/.test(source)
      ? source
      : `public static class ${tag === 'generated' ? 'TmcGenerated' : 'OriginalCode'}\n{\n${source}\n}\n`;
    fs.writeFileSync(path.join(sub, 'TmcEquiv.csproj'), `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <OutputType>Exe</OutputType>
    <TargetFramework>${tfm}</TargetFramework>
    <ImplicitUsings>disable</ImplicitUsings>
    <Nullable>disable</Nullable>
  </PropertyGroup>
</Project>
`);
    fs.writeFileSync(path.join(sub, 'Source.cs'), wrapped);
    fs.writeFileSync(path.join(sub, 'Program.cs'), `using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Text.Json;

class Driver
{
    static int Main()
    {
        var method = typeof(Driver).Assembly.GetTypes()
            .Where(t => t != typeof(Driver))
            .SelectMany(t => t.GetMethods(BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static))
            .First(m => m.Name == "${fnName}");
        var parameters = method.GetParameters();
        var raw = new string[] { ${inputs.map(row => JSON.stringify(JSON.stringify(row))).join(', ')} };
        var results = new List<string>();
        foreach (var row in raw)
        {
            try
            {
                using var doc = JsonDocument.Parse(row);
                var args = new object[parameters.Length];
                for (int i = 0; i < parameters.Length; i++)
                    args[i] = JsonSerializer.Deserialize(doc.RootElement[i].GetRawText(), parameters[i].ParameterType);
                var value = method.Invoke(null, args);
                results.Add("{\\"g\\":" + JsonSerializer.Serialize(value) + "}");
            }
            catch (Exception e)
            {
                var inner = e is TargetInvocationException tie && tie.InnerException != null ? tie.InnerException : e;
                results.Add("{\\"e\\":" + JsonSerializer.Serialize(inner.GetType().Name + ": " + inner.Message) + "}");
            }
        }
        Console.WriteLine("${MARKER}[" + string.Join(",", results) + "]");
        return 0;
    }
}
`);
    try {
      const { stdout } = await execFileP('dotnet', ['run', '--project', sub, '-c', 'Release', '--nologo'], {
        cwd: sub, timeout: 120000, env: safeEnv(), maxBuffer: 4 * 1024 * 1024,
      });
      return extractResult(String(stdout));
    } catch (e: any) {
      throw new Error(`dotnet run failed: ${String(e.stdout || '')}\n${String(e.stderr || e.message).slice(-1200)}`);
    }
  }
  // typescript
  const harness = `\nconst _T = ${JSON.stringify(inputs)};\nconst _f = ${fnName} as any;\nconst _R = _T.map((a) => { try { return { g: _f(...a) }; } catch (e) { return { e: String(e) }; } });\nconsole.log("${MARKER}" + JSON.stringify(_R));\n`;
  const file = path.join(dir, `${tag}.ts`);
  fs.writeFileSync(file, source + harness);
  const tsc = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
  await execFileP(process.execPath, [tsc, '--noEmit', '--skipLibCheck', '--target', 'ES2020', '--module', 'ESNext', file], { timeout: 60000, env: safeEnv() });
  const tsx = path.join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const { stdout } = await execFileP(process.execPath, [tsx, file], { timeout: 30000, env: safeEnv() });
  return extractResult(stdout);
}

async function assertRoundTripEquivalent(
  lang: CompactLanguage,
  originalSource: string,
  fnName: string,
  inputs: unknown[][],
): Promise<string> {
  const conv = convertToCompactDsl({ sourceText: originalSource, language: lang });
  expect(conv.rejections, JSON.stringify(conv.rejections)).toHaveLength(0);
  expect(conv.functions.map(f => f.name)).toContain(fnName);
  const fn = conv.functions.find(f => f.name === fnName)!;
  const contract = validateCompactContract(fn.dsl);
  expect(contract).toHaveLength(0);
  const code = await generateFromDsl(lang, fn.dsl);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `tmc-compact-${lang}-`));
  try {
    const originalOut = await runHarness(lang, originalSource, fnName, inputs, dir, 'original');
    const generatedOut = await runHarness(lang, code, fnName, inputs, dir, 'generated');
    expect(generatedOut).toEqual(originalOut);
    for (const item of generatedOut as Array<{ e?: string }>) {
      expect(item.e, `original/generated threw: ${item.e}`).toBeUndefined();
    }
    return code;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('compact opcode converter — TypeScript', () => {
  it('converts a pure function deterministically and round-trips through the compiler', async () => {
    const src = `export function add(a: number, b: number): number {\n  return a + b;\n}\n`;
    const r1 = convertToCompactDsl({ sourceText: src, language: 'typescript' });
    const r2 = convertToCompactDsl({ sourceText: src, language: 'typescript' });
    expect(r1.ok).toBe(true);
    expect(r1.dsl).toBe(r2.dsl);
    expect(r1.dsl).toBe('A=add\nA1\nA1.2=a:number\nA1.2=b:number\nA1.5=number\nA5.1=a + b');
    expect(validateCompactContract(r1.dsl)).toHaveLength(0);
    const code = await assertRoundTripEquivalent('typescript', src, 'add', [[2, 3], [0, 0], [-4, 10]]);
    expect(code).toContain('export function add(a: number, b: number): number');
  });

  it('keeps an explicit non-number return type through A1.5 so tsc accepts predicates', async () => {
    const src = `export function isEven(n: number): boolean {\n  return n % 2 === 0;\n}\n`;
    const r = convertToCompactDsl({ sourceText: src, language: 'typescript' });
    expect(r.ok).toBe(true);
    expect(r.dsl).toContain('A1.5=boolean');
    const code = await assertRoundTripEquivalent('typescript', src, 'isEven', [[0], [1], [2], [7], [-3]]);
    expect(code).toContain('): boolean');
  });

  it('converts loops and local variables without duplicate slot keys', async () => {
    const src = `export function sumTo(n: number): number {\n  let sum = 0;\n  for (let i = 1; i <= n; i++) {\n    sum += i;\n  }\n  return sum;\n}\n`;
    const r = convertToCompactDsl({ sourceText: src, language: 'typescript' });
    expect(r.ok).toBe(true);
    expect(r.dsl).toContain('A4#1.1=sum');
    expect(r.dsl).toContain('A4#1.2=0');
    expect(r.dsl).toContain('A2#1.1=i = 1');
    expect(r.dsl).toContain('A2#1.2=i <= n');
    expect(r.dsl).toContain('A2#1.3=i += 1');
    expect(r.dsl).toContain('A2#1.4=sum += i');
    expect(r.dsl).not.toMatch(/A2#1\.2=.*\blet\b/);
    expect(() => parseCompactOpcodeDsl(r.dsl)).not.toThrow();
    const parsed = parseCompactOpcodeDsl(r.dsl);
    expect(parsed.diagnostics.filter(d => d.code === 'DUPLICATE_COMPACT_SLOT')).toHaveLength(0);
    await assertRoundTripEquivalent('typescript', src, 'sumTo', [[0], [1], [5], [10], [25]]);
  });

  it('supports early returns in if branches and a trailing return', async () => {
    const src = `export function classify(n: number): string {\n  if (n < 0) return 'neg';\n  if (n === 0) {\n    return 'zero';\n  }\n  return 'pos';\n}\n`;
    const r = convertToCompactDsl({ sourceText: src, language: 'typescript' });
    expect(r.ok).toBe(true);
    expect(r.dsl).toContain('A3#1.2=return \'neg\'');
    expect(r.dsl).toContain('A3#2.2=return \'zero\'');
    await assertRoundTripEquivalent('typescript', src, 'classify', [[-5], [0], [7]]);
  });

  it('supports string/array operations and arrow functions', async () => {
    const arrays = `export function total(xs: number[]): number {\n  let s = 0;\n  for (let i = 0; i < xs.length; i++) {\n    s += xs[i];\n  }\n  return s;\n}\n`;
    const r = convertToCompactDsl({ sourceText: arrays, language: 'typescript' });
    expect(r.ok).toBe(true);
    expect(r.dsl).toContain('A1.2=xs:number[]');
    await assertRoundTripEquivalent('typescript', arrays, 'total', [[[]], [[1, 2, 3]], [[-1, 0, 4]]]);

    const arrows = `export const repeatText = (s: string, n: number): string => {\n  let out = '';\n  for (let i = 0; i < n; i++) {\n    out += s;\n  }\n  return out;\n};\n`;
    const arrowConv = convertToCompactDsl({ sourceText: arrows, language: 'typescript' });
    expect(arrowConv.ok).toBe(true);
    expect(arrowConv.functions[0]?.name).toBe('repeatText');
    await assertRoundTripEquivalent('typescript', arrows, 'repeatText', [['ab', 0], ['ab', 3], ['x', 2]]);
  });

  it('converts multiple functions with distinct aliases', () => {
    const src = `export function add1(x: number): number { return x + 1; }\nexport function double(x: number): number { return x * 2; }\n`;
    const r = convertToCompactDsl({ sourceText: src, language: 'typescript' });
    expect(r.ok).toBe(true);
    expect(r.functions.map(f => f.alias)).toEqual(['A', 'B']);
    expect(r.dsl).toContain('A=add1');
    expect(r.dsl).toContain('B=double');
  });
});

describe('compact opcode converter — JavaScript', () => {
  it('converts untyped JS functions and round-trips in Node', async () => {
    const src = `function fact(n) {\n  let r = 1;\n  for (let i = 2; i <= n; i++) {\n    r *= i;\n  }\n  return r;\n}\n`;
    const r = convertToCompactDsl({ sourceText: src, language: 'javascript' });
    expect(r.ok).toBe(true);
    expect(r.dsl).toContain('A1.2=n:any');
    await assertRoundTripEquivalent('javascript', src, 'fact', [[0], [1], [5], [7]]);
  });

  it('round-trips array helpers in JS', async () => {
    const src = `function total(xs) {\n  let s = 0;\n  for (let i = 0; i < xs.length; i++) {\n    s += xs[i];\n  }\n  return s;\n}\n`;
    await assertRoundTripEquivalent('javascript', src, 'total', [[[]], [[1, 2, 3]], [[5, -2, 10]]]);
  });
});

describe('compact opcode converter — Python', () => {
  it('converts typed Python and round-trips with Python 3', async () => {
    const src = `def add(a: int, b: int) -> int:\n    return a + b\n`;
    const r = convertToCompactDsl({ sourceText: src, language: 'python' });
    expect(r.ok).toBe(true);
    expect(r.dsl).toBe('A=add\nA1\nA1.2=a:number\nA1.2=b:number\nA1.5=number\nA5.1=a + b');
    await assertRoundTripEquivalent('python', src, 'add', [[2, 3], [0, 0], [-4, 10]]);
  });

  it('extracts docstrings and converts range() loops', async () => {
    const src = `def total(n):\n    """Return the sum of 1..n."""\n    s = 0\n    for i in range(1, n + 1):\n        s += i\n    return s\n`;
    const r = convertToCompactDsl({ sourceText: src, language: 'python' });
    expect(r.ok).toBe(true);
    expect(r.functions[0]?.docstring).toBe('Return the sum of 1..n.');
    expect(r.dsl).toContain('A2#1.1=i = 1');
    expect(r.dsl).toContain('A2#1.2=i < n + 1');
    await assertRoundTripEquivalent('python', src, 'total', [[0], [1], [5], [10]]);
  });

  it('supports if/else early returns and array indexing', async () => {
    const src = `def sign(x):\n    if x < 0:\n        return -1\n    elif x == 0:\n        return 0\n    else:\n        return 1\n`;
    const r = convertToCompactDsl({ sourceText: src, language: 'python' });
    expect(r.ok).toBe(false);
    expect(r.rejections[0]?.code).toBe('unsupported_construct:else_if_chain');

    const simple = `def sign(x):\n    if x < 0:\n        return -1\n    else:\n        return 1\n`;
    await assertRoundTripEquivalent('python', simple, 'sign', [[-5], [3]]);

    const arr = `def total(xs):\n    s = 0\n    for i in range(len(xs)):\n        s += xs[i]\n    return s\n`;
    await assertRoundTripEquivalent('python', arr, 'total', [[[]], [[1, 2, 3]], [[-1, 4, 5]]]);
  });

  it('rejects unsupported Python constructs with explicit reasons', () => {
    const cases: Array<[string, string]> = [
      [`async def f():\n    return 1\n`, 'unsupported_construct:async_await'],
      [`def f(x):\n    while x > 0:\n        x -= 1\n    return x\n`, 'unsupported_construct:while'],
      [`def f(x):\n    try:\n        return x\n    except Exception:\n        return 0\n`, 'unsupported_construct:try_catch'],
      [`def f(xs):\n    s = 0\n    for x in xs:\n        s += x\n    return s\n`, 'unsupported_construct:for_iter'],
      [`def f(xs):\n    s = 0\n    for i in range(len(xs)):\n        if xs[i] > 0:\n            s += 1\n    return s\n`, 'unsupported_construct:nested_control_flow'],
      [`def f(x):\n    return lambda y: y + x\n`, 'unsupported_construct:closure'],
      [`@cache\ndef f(x):\n    return x\n`, 'unsupported_construct:decorator'],
    ];
    for (const [src, code] of cases) {
      const r = convertToCompactDsl({ sourceText: src, language: 'python' });
      expect(r.functions, src).toHaveLength(0);
      expect(r.ok, src).toBe(false);
      expect(r.rejections.map(x => x.code), src).toContain(code);
    }
  });
});

describe('compact opcode converter — C#', () => {
  it('converts static C# methods, XML docs, loops and if/else and round-trips with dotnet', async () => {
    const addSrc = `public static class MathUtils
{
    /// <summary>Adds two numbers.</summary>
    public static int Add(int a, int b)
    {
        return a + b;
    }
}
`;
    const r = convertToCompactDsl({ sourceText: addSrc, language: 'csharp', filePath: 'MathUtils.cs' });
    expect(r.ok).toBe(true);
    expect(r.functions.map(f => f.name)).toEqual(['Add']);
    expect(r.dsl).toBe('A=Add\nA1\nA1.2=a:number\nA1.2=b:number\nA1.5=number\nA5.1=a + b');
    expect(r.functions[0]?.docstring).toBe('Adds two numbers.');
    expect(r.functions[0]?.docKind).toBe('xmldoc');
    expect(validateCompactContract(r.dsl)).toHaveLength(0);
    const addCode = await assertRoundTripEquivalent('csharp', addSrc, 'Add', [[2, 3], [0, 0], [-4, 10]]);
    expect(addCode).toContain('public static class TmcGenerated');
    expect(addCode).toContain('double Add(double a, double b)');

    const sumSrc = `public static class Sums
{
    public static int SumTo(int n)
    {
        int sum = 0;
        for (int i = 1; i <= n; i++)
        {
            sum += i;
        }
        return sum;
    }
}
`;
    const sum = convertToCompactDsl({ sourceText: sumSrc, language: 'csharp' });
    expect(sum.ok).toBe(true);
    expect(sum.dsl).toContain('A4#1.1=sum');
    expect(sum.dsl).toContain('A2#1.1=i = 1');
    expect(sum.dsl).toContain('A2#1.2=i <= n');
    expect(sum.dsl).toContain('A2#1.3=i += 1');
    expect(sum.dsl).toContain('A2#1.4=sum += i');
    expect(sum.dsl).not.toMatch(/\b(?:let|int|return)\b.*=/);
    await assertRoundTripEquivalent('csharp', sumSrc, 'SumTo', [[0], [1], [5], [10]]);

    const classifySrc = `public static class Classifier
{
    public static string Classify(int n)
    {
        if (n < 0) return "neg";
        if (n == 0)
        {
            return "zero";
        }
        else
        {
            return "pos";
        }
    }
}
`;
    const cls = convertToCompactDsl({ sourceText: classifySrc, language: 'csharp' });
    expect(cls.ok).toBe(true);
    expect(cls.dsl).toContain('A3#1.2=return "neg"');
    await assertRoundTripEquivalent('csharp', classifySrc, 'Classify', [[-5], [0], [7]]);
  });

  it('rejects unsupported C# constructs with explicit reasons while converting siblings', () => {
    const cases: Array<[string, string]> = [
      [`public class Inst { public int Add(int a, int b) { return a + b; } }`, 'unsupported_construct:instance_method'],
      [`public static class C { private static int X; public static int F(int a) { return a + X; } }`, 'unsupported_construct:undeclared_reference'],
      [`public class C : B { public static int F(int a) { return a; } }`, 'unsupported_construct:inheritance'],
      [`public static class C { public static int F(int[] xs) { return xs.Where(x => x > 0).Count(); } }`, 'unsupported_construct:closure'],
      [`public static class C { public static int F(int[] xs) { return xs.Count(); } }`, 'unsupported_construct:linq'],
      [`public static class C { public static async Task<int> F(int a) { return await Task.FromResult(a); } }`, 'unsupported_construct:async_await'],
      [`public static class C { public static int F(int a) { try { return a; } catch { return 0; } } }`, 'unsupported_construct:try_catch'],
      [`public static class C { public static int F(int a) { if (a < 0) throw new Exception(); return a; } }`, 'unsupported_construct:throw'],
      [`public static class C { public static T F<T>(T x) { return x; } }`, 'unsupported_construct:generics'],
      [`public static class C { public static int F(ref int a) { return a; } }`, 'unsupported_construct:ref_out'],
      [`public static class C { public static int F(out int a) { a = 1; return a; } }`, 'unsupported_construct:ref_out'],
      [`public static class C { public static int F(int[] xs) { int s = 0; for (int i = 0; i < xs.Length; i++) { if (xs[i] > 0) s += xs[i]; } return s; } }`, 'unsupported_construct:nested_control_flow'],
      [`public static class C { public static int F(int n) { while (n > 0) n--; return n; } }`, 'unsupported_construct:while'],
      [`public static class C { public static int F(int n) { switch (n) { case 1: return 1; default: return 0; } } }`, 'unsupported_construct:switch'],
      [`public static class C { public static int F(int n = 2) { return n; } }`, 'unsupported_construct:default_parameter'],
    ];
    for (const [src, code] of cases) {
      const r = convertToCompactDsl({ sourceText: src, language: 'csharp' });
      expect(r.functions, src).toHaveLength(0);
      expect(r.ok, src).toBe(false);
      expect(r.rejections.map(x => x.code), src).toContain(code);
    }
    const mixed = convertToCompactDsl({
      sourceText: `public class C { public int Inst(int a) { return a; } public static int Add(int a, int b) { return a + b; } }`,
      language: 'csharp',
    });
    expect(mixed.functions.map(f => f.name)).toEqual(['Add']);
    expect(mixed.rejections.map(x => x.code)).toContain('unsupported_construct:instance_method');
  });
});

function resolveTestGit(): string {
  const envBin = process.env['TMC_GIT_BIN'];
  if (envBin && fs.existsSync(envBin)) return envBin;
  const portable = path.join(os.tmpdir(), 'opencode', 'mingit', 'cmd', 'git.exe');
  if (fs.existsSync(portable)) return portable;
  return 'git';
}

describe('shallow local git fetching', () => {
  it('clones shallowly and mines function-file and single-commit diff candidates', async () => {
    const git = resolveTestGit();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmc-shallow-git-'));
    const repo = path.join(dir, 'repo');
    const clone = path.join(dir, 'clone');
    const gitRun = async (cwd: string, args: string[]) => {
      const { stdout } = await execFileP(git, ['-C', cwd, ...args], { timeout: 30000, env: safeEnv() });
      return String(stdout);
    };
    try {
      fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
      await execFileP(git, ['init', '-b', 'main'], { cwd: repo, timeout: 30000, env: safeEnv() });
      await gitRun(repo, ['config', 'user.name', 'TMC Test']);
      await gitRun(repo, ['config', 'user.email', 'tmc@example.com']);
      const mathFile = path.join(repo, 'src', 'MathUtils.cs');
      fs.writeFileSync(mathFile, `public static class MathUtils\n{\n    public static int Add(int a, int b)\n    {\n        return a - b;\n    }\n}\n`);
      await gitRun(repo, ['add', '.']);
      await gitRun(repo, ['commit', '-m', 'Initial math utilities']);
      fs.writeFileSync(path.join(repo, 'src', 'Other.cs'), `public static class Other\n{\n    public static int Inc(int x)\n    {\n        return x + 1;\n    }\n}\n`);
      await gitRun(repo, ['add', '.']);
      await gitRun(repo, ['commit', '-m', 'Add helper file']);
      fs.writeFileSync(mathFile, `public static class MathUtils\n{\n    public static int Add(int a, int b)\n    {\n        return a + b;\n    }\n}\n`);
      await gitRun(repo, ['add', 'src/MathUtils.cs']);
      await gitRun(repo, ['commit', '-m', 'Fix Add to return sum']);

      const url = `file:///${repo.replace(/\\/g, '/')}`;
      const cloned = await cloneShallowGit(url, clone, 'main', 2);
      expect(cloned).toBe(true);
      expect(fs.existsSync(path.join(clone, '.git', 'shallow'))).toBe(true);
      expect((await gitRun(clone, ['rev-list', '--count', 'HEAD'])).trim()).toBe('2');

      let total = 0;
      const emitted: Candidate[] = [];
      const counts = await mineLocalRepo({
        repo: 'fixture/MathRepo',
        repoUrl: 'https://example.invalid/fixture/MathRepo',
        languages: ['csharp'],
        gitDir: clone,
        branch: 'main',
        stars: 1,
        license: 'MIT',
        perRepoFiles: 4,
        commitsPerRepo: 2,
        withDiffs: true,
        gitCommitCap: 50,
        limit: 20,
        getTotal: () => total,
        emit: (cand: any) => {
          emitted.push(cand);
          total++;
          return true;
        },
      });
      const files = emitted.filter(c => c.kind === 'file');
      const diffs = emitted.filter(c => c.kind === 'diff');
      expect(counts.files).toBe(files.length);
      expect(counts.diffs).toBe(diffs.length);
      expect(files.length).toBeGreaterThanOrEqual(1);
      expect(files.some(c => c.file_path === 'src/MathUtils.cs' && c.content?.includes('return a + b;'))).toBe(true);
      expect(diffs.length).toBeGreaterThanOrEqual(1);
      const diff = diffs.find(c => c.file_path === 'src/MathUtils.cs');
      expect(diff?.commit_message).toBe('Fix Add to return sum');
      expect(diff?.before_content).toContain('return a - b;');
      expect(diff?.after_content).toContain('return a + b;');
      expect(diff?.patch).toContain('-        return a - b;');
      expect(diff?.patch).toContain('+        return a + b;');
      expect(diff?.parent_sha).toMatch(/^[0-9a-f]{40}$/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);
});

describe('compact opcode converter — unsupported constructs', () => {
  it('classifies and skips class/import/interface constructs', () => {
    const ts = convertToCompactDsl({
      sourceText: `import { x } from './x';\nexport class Box { v = 1; }\nexport interface I { a: number }\nexport function add(a: number, b: number): number { return a + b; }`,
      language: 'typescript',
    });
    expect(ts.ok).toBe(true);
    expect(ts.functions.map(f => f.name)).toEqual(['add']);
    const codes = ts.skipped.map(s => s.code);
    expect(codes).toContain('unsupported_construct:import');
    expect(codes).toContain('unsupported_construct:class');
    expect(codes).toContain('unsupported_construct:interface');

    const py = convertToCompactDsl({
      sourceText: `import math\nclass A:\n    pass\ndef add(a, b):\n    return a + b\n`,
      language: 'python',
    });
    expect(py.ok).toBe(true);
    expect(py.functions.map(f => f.name)).toEqual(['add']);
    expect(py.skipped.map(s => s.code)).toContain('unsupported_construct:import');
    expect(py.skipped.map(s => s.code)).toContain('unsupported_construct:class');
  });

  it('rejects TS unsupported function constructs with a reason for each', () => {
    const cases: Array<[string, string]> = [
      [`export async function f(x: number): Promise<number> { return x; }`, 'unsupported_construct:async_await'],
      [`export function* gen(n: number): number { yield n; }`, 'unsupported_construct:generator'],
      [`export function id<T>(x: T): T { return x; }`, 'unsupported_construct:generics'],
      [`export function f(n: number): number { while (n > 0) { n -= 1; } return n; }`, 'unsupported_construct:while'],
      [`export function f(n: number): number { try { return n; } catch (e) { return 0; } }`, 'unsupported_construct:try_catch'],
      [`export function f(xs: number[]): number { let s = 0; for (const x of xs) { s += x; } return s; }`, 'unsupported_construct:for_of'],
      [`export function f(n: number): number { let s = 0; for (let i = 0; i < n; i++) { if (i > 2) s += i; } return s; }`, 'unsupported_construct:nested_control_flow'],
      [`export function f(n: number): number { if (n > 0) { if (n > 5) { return 9; } return 1; } return 0; }`, 'unsupported_construct:nested_control_flow'],
      [`export function f(n: number): number { if (n === 0) return 0; else if (n < 0) return -1; return 1; }`, 'unsupported_construct:else_if_chain'],
      [`export function f(n: number): number { return [1, 2].map((x) => x + n)[0]!; }`, 'unsupported_construct:closure'],
      [`export function f(o: { a: number }): number { return o.a; }`, 'unsupported_construct:complex_type'],
      [`export function f(n: number = 2): number { return n; }`, 'unsupported_construct:default_parameter'],
      [`export function f(...xs: number[]): number { return xs.length; }`, 'unsupported_construct:rest_parameter'],
      [`export function f(n: number): number { let x: number; return n; }`, 'unsupported_construct:uninitialized_variable'],
    ];
    for (const [src, code] of cases) {
      const r = convertToCompactDsl({ sourceText: src, language: 'typescript' });
      expect(r.functions, src).toHaveLength(0);
      expect(r.ok, src).toBe(false);
      expect(r.rejections.map(x => x.code), src).toContain(code);
    }
  });
});

describe('compact DSL contract validation', () => {
  it('flags every contract violation category', () => {
    expect(validateCompactContract('```tmc\nA=add\nA1\n```').map(v => v.code)).toContain('CONTRACT_VIOLATION:markdown');
    expect(validateCompactContract('+EXECUTE entry=A').map(v => v.code)).toContain('CONTRACT_VIOLATION:execute');
    expect(validateCompactContract('A=add\nA1\nA1.6=content=abc').map(v => v.code)).toContain('CONTRACT_VIOLATION:content_field');
    expect(validateCompactContract('A=add\nA1\nA1.6=def other():\nA5.1=1').map(v => v.code)).toContain('CONTRACT_VIOLATION:raw_source');

    const dup = validateCompactContract('A=f\nA1\nA3#1.1=a > 0\nA3#1.1=b > 0\nA3#1.2=return 1');
    expect(dup.map(v => v.code)).toContain('DUPLICATE_COMPACT_SLOT');

    const loopDecl = validateCompactContract('A=f\nA1\nA2#1.1=i = 0\nA2#1.2=let i < n\nA2#1.3=i += 1\nA2#1.4=s += i');
    expect(loopDecl.map(v => v.code)).toContain('CONTRACT_VIOLATION:declaration_in_loop_slot');

    expect(validateCompactContract('A=f\nA1\nA4#1.1=sum:number\nA4#1.2=0\nA5.1=sum').map(v => v.code))
      .toContain('CONTRACT_VIOLATION:type_leak_in_variable_slot');
    expect(validateCompactContract('A=f\nA1\nA5.1=return x').map(v => v.code)).toContain('CONTRACT_VIOLATION:return_in_return_slot');
    expect(validateCompactContract('A=f\nA1\nA3#1.1=x\nA3#1.2=if y: return 1').map(v => v.code))
      .toContain('CONTRACT_VIOLATION:nested_control_flow_in_slot');
    expect(validateCompactContract('A=f\nA1\nA2#1.1=i = 0\nA2#1.2=i < n\nA2#1.3=i += 1\nA2#1.4=for j in x: s += j').map(v => v.code))
      .toContain('CONTRACT_VIOLATION:nested_control_flow_in_slot');
  });

  it('builds inline and block +FILE patches that parse back to the same DSL', () => {
    const dsl = 'A=add\nA1\nA1.2=a:number\nA1.2=b:number\nA5.1=a + b';
    const inline = toCompactFilePatch({ path: 'src/add.ts', lang: 'typescript', dsl, form: 'inline' });
    expect(inline.startsWith('+FILE path="src/add.ts" lang="typescript" dsl="')).toBe(true);
    expect(inline).not.toContain('content=');
    const p1 = parseOpcodePatch(inline);
    expect(p1.diagnostics).toHaveLength(0);
    expect(p1.patches[0]?.kind).toBe('create_file');
    if (p1.patches[0]?.kind === 'create_file') expect(p1.patches[0].dsl).toBe(dsl);

    const block = toCompactFilePatch({ path: 'src/add.ts', lang: 'typescript', dsl, form: 'block' });
    const p2 = parseOpcodePatch(block);
    expect(p2.diagnostics).toHaveLength(0);
    if (p2.patches[0]?.kind === 'create_file') expect(p2.patches[0].dsl).toBe(dsl);
  });
});

describe('minimal opcode patch from before/after', () => {
  const parseOps = (ops: string[]) => {
    const res = parseOpcodePatch(ops.join('\n'));
    expect(res.diagnostics, JSON.stringify(res.diagnostics)).toHaveLength(0);
    return res;
  };

  it('emits a single return update for an expression change', () => {
    const before = 'export function add(a: number, b: number): number { return a + b; }';
    const after = 'export function add(a: number, b: number): number { return a - b; }';
    const p = buildMinimalOpcodePatch({ sourceText: before }, { sourceText: after });
    expect(p.ok).toBe(true);
    expect(p.ops).toEqual(['[A.F1.R1 expr="a - b"]']);
    expect(p.patch.startsWith('PATCH:\n')).toBe(true);
    const parsed = parseOps(p.ops);
    expect(parsed.patches[0]?.kind).toBe('update_node');
    if (parsed.patches[0]?.kind === 'update_node') {
      expect(parsed.patches[0].changes['expr']).toBe('a - b');
    }
  });

  it('emits +IF1 for an added early-return guard', () => {
    const before = 'export function f(n: number): number { let s = 0; return s + n; }';
    const after = 'export function f(n: number): number { if (n < 0) return 0; let s = 0; return s + n; }';
    const p = buildMinimalOpcodePatch({ sourceText: before }, { sourceText: after });
    expect(p.ok).toBe(true);
    expect(p.ops).toEqual(['[A.F1 +IF1 cond="n < 0" body="return 0"]']);
    const parsed = parseOps(p.ops);
    expect(parsed.patches[0]?.kind).toBe('insert_node');
  });

  it('emits +STMT for an added statement, +R for an added return and deletes with (A.F1.L1)', () => {
    const addStmtBefore = 'export function f(n: number): number { let s = 0; return s + n; }';
    const addStmtAfter = 'export function f(n: number): number { let s = 0; s += 1; return s + n; }';
    const stmtPatch = buildMinimalOpcodePatch({ sourceText: addStmtBefore }, { sourceText: addStmtAfter });
    expect(stmtPatch.ok).toBe(true);
    expect(stmtPatch.ops).toEqual(['[A.F1 +STMT "s += 1"]']);
    parseOps(stmtPatch.ops);

    const addRetBefore = 'export function g(n: number): number { let s = 0; if (n < 0) return 0; for (let i = 0; i < n; i++) { s += i; } }';
    const addRetAfter = 'export function g(n: number): number { let s = 0; if (n < 0) return 0; for (let i = 0; i < n; i++) { s += i; } return s; }';
    const retPatch = buildMinimalOpcodePatch({ sourceText: addRetBefore }, { sourceText: addRetAfter });
    expect(retPatch.ok).toBe(true);
    expect(retPatch.ops).toEqual(['[A.F1 +R expr=s]']);
    parseOps(retPatch.ops);

    const delBefore = 'export function h(n: number): number { let s = 0; for (let i = 0; i < n; i++) { s += i; } return s; }';
    const delAfter = 'export function h(n: number): number { let s = 0; return s; }';
    const delPatch = buildMinimalOpcodePatch({ sourceText: delBefore }, { sourceText: delAfter });
    expect(delPatch.ok).toBe(true);
    expect(delPatch.ops).toEqual(['(A.F1.L1)']);
    parseOps(delPatch.ops);
  });

  it('emits paired loop-init and return updates for Python before/after', () => {
    const before = 'def f(n):\n    s = 0\n    for i in range(n):\n        s += i\n    return s\n';
    const after = 'def f(n):\n    s = 0\n    for i in range(1, n):\n        s += i\n    return s + 1\n';
    const p = buildMinimalOpcodePatch({ sourceText: before, language: 'python' }, { sourceText: after, language: 'python' });
    expect(p.ok).toBe(true);
    expect(p.ops).toEqual(['[A.F1.L1 init=1]', '[A.F1.R1 expr="s + 1"]']);
    parseOps(p.ops);
  });

  it('reports a clean diagnostic when the patch cannot be expressed minimally', () => {
    const before = 'export function f(n: number): number { if (n > 0) return n; return 0; }';
    const after = 'export function f(n: number): number { if (n > 0) return n; else return -1; }';
    const p = buildMinimalOpcodePatch({ sourceText: before }, { sourceText: after });
    expect(p.ok).toBe(false);
    expect(p.diagnostics[0]?.code).toMatch(/^unsupported_patch:/);
  });
});

describe('parser A1.5 return type slot', () => {
  it('accepts an explicit return type and rejects duplicates', () => {
    const ast = parseCompactOpcodeDsl('A=isEven\nA1\nA1.2=n:number\nA1.5=boolean\nA5.1=n % 2 === 0');
    expect(ast.diagnostics.filter(d => d.severity === 'error')).toHaveLength(0);
    expect(ast.nodes[0]).toMatchObject({ name: 'isEven', returnType: 'boolean' });

    const dup = parseCompactOpcodeDsl('A=f\nA1\nA1.5=number\nA1.5=string');
    expect(dup.diagnostics.some(d => d.code === 'DUPLICATE_COMPACT_SLOT')).toBe(true);

    const bad = parseCompactOpcodeDsl('A=f\nA1\nA1.5=number | string');
    expect(bad.diagnostics.some(d => d.code === 'INVALID_COMPACT_RETURN_TYPE')).toBe(true);
  });
});
