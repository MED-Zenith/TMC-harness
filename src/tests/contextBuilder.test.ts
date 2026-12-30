import { describe, it, expect } from 'vitest';
import { estimateTokens, applyContextBudget, buildPrompt } from '../context/index.js';
import type { ContextSection } from '../context/contextTypes.js';

describe('TMC Context Budget & Prompt Builder', () => {
  it('estimateTokens boş string için 0 döner', () => {
    expect(estimateTokens('')).toBe(0);
  });

  it('estimateTokens metin uzunluğuna göre yaklaşık token döner', () => {
    expect(estimateTokens('hello world')).toBe(3);
  });

  it('Budget manager high priority section’ları önce korur', () => {
    const sections: ContextSection[] = [
      { id: '1', title: 'Low Section', priority: 'low', content: 'A'.repeat(400) },
      { id: '2', title: 'High Section', priority: 'high', content: 'B'.repeat(400) },
    ];

    const result = applyContextBudget(sections, { maxTokens: 150 });
    expect(result.included.some(s => s.id === '2')).toBe(true);
    expect(result.omitted.some(s => s.id === '1')).toBe(true);
  });

  it('Budget manager düşük priority section’ları budget yetmezse omitted listesine alır', () => {
    const sections: ContextSection[] = [
      { id: '1', title: 'High Section', priority: 'high', content: 'A'.repeat(200) },
      { id: '2', title: 'Medium Section', priority: 'medium', content: 'B'.repeat(200) },
      { id: '3', title: 'Low Section', priority: 'low', content: 'C'.repeat(200) },
    ];

    const result = applyContextBudget(sections, { maxTokens: 120 });
    expect(result.included).toHaveLength(2);
    expect(result.omitted).toHaveLength(1);
    expect(result.omitted[0]!.id).toBe('3');
  });

  it('reserveOutputTokens input bütçesini azaltır', () => {
    const sections: ContextSection[] = [
      { id: '1', title: 'High Section', priority: 'high', content: 'A'.repeat(200) },
    ];
    
    const result = applyContextBudget(sections, { maxTokens: 100, reserveOutputTokens: 80 });
    expect(result.included).toHaveLength(0);
    expect(result.omitted).toHaveLength(1);
  });

  it('Invalid budget diagnostic üretir', () => {
    const sections: ContextSection[] = [
      { id: '1', title: 'High Section', priority: 'high', content: 'test' },
    ];
    
    const result = applyContextBudget(sections, { maxTokens: -10 });
    expect(result.diagnostics.some(d => d.code === 'INVALID_BUDGET_CONFIG')).toBe(true);
  });

  it('buildPrompt task intent ve output format instruction içerir', () => {
    const result = buildPrompt({
      taskIntent: 'Write sum function',
      outputFormatInstruction: 'JSON only',
      budget: { maxTokens: 1000 },
    });

    expect(result.prompt).toContain('Task Intent');
    expect(result.prompt).toContain('Write sum function');
    expect(result.prompt).toContain('Output Format');
    expect(result.prompt).toContain('JSON only');
  });

  it('buildPrompt diagnostic summary içerir', () => {
    const result = buildPrompt({
      taskIntent: 'Fix error',
      diagnostics: [{ code: 'TEST_ERR', message: 'Something failed', severity: 'error' }],
      budget: { maxTokens: 1000 },
    });

    expect(result.prompt).toContain('Diagnostics');
    expect(result.prompt).toContain('[TEST_ERR] ERROR: Something failed');
  });

  it('buildPrompt alias summary içerir', () => {
    const result = buildPrompt({
      taskIntent: 'Review registry',
      aliasSummary: 'F001 -> src/main.ts',
      budget: { maxTokens: 1000 },
    });

    expect(result.prompt).toContain('Alias Registry');
    expect(result.prompt).toContain('F001 -> src/main.ts');
  });

  it('buildPrompt relevant files summary içerir', () => {
    const result = buildPrompt({
      taskIntent: 'Modify files',
      relevantFiles: [{ path: 'src/sum.ts', summary: 'Defines sum function' }],
      budget: { maxTokens: 1000 },
    });

    expect(result.prompt).toContain('Relevant Files');
    expect(result.prompt).toContain('File: src/sum.ts');
    expect(result.prompt).toContain('Defines sum function');
  });

  it('buildPrompt budget aşılırsa low priority repo summary’yi omit eder', () => {
    const result = buildPrompt({
      taskIntent: 'Simple intent',
      repoSummary: 'A'.repeat(800),
      budget: { maxTokens: 50 },
    });

    expect(result.omittedSections.some(s => s.id === 'repo_summary')).toBe(true);
    expect(result.prompt).not.toContain('Repo Summary');
  });

  it('Aynı input aynı promptu üretir', () => {
    const input = {
      taskIntent: 'determinist test',
      aliasSummary: 'aliases list',
      budget: { maxTokens: 500 },
    };

    const p1 = buildPrompt(input);
    const p2 = buildPrompt(input);
    expect(p1.prompt).toBe(p2.prompt);
  });
});
