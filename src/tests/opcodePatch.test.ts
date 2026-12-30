import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as os from 'os';
import { parseAgentOutput } from '../agents/agentOutputParser.js';
import { parseOpcodePatch, parseKeyValuePairs } from '../patch/opcodePatchParser.js';
import { applyOpcodePatches } from '../patch/opcodePatchApplier.js';
import { buildExplainText } from '../patch/opcodePatchExplain.js';
import { buildAgentRegistry } from '../indexer/agentAliasBuilder.js';
import {
  saveAgentAliasRegistry,
  saveAgentNodeRegistry,
  saveAgentRepoIndex,
  saveAgentRepoIndexText,
} from '../indexer/agentAliasStorage.js';
import { buildRepoIndexText } from '../indexer/agentAliasBuilder.js';

// ── Helpers ───────────────────────────────────────────────────────────────

let tmpDir: string;

beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tmc-opcode-test-'));
});

afterAll(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

async function makeFixture(name: string, tsContent: string): Promise<{ dir: string; tmcDir: string }> {
  const dir = path.join(tmpDir, name);
  const tmcDir = path.join(dir, '.tmc');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'service.ts'), tsContent, 'utf-8');

  // Build agent registry
  const result = await buildAgentRegistry({ rootDir: dir , aliasScheme: 'letter' });
  await saveAgentAliasRegistry(tmcDir, result.registry);
  await saveAgentNodeRegistry(tmcDir, result.nodeRegistry);
  await saveAgentRepoIndex(tmcDir, result.repoIndex);
  await saveAgentRepoIndexText(tmcDir, buildRepoIndexText(result.repoIndex));

  return { dir, tmcDir };
}

async function makePythonFixture(name: string, pyContent: string): Promise<{ dir: string; tmcDir: string }> {
  const dir = path.join(tmpDir, name);
  const tmcDir = path.join(dir, '.tmc');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'service.py'), pyContent, 'utf-8');

  const result = await buildAgentRegistry({ rootDir: dir , aliasScheme: 'letter' });
  await saveAgentAliasRegistry(tmcDir, result.registry);
  await saveAgentNodeRegistry(tmcDir, result.nodeRegistry);
  await saveAgentRepoIndex(tmcDir, result.repoIndex);
  await saveAgentRepoIndexText(tmcDir, buildRepoIndexText(result.repoIndex));

  return { dir, tmcDir };
}

async function readTs(dir: string): Promise<string> {
  return fs.readFile(path.join(dir, 'service.ts'), 'utf-8');
}

async function readPy(dir: string): Promise<string> {
  return fs.readFile(path.join(dir, 'service.py'), 'utf-8');
}

// ── Parser Tests ──────────────────────────────────────────────────────────

describe('parseKeyValuePairs', () => {
  it('parses simple key=value', () => {
    const result = parseKeyValuePairs('expr=result');
    expect(result['expr']).toBe('result');
  });

  it('parses quoted value with spaces', () => {
    const result = parseKeyValuePairs('body="throw new NotFoundError(\'msg\')"');
    expect(result['body']).toBe("throw new NotFoundError('msg')");
  });

  it('parses multiple pairs', () => {
    const result = parseKeyValuePairs('cond=!user body=throwError');
    expect(result['cond']).toBe('!user');
    expect(result['body']).toBe('throwError');
  });

  it('parses mixed quoted and unquoted', () => {
    const result = parseKeyValuePairs('cond=!user body="throw new Error()"');
    expect(result['cond']).toBe('!user');
    expect(result['body']).toBe('throw new Error()');
  });
});

describe('parseOpcodePatch — update_node', () => {
  it('parses [A.F1.R1 expr=result]', () => {
    const result = parseOpcodePatch('[A.F1.R1 expr=result]');
    expect(result.diagnostics).toHaveLength(0);
    expect(result.patches).toHaveLength(1);
    const p = result.patches[0]!;
    expect(p.kind).toBe('update_node');
    expect(p.target).toBe('A.F1.R1');
    expect((p as any).changes['expr']).toBe('result');
  });

  it('parses [A.F1.L1 init=3]', () => {
    const result = parseOpcodePatch('[A.F1.L1 init=3]');
    expect(result.diagnostics).toHaveLength(0);
    const p = result.patches[0]!;
    expect(p.kind).toBe('update_node');
    expect((p as any).changes['init']).toBe('3');
  });
});

