/**
 * openRouterAgentProvider.test.ts
 *
 * Tests for the OpenRouter **agent provider layer** (OpenRouterAgentAdapter).
 * This is distinct from the LLM-layer openRouterAdapter.test.ts which tests
 * the low-level completion client.
 *
 * Coverage:
 *  - openrouter config load (defaultProvider, model, apiKeyEnv, baseUrl, temperature, maxTokens)
 *  - missing api key → OPENROUTER_API_KEY_MISSING
 *  - mocked OpenRouter success response → patch parsed correctly
 *  - mocked OpenRouter empty response → invalid / empty response handled
 *  - openrouter agent run dry-run (full runAgent flow with mocked fetch)
 *  - openrouter invalid full source output rejected
 *  - json report provider=openrouter
 */

import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as os from 'os';

import { OpenRouterAgentAdapter } from '../agents/openRouterAgentAdapter.js';
import { loadAgentConfig, saveAgentConfig, getDefaultAgentConfig } from '../agents/agentAdapter.js';
import { runAgent } from '../agents/agentRunner.js';
import { formatAgentRunText } from '../agents/agentReport.js';
import { buildAgentRegistry } from '../indexer/agentAliasBuilder.js';
import { saveAgentAliasRegistry, saveAgentNodeRegistry, saveAgentRepoIndex } from '../indexer/agentAliasStorage.js';

// ─── helpers ─────────────────────────────────────────────────────────────────

let tmpDir: string;

beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tmc-openrouter-provider-test-'));
});

afterAll(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function setupProject(name: string, tsContent: string) {
  const projectRoot = path.join(tmpDir, name);
  const tmcDir = path.join(projectRoot, '.tmc');
  await fs.mkdir(projectRoot, { recursive: true });
  await fs.writeFile(path.join(projectRoot, 'service.ts'), tsContent, 'utf-8');

  const result = await buildAgentRegistry({ rootDir: projectRoot , aliasScheme: 'letter' });
  await saveAgentAliasRegistry(tmcDir, result.registry);
  await saveAgentNodeRegistry(tmcDir, result.nodeRegistry);
  await saveAgentRepoIndex(tmcDir, result.repoIndex);

  return { projectRoot, tmcDir };
}

function makeFetchOkResponse(content: string) {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      choices: [{ message: { content } }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    }),
  };
}

function makeFetchOk(content: string) {
  return vi.fn().mockResolvedValue(makeFetchOkResponse(content));
}

function makeFetchHttp(status: number, body: string) {
  return vi.fn().mockResolvedValue({
    ok: false,
    status,
    text: async () => body,
  });
}

// ─── 1. openrouter config load ────────────────────────────────────────────────

