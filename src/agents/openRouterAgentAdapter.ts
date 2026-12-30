import type { AgentAdapter, AgentRunInput, AgentRunResult } from './agentTypes.js';
import { loadAgentConfig } from './agentAdapter.js';
import { parseAgentOutput } from './agentOutputParser.js';

export class OpenRouterAgentAdapter implements AgentAdapter {
  name = 'openrouter';

  async isAvailable(cwd: string): Promise<boolean> {
    const config = await loadAgentConfig(cwd);
    const agentConfig = config.agents?.['openrouter'];
    const apiEnvVar = agentConfig?.apiKeyEnv || 'OPENROUTER_API_KEY';
    return !!process.env[apiEnvVar];
  }

  async run(input: AgentRunInput): Promise<AgentRunResult> {
    const config = await loadAgentConfig(input.cwd);
    const agentConfig = config.agents?.['openrouter'];

    const apiEnvVar = agentConfig?.apiKeyEnv || 'OPENROUTER_API_KEY';
    const apiKey = process.env[apiEnvVar];

    if (!apiKey) {
      return {
        provider: this.name,
        status: 'unavailable',
        rawOutput: '',
        parsed: { kind: 'invalid', reason: 'OPENROUTER_API_KEY_MISSING' },
        error: 'OPENROUTER_API_KEY_MISSING\nhint: Set the OPENROUTER_API_KEY environment variable.'
      };
    }

    const model = input.model || process.env['OPENROUTER_MODEL'] || process.env['DEFAULT_MODEL'] || agentConfig?.model || 'anthropic/claude-3.5-sonnet';
    const baseUrl = agentConfig?.baseUrl || 'https://openrouter.ai/api/v1';
    const temperature = agentConfig?.temperature ?? 0;
    // Reasoning models burn large token budgets on chain-of-thought; default to 8192
    const maxTokens = input.maxTokens || agentConfig?.maxTokens || Number(process.env['OPENROUTER_MAX_TOKENS']) || 8192;

    let response: Response | undefined;
    let payload: any;
    let retries = 3;
    let delay = 2000;

    try {
      while (retries > 0) {
        response = await fetch(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
            'HTTP-Referer': 'https://github.com/tmc-protocol',
            'X-Title': 'TMC Agent Protocol'
          },
          body: JSON.stringify({
            model,
            temperature,
            max_tokens: maxTokens,
            messages: [
              {
                role: 'system',
                content: 'You are a TMC assistant. Start every reply with exactly one line: MODE: CODE or MODE: CHAT. CODE mode: output only a PATCH (opcode lines starting with "[" or "(") after the MODE line — never write full source files. CHAT mode: answer the user in plain language, no code, no opcodes. Example CODE reply: MODE: CODE\\nPATCH:\\n[A.F1.R1 expr="Math.max(0, a + b)"]'
              },
              {
                role: 'user',
                content: input.context
              }
            ]
          })
        });

        if (response.status === 429) {
          retries--;
          if (retries > 0) {
            await new Promise(r => setTimeout(r, delay));
            delay *= 2;
            continue;
          }
          break;
        }

        if (!response.ok) {
          break;
        }

        // OpenRouter answers HTTP 200 with an {"error": ...} body when an upstream
        // provider fails. Treating that as a successful but empty response loses
        // both the cause and the chance to retry a transient overload.
        const body: any = await response.json().catch(() => undefined);
        if (body?.error && isTransientProviderError(body.error) && retries > 1) {
          retries--;
          await new Promise(r => setTimeout(r, delay));
          delay *= 2;
          continue;
        }

        payload = body;
        break;
      }

      if (!response || !response.ok) {
        const errText = response ? await response.text() : 'No response';
        const status = response ? response.status : 0;
        return {
          provider: this.name,
          status: 'failed',
          rawOutput: errText,
          parsed: { kind: 'invalid', reason: `HTTP error ${status}` },
          error: `OpenRouter API returned HTTP error ${status}: ${errText}`
        };
      }

