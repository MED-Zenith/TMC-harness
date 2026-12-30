import { promises as fs } from 'fs';
import * as path from 'path';
import type { AgentRepoIndex } from '../indexer/agentAliasTypes.js';
import type {
  RepairAgentAdapter,
  RepairFinalReport,
  RepairAttemptReport,
  RepairAgentResult,
} from './repairTypes.js';
import { compressTestError } from './testErrorCompressor.js';
import { formatRepairContextText } from './repairContextFormatter.js';
import { runTestCommand } from './repairRunner.js';
import { parseOpcodePatch } from '../patch/opcodePatchParser.js';
import { applyOpcodePatches } from '../patch/opcodePatchApplier.js';
import { createSnapshots, rollbackSnapshots } from '../tx/index.js';
import { resolveTarget } from '../context/targetResolver.js';
import { providerRegistry } from '../agents/providerRegistry.js';
import { loadAgentConfig } from '../agents/agentAdapter.js';

export interface RepairLoopOptions {
  testCommand: string;
  provider: string;
  maxAttempts?: number | undefined;
  dryRun?: boolean | undefined;
  tmcDir?: string | undefined;
  agentAdapter?: RepairAgentAdapter | undefined;
  target?: string | undefined;
}

export interface RepairLoopResult {
  ok: boolean;
  report: RepairFinalReport;
  error?: {
    code: string;
    message: string;
    hint?: string | undefined;
  } | undefined;
}

// ── Mock & Shell adapters ──────────────────────────────────────────────────

export class MockRepairAgentAdapter implements RepairAgentAdapter {
  name = 'mock';
  private responseQueue: RepairAgentResult[] = [];

  constructor(responses?: RepairAgentResult[]) {
    if (responses) this.responseQueue = [...responses];
  }

  queueResponse(res: RepairAgentResult): void {
    this.responseQueue.push(res);
  }

  async isAvailable(): Promise<boolean> {
    return true;
  }

  async requestPatch(context: string): Promise<RepairAgentResult> {
    const next = this.responseQueue.shift();
    if (next) return next;
    return {
      kind: 'noop',
      rawOutput: 'Mock: no queued response',
      reason: 'No response queued',
    };
  }
}

/**
 * Repair through the same provider layer `tmc agent run` uses.
 *
 * The repair loop used to carry its own adapters: `mock`, plus a `shell` stub
 * that always answered NOOP ("Shell adapter: CLI execution not configured"), and
 * every other provider was rejected outright. So `tmc repair` could never repair
 * anything with a real model. Delegating to the registry means the configured
 * shell wrapper and `--provider openrouter` (with its retry and usage handling)
 * work here exactly as they do elsewhere.
 */
export class RegistryRepairAgentAdapter implements RepairAgentAdapter {
  constructor(public name: string, private cwd: string) {}

  async isAvailable(): Promise<boolean> {
    const adapter = providerRegistry.get(this.name);
    if (!adapter) {
      return false;
    }
    return adapter.isAvailable(this.cwd);
  }

  async requestPatch(context: string): Promise<RepairAgentResult> {
    const adapter = providerRegistry.get(this.name);
    if (!adapter) {
      return { kind: 'explain', rawOutput: '', reason: `Unknown provider: ${this.name}` };
    }

    const config = await loadAgentConfig(this.cwd);
    const profile = config.agents?.[this.name] || { type: 'mock' };

    const res = await adapter.run({
      context,
      task: 'repair the failing test',
      mode: 'patch',
      cwd: this.cwd,
      timeoutMs: profile.timeoutMs ?? config.timeoutMs,
    });

    if (res.status !== 'success') {
      // Surfaced as EXPLAIN so the operator sees why, instead of a silent NOOP.
      return {
        kind: 'explain',
        rawOutput: res.rawOutput,
        reason: `provider ${this.name} failed: ${res.error || res.status}`,
      };
    }

    const parsed = res.parsed;
    if (parsed.kind === 'patch') {
      return { kind: 'patch', patch: parsed.patch, rawOutput: res.rawOutput };
    }
    if (parsed.kind === 'explain') {
      return { kind: 'explain', rawOutput: res.rawOutput, reason: parsed.reason };
    }
    if (parsed.kind === 'noop') {
      return { kind: 'noop', rawOutput: res.rawOutput, reason: parsed.reason };
    }
    return { kind: 'explain', rawOutput: res.rawOutput, reason: parsed.reason };
  }
}