describe('parseOpcodePatch — delete_node', () => {
  it('parses (A.F1.L2)', () => {
    const result = parseOpcodePatch('(A.F1.L2)');
    expect(result.diagnostics).toHaveLength(0);
    const p = result.patches[0]!;
    expect(p.kind).toBe('delete_node');
    expect(p.target).toBe('A.F1.L2');
  });
});

describe('parseOpcodePatch — insert_node', () => {
  it('parses [A.F1 +IF1 cond=!user body=throwError]', () => {
    const result = parseOpcodePatch('[A.F1 +IF1 cond=!user body=throwError]');
    expect(result.diagnostics).toHaveLength(0);
    const p = result.patches[0]!;
    expect(p.kind).toBe('insert_node');
    expect((p as any).nodeKind).toBe('if');
    expect((p as any).requestedAlias).toBe('IF1');
    expect((p as any).fields['cond']).toBe('!user');
    expect((p as any).fields['body']).toBe('throwError');
  });

  it('parses insert with quoted body', () => {
    const result = parseOpcodePatch('[A.F1 +IF1 cond=!user body="throw new NotFoundError(\'Not found\')"]');
    expect(result.diagnostics).toHaveLength(0);
    const p = result.patches[0]!;
    expect((p as any).fields['body']).toBe("throw new NotFoundError('Not found')");
  });

  it('parses return insert with an expression containing spaces', () => {
    const result = parseOpcodePatch('[A.F1 +R4 expr=a * b]');
    expect(result.diagnostics).toHaveLength(0);
    const p = result.patches[0]!;
    expect(p.kind).toBe('insert_node');
    expect((p as any).nodeKind).toBe('return');
    expect((p as any).requestedAlias).toBe('R4');
    expect((p as any).fields['expr']).toBe('a * b');
  });
});

describe('parseOpcodePatch — insert_statement', () => {
  it('parses [A.F1 +STMT "const result = user.name"]', () => {
    const result = parseOpcodePatch('[A.F1 +STMT "const result = user.name"]');
    expect(result.diagnostics).toHaveLength(0);
    const p = result.patches[0]!;
    expect(p.kind).toBe('insert_statement');
    expect((p as any).statement).toBe('const result = user.name');
  });
});

describe('parseOpcodePatch - create_file', () => {
  it('parses [+FILE path=... lang=... dsl=...] with escaped newlines', () => {
    const result = parseOpcodePatch('[+FILE path="examples/calculator.py" lang="python" dsl="A=add\\nA1\\nA1.2=a:number\\nA1.2=b:number\\nA5.1=a+b"]');
    expect(result.diagnostics).toHaveLength(0);
    expect(result.patches).toHaveLength(1);
    const p = result.patches[0]!;
    expect(p.kind).toBe('create_file');
    expect(p.target).toBe('examples/calculator.py');
    expect((p as any).lang).toBe('python');
    expect((p as any).dsl).toContain('A=add');
  });

  it('decodes double-escaped newlines from shell arguments', () => {
    const result = parseOpcodePatch('[+FILE path="examples/calculator.py" lang="python" dsl="A=add\\\\nA1\\\\nA1.2=a:number\\\\nA1.2=b:number\\\\nA5.1=a+b"]');
    expect(result.diagnostics).toHaveLength(0);
    expect((result.patches[0] as any).dsl).toBe('A=add\nA1\nA1.2=a:number\nA1.2=b:number\nA5.1=a+b');
  });

  it('rejects +FILE content field', () => {
    const result = parseOpcodePatch('[+FILE path="examples/calculator.py" lang="python" content="def add(a, b):\\n    return a+b"]');
    expect(result.diagnostics.some(d => d.code === 'FORBIDDEN_CREATE_FILE_CONTENT')).toBe(true);
  });
});