describe('OpenRouter config load', () => {
  it('default config includes openrouter agent profile', () => {
    const config = getDefaultAgentConfig();
    const profile = config.agents?.['openrouter'];
    expect(profile).toBeDefined();
    expect(profile?.type).toBe('openrouter');
    expect(profile?.model).toBe('anthropic/claude-3.5-sonnet');
    expect(profile?.apiKeyEnv).toBe('OPENROUTER_API_KEY');
    expect(profile?.baseUrl).toBe('https://openrouter.ai/api/v1');
    expect(profile?.temperature).toBe(0);
    // Large enough that a reasoning model can think AND still answer: with 500 the
    // chain-of-thought consumed the whole budget and the run got an empty answer.
    expect(profile?.maxTokens).toBe(4096);
    expect(profile?.promptWrapper).toBe('generic');
  });

  it('custom agent-config.json overrides openrouter profile', async () => {
    const projectRoot = path.join(tmpDir, 'config_override');
    await fs.mkdir(path.join(projectRoot, '.tmc'), { recursive: true });

    await saveAgentConfig(projectRoot, {
      defaultProvider: 'openrouter',
      timeoutMs: 120000,
      agents: {
        openrouter: {
          type: 'openrouter',
          model: 'anthropic/claude-3.5-sonnet',
          apiKeyEnv: 'OPENROUTER_API_KEY',
          baseUrl: 'https://openrouter.ai/api/v1',
          temperature: 0,
          maxTokens: 500,
          promptWrapper: 'generic',
        },
      },
    });

    const config = await loadAgentConfig(projectRoot);
    expect(config.defaultProvider).toBe('openrouter');
    expect(config.timeoutMs).toBe(120000);
    const profile = config.agents?.['openrouter'];
    expect(profile?.type).toBe('openrouter');
    expect(profile?.model).toBe('anthropic/claude-3.5-sonnet');
    expect(profile?.apiKeyEnv).toBe('OPENROUTER_API_KEY');
    expect(profile?.baseUrl).toBe('https://openrouter.ai/api/v1');
    expect(profile?.temperature).toBe(0);
    expect(profile?.maxTokens).toBe(500);
  });

  it('AgentProviderType accepts openrouter value', () => {
    // Compile-time guard: assign 'openrouter' as AgentProviderType
    // If this compiled, the type includes 'openrouter'.
    const profile = getDefaultAgentConfig().agents?.['openrouter'];
    const profileType: 'mock' | 'shell' | 'openrouter' | 'llama.cpp' | 'freepi' | undefined = profile?.type;
    expect(profileType).toBe('openrouter');
  });
});

// ─── 2. missing api key ───────────────────────────────────────────────────────

describe('OpenRouter missing API key', () => {
  it('isAvailable returns false when OPENROUTER_API_KEY is not set', async () => {
    const { projectRoot } = await setupProject(
      'missing_key_avail',
      'export function f() { return 1; }'
    );

    const oldKey = process.env['OPENROUTER_API_KEY'];
    delete process.env['OPENROUTER_API_KEY'];

    try {
      const adapter = new OpenRouterAgentAdapter();
      const avail = await adapter.isAvailable(projectRoot);
      expect(avail).toBe(false);
    } finally {
      if (oldKey !== undefined) process.env['OPENROUTER_API_KEY'] = oldKey;
    }
  });

  it('run returns status=unavailable with OPENROUTER_API_KEY_MISSING error', async () => {
    const { projectRoot } = await setupProject(
      'missing_key_run',
      'export function f() { return 1; }'
    );

    const oldKey = process.env['OPENROUTER_API_KEY'];
    delete process.env['OPENROUTER_API_KEY'];

    try {
      const adapter = new OpenRouterAgentAdapter();
      const result = await adapter.run({
        context: 'some context',
        task: 'test task',
        mode: 'patch',
        cwd: projectRoot,
      });

      expect(result.status).toBe('unavailable');
      expect(result.provider).toBe('openrouter');
      expect(result.error).toContain('OPENROUTER_API_KEY_MISSING');
      expect(result.parsed.kind).toBe('invalid');
      if (result.parsed.kind === 'invalid') {
        expect(result.parsed.reason).toBe('OPENROUTER_API_KEY_MISSING');
      }
    } finally {
      if (oldKey !== undefined) process.env['OPENROUTER_API_KEY'] = oldKey;
    }
  });

  it('agent run returns unavailable when key is missing', async () => {
    const { projectRoot, tmcDir } = await setupProject(
      'missing_key_agent_run',
      'export function getUserById(id: string): string { return "bob"; }'
    );

    await saveAgentConfig(projectRoot, {
      defaultProvider: 'openrouter',
      agents: {
        openrouter: {
          type: 'openrouter',
          model: 'anthropic/claude-3.5-sonnet',
          apiKeyEnv: 'OPENROUTER_API_KEY',
        },
      },
    });

    const oldKey = process.env['OPENROUTER_API_KEY'];
    delete process.env['OPENROUTER_API_KEY'];

    try {
      const result = await runAgent({
        provider: 'openrouter',
        task: 'change return value',
        target: 'A.F1',
        tmcDir,
        rootDir: projectRoot,
        log: false,
      });

      expect(result.status).toBe('unavailable');
      expect(result.provider).toBe('openrouter');
      expect(result.agent.status).toBe('unavailable');
    } finally {
      if (oldKey !== undefined) process.env['OPENROUTER_API_KEY'] = oldKey;
    }
  });
});

