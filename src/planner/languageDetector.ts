import type { FileKind, LanguageKind } from './fileKinds.js';

export function normalizePathForPlanner(filePath: string): string {
  if (!filePath) return '';
  return filePath.replace(/\\/g, '/');
}

export function detectFileKind(filePath: string): FileKind {
  if (!filePath) return 'unknown';
  const normalized = normalizePathForPlanner(filePath).toLowerCase();

  if (normalized.endsWith('.patch.tmc')) {
    return 'tmc-patch';
  }
  if (normalized.endsWith('.tmc')) {
    return 'tmc-source';
  }
  if (normalized.endsWith('.tsx')) {
    return 'tsx';
  }
  if (normalized.endsWith('.ts')) {
    return 'typescript';
  }
  if (normalized.endsWith('.jsx')) {
    return 'jsx';
  }
  if (normalized.endsWith('.js') || normalized.endsWith('.cjs') || normalized.endsWith('.mjs')) {
    return 'javascript';
  }
  if (normalized.endsWith('.html') || normalized.endsWith('.htm')) {
    return 'html';
  }
  if (normalized.endsWith('.css')) {
    return 'css';
  }
  if (normalized.endsWith('.py')) {
    return 'python';
  }
  if (normalized.endsWith('.go')) {
    return 'go';
  }
  if (normalized.endsWith('.cs')) {
    return 'csharp';
  }
  if (normalized.endsWith('.java')) {
    return 'java';
  }
  if (normalized.endsWith('.md')) {
    return 'markdown';
  }
  if (normalized.endsWith('.json')) {
    return 'json';
  }
  if (normalized.endsWith('.txt')) {
    return 'text';
  }
  return 'unknown';
}

export function detectLanguageKind(filePath: string): LanguageKind {
  const kind = detectFileKind(filePath);
  if (kind === 'tmc-source' || kind === 'tmc-patch') {
    return 'tmc';
  }
  return kind as LanguageKind;
}

export function isTmcSourceFile(filePath: string): boolean {
  return detectFileKind(filePath) === 'tmc-source';
}

export function isTmcPatchFile(filePath: string): boolean {
  return detectFileKind(filePath) === 'tmc-patch';
}

export function isTypeScriptOutputFile(filePath: string): boolean {
  const kind = detectFileKind(filePath);
  return kind === 'typescript' || kind === 'tsx' || kind === 'javascript' || kind === 'jsx';
}
