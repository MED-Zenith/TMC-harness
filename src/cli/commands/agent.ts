import type { Command } from 'commander';
import chalk from 'chalk';
import * as path from 'path';
import { printError, printJson } from '../io.js';
import { generateInstructions } from '../../agents/instructionGenerator.js';
import { saveAgentConfig, getDefaultAgentConfig } from '../../agents/agentAdapter.js';
import { runAgent, runAgentDoctor, runAgentReplay } from '../../agents/agentRunner.js';
import { formatAgentRunText, formatDoctorReportText } from '../../agents/agentReport.js';

export function registerAgentCommand(program: Command): void {
  const agentCmd = program
    .command('agent')
    .description('Manage agent protocols and templates');

  agentCmd
    .command('init')
    .description('Initialize agent instructions and config in root directory')
    .action(async () => {
      try {
        await generateInstructions({ target: 'generic' });
        // Also save default agent config
        const defaultConfig = getDefaultAgentConfig();
        await saveAgentConfig(process.cwd(), defaultConfig);
        console.log(chalk.green('Agent instructions and config initialized successfully: AGENTS.md, .tmc/agent-protocol.md, and .tmc/agent-config.json created.'));
      } catch (err: any) {
        printError(chalk.red(`[AGENT_INIT_ERROR] - ${err.message || String(err)}`));
        process.exitCode = 1;
      }
    });

  agentCmd
    .command('instructions')
    .description('Generate agent instructions template')
    .option('--target <target>', 'Target agent variant: generic, claude, codex, antigravity', 'generic')
    .action(async (options: { target: string }) => {
      const target = options.target as 'generic' | 'claude' | 'codex' | 'antigravity';
      if (!['generic', 'claude', 'codex', 'antigravity'].includes(target)) {
        printError(chalk.red(`[INVALID_TARGET] - Unsupported target: ${target}`));
        process.exitCode = 1;
        return;
      }

      try {
        await generateInstructions({ target });
        console.log(chalk.green(`Agent instructions for ${target} generated successfully: AGENTS.md and .tmc/agent-protocol.md updated.`));
      } catch (err: any) {
        printError(chalk.red(`[AGENT_INSTRUCTION_ERROR] - ${err.message || String(err)}`));
        process.exitCode = 1;
      }
    });

  agentCmd
    .command('doctor')
    .description('Check the health of agent setup and available providers')
    .option('--format <format>', 'Output format: text, json', 'text')
    .option('--tmc-dir <dir>', 'Path to .tmc directory', '.tmc')
    .action(async (options: { format: 'text' | 'json'; tmcDir: string }) => {
      try {
        const rootDir = process.cwd();
        const tmcDir = path.resolve(options.tmcDir);
        const result = await runAgentDoctor(tmcDir, rootDir);

        if (options.format === 'json') {
          printJson(result);
        } else {
          console.log(formatDoctorReportText(result));
        }

        if (result.status === 'failed') {
          process.exitCode = 1;
        }
      } catch (err: any) {
        printError(chalk.red(`[AGENT_DOCTOR_ERROR] - ${err.message || String(err)}`));
        process.exitCode = 1;
      }
    });

  agentCmd
    .command('run')
    .description('Run an agent to automatically generate and apply an opcode patch')
    .requiredOption('--task <task>', 'Task description for the agent')
    .option('--provider <provider>', 'Provider to use (mock, shell, claude-code, codex, etc.)')
    .option('--target <target>', 'Target symbol/alias to focus on')
    .option('--dry-run', 'Preview changes without applying (default)', true)
    .option('--apply', 'Apply changes to source files (requires confirmation unless --yes is passed)', false)
    .option('--yes', 'Skip confirmation when applying', false)
    .option('--format <format>', 'Output format: text, json', 'text')
    .option('--tmc-dir <dir>', 'Path to .tmc directory', '.tmc')
    .option('--log', 'Log run artifacts to directory (default: true)', true)
    .option('--no-log', 'Do not log run artifacts')
    .option('--log-dir <dir>', 'Directory to save run logs')
    .action(async (options: {
      task: string;
      provider?: string;
      target?: string;
      dryRun?: boolean;
      apply?: boolean;
      yes?: boolean;
      format: 'text' | 'json';
      tmcDir: string;
      log?: boolean;
      logDir?: string;
    }) => {
      try {
        const rootDir = process.cwd();
        const result = await runAgent({
          provider: options.provider,
          task: options.task,
          target: options.target,
          dryRun: options.dryRun,
          apply: options.apply,
          yes: options.yes,
          format: options.format,
          tmcDir: options.tmcDir,
          rootDir,
          log: options.log,
          logDir: options.logDir
        });

        if (options.format === 'json') {
          printJson(result);
        } else {
          console.log(formatAgentRunText(result));
        }

        if (result.status === 'failed' || result.status === 'unavailable') {
          process.exitCode = 1;
        }
      } catch (err: any) {
        if (err.message.includes('MISSING_AGENT_INDEX')) {
          printError(chalk.red(`[MISSING_AGENT_INDEX] - run \`tmc index --agent\` first`));
        } else {
          printError(chalk.red(`[AGENT_RUN_ERROR] - ${err.message || String(err)}`));
        }
        process.exitCode = 1;
      }
    });

  agentCmd
    .command('replay <runDir>')
    .description('Replay a previously logged agent run output')
    .option('--dry-run', 'Preview changes without applying (default)', true)
    .option('--apply', 'Apply changes to source files', false)
    .option('--yes', 'Skip confirmation when applying', false)
    .option('--format <format>', 'Output format: text, json', 'text')
    .option('--tmc-dir <dir>', 'Path to .tmc directory', '.tmc')
    .action(async (runDir: string, options: {
      dryRun?: boolean;
      apply?: boolean;
      yes?: boolean;
      format: 'text' | 'json';
      tmcDir: string;
    }) => {
      try {
        const rootDir = process.cwd();
        const result = await runAgentReplay({
          runDir,
          dryRun: options.dryRun,
          apply: options.apply,
          yes: options.yes,
          tmcDir: options.tmcDir,
          rootDir
        });

        if (options.format === 'json') {
          printJson(result);
        } else {
          console.log(formatAgentRunText(result));
        }

        if (result.status === 'failed') {
          process.exitCode = 1;
        }
      } catch (err: any) {
        printError(chalk.red(`[AGENT_REPLAY_ERROR] - ${err.message || String(err)}`));
        process.exitCode = 1;
      }
    });
}
