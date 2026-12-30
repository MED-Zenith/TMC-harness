import path from 'path';
import { promises as fs } from 'fs';
import type { Diagnostic } from '../core/diagnostics.js';
import { convertTsSourceToTmc } from './tsToTmcConverter.js';
import { convertPythonSourceToTmc } from './pythonToTmcConverter.js';
import { convertGoSourceToTmc } from './goToTmcConverter.js';

export type SupportedLanguage = 'typescript' | 'javascript' | 'python' | 'go' | 'auto';

export interface PolyglotConvertOptions {
  sourceText: string;
  filePath?: string | undefined;
  language?: SupportedLanguage | undefined;
}

export interface PolyglotDeclaration {
  kind: 'function' | 'interface' | 'type' | 'class';
  name: string;
  tmc: string;
  language: string;
}

export interface PolyglotConvertResult {
  filePath?: string | undefined;
  language: string;
  declarations: PolyglotDeclaration[];
  tmc: string;
  diagnostics: Diagnostic[];
}

export interface PolyglotRepoOptions {
  rootDir: string;
  includeLanguages?: SupportedLanguage[] | undefined;
}

export interface PolyglotRepoFileResult {
  filePath: string;
  language: string;
  tmc: string;
  declarationCount: number;
  diagnostics: Diagnostic[];
}

export interface PolyglotRepoResult {
  rootDir: string;
  files: PolyglotRepoFileResult[];
  tmc: string;
  diagnostics: Diagnostic[];
}

export function detectLanguage(filePath?: string): SupportedLanguage {
  if (!filePath) return 'typescript';
  const ext = path.extname(filePath).toLowerCase();

  switch (ext) {
    case '.ts':
    case '.tsx':
      return 'typescript';
    case '.js':
    case '.jsx':
    case '.mjs':
    case '.cjs':
      return 'javascript';
    case '.py':
      return 'python';
    case '.go':
      return 'go';
    default:
      return 'typescript';
  }
}

export function convertSourceToTmc(options: PolyglotConvertOptions): PolyglotConvertResult {
  const lang = (options.language && options.language !== 'auto') 
    ? options.language 
    : detectLanguage(options.filePath);

  if (lang === 'python') {
    const res = convertPythonSourceToTmc({ sourceText: options.sourceText, filePath: options.filePath });
    return {
      filePath: options.filePath,
      language: 'python',
      declarations: res.declarations.map(d => ({ ...d, language: 'python' })),
      tmc: res.tmc,
      diagnostics: res.diagnostics,
    };
  }

  if (lang === 'go') {
    const res = convertGoSourceToTmc({ sourceText: options.sourceText, filePath: options.filePath });
    return {
      filePath: options.filePath,
      language: 'go',
      declarations: res.declarations.map(d => ({ ...d, language: 'go' })),
      tmc: res.tmc,
      diagnostics: res.diagnostics,
    };
  }

  // TypeScript / JavaScript
  const res = convertTsSourceToTmc({ sourceText: options.sourceText, filePath: options.filePath });
  return {
    filePath: options.filePath,
    language: lang,
    declarations: res.declarations.map(d => ({ ...d, language: lang })),
    tmc: res.tmc,
    diagnostics: res.diagnostics,
  };
}

const SUPPORTED_EXTS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
  '.py',
  '.go'
]);

export async function convertPolyglotRepoToTmc(options: PolyglotRepoOptions): Promise<PolyglotRepoResult> {
  const rootDir = path.resolve(options.rootDir);
  const fileResults: PolyglotRepoFileResult[] = [];
  const diagnostics: Diagnostic[] = [];

  async function walk(dir: string) {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (err: any) {
      diagnostics.push({
        code: 'REPO_READ_ERROR',
        message: `Failed to read directory: ${dir} (${err.message})`,
        severity: 'error',
      });
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        if (['node_modules', '.git', 'dist', 'coverage', '.tmc', '__pycache__', '.venv'].includes(entry.name)) {
          continue;
        }
        await walk(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (!SUPPORTED_EXTS.has(ext)) continue;

        try {
          const content = await fs.readFile(fullPath, 'utf-8');
          const relPath = path.relative(rootDir, fullPath);
          const lang = detectLanguage(fullPath);
          const result = convertSourceToTmc({ sourceText: content, filePath: relPath, language: lang });

          if (result.declarations.length > 0) {
            fileResults.push({
              filePath: relPath,
              language: lang,
              tmc: result.tmc,
              declarationCount: result.declarations.length,
              diagnostics: result.diagnostics,
            });
          }
        } catch (err: any) {
          diagnostics.push({
            code: 'FILE_READ_ERROR',
            message: `Failed to read file: ${fullPath} (${err.message})`,
            severity: 'error',
          });
        }
      }
    }
  }

  await walk(rootDir);

  const combinedTmc = fileResults
    .filter(f => f.tmc.trim().length > 0)
    .map(f => `// File: ${f.filePath} (${f.language})\n${f.tmc}`)
    .join('\n\n');

  return {
    rootDir,
    files: fileResults,
    tmc: combinedTmc,
    diagnostics,
  };
}
