import type { ContextSection, ContextBudgetConfig } from './contextTypes.js';
import type { Diagnostic } from '../core/diagnostics.js';
import { estimateSectionTokens } from './tokenEstimate.js';

export function applyContextBudget(
  sections: ContextSection[],
  config: ContextBudgetConfig
): {
  included: ContextSection[];
  omitted: ContextSection[];
  estimatedTokens: number;
  diagnostics: Diagnostic[];
} {
  const diagnostics: Diagnostic[] = [];
  const included: ContextSection[] = [];
  const omitted: ContextSection[] = [];

  const maxTokens = config.maxTokens;
  const reserve = config.reserveOutputTokens ?? 0;

  if (maxTokens <= 0) {
    diagnostics.push({
      code: 'INVALID_BUDGET_CONFIG',
      message: 'maxTokens must be greater than zero',
      severity: 'error',
    });
    return { included, omitted: [...sections], estimatedTokens: 0, diagnostics };
  }

  const availableInputTokens = maxTokens - reserve;

  if (availableInputTokens <= 0) {
    diagnostics.push({
      code: 'BUDGET_CONSUMED_BY_RESERVE',
      message: 'reserveOutputTokens consumes all available budget tokens',
      severity: 'error',
    });
    return { included, omitted: [...sections], estimatedTokens: 0, diagnostics };
  }

  const sectionsWithTokens = sections.map(s => {
    const tokens = estimateSectionTokens(s);
    return { ...s, estimatedTokens: tokens };
  });

  const priorityMap = { high: 3, medium: 2, low: 1 };
  
  const sortedSections = [...sectionsWithTokens].sort((a, b) => {
    const pA = priorityMap[a.priority];
    const pB = priorityMap[b.priority];
    if (pA !== pB) {
      return pB - pA;
    }
    const idxA = sections.findIndex(s => s.id === a.id);
    const idxB = sections.findIndex(s => s.id === b.id);
    return idxA - idxB;
  });

  let currentTokens = 0;

  for (const section of sortedSections) {
    const tokensNeeded = section.estimatedTokens;
    if (currentTokens + tokensNeeded <= availableInputTokens) {
      included.push(section);
      currentTokens += tokensNeeded;
    } else {
      omitted.push(section);
      if (section.priority === 'high') {
        diagnostics.push({
          code: 'HIGH_PRIORITY_SECTION_OMITTED',
          message: `High priority section '${section.id}' could not fit into the available token budget`,
          severity: 'error',
        });
      }
    }
  }

  const finalIncluded = sectionsWithTokens.filter(s => included.some(inc => inc.id === s.id));
  const finalOmitted = sectionsWithTokens.filter(s => omitted.some(om => om.id === s.id));

  return {
    included: finalIncluded,
    omitted: finalOmitted,
    estimatedTokens: currentTokens,
    diagnostics,
  };
}
