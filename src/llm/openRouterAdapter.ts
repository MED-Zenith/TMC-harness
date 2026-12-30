import type { LlmAdapter, LlmRequest, LlmResponse } from './types.js';
import { estimateTokens } from '../context/tokenEstimate.js';
import type { Diagnostic } from '../core/diagnostics.js';

export interface OpenRouterAdapterOptions {
  apiKey?: string | undefined;
  model?: string | undefined;
  baseUrl?: string | undefined;
  httpReferer?: string | undefined;
  xTitle?: string | undefined;
  fetchImpl?: typeof fetch | undefined;
}

export function createOpenRouterAdapter(
  options?: OpenRouterAdapterOptions
): LlmAdapter {
  return {
    async complete(request: LlmRequest): Promise<LlmResponse> {
      const diagnostics: Diagnostic[] = [];

      const apiKey = options?.apiKey || process.env['OPENROUTER_API_KEY'];
      const model = request.metadata?.['openRouterModel'] || request.metadata?.['providerModel'] || options?.model || process.env['OPENROUTER_MODEL'];

      if (!apiKey) {
        diagnostics.push({
          code: 'MISSING_OPENROUTER_API_KEY',
          message: 'OpenRouter API key must be provided via environment variable (OPENROUTER_API_KEY) or options.',
          severity: 'error',
        });
        return {
          model: request.preferredModel || 'cheap-fast',
          content: '',
          diagnostics,
        };
      }

      if (!model) {
        diagnostics.push({
          code: 'MISSING_OPENROUTER_MODEL',
          message: 'OpenRouter model ID must be provided via environment variable (OPENROUTER_MODEL), options, or request metadata.',
          severity: 'error',
        });
        return {
          model: request.preferredModel || 'cheap-fast',
          content: '',
          diagnostics,
        };
      }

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

      const baseUrl = options?.baseUrl || process.env['OPENROUTER_BASE_URL'] || 'https://openrouter.ai/api/v1/chat/completions';
      const httpReferer = options?.httpReferer || process.env['OPENROUTER_HTTP_REFERER'] || 'https://github.com/local/tmc';
      const xTitle = options?.xTitle || process.env['OPENROUTER_X_TITLE'] || 'Token Minimized Coder';
      const fetchFn = options?.fetchImpl || globalThis.fetch;

      try {
        const response = await fetchFn(baseUrl, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            'HTTP-Referer': httpReferer,
            'X-Title': xTitle,
          },
          body: JSON.stringify({
            model,
            messages: [
              {
                role: 'user',
                content: request.prompt,
              }
            ]
          })
        });

        if (!response.ok) {
          let bodyText = '';
          try {
            bodyText = await response.text();
          } catch {}
          diagnostics.push({
            code: 'OPENROUTER_HTTP_ERROR',
            message: `OpenRouter HTTP error (status: ${response.status}): ${bodyText || response.statusText}`,
            severity: 'error',
          });
          return {
            model: request.preferredModel || 'cheap-fast',
            content: '',
            diagnostics,
          };
        }

        let data: any;
        try {
          data = await response.json();
        } catch (err: any) {
          diagnostics.push({
            code: 'OPENROUTER_JSON_PARSE_ERROR',
            message: `Failed to parse OpenRouter JSON response: ${err.message || String(err)}`,
            severity: 'error',
          });
          return {
            model: request.preferredModel || 'cheap-fast',
            content: '',
            diagnostics,
          };
        }

        if (!data || !data.choices || !data.choices[0] || !data.choices[0].message) {
          // Surface what actually came back: without the body this diagnostic is
          // as opaque as the "missing choices" it reports.
          let bodyExcerpt = '';
          try {
            bodyExcerpt = JSON.stringify(data).slice(0, 300);
          } catch {
            bodyExcerpt = String(data);
          }
          diagnostics.push({
            code: 'OPENROUTER_INVALID_RESPONSE',
            message: `OpenRouter response is missing choices[0].message. Body: ${bodyExcerpt}`,
            severity: 'error',
          });
          return {
            model: request.preferredModel || 'cheap-fast',
            content: '',
            diagnostics,
          };
        }

        const content = data.choices[0].message.content || '';
        
        let usage = data.usage;
        if (!usage) {
          const inputTokens = estimateTokens(request.prompt);
          const outputTokens = estimateTokens(content);
          usage = {
            inputTokens,
            outputTokens,
            totalTokens: inputTokens + outputTokens,
          };
        } else {
          const inputTokens = usage.prompt_tokens || usage.input_tokens || estimateTokens(request.prompt);
          const outputTokens = usage.completion_tokens || usage.output_tokens || estimateTokens(content);
          usage = {
            inputTokens,
            outputTokens,
            totalTokens: inputTokens + outputTokens,
          };
        }

        return {
          model: request.preferredModel || 'cheap-fast',
          content,
          diagnostics,
          usage,
        };
      } catch (err: any) {
        diagnostics.push({
          code: 'OPENROUTER_API_ERROR',
          message: `OpenRouter API request failed: ${err.message || String(err)}`,
          severity: 'error',
        });
        return {
          model: request.preferredModel || 'cheap-fast',
          content: '',
          diagnostics,
        };
      }
    },
  };
}
