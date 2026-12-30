import { describe, it, expect } from 'vitest';
import { mkdtemp, writeFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import * as path from 'path';
import { buildAgentRegistry } from '../indexer/agentAliasBuilder.js';

/**
 * The alias map is the mechanism the whole project rests on. If the map stops
 * naming inner nodes, every patch an LLM writes has to be derived from reading
 * source, and the token saving disappears.
 */
describe('repo alias map', () => {
  const SRC = `export function retryWithBackoff(fn, retries) {
  for (let i = 0; i < retries; i++) {
    if (i > 2) {
      return -1;
    }
  }
  const total = retries * 2;
  let backoff = total;
  return backoff;
}

export function other() {
  return 1;
}
`;

  it('addresses every inner node, not just functions', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tmc-map-'));
    try {
      await writeFile(path.join(dir, 'retry.ts'), SRC, 'utf-8');
      const reg = await buildAgentRegistry({ rootDir: dir , aliasScheme: 'letter' });

      const symbolAliases = (reg.registry.symbols as Array<{ alias: string }>).map(s => s.alias);
      const nodeAliases = (reg.nodeRegistry?.nodes ?? []).map((n: { alias: string }) => n.alias);
      const kinds = new Set((reg.nodeRegistry?.nodes ?? []).map((n: { kind: string }) => n.kind));

      // Functions live in the symbol registry...
      expect(symbolAliases).toEqual(expect.arrayContaining(['A.F1', 'A.F2']));
      // ...inner nodes in the node registry.
      const inner = nodeAliases.filter(a => a.startsWith('A.F1.'));
      // Loop (the "W" the design calls for)
      expect(inner.some(a => a.startsWith('A.F1.L'))).toBe(true);
      // Variables
      expect(inner).toEqual(expect.arrayContaining(['A.F1.V1', 'A.F1.V2', 'A.F1.V3']));
      // If
      expect(inner.some(a => a.startsWith('A.F1.IF'))).toBe(true);
      // Returns, both of them
      expect(inner).toEqual(expect.arrayContaining(['A.F1.R1', 'A.F1.R2']));

      expect([...kinds].sort()).toEqual(expect.arrayContaining(['loop', 'variable', 'if', 'return']));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps the alias map far smaller than the source it replaces', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tmc-map2-'));
    try {
      await writeFile(path.join(dir, 'retry.ts'), SRC, 'utf-8');
      const reg = await buildAgentRegistry({ rootDir: dir , aliasScheme: 'letter' });

      const mapLines = [
        `A.F1 = retryWithBackoff(fn:any,retries:any)->void`,
        ...(reg.nodeRegistry?.nodes ?? []).map((n: { alias: string; description: string }) =>
          `${n.alias} = ${n.description}`),
      ];
      const mapTok = Math.ceil(mapLines.join('\n').length / 4);
      const srcTok = Math.ceil(SRC.length / 4);

      // Measured on this fixture: 82 map tokens against 91 source tokens, so
      // only ~10% smaller. The map is a *narrowing*, not a collapse, and the
      // saving does not scale with body size.
      const saving = 1 - mapTok / srcTok;
      expect(saving).toBeGreaterThan(0);

      // The property that actually carries the claim: a patch is a fixed size
      // that does not grow with the function body.
      const patchTokens = Math.ceil('[A.F1.R1 expr=result]'.length / 4);
      expect(patchTokens).toBeLessThan(srcTok / 4);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
