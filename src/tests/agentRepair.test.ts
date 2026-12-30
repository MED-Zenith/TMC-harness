import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as os from 'os';
import { compressTestError } from '../repair/testErrorCompressor.js';
import { formatRepairContextText, formatRepairContextJson } from '../repair/repairContextFormatter.js';
import { buildAgentRegistry } from '../indexer/agentAliasBuilder.js';
import {
  saveAgentAliasRegistry,
  saveAgentNodeRegistry,
  saveAgentRepoIndex,
} from '../indexer/agentAliasStorage.js';
import { runRepairLoop, MockRepairAgentAdapter } from '../repair/repairLoop.js';
import type { AgentRepoIndex } from '../indexer/agentAliasTypes.js';

let tmpDir: string;

beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tmc-repair-test-'));
});

afterAll(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

async function makeFixture(name: string, tsContent: string): Promise<{ dir: string; tmcDir: string; repoIndex: AgentRepoIndex }> {
  const dir = path.join(tmpDir, name);
  const tmcDir = path.join(dir, '.tmc');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'service.ts'), tsContent, 'utf-8');

  // Build agent registry
  const result = await buildAgentRegistry({ rootDir: dir , aliasScheme: 'letter' });
  await saveAgentAliasRegistry(tmcDir, result.registry);
  await saveAgentNodeRegistry(tmcDir, result.nodeRegistry);
  await saveAgentRepoIndex(tmcDir, result.repoIndex);

  return { dir, tmcDir, repoIndex: result.repoIndex };
}

describe('Test Error Compressor', () => {
  it('compresses vitest output correctly', () => {
    const output = `
    FAIL src/services/userService.test.ts > getUserById > throws when user missing
    AssertionError: expected null to be instance of NotFoundError
    `;
    const err = compressTestError(output);
    expect(err.runner).toBe('vitest');
    expect(err.file).toBe('src/services/userService.test.ts');
    expect(err.testCase).toBe('getUserById > throws when user missing');
    expect(err.message).toContain('AssertionError:');
  });

  it('compresses jest output correctly', () => {
    const output = `
    FAIL src/services/userService.test.ts
      ● getUserById › throws when user missing
        Expected: NotFoundError
        Received: null
    `;
    const err = compressTestError(output);
    expect(err.runner).toBe('jest');
    expect(err.file).toBe('src/services/userService.test.ts');
    expect(err.expected).toBe('NotFoundError');
    expect(err.received).toBe('null');
  });

  it('compresses tsc output correctly', () => {
    const output = `src/index.ts(26,1): error TS2308: Module './patch/index.js' has already exported a member named 'RiskLevel'.`;
    const err = compressTestError(output);
    expect(err.runner).toBe('tsc');
    expect(err.file).toBe('src/index.ts');
    expect(err.message).toContain('error TS2308');
  });

  it('compresses eslint output correctly', () => {
    const output = `  1:10  error    'x' is defined but never used  no-unused-vars`;
    const err = compressTestError(output);
    expect(err.runner).toBe('eslint');
    expect(err.message).toContain('no-unused-vars');
  });
});

describe('Alias-Aware Target Detection', () => {
  it('resolves target and related aliases based on index', async () => {
    const { repoIndex } = await makeFixture(
      'detection_test',
      'export function getUserById(): string { const user = "bob"; return user; }\nexport class NotFoundError extends Error {}'
    );
    const output = `
    FAIL src/services/userService.test.ts > getUserById > throws when user missing
    AssertionError: expected null to be instance of NotFoundError
    `;
    const err = compressTestError(output, repoIndex);

    expect(err.likelyTargetAlias).toBe('A.F1'); // getUserById
    expect(err.relatedAliases).toContain('A.C1'); // NotFoundError
    expect(err.relatedAliases).toContain('A.F1.R1'); // return node
  });
});

