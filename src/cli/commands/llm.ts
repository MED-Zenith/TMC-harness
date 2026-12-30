import type { Command } from 'commander';
import chalk from 'chalk';
import { printError, printJson } from '../io.js';
import { createMockLlmAdapter, createOpenRouterAdapter } from '../../llm/index.js';
import type { LlmRequest, LlmTaskType, RiskLevel } from '../../llm/types.js';

export function registerLlmCommand(program: Command): void {
  program
    .command('llm')
    .description('Run prompt completion via mock or OpenRouter adapter')
    .argument('<prompt>', 'Prompt content')
    .option('--provider <provider>', 'LLM provider: mock or openrouter', 'mock')
    .option('--model <modelId>', 'OpenRouter model ID')
    .option('--task <task>', 'Task type: generate, revise, validate, repair, explain, summarize', 'generate')
    .option('--risk <risk>', 'Risk level: low, medium, high', 'low')
    .option('--json', 'Output full result as JSON')
    .action(async (prompt: string, options: { provider: string; model?: string; task: string; risk: string; json?: boolean }) => {
      const provider = options.provider.toLowerCase();
      const task = options.task as LlmTaskType;
      const risk = options.risk as RiskLevel;
      const isJson = !!options.json;

      if (provider !== 'mock' && provider !== 'openrouter') {
        const err = {
          code: 'INVALID_PROVIDER',
          message: `Unsupported LLM provider: ${options.provider}. Must be 'mock' or 'openrouter'.`,
          severity: 'error' as const,
        };
        printError(chalk.red(`[${err.code}] - ${err.message}`));
        if (isJson) {
          printJson({ ok: false, diagnostics: [err] });
        }
        process.exitCode = 1;
        return;
      }

      const adapter = provider === 'mock' 
        ? createMockLlmAdapter()
        : createOpenRouterAdapter({ model: options.model });

      const request: LlmRequest = {
        taskType: task,
        prompt,
        riskLevel: risk,
      };

      if (options.model && provider === 'openrouter') {
        request.metadata = { openRouterModel: options.model };
      }

      try {
        const response = await adapter.complete(request);

        const errors = response.diagnostics.filter(d => d.severity === 'error');
        if (errors.length > 0) {
          for (const err of response.diagnostics) {
            printError(chalk.red(`[${err.code}] - ${err.message}`));
          }
          if (isJson) {
            printJson({
              ok: false,
              model: response.model,
              diagnostics: response.diagnostics,
            });
          }
          process.exitCode = 1;
          return;
        }

        if (isJson) {
          printJson({
            ok: true,
            model: response.model,
            content: response.content,
            usage: response.usage,
            diagnostics: response.diagnostics,
          });
        } else {
          console.log(response.content);
        }
      } catch (err: any) {
        const msg = err.message || String(err);
        printError(chalk.red(`[CLI_LLM_ERROR] - ${msg}`));
        if (isJson) {
          printJson({
            ok: false,
            diagnostics: [{ code: 'CLI_LLM_ERROR', message: msg, severity: 'error' }],
          });
        }
        process.exitCode = 1;
      }
    });
}
