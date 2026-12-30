import { promises as fs } from 'fs';
import * as path from 'path';
import type { AliasRegistry } from './aliasTypes.js';
import { createAliasRegistry } from './aliasRegistry.js';

export async function loadAliasRegistry(filePath: string): Promise<AliasRegistry> {
  try {
    const content = await fs.readFile(filePath, 'utf-8');
    const parsed = JSON.parse(content);
    
    if (
      parsed &&
      typeof parsed.fileAliases === 'object' &&
      typeof parsed.symbolAliases === 'object' &&
      Array.isArray(parsed.files) &&
      Array.isArray(parsed.symbols) &&
      typeof parsed.nextFileId === 'number' &&
      typeof parsed.nextSymbolId === 'number'
    ) {
      return parsed as AliasRegistry;
    }
    
    return createAliasRegistry();
  } catch {
    return createAliasRegistry();
  }
}

export async function saveAliasRegistry(filePath: string, registry: AliasRegistry): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(registry, null, 2), 'utf-8');
}
