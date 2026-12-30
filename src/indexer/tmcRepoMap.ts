import fs from 'fs';
import path from 'path';
import { convertSourceToTmc, detectLanguage } from '../converter/polyglotConverter.js';
import { parse } from '../parser/parser.js';

export interface RepoMapOptions {
  rootDir: string;
  maxFiles?: number;
  excludePatterns?: string[];
}

/**
 * Source extensions the repo map can actually convert.
 *
 * `detectLanguage` falls back to `typescript` for every unknown extension,
 * so a truthiness check on its result is always true and would sweep in
 * `.md`, `.json`, `.lock`, images, etc. Filter on the extension instead.
 */
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.go']);

function isIndexableSourceFile(fileName: string): boolean {
  const ext = path.extname(fileName).toLowerCase();
  if (!SOURCE_EXTENSIONS.has(ext)) return false;
  if (fileName.endsWith('.d.ts') || fileName.endsWith('.test.ts')) return false;
  return true;
}

export interface RepoMapResult {
  repoMap: string;
  filesIndexed: number;
  symbolsIndexed: number;
  rawChars: number;
  repoMapChars: number;
  compressionRatio: number;
}

export async function generateTmcRepoMap(options: RepoMapOptions): Promise<RepoMapResult> {
  const root = path.resolve(options.rootDir);
  const maxFiles = options.maxFiles ?? 200;
  const excludes = options.excludePatterns ?? ['node_modules', 'dist', '.git', 'temp_', 'coverage', '.tmc'];

  const matchedFiles: string[] = [];

  function walk(dir: string) {
    if (matchedFiles.length >= maxFiles) return;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const ent of entries) {
      if (matchedFiles.length >= maxFiles) break;
      const fullPath = path.join(dir, ent.name);
      const relPath = path.relative(root, fullPath).replace(/\\/g, '/');

      if (excludes.some(ex => relPath.includes(ex) || ent.name === ex)) continue;

      if (ent.isDirectory()) {
        walk(fullPath);
      } else if (ent.isFile()) {
        if (isIndexableSourceFile(ent.name)) {
          matchedFiles.push(fullPath);
        }
      }
    }
  }

  walk(root);

  let rawTotalChars = 0;
  let totalSymbols = 0;
  const fileSummaries: string[] = [];

  for (const filePath of matchedFiles) {
    let source = '';
    try {
      source = fs.readFileSync(filePath, 'utf8');
    } catch {
      continue;
    }

    rawTotalChars += source.length;
    const rel = path.relative(root, filePath).replace(/\\/g, '/');
    const lang = detectLanguage(filePath);

    const conv = convertSourceToTmc({ sourceText: source, filePath, language: lang });
    if (!conv.tmc.trim()) continue;

    const ast = parse(conv.tmc);
    const skeletons: string[] = [];

    for (const node of ast.nodes) {
      totalSymbols++;
      if (node.type === 'interface') {
        const props = node.properties.map(p => `${p.name}:${p.propType}`).join('; ');
        skeletons.push(`intf ${node.name} { ${props} }`);
      } else if (node.type === 'typeAlias') {
        skeletons.push(`type ${node.name} = ${node.targetType};`);
      } else if (node.type === 'function') {
        const params = node.parameters.map(p => `${p.name}:${p.paramType}`).join(', ');
        const ret = node.returnType && node.returnType !== 'void' ? `: ${node.returnType}` : '';
        skeletons.push(`fn ${node.name}(${params})${ret};`);
      } else if (node.type === 'class') {
        const methodSigs = node.methods.map(m => {
          const vis = m.visibility ? `${m.visibility.slice(0, 3)} ` : 'pub ';
          const stat = m.isStatic ? 'stat ' : '';
          const params = m.parameters.map(p => `${p.name}:${p.paramType}`).join(', ');
          const ret = m.returnType && m.returnType !== 'void' ? `: ${m.returnType}` : '';
          return `${vis}${stat}${m.name}(${params})${ret};`;
        }).join(' ');
        skeletons.push(`class ${node.name} { ${methodSigs} }`);
      }
    }

    if (skeletons.length > 0) {
      fileSummaries.push(`// @${rel}\n${skeletons.join('\n')}`);
    }
  }

  const repoMap = fileSummaries.join('\n\n');
  const repoMapChars = repoMap.length;
  const compressionRatio = rawTotalChars > 0 ? (1 - (repoMapChars / rawTotalChars)) * 100 : 0;

  return {
    repoMap,
    filesIndexed: matchedFiles.length,
    symbolsIndexed: totalSymbols,
    rawChars: rawTotalChars,
    repoMapChars,
    compressionRatio: Number(compressionRatio.toFixed(1))
  };
}
