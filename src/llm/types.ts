import type { Diagnostic } from '../core/diagnostics.js';

export type ModelTier =
  | "cheap-fast"
  | "balanced"
  | "coding-strong"
  | "reasoning-strong";

export type LlmTaskType =
  | "generate"
  | "revise"
  | "validate"
  | "repair"
  | "explain"
  | "summarize";

export type RiskLevel = "low" | "medium" | "high";

export interface LlmRequest {
  taskType: LlmTaskType;
  prompt: string;
  preferredModel?: ModelTier | undefined;
  riskLevel?: RiskLevel | undefined;
  metadata?: Record<string, string> | undefined;
}

export interface LlmResponse {
  model: ModelTier;
  content: string;
  diagnostics: Diagnostic[];
  usage?: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  } | undefined;
}

export interface LlmAdapter {
  complete(request: LlmRequest): Promise<LlmResponse>;
}
