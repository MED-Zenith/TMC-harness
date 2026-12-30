import { promises as fs } from 'fs';
import * as path from 'path';
import * as readline from 'readline';
import type { AgentConfig, AgentRunInput, AgentRunResult, ParsedAgentOutput } from './agentTypes.js';
import { loadAgentConfig } from './agentAdapter.js';
import { providerRegistry } from './providerRegistry.js';
import { buildAgentContext, DEFAULT_MAX_INPUT_TOKENS } from '../context/agentContextBuilder.js';
import { parseOpcodePatch } from '../patch/opcodePatchParser.js';
import { applyOpcodePatches } from '../patch/opcodePatchApplier.js';
import { resolveTarget } from '../context/targetResolver.js';
import { wrapPrompt } from './promptWrappers.js';
import { buildExplainText } from '../patch/opcodePatchExplain.js';
import { estimateTokens } from '../context/tokenEstimate.js';

import { parseAgentOutput } from './agentOutputParser.js';

export interface RunAgentOptions {
  provider?: string | undefined;
  task: string;
  target?: string | undefined;
  dryRun?: boolean | undefined;
  apply?: boolean | undefined;
  yes?: boolean | undefined;
  format?: 'text' | 'json' | undefined;
  tmcDir?: string | undefined;
  rootDir?: string | undefined;
  log?: boolean | undefined;
  logDir?: string | undefined;
  maxInputTokens?: number | undefined;
}

export interface AgentRunnerResult {
  version: number;
  provider: string;
  task?: string | undefined;
  mode: 'patch' | 'repair' | 'explain' | 'summary';
  target?: {
    alias: string;
    file: string;
    name: string;
  } | null;
  agent: {
    status: 'success' | 'unavailable' | 'failed';
    outputKind: 'patch' | 'explain' | 'noop' | 'invalid';
    error?: string;
  };
  patch?: {
    raw: string;
    dryRun: {
      status: 'ok' | 'failed' | 'skipped';
      risk?: string;
      diagnostics?: any[];
    };
    apply: {
      status: 'success' | 'failed' | 'skipped';
      filesChanged?: number;
      diagnostics?: any[];
    };
  };
  noopReason?: string;
  explainReason?: string;
  status: 'success' | 'dry_run_ok' | 'noop' | 'failed' | 'unavailable';
  logDir?: string;
}

export function redactSecrets(text: string): string {
  if (!text) return '';
  return text
    // Redact env var style assignments in various patterns like KEY="value" or KEY=value
    .replace(/((?:OPENAI_API_KEY|ANTHROPIC_API_KEY|API_KEY|TOKEN|PASSWORD|SECRET)\s*[:=]\s*)(['"]?)[a-zA-Z0-9_\-\.\:\@\+]{5,}\2/gi, '$1$2***REDACTED***$2')
    // Redact Authorization Bearer headers
    .replace(/(Authorization\s*:\s*Bearer\s+)[a-zA-Z0-9_\-\.\:\@\+\/]+/gi, '$1***REDACTED***');
}

function askConfirmation(question: string): Promise<boolean> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      const norm = answer.trim().toLowerCase();
      resolve(norm === 'y' || norm === 'yes');
    });
  });
}