describe('parseOpcodePatch — update_function', () => {
  it('parses [A.F1 ret=result]', () => {
    const result = parseOpcodePatch('[A.F1 ret=result]');
    expect(result.diagnostics).toHaveLength(0);
    const p = result.patches[0]!;
    expect(p.kind).toBe('update_function');
    expect((p as any).changes['ret']).toBe('result');
  });
});

describe('parseOpcodePatch — multiple patches', () => {
  it('parses multiple lines', () => {
    const input = `[A.F1.R1 expr=result]
(A.F1.L2)
[A.F1 +IF1 cond=!user body=throw]`;
    const result = parseOpcodePatch(input);
    expect(result.diagnostics).toHaveLength(0);
    expect(result.patches).toHaveLength(3);
    expect(result.patches[0]!.kind).toBe('update_node');
    expect(result.patches[1]!.kind).toBe('delete_node');
    expect(result.patches[2]!.kind).toBe('insert_node');
  });

  it('skips comment lines', () => {
    const input = `# This is a comment
[A.F1.R1 expr=result]
// Another comment`;
    const result = parseOpcodePatch(input);
    expect(result.patches).toHaveLength(1);
  });
});

describe('parseOpcodePatch — error handling', () => {
  it('reports error for missing value', () => {
    const result = parseOpcodePatch('[A.F1.R1 expr=]');
    expect(result.diagnostics.length).toBeGreaterThan(0);
    expect(result.diagnostics[0]!.severity).toBe('error');
  });

  it('reports error for unrecognized format', () => {
    const result = parseOpcodePatch('A.F1.R1 expr=result');
    expect(result.diagnostics.length).toBeGreaterThan(0);
    expect(result.diagnostics[0]!.code).toBe('INVALID_OPCODE_SYNTAX');
  });

  it('reports error for unknown insert kind', () => {
    const result = parseOpcodePatch('[A.F1 +UNKNOWN count=5]');
    expect(result.diagnostics.length).toBeGreaterThan(0);
    expect(result.diagnostics[0]!.code).toBe('UNSUPPORTED_INSERT_KIND');
  });
});

// ── Applier Tests — Alias Resolution ─────────────────────────────────────

describe('Alias Resolution — unknown alias', () => {
  it('returns UNKNOWN_ALIAS error for non-existent alias', async () => {
    const { dir, tmcDir } = await makeFixture(
      'res_unknown',
      'export function sum(a: number, b: number): number { return a + b; }'
    );
    const { patches } = parseOpcodePatch('[A.F9.R1 expr=result]');
    const result = await applyOpcodePatches({ patches, tmcDir, dryRun: true });
    expect(result.ok).toBe(false);
    expect(result.diagnostics.some(d => d.code === 'UNKNOWN_ALIAS')).toBe(true);
  });

  it('returns REGISTRY_NOT_FOUND when no .tmc directory', async () => {
    const { patches } = parseOpcodePatch('[A.F1.R1 expr=result]');
    const result = await applyOpcodePatches({ patches, tmcDir: '/nonexistent/.tmc', dryRun: true });
    expect(result.ok).toBe(false);
    expect(result.diagnostics[0]!.code).toBe('REGISTRY_NOT_FOUND');
  });
});

describe('Alias Resolution — node kind mismatch', () => {
  it('returns NODE_KIND_MISMATCH when using expr on a loop node', async () => {
    const { dir, tmcDir } = await makeFixture(
      'res_mismatch',
      `export function sumArr(arr: number[]): number {
  let t = 0;
  for (const x of arr) { t += x; }
  return t;
}`
    );
    // A.F1.L1 is a loop node, expr= only works on return
    const loopAlias = 'A.F1.L1';
    const { patches } = parseOpcodePatch(`[${loopAlias} expr=result]`);
    const result = await applyOpcodePatches({ patches, tmcDir, dryRun: true });
    expect(result.ok).toBe(false);
    expect(result.diagnostics.some(d => d.code === 'NODE_KIND_MISMATCH')).toBe(true);
  });
});

