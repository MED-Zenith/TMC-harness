import { execFile, spawn } from 'child_process';
import type { AgentAdapter, AgentRunInput, AgentRunResult } from './agentTypes.js';
import { loadAgentConfig, isCommandAvailable } from './agentAdapter.js';
import { parseAgentOutput } from './agentOutputParser.js';

export class ShellAgentAdapter implements AgentAdapter {
  constructor(public name: string) {}

  async isAvailable(cwd: string): Promise<boolean> {
    const config = await loadAgentConfig(cwd);
    const agentConfig = config.agents?.[this.name];
    if (!agentConfig || !agentConfig.command) {
      return false;
    }
    return isCommandAvailable(agentConfig.command);
  }

  async run(input: AgentRunInput): Promise<AgentRunResult> {
    const config = await loadAgentConfig(input.cwd);
    const agentConfig = config.agents?.[this.name];

    if (!agentConfig || !agentConfig.command) {
      return {
        provider: this.name,
        status: 'unavailable',
        rawOutput: '',
        parsed: { kind: 'invalid', reason: 'Provider not configured' },
        error: `Provider ${this.name} has no command configured in .tmc/agent-config.json`
      };
    }

    const isAvail = await isCommandAvailable(agentConfig.command);
    if (!isAvail) {
      return {
        provider: this.name,
        status: 'unavailable',
        rawOutput: '',
        parsed: { kind: 'invalid', reason: 'Command not found' },
        error: `PROVIDER_UNAVAILABLE\nprovider: ${this.name}\nreason: command not found\nhint: configure .tmc/agent-config.json or use --provider mock`
      };
    }

    const command = agentConfig.command;
    const args = agentConfig.args || [];
    const timeout = input.timeoutMs ?? config.timeoutMs ?? 60000;

    const customEnv = {
      ...process.env,
      ...(agentConfig.env || {})
    };

    return new Promise((resolve) => {
      const proc = spawn(command, args, {
        cwd: agentConfig.cwd || input.cwd,
        env: customEnv,
      });

      let stdout = '';
      let stderr = '';
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const finish = (result: AgentRunResult) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(result);
      };

      const MAX_BUFFER = 5 * 1024 * 1024; // 5MB limit
      proc.stdout.on('data', (data) => {
        if (stdout.length < MAX_BUFFER) stdout += data.toString();
      });

      proc.stderr.on('data', (data) => {
        if (stderr.length < MAX_BUFFER) stderr += data.toString();
      });

      timer = setTimeout(() => {
        killProcessTree(proc.pid);
        finish({
          provider: this.name,
          status: 'failed',
          rawOutput: stdout,
          parsed: { kind: 'invalid', reason: 'Timeout' },
          error: `Execution timed out after ${timeout}ms`
        });
      }, timeout);

      proc.on('error', (err) => {
        const totalOutput = (stdout + '\n' + stderr).trim();
        finish({
          provider: this.name,
          status: 'failed',
          rawOutput: totalOutput,
          parsed: parseAgentOutput(stdout || stderr || ''),
          error: `Failed to start command: ${err.message}`
        });
      });

      proc.on('close', (code) => {
        const exitCode = code ?? 0;
        const totalOutput = (stdout + '\n' + stderr).trim();
        if (exitCode !== 0) {
          finish({
            provider: this.name,
            status: 'failed',
            rawOutput: totalOutput,
            parsed: parseAgentOutput(stdout || stderr || ''),
            error: `Command exited with code ${exitCode}. Error: ${stderr}`
          });
        } else {
          finish({
            provider: this.name,
            status: 'success',
            rawOutput: stdout,
            parsed: parseAgentOutput(stdout)
          });
        }
      });

      // Pipe the context into the process stdin
      try {
        proc.stdin.write(input.context);
        proc.stdin.end();
      } catch (err: any) {
        // In case writing to stdin fails (e.g. process closed immediately)
        // We handle it gracefully
      }
    });
  }
}

function killProcessTree(pid: number | undefined): void {
  if (!pid) return;

  if (process.platform === 'win32') {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], () => {});
    return;
  }

  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {}
  }
}