export async function runAgent(options: RunAgentOptions): Promise<AgentRunnerResult> {
  const tmcDir = path.resolve(options.tmcDir ?? '.tmc');
  const rootDir = path.resolve(options.rootDir ?? process.cwd());
  const repoIndexPath = path.join(tmcDir, 'repo-index.json');

  // 1. Check if repo index is missing
  try {
    await fs.access(repoIndexPath);
  } catch {
    throw new Error('MISSING_AGENT_INDEX\nhint: run `tmc index --agent`');
  }

  // Load config & select provider
  const config = await loadAgentConfig(rootDir);
  const providerName = options.provider || config.defaultProvider || 'mock';
  const adapter = providerRegistry.get(providerName);

  if (!adapter) {
    return {
      version: 1,
      provider: providerName,
      mode: 'patch',
      target: null,
      agent: {
        status: 'failed',
        outputKind: 'invalid',
        error: `Unknown provider: ${providerName}`
      },
      status: 'failed'
    };
  }

  const agentProfile = config.agents?.[providerName] || { type: 'mock' };

  // Check availability
  const available = await adapter.isAvailable(rootDir);
  if (!available) {
    let errorMsg = `Provider ${providerName} is not available.`;
    if (providerName !== 'mock') {
      errorMsg = `PROVIDER_UNAVAILABLE\nprovider: ${providerName}\nreason: command not found\nhint: configure .tmc/agent-config.json or use --provider mock`;
    }
    return {
      version: 1,
      provider: providerName,
      mode: 'patch',
      target: null,
      agent: {
        status: 'unavailable',
        outputKind: 'invalid',
        error: errorMsg
      },
      status: 'unavailable'
    };
  }

  // Read index to resolve target
  const rawIndex = await fs.readFile(repoIndexPath, 'utf-8');
  const repoIndex = JSON.parse(rawIndex);
  const targetRes = resolveTarget(repoIndex, {
    target: options.target,
    task: options.task
  });

  if (targetRes.error) {
    return {
      version: 1,
      provider: providerName,
      mode: 'patch',
      target: null,
      agent: {
        status: 'failed',
        outputKind: 'noop',
        error: targetRes.error.message
      },
      noopReason: targetRes.error.message,
      status: 'noop'
    };
  }

  const resolvedTarget = targetRes.target ? {
    alias: targetRes.target.alias,
    file: targetRes.target.file,
    name: targetRes.target.name
  } : null;

  // Build Context
  const contextRes = await buildAgentContext({
    mode: 'patch',
    task: options.task,
    target: options.target,
    tmcDir,
    format: 'text',
    maxInputTokens: options.maxInputTokens ?? DEFAULT_MAX_INPUT_TOKENS
  });

  if (!contextRes.ok) {
    return {
      version: 1,
      provider: providerName,
      mode: 'patch',
      target: resolvedTarget,
      agent: {
        status: 'failed',
        outputKind: 'invalid',
        error: contextRes.error?.message || 'Failed to build context'
      },
      status: 'failed'
    };
  }

  // Apply Prompt Wrapper
  const providerInput = wrapPrompt(contextRes.content, agentProfile.promptWrapper);

  // Run the agent
  const runInput: AgentRunInput = {
    context: providerInput,
    task: options.task,
    target: options.target,
    mode: 'patch',
    cwd: rootDir,
    timeoutMs: agentProfile.timeoutMs ?? config.timeoutMs
  };

  const agentRes = await adapter.run(runInput);

  if (agentRes.status !== 'success') {
    const finalRes: AgentRunnerResult = {
      version: 1,
      provider: providerName,
      mode: 'patch',
      target: resolvedTarget,
      agent: {
        status: agentRes.status,
        outputKind: agentRes.parsed.kind,
        error: agentRes.error || 'Agent run failed'
      },
      status: 'failed'
    };
    if (options.log !== false) {
      await writeLogArtifacts(rootDir, options.logDir, options.task, {
        context: contextRes.content,
        providerInput,
        providerOutput: agentRes.rawOutput,
        parsedOutput: agentRes.parsed,
        dryRunText: `Error: ${agentRes.error || 'Agent run failed'}`,
        report: finalRes
      });
    }
    return finalRes;
  }

  // Handle parsed output
  const parsed = agentRes.parsed;
  if (parsed.kind === 'noop') {
    const finalRes: AgentRunnerResult = {
      version: 1,
      provider: providerName,
      mode: 'patch',
      target: resolvedTarget,
      agent: {
        status: 'success',
        outputKind: 'noop'
      },
      noopReason: parsed.reason,
      status: 'noop'
    };
    if (options.log !== false) {
      await writeLogArtifacts(rootDir, options.logDir, options.task, {
        context: contextRes.content,
        providerInput,
        providerOutput: agentRes.rawOutput,
        parsedOutput: agentRes.parsed,
        dryRunText: `NOOP: ${parsed.reason}`,
        report: finalRes
      });
    }
    return finalRes;
  }

  if (parsed.kind === 'explain') {
    const finalRes: AgentRunnerResult = {
      version: 1,
      provider: providerName,
      mode: 'patch',
      target: resolvedTarget,
      agent: {
        status: 'success',
        outputKind: 'explain'
      },
      explainReason: parsed.reason,
      status: 'success'
    };
    if (options.log !== false) {
      await writeLogArtifacts(rootDir, options.logDir, options.task, {
        context: contextRes.content,
        providerInput,
        providerOutput: agentRes.rawOutput,
        parsedOutput: agentRes.parsed,
        dryRunText: `EXPLAIN: ${parsed.reason}`,
        report: finalRes
      });
    }
    return finalRes;
  }

  if (parsed.kind === 'invalid') {
    const finalRes: AgentRunnerResult = {
      version: 1,
      provider: providerName,
      mode: 'patch',
      target: resolvedTarget,
      agent: {
        status: 'failed',
        outputKind: 'invalid',
        error: parsed.reason
      },
      status: 'failed'
    };
    if (options.log !== false) {
      await writeLogArtifacts(rootDir, options.logDir, options.task, {
        context: contextRes.content,
        providerInput,
        providerOutput: agentRes.rawOutput,
        parsedOutput: agentRes.parsed,
        dryRunText: `INVALID: ${parsed.reason}`,
        report: finalRes
      });
    }
    return finalRes;
  }

  // It's a patch!
  const patchText = parsed.patch;
  const parseResult = parseOpcodePatch(patchText);

  if (parseResult.diagnostics.some(d => d.severity === 'error')) {
    const finalRes: AgentRunnerResult = {
      version: 1,
      provider: providerName,
      mode: 'patch',
      target: resolvedTarget,
      agent: {
        status: 'success',
        outputKind: 'patch'
      },
      patch: {
        raw: patchText,
        dryRun: {
          status: 'failed',
          diagnostics: parseResult.diagnostics
        },
        apply: {
          status: 'skipped'
        }
      },
      status: 'failed'
    };
    if (options.log !== false) {
      await writeLogArtifacts(rootDir, options.logDir, options.task, {
        context: contextRes.content,
        providerInput,
        providerOutput: agentRes.rawOutput,
        parsedOutput: agentRes.parsed,
        dryRunText: `Parse Error: ${JSON.stringify(parseResult.diagnostics)}`,
        report: finalRes
      });
    }
    return finalRes;
  }

  // Run dry run
  const dryRunResult = await applyOpcodePatches({
    patches: parseResult.patches,
    tmcDir,
    dryRun: true
  });

  const dryRunText = buildExplainText(dryRunResult.plans);

  if (!dryRunResult.ok) {
    const finalRes: AgentRunnerResult = {
      version: 1,
      provider: providerName,
      mode: 'patch',
      target: resolvedTarget,
      agent: {
        status: 'success',
        outputKind: 'patch'
      },
      patch: {
        raw: patchText,
        dryRun: {
          status: 'failed',
          diagnostics: dryRunResult.diagnostics
        },
        apply: {
          status: 'skipped'
        }
      },
      status: 'failed'
    };
    if (options.log !== false) {
      await writeLogArtifacts(rootDir, options.logDir, options.task, {
        context: contextRes.content,
        providerInput,
        providerOutput: agentRes.rawOutput,
        parsedOutput: agentRes.parsed,
        dryRunText: `Dry-Run Failed:\n${JSON.stringify(dryRunResult.diagnostics)}`,
        report: finalRes
      });
    }
    return finalRes;
  }

  // Calculate overall risk
  let maxRisk: 'low' | 'medium' | 'high' = 'low';
  for (const plan of dryRunResult.plans) {
    if (plan.risk === 'high') maxRisk = 'high';
    else if (plan.risk === 'medium' && maxRisk === 'low') maxRisk = 'medium';
  }

  const result: AgentRunnerResult = {
    version: 1,
    provider: providerName,
    mode: 'patch',
    target: resolvedTarget,
    agent: {
      status: 'success',
      outputKind: 'patch'
    },
    patch: {
      raw: patchText,
      dryRun: {
        status: 'ok',
        risk: maxRisk,
        diagnostics: dryRunResult.diagnostics
      },
      apply: {
        status: 'skipped'
      }
    },
    status: 'dry_run_ok'
  };

  // Determine if we should apply
  if (options.apply) {
    let confirmApply = false;
    if (options.yes) {
      confirmApply = true;
    } else if (process.stdout.isTTY && process.stdin.isTTY) {
      confirmApply = await askConfirmation('Do you want to apply these changes? (y/N): ');
    } else {
      console.warn('Non-interactive environment detected, and --yes not provided. Skipping apply.');
    }

    if (confirmApply) {
      const applyRes = await applyOpcodePatches({
        patches: parseResult.patches,
        tmcDir,
        dryRun: false
      });

      if (applyRes.ok) {
        result.patch!.apply = {
          status: 'success',
          filesChanged: applyRes.applied,
          diagnostics: applyRes.diagnostics
        };
        result.status = 'success';
      } else {
        result.patch!.apply = {
          status: 'failed',
          diagnostics: applyRes.diagnostics
        };
        result.status = 'failed';
      }
    }
  }

  if (options.log !== false) {
    const savedDir = await writeLogArtifacts(rootDir, options.logDir, options.task, {
      context: contextRes.content,
      providerInput,
      providerOutput: agentRes.rawOutput,
      parsedOutput: agentRes.parsed,
      dryRunText,
      report: result
    });
    result.logDir = savedDir;
  }

  return result;
}

