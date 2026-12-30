import type { Diagnostic } from '../core/diagnostics.js';
import { estimateTokens } from '../context/tokenEstimate.js';

export interface TokenUsageInput {
  inputText: string;
  outputText: string;
}

export interface TokenUsageResult {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface TokenComparisonInput {
  fullSource: TokenUsageInput;
  tmc: TokenUsageInput;
}

export interface TokenComparisonResult {
  fullSource: TokenUsageResult;
  tmc: TokenUsageResult;
  savedTokens: number;
  savingsPercent: number;
  diagnostics: Diagnostic[];
}

export function estimateTokenUsage(input: TokenUsageInput): TokenUsageResult {
  const inputTokens = estimateTokens(input.inputText);
  const outputTokens = estimateTokens(input.outputText);
  return {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
  };
}

export function compareTokenUsage(input: TokenComparisonInput): TokenComparisonResult {
  const diagnostics: Diagnostic[] = [];
  const fullSourceResult = estimateTokenUsage(input.fullSource);
  const tmcResult = estimateTokenUsage(input.tmc);

  const savedTokens = fullSourceResult.totalTokens - tmcResult.totalTokens;
  
  let savingsPercent = 0;
  if (fullSourceResult.totalTokens > 0) {
    savingsPercent = Number(((savedTokens / fullSourceResult.totalTokens) * 100).toFixed(2));
  }

  if (tmcResult.totalTokens > fullSourceResult.totalTokens) {
    diagnostics.push({
      code: 'TMC_MORE_EXPENSIVE_THAN_FULL_SOURCE',
      message: `TMC total tokens (${tmcResult.totalTokens}) exceed Full Source total tokens (${fullSourceResult.totalTokens})`,
      severity: 'warning',
    });
  }

  if (tmcResult.totalTokens < 0 || fullSourceResult.totalTokens < 0) {
    diagnostics.push({
      code: 'INVALID_TOKEN_COUNT',
      message: 'Token counts cannot be negative',
      severity: 'error',
    });
  }

  return {
    fullSource: fullSourceResult,
    tmc: tmcResult,
    savedTokens,
    savingsPercent,
    diagnostics,
  };
}
