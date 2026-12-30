import type { Command } from 'commander';
import chalk from 'chalk';
import { readFile, printError, printJson } from '../io.js';
import { runBenchmark } from '../../metrics/benchmark.js';
import { renderBenchmarkMarkdown, renderBenchmarkJson } from '../../metrics/report.js';
import { runTransaction } from '../../tx/transaction.js';
import { validateWriteTarget } from '../../planner/index.js';
import { runAgentBenchmark } from '../../agents/agentRunner.js';
import { formatAgentBenchmarkText } from '../../agents/agentReport.js';

export function registerBenchmarkCommand(program: Command): void {
  program
    .command('benchmark')
    .description('Run token usage analyzer and benchmark metrics')
    .argument('[file]', 'Benchmark JSON file')
    .option('--agent', 'Run agent token savings benchmark')
    .option('--task <task>', 'Task description for the agent benchmark')
    .option('--provider <provider>', 'Provider to measure the agent benchmark with (defaults to the configured one)')
    .option('--format <format>', 'Output format: json or markdown (or md)', 'markdown')
    .option('-o, --out <file>', 'Output file path')
    .option('--dry-run', 'Skip writing to output file')
    .action(async (file: string | undefined, options: {
      agent?: boolean;
      task?: string;
      provider?: string;
      format: string;
      out?: string;
      dryRun?: boolean;
    }) => {
      const isDryRun = !!options.dryRun;
      const format = options.format.toLowerCase();

      if (format !== 'json' && format !== 'markdown' && format !== 'md') {
        const diag = {
          code: 'INVALID_FORMAT',
          message: `Unsupported output format: ${options.format}. Must be 'json' or 'markdown'.`,
          severity: 'error' as const,
        };
        printError(chalk.red(`[${diag.code}] - ${diag.message}`));
        process.exitCode = 1;
        return;
      }

      // Handle agent benchmark option
      if (options.agent) {
        try {
          const runBenchmarkOpts: { task?: string; rootDir?: string; tmcDir?: string; provider?: string } = {
            rootDir: process.cwd(),
            tmcDir: '.tmc'
          };
          if (options.task !== undefined) {
            runBenchmarkOpts.task = options.task;
          }
          if (options.provider !== undefined) {
            runBenchmarkOpts.provider = options.provider;
          }
          const result = await runAgentBenchmark(runBenchmarkOpts);

          const rendered = format === 'json'
            ? JSON.stringify(result, null, 2)
            : formatAgentBenchmarkText(result);

          if (options.out) {
            const txResult = await runTransaction(
              [{ path: options.out, content: rendered }],
              { dryRun: isDryRun }
            );

            if (!txResult.ok) {
              for (const diag of txResult.diagnostics) {
                printError(chalk.red(`[${diag.code}] - ${diag.message}`));
              }
              process.exitCode = 1;
              return;
            }
          } else {
            console.log(rendered);
          }
          return;
        } catch (err: any) {
          if (err.message.includes('MISSING_AGENT_INDEX')) {
            printError(chalk.red(`[MISSING_AGENT_INDEX] - run \`tmc index --agent\` first`));
          } else {
            printError(chalk.red(err.message || String(err)));
          }
          process.exitCode = 1;
          return;
        }
      }

      // Traditional benchmark file logic
      if (!file) {
        printError(chalk.red('[MISSING_ARGUMENT] - benchmark JSON file is required unless --agent is specified'));
        process.exitCode = 1;
        return;
      }

      if (options.out) {
        const plan = validateWriteTarget({
          path: options.out,
          role: 'benchmark-report',
        });
        
        let formatMismatch = false;
        if (plan.ok) {
          if (format === 'json' && plan.fileKind !== 'json') {
            formatMismatch = true;
          }
          if ((format === 'markdown' || format === 'md') && plan.fileKind !== 'markdown' && plan.fileKind !== 'text') {
            formatMismatch = true;
          }
        }

        if (!plan.ok || formatMismatch) {
          const diagnostics = [...plan.diagnostics];
          if (formatMismatch) {
            diagnostics.push({
              code: 'BENCHMARK_FORMAT_MISMATCH',
              message: `Benchmark format '${options.format}' mismatch with output file extension: ${options.out}`,
              severity: 'error',
            });
          }
          for (const err of diagnostics) {
            printError(chalk.red(`[${err.code}] - ${err.message}`));
          }
          printJson({
            ok: false,
            dryRun: isDryRun,
            changedFiles: [],
            format,
            diagnostics,
          });
          process.exitCode = 1;
          return;
        }
      }

      try {
        let content: string;
        try {
          content = await readFile(file);
        } catch {
          const diag = {
            code: 'FILE_NOT_FOUND',
            message: `Benchmark file not found: ${file}`,
            severity: 'error' as const,
          };
          printError(chalk.red(`[${diag.code}] - ${diag.message}`));
          process.exitCode = 1;
          return;
        }

        let parsed: any;
        try {
          parsed = JSON.parse(content);
        } catch (err: any) {
          const diag = {
            code: 'INVALID_JSON',
            message: `Failed to parse benchmark JSON: ${err.message || String(err)}`,
            severity: 'error' as const,
          };
          printError(chalk.red(`[${diag.code}] - ${diag.message}`));
          process.exitCode = 1;
          return;
        }

        if (!parsed || !Array.isArray(parsed.cases)) {
          const diag = {
            code: 'INVALID_BENCHMARK_STRUCTURE',
            message: "Benchmark file must contain a 'cases' array",
            severity: 'error' as const,
          };
          printError(chalk.red(`[${diag.code}] - ${diag.message}`));
          process.exitCode = 1;
          return;
        }

        const benchmarkResult = runBenchmark(parsed.cases);

        if (benchmarkResult.diagnostics.some(d => d.severity === 'error')) {
          for (const diag of benchmarkResult.diagnostics) {
            printError(chalk.red(`[${diag.code}] - ${diag.message}`));
          }
          process.exitCode = 1;
          return;
        }

        const renderedContent = format === 'json'
          ? renderBenchmarkJson(benchmarkResult)
          : renderBenchmarkMarkdown(benchmarkResult);

        if (options.out) {
          const txResult = await runTransaction(
            [{ path: options.out, content: renderedContent }],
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
              format,
              diagnostics: txResult.diagnostics,
            });
            process.exitCode = 1;
            return;
          }

          printJson({
            ok: true,
            dryRun: txResult.dryRun,
            changedFiles: txResult.changedFiles,
            format,
            diagnostics: [],
          });
        } else {
          console.log(renderedContent);
        }
      } catch (err: any) {
        printError(chalk.red(err.message || String(err)));
        process.exitCode = 1;
      }
    });
}
