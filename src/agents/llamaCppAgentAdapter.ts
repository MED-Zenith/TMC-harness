import type { AgentAdapter, AgentRunInput, AgentRunResult } from './agentTypes.js';
import { loadAgentConfig } from './agentAdapter.js';
import { parseAgentOutput } from './agentOutputParser.js';

// Local llama.cpp server: POST {baseUrl}/v1/chat/completions with the LoRA
// adapter loaded via --lora on the server side. No API key, usage counts come
// from the server's own timing/token fields when present.
export class LlamaCppAgentAdapter implements AgentAdapter {
  name = 'llama.cpp';

  async isAvailable(cwd: string): Promise<boolean> {
    const cfg = await loadAgentConfig(cwd);
    const profile = cfg.agents?.['llama.cpp'];
    const baseUrl = (profile?.baseUrl || process.env['LLAMA_CPP_BASE_URL'] || 'http://127.0.0.1:8080/v1').replace(/\/+$/, '');
    try {
      const res = await fetch(`${baseUrl}/models`, { signal: AbortSignal.timeout(3000) });
      return res.ok;
    } catch {
      return false;
    }
  }

  async run(input: AgentRunInput): Promise<AgentRunResult> {
    const cfg = await loadAgentConfig(input.cwd);
    const profile = cfg.agents?.['llama.cpp'];
    const baseUrl = (profile?.baseUrl || process.env['LLAMA_CPP_BASE_URL'] || 'http://127.0.0.1:8080/v1').replace(/\/+$/, '');
    const model = input.model || process.env['LLAMA_CPP_MODEL'] || profile?.model || 'local';
    const temperature = profile?.temperature ?? 0;
    const maxTokens = input.maxTokens || profile?.maxTokens || Number(process.env['LLAMA_CPP_MAX_TOKENS']) || 2048;

    try {
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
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
          error: `llama.cpp server returned HTTP ${res.status}: ${errText}`
        };
      }

      const data: any = await res.json().catch(() => undefined);
      const content = data?.choices?.[0]?.message?.content ?? data?.choices?.[0]?.text;
      if (!content || content.trim() === '') {
        return {
          provider: this.name,
          status: 'failed',
          rawOutput: JSON.stringify(data).slice(0, 400),
          parsed: { kind: 'invalid', reason: 'Empty llama.cpp response' },
          error: 'llama.cpp returned a response with no choice content.'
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
        error: `llama.cpp request failed (${baseUrl}): ${err.message || String(err)}. Is llama-server running with --lora?`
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
