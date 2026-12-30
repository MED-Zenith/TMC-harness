import type { Diagnostic } from '../core/diagnostics.js';
import { compareTokenUsage } from './tokenAnalyzer.js';

export interface BenchmarkFileCase {
  filePath: string;
  fullSourceInput: string;
  fullSourceOutput: string;
  tmcInput: string;
  tmcOutput: string;
}

export interface BenchmarkFileResult {
  filePath: string;
  fullSourceTokens: number;
  tmcTokens: number;
  savedTokens: number;
  savingsPercent: number;
}

export interface BenchmarkResult {
  files: BenchmarkFileResult[];
  totalFullSourceTokens: number;
  totalTmcTokens: number;
  totalSavedTokens: number;
  totalSavingsPercent: number;
  averageSavingsPercent: number;
  diagnostics: Diagnostic[];
}

export function runBenchmark(cases: BenchmarkFileCase[]): BenchmarkResult {
  const diagnostics: Diagnostic[] = [];
  const fileResults: BenchmarkFileResult[] = [];

  if (cases.length === 0) {
    diagnostics.push({
      code: 'EMPTY_BENCHMARK_CASES',
      message: 'Benchmark cases list cannot be empty',
      severity: 'error',
    });
    return {
      files: [],
      totalFullSourceTokens: 0,
      totalTmcTokens: 0,
      totalSavedTokens: 0,
      totalSavingsPercent: 0,
      averageSavingsPercent: 0,
      diagnostics,
    };
  }

  let totalFullSourceTokens = 0;
  let totalTmcTokens = 0;
  let sumSavingsPercent = 0;

  for (const c of cases) {
    const comparison = compareTokenUsage({
      fullSource: { inputText: c.fullSourceInput, outputText: c.fullSourceOutput },
      tmc: { inputText: c.tmcInput, outputText: c.tmcOutput },
    });

    diagnostics.push(...comparison.diagnostics);

    totalFullSourceTokens += comparison.fullSource.totalTokens;
    totalTmcTokens += comparison.tmc.totalTokens;
    sumSavingsPercent += comparison.savingsPercent;

    if (comparison.tmc.totalTokens > comparison.fullSource.totalTokens) {
      diagnostics.push({
        code: 'TMC_FILE_CASE_MORE_EXPENSIVE',
        message: `TMC tokens exceed full source tokens for file: '${c.filePath}'`,
        severity: 'warning',
      });
    }

    fileResults.push({
      filePath: c.filePath,
      fullSourceTokens: comparison.fullSource.totalTokens,
      tmcTokens: comparison.tmc.totalTokens,
      savedTokens: comparison.savedTokens,
      savingsPercent: comparison.savingsPercent,
    });
  }

  const totalSavedTokens = totalFullSourceTokens - totalTmcTokens;
  
  let totalSavingsPercent = 0;
  if (totalFullSourceTokens > 0) {
    totalSavingsPercent = Number(((totalSavedTokens / totalFullSourceTokens) * 100).toFixed(2));
  }

  const averageSavingsPercent = Number((sumSavingsPercent / cases.length).toFixed(2));

  return {
    files: fileResults,
    totalFullSourceTokens,
    totalTmcTokens,
    totalSavedTokens,
    totalSavingsPercent,
    averageSavingsPercent,
    diagnostics,
  };
}