// ── Applier Tests — Dry Run ───────────────────────────────────────────────

describe('Dry Run', () => {
  it('dry-run does not write files', async () => {
    const content = 'export function sum(a: number, b: number): number { return a + b; }';
    const { dir, tmcDir } = await makeFixture('dryrun_test', content);

    const { patches } = parseOpcodePatch('[A.F1.R1 expr=42]');
    const result = await applyOpcodePatches({ patches, tmcDir, dryRun: true });

    expect(result.dryRun).toBe(true);
    expect(result.applied).toBe(0);

    // File should be unchanged
    const after = await readTs(dir);
    expect(after).toBe(content);
  });

  it('dry-run produces plans', async () => {
    const { dir, tmcDir } = await makeFixture(
      'dryrun_plans',
      'export function sum(a: number, b: number): number { return a + b; }'
    );
    const { patches } = parseOpcodePatch('[A.F1.R1 expr=42]');
    const result = await applyOpcodePatches({ patches, tmcDir, dryRun: true });
    expect(result.ok).toBe(true);
    expect(result.plans).toHaveLength(1);
    expect(result.plans[0]!.filePath).toContain('service.ts');
  });

  it('dry-run validates that a symbol-level patch is applicable', async () => {
    const { tmcDir } = await makeFixture('dryrun_unpatchable_symbol', 'const a = 1;');
    const { patches } = parseOpcodePatch('[A.V1 ret=2]');
    const result = await applyOpcodePatches({ patches, tmcDir, dryRun: true });

    expect(result.ok).toBe(false);
    expect(result.diagnostics.some(d => d.code === 'FUNCTION_NOT_FOUND')).toBe(true);
  });

  it('does not save partial TypeScript changes when one patch fails', async () => {
    const content = `export function sum(): number {
  return 1;
}

const a = 1;`;
    const { dir, tmcDir } = await makeFixture('apply_partial_failure', content);
    const { patches } = parseOpcodePatch(`[A.F1.R1 expr=42]
[A.V1 ret=2]`);
    const result = await applyOpcodePatches({ patches, tmcDir, dryRun: false });

    expect(result.ok).toBe(false);
    expect(result.applied).toBe(0);
    expect(await readTs(dir)).toBe(content);
  });
});

// ── Applier Tests — Update Return ─────────────────────────────────────────

