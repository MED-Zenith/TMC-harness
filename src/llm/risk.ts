import type { LlmRequest, RiskLevel } from './types.js';

export function inferRiskLevel(request: LlmRequest): RiskLevel {
  if (request.riskLevel) {
    return request.riskLevel;
  }

  const promptLower = request.prompt.toLowerCase();
  const taskType = request.taskType;

  if (taskType === 'summarize' || taskType === 'explain') {
    if (!promptLower.includes('patch') && !promptLower.includes('rollback')) {
      return 'low';
    }
  }

  const criticalKeywords = ['patch', 'rollback', 'generator', 'parser', 'transaction', 'compiler'];
  const hasCriticalKeyword = criticalKeywords.some(kw => promptLower.includes(kw));

  if (hasCriticalKeyword || taskType === 'repair') {
    return 'high';
  }

  if (taskType === 'generate' || taskType === 'revise') {
    return 'medium';
  }

  return 'low';
}
