import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as os from 'os';
import { parseAgentOutput } from '../agents/agentOutputParser.js';
import { MockAgentAdapter } from '../agents/mockAgentAdapter.js';
import { ShellAgentAdapter } from '../agents/shellAgentAdapter.js';
import { loadAgentConfig, saveAgentConfig, getDefaultAgentConfig } from '../agents/agentAdapter.js';
import { runAgent, runAgentDoctor } from '../agents/agentRunner.js';
import { formatAgentRunText, formatDoctorReportText } from '../agents/agentReport.js';
import { buildAgentRegistry } from '../indexer/agentAliasBuilder.js';
import { saveAgentAliasRegistry, saveAgentNodeRegistry, saveAgentRepoIndex } from '../indexer/agentAliasStorage.js';

let tmpDir: string;

beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tmc-agent-workflow-test-'));
});

afterAll(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

async function setupProject(name: string, tsContent: string) {
  const projectRoot = path.join(tmpDir, name);
  const tmcDir = path.join(projectRoot, '.tmc');
  await fs.mkdir(projectRoot, { recursive: true });
  await fs.writeFile(path.join(projectRoot, 'service.ts'), tsContent, 'utf-8');

  // Build and save index
  const result = await buildAgentRegistry({ rootDir: projectRoot , aliasScheme: 'letter' });
  await saveAgentAliasRegistry(tmcDir, result.registry);
  await saveAgentNodeRegistry(tmcDir, result.nodeRegistry);
  await saveAgentRepoIndex(tmcDir, result.repoIndex);

  return { projectRoot, tmcDir };
}

describe('Agent Output Parser', () => {
  it('agent output parser PATCH fenced block', () => {
    const input = 'Here is the patch:\n```tmc\n[A.F1.R1 expr=result]\n```\nHope it helps!';
    const parsed = parseAgentOutput(input);
    expect(parsed.kind).toBe('patch');
    if (parsed.kind === 'patch') {
      expect(parsed.patch).toBe('[A.F1.R1 expr=result]');
    }
  });

  it('agent output parser prefers PATCH when explanation is appended', () => {
    const input = 'PATCH:\n```tmc\n[A.F1.R1 expr=a - b]\n```\n\nEXPLAIN:\nreason=Changed addition to subtraction.';
    const parsed = parseAgentOutput(input);
    expect(parsed.kind).toBe('patch');
    if (parsed.kind === 'patch') {
      expect(parsed.patch).toBe('[A.F1.R1 expr=a - b]');
    }
  });

  it('agent output parser raw opcode', () => {
    const input = '[A.F1.R1 expr=result]\n(A.F2.L1)';
    const parsed = parseAgentOutput(input);
    expect(parsed.kind).toBe('patch');
    if (parsed.kind === 'patch') {
      expect(parsed.patch).toBe('[A.F1.R1 expr=result]\n(A.F2.L1)');
    }
  });

  it('agent output parser EXPLAIN', () => {
    const input = 'EXPLAIN:\nreason=We need a target alias to perform this action.';
    const parsed = parseAgentOutput(input);
    expect(parsed.kind).toBe('explain');
    if (parsed.kind === 'explain') {
      expect(parsed.reason).toBe('We need a target alias to perform this action.');
    }
  });

  it('agent output parser NOOP', () => {
    const input = 'NOOP:\nreason=Ambiguous target. Multiple matches found.';
    const parsed = parseAgentOutput(input);
    expect(parsed.kind).toBe('noop');
    if (parsed.kind === 'noop') {
      expect(parsed.reason).toBe('Ambiguous target. Multiple matches found.');
    }
  });

  it('agent output parser rejects full TypeScript', () => {
    const input = '```typescript\nexport function test() { return 1; }\n```';
    const parsed = parseAgentOutput(input);
    expect(parsed.kind).toBe('invalid');
    if (parsed.kind === 'invalid') {
      expect(parsed.reason).toContain('full source output');
    }
  });

  it('agent output parser rejects raw TS keywords without opcodes', () => {
    const input = 'export function test() {\n  return 1;\n}';
    const parsed = parseAgentOutput(input);
    expect(parsed.kind).toBe('invalid');
    if (parsed.kind === 'invalid') {
      expect(parsed.reason).toContain('full source');
    }
  });
});

describe('Agent Config & Adapters', () => {
  it('agent config load and default provider', async () => {
    const projectRoot = path.join(tmpDir, 'config_test');
    await fs.mkdir(path.join(projectRoot, '.tmc'), { recursive: true });
    
    // Test load default when config doesn't exist
    const config = await loadAgentConfig(projectRoot);
    expect(config.defaultProvider).toBe('mock');
    expect(config.timeoutMs).toBe(60000);
    expect(config.agents?.['mock']?.patch).toBe('[A1.F1.R1 expr=result]');

    // Save custom config
    const customConfig = {
      defaultProvider: 'shell',
      timeoutMs: 30000,
      agents: {
        shell: {
          command: 'node',
          args: ['-e', 'console.log("hello")']
        }
      }
    };
    await saveAgentConfig(projectRoot, customConfig);
    const loaded = await loadAgentConfig(projectRoot);
    expect(loaded.defaultProvider).toBe('shell');
    expect(loaded.timeoutMs).toBe(30000);
    expect(loaded.agents?.['shell']?.command).toBe('node');
  });

  it('mock agent adapter', async () => {
    const adapter = new MockAgentAdapter();
    expect(await adapter.isAvailable(tmpDir)).toBe(true);

    const res = await adapter.run({
      context: 'context data',
      task: 'Make it return a result',
      mode: 'patch',
      cwd: tmpDir
    });

    expect(res.status).toBe('success');
    expect(res.parsed.kind).toBe('patch');
    if (res.parsed.kind === 'patch') {
      expect(res.parsed.patch).toContain('A1.F1.R1');
    }
  });

  it('shell agent adapter with cat (using node process.stdin)', async () => {
    const projectRoot = path.join(tmpDir, 'shell_cat');
    await fs.mkdir(path.join(projectRoot, '.tmc'), { recursive: true });

    // Configure the shell agent to act like 'cat' portably using Node.js
    const config = {
      agents: {
        shell: {
          command: 'node',
          args: ['-e', 'process.stdin.pipe(process.stdout)']
        }
      }
    };
    await saveAgentConfig(projectRoot, config);

    const adapter = new ShellAgentAdapter('shell');
    expect(await adapter.isAvailable(projectRoot)).toBe(true);

    // Let the "LLM" output be a valid PATCH
    const fakeLlmOutput = 'PATCH:\n```tmc\n[A.F1.R1 expr=result]\n```';
    const res = await adapter.run({
      context: fakeLlmOutput,
      task: 'test',
      mode: 'patch',
      cwd: projectRoot
    });

    expect(res.status).toBe('success');
    expect(res.parsed.kind).toBe('patch');
    if (res.parsed.kind === 'patch') {
      expect(res.parsed.patch).toBe('[A.F1.R1 expr=result]');
    }
  });

  it('provider unavailable error handling', async () => {
    const projectRoot = path.join(tmpDir, 'provider_unavail');
    await fs.mkdir(path.join(projectRoot, '.tmc'), { recursive: true });

    const config = {
      agents: {
        'nonexistent-agent': {
          command: 'nonexistent-executable-command-12345',
          args: []
        }
      }
    };
    await saveAgentConfig(projectRoot, config);

    const adapter = new ShellAgentAdapter('nonexistent-agent');
    expect(await adapter.isAvailable(projectRoot)).toBe(false);

    const res = await adapter.run({
      context: 'hello',
      task: 'test',
      mode: 'patch',
      cwd: projectRoot
    });

    expect(res.status).toBe('unavailable');
    expect(res.error).toContain('PROVIDER_UNAVAILABLE');
  });
});

describe('Agent Doctor', () => {
  it('agent doctor text/json outputs', async () => {
    const { projectRoot, tmcDir } = await setupProject('doctor_test', 'export function main() {}');
    
    // Write AGENTS.md and agent-protocol.md
    await fs.writeFile(path.join(projectRoot, 'AGENTS.md'), '# Agents', 'utf-8');
    await fs.writeFile(path.join(tmcDir, 'agent-protocol.md'), '# Protocol', 'utf-8');

    const result = await runAgentDoctor(tmcDir, projectRoot);
    expect(result.status).toBe('ok');
    expect(result.index.repoIndex).toBe('ok');
    expect(result.index.aliases).toBe('ok');
    expect(result.index.nodes).toBe('ok');
    expect(result.instructions.agentsMd).toBe('ok');
    expect(result.instructions.agentProtocolMd).toBe('ok');

    const textReport = formatDoctorReportText(result);
    expect(textReport).toContain('TMC_AGENT_DOCTOR v1');
    expect(textReport).toContain('repo-index: ok');
    expect(textReport).toContain('status: ok');
  });
});

describe('Agent Run Workflow', () => {
  it('agent run missing index error', async () => {
    const emptyDir = path.join(tmpDir, 'missing_index_run');
    await fs.mkdir(emptyDir, { recursive: true });

    await expect(runAgent({
      provider: 'mock',
      task: 'test',
      tmcDir: path.join(emptyDir, '.tmc'),
      rootDir: emptyDir
    })).rejects.toThrow('MISSING_AGENT_INDEX');
  });

  it('agent run dry-run success', async () => {
    const { projectRoot, tmcDir } = await setupProject(
      'run_dryrun',
      'export function getUserById(id: string): string {\n  return "bob";\n}'
    );

    // Save custom mock patch
    const config = {
      agents: {
        mock: {
          patch: '[A.F1.R1 expr=result]'
        }
      }
    };
    await saveAgentConfig(projectRoot, config);

    const result = await runAgent({
      provider: 'mock',
      task: 'getUserById returns result',
      target: 'A.F1',
      tmcDir,
      rootDir: projectRoot
    });

    expect(result.status).toBe('dry_run_ok');
    expect(result.provider).toBe('mock');
    expect(result.patch).toBeDefined();
    expect(result.patch!.raw).toBe('[A.F1.R1 expr=result]');
    expect(result.patch!.dryRun.status).toBe('ok');
    expect(result.patch!.apply.status).toBe('skipped');

    const text = formatAgentRunText(result);
    expect(text).toContain('TMC_AGENT_RUN v1');
    expect(text).toContain('status: dry_run_ok');
  });

  it('agent run apply success with mock', async () => {
    const { projectRoot, tmcDir } = await setupProject(
      'run_apply',
      'export function getUserById(id: string): string {\n  return "bob";\n}'
    );

    const config = {
      agents: {
        mock: {
          patch: '[A.F1.R1 expr="result"]'
        }
      }
    };
    await saveAgentConfig(projectRoot, config);

    const result = await runAgent({
      provider: 'mock',
      task: 'getUserById returns result',
      target: 'A.F1',
      apply: true,
      yes: true, // skip interactive confirmation
      tmcDir,
      rootDir: projectRoot
    });

    expect(result.status).toBe('success');
    expect(result.patch!.apply.status).toBe('success');
    expect(result.patch!.apply.filesChanged).toBe(1);

    // Read file to verify patch was applied
    const content = await fs.readFile(path.join(projectRoot, 'service.ts'), 'utf-8');
    expect(content).toContain('return result;');
  });

  it('agent run noop', async () => {
    const { projectRoot, tmcDir } = await setupProject(
      'run_noop',
      'export function getUserById(id: string): string {\n  return "bob";\n}'
    );

    const result = await runAgent({
      provider: 'mock',
      task: 'noop task to simulate noop',
      tmcDir,
      rootDir: projectRoot
    });

    expect(result.status).toBe('noop');
    expect(result.noopReason).toBeDefined();
    
    const text = formatAgentRunText(result);
    expect(text).toContain('NOOP:');
    expect(text).toContain('status: noop');
  });

  it('agent run invalid output', async () => {
    const { projectRoot, tmcDir } = await setupProject(
      'run_invalid',
      'export function getUserById(id: string): string {\n  return "bob";\n}'
    );

    const result = await runAgent({
      provider: 'mock',
      task: 'invalid ts output',
      tmcDir,
      rootDir: projectRoot
    });

    expect(result.status).toBe('failed');
    expect(result.agent.outputKind).toBe('invalid');

    const text = formatAgentRunText(result);
    expect(text).toContain('INVALID_AGENT_OUTPUT');
    expect(text).toContain('status: failed');
  });
});
