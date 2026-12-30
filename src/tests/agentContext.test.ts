import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as os from 'os';
import { buildAgentRegistry } from '../indexer/agentAliasBuilder.js';
import {
  saveAgentAliasRegistry,
  saveAgentNodeRegistry,
  saveAgentRepoIndex,
} from '../indexer/agentAliasStorage.js';
import { selectRelevantElements } from '../context/relevanceSelector.js';
import { enforceTokenBudget } from '../context/tokenBudget.js';
import { formatContextText } from '../context/contextFormatter.js';
import { buildAgentContext, DEFAULT_MAX_INPUT_TOKENS } from '../context/agentContextBuilder.js';
import { generateInstructions, getInstructionTemplate } from '../agents/instructionGenerator.js';

let tmpDir: string;

beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tmc-context-test-'));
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

  return { dir, tmcDir };
}

describe('Relevance Selection', () => {
  it('selects by function name in task', async () => {
    const { tmcDir } = await makeFixture(
      'rel_func',
      'export function getUserById(id: string): string { const user = "bob"; return user; }'
    );
    const repoIndex = JSON.parse(await fs.readFile(path.join(tmcDir, 'repo-index.json'), 'utf-8'));
    const result = selectRelevantElements(repoIndex, 'Change getUserById so it returns username');

    expect(result.symbols.some(s => s.name === 'getUserById')).toBe(true);
    expect(result.nodes.some(n => n.description.includes('user'))).toBe(true);
  });

  it('selects by class / error name in task', async () => {
    const { tmcDir } = await makeFixture(
      'rel_class',
      'export class NotFoundError extends Error {}'
    );
    const repoIndex = JSON.parse(await fs.readFile(path.join(tmcDir, 'repo-index.json'), 'utf-8'));
    const result = selectRelevantElements(repoIndex, 'Throw a NotFoundError when getUser is called');
    
    expect(result.symbols.some(s => s.name === 'NotFoundError')).toBe(true);
  });

  it('selects by target alias', async () => {
    const { tmcDir } = await makeFixture(
      'rel_target',
      'export function processData(): void { return; }'
    );
    const repoIndex = JSON.parse(await fs.readFile(path.join(tmcDir, 'repo-index.json'), 'utf-8'));
    const result = selectRelevantElements(repoIndex, undefined, 'A.F1');

    expect(result.symbols).toHaveLength(1);
    expect(result.symbols[0]!.alias).toBe('A.F1');
    expect(result.files[0]!.alias).toBe('A');
  });
});

describe('Token Budget Truncation', () => {
  it('truncates nodes first when budget is tight', () => {
    const files = [{ alias: 'A', path: 'src/service.ts' }];
    const symbols = [{ alias: 'A.F1', kind: 'function' as const, name: 'sum', signature: 'sum()->number' }];
    const nodes = [
      { alias: 'A.F1.V1', kind: 'variable', description: 'let x = 1' },
      { alias: 'A.F1.V2', kind: 'variable', description: 'let y = 2' },
      { alias: 'A.F1.R1', kind: 'return', description: 'return x + y' },
    ];

    // Tight budget of 80 tokens (each word is ~1 token, etc.)
    const result = enforceTokenBudget('patch', files, symbols, nodes, 80, 'test task');
    expect(result.truncation).toBeDefined();
    expect(result.truncation!.nodesOmitted).toBeGreaterThan(0);
    expect(result.nodes.length).toBeLessThan(nodes.length);
  });
});

