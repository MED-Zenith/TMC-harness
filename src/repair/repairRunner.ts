import { exec } from 'child_process';

export interface CommandRunResult {
  success: boolean;
  output: string;
  timedOut?: boolean;
}

/** Hard cap so a hanging/slow test command cannot wedge the repair loop. */
const DEFAULT_TEST_TIMEOUT_MS = 10 * 60 * 1000;
/** Test suites routinely exceed Node's 1MB default stdout buffer. */
const MAX_TEST_OUTPUT_BUFFER = 16 * 1024 * 1024;

export function runTestCommand(
  command: string,
  cwd?: string,
  timeoutMs: number = DEFAULT_TEST_TIMEOUT_MS,
): Promise<CommandRunResult> {
  return new Promise((resolve) => {
    // Run with system environment, keeping PAGER=cat
    exec(
      command,
      {
        cwd,
        env: { ...process.env, PAGER: 'cat' },
        timeout: timeoutMs,
        killSignal: 'SIGKILL',
        maxBuffer: MAX_TEST_OUTPUT_BUFFER,
      },
      (err, stdout, stderr) => {
        const combined = (stdout + '\n' + stderr).trim();
        if (!err) {
          resolve({ success: true, output: combined });
          return;
        }
        // `killed` is set when we terminated the child ourselves (timeout).
        const killed = (err as { killed?: boolean }).killed === true;
        if (killed) {
          resolve({
            success: false,
            timedOut: true,
            output: `${combined}\n[TMC] Test command exceeded ${timeoutMs}ms and was killed.`.trim(),
          });
          return;
        }
        resolve({ success: false, output: combined });
      },
    );
  });
}
