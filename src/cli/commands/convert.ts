import type { Command } from 'commander';
import chalk from 'chalk';
import { promises as fs } from 'fs';
import * as path from 'path';
import { readFile, printError, printJson } from '../io.js';
import { convertSourceToTmc, convertPolyglotRepoToTmc, detectLanguage } from '../../converter/index.js';
import {
  convertToCompactDsl,
  detectCompactLanguage,
  toCompactFilePatch,
  type CompactLanguage,
} from '../../converter/compactConverter.js';
import { parse } from '../../parser/index.js';
import { validate } from '../../validator/index.js';
import { runTransaction } from '../../tx/transaction.js';
import { validateWriteTarget } from '../../planner/index.js';

const ALLOWED_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
  '.py',
  '.go'
]);

export function registerConvertCommand(program: Command): void {
  program
    .command('convert')
    .description('Convert existing TypeScript/TSX code, JavaScript, Python, or Go to TMC DSL')
    .argument('<input>', 'Path to source file or repository directory')
    .option('-o, --out <file>', 'Output TMC DSL file path')
    .option('--dry-run', 'Skip writing to files')
    .option('--compact', 'Emit compact opcode DSL (A=name / A1 / A1.2=p:type / ...) instead of classic TMC')
    .option('--patch', 'With --compact, wrap the DSL in a +FILE patch with an inline dsl="..." attribute')
    .option('--lang <language>', 'Override source language for --compact (typescript, javascript, python)')
    .action(async (input: string, options: { out?: string; dryRun?: boolean; compact?: boolean; patch?: boolean; lang?: string }) => {
      const isDryRun = !!options.dryRun;
      const compactMode = !!options.compact || !!options.patch;
      const inputPath = path.resolve(input);

      try {
        const stats = await fs.stat(inputPath);
        const isDirectory = stats.isDirectory();

        if (options.out) {
          const plan = validateWriteTarget({
            path: options.out,
            role: 'tmc-source',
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
        }

        if (isDirectory && compactMode) {
          const diag = {
            code: 'COMPACT_DIRECTORY_UNSUPPORTED',
            message: '--compact works on a single source file; a directory has no single +FILE target',
            severity: 'error' as const,
          };
          printError(chalk.red(`[${diag.code}] - ${diag.message}`));
          printJson({ ok: false, dryRun: isDryRun, changedFiles: [], diagnostics: [diag] });
          process.exitCode = 1;
          return;
        }

        if (isDirectory) {
          const repoResult = await convertPolyglotRepoToTmc({ rootDir: inputPath });
          const allErrors = [
            ...repoResult.diagnostics,
            ...repoResult.files.flatMap((f: any) => f.diagnostics)
          ].filter((d: any) => d.severity === 'error');

          if (allErrors.length > 0) {
            for (const err of allErrors) {
              printError(chalk.red(`[${err.code}] - ${err.message}`));
            }
            printJson({
              ok: false,
              dryRun: isDryRun,
              changedFiles: [],
              diagnostics: allErrors,
            });
            process.exitCode = 1;
            return;
          }

          const combinedTmc = repoResult.tmc;
          if (!combinedTmc || combinedTmc.trim().length === 0) {
            const diag = {
              code: 'NO_SUPPORTED_DECLARATIONS',
              message: 'No supported declarations were found in the entire repository',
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

          // Parse and validate generated TMC program
          const ast = parse(combinedTmc);
          const valRes = validate(ast);
          const parseErrors = [...ast.diagnostics, ...valRes.diagnostics].filter((d: any) => d.severity === 'error');

          if (parseErrors.length > 0) {
            for (const err of parseErrors) {
              printError(chalk.red(`[GENERATED_TMC_ERROR] - ${err.message}`));
            }
            printJson({
              ok: false,
              dryRun: isDryRun,
              changedFiles: [],
              diagnostics: parseErrors,
            });
            process.exitCode = 1;
            return;
          }

          const totalDeclarations = repoResult.files.reduce((sum: number, f: any) => sum + f.declarationCount, 0);

          if (options.out) {
            const txResult = await runTransaction(
              [{ path: options.out, content: combinedTmc }],
              { dryRun: isDryRun }
            );

            if (!txResult.ok) {
              for (const err of txResult.diagnostics) {
                printError(chalk.red(`[${err.code}] - ${err.message}`));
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
              declarationCount: totalDeclarations,
              diagnostics: [],
            });
          } else {
            console.log(combinedTmc);
          }

        } else {
          // File input
          const ext = path.extname(inputPath).toLowerCase();
          if (!ALLOWED_EXTENSIONS.has(ext)) {
            const diag = {
              code: 'INVALID_INPUT_EXTENSION',
              message: `Input file must be a supported source file (.ts, .tsx, .js, .jsx, .py, .go): ${input}`,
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

          const sourceText = await readFile(inputPath);

          if (compactMode) {
            const override = options.lang?.toLowerCase();
            if (override && !['typescript', 'javascript', 'python'].includes(override)) {
              const diag = {
                code: 'UNSUPPORTED_COMPACT_LANGUAGE',
                message: `--compact supports typescript, javascript and python (got '${override}')`,
                severity: 'error' as const,
              };
              printError(chalk.red(`[${diag.code}] - ${diag.message}`));
              printJson({ ok: false, dryRun: isDryRun, changedFiles: [], diagnostics: [diag] });
              process.exitCode = 1;
              return;
            }
            const lang = (override as CompactLanguage | undefined) ?? detectCompactLanguage(inputPath);
            if (!lang) {
              const diag = {
                code: 'UNSUPPORTED_COMPACT_LANGUAGE',
                message: `No compact converter for input file extension: ${input}`,
                severity: 'error' as const,
              };
              printError(chalk.red(`[${diag.code}] - ${diag.message}`));
              printJson({ ok: false, dryRun: isDryRun, changedFiles: [], diagnostics: [diag] });
              process.exitCode = 1;
              return;
            }
            const compactResult = convertToCompactDsl({ sourceText, language: lang, filePath: input });
            if (compactResult.rejections.length > 0 || compactResult.functions.length === 0) {
              for (const err of compactResult.diagnostics) {
                printError(chalk.red(`[${err.code}] - ${err.message}`));
              }
              printJson({
                ok: false,
                dryRun: isDryRun,
                changedFiles: [],
                diagnostics: compactResult.diagnostics,
              });
              process.exitCode = 1;
              return;
            }
            const output = options.patch
              ? toCompactFilePatch({ path: path.basename(inputPath), lang, dsl: compactResult.dsl, form: 'inline' })
              : compactResult.dsl;
            if (options.out) {
              const txResult = await runTransaction([{ path: options.out, content: output }], { dryRun: isDryRun });
              if (!txResult.ok) {
                for (const err of txResult.diagnostics) {
                  printError(chalk.red(`[${err.code}] - ${err.message}`));
                }
                printJson({ ok: false, dryRun: txResult.dryRun, changedFiles: txResult.changedFiles, diagnostics: txResult.diagnostics });
                process.exitCode = 1;
                return;
              }
              printJson({
                ok: true,
                dryRun: txResult.dryRun,
                changedFiles: txResult.changedFiles,
                declarationCount: compactResult.functions.length,
                diagnostics: [],
              });
            } else {
              console.log(output);
            }
            return;
          }

          const convertResult = convertSourceToTmc({
            filePath: input,
            sourceText,
            language: detectLanguage(inputPath),
          });

          const errors = convertResult.diagnostics.filter((d: any) => d.severity === 'error');
          if (errors.length > 0) {
            for (const err of errors) {
              printError(chalk.red(`[${err.code}] - ${err.message}`));
            }
            printJson({
              ok: false,
              dryRun: isDryRun,
              changedFiles: [],
              diagnostics: errors,
            });
            process.exitCode = 1;
            return;
          }

          // Parse and validate generated TMC program
          const ast = parse(convertResult.tmc);
          const valRes = validate(ast);
          const parseErrors = [...ast.diagnostics, ...valRes.diagnostics].filter((d: any) => d.severity === 'error');

          if (parseErrors.length > 0) {
            for (const err of parseErrors) {
              printError(chalk.red(`[GENERATED_TMC_ERROR] - ${err.message}`));
            }
            printJson({
              ok: false,
              dryRun: isDryRun,
              changedFiles: [],
              diagnostics: parseErrors,
            });
            process.exitCode = 1;
            return;
          }

          if (options.out) {
            const txResult = await runTransaction(
              [{ path: options.out, content: convertResult.tmc }],
              { dryRun: isDryRun }
            );

            if (!txResult.ok) {
              for (const err of txResult.diagnostics) {
                printError(chalk.red(`[${err.code}] - ${err.message}`));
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
              declarationCount: convertResult.declarations.length,
              diagnostics: [],
            });
          } else {
            console.log(convertResult.tmc);
          }
        }
      } catch (err: any) {
        printError(chalk.red(err.message || String(err)));
        process.exitCode = 1;
      }
    });
}
