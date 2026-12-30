import type { Command } from 'commander';
import chalk from 'chalk';
import { promises as fs } from 'fs';
import * as path from 'path';
import { printError, printJson } from '../io.js';
import {
  runRepairLoop,
  compressTestError,
  formatRepairContextText,
  formatRepairContextJson,
  formatRepairReportText,
} from '../../repair/index.js';
import { resolveTarget } from '../../context/targetResolver.js';
import type { AgentRepoIndex } from '../../indexer/agentAliasTypes.js';

export function registerRepairCommand(program: Command): void {
  // ── tmc repair ──────────────────────────────────────────────────────────
  program
    .command('repair')
    .description('Run auto repair loop for failing tests / lint commands')
    .requiredOption('--test <command>', 'Test/lint command to run')
    .option('--provider <provider>', 'Agent provider: mock, shell, openrouter, claude-code, codex, antigravity', 'mock')
    .option('--max-attempts <attempts>', 'Maximum repair attempts', (v) => parseInt(v, 10), 3)
    .option('--dry-run', 'Run verification dry-run without writing patches to files')
    .option('--format <format>', 'Output format: text, json', 'text')
    .option('--tmc-dir <dir>', 'Path to .tmc directory', '.tmc')
    .option('--target <target>', 'Target alias or function name for repair loop')
    .action(async (options: {
      test: string;
      provider: string;
      maxAttempts: number;
      dryRun?: boolean;
      format: 'text' | 'json';
      tmcDir: string;
      target?: string;
    }) => {
      const provider = options.provider as any;
      const isDryRun = !!options.dryRun;

      const result = await runRepairLoop({
        testCommand: options.test,
        provider,
        maxAttempts: options.maxAttempts,
        dryRun: isDryRun,
        tmcDir: options.tmcDir,
        target: options.target,
      });

      if (!result.ok && result.error) {
        if (result.error.code === 'PROVIDER_UNAVAILABLE') {
          printError(chalk.red(`[PROVIDER_UNAVAILABLE]\nprovider: ${options.provider}\nreason: adapter not implemented yet\nhint: ${result.error.hint}`));
        } else if (result.error.code === 'MISSING_AGENT_INDEX') {
          printError(chalk.red(`[MISSING_AGENT_INDEX] - run \`tmc index --agent\` first`));
        } else if (result.error.code === 'AMBIGUOUS_TARGET') {
          printError(chalk.red(`[${result.error.code}] - ${result.error.message}`));
        } else {
          printError(chalk.red(`[REPAIR_ERROR] - ${result.error.message}`));
        }
        process.exitCode = 1;
        return;
      }

      if (options.format === 'json') {
        printJson(result.report);
      } else {
        console.log(formatRepairReportText(result.report));
      }

      if (result.report.status === 'failed') {
        process.exitCode = 1;
      }
    });

  // ── tmc repair-context ──────────────────────────────────────────────────
  program
    .command('repair-context')
    .description('Extract repair context from failing log file')
    .requiredOption('--from-log <file>', 'Path to log file containing test/lint outputs')
    .option('--format <format>', 'Output format: text, json', 'text')
    .option('--tmc-dir <dir>', 'Path to .tmc directory', '.tmc')
    .option('--target <target>', 'Target alias or function name for context extraction')
    .action(async (options: {
      fromLog: string;
      format: 'text' | 'json';
      tmcDir: string;
      target?: string;
    }) => {
      const logPath = path.resolve(options.fromLog);
      let logContent: string;
      try {
        logContent = await fs.readFile(logPath, 'utf-8');
      } catch (err: any) {
        printError(chalk.red(`[LOG_FILE_NOT_FOUND] - ${err.message || String(err)}`));
        process.exitCode = 1;
        return;
      }

      const tmcDir = path.resolve(options.tmcDir);
      const repoIndexPath = path.join(tmcDir, 'repo-index.json');
      let repoIndex: AgentRepoIndex | null = null;
      try {
        const raw = await fs.readFile(repoIndexPath, 'utf-8');
        repoIndex = JSON.parse(raw) as AgentRepoIndex;
      } catch {
        printError(chalk.red('[MISSING_AGENT_INDEX] - run `tmc index --agent` first'));
        process.exitCode = 1;
        return;
      }

      const compressed = compressTestError(logContent, repoIndex);

      if (options.target) {
        const resolved = resolveTarget(repoIndex, { target: options.target });
        if (resolved.error) {
          printError(chalk.red(`[${resolved.error.code}] - ${resolved.error.message}`));
          process.exitCode = 1;
          return;
        }
        if (resolved.target) {
          compressed.likelyTargetAlias = resolved.target.alias;
          // Synchronize related aliases for resolved target
          const related = new Set<string>(compressed.relatedAliases);
          const activeNodes = repoIndex.nodes.filter(n => n.status === 'active');
          const activeSymbols = repoIndex.symbols.filter(s => s.status === 'active');
          const targetSym = activeSymbols.find(s => s.alias === resolved.target!.alias);
          if (targetSym) {
            for (const n of activeNodes) {
              if (n.parentAlias === targetSym.alias) {
                related.add(n.alias);
              }
            }
          }
          compressed.relatedAliases = Array.from(related);
        }
      }

      if (options.format === 'json') {
        console.log(formatRepairContextJson(compressed, repoIndex));
      } else {
        console.log(formatRepairContextText(compressed, repoIndex));
      }
    });
}
