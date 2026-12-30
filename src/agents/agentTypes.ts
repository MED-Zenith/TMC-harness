export interface AgentRunInput {
  context: string;
  task: string;
  target?: string | undefined;
  mode: 'patch' | 'repair' | 'explain' | 'summary';
  cwd: string;
  timeoutMs?: number | undefined;
  model?: string | undefined;
  maxTokens?: number | undefined;
}

export type ParsedAgentOutput =
  | {
      kind: 'patch';
      patch: string;
    }
  | {
      kind: 'explain';
      reason: string;
    }
  | {
      kind: 'noop';
      reason: string;
    }
  | {
      kind: 'invalid';
      reason: string;
    };

export interface AgentRunResult {
  provider: string;
  status: 'success' | 'unavailable' | 'failed';
  rawOutput: string;
  parsed: ParsedAgentOutput;
  error?: string | undefined;
  /**
   * Token accounting as reported by the provider itself. Only HTTP providers can
   * supply this; a shell provider has no idea what the model charged. When it is
   * present it is ground truth rather than a characters/4 estimate.
   */
  usage?: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    costUsd?: number | undefined;
  } | undefined;
}

export interface AgentAdapter {
  name: string;
  isAvailable(cwd: string): Promise<boolean>;
  run(input: AgentRunInput): Promise<AgentRunResult>;
}

export type AgentProviderType = 'mock' | 'shell' | 'openrouter' | 'llama.cpp' | 'freepi';

export interface AgentProviderProfile {
  type?: AgentProviderType | undefined;
  command?: string | undefined;
  args?: string[] | undefined;
  timeoutMs?: number | undefined;
  inputMode?: 'stdin' | undefined;
  outputMode?: 'stdout' | undefined;
  promptWrapper?: 'generic' | 'claude-code' | 'codex' | 'antigravity' | undefined;
  env?: Record<string, string> | undefined;
  cwd?: string | undefined;
  patch?: string | undefined; // used for mock
  model?: string | undefined;
  apiKeyEnv?: string | undefined;
  baseUrl?: string | undefined;
  temperature?: number | undefined;
  maxTokens?: number | undefined;
}

export interface AgentConfig {
  defaultProvider?: string | undefined;
  timeoutMs?: number | undefined;
  agents?: {
    [key: string]: AgentProviderProfile;
  } | undefined;
}