describe('Create File', () => {
  it('dry-run plans a new file without writing it', async () => {
    const { dir, tmcDir } = await makeFixture(
      'create_file_dryrun',
      'export function sum(a: number, b: number): number { return a + b; }'
    );
    const { patches } = parseOpcodePatch('[+FILE path="examples/calculator.py" lang="python" dsl="A=add\\nA1\\nA1.2=a:number\\nA1.2=b:number\\nA5.1=a+b"]');
    const result = await applyOpcodePatches({ patches, tmcDir, dryRun: true });

    expect(result.ok).toBe(true);
    expect(result.applied).toBe(0);
    expect(result.plans[0]!.filePath).toBe('examples/calculator.py');
    await expect(fs.access(path.join(dir, 'examples', 'calculator.py'))).rejects.toThrow();
  });

  it('creates a new file on apply', async () => {
    const { dir, tmcDir } = await makeFixture(
      'create_file_apply',
      'export function sum(a: number, b: number): number { return a + b; }'
    );
    const { patches } = parseOpcodePatch('[+FILE path="examples/calculator.py" lang="python" dsl="A=add\\nA1\\nA1.2=a:number\\nA1.2=b:number\\nA5.1=a+b"]');
    const result = await applyOpcodePatches({ patches, tmcDir, dryRun: false });

    expect(result.ok).toBe(true);
    expect(result.applied).toBe(1);
    await expect(fs.readFile(path.join(dir, 'examples', 'calculator.py'), 'utf-8')).resolves.toBe('def add(a, b):\n    return a+b\n');
  });

  it('creates a calculator-style Python CLI with v1 compact DSL', async () => {
    const { dir, tmcDir } = await makeFixture(
      'create_file_v1_python_calculator_cli',
      'export function sum(a: number, b: number): number { return a + b; }'
    );
    const dsl = [
      'A=add',
      'A1',
      'A1.2=a:number',
      'A1.2=b:number',
      'A5.1=a+b',
      'B=subtract',
      'B1',
      'B1.2=a:number',
      'B1.2=b:number',
      'B5.1=a-b',
      'C=multiply',
      'C1',
      'C1.2=a:number',
      'C1.2=b:number',
      'C5.1=a*b',
      'D=divide',
      'D1',
      'D1.2=a:number',
      'D1.2=b:number',
      'D3#1.1=b == 0',
      "D3#1.2=return 'Error: division by zero'",
      'D5.1=a/b',
      'E=main',
      'E1',
      'E4#1.1=x',
      'E4#1.2=10',
      'E4#2.1=y',
      'E4#2.2=2',
      "E1.6=print('add:', add(x, y))",
      "E1.6=print('subtract:', subtract(x, y))",
      "E1.6=print('multiply:', multiply(x, y))",
      "E1.6=print('divide:', divide(x, y))",
      '@main=E',
    ].join('\\n');
    const { patches } = parseOpcodePatch(`[+FILE path="examples/calculator_cli.py" lang="python" dsl="${dsl}"]`);
    const result = await applyOpcodePatches({ patches, tmcDir, dryRun: false });

    expect(result.ok).toBe(true);
    await expect(fs.readFile(path.join(dir, 'examples', 'calculator_cli.py'), 'utf-8')).resolves.toBe(
      'def add(a, b):\n' +
      '    return a+b\n\n\n' +
      'def subtract(a, b):\n' +
      '    return a-b\n\n\n' +
      'def multiply(a, b):\n' +
      '    return a*b\n\n\n' +
      'def divide(a, b):\n' +
      '    if b == 0:\n' +
      "        return 'Error: division by zero'\n" +
      '    return a/b\n\n\n' +
      'def main():\n' +
      '    x = 10\n' +
      '    y = 2\n' +
      "    print('add:', add(x, y))\n" +
      "    print('subtract:', subtract(x, y))\n" +
      "    print('multiply:', multiply(x, y))\n" +
      "    print('divide:', divide(x, y))\n\n\n" +
      'if __name__ == "__main__":\n' +
      '    main()\n'
    );
  });

  it('does not overwrite an existing file', async () => {
    const { dir, tmcDir } = await makeFixture(
      'create_file_exists',
      'export function sum(a: number, b: number): number { return a + b; }'
    );
    const target = path.join(dir, 'examples', 'calculator.py');
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, 'original\n', 'utf-8');

    const { patches } = parseOpcodePatch('[+FILE path="examples/calculator.py" lang="python" dsl="A=add\\nA1\\nA1.2=a:number\\nA1.2=b:number\\nA5.1=a+b"]');
    const result = await applyOpcodePatches({ patches, tmcDir, dryRun: false });

    expect(result.ok).toBe(false);
    expect(result.diagnostics.some(d => d.code === 'FILE_ALREADY_EXISTS')).toBe(true);
    await expect(fs.readFile(target, 'utf-8')).resolves.toBe('original\n');
  });

  it('rejects paths outside the repository', async () => {
    const { tmcDir } = await makeFixture(
      'create_file_escape',
      'export function sum(a: number, b: number): number { return a + b; }'
    );
    const { patches } = parseOpcodePatch('[+FILE path="../outside.py" lang="python" dsl="A=add\\nA1\\nA1.2=a:number\\nA1.2=b:number\\nA5.1=a+b"]');
    const result = await applyOpcodePatches({ patches, tmcDir, dryRun: false });

    expect(result.ok).toBe(false);
    expect(result.diagnostics.some(d => d.code === 'INVALID_FILE_PATH')).toBe(true);
  });

  it('rejects unsupported execute opcode inside +FILE dsl', async () => {
    const { tmcDir } = await makeFixture(
      'create_file_execute_opcode',
      'export function sum(a: number, b: number): number { return a + b; }'
    );
    const { patches } = parseOpcodePatch('[+FILE path="examples/calculator.py" lang="python" dsl="A=add\\nA1\\nA1.2=a:number\\nA1.2=b:number\\nA5.1=a+b\\n+EXECUTE entry=A"]');
    const result = await applyOpcodePatches({ patches, tmcDir, dryRun: false });

    expect(result.ok).toBe(false);
    expect(result.diagnostics.some(d => d.code === 'FORBIDDEN_CREATE_FILE_DSL')).toBe(true);
  });

  it('rejects raw source inside +FILE dsl', async () => {
    const { tmcDir } = await makeFixture(
      'create_file_raw_source',
      'export function sum(a: number, b: number): number { return a + b; }'
    );
    const { patches } = parseOpcodePatch('[+FILE path="examples/calculator.py" lang="python" dsl="def add(a, b):\\n    return a+b"]');
    const result = await applyOpcodePatches({ patches, tmcDir, dryRun: false });

    expect(result.ok).toBe(false);
    expect(result.diagnostics.some(d => d.code === 'RAW_SOURCE_IN_CREATE_FILE_DSL')).toBe(true);
  });

  it('e2e accepts simulated LLM PATCH opcode and generates calculator v1 Python', async () => {
    const { dir, tmcDir } = await makeFixture(
      'create_file_valid_opcode_in_generated_code_out',
      'export function noop(): void {}'
    );
    const simulatedLlmOutput = `PATCH:
\`\`\`tmc
[+FILE path="examples/calculator_v1.py" lang="python" dsl="A=add\\nA1\\nA1.2=a:number\\nA1.2=b:number\\nA5.1=a+b\\nB=divide\\nB1\\nB1.2=a:number\\nB1.2=b:number\\nB3.1=b == 0\\nB3.2=raise ValueError(\\"division by zero\\")\\nB5.1=a/b\\nC=main\\nC1\\nC4.1=x\\nC4.2=10\\nC4#2.1=y\\nC4#2.2=2\\nC1.6=print(add(x, y))\\nC1.6=print(divide(x, y))\\n@main=C"]
\`\`\``;

    expect(simulatedLlmOutput).not.toContain('content=');
    expect(simulatedLlmOutput).not.toContain('+EXECUTE');
    expect(simulatedLlmOutput).not.toMatch(/(?:^|\n)\s*(def|class|import|from)\s+\w+/);

    const agentOutput = parseAgentOutput(simulatedLlmOutput);
    expect(agentOutput.kind).toBe('patch');
    if (agentOutput.kind !== 'patch') return;
    expect(agentOutput.patch).toContain('[+FILE ');
    expect(agentOutput.patch).toContain('dsl=');

    const parseResult = parseOpcodePatch(agentOutput.patch);
    expect(parseResult.diagnostics).toHaveLength(0);
    expect(parseResult.patches[0]?.kind).toBe('create_file');

    const result = await applyOpcodePatches({ patches: parseResult.patches, tmcDir, dryRun: false });
    expect(result.ok).toBe(true);

    const generated = await fs.readFile(path.join(dir, 'examples', 'calculator_v1.py'), 'utf-8');
    expect(generated).toContain('def add(a, b):');
    expect(generated).toContain('def divide(a, b):');
    expect(generated).toContain('if b == 0:');
    expect(generated).toContain('raise ValueError("division by zero")');
    expect(generated).toContain('def main():');
    expect(generated).toContain('if __name__ == "__main__":');
  });
});

