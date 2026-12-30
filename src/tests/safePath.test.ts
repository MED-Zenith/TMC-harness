import { describe, it, expect } from 'vitest';
import * as path from 'path';
import { isInsideDir } from '../utils/safePath.js';

/**
 * `tmc setup uninstall` deletes whatever `.tmc/setup.json` records as created, and
 * that file travels with the repository. Confining every path to the project is what
 * stops a cloned repository from deleting files elsewhere on the machine.
 */
describe('isInsideDir', () => {
  const root = path.resolve('/project');

  it('accepts a relative path inside the project', () => {
    expect(isInsideDir(root, 'AGENTS.md')).toBe(true);
    expect(isInsideDir(root, path.join('scripts', 'tmc-fcc-claude.ps1'))).toBe(true);
  });

  it('accepts an absolute path inside the project', () => {
    expect(isInsideDir(root, path.join(root, 'CLAUDE.md'))).toBe(true);
  });

  it('rejects a parent-directory escape', () => {
    expect(isInsideDir(root, path.join('..', 'somewhere-else.txt'))).toBe(false);
    expect(isInsideDir(root, path.join('..', '..', 'secrets.txt'))).toBe(false);
  });

  it('rejects an absolute path outside the project', () => {
    const outside = path.resolve('/', 'elsewhere', 'important.txt');
    expect(isInsideDir(root, outside)).toBe(false);
  });

  it('rejects the project root itself so it is never unlinked', () => {
    expect(isInsideDir(root, root)).toBe(false);
    expect(isInsideDir(root, '.')).toBe(false);
  });

  it('rejects empty and non-string input', () => {
    expect(isInsideDir(root, '')).toBe(false);
    expect(isInsideDir(root, undefined as unknown as string)).toBe(false);
  });

  it('is not fooled by a sibling directory sharing a name prefix', () => {
    // `/project-evil` must not count as being inside `/project`.
    const sibling = path.resolve('/project-evil', 'x.txt');
    expect(isInsideDir(root, sibling)).toBe(false);
  });
});
