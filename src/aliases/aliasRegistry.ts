import type { AliasRegistry } from './aliasTypes.js';

export function createAliasRegistry(): AliasRegistry {
  return {
    fileAliases: {},
    symbolAliases: {},
    files: [],
    symbols: [],
    nextFileId: 1,
    nextSymbolId: 1,
  };
}

export function formatFileAlias(id: number): string {
  return `F${String(id).padStart(3, '0')}`;
}

export function formatSymbolAlias(id: number): string {
  return `S${String(id).padStart(3, '0')}`;
}

export function getOrCreateFileAlias(registry: AliasRegistry, filePath: string): string {
  const normalizedPath = filePath.replace(/\\/g, '/');
  const existing = registry.fileAliases[normalizedPath];
  if (existing) return existing;

  const alias = formatFileAlias(registry.nextFileId);
  registry.nextFileId++;
  registry.fileAliases[normalizedPath] = alias;
  registry.files.push({ alias, path: normalizedPath });
  return alias;
}

export function getOrCreateSymbolAlias(
  registry: AliasRegistry,
  name: string,
  kind: 'function' | 'class' | 'interface' | 'type' | 'variable' | 'import' | 'export',
  filePath: string,
  opts?: { exported?: boolean; importedFrom?: string }
): string {
  const normalizedPath = filePath.replace(/\\/g, '/');
  const uniqueKey = `${kind}:${name}:${normalizedPath}`;
  const existing = registry.symbolAliases[uniqueKey];
  if (existing) return existing;

  const alias = formatSymbolAlias(registry.nextSymbolId);
  registry.nextSymbolId++;
  registry.symbolAliases[uniqueKey] = alias;
  registry.symbols.push({
    alias,
    name,
    kind,
    filePath: normalizedPath,
    exported: opts?.exported,
    importedFrom: opts?.importedFrom,
  });
  return alias;
}