// ─── 3. mocked OpenRouter success response ────────────────────────────────────

describe('OpenRouter mocked success response', () => {
  it('parses valid patch from OpenRouter choices[0].message.content', async () => {
    const { projectRoot } = await setupProject(
      'mock_success',
      'export function f() { return 1; }'
    );

    process.env['OPENROUTER_API_KEY'] = 'sk-or-test-key';

    vi.stubGlobal('fetch', makeFetchOk('[A.F1.R1 expr=result]'));

    try {
      const adapter = new OpenRouterAgentAdapter();
      const result = await adapter.run({
        context: 'context here',
        task: 'change return',
        mode: 'patch',
        cwd: projectRoot,
      });

      expect(result.status).toBe('success');
      expect(result.provider).toBe('openrouter');
      expect(result.rawOutput).toBe('[A.F1.R1 expr=result]');
      expect(result.parsed.kind).toBe('patch');
      if (result.parsed.kind === 'patch') {
        expect(result.parsed.patch).toContain('[A.F1.R1 expr=result]');
      }
    } finally {
      delete process.env['OPENROUTER_API_KEY'];
    }
  });

  it('sends correct request body to OpenRouter endpoint', async () => {
    const { projectRoot } = await setupProject(
      'mock_request_body',
      'export function f() { return 1; }'
    );

    process.env['OPENROUTER_API_KEY'] = 'sk-or-test-key';

    const fetchMock = makeFetchOk('[A.F1.R1 expr=result]');
    vi.stubGlobal('fetch', fetchMock);

    try {
      const adapter = new OpenRouterAgentAdapter();
      await adapter.run({
        context: 'my_context_data',
        task: 'patch task',
        mode: 'patch',
        cwd: projectRoot,
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);

      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toContain('/chat/completions');
      expect(url).toContain('openrouter.ai');

      const body = JSON.parse(init.body as string);
      expect(body.model).toBe('anthropic/claude-3.5-sonnet');
      expect(body.temperature).toBe(0);
      expect(body.max_tokens).toBe(4096);
      expect(body.messages).toHaveLength(2);
      expect(body.messages[0].role).toBe('system');
      expect(body.messages[0].content).toContain('TMC assistant');
      expect(body.messages[1].role).toBe('user');
      expect(body.messages[1].content).toBe('my_context_data');

      const headers = (init as any).headers;
      expect(headers['Authorization']).toBe('Bearer sk-or-test-key');
      expect(headers['Content-Type']).toBe('application/json');
    } finally {
      delete process.env['OPENROUTER_API_KEY'];
    }
  });

  it('parses NOOP from OpenRouter response', async () => {
    const { projectRoot } = await setupProject(
      'mock_noop',
      'export function f() { return 1; }'
    );

    process.env['OPENROUTER_API_KEY'] = 'sk-or-test-key';
    vi.stubGlobal('fetch', makeFetchOk('NOOP: reason=no change needed'));

    try {
      const adapter = new OpenRouterAgentAdapter();
      const result = await adapter.run({
        context: 'ctx',
        task: 'noop task',
        mode: 'patch',
        cwd: projectRoot,
      });

      expect(result.status).toBe('success');
      expect(result.parsed.kind).toBe('noop');
    } finally {
      delete process.env['OPENROUTER_API_KEY'];
    }
  });
});

// ─── 4. mocked OpenRouter empty response ─────────────────────────────────────

describe('OpenRouter empty / malformed response', () => {
  it('handles null content → status failed', async () => {
    const { projectRoot } = await setupProject(
      'mock_empty',
      'export function f() { return 1; }'
    );

    process.env['OPENROUTER_API_KEY'] = 'sk-or-test-key';

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: null } }] }),
    }));

    try {
      const adapter = new OpenRouterAgentAdapter();
      const result = await adapter.run({
        context: 'ctx',
        task: 'empty content task',
        mode: 'patch',
        cwd: projectRoot,
      });

      expect(result.status).toBe('failed');
      expect(result.error).toContain('OpenRouter returned a response with no choice content');
    } finally {
      delete process.env['OPENROUTER_API_KEY'];
    }
  });

  it('handles missing choices → status failed', async () => {
    const { projectRoot } = await setupProject(
      'mock_no_choices',
      'export function f() { return 1; }'
    );

    process.env['OPENROUTER_API_KEY'] = 'sk-or-test-key';

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [] }),
    }));

    try {
      const adapter = new OpenRouterAgentAdapter();
      const result = await adapter.run({
        context: 'ctx',
        task: 'no choices',
        mode: 'patch',
        cwd: projectRoot,
      });

      expect(result.status).toBe('failed');
    } finally {
      delete process.env['OPENROUTER_API_KEY'];
    }
  });

  it('handles HTTP error from OpenRouter → status failed', async () => {
    const { projectRoot } = await setupProject(
      'mock_http_error',
      'export function f() { return 1; }'
    );

    process.env['OPENROUTER_API_KEY'] = 'sk-or-test-key';

    vi.stubGlobal('fetch', makeFetchHttp(401, 'Unauthorized'));

    try {
      const adapter = new OpenRouterAgentAdapter();
      const result = await adapter.run({
        context: 'ctx',
        task: 'http error',
        mode: 'patch',
        cwd: projectRoot,
      });

      expect(result.status).toBe('failed');
      expect(result.error).toContain('401');
    } finally {
      delete process.env['OPENROUTER_API_KEY'];
    }
  });

  it('handles fetch network error → status failed', async () => {
    const { projectRoot } = await setupProject(
      'mock_network_error',
      'export function f() { return 1; }'
    );

    process.env['OPENROUTER_API_KEY'] = 'sk-or-test-key';

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network failure')));

    try {
      const adapter = new OpenRouterAgentAdapter();
      const result = await adapter.run({
        context: 'ctx',
        task: 'network error',
        mode: 'patch',
        cwd: projectRoot,
      });

      expect(result.status).toBe('failed');
      expect(result.error).toContain('Network failure');
    } finally {
      delete process.env['OPENROUTER_API_KEY'];
    }
  });
});

