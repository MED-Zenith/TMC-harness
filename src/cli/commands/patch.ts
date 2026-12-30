import type { Command } from 'commander';
import chalk from 'chalk';
import { promises as fs } from 'fs';
import * as path from 'path';
import { readFile, printError, printJson } from '../io.js';
import { parse } from '../../parser/index.js';
import { parsePatch, applyPatch } from '../../patch/index.js';
import { validate } from '../../validator/index.js';
import { buildIr } from '../../ir/index.js';
import { generate } from '../../generator/index.js';
import { runTransaction } from '../../tx/transaction.js';
import { validateWriteTarget } from '../../planner/index.js';
import { parseOpcodePatch } from '../../patch/opcodePatchParser.js';
import { applyOpcodePatches } from '../../patch/opcodePatchApplier.js';
import { buildExplainText } from '../../patch/opcodePatchExplain.js';

export function registerPatchCommand(program: Command): void {
  program
    .command('patch')
    .description(
      'Apply a patch to a source file. Traditional mode: tmc patch <source> <patch> -o <out>. ' +
      'Agent mode: tmc patch --opcode <file> | --opcode-inline "<patch>"'
    )
    .argument('[source]', 'Source TMC file (traditional mode)')
    .argument('[patch]', 'Patch TMC file (traditional mode)')
    .option('-o, --out <file>', 'Output file path (traditional mode)')
    .option('--dry-run', 'Preview changes without writing files')
    .option('--opcode <file>', 'Apply opcode patch file (agent mode)')
    .option('--opcode-inline <patch>', 'Apply inline opcode patch string (agent mode)')
    .option('--explain', 'Show explain output without applying (agent mode)')
    .option('--tmc-dir <dir>', 'Path to .tmc alias registry directory (agent mode)', '.tmc')
    .action(async (
      source: string | undefined,
      patchFile: string | undefined,
      options: {
        out?: string;
        dryRun?: boolean;
        opcode?: string;
        opcodeInline?: string;
        explain?: boolean;
        tmcDir: string;
      }
    ) => {
      const isDryRun = !!options.dryRun;

      // ── Agent mode: --opcode or --opcode-inline ─────────────────────────
      if (options.opcode || options.opcodeInline) {
        let patchText: string;

        if (options.opcodeInline) {
          patchText = options.opcodeInline;
        } else {
          try {
            patchText = await fs.readFile(path.resolve(options.opcode!), 'utf-8');
          } catch (err: any) {
            printError(chalk.red(`[OPCODE_FILE_NOT_FOUND] - ${err.message || String(err)}`));
            printJson({ ok: false, dryRun: isDryRun, applied: 0, diagnostics: [{ code: 'OPCODE_FILE_NOT_FOUND', message: err.message || String(err), severity: 'error' }] });
            process.exitCode = 1;
            return;
          }
        }

        // Parse the opcode patch text
        const parseResult = parseOpcodePatch(patchText);

        if (parseResult.diagnostics.some(d => d.severity === 'error')) {
          for (const d of parseResult.diagnostics) {
            const loc = d.line ? ` line ${d.line}` : '';
            printError(chalk.red(`[${d.code}]${loc} - ${d.message}`));
          }
          printJson({ ok: false, dryRun: isDryRun, applied: 0, patches: [], diagnostics: parseResult.diagnostics });
          process.exitCode = 1;
          return;
        }

        if (parseResult.patches.length === 0) {
          printJson({ ok: true, dryRun: isDryRun, applied: 0, patches: [], diagnostics: [] });
          return;
        }

        // Resolve + plan
        const applyResult = await applyOpcodePatches({
          patches: parseResult.patches,
          tmcDir: path.resolve(options.tmcDir),
          dryRun: isDryRun || options.explain,
        });

        // --explain mode: show text, no writes
        if (options.explain) {
          if (!applyResult.ok) {
            for (const d of applyResult.diagnostics) {
              printError(chalk.red(`[${d.code}] - ${d.message}${d.input ? ` (${d.input})` : ''}`));
            }
            printJson({ ok: false, dryRun: true, applied: 0, patches: applyResult.plans.length, diagnostics: applyResult.diagnostics });
            process.exitCode = 1;
            return;
          }
          console.log(buildExplainText(applyResult.plans));
          return;
        }

        // Report errors
        if (!applyResult.ok) {
          for (const d of applyResult.diagnostics) {
            printError(chalk.red(`[${d.code}] - ${d.message}${d.input ? ` (${d.input})` : ''}`));
          }
          printJson({ ok: false, dryRun: isDryRun, applied: applyResult.applied, patches: applyResult.plans.length, diagnostics: applyResult.diagnostics });
          process.exitCode = 1;
          return;
        }

        printJson({
          ok: true,
          dryRun: isDryRun,
          applied: applyResult.applied,
          patches: applyResult.plans.length,
          plans: applyResult.plans.map(p => ({ target: p.patch.target, filePath: p.filePath, description: p.description, risk: p.risk })),
          diagnostics: applyResult.diagnostics,
        });
        return;
      }

      // ── Traditional mode: tmc patch <source> <patch> -o <out> ──────────
      if (!source || !patchFile) {
        printError(chalk.red('[MISSING_ARGUMENT] - Provide source and patch files, or use --opcode / --opcode-inline'));
        process.exitCode = 1;
        return;
      }

      if (!options.out) {
        printError(chalk.red('[MISSING_OPTION] - --out is required in traditional patch mode'));
        process.exitCode = 1;
        return;
      }

      // Validate output path using write planner
      const plan = validateWriteTarget({ path: options.out, role: 'generated-typescript' });
      if (!plan.ok) {
        for (const err of plan.diagnostics) {
          printError(chalk.red(`[${err.code}] - ${err.message}`));
        }
        printJson({ ok: false, dryRun: isDryRun, changedFiles: [], diagnostics: plan.diagnostics });
        process.exitCode = 1;
        return;
      }

      try {
        const sourceContent = await readFile(source);
        const patchContent = await readFile(patchFile);

        const programAST = parse(sourceContent);
        const patchAST = parsePatch(patchContent);
        const patchedAST = applyPatch(programAST, patchAST);

        const res = validate(patchedAST);
        const allDiagnostics = [...patchedAST.diagnostics, ...res.diagnostics];

        if (allDiagnostics.some(d => d.severity === 'error')) {
          for (const err of allDiagnostics) {
            const spanStr = err.span ? ` Line ${err.span.start.line}:${err.span.start.column}` : '';
            printError(chalk.red(`[${err.code}]${spanStr} - ${err.message}`));
          }
          printJson({ ok: false, dryRun: isDryRun, changedFiles: [], diagnostics: allDiagnostics });
          process.exitCode = 1;
          return;
        }

        const ir = buildIr(patchedAST);
        const irDiagnostics = [...allDiagnostics, ...ir.diagnostics];
        if (irDiagnostics.some(d => d.severity === 'error')) {
          for (const err of ir.diagnostics) {
            const spanStr = err.span ? ` Line ${err.span.start.line}:${err.span.start.column}` : '';
            printError(chalk.red(`[${err.code}]${spanStr} - ${err.message}`));
          }
          printJson({ ok: false, dryRun: isDryRun, changedFiles: [], diagnostics: irDiagnostics });
          process.exitCode = 1;
          return;
        }

        const output = await generate(ir);
        const txResult = await runTransaction(
          [{ path: options.out, content: output }],
          { dryRun: isDryRun }
        );

        if (!txResult.ok) {
          for (const err of txResult.diagnostics) {
            printError(chalk.red(`[${err.code}] - ${err.message}`));
          }
          printJson({ ok: false, dryRun: txResult.dryRun, changedFiles: txResult.changedFiles, diagnostics: txResult.diagnostics });
          process.exitCode = 1;
          return;
        }

        printJson({ ok: true, dryRun: txResult.dryRun, changedFiles: txResult.changedFiles, diagnostics: txResult.diagnostics });
      } catch (err: any) {
        printError(chalk.red(err.message || String(err)));
        printJson({ ok: false, dryRun: isDryRun, changedFiles: [], diagnostics: [{ code: 'CLI_ERROR', message: err.message || String(err), severity: 'error' }] });
        process.exitCode = 1;
      }
    });
}
