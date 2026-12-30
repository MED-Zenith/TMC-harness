import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as os from 'os';
import { parseAgentOutput } from '../agents/agentOutputParser.js';
import { redactSecrets, runAgent, runAgentDoctor, runAgentReplay, runAgentBenchmark } from '../agents/agentRunner.js';
import { formatAgentBenchmarkText, formatDoctorReportText } from '../agents/agentReport.js';
import { wrapPrompt, getPromptWrapper } from '../agents/promptWrappers.js';
import { loadAgentConfig, saveAgentConfig } from '../agents/agentAdapter.js';
import { buildAgentRegistry } from '../indexer/agentAliasBuilder.js';
import { saveAgentAliasRegistry, saveAgentNodeRegistry, saveAgentRepoIndex } from '../indexer/agentAliasStorage.js';

let tmpDir: string;

beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tmc-agent-e2e-test-'));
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

describe('Provider Profiles & Default Values', () => {
  it('provider profile load and default values', async () => {
    const projectRoot = path.join(tmpDir, 'profile_load_test');
    await fs.mkdir(path.join(projectRoot, '.tmc'), { recursive: true });

    const config = await loadAgentConfig(projectRoot);
    expect(config.defaultProvider).toBe('mock');
    expect(config.agents?.['mock']?.type).toBe('mock');
    expect(config.agents?.['claude-code']?.promptWrapper).toBe('claude-code');
    expect(config.agents?.['codex']?.inputMode).toBe('stdin');
    expect(config.agents?.['antigravity']?.outputMode).toBe('stdout');
  });
});

describe('Prompt Wrappers', () => {
  it('provider prompt wrapper generic', () => {
    const wrapped = wrapPrompt('my context', 'generic');
    expect(wrapped).toContain('You are editing a repository that uses TMC Agent Protocol.');
    expect(wrapped).toContain('MODE:DSL_ONLY');
    expect(wrapped).toContain('LLM writes intent, not code. The compiler writes the code.');
    // The wrapper must tell the model which languages +FILE can target and that
    // the payload is a compact dsl=, not raw source.
    expect(wrapped).toContain('compact dsl=');
    expect(wrapped).toContain('lang="typescript" / "python" / "javascript"');
    expect(wrapped).toContain('lang="html" uses page opcodes');
    expect(wrapped).toContain('lang="css" uses rule opcodes');
    expect(wrapped).toContain('my context');
  });

  it('every provider wrapper carries the same web page rules', () => {
    for (const name of ['generic', 'claude-code', 'codex', 'antigravity'] as const) {
      const wrapper = getPromptWrapper(name);
      expect(wrapper).toContain('Every href:#target must have a matching id:target');
      expect(wrapper).toContain('no @media or other at-rules');
      expect(wrapper).toContain('never emit html, head, body, meta, title, link or script elements');
    }
  });

  it('provider prompt wrapper claude-code', () => {
    const wrapped = wrapPrompt('my context', 'claude-code');
    expect(wrapped).toContain('Use the existing repository files only through TMC Agent Protocol.');
    expect(wrapped).toContain('my context');
  });

  it('provider prompt wrapper codex', () => {
    const wrapped = wrapPrompt('my context', 'codex');
    expect(wrapped).toContain('Generate a minimal TMC opcode patch for the requested change.');
    expect(wrapped).toContain('my context');
  });

  it('provider prompt wrapper antigravity', () => {
    const wrapped = wrapPrompt('my context', 'antigravity');
    expect(wrapped).toContain('Use the provided TMC_AGENT_CONTEXT as the source of truth.');
    expect(wrapped).toContain('my context');
  });
});

