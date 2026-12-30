import type { OpcodePatchRisk } from '../patch/opcodePatchTypes.js';

export type RepairRunnerType = 'vitest' | 'jest' | 'tsc' | 'eslint' | 'generic';

export interface CompressedTestError {
  runner: RepairRunnerType;
  file?: string | undefined;
  testCase?: string | undefined;
  message: string;
  expected?: string | undefined;
  received?: string | undefined;
  stackTop?: string | undefined;
  likelyTargetAlias?: string | undefined;
  relatedAliases: string[];
  severity: 'error' | 'warning';
}

export interface RepairAgentResult {
  kind: 'patch' | 'explain' | 'noop';
  rawOutput: string;
  patch?: string | undefined;
  reason?: string | undefined;
}

export interface RepairAgentAdapter {
  name: string;
  isAvailable(): Promise<boolean>;
  requestPatch(context: string): Promise<RepairAgentResult>;
}

export interface RepairAttemptReport {
  attempt: number;
  testStatus: 'failed' | 'passed';
  target?: string | undefined;
  patchStatus?: 'applied' | 'failed' | 'dry_run_failed' | 'noop' | 'explain' | undefined;
  result?: 'tests_passed' | 'tests_failed' | 'noop' | 'explain' | undefined;
  rollback?: 'ok' | 'failed' | 'not_needed' | undefined;
  error?: string | undefined;
}

export interface RepairFinalReport {
  version: 1;
  status: 'success' | 'failed';
  testCommand: string;
  attempts: RepairAttemptReport[];
  message?: string | undefined;
}