// ─── 5. openrouter agent run dry-run (full runAgent flow) ────────────────────

describe('OpenRouter agent run dry-run (full flow)', () => {
  it('runAgent with openrouter provider returns dry_run_ok', async () => {
    const { projectRoot, tmcDir } = await setupProject(
      'agent_run_dryrun',
      'export function getUserById(id: string): string { return "bob"; }'
    );

    await saveAgentConfig(projectRoot, {
      defaultProvider: 'openrouter',
      agents: {
        openrouter: {
          type: 'openrouter',
          model: 'anthropic/claude-3.5-sonnet',
          apiKeyEnv: 'OPENROUTER_API_KEY',
          baseUrl: 'https://openrouter.ai/api/v1',
          temperature: 0,
          maxTokens: 500,
          promptWrapper: 'generic',
        },
      },
    });

    process.env['OPENROUTER_API_KEY'] = 'sk-or-test-key';
    vi.stubGlobal('fetch', makeFetchOk('[A.F1.R1 expr=result]'));

    try {
      const result = await runAgent({
        provider: 'openrouter',
        task: 'change return value to result',
        target: 'A.F1',
        tmcDir,
        rootDir: projectRoot,
        log: false,
      });

      // dry-run should succeed (no --apply flag)
      expect(result.provider).toBe('openrouter');
      expect(result.status).toBe('dry_run_ok');
      expect(result.agent.status).toBe('success');
      expect(result.agent.outputKind).toBe('patch');
      expect(result.patch?.dryRun.status).toBe('ok');
      expect(result.patch?.apply.status).toBe('skipped');
    } finally {
      delete process.env['OPENROUTER_API_KEY'];
    }
  });

  it('runAgent with openrouter + apply=true + yes=true applies the patch', async () => {
    const { projectRoot, tmcDir } = await setupProject(
      'agent_run_apply',
      'export function getUserById(id: string): string { return "bob"; }'
    );

    await saveAgentConfig(projectRoot, {
      defaultProvider: 'openrouter',
      agents: {
        openrouter: {
          type: 'openrouter',
          model: 'anthropic/claude-3.5-sonnet',
          apiKeyEnv: 'OPENROUTER_API_KEY',
        },
      },
    });

    process.env['OPENROUTER_API_KEY'] = 'sk-or-test-key';
    vi.stubGlobal('fetch', makeFetchOk('[A.F1.R1 expr=result]'));

    try {
      const result = await runAgent({
        provider: 'openrouter',
        task: 'change return value to result',
        target: 'A.F1',
        apply: true,
        yes: true,
        tmcDir,
        rootDir: projectRoot,
        log: false,
      });

      expect(result.status).toBe('success');
      expect(result.patch?.apply.status).toBe('success');

      // Verify the change was written to disk
      const code = await fs.readFile(path.join(projectRoot, 'service.ts'), 'utf-8');
      expect(code).toContain('return result;');
    } finally {
      delete process.env['OPENROUTER_API_KEY'];
    }
  });
});

