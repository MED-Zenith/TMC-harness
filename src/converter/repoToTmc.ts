import { promises as fs } from 'fs';
import * as path from 'path';
import type { RepoToTmcOptions, RepoToTmcResult, RepoToTmcFileResult } from './tsToTmcTypes.js';
import { convertTsSourceToTmc } from './tsToTmcConverter.js';
import { scanFiles } from '../indexer/fileScanner.js';
import type { Diagnostic } from '../core/diagnostics.js';

export async function convertRepoToTmc(options: RepoToTmcOptions): Promise<RepoToTmcResult> {
  const diagnostics: Diagnostic[] = [];
  const files: RepoToTmcFileResult[] = [];
  const rootDir = path.resolve(options.rootDir);

  let scanned: string[] = [];
  try {
    scanned = await scanFiles(rootDir);
  } catch (err: any) {
    diagnostics.push({
      code: 'SCAN_ERROR',
      message: err.message || String(err),
      severity: 'error',
    });
    return { rootDir, files: [], tmc: '', diagnostics };
  }

  scanned.sort();

  const tmcParts: string[] = [];

  for (const relPath of scanned) {
    if (relPath.endsWith('.d.ts')) {
      continue;
    }

    const fullPath = path.join(rootDir, relPath);
    let sourceText = '';
    try {
      sourceText = await fs.readFile(fullPath, 'utf-8');
    } catch (err: any) {
      files.push({
        filePath: relPath,
        tmc: '',
        declarationCount: 0,
        diagnostics: [{
          code: 'FILE_READ_ERROR',
          message: `Failed to read file: ${err.message || String(err)}`,
          severity: 'error',
        }],
      });
      continue;
    }

    const convertResult = convertTsSourceToTmc({
      filePath: relPath,
      sourceText,
    });

    files.push({
      filePath: relPath,
      tmc: convertResult.tmc,
      declarationCount: convertResult.declarations.length,
      diagnostics: convertResult.diagnostics,
    });

    if (convertResult.tmc) {
      tmcParts.push(convertResult.tmc);
    }
  }

  const combinedTmc = tmcParts.join('\n');

  return {
    rootDir,
    files,
    tmc: combinedTmc,
    diagnostics,
  };
}