async function writeLogArtifacts(
  rootDir: string,
  logDirOpt: string | undefined,
  task: string,
  data: {
    context: string;
    providerInput: string;
    providerOutput: string;
    parsedOutput: any;
    dryRunText: string;
    report: any;
  }
): Promise<string> {
  const baseLogDir = logDirOpt ? path.resolve(logDirOpt) : path.join(rootDir, '.tmc', 'runs');
  const timestamp = new Date().toISOString().replace(/:/g, '-').replace(/\..+/, '') + 'Z';
  const runDir = path.join(baseLogDir, `${timestamp}-agent-run`);
  await fs.mkdir(runDir, { recursive: true });

  const reportWithTask = {
    ...data.report,
    task
  };

  await fs.writeFile(path.join(runDir, 'context.txt'), redactSecrets(data.context), 'utf-8');
  await fs.writeFile(path.join(runDir, 'provider-input.txt'), redactSecrets(data.providerInput), 'utf-8');
  await fs.writeFile(path.join(runDir, 'provider-output.txt'), redactSecrets(data.providerOutput), 'utf-8');
  await fs.writeFile(path.join(runDir, 'parsed-output.json'), JSON.stringify(data.parsedOutput, null, 2), 'utf-8');
  await fs.writeFile(path.join(runDir, 'dry-run.txt'), redactSecrets(data.dryRunText), 'utf-8');
  await fs.writeFile(path.join(runDir, 'report.json'), redactSecrets(JSON.stringify(reportWithTask, null, 2)), 'utf-8');

  return runDir;
}

