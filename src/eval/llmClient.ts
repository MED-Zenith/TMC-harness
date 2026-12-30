import { createHash } from 'crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import * as path from 'path';

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LlmUsage {
  promptTokens: number;
  completionTokens: number;
  cost: number;
  reasoningTokens: number;
}

export interface LlmResult {
  content: string;
  usage: LlmUsage;
  model: string;
  /** True when the answer was served from the on-disk cache (no tokens spent). */
  cached: boolean;
}

export interface LlmClientOptions {
  apiKey: string;
  model: string;
  cacheDir: string;
  temperature?: number;
  maxTokens?: number;
  /** Retries for empty/failed completions. Free tiers need this. */
  retries?: number;
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export class LlmClient {
  private readonly cacheDir: string;

  constructor(private readonly options: LlmClientOptions) {
    this.cacheDir = options.cacheDir;
    mkdirSync(this.cacheDir, { recursive: true });
  }

  private cachePath(body: string): string {
    const hash = createHash('sha256').update(body).digest('hex').slice(0, 32);
    return path.join(this.cacheDir, `${hash}.json`);
  }

  async complete(messages: LlmMessage[], temperatureOverride?: number): Promise<LlmResult> {
    const temperature = temperatureOverride ?? this.options.temperature ?? 0;
    const maxTokens = this.options.maxTokens ?? 1500;

    const body = JSON.stringify({
      model: this.options.model,
      messages,
      temperature,
      max_tokens: maxTokens,
    });

    // Retries. Free-tier models intermittently return an empty completion or a
    // truncated body, and a single blank response used to be scored as a task
    // failure — which silently understates the pipeline and wastes the sample.
    const retries = this.options.retries ?? 3;
    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const result = await this.attempt(body, temperatureOverride);
        if (result.content.trim().length === 0) {
          lastError = new Error('empty completion');
          if (attempt < retries) {
            await delay(500 * (attempt + 1));
            continue;
          }
          return result;
        }
        return result;
      } catch (err) {
        lastError = err as Error;
        if (attempt < retries) {
          await delay(500 * (attempt + 1));
          continue;
        }
        throw lastError;
      }
    }

    throw lastError ?? new Error('llm call failed');
  }

  private async attempt(body: string, temperatureOverride?: number): Promise<LlmResult> {
    const maxTokens = this.options.maxTokens ?? 1500;
    void temperatureOverride;
    void maxTokens;

    const cacheFile = this.cachePath(body);
    if (existsSync(cacheFile)) {
      const cached = JSON.parse(readFileSync(cacheFile, 'utf-8')) as LlmResult;
      if (cached.content && cached.content.trim().length > 0) {
        return { ...cached, cached: true };
      }
      // A cached empty completion is a transient free-tier failure that was
      // accidentally recorded. Ignore it and ask again rather than reporting
      // a permanent failure for that (model, prompt) pair.
    }

    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.options.apiKey}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'http://localhost:3333',
        'X-Title': 'tmc-eval',
      },
      body,
    });

    const text = await res.text();
    if (!res.ok) {
      throw new Error(`OpenRouter HTTP ${res.status}: ${text.slice(0, 500)}`);
    }

    const json = JSON.parse(text) as {
      choices?: Array<{ message?: { content?: string; reasoning?: string } }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        cost?: number;
        completion_tokens_details?: { reasoning_tokens?: number };
      };
    };

    let content = json.choices?.[0]?.message?.content ?? '';
    if (!content.trim() && json.choices?.[0]?.message?.reasoning) {
      // Reasoning models put the answer in the reasoning field when they get cut off.
      content = json.choices[0].message.reasoning;
    }

    const result: LlmResult = {
      content,
      usage: {
        promptTokens: json.usage?.prompt_tokens ?? 0,
        completionTokens: json.usage?.completion_tokens ?? 0,
        cost: json.usage?.cost ?? 0,
        reasoningTokens: json.usage?.completion_tokens_details?.reasoning_tokens ?? 0,
      },
      model: this.options.model,
      cached: false,
    };

    writeFileSync(cacheFile, JSON.stringify(result, null, 2), 'utf-8');
    return result;
  }
}