describe('Update Return Expression', () => {
  it('replaces return expression via A.F1.R1', async () => {
    const { dir, tmcDir } = await makeFixture(
      'update_return',
      'export function sum(a: number, b: number): number { return a + b; }'
    );
    const { patches } = parseOpcodePatch('[A.F1.R1 expr=42]');
    const result = await applyOpcodePatches({ patches, tmcDir, dryRun: false });

    expect(result.ok).toBe(true);
    expect(result.applied).toBe(1);
    const after = await readTs(dir);
    expect(after).toContain('return 42');
    expect(after).not.toContain('return a + b');
  });
});

// ── Applier Tests — Insert If ─────────────────────────────────────────────

describe('Insert If Statement', () => {
  it('inserts if statement into function via A.F1 +IF1', async () => {
    const { dir, tmcDir } = await makeFixture(
      'insert_if',
      'export function sum(a: number, b: number): number { return a + b; }'
    );
    const { patches } = parseOpcodePatch('[A.F1 +IF1 cond=a===0 body="return 0"]');
    const result = await applyOpcodePatches({ patches, tmcDir, dryRun: false });

    expect(result.ok).toBe(true);
    const after = await readTs(dir);
    expect(after).toContain('if (a===0)');
    expect(after).toContain('return 0');
  });
});