describe('Agent Run Artifact Logging & Redaction', () => {
  it('agent run artifact logging and secret redaction', async () => {
    const { projectRoot, tmcDir } = await setupProject(
      'run_logging',
      'export function getUserById(id: string): string {\n  return "bob";\n}'
    );

    // Save mock config
    const config = {
      agents: {
        mock: {
          type: 'mock' as const,
          patch: '[A.F1.R1 expr=result]\n# Secret API Key: OPENAI_API_KEY=sk-1234567890abcdef'
        }
      }
    };
    await saveAgentConfig(projectRoot, config);

    // Run with authorization header simulated inside task description
    const runResult = await runAgent({
      provider: 'mock',
      task: 'Authorization: Bearer test-jwt-token-xyz and OPENAI_API_KEY=sk-verysecretkey',
      target: 'A.F1',
      tmcDir,
      rootDir: projectRoot,
      log: true
    });

    expect(runResult.status).toBe('dry_run_ok');
    expect(runResult.logDir).toBeDefined();

    const files = await fs.readdir(runResult.logDir!);
    expect(files).toContain('context.txt');
    expect(files).toContain('provider-input.txt');
    expect(files).toContain('provider-output.txt');
    expect(files).toContain('parsed-output.json');
    expect(files).toContain('dry-run.txt');
    expect(files).toContain('report.json');

    // Verify redactions in input, output, and report
    const inputContent = await fs.readFile(path.join(runResult.logDir!, 'provider-input.txt'), 'utf-8');
    const outputContent = await fs.readFile(path.join(runResult.logDir!, 'provider-output.txt'), 'utf-8');
    const reportContent = await fs.readFile(path.join(runResult.logDir!, 'report.json'), 'utf-8');

    expect(inputContent).toContain('Authorization: Bearer ***REDACTED***');
    expect(inputContent).toContain('OPENAI_API_KEY=***REDACTED***');
    expect(inputContent).not.toContain('test-jwt-token-xyz');
    expect(inputContent).not.toContain('sk-verysecretkey');

    expect(outputContent).toContain('OPENAI_API_KEY=***REDACTED***');
    expect(outputContent).not.toContain('sk-1234567890abcdef');

    expect(reportContent).toContain('Authorization: Bearer ***REDACTED***');
    expect(reportContent).not.toContain('test-jwt-token-xyz');
  });

  it('agent run no-log skips logging artifacts', async () => {
    const { projectRoot, tmcDir } = await setupProject(
      'run_nolog',
      'export function getUserById(id: string): string {\n  return "bob";\n}'
    );

    // setupProject indexes with the letter scheme (A.F1); the mock default patch
    // uses the numbered scheme (A1.F1.R1), so pin this fixture's mock patch.
    await fs.writeFile(
      path.join(tmcDir, 'agent-config.json'),
      JSON.stringify({ defaultProvider: 'mock', agents: { mock: { type: 'mock', patch: '[A.F1.R1 expr=result]' } } }),
      'utf-8'
    );

    const runResult = await runAgent({
      provider: 'mock',
      task: 'test no logging',
      target: 'A.F1',
      tmcDir,
      rootDir: projectRoot,
      log: false
    });

    expect(runResult.status).toBe('dry_run_ok');
    expect(runResult.logDir).toBeUndefined();
  });
});

