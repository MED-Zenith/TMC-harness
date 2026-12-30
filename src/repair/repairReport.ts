import type { RepairFinalReport } from './repairTypes.js';

export function formatRepairReportText(report: RepairFinalReport): string {
  const lines: string[] = ['TMC_REPAIR v1', ''];

  if (report.attempts.length === 0) {
    lines.push(`status: ${report.status}`);
    lines.push(`testCommand: ${report.testCommand}`);
    lines.push(`attempts: 0`);
    if (report.message) lines.push(`message: ${report.message}`);
    return lines.join('\n').trim();
  }

  for (const att of report.attempts) {
    lines.push(`attempt ${att.attempt}:`);
    lines.push(`  test: failed`);
    if (att.target) lines.push(`  target: ${att.target}`);
    if (att.patchStatus) lines.push(`  patch: ${att.patchStatus}`);
    
    if (att.result === 'tests_passed') {
      lines.push(`  result: tests passed`);
    } else if (att.result === 'tests_failed') {
      lines.push(`  result: tests failed`);
    } else if (att.result) {
      lines.push(`  result: ${att.result}`);
    }

    if (att.rollback) {
      lines.push(`  rollback: ${att.rollback}`);
    }
    if (att.error) {
      lines.push(`  error: ${att.error}`);
    }
    lines.push('');
  }

  lines.push(`status: ${report.status}`);
  lines.push(`attempts: ${report.attempts.length}`);

  return lines.join('\n').trim();
}