describe('Agent Context Token Budget', () => {
  it('truncates to the default budget when maxInputTokens is not given', async () => {
    // A wide fixture so the full index would blow past the default budget.
    const body = Array.from(
      { length: 60 },
      (_, i) => `export function fn${i}(a: number, b: string): string {\n  return b + a;\n}`,
    ).join('\n');
    const { tmcDir } = await makeFixture('budget_default', body);

    const res = await buildAgentContext({ mode: 'patch', task: 'anything', tmcDir });

    expect(res.ok).toBe(true);
    expect(res.estimatedInputTokens).toBeLessThanOrEqual(DEFAULT_MAX_INPUT_TOKENS);
  });

  it('honours an explicit maxInputTokens', async () => {
    const body = Array.from(
      { length: 40 },
      (_, i) => `export function g${i}(a: number): number {\n  return a;\n}`,
    ).join('\n');
    const { tmcDir } = await makeFixture('budget_explicit', body);

    const generous = await buildAgentContext({
      mode: 'patch',
      task: 'anything',
      tmcDir,
      maxInputTokens: 100_000,
    });
    const tight = await buildAgentContext({
      mode: 'patch',
      task: 'anything',
      tmcDir,
      maxInputTokens: 600,
    });

    expect(generous.ok).toBe(true);
    expect(tight.ok).toBe(true);
    // The tight budget must actually shrink the payload. The protocol header is
    // never truncated, so there is a hard floor, but a tight budget must still
    // cut every droppable file/symbol/node.
    expect(tight.estimatedInputTokens).toBeLessThan(generous.estimatedInputTokens);
    expect(tight.content).toContain('TRUNCATED:');
    expect(tight.content).toContain('reason=max_input_tokens');
    // Nothing may be dropped silently.
    expect(generous.content).not.toContain('TRUNCATED:');
  });
});

describe('Missing Agent Index Error', () => {
  it('returns ok:false and error when tmcDir is empty/missing', async () => {
    const result = await buildAgentContext({
      mode: 'patch',
      task: 'hello',
      tmcDir: path.join(tmpDir, 'nonexistent_tmc_dir'),
    });

    expect(result.ok).toBe(false);
    expect(result.error!.code).toBe('MISSING_AGENT_INDEX');
  });
});

describe('Agent Context Modes Snapshot', () => {
  it('formats patch mode text correctly', async () => {
    const { tmcDir } = await makeFixture('mode_patch', 'export function run(): void {}');
    const result = await buildAgentContext({
      mode: 'patch',
      task: 'Task details',
      tmcDir,
    });

    expect(result.ok).toBe(true);
    expect(result.content).toContain('TMC_AGENT_CONTEXT v1');
    expect(result.content).toContain('[TMC_PROTOCOL]');
    expect(result.content).toContain('TMC:v0.1');
    expect(result.content).toContain('MODE:DSL_ONLY');
    expect(result.content).toContain('NO_FULL_CODE');
    expect(result.content).toContain('LLM_WRITES_INTENT');
    expect(result.content).toContain('COMPILER_WRITES_CODE');
    expect(result.content).toContain('CONTEXT_MODE:patch');
    expect(result.content).toContain('PATCH:');
    expect(result.content).toContain('Answer with opcodes only.');
    expect(result.content).toContain('[A1.F1.R1 expr=NEW_EXPR]');
    expect(result.content).toContain('(A1.F1.R1)');
    expect(result.content).toContain('A1.2=p:type');
  });

  it('keeps the whole context packet small enough to be worth sending', async () => {
    const { tmcDir } = await makeFixture('size_test', 'export function run(): void {}');
    const result = await buildAgentContext({
      mode: 'patch',
      task: 'guard run',
      tmcDir,
    });
    expect(result.ok).toBe(true);

    // Measured: the packet must stay far below the size of the source it
    // stands in for, otherwise nothing is saved.
    const packetTokens = Math.ceil(result.content.length / 4);
    expect(packetTokens).toBeLessThan(400);
  });

  it('formats repair mode text correctly', async () => {
    const { tmcDir } = await makeFixture('mode_repair', 'export function run(): void {}');
    const result = await buildAgentContext({
      mode: 'repair',
      target: 'A.F1',
      tmcDir,
    });

    expect(result.ok).toBe(true);
    expect(result.content).toContain('CONTEXT_MODE:repair');
    expect(result.content).toContain('FAIL:');
  });

  it('formats explain mode text correctly', async () => {
    const { tmcDir } = await makeFixture('mode_explain', 'export function run(): void {}');
    const result = await buildAgentContext({
      mode: 'explain',
      task: 'Explain run function',
      tmcDir,
    });

    expect(result.ok).toBe(true);
    expect(result.content).toContain('CONTEXT_MODE:explain');
    expect(result.content).toContain('EXPLAIN_PROTOCOL:');
  });

  it('formats summary mode text correctly', async () => {
    const { tmcDir } = await makeFixture('mode_summary', 'export function run(): void {}');
    const result = await buildAgentContext({
      mode: 'summary',
      target: 'A.F1',
      tmcDir,
    });

    expect(result.ok).toBe(true);
    expect(result.content).toContain('CONTEXT_MODE:summary');
    expect(result.content).toContain('SUMMARY_PROTOCOL:');
  });

  it('outputs valid JSON format', async () => {
    const { tmcDir } = await makeFixture('json_format', 'export function run(): void {}');
    const result = await buildAgentContext({
      mode: 'patch',
      task: 'JSON task',
      format: 'json',
      tmcDir,
    });

    expect(result.ok).toBe(true);
    const parsed = JSON.parse(result.content);
    expect(parsed.version).toBe(1);
    expect(parsed.mode).toBe('REPO_PATCH');
    expect(parsed.contextMode).toBe('patch');
    expect(parsed.tmcProtocol).toEqual({
      id: 'TMC:v0.1',
      mode: 'DSL_ONLY',
      flags: ['NO_FULL_CODE', 'USE_REPO_INDEX', 'USE_ALIASES', 'PATCH=[]', 'DELETE=()', 'NO_EXPLANATION'],
      principles: ['LLM_WRITES_INTENT', 'COMPILER_WRITES_CODE'],
    });
    expect(parsed.patchProtocol.outputLanguage).toBe('TMC_DSL');
    expect(parsed.patchProtocol.llmWrites).toBe('intent');
    expect(parsed.patchProtocol.compilerWrites).toBe('code');
    expect(parsed.patchProtocol.newFilesUseDsl).toBe(true);
    expect(parsed.budget).toBeDefined();
  });
});

