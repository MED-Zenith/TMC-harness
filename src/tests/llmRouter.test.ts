import { describe, it, expect } from 'vitest';
import { inferRiskLevel } from '../llm/risk.js';
import { routeModel } from '../llm/modelRouter.js';
import { createMockLlmAdapter } from '../llm/mockAdapter.js';
import { completeWithRouter } from '../llm/adapter.js';

describe('TMC Model Router & LLM Adapter', () => {
  it('küçük generate için cheap-fast seçilir', () => {
    const tier = routeModel({
      taskType: 'generate',
      prompt: 'short simple prompt',
    });
    expect(tier).toBe('cheap-fast');
  });

  it('uzun generate için coding-strong seçilir', () => {
    const tier = routeModel({
      taskType: 'generate',
      prompt: 'A'.repeat(5000),
    });
    expect(tier).toBe('coding-strong');
  });

  it('parser/generator kritik değişiklikte coding-strong seçilir', () => {
    const tier = routeModel({
      taskType: 'generate',
      prompt: 'Modify the parser structure to support custom tokens',
    });
    expect(tier).toBe('coding-strong');
  });

  it('repair için reasoning-strong seçilir', () => {
    const tier = routeModel({
      taskType: 'repair',
      prompt: 'fix broken sum function',
    });
    expect(tier).toBe('reasoning-strong');
  });

  it('summarize için cheap-fast seçilir', () => {
    const tier = routeModel({
      taskType: 'summarize',
      prompt: 'summarize this doc',
    });
    expect(tier).toBe('cheap-fast');
  });

  it('high risk patch için reasoning-strong seçilir', () => {
    const tier = routeModel({
      taskType: 'revise',
      prompt: 'Apply high risk patch to transactions',
      riskLevel: 'high',
    });
    expect(tier).toBe('reasoning-strong');
  });

  it('preferredModel verilirse router onu kullanır', () => {
    const tier = routeModel({
      taskType: 'repair',
      prompt: 'fix code',
      preferredModel: 'cheap-fast',
    });
    expect(tier).toBe('cheap-fast');
  });

  it('inferRiskLevel açık risk varsa onu korur', () => {
    const risk = inferRiskLevel({
      taskType: 'summarize',
      prompt: 'summarize text',
      riskLevel: 'high',
    });
    expect(risk).toBe('high');
  });

  it('mock adapter deterministic response döner', async () => {
    const adapter = createMockLlmAdapter();
    const res = await adapter.complete({
      taskType: 'explain',
      prompt: 'test prompt',
      preferredModel: 'balanced',
    });

    expect(res.model).toBe('balanced');
    expect(res.content).toContain('Mock response content for model balanced');
    expect(res.diagnostics).toHaveLength(0);
    expect(res.usage).toBeDefined();
  });

  it('mock adapter boş prompt diagnostic üretir', async () => {
    const adapter = createMockLlmAdapter();
    const res = await adapter.complete({
      taskType: 'explain',
      prompt: '',
    });

    expect(res.diagnostics.some(d => d.code === 'EMPTY_PROMPT')).toBe(true);
  });

  it('completeWithRouter router modelini adapter’a taşır', async () => {
    const adapter = createMockLlmAdapter();
    const res = await completeWithRouter(adapter, {
      taskType: 'repair',
      prompt: 'some broken logic',
    });

    expect(res.model).toBe('reasoning-strong');
  });
});
