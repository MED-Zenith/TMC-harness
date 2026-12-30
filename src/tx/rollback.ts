import { promises as fs } from 'fs';
import * as path from 'path';
import type { FileSnapshot } from './snapshot.js';
import type { Diagnostic } from '../core/diagnostics.js';

export interface RollbackResult {
  success: boolean;
  logs: string[];
  diagnostics: Diagnostic[];
}

export async function rollbackSnapshots(snapshots: FileSnapshot[]): Promise<RollbackResult> {
  const logs: string[] = [];
  const diagnostics: Diagnostic[] = [];
  let success = true;

  for (const snapshot of snapshots) {
    try {
      if (snapshot.existed && snapshot.content !== null) {
        const dir = path.dirname(snapshot.path);
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(snapshot.path, snapshot.content, 'utf-8');
        logs.push(`Restored file content: ${snapshot.path}`);
      } else {
        try {
          await fs.unlink(snapshot.path);
          logs.push(`Deleted temporary transaction file: ${snapshot.path}`);
        } catch (err: any) {
          if (err.code !== 'ENOENT') {
            throw err;
          }
        }
      }
    } catch (err: any) {
      success = false;
      diagnostics.push({
        code: 'ROLLBACK_ERROR',
        message: `Failed to rollback snapshot for '${snapshot.path}': ${err.message || String(err)}`,
        severity: 'error',
      });
      logs.push(`Rollback failed for: ${snapshot.path}`);
    }
  }

  return { success, logs, diagnostics };
}
