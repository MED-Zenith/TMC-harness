import type { PromptBuildInput, PromptBuildResult, ContextSection } from './contextTypes.js';
import type { Diagnostic } from '../core/diagnostics.js';
import { applyContextBudget } from './budget.js';
import { estimateTokens } from './tokenEstimate.js';

export function buildPrompt(input: PromptBuildInput): PromptBuildResult {
  const sections: ContextSection[] = [];
  const diagnostics: Diagnostic[] = [];

  sections.push({
    id: 'intent',
    title: 'Task Intent',
    priority: 'high',
    content: input.taskIntent,
  });

  if (input.diagnostics && input.diagnostics.length > 0) {
    const diagContent = input.diagnostics
      .map(d => `[${d.code}] ${d.severity.toUpperCase()}: ${d.message}`)
      .join('\n');
    sections.push({
      id: 'diagnostics',
      title: 'Diagnostics',
      priority: 'high',
      content: diagContent,
    });
  }

  if (input.outputFormatInstruction) {
    sections.push({
      id: 'output_format',
      title: 'Output Format',
      priority: 'high',
      content: input.outputFormatInstruction,
    });
  }

  if (input.aliasSummary) {
    sections.push({
      id: 'aliases',
      title: 'Alias Registry',
      priority: 'medium',
      content: input.aliasSummary,
    });
  }

  if (input.relevantFiles && input.relevantFiles.length > 0) {
    const fileContent = input.relevantFiles
      .map(f => `File: ${f.path}\nSummary:\n${f.summary}`)
      .join('\n\n');
    sections.push({
      id: 'relevant_files',
      title: 'Relevant Files',
      priority: 'medium',
      content: fileContent,
    });
  }

  if (input.repoSummary) {
    sections.push({
      id: 'repo_summary',
      title: 'Repo Summary',
      priority: 'low',
      content: input.repoSummary,
    });
  }

  const budgetResult = applyContextBudget(sections, input.budget);
  diagnostics.push(...budgetResult.diagnostics);

  let promptText = '# TMC Context Package\n';
  for (const s of budgetResult.included) {
    promptText += `\n## ${s.title}\n${s.content}\n`;
  }

  return {
    prompt: promptText.trim(),
    sections: budgetResult.included,
    estimatedTokens: estimateTokens(promptText),
    omittedSections: budgetResult.omitted,
    diagnostics,
  };
}
