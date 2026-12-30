import { existsSync, readFileSync } from 'fs';
import type { AgentAdapter, AgentRunInput, AgentRunResult } from './agentTypes.js';
import { loadAgentConfig } from './agentAdapter.js';
import { parseAgentOutput } from './agentOutputParser.js';

function loadFreepiEnv(): void {
  for (const name of ['.env', '.env.local']) {
    try {
      if (!existsSync(name)) continue;
      for (const line of readFileSync(name, 'utf-8').split(/\r?\n/)) {
        const t = line.trim();
        if (!t || t.startsWith('#')) continue;
        const i = t.indexOf('=');
        if (i > 0 && process.env[t.slice(0, i).trim()] === undefined) {
          process.env[t.slice(0, i).trim()] = t.slice(i + 1).trim().replace(/^['"]|['"]$/g, '');
        }
      }
    } catch {}
  }
}

// FreePi inference endpoint: OpenAI-compatible chat completions.
// Credentials come from .env (FREEPI_API_KEY / FREEPI_BASE_URL / FREEPI_MODEL)
// or from the llama.cpp-style provider profile in .tmc/agent-config.json.
export class FreepiAgentAdapter implements AgentAdapter {
  name = 'freepi';

  async isAvailable(cwd: string): Promise<boolean> {
    loadFreepiEnv();
    return !!process.env['FREEPI_API_KEY'];
  }

  async run(input: AgentRunInput): Promise<AgentRunResult> {
    loadFreepiEnv();
    const cfg = await loadAgentConfig(input.cwd);
    const profile = cfg.agents?.['freepi'];
    const apiKey = process.env['FREEPI_API_KEY'];
    if (!apiKey) {
      return {
        provider: this.name,
        status: 'unavailable',
        rawOutput: '',
        parsed: { kind: 'invalid', reason: 'FREEPI_API_KEY_MISSING' },
        error: 'FREEPI_API_KEY_MISSING\nhint: Set FREEPI_API_KEY in .env.'
      };
    }

    const baseUrl = (profile?.baseUrl || process.env['FREEPI_BASE_URL'] || 'https://inference.freepi.ai/v1').replace(/\/+$/, '');
    const model = input.model || process.env['FREEPI_MODEL'] || profile?.model || 'deepseek-v4.1-flash';
    const temperature = profile?.temperature ?? 0;
    const maxTokens = input.maxTokens || profile?.maxTokens || Number(process.env['FREEPI_MAX_TOKENS']) || 2048;

    try {
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`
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
            { role: 'user', content: input.context }
          ]
        }),
        signal: AbortSignal.timeout(input.timeoutMs ?? 120000)
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        return {
          provider: this.name,
          status: 'failed',
          rawOutput: errText,
          parsed: { kind: 'invalid', reason: `HTTP error ${res.status}` },
          error: `FreePi API returned HTTP ${res.status}: ${errText}`
        };
      }

      const data: any = await res.json().catch(() => undefined);
      const content = data?.choices?.[0]?.message?.content ?? data?.choices?.[0]?.text;
      if (!content || content.trim() === '') {
        return {
          provider: this.name,
          status: 'failed',
          rawOutput: JSON.stringify(data).slice(0, 400),
          parsed: { kind: 'invalid', reason: 'Empty FreePi response' },
          error: 'FreePi returned a response with no choice content.'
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
        error: `Fetch error during FreePi call: ${err.message || String(err)}`
      };
    }
  }
}

function extractUsage(data: any): AgentRunResult['usage'] {
  const usage = data?.usage;
  if (!usage) return undefined;
  const inputTokens = Number(usage.prompt_tokens ?? usage.input_tokens);
  const outputTokens = Number(usage.completion_tokens ?? usage.output_tokens);
  const totalTokens = Number(usage.total_tokens);
  if (!Number.isFinite(inputTokens) && !Number.isFinite(outputTokens)) return undefined;
  return {
    inputTokens: Number.isFinite(inputTokens) ? inputTokens : 0,
    outputTokens: Number.isFinite(outputTokens) ? outputTokens : 0,
    totalTokens: Number.isFinite(totalTokens) ? totalTokens : (Number.isFinite(inputTokens) ? inputTokens : 0) + (Number.isFinite(outputTokens) ? outputTokens : 0)
  };
}