describe('Insert Return Statement', () => {
  it('inserts a Python return via A.F1 +R1', async () => {
    const { dir, tmcDir } = await makePythonFixture(
      'insert_return_py',
      `def calc(op, a, b):
    if op == "add":
        return a + b
    return None
`
    );
    const { patches } = parseOpcodePatch('[A.F1 +R2 expr=a - b]');
    const result = await applyOpcodePatches({ patches, tmcDir, dryRun: false });

    expect(result.ok).toBe(true);
    const after = await readPy(dir);
    expect(after).toContain('    return a - b');
    expect(after.indexOf('    return a - b')).toBeLessThan(after.indexOf('    return None'));
  });
});

// ── Applier Tests — Insert Statement ─────────────────────────────────────

describe('Insert Statement', () => {
  it('inserts const statement into function', async () => {
    const { dir, tmcDir } = await makeFixture(
      'insert_stmt',
      'export function sum(a: number, b: number): number { return a + b; }'
    );
    const { patches } = parseOpcodePatch('[A.F1 +STMT "const total = a + b"]');
    const result = await applyOpcodePatches({ patches, tmcDir, dryRun: false });

    expect(result.ok).toBe(true);
    const after = await readTs(dir);
    expect(after).toContain('const total = a + b');
  });
});

// ── Applier Tests — Shorthand Return ─────────────────────────────────────

describe('Shorthand Return Update', () => {
  it('updates single return via [A.F1 ret=newVal]', async () => {
    const { dir, tmcDir } = await makeFixture(
      'shorthand_ret',
      'export function sum(a: number, b: number): number { return a + b; }'
    );
    const { patches } = parseOpcodePatch('[A.F1 ret=newVal]');
    const result = await applyOpcodePatches({ patches, tmcDir, dryRun: false });

    expect(result.ok).toBe(true);
    const after = await readTs(dir);
    expect(after).toContain('return newVal');
  });

  it('returns AMBIGUOUS_RETURN for function with multiple returns', async () => {
    const { dir, tmcDir } = await makeFixture(
      'ambiguous_ret',
      `export function check(x: number): number {
  if (x > 0) { return 1; }
  return -1;
}`
    );
    const { patches } = parseOpcodePatch('[A.F1 ret=0]');
    const result = await applyOpcodePatches({ patches, tmcDir, dryRun: false });

    expect(result.ok).toBe(false);
    expect(result.diagnostics.some(d => d.code === 'AMBIGUOUS_RETURN')).toBe(true);
  });
});

// ── Applier Tests — Loop Init Update ─────────────────────────────────────

describe('Loop Init Update', () => {
  it('updates for loop init value', async () => {
    const { dir, tmcDir } = await makeFixture(
      'loop_init',
      `export function count(): void {
  for (let i = 0; i < 10; i++) {
    console.log(i);
  }
}`
    );
    const { patches } = parseOpcodePatch('[A.F1.L1 init=3]');
    const result = await applyOpcodePatches({ patches, tmcDir, dryRun: false });

    expect(result.ok).toBe(true);
    const after = await readTs(dir);
    expect(after).toContain('let i = 3');
  });
});

// ── Explainer Tests ───────────────────────────────────────────────────────

