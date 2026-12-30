import type { Command } from 'commander';
import chalk from 'chalk';
import { readFile, printError, printJson } from '../io.js';
import { parseAgentOutput } from '../../agents/agentOutputParser.js';
import { parseOpcodePatch, applyOpcodePatches } from '../../patch/index.js';

/**
 * `tmc apply` — the end of the agent round trip.
 *
 * The LLM never writes target-language code. It writes one of:
 *
 *   A.F1.R1 expr=result                  an edit to existing code
 *   (A.F1.L2)                            a deletion
 *   [+FILE path=... lang=... dsl=...]    a new file, in compact opcodes
 *
 * and this command turns that into real code on disk. It is the only place
 * where agent output is allowed to touch a file, so it is the only place that
 * needs a transaction, a path check, and an audit record.
 */

export type ApplyOperation = 'edit' | 'delete' | 'create' | 'noop';

export interface ApplyRequest {
  /** Raw agent output: PATCH block, opcode list, or +FILE. */
  agentOutput: string;
  /** Repository root that aliases are relative to. */
  tmcDir: string;
  dryRun?: boolean | undefined;
  /** Print the explanation the agent produced. */
  explain?: boolean | undefined;
}

export interface ApplyOutcome {
  ok: boolean;
  operation: ApplyOperation;
  dryRun: boolean;
  changedFiles: string[];
  applied: number;
  diagnostics: Array<{ code: string; message: string; severity: string }>;
  explanation?: string | undefined;
}

/** Classify what the agent asked for, without applying anything. */
export function classifyAgentOutput(agentOutput: string): {
  operation: ApplyOperation;
  patches: ReturnType<typeof parseOpcodePatch> | null;
  reason?: string;
} {
  const trimmed = (agentOutput ?? '').trim();
  if (!trimmed) {
    return { operation: 'noop', patches: null, reason: 'Empty agent output' };
  }

  const parsed = parseAgentOutput(trimmed);
  if (parsed.kind === 'noop') {
    return { operation: 'noop', patches: null, reason: parsed.reason };
  }
  if (parsed.kind !== 'patch') {
    return { operation: 'noop', patches: null, reason: parsed.reason ?? 'Unrecognised agent output' };
  }

  const op = parseOpcodePatch(parsed.patch);
  if (op.patches.length === 0) {
    const first = op.diagnostics[0];
    return {
      operation: 'noop',
      patches: op,
      reason: first ? `${first.code}: ${first.message}` : 'No opcodes recognised',
    };
  }

  const kinds = new Set(op.patches.map(p => p.kind));
  let operation: ApplyOperation = 'edit';
  if (kinds.has('create_file')) operation = 'create';
  else if (kinds.has('delete_node')) operation = 'delete';

  return { operation, patches: op };
}

/**
 * Apply one agent turn.
 *
 * Kept separate from the CLI so it can be called from a loop (repair, agent
 * runner) without shelling out.
 */
export async function applyAgentOutput(req: ApplyRequest): Promise<ApplyOutcome> {
  const dryRun = !!req.dryRun;
  const base: ApplyOutcome = {
    ok: false,
    operation: 'noop',
    dryRun,
    changedFiles: [],
    applied: 0,
    diagnostics: [],
  };

  const classified = classifyAgentOutput(req.agentOutput);

  if (classified.operation === 'noop' || !classified.patches) {
    // A NOOP is a legitimate answer, not a failure: the agent decided the
    // request cannot be expressed safely. Nothing was written, which is the
    // correct outcome, so this is reported as success with a stated reason.
    const reason = classified.reason ?? 'Agent did not request a change';
    const isNoop = classified.operation === 'noop';
    return {
      ...base,
      ok: isNoop,
      operation: 'noop',
      diagnostics: [
        {
          code: isNoop ? 'NOOP' : 'NOTHING_TO_APPLY',
          message: reason,
          severity: isNoop ? 'info' : 'warning',
        },
      ],
    };
  }

  const opErrors = classified.patches.diagnostics.filter(d => d.severity === 'error');
  if (opErrors.length > 0) {
    return {
      ...base,
      operation: classified.operation,
      diagnostics: opErrors.map(d => ({ code: d.code, message: d.message, severity: d.severity })),
    };
  }

  // `+FILE` writes a new file from compact opcodes; the rest patch existing
  // source through the registry. Both are applied by the same applier so the
  // path check and the audit record are identical.
  const result = await applyOpcodePatches({
    patches: classified.patches.patches,
    tmcDir: req.tmcDir,
    dryRun,
  });
  return {
    ok: result.ok,
    operation: classified.operation,
    dryRun,
    changedFiles: result.plans.map(p => p.filePath),
    applied: result.applied,
    diagnostics: result.diagnostics.map(d => ({ code: d.code, message: d.message, severity: d.severity })),
  };
}

export function registerApplyCommand(program: Command): void {
  program
    .command('apply')
    .description(
      'Turn one agent turn into code. Accepts the LLM output directly: ' +
      'edit ([A.F1.R1 expr=...]), delete ((A.F1.L2)) or create ([+FILE path=... lang=...]).',
    )
    .argument('<agent-output>', 'File holding the raw agent output, or "-" for stdin')
    .option('--tmc-dir <dir>', 'Alias registry directory', '.tmc')
    .option('--dry-run', 'Report what would change without writing')
    .option('--explain', 'Also print the agent explanation when present')
    .action(async (source: string, options: { tmcDir: string; dryRun?: boolean; explain?: boolean }) => {
      let agentOutput: string;
      try {
        agentOutput = source === '-'
          ? await new Promise<string>((resolve, reject) => {
              let buf = '';
              process.stdin.setEncoding('utf-8');
              process.stdin.on('data', c => { buf += c; });
              process.stdin.on('end', () => resolve(buf));
              process.stdin.on('error', reject);
            })
          : await readFile(source);
      } catch (err: any) {
        printError(chalk.red(`[AGENT_OUTPUT_UNREADABLE] - ${err.message || String(err)}`));
        printJson({ ok: false, applied: 0, diagnostics: [{ code: 'AGENT_OUTPUT_UNREADABLE', message: err.message, severity: 'error' }] });
        process.exitCode = 1;
        return;
      }

      const outcome = await applyAgentOutput({
        agentOutput,
        tmcDir: options.tmcDir,
        dryRun: options.dryRun,
      });

      if (outcome.ok) {
        const verb = outcome.dryRun ? 'would apply' : 'applied';
        printError(chalk.green(`[${outcome.operation}] ${verb} ${outcome.applied} change(s)`));
      } else {
        for (const d of outcome.diagnostics) {
          if (d.severity === 'error') printError(chalk.red(`[${d.code}] - ${d.message}`));
        }
      }

      printJson({
        ok: outcome.ok,
        operation: outcome.operation,
        dryRun: outcome.dryRun,
        applied: outcome.applied,
        changedFiles: outcome.changedFiles,
        diagnostics: outcome.diagnostics,
      });

      if (!outcome.ok) process.exitCode = 1;
    });
}