// ── Core Repair Loop ───────────────────────────────────────────────────────

export async function runRepairLoop(
  options: RepairLoopOptions
): Promise<RepairLoopResult> {
  const maxAttempts = options.maxAttempts ?? 3;
  const dryRun = options.dryRun ?? false;
  const tmcDir = path.resolve(options.tmcDir ?? '.tmc');

  const attempts: RepairAttemptReport[] = [];

  // Validate Provider Availability against the shared provider registry.
  const provider = options.provider;
  if (!options.agentAdapter && provider !== 'mock' && !providerRegistry.get(provider)) {
    return {
      ok: false,
      report: {
        version: 1,
        status: 'failed',
        testCommand: options.testCommand,
        attempts,
      },
      error: {
        code: 'PROVIDER_UNAVAILABLE',
        message: `provider: ${provider}`,
        hint: 'use --provider mock, shell or openrouter',
      },
    };
  }

  // Load Agent Repo Index
  const repoIndexPath = path.join(tmcDir, 'repo-index.json');
  let repoIndex: AgentRepoIndex;
  try {
    const raw = await fs.readFile(repoIndexPath, 'utf-8');
    repoIndex = JSON.parse(raw) as AgentRepoIndex;
  } catch {
    return {
      ok: false,
      report: {
        version: 1,
        status: 'failed',
        testCommand: options.testCommand,
        attempts,
      },
      error: {
        code: 'MISSING_AGENT_INDEX',
        message: 'run `tmc index --agent` first',
      },
    };
  }

  // Resolve target & check ambiguity upfront
  if (options.target) {
    const initialTargetRes = resolveTarget(repoIndex, {
      target: options.target,
    });
    if (initialTargetRes.error) {
      return {
        ok: false,
        report: {
          version: 1,
          status: 'failed',
          testCommand: options.testCommand,
          attempts,
        },
        error: {
          code: initialTargetRes.error.code,
          message: initialTargetRes.error.message,
        },
      };
    }
  }

  // Pick or construct adapter
  let adapter = options.agentAdapter;
  if (!adapter) {
    adapter = provider === 'mock'
      ? new MockRepairAgentAdapter()
      : new RegistryRepairAgentAdapter(provider, repoIndex.rootDir);
  }

  // 1. Initial Test/Lint run
  const initialRun = await runTestCommand(options.testCommand, repoIndex.rootDir);
  if (initialRun.success) {
    return {
      ok: true,
      report: {
        version: 1,
        status: 'success',
        testCommand: options.testCommand,
        attempts: [],
        message: 'tests already pass',
      },
    };
  }

  let testOutput = initialRun.output;

  for (let attemptIdx = 1; attemptIdx <= maxAttempts; attemptIdx++) {
    const reportEntry: RepairAttemptReport = {
      attempt: attemptIdx,
      testStatus: 'failed',
    };

    // 2. Compress test output
    const compressed = compressTestError(testOutput, repoIndex);

    // Resolve target dynamically or override with provided target
    const targetRes = resolveTarget(repoIndex, {
      target: options.target,
      testCase: compressed.testCase,
      file: compressed.file,
    });

    if (targetRes.error) {
      reportEntry.error = targetRes.error.message;
      attempts.push(reportEntry);
      break;
    }

    if (targetRes.target) {
      compressed.likelyTargetAlias = targetRes.target.alias;
      // Synchronize related aliases for resolved target
      const related = new Set<string>(compressed.relatedAliases);
      const activeNodes = repoIndex.nodes.filter(n => n.status === 'active');
      const activeSymbols = repoIndex.symbols.filter(s => s.status === 'active');
      const targetSym = activeSymbols.find(s => s.alias === targetRes.target!.alias);
      if (targetSym) {
        for (const n of activeNodes) {
          if (n.parentAlias === targetSym.alias) {
            related.add(n.alias);
          }
        }
      }
      compressed.relatedAliases = Array.from(related);
    }

    reportEntry.target = compressed.likelyTargetAlias;

    // 3. Format repair context
    const contextText = formatRepairContextText(compressed, repoIndex);

    // 4. Request patch from Agent Adapter
    let agentRes: RepairAgentResult;
    try {
      agentRes = await adapter.requestPatch(contextText);
    } catch (err: any) {
      reportEntry.error = `Agent error: ${err.message || String(err)}`;
      attempts.push(reportEntry);
      break;
    }

    if (agentRes.kind === 'noop') {
      reportEntry.patchStatus = 'noop';
      reportEntry.result = 'noop';
      reportEntry.error = agentRes.reason ?? 'Agent returned NOOP';
      attempts.push(reportEntry);
      break;
    }

    if (agentRes.kind === 'explain') {
      reportEntry.patchStatus = 'explain';
      reportEntry.result = 'explain';
      reportEntry.error = agentRes.reason ?? 'Agent returned EXPLAIN';
      attempts.push(reportEntry);
      break;
    }

    // 5. Parse patch
    const patchText = agentRes.patch ?? '';
    const parseResult = parseOpcodePatch(patchText);

    if (parseResult.diagnostics.some(d => d.severity === 'error')) {
      reportEntry.patchStatus = 'failed';
      reportEntry.error = `Invalid patch syntax: ${parseResult.diagnostics[0]!.message}`;
      attempts.push(reportEntry);
      continue;
    }

    if (parseResult.patches.length === 0) {
      reportEntry.patchStatus = 'noop';
      reportEntry.error = 'Agent returned empty patch';
      attempts.push(reportEntry);
      continue;
    }

    // 6. Resolve path & dry-run validation
    const dryRunResult = await applyOpcodePatches({
      patches: parseResult.patches,
      tmcDir,
      dryRun: true,
    });

    if (!dryRunResult.ok) {
      reportEntry.patchStatus = 'dry_run_failed';
      reportEntry.error = `Dry-run failed: ${dryRunResult.diagnostics[0]!.message}`;
      attempts.push(reportEntry);
      continue;
    }

    // Dry-run mode for the loop itself: stop here
    if (dryRun) {
      reportEntry.patchStatus = 'noop';
      reportEntry.result = 'noop';
      reportEntry.error = 'Dry-run mode active';
      attempts.push(reportEntry);
      break;
    }

    // 7. Transaction snapshot
    const filePathsToBackup = Array.from(new Set(dryRunResult.plans.map(p => path.join(repoIndex.rootDir, p.filePath))));
    const snapshots = await createSnapshots(filePathsToBackup);

    // 8. Apply patch
    const applyResult = await applyOpcodePatches({
      patches: parseResult.patches,
      tmcDir,
      dryRun: false,
    });

    if (!applyResult.ok) {
      reportEntry.patchStatus = 'failed';
      reportEntry.error = `Apply failed: ${applyResult.diagnostics[0]!.message}`;
      await rollbackSnapshots(snapshots);
      reportEntry.rollback = 'ok';
      attempts.push(reportEntry);
      continue;
    }

    reportEntry.patchStatus = 'applied';

    // 9. Run tests again to verify fix
    const verifyRun = await runTestCommand(options.testCommand, repoIndex.rootDir);

    if (verifyRun.success) {
      reportEntry.testStatus = 'passed';
      reportEntry.result = 'tests_passed';
      reportEntry.rollback = 'not_needed';
      attempts.push(reportEntry);

      return {
        ok: true,
        report: {
          version: 1,
          status: 'success',
          testCommand: options.testCommand,
          attempts,
        },
      };
    }

    // Failure: rollback & continue loop
    reportEntry.result = 'tests_failed';
    const rollbackRes = await rollbackSnapshots(snapshots);
    reportEntry.rollback = rollbackRes.success ? 'ok' : 'failed';
    attempts.push(reportEntry);

    // Feed new error output into next attempt
    testOutput = verifyRun.output;
  }

  return {
    ok: false,
    report: {
      version: 1,
      status: 'failed',
      testCommand: options.testCommand,
      attempts,
    },
  };
}
