import type { LlmAdapter, LlmRequest, LlmResponse } from './types.js';
import { estimateTokens } from '../context/tokenEstimate.js';
import type { Diagnostic } from '../core/diagnostics.js';

export function createMockLlmAdapter(): LlmAdapter {
  return {
    async complete(request: LlmRequest): Promise<LlmResponse> {
      const diagnostics: Diagnostic[] = [];

      if (!request.prompt || request.prompt.trim().length === 0) {
        diagnostics.push({
          code: 'EMPTY_PROMPT',
          message: 'LLM prompt cannot be empty',
          severity: 'error',
        });
        return {
          model: request.preferredModel || 'cheap-fast',
          content: '',
          diagnostics,
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        };
      }

      const model = request.preferredModel || 'cheap-fast';
      const content = `Mock response content for model ${model} and task ${request.taskType}`;

      const inputTokens = estimateTokens(request.prompt);
      const outputTokens = estimateTokens(content);

      return {
        model,
        content,
        diagnostics,
        usage: {
          inputTokens,
          outputTokens,
          totalTokens: inputTokens + outputTokens,
        },
      };
    },
  };
}
