import type { BenchmarkResult } from './benchmark.js';

export function renderBenchmarkMarkdown(result: BenchmarkResult): string {
  let md = '# TMC Token Benchmark Report\n\n';

  md += '## Summary\n';
  md += `* **Total Full Source Tokens:** ${result.totalFullSourceTokens}\n`;
  md += `* **Total TMC Tokens:** ${result.totalTmcTokens}\n`;
  md += `* **Total Saved Tokens:** ${result.totalSavedTokens}\n`;
  md += `* **Total Savings:** ${result.totalSavingsPercent}%\n`;
  md += `* **Average Savings Per File:** ${result.averageSavingsPercent}%\n\n`;

  md += '## File Breakdown\n';
  md += '| File | Full Source Tokens | TMC Tokens | Saved Tokens | Savings |\n';
  md += '|---|---:|---:|---:|---:|\n';

  for (const file of result.files) {
    md += `| ${file.filePath} | ${file.fullSourceTokens} | ${file.tmcTokens} | ${file.savedTokens} | ${file.savingsPercent}% |\n`;
  }

  if (result.diagnostics.length > 0) {
    md += '\n## Diagnostics Summary\n';
    for (const d of result.diagnostics) {
      md += `* **[${d.code}]** ${d.severity.toUpperCase()}: ${d.message}\n`;
    }
  }

  return md;
}

export function renderBenchmarkJson(result: BenchmarkResult): string {
  return JSON.stringify(result, null, 2);
}