export interface ReplayAgentOptions {
  runDir: string;
  dryRun?: boolean | undefined;
  apply?: boolean | undefined;
  yes?: boolean | undefined;
  tmcDir?: string | undefined;
  rootDir?: string | undefined;
}

export async function runAgentReplay(options: ReplayAgentOptions): Promise<AgentRunnerResult> {
  const runDir = path.resolve(options.runDir);
  const tmcDir = path.resolve(options.tmcDir ?? '.tmc');
  const rootDir = path.resolve(options.rootDir ?? process.cwd());

  let providerOutput: string;
  try {
    providerOutput = await fs.readFile(path.join(runDir, 'provider-output.txt'), 'utf-8');
  } catch (err: any) {
    throw new Error(`REPLAY_ERROR: Cannot read provider-output.txt in ${runDir}: ${err.message}`);
  }

  const parsed = parseAgentOutput(providerOutput);

  let providerName = 'unknown';
  let task = 'replayed task';
  let target = undefined;
  try {
    const reportRaw = await fs.readFile(path.join(runDir, 'report.json'), 'utf-8');
    const report = JSON.parse(reportRaw);
    providerName = report.provider || providerName;
    task = report.task || task;
    if (report.target) {
      target = report.target.alias;
    }
  } catch {}

  const resolvedTarget = target ? { alias: target, file: '', name: '' } : null;

  if (parsed.kind === 'noop') {
    return {
      version: 1,
      provider: providerName,
      mode: 'patch',
      target: resolvedTarget,
      agent: { status: 'success', outputKind: 'noop' },
      noopReason: parsed.reason,
      status: 'noop'
    };
  }

  if (parsed.kind === 'explain') {
    return {
      version: 1,
      provider: providerName,
      mode: 'patch',
      target: resolvedTarget,
      agent: { status: 'success', outputKind: 'explain' },
      explainReason: parsed.reason,
      status: 'success'
    };
  }

  if (parsed.kind === 'invalid') {
    return {
      version: 1,
      provider: providerName,
      mode: 'patch',
      target: resolvedTarget,
      agent: { status: 'failed', outputKind: 'invalid', error: parsed.reason },
      status: 'failed'
    };
  }

  const patchText = parsed.patch;
  const parseResult = parseOpcodePatch(patchText);

  if (parseResult.diagnostics.some(d => d.severity === 'error')) {
    return {
      version: 1,
      provider: providerName,
      mode: 'patch',
      target: resolvedTarget,
      agent: { status: 'success', outputKind: 'patch' },
      patch: {
        raw: patchText,
        dryRun: { status: 'failed', diagnostics: parseResult.diagnostics },
        apply: { status: 'skipped' }
      },
      status: 'failed'
    };
  }

  const dryRunResult = await applyOpcodePatches({
    patches: parseResult.patches,
    tmcDir,
    dryRun: true
  });

  if (!dryRunResult.ok) {
    return {
      version: 1,
      provider: providerName,
      mode: 'patch',
      target: resolvedTarget,
      agent: { status: 'success', outputKind: 'patch' },
      patch: {
        raw: patchText,
        dryRun: { status: 'failed', diagnostics: dryRunResult.diagnostics },
        apply: { status: 'skipped' }
      },
      status: 'failed'
    };
  }

  let maxRisk: 'low' | 'medium' | 'high' = 'low';
  for (const plan of dryRunResult.plans) {
    if (plan.risk === 'high') maxRisk = 'high';
    else if (plan.risk === 'medium' && maxRisk === 'low') maxRisk = 'medium';
  }

  const result: AgentRunnerResult = {
    version: 1,
    provider: providerName,
    mode: 'patch',
    target: resolvedTarget,
    agent: { status: 'success', outputKind: 'patch' },
    patch: {
      raw: patchText,
      dryRun: { status: 'ok', risk: maxRisk, diagnostics: dryRunResult.diagnostics },
      apply: { status: 'skipped' }
    },
    status: 'dry_run_ok'
  };

  if (options.apply) {
    let confirmApply = false;
    if (options.yes) {
      confirmApply = true;
    } else if (process.stdout.isTTY && process.stdin.isTTY) {
      confirmApply = await askConfirmation('Do you want to apply these changes? (y/N): ');
    }

    if (confirmApply) {
      const applyRes = await applyOpcodePatches({
        patches: parseResult.patches,
        tmcDir,
        dryRun: false
      });

      if (applyRes.ok) {
        result.patch!.apply = {
          status: 'success',
          filesChanged: applyRes.applied,
          diagnostics: applyRes.diagnostics
        };
        result.status = 'success';
      } else {
        result.patch!.apply = {
          status: 'failed',
          diagnostics: applyRes.diagnostics
        };
        result.status = 'failed';
      }
    }
  }

  return result;
}