// ─── 6. openrouter invalid full source output rejected ────────────────────────

describe('OpenRouter full source output safety guard', () => {
  it('full source TypeScript response is rejected as invalid', async () => {
    const { projectRoot } = await setupProject(
      'safety_full_source',
      'export function f() { return 1; }'
    );

    process.env['OPENROUTER_API_KEY'] = 'sk-or-test-key';

    const fullSourceOutput = [
      'Here is the full updated file:',
      '```typescript',
      'export function getUserById(id: string): string {',
      '  return result;',
      '}',
      '```',
    ].join('\n');

    vi.stubGlobal('fetch', makeFetchOk(fullSourceOutput));

    try {
      const adapter = new OpenRouterAgentAdapter();
      const result = await adapter.run({
        context: 'ctx',
        task: 'patch task',
        mode: 'patch',
        cwd: projectRoot,
      });

      // Even though the API call succeeded, the parsed output should be invalid
      expect(result.status).toBe('success'); // adapter call itself succeeded
      expect(result.parsed.kind).toBe('invalid');
      if (result.parsed.kind === 'invalid') {
        expect(result.parsed.reason).toContain('full source output is not allowed');
      }
    } finally {
      delete process.env['OPENROUTER_API_KEY'];
    }
  });

  it('runAgent with full source response returns status=failed, not applied', async () => {
    const { projectRoot, tmcDir } = await setupProject(
      'safety_full_source_run',
      'export function getUserById(id: string): string { return "bob"; }'
    );

    await saveAgentConfig(projectRoot, {
      defaultProvider: 'openrouter',
      agents: {
        openrouter: {
          type: 'openrouter',
          model: 'anthropic/claude-3.5-sonnet',
          apiKeyEnv: 'OPENROUTER_API_KEY',
        },
      },
    });

    process.env['OPENROUTER_API_KEY'] = 'sk-or-test-key';

    const fullSourceOutput = 'export function getUserById(id: string): string {\n  return result;\n}';
    vi.stubGlobal('fetch', makeFetchOk(fullSourceOutput));

    try {
      const result = await runAgent({
        provider: 'openrouter',
        task: 'do something',
        target: 'A.F1',
        apply: true,
        yes: true,
        tmcDir,
        rootDir: projectRoot,
        log: false,
      });

      expect(result.status).toBe('failed');
      expect(result.agent.outputKind).toBe('invalid');

      // Source file should NOT have been modified
      const code = await fs.readFile(path.join(projectRoot, 'service.ts'), 'utf-8');
      expect(code).toContain('"bob"');
    } finally {
      delete process.env['OPENROUTER_API_KEY'];
    }
  });

  it('conversational full rewrite phrase is rejected', async () => {
    const { projectRoot } = await setupProject(
      'safety_conversational',
      'export function f() { return 1; }'
    );

    process.env['OPENROUTER_API_KEY'] = 'sk-or-test-key';
    vi.stubGlobal('fetch', makeFetchOk('I changed the code directly. The function now returns result.'));

    try {
      const adapter = new OpenRouterAgentAdapter();
      const result = await adapter.run({
        context: 'ctx',
        task: 'task',
        mode: 'patch',
        cwd: projectRoot,
      });

      expect(result.parsed.kind).toBe('invalid');
    } finally {
      delete process.env['OPENROUTER_API_KEY'];
    }
  });
});