describe('Repair Context Formatter', () => {
  it('formats repair context text cleanly with closed code fences', () => {
    const err = compressTestError('Error message');
    const text = formatRepairContextText(err);

    expect(text).toContain('TMC_REPAIR_CONTEXT v1');
    expect(text).toContain('FAIL:');
    // Verify contract code block is closed
    expect(text).toContain('PATCH:\n```tmc\n[A.F1.R1 expr=result]\n```');
  });

  it('formats JSON representation correctly', () => {
    const err = compressTestError('Error message');
    const jsonStr = formatRepairContextJson(err);
    const parsed = JSON.parse(jsonStr);

    expect(parsed.version).toBe(1);
    expect(parsed.mode).toBe('REPO_PATCH');
    expect(parsed.contextType).toBe('repair');
  });
});

describe('Repair Loop & adapters', () => {
  it('returns success immediately if tests already pass', async () => {
    const { dir, tmcDir } = await makeFixture('pass_test', 'export const x = 1;');
    // We use a mock command that always succeeds ("node -e process.exit(0)")
    const result = await runRepairLoop({
      testCommand: 'node -e "process.exit(0)"',
      provider: 'mock',
      tmcDir,
    });

    expect(result.ok).toBe(true);
    expect(result.report.status).toBe('success');
    expect(result.report.attempts).toHaveLength(0);
  });

  it('no longer rejects a registered provider up front', async () => {
    // claude-code used to be refused here even though the provider exists: the loop
    // carried its own two-provider list instead of the shared registry, so every
    // real provider was unreachable from `tmc repair`.
    const { tmcDir } = await makeFixture('provider_test', 'export const x = 1;');
    const result = await runRepairLoop({
      testCommand: 'node -e "process.exit(0)"',
      provider: 'claude-code',
      tmcDir,
    });

    expect(result.error?.code).not.toBe('PROVIDER_UNAVAILABLE');
    expect(result.report.status).toBe('success');
  });

  it('returns error when agent adapter returns NOOP', async () => {
    const { dir, tmcDir } = await makeFixture('noop_test', 'export function run(): void {}');
    
    const adapter = new MockRepairAgentAdapter([
      { kind: 'noop', rawOutput: 'Insufficient context', reason: 'noop reason' }
    ]);

    const result = await runRepairLoop({
      testCommand: 'node -e "process.exit(1)"', // initially fails
      provider: 'mock',
      tmcDir,
      agentAdapter: adapter,
    });

    expect(result.ok).toBe(false);
    expect(result.report.status).toBe('failed');
    expect(result.report.attempts[0]!.result).toBe('noop');
  });

  it('detects and errors on ambiguous target alias resolution', async () => {
    const { repoIndex, tmcDir } = await makeFixture(
      'ambig_test',
      'export function getUser(): void {}\nexport function getUser(x: string): void {}'
    );
    // Since we wrote duplicate functions in TS (invalid code), they produce duplicate signatures,
    // which leads to matches. Or we can manually mock the repo index matches to create ambiguity.
    // Let's create an index with two same-named symbols in different files
    const mockRepoIndex = {
      version: 1 as const,
      mode: 'REPO_PATCH' as const,
      rootDir: '.',
      generatedAt: '',
      files: [
        { alias: 'A', path: 'src/file1.ts', identityKey: 'file:file1.ts', status: 'active' as const },
        { alias: 'B', path: 'src/file2.ts', identityKey: 'file:file2.ts', status: 'active' as const },
      ],
      symbols: [
        { alias: 'A.F1', fileAlias: 'A', kind: 'function' as const, name: 'getUserById', signature: 'getUserById()->User', exported: true, position: { startLine: 1, startColumn: 1, endLine: 2, endColumn: 2 }, identityKey: 's1', status: 'active' as const },
        { alias: 'B.F1', fileAlias: 'B', kind: 'function' as const, name: 'getUserById', signature: 'getUserById(id)->User', exported: true, position: { startLine: 1, startColumn: 1, endLine: 2, endColumn: 2 }, identityKey: 's2', status: 'active' as const },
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

    const result = await runRepairLoop({
      testCommand: 'node -e "process.exit(1)"',
      provider: 'mock',
      target: 'getUserById',
      tmcDir,
      agentAdapter: new MockRepairAgentAdapter(),
    });

    // It should report ambiguity since getUserById is in both A and B
    const res = await runRepairLoop({
      testCommand: 'node -e "process.exit(1)"',
      provider: 'mock',
      target: 'getUserById',
      tmcDir,
    });
    // If it cannot load tmcDir it throws, so we manually invoke resolveTarget
    const { resolveTarget } = await import('../context/targetResolver.js');
    const resolved = resolveTarget(mockRepoIndex, { target: 'getUserById' });
    expect(resolved.error).toBeDefined();
    expect(resolved.error!.code).toBe('AMBIGUOUS_TARGET');
  });

  it('does not treat a file-creation task as mentioning an edit target', async () => {
    // Creating hud.html in a repository that happens to contain a variable named
    // `html` used to die as AMBIGUOUS_TARGET before the provider was ever called:
    // the extension in the path matched a symbol name, and the run nooped instead
    // of asking the model for a +FILE patch. A creation task has no edit target,
    // so the resolver must say "no target" rather than guess.
    const { resolveTarget } = await import('../context/targetResolver.js');
    const repoIndex = {
      version: 1 as const,
      mode: 'REPO_PATCH' as const,
      rootDir: '.',
      generatedAt: '',
      files: [
        { alias: 'A', path: 'extract.js', identityKey: 'file:extract.js', status: 'active' as const },
        { alias: 'B', path: 'lab.js', identityKey: 'file:lab.js', status: 'active' as const },
      ],
      symbols: [
        { alias: 'A.V6', fileAlias: 'A', kind: 'variable' as const, name: 'html', signature: 'var html', exported: false, position: { startLine: 1, startColumn: 1, endLine: 1, endColumn: 1 }, identityKey: 'v1', status: 'active' as const },
        { alias: 'B.V45', fileAlias: 'B', kind: 'variable' as const, name: 'html', signature: 'var html', exported: false, position: { startLine: 1, startColumn: 1, endLine: 1, endColumn: 1 }, identityKey: 'v2', status: 'active' as const },
      ],
      nodes: [],
      warnings: [],
      summary: { fileCount: 2, symbolCount: 2, nodeCount: 0, warningCount: 0 },
    };

    const creation = resolveTarget(repoIndex, {
      task: 'Create a new HTML file hud.html: a page named hud with a div id:panel',
    });
    expect(creation.error).toBeUndefined();
    expect(creation.target).toBeUndefined();

    // The same names in an edit task still resolve (and still report ambiguity
    // when genuinely ambiguous) -- creation is the only case that skips guessing.
    const edit = resolveTarget(repoIndex, { task: 'rename the html variable' });
    expect(edit.error?.code).toBe('AMBIGUOUS_TARGET');
  });
});

describe('Repair provider wiring', () => {
  it('accepts registry providers instead of rejecting them as unimplemented', async () => {
    // The loop used to hardcode mock + a shell stub that always answered NOOP, and
    // rejected every other provider outright, so `tmc repair` could never fix
    // anything with a real model. A registered provider must now be accepted.
    const { tmcDir } = await makeFixture(
      'repair_provider_wiring',
      'export function sum(a: number, b: number): number {\n  return a + b;\n}'
    );

    // The command succeeds immediately, so the loop never calls the provider; the
    // assertion is that we get past provider validation at all.
    const result = await runRepairLoop({
      testCommand: 'node -e "process.exit(0)"',
      provider: 'openrouter',
      tmcDir,
    });

    expect(result.error?.code).not.toBe('PROVIDER_UNAVAILABLE');
    expect(result.report.status).toBe('success');
  });

  it('still rejects an unknown provider with an actionable hint', async () => {
    const { tmcDir } = await makeFixture(
      'repair_unknown_provider',
      'export function sum(a: number, b: number): number {\n  return a + b;\n}'
    );

    const result = await runRepairLoop({
      testCommand: 'node -e "process.exit(0)"',
      provider: 'definitely-not-a-provider',
      tmcDir,
    });

    expect(result.error?.code).toBe('PROVIDER_UNAVAILABLE');
    expect(result.error?.hint).toContain('openrouter');
  });
});