export interface DoctorResult {
  version: number;
  index: {
    repoIndex: 'ok' | 'missing';
    aliases: 'ok' | 'missing';
    nodes: 'ok' | 'missing';
  };
  instructions: {
    agentsMd: 'ok' | 'missing';
    agentProtocolMd: 'ok' | 'missing';
  };
  providers: {
    [key: string]: {
      status: 'ok' | 'unavailable';
      type: 'mock' | 'shell';
      command?: string;
      reason?: string;
      hint?: string;
    };
  };
  status: 'ok' | 'ok_with_warnings' | 'failed';
}

export async function runAgentDoctor(tmcDir: string, rootDir: string): Promise<DoctorResult> {
  const repoIndexExists = await fs.access(path.join(tmcDir, 'repo-index.json')).then(() => 'ok' as const).catch(() => 'missing' as const);
  const aliasesExists = await fs.access(path.join(tmcDir, 'aliases.json')).then(() => 'ok' as const).catch(() => 'missing' as const);
  const nodesExists = await fs.access(path.join(tmcDir, 'nodes.json')).then(() => 'ok' as const).catch(() => 'missing' as const);

  const agentsMdExists = await fs.access(path.join(rootDir, 'AGENTS.md')).then(() => 'ok' as const).catch(() => 'missing' as const);
  const agentProtocolMdExists = await fs.access(path.join(tmcDir, 'agent-protocol.md')).then(() => 'ok' as const).catch(() => 'missing' as const);

  // Check providers
  const providers: DoctorResult['providers'] = {};
  const config = await loadAgentConfig(rootDir);
  const allProviders = providerRegistry.getAll();

  for (const prov of allProviders) {
    const isAvail = await prov.isAvailable(rootDir);
    const agentConf = config.agents?.[prov.name];
    const type = prov.name === 'mock' ? 'mock' : 'shell';

    if (isAvail) {
      providers[prov.name] = {
        status: 'ok',
        type,
        ...(agentConf?.command ? { command: agentConf.command } : {})
      };
    } else {
      let reason = 'command not found';
      let hint = 'update .tmc/agent-config.json';
      if (!agentConf || !agentConf.command) {
        reason = 'provider not configured';
      }
      providers[prov.name] = {
        status: 'unavailable',
        type,
        ...(agentConf?.command ? { command: agentConf.command } : {}),
        reason,
        hint
      };
    }
  }

  // Calculate status
  let status: 'ok' | 'ok_with_warnings' | 'failed' = 'ok';
  if (repoIndexExists === 'missing' || aliasesExists === 'missing' || nodesExists === 'missing') {
    status = 'failed';
  } else if (agentsMdExists === 'missing' || agentProtocolMdExists === 'missing') {
    status = 'ok_with_warnings';
  } else {
    // Check if at least one provider other than mock is ok
    const hasRealProvider = Object.keys(providers)
      .filter(k => k !== 'mock')
      .some(k => providers[k]?.status === 'ok');
    if (!hasRealProvider) {
      status = 'ok_with_warnings';
    }
  }

  return {
    version: 1,
    index: {
      repoIndex: repoIndexExists,
      aliases: aliasesExists,
      nodes: nodesExists,
    },
    instructions: {
      agentsMd: agentsMdExists,
      agentProtocolMd: agentProtocolMdExists,
    },
    providers,
    status
  };
}

