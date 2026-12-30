export type DiagnosticSeverity = 'error' | 'warning' | 'info';

export interface SourceSpan {
  start: { line: number; column: number; offset: number };
  end: { line: number; column: number; offset: number };
}

export interface Diagnostic {
  code: string;
  message: string;
  severity: DiagnosticSeverity;
  span?: SourceSpan | undefined;
  hint?: string | undefined;
}
