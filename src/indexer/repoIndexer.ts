import { Project } from 'ts-morph';
import type { AliasRegistry } from '../aliases/aliasTypes.js';
import { createAliasRegistry, getOrCreateFileAlias, getOrCreateSymbolAlias } from '../aliases/aliasRegistry.js';
import { scanFiles } from './fileScanner.js';
import { loadAliasRegistry, saveAliasRegistry } from '../aliases/persist.js';
import type { Diagnostic } from '../core/diagnostics.js';
import * as path from 'path';

export interface IndexRepoOptions {
  rootDir: string;
  registryPath?: string;
  existingRegistry?: AliasRegistry;
  save?: boolean;
}

export interface IndexRepoResult {
  files: string[];
  symbols: string[];
  registry: AliasRegistry;
  diagnostics: Diagnostic[];
}

export async function indexRepo(options: IndexRepoOptions): Promise<IndexRepoResult> {
  const diagnostics: Diagnostic[] = [];
  const rootDir = path.resolve(options.rootDir);

  let registry = options.existingRegistry;
  if (!registry && options.registryPath) {
    registry = await loadAliasRegistry(options.registryPath);
  }
  if (!registry) {
    registry = createAliasRegistry();
  }

  let scanned: string[] = [];
  try {
    scanned = await scanFiles(rootDir);
  } catch (err: any) {
    diagnostics.push({
      code: 'SCAN_ERROR',
      message: err.message || String(err),
      severity: 'error',
    });
    return { files: [], symbols: [], registry, diagnostics };
  }

  const project = new Project({
    compilerOptions: { allowJs: true },
  });

  const fileAliases: string[] = [];
  const symbolAliases: string[] = [];

  for (const relPath of scanned) {
    const fullPath = path.join(rootDir, relPath);
    const fileAlias = getOrCreateFileAlias(registry, relPath);
    fileAliases.push(fileAlias);

    const sourceFile = project.addSourceFileAtPath(fullPath);

    sourceFile.getFunctions().forEach(f => {
      const name = f.getName();
      if (name) {
        const symbolAlias = getOrCreateSymbolAlias(registry, name, 'function', relPath, {
          exported: f.isExported(),
        });
        symbolAliases.push(symbolAlias);
      }
    });

    sourceFile.getClasses().forEach(c => {
      const name = c.getName();
      if (name) {
        const symbolAlias = getOrCreateSymbolAlias(registry, name, 'class', relPath, {
          exported: c.isExported(),
        });
        symbolAliases.push(symbolAlias);
      }
    });

    sourceFile.getInterfaces().forEach(i => {
      const name = i.getName();
      if (name) {
        const symbolAlias = getOrCreateSymbolAlias(registry, name, 'interface', relPath, {
          exported: i.isExported(),
        });
        symbolAliases.push(symbolAlias);
      }
    });

    sourceFile.getTypeAliases().forEach(t => {
      const name = t.getName();
      if (name) {
        const symbolAlias = getOrCreateSymbolAlias(registry, name, 'type', relPath, {
          exported: t.isExported(),
        });
        symbolAliases.push(symbolAlias);
      }
    });

    sourceFile.getVariableDeclarations().forEach(v => {
      const name = v.getName();
      if (name) {
        const isExported = v.getVariableStatement()?.isExported() || false;
        const symbolAlias = getOrCreateSymbolAlias(registry, name, 'variable', relPath, {
          exported: isExported,
        });
        symbolAliases.push(symbolAlias);
      }
    });

    sourceFile.getImportDeclarations().forEach(imp => {
      const moduleSpecifier = imp.getModuleSpecifierValue();
      imp.getNamedImports().forEach(named => {
        const name = named.getName();
        const symbolAlias = getOrCreateSymbolAlias(registry, name, 'import', relPath, {
          importedFrom: moduleSpecifier,
        });
        symbolAliases.push(symbolAlias);
      });
      const defaultImport = imp.getDefaultImport();
      if (defaultImport) {
        const name = defaultImport.getText();
        const symbolAlias = getOrCreateSymbolAlias(registry, name, 'import', relPath, {
          importedFrom: moduleSpecifier,
        });
        symbolAliases.push(symbolAlias);
      }
    });

    sourceFile.getExportDeclarations().forEach(exp => {
      exp.getNamedExports().forEach(named => {
        const name = named.getName();
        const symbolAlias = getOrCreateSymbolAlias(registry, name, 'export', relPath);
        symbolAliases.push(symbolAlias);
      });
    });
  }

  if (options.save && options.registryPath) {
    try {
      await saveAliasRegistry(options.registryPath, registry);
    } catch (err: any) {
      diagnostics.push({
        code: 'SAVE_ERROR',
        message: err.message || String(err),
        severity: 'error',
      });
    }
  }

  return {
    files: fileAliases,
    symbols: symbolAliases,
    registry,
    diagnostics,
  };
}
