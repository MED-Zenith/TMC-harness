import type { Command } from 'commander';
import chalk from 'chalk';
import { readFile, printError, printJson } from '../io.js';
import { parseMacro } from '../../macros/macroParser.js';
import { createMacroRegistry, getMacro, registerBuiltinMacros } from '../../macros/index.js';
import { validate } from '../../validator/index.js';
import { buildIr } from '../../ir/index.js';
import { generate } from '../../generator/index.js';
import { runTransaction } from '../../tx/transaction.js';
import { validateWriteTarget } from '../../planner/index.js';

export function registerMacroCommand(program: Command): void {
  program
    .command('macro')
    .description('Process a macro TMC file and generate TS output')
    .argument('<file>', 'Macro file path')
    .requiredOption('-o, --out <file>', 'Output file path (.ts or .tsx)')
    .option('--dry-run', 'Skip writing to files')
    .action(async (file: string, options: { out: string; dryRun?: boolean }) => {
      const isDryRun = !!options.dryRun;

      // Validate output extension using write planner
      const plan = validateWriteTarget({
        path: options.out,
        role: 'macro-output',
      });

      if (!plan.ok) {
        for (const err of plan.diagnostics) {
          printError(chalk.red(`[${err.code}] - ${err.message}`));
        }
        printJson({
          ok: false,
          dryRun: isDryRun,
          changedFiles: [],
          diagnostics: plan.diagnostics,
        });
        process.exitCode = 1;
        return;
      }

      try {
        let content: string;
        try {
          content = await readFile(file);
        } catch {
          const diag = {
            code: 'FILE_NOT_FOUND',
            message: `Macro file not found: ${file}`,
            severity: 'error' as const,
          };
          printError(chalk.red(`[${diag.code}] - ${diag.message}`));
          process.exitCode = 1;
          return;
        }

        const parseResult = parseMacro(content);
        if (parseResult.diagnostics.some(d => d.severity === 'error')) {
          for (const diag of parseResult.diagnostics) {
            printError(chalk.red(`[${diag.code}] - ${diag.message}`));
          }
          printJson({
            ok: false,
            dryRun: isDryRun,
            changedFiles: [],
            diagnostics: parseResult.diagnostics,
          });
          process.exitCode = 1;
          return;
        }

        if (!parseResult.macroInput) {
          const diag = {
            code: 'NO_MACRO_INPUT',
            message: 'No valid macro input parsed',
            severity: 'error' as const,
          };
          printError(chalk.red(`[${diag.code}] - ${diag.message}`));
          process.exitCode = 1;
          return;
        }

        const registry = registerBuiltinMacros(createMacroRegistry());
        const macroDef = getMacro(registry, parseResult.macroInput.macroName);

        if (!macroDef) {
          const diag = {
            code: 'UNKNOWN_MACRO',
            message: `Unknown macro: ${parseResult.macroInput.macroName}`,
            severity: 'error' as const,
          };
          printError(chalk.red(`[${diag.code}] - ${diag.message}`));
          printJson({
            ok: false,
            dryRun: isDryRun,
            changedFiles: [],
            diagnostics: [diag],
          });
          process.exitCode = 1;
          return;
        }

        const expansion = macroDef.expand(parseResult.macroInput);
        const allDiagnostics = [...parseResult.diagnostics, ...expansion.diagnostics];

        if (allDiagnostics.some(d => d.severity === 'error')) {
          for (const diag of allDiagnostics) {
            printError(chalk.red(`[${diag.code}] - ${diag.message}`));
          }
          printJson({
            ok: false,
            dryRun: isDryRun,
            changedFiles: [],
            diagnostics: allDiagnostics,
          });
          process.exitCode = 1;
          return;
        }

        if (!expansion.program) {
          const diag = {
            code: 'MACRO_EXPANSION_FAILED',
            message: 'Macro expansion yielded no program AST',
            severity: 'error' as const,
          };
          printError(chalk.red(`[${diag.code}] - ${diag.message}`));
          process.exitCode = 1;
          return;
        }

        const valResult = validate(expansion.program);
        const valDiagnostics = [...allDiagnostics, ...valResult.diagnostics];

        if (valDiagnostics.some(d => d.severity === 'error')) {
          for (const diag of valDiagnostics) {
            printError(chalk.red(`[${diag.code}] - ${diag.message}`));
          }
          printJson({
            ok: false,
            dryRun: isDryRun,
            changedFiles: [],
            diagnostics: valDiagnostics,
          });
          process.exitCode = 1;
          return;
        }

        const irResult = buildIr(expansion.program);
        const irDiagnostics = [...valDiagnostics, ...irResult.diagnostics];

        if (irDiagnostics.some(d => d.severity === 'error')) {
          for (const diag of irDiagnostics) {
            printError(chalk.red(`[${diag.code}] - ${diag.message}`));
          }
          printJson({
            ok: false,
            dryRun: isDryRun,
            changedFiles: [],
            diagnostics: irDiagnostics,
          });
          process.exitCode = 1;
          return;
        }

        const output = await generate(irResult);

        const txResult = await runTransaction(
          [{ path: options.out, content: output }],
          { dryRun: isDryRun }
        );

        if (!txResult.ok) {
          for (const diag of txResult.diagnostics) {
            printError(chalk.red(`[${diag.code}] - ${diag.message}`));
          }
          printJson({
            ok: false,
            dryRun: txResult.dryRun,
            changedFiles: txResult.changedFiles,
            diagnostics: txResult.diagnostics,
          });
          process.exitCode = 1;
          return;
        }

        printJson({
          ok: true,
          dryRun: txResult.dryRun,
          changedFiles: txResult.changedFiles,
          diagnostics: [],
        });
      } catch (err: any) {
        printError(chalk.red(err.message || String(err)));
        process.exitCode = 1;
      }
    });
}
