import { promises as fs } from 'fs';
import * as path from 'path';

export interface FileSnapshot {
  path: string;
  existed: boolean;
  content: string | null;
}

export async function createFileSnapshot(filePath: string): Promise<FileSnapshot> {
  const normalizedPath = path.resolve(filePath).replace(/\\/g, '/');
  try {
    const content = await fs.readFile(normalizedPath, 'utf-8');
    return {
      path: normalizedPath,
      existed: true,
      content,
    };
  } catch (err: unknown) {
    // Only ENOENT means "the file did not exist". Any other failure
    // (EBUSY/EPERM lock on Windows, EMFILE, EACCES, dangling symlink) must not
    // be reported as `existed: false`: rollback would then unlink the real
    // file, destroying pre-existing content.
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code !== 'ENOENT') {
      throw err;
    }
    return {
      path: normalizedPath,
      existed: false,
      content: null,
    };
  }
}

export async function createSnapshots(filePaths: string[]): Promise<FileSnapshot[]> {
  const snapshots: FileSnapshot[] = [];
  for (const filePath of filePaths) {
    snapshots.push(await createFileSnapshot(filePath));
  }
  return snapshots;
}
