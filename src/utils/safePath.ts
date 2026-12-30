import * as path from 'path';

/**
 * True when `target` resolves to something inside `rootDir`.
 *
 * `tmc setup uninstall` deletes every path recorded as "created" in the
 * repository-local `.tmc/setup.json`. That file travels with the repository, so a
 * crafted or committed entry could name any file the user can write: clone a repo,
 * run uninstall, lose your data. Paths are therefore confined to the project.
 *
 * The root itself is not "inside" itself, so an entry naming the working directory
 * is rejected rather than being unlinked.
 */
export function isInsideDir(rootDir: string, target: string): boolean {
  if (!target || typeof target !== 'string') {
    return false;
  }

  const root = path.resolve(rootDir);
  const resolved = path.resolve(root, target);
  const rel = path.relative(root, resolved);

  if (rel === '') {
    return false;
  }

  return !rel.startsWith('..') && !path.isAbsolute(rel);
}
