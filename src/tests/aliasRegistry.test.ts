import { describe, it, expect } from 'vitest';
import { createAliasRegistry, getOrCreateFileAlias, getOrCreateSymbolAlias } from '../aliases/aliasRegistry.js';

describe('Alias Registry', () => {
  it('should generate file alias deterministically', () => {
    const registry = createAliasRegistry();
    const f1 = getOrCreateFileAlias(registry, 'src/a.ts');
    const f2 = getOrCreateFileAlias(registry, 'src/b.ts');
    const f1Again = getOrCreateFileAlias(registry, 'src/a.ts');

    expect(f1).toBe('F001');
    expect(f2).toBe('F002');
    expect(f1Again).toBe('F001');
  });

  it('should generate symbol alias deterministically', () => {
    const registry = createAliasRegistry();
    const s1 = getOrCreateSymbolAlias(registry, 'createUser', 'function', 'src/a.ts');
    const s2 = getOrCreateSymbolAlias(registry, 'User', 'interface', 'src/b.ts');
    const s1Again = getOrCreateSymbolAlias(registry, 'createUser', 'function', 'src/a.ts');

    expect(s1).toBe('S001');
    expect(s2).toBe('S002');
    expect(s1Again).toBe('S001');
  });
});
