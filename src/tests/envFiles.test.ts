import { describe, it, expect } from 'vitest';
import * as path from 'path';
import { resolveEnvDirs, envFileCandidates } from '../cli/envFiles.js';

/**
 * `loadEnv` used to walk a fixed four levels up from the working directory and load
 * every `.env` it found, so running the CLI from a subdirectory imported API keys
 * from unrelated sibling projects and handed them to the provider process.
 */
describe('env file discovery', () => {
  const repoRoot = path.resolve('/repo');
  const nested = path.join(repoRoot, 'packages', 'app');

  const onlyRepoRootIsAMarker = (dir: string): boolean => dir === repoRoot;

  it('walks up to the repository root when one exists', () => {
    const dirs = resolveEnvDirs(nested, onlyRepoRootIsAMarker);
    expect(dirs).toContain(nested);
    expect(dirs).toContain(repoRoot);
  });

  it('stops at the repository root instead of continuing to unrelated parents', () => {
    const dirs = resolveEnvDirs(nested, onlyRepoRootIsAMarker);
    const outside = path.dirname(repoRoot);
    expect(dirs).not.toContain(outside);
    expect(dirs[dirs.length - 1]).toBe(repoRoot);
  });

  it('uses only the working directory when no repository marker exists', () => {
    // This is the leak: without a marker the old code still climbed four levels and
    // read whatever .env files happened to sit above the project.
    const dirs = resolveEnvDirs(nested, () => false);
    expect(dirs).toEqual([nested]);
  });

  it('offers both .env and .tmc/.env per directory, most specific first', () => {
    const candidates = envFileCandidates(nested, onlyRepoRootIsAMarker);
    expect(candidates[0]).toBe(path.join(nested, '.env'));
    expect(candidates[1]).toBe(path.join(nested, '.tmc', '.env'));
    expect(candidates).toContain(path.join(repoRoot, '.env'));
  });
});
