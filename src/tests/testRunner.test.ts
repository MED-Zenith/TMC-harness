import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { promises as fs } from 'fs';
import * as path from 'path';
import { runCommand } from '../testsRunner/runner.js';
import { runTestCommand } from '../repair/repairRunner.js';
import { summarizeLog } from '../testsRunner/logSummarizer.js';
import { createRepairSummary } from '../testsRunner/repairSummary.js';

const tempDir = path.resolve('temp_test_runner_tests');

describe('TMC Test Runner & Auto Repair Summary', () => {
  beforeAll(async () => {
    await fs.mkdir(tempDir, { recursive: true });
  });

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('summarizeLog kısa logu değiştirmeden özetler', () => {
    const log = 'short simple log line\nAnother log line';
    const summary = summarizeLog(log, { maxChars: 100 });
    expect(summary.truncated).toBe(false);
    expect(summary.summaryText).toBe(log);
  });

  it('summarizeLog uzun logu truncate eder', () => {
    const log = 'A'.repeat(500);
    const summary = summarizeLog(log, { maxChars: 100 });
    expect(summary.truncated).toBe(true);
    expect(summary.summaryText.length).toBeLessThan(500);
    expect(summary.summaryText).toContain('TRUNCATED');
  });

  it('summarizeLog önemli hata satırlarını çıkarır', () => {
    const log = 'success line\nFAIL: test user creation\nsuccess line 2\nAssertionError: expected 5 received 4';
    const summary = summarizeLog(log);
    expect(summary.importantLines).toContain('FAIL: test user creation');
    expect(summary.importantLines).toContain('AssertionError: expected 5 received 4');
  });

  it('runCommand başarılı komutu çalıştırır', async () => {
    const result = await runCommand(process.execPath, ['-e', "console.log('successful_run')"], { cwd: tempDir });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('successful_run');
    expect(result.timedOut).toBe(false);
  });

  it('runCommand başarısız komutta exit code ve stderr/stdout yakalar', async () => {
    const result = await runCommand(process.execPath, ['-e', "console.error('failing_run'); process.exit(42)"], { cwd: tempDir });
    expect(result.exitCode).toBe(42);
    expect(result.stderr).toContain('failing_run');
  });

  it('runCommand timeout durumunu yakalar', async () => {
    const result = await runCommand(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], {
      cwd: tempDir,
      timeoutMs: 50,
    });
    expect(result.timedOut).toBe(true);
    expect(result.exitCode).toBeNull();
    expect(result.diagnostics.some(d => d.code === 'COMMAND_TIMEOUT')).toBe(true);
  });

  it('createRepairSummary başarılı sonuçlarda ok döner', () => {
    const summary = createRepairSummary([
      {
        command: 'pnpm test',
        args: [],
        exitCode: 0,
        timedOut: false,
        stdout: 'all passed',
        stderr: '',
        diagnostics: [],
      },
    ]);

    expect(summary.ok).toBe(true);
    expect(summary.summaryText).toBe('checks passed');
  });

  it('createRepairSummary failing test çıktısından repair summary üretir', () => {
    const summary = createRepairSummary([
      {
        command: 'pnpm test',
        args: [],
        exitCode: 1,
        timedOut: false,
        stdout: 'FAIL: src/tests/user.test.ts\nAssertionError: expected 5 received 4',
        stderr: '',
        diagnostics: [],
      },
    ]);

    expect(summary.ok).toBe(false);
    expect(summary.summaryText).toContain('FAILED_TEST: src/tests/user.test.ts');
    expect(summary.summaryText).toContain('SUGGESTION: inspect failing test and revise related function');
  });

  it('createRepairSummary lint hatası için suggestion üretir', () => {
    const summary = createRepairSummary([
      {
        command: 'pnpm lint',
        args: [],
        exitCode: 1,
        timedOut: false,
        stdout: '',
        stderr: 'error in src/index.ts',
        diagnostics: [],
      },
    ]);

    expect(summary.ok).toBe(false);
    expect(summary.summaryText).toContain('SUGGESTION: fix lint errors in reported files');
  });
});

describe('Repair test command timeout', () => {
  it('kills a hanging test command instead of blocking forever', async () => {
    // Regression: `exec` had no timeout, so a hanging command left the
    // promise unsettled and wedged the whole `tmc repair` session.
    const res = await runTestCommand('node -e "setTimeout(()=>{}, 60000)"', undefined, 1000);

    expect(res.success).toBe(false);
    expect(res.timedOut).toBe(true);
  }, 20_000);

  it('reports a normal passing command as successful', async () => {
    const res = await runTestCommand('node -e "process.exit(0)"', undefined, 10_000);

    expect(res.success).toBe(true);
    expect(res.timedOut).toBeUndefined();
  }, 20_000);

  it('reports a normal failing command as a failure, not a timeout', async () => {
    const res = await runTestCommand('node -e "process.exit(3)"', undefined, 10_000);

    expect(res.success).toBe(false);
    expect(res.timedOut).toBeFalsy();
  }, 20_000);
});