describe('Explain Output', () => {
  it('generates MODIFY text for update_node', async () => {
    const { dir, tmcDir } = await makeFixture(
      'explain_modify',
      'export function sum(a: number, b: number): number { return a + b; }'
    );
    const { patches } = parseOpcodePatch('[A.F1.R1 expr=42]');
    const result = await applyOpcodePatches({ patches, tmcDir, dryRun: true });
    const text = buildExplainText(result.plans);
    expect(text).toContain('TMC_OPCODE_PATCH_EXPLAIN v1');
    expect(text).toContain('MODIFY A.F1.R1');
    expect(text).toContain('risk: low');
  });

  it('generates INSERT IF text for insert_node', async () => {
    const { dir, tmcDir } = await makeFixture(
      'explain_insert',
      'export function sum(a: number, b: number): number { return a + b; }'
    );
    const { patches } = parseOpcodePatch('[A.F1 +IF1 cond=!a body="throw new Error()"]');
    const result = await applyOpcodePatches({ patches, tmcDir, dryRun: true });
    const text = buildExplainText(result.plans);
    expect(text).toContain('INSERT IF INTO A.F1');
    expect(text).toContain('condition: !a');
    expect(text).toContain('risk: medium');
  });

  it('generates DELETE text for delete_node', async () => {
    const { dir, tmcDir } = await makeFixture(
      'explain_delete',
      `export function sumArr(arr: number[]): number {
  let t = 0;
  for (const x of arr) { t += x; }
  return t;
}`
    );
    // Build registry to find real loop alias
    const regResult = await buildAgentRegistry({ rootDir: dir , aliasScheme: 'letter' });
    const loopNode = regResult.nodeRegistry.nodes.find(n => n.kind === 'loop');
    if (!loopNode) return; // skip if no loop found

    const { patches } = parseOpcodePatch(`(${loopNode.alias})`);
    const applyResult = await applyOpcodePatches({ patches, tmcDir, dryRun: true });
    const text = buildExplainText(applyResult.plans);
    expect(text).toContain('DELETE ');
    expect(text).toContain('risk: high');
  });
});

describe('Declarations nested in an IIFE', () => {
  it('reaches a function the indexer published from inside an IIFE', async () => {
    // The indexer walks every descendant, but the applier looked only at top-level
    // declarations. Browser code is routinely wrapped in an IIFE, so `tmc agent run`
    // reported FUNCTION_NOT_FOUND for a symbol the index had just published -- hit on
    // a real project (JJR) where every module is an IIFE.
    const dir = path.join(tmpDir, 'iife_case');
    const tmcDir = path.join(dir, '.tmc');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, 'core.js'),
      [
        '(() => {',
        "  'use strict';",
        '  function qualify(state, outcome) {',
        "    return { event: 'continue' };",
        '  }',
        '  window.Core = { qualify };',
        '})();',
        '',
      ].join('\n'),
      'utf-8'
    );

    const result = await buildAgentRegistry({ rootDir: dir , aliasScheme: 'letter' });
    await saveAgentAliasRegistry(tmcDir, result.registry);
    await saveAgentNodeRegistry(tmcDir, result.nodeRegistry);
    await saveAgentRepoIndex(tmcDir, result.repoIndex);
    await saveAgentRepoIndexText(tmcDir, buildRepoIndexText(result.repoIndex));

    const symbol = result.registry.symbols.find(s => s.name === 'qualify');
    expect(symbol?.alias).toBeDefined();

    const parsed = parseOpcodePatch(
      `[${symbol!.alias} +IF1 cond="outcome === 'zzz'" body="return { event: 'invalid' }"]`
    );
    expect(parsed.diagnostics.filter(d => d.severity === 'error')).toEqual([]);

    const applied = await applyOpcodePatches({ patches: parsed.patches, tmcDir });
    expect(applied.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
    expect(applied.ok).toBe(true);

    const after = await fs.readFile(path.join(dir, 'core.js'), 'utf-8');
    expect(after).toContain("event: 'invalid'");
  });
});