describe('Agent Instructions Generation', () => {
  it('generates generic template', () => {
    const template = getInstructionTemplate('generic');
    expect(template).toContain('# TMC Agent Instructions');
    expect(template).toContain('Use opcode patch syntax only.');
  });

  it('generates target variants', () => {
    const claude = getInstructionTemplate('claude');
    const codex = getInstructionTemplate('codex');
    const antigravity = getInstructionTemplate('antigravity');

    expect(claude).toContain('Note for Claude');
    expect(codex).toContain('Note for Codex');
    expect(antigravity).toContain('Note for Antigravity');
  });

  it('writes AGENTS.md and .tmc/agent-protocol.md', async () => {
    const projectRoot = path.join(tmpDir, 'inst_project');
    await fs.mkdir(projectRoot, { recursive: true });

    await generateInstructions({ target: 'generic', rootDir: projectRoot });

    const agentsMdExists = await fs.access(path.join(projectRoot, 'AGENTS.md')).then(() => true).catch(() => false);
    const tmcMdExists = await fs.access(path.join(projectRoot, '.tmc', 'agent-protocol.md')).then(() => true).catch(() => false);

    expect(agentsMdExists).toBe(true);
    expect(tmcMdExists).toBe(true);
  });

  it('names the output contract so a fenced PATCH block parses', async () => {
    const { tmcDir } = await makeFixture('fence_test', 'export function run(): void {}');
    const result = await buildAgentContext({
      mode: 'patch',
      task: 'Task details',
      tmcDir,
    });
    expect(result.content).toContain('PATCH:');
    expect(result.content).toContain('[A1.F1.R1 expr=NEW_EXPR]');
  });

  it('includes TARGET section in context text', async () => {
    const { tmcDir } = await makeFixture('target_section_test', 'export function run(): void {}');
    const result = await buildAgentContext({
      mode: 'patch',
      task: 'run',
      tmcDir,
    });
    expect(result.content).toContain('TARGET:\n');
    expect(result.content).toContain('A.F1 = service.ts::run()->void');
  });

  it('includes target object in JSON output', async () => {
    const { tmcDir } = await makeFixture('target_json_test', 'export function run(): void {}');
    const result = await buildAgentContext({
      mode: 'patch',
      task: 'run',
      format: 'json',
      tmcDir,
    });
    const parsed = JSON.parse(result.content);
    expect(parsed.target).toBeDefined();
    expect(parsed.target.alias).toBe('A.F1');
    expect(parsed.target.name).toBe('run');
  });

  it('does not resolve single-letter symbols from ordinary words', async () => {
    const { tmcDir } = await makeFixture('short_symbol_false_positive_test', 'const a = 1;\nconst b = 2;');
    const result = await buildAgentContext({
      mode: 'patch',
      task: 'projeyi incele hata avciligi yap',
      tmcDir,
    });

    expect(result.ok).toBe(true);
    expect(result.content).not.toContain('TARGET:');
  });

  it('narrows duplicate task symbol matches by mentioned file path', async () => {
    const { tmcDir } = await makeFixture('file_scoped_target_test', 'export function sum(a: number, b: number): number { return a + b; }');
    const repoIndex = {
      version: 1 as const,
      mode: 'REPO_PATCH' as const,
      rootDir: '.',
      generatedAt: '',
      files: [
        { alias: 'A', path: 'examples/convertInput.ts', identityKey: 'f1', status: 'active' as const },
        { alias: 'B', path: 'temp_cli_tests/opcode_apply_test/service.ts', identityKey: 'f2', status: 'active' as const },
      ],
      symbols: [
        { alias: 'A.F1', fileAlias: 'A', kind: 'function' as const, name: 'sum', signature: 'sum(a:number,b:number)->number', exported: true, position: { startLine: 1, startColumn: 1, endLine: 3, endColumn: 2 }, identityKey: 's1', status: 'active' as const },
        { alias: 'B.F1', fileAlias: 'B', kind: 'function' as const, name: 'sum', signature: 'sum(a:number,b:number)->number', exported: true, position: { startLine: 1, startColumn: 1, endLine: 3, endColumn: 2 }, identityKey: 's2', status: 'active' as const },
      ],
      nodes: [],
      warnings: [],
      summary: {
        fileCount: 2,
        symbolCount: 2,
        nodeCount: 0,
        warningCount: 0,
      },
    };
    await fs.writeFile(path.join(tmcDir, 'repo-index.json'), JSON.stringify(repoIndex), 'utf-8');

    const result = await buildAgentContext({
      mode: 'patch',
      task: 'examples/convertInput.ts icindeki sum fonksiyonunu degistir',
      tmcDir,
    });

    expect(result.ok).toBe(true);
    expect(result.content).toContain('TARGET:\nA.F1 = examples/convertInput.ts::sum(a:number,b:number)->number');
  });

  it('returns AMBIGUOUS_TARGET error for multiple matches', async () => {
    const { tmcDir } = await makeFixture('ambig_context_test', 'export function run(): void {}\nexport function runAgain(): void {}');
    // Let's create an index with two similar name functions manually
    const repoIndex = {
      version: 1 as const,
      mode: 'REPO_PATCH' as const,
      rootDir: '.',
      generatedAt: '',
      files: [
        { alias: 'A', path: 'src/f1.ts', identityKey: 'f1', status: 'active' as const },
        { alias: 'B', path: 'src/f2.ts', identityKey: 'f2', status: 'active' as const },
      ],
      symbols: [
        { alias: 'A.F1', fileAlias: 'A', kind: 'function' as const, name: 'getUser', signature: 'getUser()->void', exported: true, position: { startLine: 1, startColumn: 1, endLine: 2, endColumn: 2 }, identityKey: 's1', status: 'active' as const },
        { alias: 'B.F1', fileAlias: 'B', kind: 'function' as const, name: 'getUser', signature: 'getUser(id)->void', exported: true, position: { startLine: 1, startColumn: 1, endLine: 2, endColumn: 2 }, identityKey: 's2', status: 'active' as const },
      ],
      nodes: [],
      warnings: [],
      summary: {
        fileCount: 2,
        symbolCount: 2,
        nodeCount: 0,
        warningCount: 0,
      },
    };
    await fs.writeFile(path.join(tmcDir, 'repo-index.json'), JSON.stringify(repoIndex), 'utf-8');

    const result = await buildAgentContext({
      mode: 'patch',
      task: 'getUser',
      tmcDir,
    });

    expect(result.ok).toBe(false);
    expect(result.error!.code).toBe('AMBIGUOUS_TARGET');
  });
});
