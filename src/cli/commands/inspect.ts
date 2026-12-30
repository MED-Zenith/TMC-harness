import type { Command } from 'commander';
import chalk from 'chalk';
import * as path from 'path';
import { promises as fs } from 'fs';
import { readFile, printJson, printError } from '../io.js';
import { parse } from '../../parser/index.js';
import { validate } from '../../validator/index.js';
import { buildIr } from '../../ir/index.js';
import type { AgentAliasRegistry, AgentNodeRegistry } from '../../indexer/agentAliasTypes.js';

export function registerInspectCommand(program: Command): void {
  program
    .command('inspect')
    .description('Inspect a TMC file, or display agent alias/node registries')
    .argument('[file]', 'TMC file to inspect (omit when using --aliases / --nodes / --repo-index)')
    .option('--aliases', 'Display agent alias registry from .tmc/aliases.json (human-readable)')
    .option('--nodes', 'Display agent node registry from .tmc/nodes.json (human-readable)')
    .option('--repo-index', 'Display repo-index.tmc text from .tmc/repo-index.tmc')
    .option('--tmc-dir <dir>', 'Path to .tmc directory (default: .tmc/)', '.tmc')
    .action(async (
      file: string | undefined,
      options: { aliases?: boolean; nodes?: boolean; repoIndex?: boolean; tmcDir: string }
    ) => {
      // ── --aliases mode ────────────────────────────────────────────────────
      if (options.aliases) {
        const aliasesPath = path.resolve(options.tmcDir, 'aliases.json');
        try {
          const raw = await fs.readFile(aliasesPath, 'utf-8');
          const registry: AgentAliasRegistry = JSON.parse(raw);

          const activeFiles = registry.files.filter(f => f.status === 'active');
          const activeSymbols = registry.symbols.filter(s => s.status === 'active');

          const lines: string[] = ['FILES:'];
          for (const f of activeFiles) lines.push(`${f.alias} = ${f.path}`);
          lines.push('', 'SYMBOLS:');
          for (const s of activeSymbols) lines.push(`${s.alias} = ${s.signature}`);
          console.log(lines.join('\n'));
        } catch (err: any) {
          printError(chalk.red(`[ALIASES_NOT_FOUND] - Could not read ${aliasesPath}: ${err.message || String(err)}`));
          process.exitCode = 1;
        }
        return;
      }

      // ── --nodes mode ──────────────────────────────────────────────────────
      if (options.nodes) {
        const nodesPath = path.resolve(options.tmcDir, 'nodes.json');
        try {
          const raw = await fs.readFile(nodesPath, 'utf-8');
          const nodeRegistry: AgentNodeRegistry = JSON.parse(raw);

          const activeNodes = nodeRegistry.nodes.filter(n => n.status === 'active');
          const lines: string[] = ['NODES:'];
          for (const n of activeNodes) lines.push(`${n.alias} = ${n.description}`);
          console.log(lines.join('\n'));
        } catch (err: any) {
          printError(chalk.red(`[NODES_NOT_FOUND] - Could not read ${nodesPath}: ${err.message || String(err)}`));
          process.exitCode = 1;
        }
        return;
      }

      // ── --repo-index mode ─────────────────────────────────────────────────
      if (options.repoIndex) {
        const indexPath = path.resolve(options.tmcDir, 'repo-index.tmc');
        try {
          const text = await fs.readFile(indexPath, 'utf-8');
          console.log(text);
        } catch (err: any) {
          printError(chalk.red(`[REPO_INDEX_NOT_FOUND] - Could not read ${indexPath}: ${err.message || String(err)}`));
          process.exitCode = 1;
        }
        return;
      }

      // ── Standard TMC file inspect ─────────────────────────────────────────
      if (!file) {
        printError(chalk.red('[MISSING_ARGUMENT] - Provide a TMC file or use --aliases / --nodes / --repo-index'));
        process.exitCode = 1;
        return;
      }

      try {
        const content = await readFile(file);
        const ast = parse(content);
        const validation = validate(ast);
        const ir = buildIr(ast);

        const errors = validation.diagnostics.filter(d => d.severity === 'error').length;
        const warnings = validation.diagnostics.filter(d => d.severity === 'warning').length;
        const infos = validation.diagnostics.filter(d => d.severity === 'info').length;

        printJson({
          astNodeCount: ast.nodes.length,
          irNodeCount: ir.program.nodes.length,
          diagnosticCount: validation.diagnostics.length,
          severityDistribution: { error: errors, warning: warnings, info: infos },
          names: ir.program.nodes.map(n => n.name),
          success: errors === 0,
        });
      } catch (err: any) {
        printError(chalk.red(err.message || String(err)));
        process.exitCode = 1;
      }
    });
}