// ─── 7. json report provider=openrouter ──────────────────────────────────────

describe('JSON report provider=openrouter', () => {
  it('AgentRunnerResult has provider=openrouter on success', async () => {
    const { projectRoot, tmcDir } = await setupProject(
      'report_provider',
      'export function getUserById(id: string): string { return "bob"; }'
    );

    await saveAgentConfig(projectRoot, {
      defaultProvider: 'openrouter',
      agents: {
        openrouter: {
          type: 'openrouter',
          model: 'anthropic/claude-3.5-sonnet',
          apiKeyEnv: 'OPENROUTER_API_KEY',
        },
      },
    });

    process.env['OPENROUTER_API_KEY'] = 'sk-or-test-key';
    vi.stubGlobal('fetch', makeFetchOk('[A.F1.R1 expr=result]'));

    try {
      const result = await runAgent({
        provider: 'openrouter',
        task: 'return result',
        target: 'A.F1',
        tmcDir,
        rootDir: projectRoot,
        log: false,
      });

      // JSON report
      const jsonReport = JSON.parse(JSON.stringify(result));
      expect(jsonReport.provider).toBe('openrouter');
      expect(jsonReport.version).toBe(1);
      expect(jsonReport.agent.status).toBe('success');
      expect(jsonReport.status).toBe('dry_run_ok');
    } finally {
      delete process.env['OPENROUTER_API_KEY'];
    }
  });

  it('formatAgentRunText shows provider=openrouter', async () => {
    const { projectRoot, tmcDir } = await setupProject(
      'report_format',
      'export function getUserById(id: string): string { return "bob"; }'
    );

    await saveAgentConfig(projectRoot, {
      defaultProvider: 'openrouter',
      agents: {
        openrouter: {
          type: 'openrouter',
          model: 'anthropic/claude-3.5-sonnet',
          apiKeyEnv: 'OPENROUTER_API_KEY',
        },
      },
    });

    process.env['OPENROUTER_API_KEY'] = 'sk-or-test-key';
    vi.stubGlobal('fetch', makeFetchOk('[A.F1.R1 expr=result]'));

    try {
      const result = await runAgent({
        provider: 'openrouter',
        task: 'return result',
        target: 'A.F1',
        tmcDir,
        rootDir: projectRoot,
        log: false,
      });

      const text = formatAgentRunText(result);
      expect(text).toContain('provider: openrouter');
      expect(text).toContain('status: dry_run_ok');
    } finally {
      delete process.env['OPENROUTER_API_KEY'];
    }
  });

  it('log artifact report.json contains provider=openrouter', async () => {
    const { projectRoot, tmcDir } = await setupProject(
      'report_log',
      'export function getUserById(id: string): string { return "bob"; }'
    );

    await saveAgentConfig(projectRoot, {
      defaultProvider: 'openrouter',
      agents: {
        openrouter: {
          type: 'openrouter',
          model: 'anthropic/claude-3.5-sonnet',
          apiKeyEnv: 'OPENROUTER_API_KEY',
        },
      },
    });

    process.env['OPENROUTER_API_KEY'] = 'sk-or-test-key';
    vi.stubGlobal('fetch', makeFetchOk('[A.F1.R1 expr=result]'));

    try {
      const result = await runAgent({
        provider: 'openrouter',
        task: 'return result',
        target: 'A.F1',
        tmcDir,
        rootDir: projectRoot,
        log: true,
        logDir: path.join(projectRoot, 'logs'),
      });

      expect(result.logDir).toBeDefined();

      const reportRaw = await fs.readFile(
        path.join(result.logDir!, 'report.json'),
        'utf-8'
      );
      const report = JSON.parse(reportRaw);
      expect(report.provider).toBe('openrouter');
      expect(report.version).toBe(1);
    } finally {
      delete process.env['OPENROUTER_API_KEY'];
    }
  });
});

