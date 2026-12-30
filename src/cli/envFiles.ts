import { existsSync } from 'fs';
import * as path from 'path';

/**
 * Directories whose `.env` files may be loaded for a given working directory.
 *
 * Walks up only to the enclosing repository root, and only when one exists. The
 * previous fixed four-level walk pulled `.env` files from unrelated sibling
 * projects into `process.env`, which handed their API keys to the provider process
 * -- the wrong account gets charged, and a secret leaves the project that owns it.
 *
 * Reaching the filesystem root without finding a `.git` marker means there is no
 * enclosing project, so nothing above the working directory is trusted.
 *
 * Kept free of top-level side effects so it can be tested; `cli/main.ts` runs the
 * program on import and cannot be.
 */
export function resolveEnvDirs(cwd: string, repoMarkerExists: (dir: string) => boolean = dir => existsSync(path.join(dir, '.git'))): string[] {
  const chain: string[] = [cwd];
  let cur = cwd;
  let foundRepoRoot = false;

  while (true) {
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
    chain.push(cur);
    if (repoMarkerExists(cur)) {
      foundRepoRoot = true;
      break;
    }
  }

  return foundRepoRoot ? chain : [cwd];
}

/** Every `.env` path worth reading, most specific first. */
export function envFileCandidates(cwd: string, repoMarkerExists?: (dir: string) => boolean): string[] {
  const candidates: string[] = [];
  for (const dir of resolveEnvDirs(cwd, repoMarkerExists)) {
    candidates.push(path.join(dir, '.env'), path.join(dir, '.tmc', '.env'));
  }
  return candidates;
}
