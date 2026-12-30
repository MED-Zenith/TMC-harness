import type { CommandRunResult } from './runner.js';
import type { Diagnostic } from '../core/diagnostics.js';

export interface RepairSummary {
  ok: boolean;
  failedCommands: string[];
  diagnostics: Diagnostic[];
  summaryText: string;
}

export function createRepairSummary(results: CommandRunResult[]): RepairSummary {
  const failedCommands: string[] = [];
  const diagnostics: Diagnostic[] = [];
  let ok = true;
  const summaryParts: string[] = [];

  for (const res of results) {
    const isFailed = res.exitCode !== 0 || res.timedOut || res.diagnostics.length > 0;
    if (isFailed) {
      ok = false;
      const cmdStr = `${res.command} ${res.args.join(' ')}`.trim();
      failedCommands.push(cmdStr);

      let errorMsg = res.stderr || res.stdout || 'Unknown command execution failure';
      if (res.timedOut) {
        errorMsg = 'Command timed out';
      }

      let failedFile: string | null = null;
      const fileMatch = errorMsg.match(/(?:FAIL|FAILED_TEST|error in):?\s+([^\s:]+\.test\.[a-z]+|[^\s:]+\.spec\.[a-z]+|[^\s:]+\.ts)/i) 
                        || errorMsg.match(/([^\s:]+\.test\.[a-z]+|[^\s:]+\.spec\.[a-z]+|[^\s:]+\.ts):/i);
      if (fileMatch && fileMatch[1]) {
        failedFile = fileMatch[1];
      }

      let suggestion = 'SUGGESTION: inspect process logs';
      if (res.timedOut) {
        suggestion = 'SUGGESTION: reduce long-running test or inspect infinite loop';
      } else if (cmdStr.includes('test')) {
        suggestion = 'SUGGESTION: inspect failing test and revise related function';
      } else if (cmdStr.includes('lint')) {
        suggestion = 'SUGGESTION: fix lint errors in reported files';
      }

      const fileField = failedFile ? `FAILED_TEST: ${failedFile}\n` : '';
      const summaryMsg = `${fileField}ERROR: ${errorMsg.slice(0, 100).trim()}\n${suggestion}`;
      summaryParts.push(`Command: ${cmdStr}\n${summaryMsg}`);

      diagnostics.push({
        code: 'CHECKS_FAILED',
        message: `${cmdStr} failed: ${errorMsg.slice(0, 200).trim()}`,
        severity: 'error',
        hint: suggestion,
      });
    }
  }

  if (ok) {
    return {
      ok: true,
      failedCommands: [],
      diagnostics: [],
      summaryText: 'checks passed',
    };
  }

  return {
    ok: false,
    failedCommands,
    diagnostics,
    summaryText: summaryParts.join('\n\n'),
  };
}