// ─── usage reporting and upstream error bodies ───────────────────────────────

describe('OpenRouter provider usage', () => {
  it('surfaces the provider token accounting so the benchmark can measure', async () => {
    process.env['OPENROUTER_API_KEY'] = 'sk-or-test-key';
    vi.stubGlobal('fetch', makeFetchOk('[A.F1.R1 expr=result]'));

    try {
      const adapter = new OpenRouterAgentAdapter();
      const res = await adapter.run({
        context: 'ctx',
        task: 'return result',
        mode: 'patch',
        cwd: tmpDir,
      });

      expect(res.status).toBe('success');
      // 10 + 5 from the mocked usage block, with the total derived because the
      // mock omits total_tokens.
      expect(res.usage).toEqual({ inputTokens: 10, outputTokens: 5, totalTokens: 15 });
    } finally {
      delete process.env['OPENROUTER_API_KEY'];
    }
  });

  it('retries a 200 response that carries a transient upstream error', async () => {
    process.env['OPENROUTER_API_KEY'] = 'sk-or-test-key';

    const overloaded = {
      ok: true,
      status: 200,
      json: async () => ({
        error: {
          code: 503,
          message: 'Upstream error from Nvidia: Service temporarily overloaded',
          metadata: { error_type: 'provider_overloaded' },
        },
      }),
    };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(overloaded)
      .mockResolvedValueOnce(makeFetchOkResponse('[A.F1.R1 expr=result]'));
    vi.stubGlobal('fetch', fetchMock);

    try {
      const adapter = new OpenRouterAgentAdapter();
      // The retry backoff is 2s. Faking timers races with the microtask that
      // schedules the timer, so wait it out for real.
      const res = await adapter.run({
        context: 'ctx',
        task: 'return result',
        mode: 'patch',
        cwd: tmpDir,
      });

      // OpenRouter reports an overloaded upstream as HTTP 200; without the retry
      // this became "no choice content" and the run died on a transient blip.
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(res.status).toBe('success');
    } finally {
      delete process.env['OPENROUTER_API_KEY'];
    }
  });

  it('reports a permanent upstream error instead of an empty response', async () => {
    process.env['OPENROUTER_API_KEY'] = 'sk-or-test-key';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ error: { code: 400, message: 'bad request payload' } }),
    }));

    try {
      const adapter = new OpenRouterAgentAdapter();
      const res = await adapter.run({
        context: 'ctx',
        task: 'return result',
        mode: 'patch',
        cwd: tmpDir,
      });

      expect(res.status).toBe('failed');
      expect(res.error).toContain('bad request payload');
      expect(res.error).not.toContain('no choice content');
    } finally {
      delete process.env['OPENROUTER_API_KEY'];
    }
  });
});
