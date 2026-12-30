export interface LogSummaryOptions {
  maxChars?: number;
  importantLineLimit?: number;
}

export interface LogSummary {
  originalLength: number;
  truncated: boolean;
  importantLines: string[];
  summaryText: string;
}

export function summarizeLog(log: string, options?: LogSummaryOptions): LogSummary {
  const maxChars = options?.maxChars ?? 1000;
  const importantLineLimit = options?.importantLineLimit ?? 10;

  const originalLength = log.length;
  let truncated = false;
  const importantLines: string[] = [];

  const lines = log.split(/\r?\n/);
  const triggerWords = ['FAIL', 'ERROR', 'failed', 'expected', 'received', 'AssertionError', 'TypeError', 'SyntaxError'];

  for (const line of lines) {
    const hasTrigger = triggerWords.some(word => line.includes(word));
    if (hasTrigger) {
      importantLines.push(line.trim());
      if (importantLines.length >= importantLineLimit) {
        break;
      }
    }
  }

  let summaryText = '';
  if (originalLength <= maxChars) {
    summaryText = log;
  } else {
    truncated = true;
    const keepLimit = Math.floor(maxChars * 0.4);
    const startPart = log.slice(0, keepLimit);
    const endPart = log.slice(-keepLimit);
    summaryText = `${startPart}\n... [TRUNCATED LOGS] ...\n${endPart}`;
  }

  return {
    originalLength,
    truncated,
    importantLines,
    summaryText,
  };
}