describe('Agent Replay', () => {
  it('agent replay dry-run and apply', async () => {
    const { projectRoot, tmcDir } = await setupProject(
      'replay_test',
      'export function getUserById(id: string): string {\n  return "bob";\n}'
    );

    const mockRunDir = path.join(projectRoot, 'mock-run');
    await fs.mkdir(mockRunDir, { recursive: true });

    // Write simulated agent run outputs
    await fs.writeFile(path.join(mockRunDir, 'provider-output.txt'), '[A.F1.R1 expr=result]', 'utf-8');
    await fs.writeFile(
      path.join(mockRunDir, 'report.json'),
      JSON.stringify({ provider: 'mock', task: 'replayed', target: { alias: 'A.F1' } }),
      'utf-8'
    );

    // Replay dry-run
    const replayDry = await runAgentReplay({
      runDir: mockRunDir,
      dryRun: true,
      tmcDir,
      rootDir: projectRoot
    });

    expect(replayDry.status).toBe('dry_run_ok');
    expect(replayDry.patch?.dryRun.status).toBe('ok');
    expect(replayDry.patch?.apply.status).toBe('skipped');

    // Replay apply
    const replayApply = await runAgentReplay({
      runDir: mockRunDir,
      apply: true,
      yes: true,
      tmcDir,
      rootDir: projectRoot
    });

    expect(replayApply.status).toBe('success');
    expect(replayApply.patch?.apply.status).toBe('success');

    // Verify change is actually written
    const code = await fs.readFile(path.join(projectRoot, 'service.ts'), 'utf-8');
    expect(code).toContain('return result;');
  });

  it('agent replay invalid output', async () => {
    const { projectRoot, tmcDir } = await setupProject(
      'replay_invalid',
      'export function getUserById(id: string): string {\n  return "bob";\n}'
    );

    const mockRunDir = path.join(projectRoot, 'mock-run');
    await fs.mkdir(mockRunDir, { recursive: true });

    await fs.writeFile(
      path.join(mockRunDir, 'provider-output.txt'),
      'export function test() { return 1; }', // invalid TS output
      'utf-8'
    );

    const replayInvalid = await runAgentReplay({
      runDir: mockRunDir,
      tmcDir,
      rootDir: projectRoot
    });

    expect(replayInvalid.status).toBe('failed');
    expect(replayInvalid.agent.outputKind).toBe('invalid');
    expect(replayInvalid.agent.error).toContain('full source output is not allowed');
  });
});

describe('Agent Output Parser Hardening', () => {
  it('agent output parser extra variants', () => {
    const variant1 = 'PATCH:\n```tmc\n[A.F1.R1 expr=result]\n```';
    expect(parseAgentOutput(variant1).kind).toBe('patch');

    const variant2 = 'PATCH:\n[A.F1.R1 expr=result]';
    expect(parseAgentOutput(variant2).kind).toBe('patch');

    const variant3 = '```tmc\n[A.F1.R1 expr=result]\n```';
    expect(parseAgentOutput(variant3).kind).toBe('patch');

    const variant4 = '[A.F1.R1 expr=result]';
    expect(parseAgentOutput(variant4).kind).toBe('patch');
  });

  it('agent output parser rejects full source phrases', () => {
    const phrase1 = 'Here is the full updated file:\nexport function main() {}';
    const parsed1 = parseAgentOutput(phrase1);
    expect(parsed1.kind).toBe('invalid');
    if (parsed1.kind === 'invalid') {
      expect(parsed1.reason).toContain('full source output is not allowed');
    }

    const phrase2 = 'I changed the code directly. export function test() {}';
    const parsed2 = parseAgentOutput(phrase2);
    expect(parsed2.kind).toBe('invalid');
    if (parsed2.kind === 'invalid') {
      expect(parsed2.reason).toContain('full source output is not allowed');
    }

    const phrase3 = '```python\ndef add(a, b):\n    return a + b\n```';
    const parsed3 = parseAgentOutput(phrase3);
    expect(parsed3.kind).toBe('invalid');
    if (parsed3.kind === 'invalid') {
      expect(parsed3.reason).toContain('full source output is not allowed');
    }
  });
});

describe('Agent Doctor Provider Profile Details', () => {
  it('agent doctor provider profile details', async () => {
    const { projectRoot, tmcDir } = await setupProject(
      'doctor_details',
      'export function main() {}'
    );

    const result = await runAgentDoctor(tmcDir, projectRoot);
    expect(result.providers['mock']).toBeDefined();
    expect(result.providers['mock']?.status).toBe('ok');
    expect(result.providers['mock']?.type).toBe('mock');

    expect(result.providers['shell']).toBeDefined();
    // shell provider should be unavailable unless cat exists, but since isCommandAvailable checks where/which,
    // if 'cat' is installed (Unix) it's ok, otherwise (Windows) it might be unavailable.
    // So we just check that the property type is correctly 'shell' and the type structure exists.
    expect(result.providers['shell']?.type).toBe('shell');

    const formattedText = formatDoctorReportText(result);
    expect(formattedText).toContain('providers:');
    expect(formattedText).toContain('mock:');
    expect(formattedText).toContain('status:');
    expect(formattedText).toContain('type:');
  });
});

