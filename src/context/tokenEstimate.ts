import type { ContextSection } from './contextTypes.js';

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

export function estimateSectionTokens(section: ContextSection): number {
  const contentTokens = estimateTokens(section.content);
  const titleTokens = estimateTokens(section.title);
  return contentTokens + titleTokens;
}
