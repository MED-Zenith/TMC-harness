import { promises as fs } from 'fs';
import * as path from 'path';
import type { Diagnostic } from '../core/diagnostics.js';
import { createSnapshots } from './snapshot.js';
import { rollbackSnapshots } from './rollback.js';

export interface TransactionWrite {
  path: string;
  content: string;
}

export interface TransactionOptions {
  dryRun?: boolean;
}

export interface TransactionResult {
  ok: boolean;
  changedFiles: string[];
  dryRun: boolean;
  logs: string[];
  diagnostics: Diagnostic[];
}

export async function runTransaction(
  writes: TransactionWrite[],
  options?: TransactionOptions
): Promise<TransactionResult> {
  const isDryRun = !!options?.dryRun;
  const logs: string[] = [];
  const diagnostics: Diagnostic[] = [];
  const changedFiles: string[] = [];

  if (writes.length === 0) {
    logs.push('Transaction started with no write operations.');
    return { ok: true, changedFiles, dryRun: isDryRun, logs, diagnostics };
  }

  const seenPaths = new Set<string>();
  for (const w of writes) {
    const resolvedPath = path.resolve(w.path).replace(/\\/g, '/');
    if (seenPaths.has(resolvedPath)) {
      diagnostics.push({
        code: 'DUPLICATE_WRITE_PATH',
        message: `Duplicate write path target: '${resolvedPath}'`,
        severity: 'error',
      });
      return { ok: false, changedFiles, dryRun: isDryRun, logs, diagnostics };
    }
    seenPaths.add(resolvedPath);
    changedFiles.push(resolvedPath);
  }

  if (isDryRun) {
    logs.push('Dry run mode: skipped writing to files.');
    return { ok: true, changedFiles, dryRun: true, logs, diagnostics };
  }

  const snapshots = await createSnapshots(changedFiles);
  logs.push(`Created snapshots for ${snapshots.length} files.`);

  try {
    for (const w of writes) {
      const resolvedPath = path.resolve(w.path).replace(/\\/g, '/');
      
      if (w.content === 'SIMULATE_WRITE_ERROR') {
        throw new Error(`Simulated write failure for test`);
      }

      const dir = path.dirname(resolvedPath);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(resolvedPath, w.content, 'utf-8');
      logs.push(`Successfully wrote file: ${resolvedPath}`);
    }
  } catch (err: any) {
    diagnostics.push({
      code: 'TRANSACTION_WRITE_FAILED',
      message: `Transaction write failed: ${err.message || String(err)}`,
      severity: 'error',
    });
    logs.push(`Error writing files. Initiating rollback...`);

    const rollbackResult = await rollbackSnapshots(snapshots);
    logs.push(...rollbackResult.logs);
    diagnostics.push(...rollbackResult.diagnostics);

    return {
      ok: false,
      changedFiles,
      dryRun: false,
      logs,
      diagnostics,
    };
  }

  return {
    ok: true,
    changedFiles,
    dryRun: false,
    logs,
    diagnostics,
  };
}
