import chalk from 'chalk';
import * as path from 'path';
import { promises as fs } from 'fs';
import { setupPaths } from './paths.js';
import { removeMarkedSection, readIfExists } from './fileWriter.js';
import { isInsideDir } from '../utils/safePath.js';
import { stripBom } from '../utils/bom.js';
import type { SetupUninstallOptions } from './setupTypes.js';

export async function setupUninstallCommand(options: SetupUninstallOptions): Promise<void> {
  const isDryRun = options.dryRun;
  console.log(chalk.blue('Uninstalling TMC agent integrations...'));

  const root = process.cwd();

  // .tmc/setup.json is repository-local, so it must be treated as untrusted input:
  // a corrupt file should report that, and a crafted entry must not be able to name
  // a path outside the project.
  let logData: { files?: { action?: string; path?: string }[] } = { files: [] };
  const logStr = await readIfExists(setupPaths.setupLog);
  if (logStr) {
    try {
      // A BOM makes JSON.parse throw, and Windows editors add one.
      logData = JSON.parse(stripBom(logStr));
    } catch {
      console.log(chalk.yellow(`Ignoring unreadable ${path.relative(root, setupPaths.setupLog)}`));
    }
  }
  const loggedFiles = Array.isArray(logData?.files) ? logData.files : [];

  const toRemove = new Set<string>();
  const toClean = new Set<string>([
    setupPaths.claudeMd,
    setupPaths.claudeDotMd,
    setupPaths.agentsMd
  ]);
  const refused: string[] = [];

  const accept = (target: string | undefined, bucket: Set<string>): void => {
    if (typeof target !== 'string' || target.length === 0) {
      return;
    }
    if (!isInsideDir(root, target)) {
      refused.push(target);
      return;
    }
    bucket.add(target);
  };

  if (loggedFiles.length > 0) {
    for (const file of loggedFiles) {
      if (file?.action === 'create') {
        accept(file.path, toRemove);
      } else if (file?.action === 'update') {
        accept(file.path, toClean);
      }
    }
  } else {
    // Fallback best effort
    toRemove.add(setupPaths.wrapperPs1);
    toRemove.add(setupPaths.wrapperSh);
    toRemove.add(setupPaths.claudeCommand);
  }

  if (refused.length > 0) {
    console.log(chalk.yellow(`Refusing ${refused.length} path(s) outside ${root}:`));
    for (const r of refused) {
      console.log(chalk.yellow(`  - ${r}`));
    }
  }

  if (isDryRun) {
    console.log(chalk.yellow('\nDry Run Plan:'));
    for (const f of toRemove) {
      console.log(chalk.red(`- DELETE: ${path.relative(process.cwd(), f)}`));
    }
    for (const f of toClean) {
      console.log(chalk.cyan(`- CLEAN (remove marked section): ${path.relative(process.cwd(), f)}`));
    }
    return;
  }

  for (const f of toRemove) {
    // Re-checked at the point of deletion so no later change can widen the set.
    if (!isInsideDir(root, f)) {
      continue;
    }
    try {
      await fs.unlink(f);
      console.log(chalk.gray(`Removed ${path.relative(process.cwd(), f)}`));
    } catch {
      // ignore
    }
  }

  for (const f of toClean) {
    if (f.endsWith('.md') && isInsideDir(root, f)) {
      const cleaned = await removeMarkedSection(f);
      if (cleaned) {
        console.log(chalk.gray(`Cleaned markers in ${path.relative(process.cwd(), f)}`));
      }
    }
  }

  try {
    await fs.unlink(setupPaths.setupLog);
  } catch {}

  console.log(chalk.green.bold('\nUninstall completed!'));
}