      const data: any = payload;      if (data?.error) {
        const code = data.error?.code;
        const upstream = data.error?.message || JSON.stringify(data.error);
        return {
          provider: this.name,
          status: 'failed',
          rawOutput: JSON.stringify(data),
          parsed: { kind: 'invalid', reason: `upstream provider error${code ? ` ${code}` : ''}` },
          error: `OpenRouter upstream provider error${code ? ` (${code})` : ''}: ${upstream}`
        };
      }
      const choice = data?.choices?.[0];
      const message = choice?.message;
      // Chain-of-thought is NOT the answer. Feeding `reasoning` back as the patch
      // produced a confusing "Could not parse output" whenever a reasoning model
      // ran out of output budget before writing its answer.
      let content = message?.content;
      if (!content && choice?.text) {
        content = choice.text;
      }
      if ((!content || content.trim() === '') && typeof message?.reasoning === 'string') {
        const r = message.reasoning;
        if (r.includes('AGENT_PATCH:') || r.includes('PATCH:') || r.includes('```tmc') || r.includes('+FILE')) {
          content = r;
        }
      }

      if (content === undefined || content === null || content.trim() === '') {
        // Include what came back: reasoning-only or token-truncated responses are
        // common on free models and this message is the only clue an operator gets.
        let bodyExcerpt = '';
        try {
          bodyExcerpt = JSON.stringify(data).slice(0, 400);
        } catch {
          bodyExcerpt = String(data);
        }
        const reasoningOnly = !!message?.reasoning;
        return {
          provider: this.name,
          status: 'failed',
          rawOutput: JSON.stringify(data),
          parsed: { kind: 'invalid', reason: reasoningOnly ? 'reasoning-only response' : 'Empty OpenRouter response' },
          error: `OpenRouter returned a response with no choice content.${reasoningOnly ? ' The model returned only chain-of-thought (reasoning) and no answer: raise maxTokens or use a non-reasoning model.' : ''} Body: ${bodyExcerpt}`
        };
      }

      return {
        provider: this.name,
        status: 'success',
        rawOutput: content,
        parsed: parseAgentOutput(content),
        usage: extractUsage(data)
      };
    } catch (err: any) {
      return {
        provider: this.name,
        status: 'failed',
        rawOutput: '',
        parsed: { kind: 'invalid', reason: err.message || String(err) },
        error: `Fetch error during OpenRouter call: ${err.message || String(err)}`
      };
    }
  }
}

/**
 * OpenRouter relays upstream provider failures inside a 200 response, so HTTP
 * status alone cannot tell a retryable overload from a permanent rejection.
 */
function isTransientProviderError(error: any): boolean {
  const code = Number(error?.code);
  if ([429, 500, 502, 503, 504].includes(code)) {
    return true;
  }
  const errorType = String(error?.metadata?.error_type ?? '').toLowerCase();
  return errorType.includes('overload') || errorType.includes('rate') || errorType.includes('timeout');
}

/**
 * Read the provider's own token accounting.
 *
 * OpenRouter reports `usage.prompt_tokens` / `completion_tokens` /
 * `total_tokens` and, when the account has credit, a `cost`. Reporting this
 * instead of a characters/4 estimate is the difference between measuring the
 * claim and guessing at it. Returns undefined when the provider said nothing,
 * so callers can fall back to an estimate and say that they did.
 */
function extractUsage(data: any): AgentRunResult['usage'] {
  const usage = data?.usage;
  if (!usage) {
    return undefined;
  }

  const inputTokens = Number(usage.prompt_tokens ?? usage.input_tokens);
  const outputTokens = Number(usage.completion_tokens ?? usage.output_tokens);
  const totalTokens = Number(usage.total_tokens);

  const hasInput = Number.isFinite(inputTokens);
  const hasOutput = Number.isFinite(outputTokens);
  if (!hasInput && !hasOutput) {
    return undefined;
  }

  const cost = Number(usage.cost);
  const resolvedInput = hasInput ? inputTokens : 0;
  const resolvedOutput = hasOutput ? outputTokens : 0;

  return {
    inputTokens: resolvedInput,
    outputTokens: resolvedOutput,
    totalTokens: Number.isFinite(totalTokens) ? totalTokens : resolvedInput + resolvedOutput,
    ...(Number.isFinite(cost) ? { costUsd: cost } : {})
  };
}
