import type { Diagnostic } from '../core/diagnostics.js';

export type ContextPriority = "high" | "medium" | "low";

export interface ContextBudgetConfig {
  maxTokens: number;
  reserveOutputTokens?: number;
}

export interface ContextSection {
  id: string;
  title: string;
  priority: ContextPriority;
  content: string;
  estimatedTokens?: number;
}

export interface PromptBuildInput {
  taskIntent: string;
  diagnostics?: Diagnostic[];
  aliasSummary?: string;
  relevantFiles?: Array<{
    path: string;
    summary: string;
  }>;
  repoSummary?: string;
  outputFormatInstruction?: string;
  budget: ContextBudgetConfig;
}

export interface PromptBuildResult {
  prompt: string;
  sections: ContextSection[];
  estimatedTokens: number;
  omittedSections: ContextSection[];
  diagnostics: Diagnostic[];
}
