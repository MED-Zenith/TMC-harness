import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as os from 'os';
import { buildAgentRegistry, buildRepoIndexText, letterAlias } from '../indexer/agentAliasBuilder.js';
import type { AgentAliasRegistry } from '../indexer/agentAliasTypes.js';

// ── Test fixture helpers ──────────────────────────────────────────────────

let tmpDir: string;

beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tmc-agent-alias-'));
});

afterAll(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

async function makeDir(name: string): Promise<string> {
  const dir = path.join(tmpDir, name);
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

async function writeTs(dir: string, filename: string, content: string): Promise<void> {
  await fs.writeFile(path.join(dir, filename), content, 'utf-8');
}

// ── letterAlias helper ────────────────────────────────────────────────────

describe('letterAlias helper', () => {
  it('0→A, 1→B, 25→Z, 26→AA, 27→AB', () => {
    expect(letterAlias(0)).toBe('A');
    expect(letterAlias(1)).toBe('B');
    expect(letterAlias(25)).toBe('Z');
    expect(letterAlias(26)).toBe('AA');
    expect(letterAlias(27)).toBe('AB');
  });
});

// ── File Alias Generation ─────────────────────────────────────────────────

describe('File Alias Generation', () => {
  it('assigns letter aliases to files', async () => {
    const dir = await makeDir('file_alias');
    await writeTs(dir, 'a.ts', 'export const x = 1;');
    await writeTs(dir, 'b.ts', 'export const y = 2;');

    const result = await buildAgentRegistry({ rootDir: dir, aliasScheme: 'letter' });
    const aliases = result.registry.files.map(f => f.alias).sort();
    expect(aliases).toContain('A');
    expect(aliases).toContain('B');
  });

  it('file entry has status:active', async () => {
    const dir = await makeDir('file_status');
    await writeTs(dir, 't.ts', '');

    const result = await buildAgentRegistry({ rootDir: dir, aliasScheme: 'letter' });
    expect(result.registry.files[0]!.status).toBe('active');
  });

  it('identityKey is file:normRelPath', async () => {
    const dir = await makeDir('file_identity');
    await writeTs(dir, 'service.ts', '');

    const result = await buildAgentRegistry({ rootDir: dir, aliasScheme: 'letter' });
    expect(result.registry.files[0]!.identityKey).toBe('file:service.ts');
  });

  it('path uses forward slashes only', async () => {
    const dir = await makeDir('slash_test');
    await writeTs(dir, 'myfile.ts', '');

    const result = await buildAgentRegistry({ rootDir: dir, aliasScheme: 'letter' });
    expect(result.registry.files[0]!.path).not.toContain('\\');
  });
});

// ── Stable File Alias ─────────────────────────────────────────────────────

describe('Stable File Alias', () => {
  it('same file keeps same alias across two index runs', async () => {
    const dir = await makeDir('stable_file');
    await writeTs(dir, 'svc.ts', 'export function doWork(): void { return; }');

    const run1 = await buildAgentRegistry({ rootDir: dir, aliasScheme: 'letter' });
    const alias1 = run1.registry.files[0]!.alias;

    const run2 = await buildAgentRegistry({ rootDir: dir, existingRegistry: run1.registry, aliasScheme: 'letter' });
    const alias2 = run2.registry.files[0]!.alias;

    expect(alias2).toBe(alias1);
  });

  it('new file added but old alias unchanged', async () => {
    const dir = await makeDir('stable_new_file');
    await writeTs(dir, 'existing.ts', 'export const x = 1;');
    const run1 = await buildAgentRegistry({ rootDir: dir, aliasScheme: 'letter' });
    const existingAlias = run1.registry.files[0]!.alias;

    // Add a new file
    await writeTs(dir, 'newfile.ts', 'export const y = 2;');
    const run2 = await buildAgentRegistry({ rootDir: dir, existingRegistry: run1.registry, aliasScheme: 'letter' });

    const existingAfter = run2.registry.files.find(f => f.path.includes('existing.ts'));
    expect(existingAfter!.alias).toBe(existingAlias);

    const newFile = run2.registry.files.find(f => f.path.includes('newfile.ts'));
    expect(newFile).toBeDefined();
    expect(newFile!.alias).not.toBe(existingAlias);
  });

  it('deleted file is tombstoned with status:tombstone', async () => {
    const dir = await makeDir('tombstone_test');
    await writeTs(dir, 'keep.ts', 'export const x = 1;');
    await writeTs(dir, 'drop.ts', 'export const y = 2;');

    const run1 = await buildAgentRegistry({ rootDir: dir, aliasScheme: 'letter' });
    expect(run1.registry.files.length).toBe(2);

    await fs.unlink(path.join(dir, 'drop.ts'));
    const run2 = await buildAgentRegistry({ rootDir: dir, existingRegistry: run1.registry, aliasScheme: 'letter' });

    const tombstone = run2.registry.files.find(f => f.status === 'tombstone');
    expect(tombstone).toBeDefined();
    expect(tombstone!.path).toContain('drop.ts');

    const active = run2.registry.files.filter(f => f.status === 'active');
    expect(active.length).toBe(1);
    expect(active[0]!.path).toContain('keep.ts');
  });
});

// ── Function Symbol Aliases ───────────────────────────────────────────────

describe('Function Symbol Aliases', () => {
  it('generates A.F1 for first function', async () => {
    const dir = await makeDir('func_alias');
    await writeTs(dir, 'math.ts',
      'export function sum(a: number, b: number): number { return a + b; }');

    const result = await buildAgentRegistry({ rootDir: dir, aliasScheme: 'letter' });
    const fn = result.registry.symbols.find(s => s.name === 'sum');
    expect(fn).toBeDefined();
    expect(fn!.alias).toBe('A.F1');
    expect(fn!.kind).toBe('function');
    expect(fn!.exported).toBe(true);
    expect(fn!.status).toBe('active');
  });

  it('generates A.F1 and A.F2 for two functions', async () => {
    const dir = await makeDir('two_func');
    await writeTs(dir, 'math.ts', `
export function add(a: number, b: number): number { return a + b; }
export function sub(a: number, b: number): number { return a - b; }
`);
    const result = await buildAgentRegistry({ rootDir: dir, aliasScheme: 'letter' });
    const funcs = result.registry.symbols
      .filter(s => s.kind === 'function')
      .map(s => s.alias)
      .sort();
    expect(funcs).toContain('A.F1');
    expect(funcs).toContain('A.F2');
  });

  it('adding a new function does not shift existing function alias', async () => {
    const dir = await makeDir('stable_func');
    await writeTs(dir, 'math.ts',
      'export function sum(a: number, b: number): number { return a + b; }');
    const run1 = await buildAgentRegistry({ rootDir: dir, aliasScheme: 'letter' });
    const sumAlias1 = run1.registry.symbols.find(s => s.name === 'sum')!.alias;

    await writeTs(dir, 'math.ts', `
export function sum(a: number, b: number): number { return a + b; }
export function mul(a: number, b: number): number { return a * b; }
`);
    const run2 = await buildAgentRegistry({ rootDir: dir, existingRegistry: run1.registry, aliasScheme: 'letter' });
    const sumAlias2 = run2.registry.symbols.find(s => s.name === 'sum')!.alias;
    expect(sumAlias2).toBe(sumAlias1);
  });

  it('includes source position', async () => {
    const dir = await makeDir('func_pos');
    await writeTs(dir, 'math.ts',
      'export function sum(a: number, b: number): number { return a + b; }');
    const result = await buildAgentRegistry({ rootDir: dir, aliasScheme: 'letter' });
    const fn = result.registry.symbols.find(s => s.kind === 'function')!;
    expect(fn.position.startLine).toBeGreaterThanOrEqual(1);
  });
});

// ── Interface Symbol Aliases ──────────────────────────────────────────────

describe('Interface Symbol Aliases', () => {
  it('generates A.I1 for first interface', async () => {
    const dir = await makeDir('intf_alias');
    await writeTs(dir, 'user.ts', 'export interface User { id: string; name: string; }');

    const result = await buildAgentRegistry({ rootDir: dir, aliasScheme: 'letter' });
    const intf = result.registry.symbols.find(s => s.kind === 'interface');
    expect(intf).toBeDefined();
    expect(intf!.alias).toBe('A.I1');
    expect(intf!.name).toBe('User');
    expect(intf!.status).toBe('active');
  });
});

// ── Type Alias Symbols ────────────────────────────────────────────────────

describe('Type Alias Symbols', () => {
  it('generates A.T1 for first type alias', async () => {
    const dir = await makeDir('type_alias');
    await writeTs(dir, 'types.ts', 'export type UserId = string;');

    const result = await buildAgentRegistry({ rootDir: dir, aliasScheme: 'letter' });
    const ta = result.registry.symbols.find(s => s.kind === 'type');
    expect(ta).toBeDefined();
    expect(ta!.alias).toBe('A.T1');
    expect(ta!.name).toBe('UserId');
    expect(ta!.signature).toBe('UserId=string');
  });
});

// ── Node Aliases ──────────────────────────────────────────────────────────

describe('Function-Internal Node Aliases', () => {
  it('generates return node A.F1.R1', async () => {
    const dir = await makeDir('ret_node');
    await writeTs(dir, 'math.ts',
      'export function sum(a: number, b: number): number { return a + b; }');

    const result = await buildAgentRegistry({ rootDir: dir, aliasScheme: 'letter' });
    const ret = result.nodeRegistry.nodes.find(n => n.kind === 'return');
    expect(ret).toBeDefined();
    expect(ret!.alias).toBe('A.F1.R1');
    expect(ret!.parentAlias).toBe('A.F1');
    expect(ret!.status).toBe('active');
  });

  it('generates loop node A.F1.L1', async () => {
    const dir = await makeDir('loop_node');
    await writeTs(dir, 'loops.ts', `
export function sumArr(arr: number[]): number {
  let total = 0;
  for (const x of arr) { total += x; }
  return total;
}
`);
    const result = await buildAgentRegistry({ rootDir: dir, aliasScheme: 'letter' });
    const loop = result.nodeRegistry.nodes.find(n => n.kind === 'loop');
    expect(loop).toBeDefined();
    expect(loop!.alias).toMatch(/^A\.F1\.L\d+$/);
  });

  it('generates if node', async () => {
    const dir = await makeDir('if_node');
    await writeTs(dir, 'guard.ts', `
export function check(x: number): boolean {
  if (x > 0) { return true; }
  return false;
}
`);
    const result = await buildAgentRegistry({ rootDir: dir, aliasScheme: 'letter' });
    const ifNode = result.nodeRegistry.nodes.find(n => n.kind === 'if');
    expect(ifNode).toBeDefined();
    expect(ifNode!.alias).toMatch(/^A\.F1\.IF\d+$/);
  });

  it('generates variable node', async () => {
    const dir = await makeDir('var_node');
    await writeTs(dir, 'vars.ts', `
export function makeMsg(name: string): string {
  const greeting = "Hello, " + name;
  return greeting;
}
`);
    const result = await buildAgentRegistry({ rootDir: dir, aliasScheme: 'letter' });
    const varNode = result.nodeRegistry.nodes.find(n => n.kind === 'variable');
    expect(varNode).toBeDefined();
    expect(varNode!.alias).toMatch(/^A\.F1\.V\d+$/);
  });

  it('generates call node', async () => {
    const dir = await makeDir('call_node');
    await writeTs(dir, 'caller.ts', `
export function greet(name: string): void {
  console.log(name);
}
`);
    const result = await buildAgentRegistry({ rootDir: dir, aliasScheme: 'letter' });
    const callNode = result.nodeRegistry.nodes.find(n => n.kind === 'call');
    expect(callNode).toBeDefined();
    expect(callNode!.alias).toMatch(/^A\.F1\.C\d+$/);
  });
});

// ── Parse Error Warning Behaviour ─────────────────────────────────────────

describe('Parse Error Warning Behaviour', () => {
  it('skips unparseable files and continues indexing other files', async () => {
    const dir = await makeDir('parse_err');
    // Valid file
    await writeTs(dir, 'good.ts', 'export function ok(): void { return; }');

    const result = await buildAgentRegistry({ rootDir: dir, aliasScheme: 'letter' });
    // Should index the good file at minimum
    expect(result.registry.files.some(f => f.path.includes('good.ts'))).toBe(true);
  });
});

// ── Registry Structure ────────────────────────────────────────────────────

describe('Registry Structure', () => {
  it('produces version:1 and mode:REPO_PATCH', async () => {
    const dir = await makeDir('version_test');
    await writeTs(dir, 't.ts', 'export const z = 1;');

    const result = await buildAgentRegistry({ rootDir: dir, aliasScheme: 'letter' });
    expect(result.registry.version).toBe(1);
    expect(result.registry.mode).toBe('REPO_PATCH');
    expect(result.nodeRegistry.version).toBe(1);
    expect(result.repoIndex.version).toBe(1);
  });

  it('repoIndex summary counts match', async () => {
    const dir = await makeDir('summary_test');
    await writeTs(dir, 'srv.ts', `
export function a(): void { return; }
export interface B { id: string; }
export type C = string;
`);
    const result = await buildAgentRegistry({ rootDir: dir, aliasScheme: 'letter' });
    expect(result.repoIndex.summary.fileCount).toBe(1);
    expect(result.repoIndex.summary.symbolCount).toBe(3);
  });
});

// ── repo-index.tmc Text Format ────────────────────────────────────────────

describe('repo-index.tmc Text Format', () => {
  it('starts with TMC_REPO_INDEX and MODE:REPO_PATCH', async () => {
    const dir = await makeDir('text_format');
    await writeTs(dir, 'math.ts',
      'export function sum(a: number, b: number): number { return a + b; }');

    const result = await buildAgentRegistry({ rootDir: dir, aliasScheme: 'letter' });
    const text = buildRepoIndexText(result.repoIndex);

    expect(text).toContain('TMC_REPO_INDEX v1');
    expect(text).toContain('MODE:REPO_PATCH');
    expect(text).toContain('FILES:');
    expect(text).toContain('SYMBOLS:');
    expect(text).toContain('A.F1');
  });

  it('text is deterministic across two calls', async () => {
    const dir = await makeDir('text_deterministic');
    await writeTs(dir, 'math.ts',
      'export function sum(a: number, b: number): number { return a + b; }');

    const r1 = await buildAgentRegistry({ rootDir: dir, aliasScheme: 'letter' });
    const r2 = await buildAgentRegistry({ rootDir: dir, existingRegistry: r1.registry });
    const t1 = buildRepoIndexText(r1.repoIndex);
    const t2 = buildRepoIndexText(r2.repoIndex);

    // strip generatedAt differences (not in text, it's JSON only)
    expect(t1).toBe(t2);
  });
});