export interface AgentBenchmarkResult {
  version: number;
  task: string;
  /** Which files the non-TMC arm reads and rewrites, so the comparison is auditable. */
  baseline: string;
  /** How the numbers were produced. These are NOT provider-reported token counts. */
  method: string;
  /** True when every number came from artifacts this run really produced. */
  measured: boolean;
  /** The configured provider, so a reader knows which model produced the patch. */
  provider: string;
  traditional: {
    inputTokens: number;
    outputTokens: number;
    total: number;
  };
  tmcAgent: {
    inputTokens: number;
    outputTokens: number;
    total: number;
    patchExcerpt: string;
  };
  savingPercent: number;
  /**
   * The provider's own token accounting for the TMC arm, when it reports one.
   * This is ground truth. `tmcAgent` above deliberately stays on the shared
   * estimator so that both arms remain directly comparable.
   */
  providerUsage?: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    costUsd?: number | undefined;
  } | undefined;
}

/**
 * Measure TMC against a full-file rewrite for the same task.
 *
 * Both arms are computed from real bytes: the context this run actually sends,
 * the patch the configured provider actually returns, and the real source of the
 * files a non-TMC agent would have to read and rewrite.
 *
 * This previously reported an invented figure — the TMC output was the constant
 * `15`, the baseline input fell back to a hardcoded `2000`, and the baseline
 * output was `Math.max(200, input / 4)` — so the printed saving measured nothing.
 * A run that does not produce a patch is now an error instead of a large saving.
 */
