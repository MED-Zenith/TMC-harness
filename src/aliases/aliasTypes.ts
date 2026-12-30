export interface FileAlias {
  alias: string;
  path: string;
}

export interface SymbolAlias {
  alias: string;
  name: string;
  kind: 'function' | 'class' | 'interface' | 'type' | 'variable' | 'import' | 'export';
  filePath: string;
  exported?: boolean | undefined;
  importedFrom?: string | undefined;
}

export interface AliasRegistry {
  fileAliases: Record<string, string>; // path -> alias
  symbolAliases: Record<string, string>; // uniqueKey (kind:name:filePath) -> alias
  files: FileAlias[];
  symbols: SymbolAlias[];
  nextFileId: number;
  nextSymbolId: number;
}
