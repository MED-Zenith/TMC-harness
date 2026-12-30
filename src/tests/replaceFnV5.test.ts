import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as os from 'os';
import { parseOpcodePatch } from '../patch/opcodePatchParser.js';
import { applyOpcodePatches } from '../patch/opcodePatchApplier.js';
import { buildAgentRegistry } from '../indexer/agentAliasBuilder.js';
import { saveAgentAliasRegistry, saveAgentNodeRegistry, saveAgentRepoIndex } from '../indexer/agentAliasStorage.js';
import { buildLayeredRepoMap, saveFolderNumbering } from '../indexer/layeredRepoMap.js';

let tmpDir: string;
beforeAll(async () => { tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tmc-replace-v5-')); });
afterAll(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });

const SRC = `export function clampValue(x: number, lo: number, hi: number): number {
  let r = x;
  if (x < lo) { r = lo; }
  if (x > hi) { r = hi; }
  return r;
}

export function projectOrderCharge(basePrice: number, qty: number, rate: number): number {
  const sub = basePrice * qty;
  return sub + sub * rate / 100;
}
`;

describe('v5 +P 1/orderService.ts.F2 (numbered address)', () => {
  it('parses the v5 address into replace_fn with numberedFile', () => {
    const res = parseOpcodePatch(`+P\n1/charge.ts.F2\n#1\n  projectOrderCharge(basePrice:n,qty:n,rate:n)->n\n  R (basePrice * qty) * 2`);
    const p: any = res.patches[0];
    expect(p.kind).toBe('replace_fn');
    expect(p.numberedFile).toBe('1/charge.ts');
    expect(p.fnIndex).toBe(2);
    expect(res.diagnostics).toEqual([]);
  });

  it('applies +P 1/charge.ts.F2: replaces F2 with the block body', async () => {
    const dir = path.join(tmpDir, 'proj');
    await fs.mkdir(path.join(dir, 'src'), { recursive: true });
    await fs.writeFile(path.join(dir, 'src', 'charge.ts'), SRC, 'utf-8');
    const built = await buildAgentRegistry({ rootDir: dir });
    await saveAgentAliasRegistry(path.join(dir, '.tmc'), built.registry);
    await saveAgentNodeRegistry(path.join(dir, '.tmc'), built.nodeRegistry);
    await saveAgentRepoIndex(path.join(dir, '.tmc'), built.repoIndex);
    // folder numbering (v5): src=1 (only folder)
    const map = await buildLayeredRepoMap(dir);
    expect(map.folderNumbers?.byPath['src']).toBe('1');
    await saveFolderNumbering(dir, map.folderNumbers!);

    const patch = parseOpcodePatch(`+P\n1/charge.ts.F2\n#1\n  projectOrderCharge(basePrice:n,qty:n,rate:n)->n\n  R (basePrice * qty) * 2`);
    const res = await applyOpcodePatches({ patches: patch.patches, tmcDir: path.join(dir, '.tmc') });
    expect(res.diagnostics).toEqual([]);
    expect(res.ok).toBe(true);
    const after = await fs.readFile(path.join(dir, 'src', 'charge.ts'), 'utf-8');
    expect(after).toContain('clampValue');
    expect(after).not.toContain('sub + sub * rate / 100');
  });

  it('unknown folder number -> UNKNOWN_FOLDER', async () => {
    const dir = path.join(tmpDir, 'proj2');
    await fs.mkdir(path.join(dir, 'src'), { recursive: true });
    await fs.writeFile(path.join(dir, 'src', 'charge.ts'), SRC, 'utf-8');
    const built = await buildAgentRegistry({ rootDir: dir });
    await saveAgentAliasRegistry(path.join(dir, '.tmc'), built.registry);
    await saveAgentNodeRegistry(path.join(dir, '.tmc'), built.nodeRegistry);
    await saveAgentRepoIndex(path.join(dir, '.tmc'), built.repoIndex);
    const patch = parseOpcodePatch('+P\n9/charge.ts.F1\n#1\n  x()->n\n  R 1');
    const res = await applyOpcodePatches({ patches: patch.patches, tmcDir: path.join(dir, '.tmc') });
    expect(res.ok).toBe(false);
    expect(res.diagnostics.some(d => d.code === 'UNKNOWN_FOLDER')).toBe(true);
  });
});
