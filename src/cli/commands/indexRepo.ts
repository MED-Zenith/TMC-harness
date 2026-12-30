import type { Command } from 'commander';
import chalk from 'chalk';
import { promises as fs } from 'fs';
import * as path from 'path';
import { indexRepo } from '../../indexer/repoIndexer.js';
import {
  buildAgentRegistry,
  buildRepoIndexText,
} from '../../indexer/agentAliasBuilder.js';
import {
  loadAgentAliasRegistry,
  saveAgentAliasRegistry,
  saveAgentNodeRegistry,
  saveAgentRepoIndex,
  saveAgentRepoIndexText,
} from '../../indexer/agentAliasStorage.js';
import { printError, printJson } from '../io.js';
import { validateWriteTarget } from '../../planner/index.js';

export function registerIndexCommand(program: Command): void {
  program
    .command('index')
    .description('Index typescript repository and generate stable aliases')
    .argument('<repo>', 'Path to repository root')
    .option('--registry <path>', 'Custom path to registry JSON file')
    .option('--no-save', 'Do not save the registry JSON file')
    .option('--agent', 'Build agent-mode index: symbol/node alias registries under .tmc/')
    .action(async (repo: string, options: { registry?: string; save: boolean; agent?: boolean }) => {
      try {
        const repoPath = path.resolve(repo);

        try {
          const stats = await fs.stat(repoPath);
          if (!stats.isDirectory()) throw new Error('Path is not a directory');
        } catch {
          const diag = {
            code: 'INVALID_REPO_PATH',
            message: `Repository path does not exist or is not a directory: ${repo}`,
            severity: 'error' as const,
          };
          printError(chalk.red(`[${diag.code}] - ${diag.message}`));
          printJson({ ok: false, repo: repoPath, registryPath: '', saved: false, fileCount: 0, symbolCount: 0, diagnostics: [diag] });
          process.exitCode = 1;
          return;
        }

        // ── Agent mode ────────────────────────────────────────────────────
        if (options.agent) {
          const tmcDir = path.join(repoPath, '.tmc');
          const aliasesPath = path.join(tmcDir, 'aliases.json');

          const existingRegistry = await loadAgentAliasRegistry(aliasesPath);
          const result = await buildAgentRegistry({ rootDir: repoPath, existingRegistry });

          const shouldSave = options.save !== false;
          if (shouldSave) {
            await saveAgentAliasRegistry(tmcDir, result.registry);
            await saveAgentNodeRegistry(tmcDir, result.nodeRegistry);
            await saveAgentRepoIndex(tmcDir, result.repoIndex);
            const textContent = buildRepoIndexText(result.repoIndex);
            await saveAgentRepoIndexText(tmcDir, textContent);
          }

          const errors = result.diagnostics.filter(d => d.severity === 'error');
          const warnings = result.diagnostics.filter(d => d.severity === 'warning');

          for (const w of warnings) {
            printError(chalk.yellow(`[${w.code}] - ${w.message}`));
          }

          printJson({
            ok: errors.length === 0,
            repo: repoPath,
            tmcDir,
            saved: shouldSave,
            fileCount: result.repoIndex.summary.fileCount,
            symbolCount: result.repoIndex.summary.symbolCount,
            nodeCount: result.repoIndex.summary.nodeCount,
            warningCount: warnings.length,
            written: shouldSave ? [
              '.tmc/repo-index.tmc',
              '.tmc/repo-index.json',
              '.tmc/aliases.json',
              '.tmc/nodes.json',
            ] : [],
            diagnostics: result.diagnostics,
          });

          if (errors.length > 0) process.exitCode = 1;
          return;
        }

        // ── Standard mode (backward compatible) ───────────────────────────
        const registryPath = options.registry
          ? path.resolve(options.registry)
          : path.join(repoPath, '.tmc', 'aliases.json');

        const saveRegistry = options.save !== false;

        const plan = validateWriteTarget({ path: registryPath, role: 'alias-registry' });
        if (!plan.ok) {
          for (const err of plan.diagnostics) {
            printError(chalk.red(`[${err.code}] - ${err.message}`));
          }
          printJson({ ok: false, repo: repoPath, registryPath, saved: false, fileCount: 0, symbolCount: 0, diagnostics: plan.diagnostics });
          process.exitCode = 1;
          return;
        }

        const result = await indexRepo({ rootDir: repoPath, registryPath, save: saveRegistry });

        if (result.diagnostics.some(d => d.severity === 'error')) {
          for (const diag of result.diagnostics) {
            printError(chalk.red(`[${diag.code}] - ${diag.message}`));
          }
          printJson({ ok: false, repo: repoPath, registryPath, saved: false, fileCount: 0, symbolCount: 0, diagnostics: result.diagnostics });
          process.exitCode = 1;
          return;
        }

        printJson({
          ok: true,
          repo: repoPath,
          registryPath,
          saved: saveRegistry,
          fileCount: result.registry.files.length,
          symbolCount: result.registry.symbols.length,
          diagnostics: [],
        });
      } catch (err: any) {
        printError(chalk.red(err.message || String(err)));
        printJson({
          ok: false,
          repo,
          registryPath: '',
          saved: false,
          fileCount: 0,
          symbolCount: 0,
          diagnostics: [{ code: 'CLI_INDEX_ERROR', message: err.message || String(err), severity: 'error' }],
        });
        process.exitCode = 1;
      }
    });
}