export async function runAgentBenchmark(options: {
  task?: string;
  tmcDir?: string;
  rootDir?: string;
  provider?: string;
}): Promise<AgentBenchmarkResult> {
  const tmcDir = path.resolve(options.tmcDir ?? '.tmc');
  const rootDir = path.resolve(options.rootDir ?? process.cwd());
  const repoIndexPath = path.join(tmcDir, 'repo-index.json');

  let repoIndex: any;
  try {
    const raw = await fs.readFile(repoIndexPath, 'utf-8');
    repoIndex = JSON.parse(raw);
  } catch {
    throw new Error('MISSING_AGENT_INDEX\nhint: run `tmc index --agent` first');
  }

  const task = options.task || 'Add error handling for user not found';

  const contextRes = await buildAgentContext({
    mode: 'patch',
    task,
    tmcDir,
    format: 'text'
  });

  if (!contextRes.ok) {
    throw new Error(contextRes.error?.message || 'Failed to build agent context');
  }

  // ── TMC arm: measured from the real provider round-trip ───────────────────
  const config = await loadAgentConfig(rootDir);
  const providerName = options.provider || config.defaultProvider || 'mock';
  const adapter = providerRegistry.get(providerName);
  if (!adapter) {
    throw new Error(`Unknown provider: ${providerName}`);
  }
  const agentProfile = config.agents?.[providerName] || { type: 'mock' };

  const providerInput = wrapPrompt(contextRes.content, agentProfile.promptWrapper);
  const agentRes = await adapter.run({
    context: providerInput,
    task,
    mode: 'patch',
    cwd: rootDir,
    timeoutMs: agentProfile.timeoutMs ?? config.timeoutMs
  });

  if (agentRes.status !== 'success') {
    throw new Error(
      `BENCHMARK_RUN_FAILED\nprovider: ${providerName}\nreason: ${agentRes.error || agentRes.status}\n` +
      'hint: the saving cannot be measured without a patch from the provider'
    );
  }

  if (agentRes.parsed.kind !== 'patch') {
    // A NOOP or EXPLAIN means no edit happened; comparing it against a full
    // rewrite would manufacture a saving out of a task that was never done.
    const parsedReason = agentRes.parsed.kind === 'invalid' ? agentRes.parsed.reason : '';
    const outputExcerpt = (agentRes.rawOutput || '').slice(0, 300).replace(/\s+/g, ' ').trim();
    throw new Error(
      `BENCHMARK_NOT_COMPARABLE\nprovider: ${providerName}\noutput: ${agentRes.parsed.kind}\n` +
      (parsedReason ? `parser: ${parsedReason}\n` : '') +
      (outputExcerpt ? `provider said: ${outputExcerpt}\n` : '') +
      'reason: the provider did not return a patch for this task, so there is nothing to measure\n' +
      'hint: pick a --task the indexed repo can actually express as an opcode patch'
    );
  }

  const providerOutput = agentRes.rawOutput || '';
  const tmcInputTokens = estimateTokens(providerInput);
  const tmcOutputTokens = estimateTokens(providerOutput);
  const tmcTotal = tmcInputTokens + tmcOutputTokens;

  // ── Baseline arm: the real source a non-TMC agent must read and rewrite ───
  const targetRes = resolveTarget(repoIndex, { task });
  const activeFiles: string[] = Array.isArray(repoIndex.files)
    ? repoIndex.files.filter((f: any) => f.status === 'active').map((f: any) => f.path)
    : [];

  let baselineFiles: string[];
  let baselineNote: string;
  if (targetRes.target?.file) {
    baselineFiles = [targetRes.target.file];
    baselineNote = `full rewrite of the targeted file (${targetRes.target.file})`;
  } else {
    baselineFiles = activeFiles;
    baselineNote = `no target resolved, so all ${activeFiles.length} indexed file(s) were counted as a full rewrite`;
  }

  let traditionalInputTokens = 0;
  let filesCounted = 0;
  for (const rel of baselineFiles) {
    try {
      const content = await fs.readFile(path.resolve(rootDir, rel), 'utf-8');
      traditionalInputTokens += estimateTokens(content);
      filesCounted += 1;
    } catch {
      // Unreadable files are skipped rather than replaced with a guess.
    }
  }

  if (filesCounted === 0) {
    throw new Error(
      'BENCHMARK_BASELINE_UNAVAILABLE\n' +
      `reason: none of the indexed files could be read under ${rootDir}\n` +
      'hint: run `tmc index --agent` in the repository root'
    );
  }

  // A non-TMC agent that cannot patch has to emit the whole file back.
  const traditionalOutputTokens = traditionalInputTokens;
  const traditionalTotal = traditionalInputTokens + traditionalOutputTokens;

  const savedTokens = traditionalTotal - tmcTotal;
  const savingPercent = traditionalTotal > 0
    ? Number(((savedTokens / traditionalTotal) * 100).toFixed(1))
    : 0;

  const patchExcerpt = providerOutput.length > 200
    ? `${providerOutput.slice(0, 200)}…`
    : providerOutput;

  // The provider's own accounting is ground truth for the TMC arm. It is kept
  // separate from `tmcAgent` because the baseline source is never sent to the
  // provider, so only an estimate can cover both arms consistently.
  const providerUsage = agentRes.usage;
  const method = providerUsage
    ? `both arms: estimateTokens() = ceil(chars / 4); TMC arm measured by the provider at ${providerUsage.inputTokens} in / ${providerUsage.outputTokens} out`
    : `estimateTokens() = ceil(chars / 4) over text produced by this run; provider ${providerName} reported no usage`;

  return {
    version: 1,
    task,
    baseline: baselineNote,
    method,
    measured: true,
    provider: providerName,
    traditional: {
      inputTokens: traditionalInputTokens,
      outputTokens: traditionalOutputTokens,
      total: traditionalTotal
    },
    tmcAgent: {
      inputTokens: tmcInputTokens,
      outputTokens: tmcOutputTokens,
      total: tmcTotal,
      patchExcerpt
    },
    savingPercent,
    ...(providerUsage ? { providerUsage } : {})
  };
}
