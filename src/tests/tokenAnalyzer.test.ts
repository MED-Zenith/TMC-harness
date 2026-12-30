import { describe, it, expect } from 'vitest';
import { estimateTokenUsage, compareTokenUsage } from '../metrics/tokenAnalyzer.js';
import { runBenchmark } from '../metrics/benchmark.js';
import { renderBenchmarkMarkdown, renderBenchmarkJson } from '../metrics/report.js';

describe('TMC Token Analyzer & Benchmark System', () => {
  it('estimateTokenUsage input/output/toplam token hesaplar', () => {
    const usage = estimateTokenUsage({
      inputText: 'hello world',
      outputText: 'output text here',
    });

    expect(usage.inputTokens).toBe(3);
    expect(usage.outputTokens).toBe(4);
    expect(usage.totalTokens).toBe(7);
  });

  it('Boş input/output için güvenli sonuç döner', () => {
    const usage = estimateTokenUsage({ inputText: '', outputText: '' });
    expect(usage.inputTokens).toBe(0);
    expect(usage.outputTokens).toBe(0);
    expect(usage.totalTokens).toBe(0);
  });

  it('compareTokenUsage TMC daha ucuzsa pozitif savings hesaplar', () => {
    const comparison = compareTokenUsage({
      fullSource: { inputText: 'A'.repeat(400), outputText: 'B'.repeat(400) },
      tmc: { inputText: 'A'.repeat(80), outputText: 'B'.repeat(80) },
    });

    expect(comparison.savedTokens).toBe(160);
    expect(comparison.savingsPercent).toBe(80.00);
    expect(comparison.diagnostics).toHaveLength(0);
  });

  it('compareTokenUsage TMC daha pahalıysa diagnostic üretir', () => {
    const comparison = compareTokenUsage({
      fullSource: { inputText: 'A'.repeat(80), outputText: 'B'.repeat(80) },
      tmc: { inputText: 'A'.repeat(400), outputText: 'B'.repeat(400) },
    });

    expect(comparison.savedTokens).toBe(-160);
    expect(comparison.savingsPercent).toBe(-400.00);
    expect(comparison.diagnostics.some(d => d.code === 'TMC_MORE_EXPENSIVE_THAN_FULL_SOURCE')).toBe(true);
  });

  it('runBenchmark birden fazla dosya için toplamları hesaplar', () => {
    const cases = [
      {
        filePath: 'src/sum.ts',
        fullSourceInput: 'A'.repeat(400),
        fullSourceOutput: 'B'.repeat(400),
        tmcInput: 'A'.repeat(80),
        tmcOutput: 'B'.repeat(80),
      },
      {
        filePath: 'src/user.ts',
        fullSourceInput: 'C'.repeat(200),
        fullSourceOutput: 'D'.repeat(200),
        tmcInput: 'C'.repeat(40),
        tmcOutput: 'D'.repeat(40),
      },
    ];

    const result = runBenchmark(cases);
    expect(result.totalFullSourceTokens).toBe(300);
    expect(result.totalTmcTokens).toBe(60);
    expect(result.totalSavedTokens).toBe(240);
    expect(result.totalSavingsPercent).toBe(80.00);
    expect(result.averageSavingsPercent).toBe(80.00);
    expect(result.files).toHaveLength(2);
  });

  it('runBenchmark boş case listesinde diagnostic üretir', () => {
    const result = runBenchmark([]);
    expect(result.diagnostics.some(d => d.code === 'EMPTY_BENCHMARK_CASES')).toBe(true);
  });

  it('runBenchmark dosya başına savings hesaplar', () => {
    const cases = [
      {
        filePath: 'src/math.ts',
        fullSourceInput: 'A'.repeat(100),
        fullSourceOutput: 'B'.repeat(100),
        tmcInput: 'A'.repeat(50),
        tmcOutput: 'B'.repeat(50),
      },
    ];

    const result = runBenchmark(cases);
    expect(result.files[0]!.filePath).toBe('src/math.ts');
    expect(result.files[0]!.savingsPercent).toBe(48.00);
  });

  it('renderBenchmarkMarkdown markdown rapor üretir', () => {
    const cases = [
      {
        filePath: 'src/math.ts',
        fullSourceInput: 'A'.repeat(100),
        fullSourceOutput: 'B'.repeat(100),
        tmcInput: 'A'.repeat(50),
        tmcOutput: 'B'.repeat(50),
      },
    ];

    const result = runBenchmark(cases);
    const md = renderBenchmarkMarkdown(result);
    expect(md).toContain('# TMC Token Benchmark Report');
    expect(md).toContain('| File | Full Source Tokens | TMC Tokens | Saved Tokens | Savings |');
    expect(md).toContain('src/math.ts');
  });

  it('renderBenchmarkJson geçerli JSON üretir', () => {
    const cases = [
      {
        filePath: 'src/math.ts',
        fullSourceInput: 'A'.repeat(100),
        fullSourceOutput: 'B'.repeat(100),
        tmcInput: 'A'.repeat(50),
        tmcOutput: 'B'.repeat(50),
      },
    ];

    const result = runBenchmark(cases);
    const jsonStr = renderBenchmarkJson(result);
    const parsed = JSON.parse(jsonStr);
    expect(parsed.totalFullSourceTokens).toBe(50);
    expect(parsed.totalTmcTokens).toBe(26);
    expect(parsed.files).toHaveLength(1);
  });

  it('Aynı input aynı benchmark raporunu üretir', () => {
    const cases = [
      {
        filePath: 'src/math.ts',
        fullSourceInput: 'A'.repeat(100),
        fullSourceOutput: 'B'.repeat(100),
        tmcInput: 'A'.repeat(50),
        tmcOutput: 'B'.repeat(50),
      },
    ];

    const r1 = runBenchmark(cases);
    const r2 = runBenchmark(cases);
    expect(renderBenchmarkMarkdown(r1)).toBe(renderBenchmarkMarkdown(r2));
    expect(renderBenchmarkJson(r1)).toBe(renderBenchmarkJson(r2));
  });
});