describe('Agent Benchmark', () => {
  it('agent benchmark text/json outputs', async () => {
    const { projectRoot, tmcDir } = await setupProject(
      'benchmark_run',
      'export function main() {\n  return 1;\n}'
    );

    const result = await runAgentBenchmark({
      task: 'test task for benchmark',
      tmcDir,
      rootDir: projectRoot
    });

    expect(result.version).toBe(1);
    expect(result.task).toBe('test task for benchmark');
    // The report must be traceable and honest: these numbers come from artifacts
    // this run really produced, and the basis is stated in the payload.
    expect(result.measured).toBe(true);
    expect(result.provider).toBeTruthy();
    expect(result.method).toContain('estimateTokens');
    expect(result.baseline).toContain('rewrite');
    expect(result.traditional.inputTokens).toBeGreaterThan(0);
    expect(result.tmcAgent.inputTokens).toBeGreaterThan(0);
    // The TMC output is the patch the provider actually returned, so it can never
    // be the old hardcoded 15.
    expect(result.tmcAgent.patchExcerpt.length).toBeGreaterThan(0);
    // A saving is a derived number: assert it against the totals rather than
    // merely checking that it exists.
    const expectedSaving = Number(
      (((result.traditional.total - result.tmcAgent.total) / result.traditional.total) * 100).toFixed(1)
    );
    expect(result.savingPercent).toBeCloseTo(expectedSaving, 5);

    const formattedText = formatAgentBenchmarkText(result);
    expect(formattedText).toContain('TMC_AGENT_BENCHMARK v1');
    expect(formattedText).toContain('Traditional:');
    expect(formattedText).toContain('TMC Agent:');
    expect(formattedText).toContain('saving=');
  });
});

describe('Shell Provider Safety Rules (Timeout & Non-Zero Exit Code)', () => {
  it('shell provider timeout handling', async () => {
    const { projectRoot, tmcDir } = await setupProject(
      'shell_timeout',
      'export function main() {}'
    );

    // Configure an executable node script that hangs
    const config = {
      agents: {
        shell: {
          type: 'shell' as const,
          command: 'node',
          args: ['-e', 'setTimeout(() => {}, 10000)'],
          timeoutMs: 100 // timeout very quickly
        }
      }
    };
    await saveAgentConfig(projectRoot, config);

    const runResult = await runAgent({
      provider: 'shell',
      task: 'test timeout',
      tmcDir,
      rootDir: projectRoot,
      log: false
    });

    expect(runResult.status).toBe('failed');
    expect(runResult.agent.status).toBe('failed');
    expect(runResult.agent.error).toContain('timed out');
  });

  it('shell provider non-zero exit code handling', async () => {
    const { projectRoot, tmcDir } = await setupProject(
      'shell_error_exit',
      'export function main() {}'
    );

    // Configure node script that exits with non-zero exit code but prints a valid PATCH on stdout
    // Safety check should fail the run and NOT apply it
    const config = {
      agents: {
        shell: {
          type: 'shell' as const,
          command: 'node',
          args: ['-e', 'console.log("[A.F1.R1 expr=result]"); process.exit(1)']
        }
      }
    };
    await saveAgentConfig(projectRoot, config);

    const runResult = await runAgent({
      provider: 'shell',
      task: 'test non-zero exit',
      apply: true,
      yes: true,
      tmcDir,
      rootDir: projectRoot,
      log: false
    });

    expect(runResult.status).toBe('failed');
    expect(runResult.agent.status).toBe('failed');
    expect(runResult.agent.error).toContain('Command exited with code 1');
  });
});
