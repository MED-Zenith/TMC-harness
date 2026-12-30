import { spawn } from 'child_process';
import type { Diagnostic } from '../core/diagnostics.js';

export interface CommandRunOptions {
  cwd: string;
  timeoutMs?: number;
}

export interface CommandRunResult {
  command: string;
  args: string[];
  exitCode: number | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  diagnostics: Diagnostic[];
}

export interface ProjectCheckResult {
  testResult: CommandRunResult;
  lintResult: CommandRunResult;
}

export function runCommand(
  command: string,
  args: string[],
  options: CommandRunOptions
): Promise<CommandRunResult> {
  return new Promise((resolve) => {
    const diagnostics: Diagnostic[] = [];
    let timedOut = false;
    let stdout = '';
    let stderr = '';

    const isWindows = process.platform === 'win32';
    const runInShell = isWindows && (command === 'pnpm' || command === 'npm' || command === 'npm.cmd' || command === 'pnpm.cmd');

    const child = spawn(command, args, {
      cwd: options.cwd,
      shell: runInShell,
    });

    let timeoutTimer: NodeJS.Timeout | undefined;
    if (options.timeoutMs) {
      timeoutTimer = setTimeout(() => {
        timedOut = true;
        child.kill();
      }, options.timeoutMs);
    }

    child.stdout.on('data', (data) => {
      stdout += data.toString();
    });

    child.stderr.on('data', (data) => {
      stderr += data.toString();
    });

    child.on('error', (err: any) => {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      diagnostics.push({
        code: 'COMMAND_EXECUTION_ERROR',
        message: `Failed to execute command '${command}': ${err.message || String(err)}`,
        severity: 'error',
      });
      resolve({
        command,
        args,
        exitCode: null,
        timedOut,
        stdout,
        stderr,
        diagnostics,
      });
    });

    child.on('close', (code) => {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (timedOut) {
        diagnostics.push({
          code: 'COMMAND_TIMEOUT',
          message: `Command execution timed out after ${options.timeoutMs}ms`,
          severity: 'error',
        });
      }
      resolve({
        command,
        args,
        exitCode: timedOut ? null : code,
        timedOut,
        stdout,
        stderr,
        diagnostics,
      });
    });
  });
}

export async function runProjectChecks(options: CommandRunOptions): Promise<ProjectCheckResult> {
  const isWindows = process.platform === 'win32';
  const cmd = isWindows ? 'pnpm.cmd' : 'pnpm';

  const testResult = await runCommand(cmd, ['test'], options);
  const lintResult = await runCommand(cmd, ['lint'], options);

  return { testResult, lintResult };
}
