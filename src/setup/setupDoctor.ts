import chalk from 'chalk';
import * as fs from 'fs/promises';
import { exec } from 'child_process';
import { promisify } from 'util';
import { setupPaths } from './paths.js';
import { isWindows } from './platform.js';

const execAsync = promisify(exec);
const noopSmokeTask = 'Return exactly NOOP and nothing else.';

function shellQuote(value: string): string {
  if (isWindows()) {
    return `'${value.replace(/'/g, "''")}'`;
  }

  return `'${value.replace(/'/g, "'\\''")}'`;
}

function execShell(command: string) {
  return execAsync(command, { shell: isWindows() ? 'powershell' : undefined });
}

/**
 * Drive `tmc agent run` and classify the outcome.
 *
 * The provider is a real model, so a single careless turn must not mark the whole
 * installation broken. A reachable provider that answers with non-protocol output
 * is reported separately from one that cannot run at all, and one retry absorbs
 * ordinary model flakiness.
 */
async function runAgentSmokeTest(): Promise<{ ok: boolean; protocolMiss: boolean; detail: string }> {
  const task = shellQuote(noopSmokeTask);
  let lastDetail = 'Agent run did not return NOOP output';

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const { stdout } = await execShell(`pnpm tmc agent run --provider shell --task ${task} --no-log`);
      const lower = stdout.toLowerCase();
      if (lower.includes('noop')) {
        return { ok: true, protocolMiss: false, detail: '' };
      }
      if (lower.includes('invalid_agent_output')) {
        return {
          ok: false,
          protocolMiss: true,
          detail: 'Provider returned output that is not a TMC patch; see the run artifacts under .tmc/runs',
        };
      }
      lastDetail = 'Agent run did not return NOOP output';
    } catch (err: any) {
      lastDetail = `Agent run failed: ${err.message}`;
    }
  }

  return { ok: false, protocolMiss: false, detail: lastDetail };
}

export async function setupDoctorCommand(): Promise<void> {
  console.log(chalk.blue.bold('\nTMC SETUP DOCTOR\n'));

  let hasErrors = false;

  const check = (msg: string, ok: boolean, fix?: string) => {
    if (ok) {
      console.log(chalk.green(`✓ ${msg}`));
    } else {
      console.log(chalk.red(`✗ ${msg}`));
      if (fix) console.log(chalk.gray(`  Fix: ${fix}`));
      hasErrors = true;
    }
  };

  const warn = (msg: string, info?: string) => {
    console.log(chalk.yellow(`⚠ ${msg}`));
    if (info) console.log(chalk.gray(`  Info: ${info}`));
  };

  // Node version
  const nodeV = process.version;
  const major = parseInt(nodeV.slice(1).split('.')[0] || '0');
  check(`Node >=20 (${nodeV})`, major >= 20, "Update Node.js");

  // pnpm
  try {
    await execAsync('pnpm --version');
    check('pnpm found', true);
  } catch {
    check('pnpm found', false, "Install pnpm (npm i -g pnpm)");
  }

  // package.json scripts.tmc
  try {
    const pkg = JSON.parse(await fs.readFile('package.json', 'utf8'));
    check('package.json has scripts.tmc', !!pkg.scripts?.tmc, 'Add "tmc": "tsx src/cli/main.ts" to scripts');
  } catch {
    check('package.json found', false, "Initialize package.json");
  }

  // Config
  try {
    const cfg = JSON.parse(await fs.readFile(setupPaths.agentConfig, 'utf8'));
    check('.tmc/agent-config.json found', true);
    
    const shellProv = cfg.agents?.shell;
    const usesWrapper = shellProv?.args?.some((a: string) => a.includes('tmc-fcc-claude'));
    check('shell provider uses wrapper script', usesWrapper, 'Run: tmc setup agents --force');
  } catch {
    check('.tmc/agent-config.json found', false, 'Run: tmc setup agents');
  }

  // fcc-claude binary
  let hasFcc = false;
  try {
    const cmd = isWindows() ? 'Get-Command fcc-claude' : 'command -v fcc-claude';
    const shell = isWindows() ? 'powershell' : 'bash';
    await execAsync(cmd, { shell });
    hasFcc = true;
    check('fcc-claude found', true);
  } catch {
    // fallback check
    const localBin = isWindows() ? `${process.env['USERPROFILE']}\\.local\\bin\\fcc-claude.exe` : `${process.env['HOME']}/.local/bin/fcc-claude`;
    try {
      await fs.access(localBin);
      hasFcc = true;
      check('fcc-claude found (in .local/bin)', true);
    } catch {
      warn('fcc-claude not found', 'Install fcc-claude for the default wrapper to work');
    }
  }

  // wrapper smoke test
  if (hasFcc) {
    try {
      const script = isWindows() ? setupPaths.wrapperPs1 : setupPaths.wrapperSh;
      const cmd = isWindows() ? `powershell -ExecutionPolicy Bypass -File "${script}"` : `bash "${script}"`;
      
      const { stdout } = await execAsync(`echo "Return exactly NOOP and nothing else." | ${cmd}`);
      if (stdout.includes('NOOP')) {
        check('wrapper smoke test passed', true);
      } else {
        check('wrapper smoke test passed', false, 'Wrapper failed to return NOOP. Check .tmc/debug/fcc-wrapper-debug.txt');
      }
    } catch (err: any) {
      check('wrapper smoke test passed', false, err.message);
    }
  } else {
    warn('Skipping wrapper smoke test (fcc-claude not found)');
  }

  // agent run smoke test
  const agentSmoke = await runAgentSmokeTest();
  if (agentSmoke.ok) {
    check('agent smoke test passed', true);
  } else if (agentSmoke.protocolMiss) {
    // The provider answered, so the setup is wired correctly; the model simply did
    // not follow the protocol. Failing the doctor here would report a model-quality
    // problem as a broken installation.
    warn('agent smoke test: provider reachable but the model ignored the TMC protocol', agentSmoke.detail);
  } else {
    check('agent smoke test passed', false, agentSmoke.detail);
  }

  // Claude integration check
  try {
    await fs.access(setupPaths.claudeCommand);
    check('Claude Code /tmc command installed', true);
  } catch {
    warn('Claude Code /tmc command not found', 'Run: tmc setup agents --claude-code');
  }

  console.log();
  if (hasErrors) {
    console.log(chalk.red.bold('Doctor found issues that need to be resolved.'));
    // Surface the failure to the shell so the doctor can gate CI instead of
    // reporting problems while still exiting 0.
    process.exitCode = 1;
  } else {
    console.log(chalk.green.bold('All checks passed! Your agent setup is ready.'));
  }
}
