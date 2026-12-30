import type { Command } from 'commander';
import chalk from 'chalk';
import { printError } from '../io.js';
import { buildAgentContext } from '../../context/agentContextBuilder.js';
import type { AgentContextMode } from '../../context/agentContextTypes.js';

export function registerContextCommand(program: Command): void {
  program
    .command('context')
    .description('Build agent low-token context packet')
    .option('--mode <mode>', 'Context mode: patch, repair, explain, summary, benchmark', 'patch')
    .option('--task <task>', 'Task description text')
    .option('--target <target>', 'Target alias (e.g. A.F1 or A)')
    .option('--format <format>', 'Output format: text, json', 'text')
    .option('--max-input-tokens <n>', 'Maximum input tokens budget', (v) => parseInt(v, 10), 2500)
    .option('--max-output-tokens <n>', 'Maximum output tokens budget', (v) => parseInt(v, 10), 300)
    .option('--tmc-dir <dir>', 'Path to .tmc directory', '.tmc')
    .action(async (options: {
      mode: string;
      task?: string;
      target?: string;
      format: 'text' | 'json';
      maxInputTokens: number;
      maxOutputTokens: number;
      tmcDir: string;
    }) => {
      const mode = options.mode as AgentContextMode;

      const result = await buildAgentContext({
        mode,
        task: options.task,
        target: options.target,
        format: options.format,
        maxInputTokens: options.maxInputTokens,
        maxOutputTokens: options.maxOutputTokens,
        tmcDir: options.tmcDir,
      });

      if (!result.ok) {
        if (result.error?.code === 'MISSING_AGENT_INDEX') {
          printError(chalk.red(`[MISSING_AGENT_INDEX] - run \`tmc index --agent\` first`));
        } else if (result.error?.code === 'AMBIGUOUS_TARGET') {
          printError(chalk.red(`[AMBIGUOUS_TARGET] - ${result.error.message}`));
        } else {
          printError(chalk.red(`[CONTEXT_ERROR] - ${result.error?.message}`));
        }
        process.exitCode = 1;
        return;
      }

      console.log(result.content);
    });
}
