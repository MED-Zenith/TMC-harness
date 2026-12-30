import type { LlmRequest, ModelTier } from './types.js';
import { inferRiskLevel } from './risk.js';
import { estimateTokens } from '../context/tokenEstimate.js';

export function routeModel(request: LlmRequest): ModelTier {
  if (request.preferredModel) {
    return request.preferredModel;
  }

  const risk = inferRiskLevel(request);
  const taskType = request.taskType;
  const promptLower = request.prompt.toLowerCase();
  
  const promptTokens = estimateTokens(request.prompt);
  const isLongPrompt = promptTokens >= 1000;

  if (taskType === 'repair') {
    return 'reasoning-strong';
  }

  if (taskType === 'summarize') {
    return 'cheap-fast';
  }

  if (taskType === 'validate') {
    return 'balanced';
  }

  if (taskType === 'explain') {
    return risk === 'high' ? 'balanced' : 'cheap-fast';
  }

  if (taskType === 'generate') {
    const isCriticalChange = promptLower.includes('parser') || promptLower.includes('generator');
    if (isCriticalChange || isLongPrompt || risk === 'high') {
      return 'coding-strong';
    }
    return 'cheap-fast';
  }

  if (taskType === 'revise') {
    const isPatchOrRollback = promptLower.includes('patch') || promptLower.includes('rollback');
    if (risk === 'high' || isPatchOrRollback) {
      return 'reasoning-strong';
    }
    return 'balanced';
  }

  return 'balanced';
}
