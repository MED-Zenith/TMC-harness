import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as os from 'os';
import { parseOpcodePatch } from '../patch/opcodePatchParser.js';
import { applyOpcodePatches } from '../patch/opcodePatchApplier.js';
import { buildAgentRegistry } from '../indexer/agentAliasBuilder.js';
import { saveAgentAliasRegistry, saveAgentNodeRegistry, saveAgentRepoIndex } from '../indexer/agentAliasStorage.js';

let tmpDir: string;

beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tmc-replace-fn-'));
});
afterAll(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

const SRC = `export function clampValue(x: number, lo: number, hi: number): number {
  let r = x;
  if (x < lo) {
    r = lo;
  }
  if (x > hi) {
    r = hi;
  }
  return r;
}

export function projectOrderCharge(basePrice: number, qty: number, rate: number): number {
  const sub = basePrice * qty;
  return sub + sub * rate / 100;
}
`;

describe('v4 +P A1.F1 replace_fn', () => {
  it('parses +P / A1.F1 / body into a replace_fn patch', () => {
    const res = parseOpcodePatch(`+P\nA1.F2\nD=projectOrderCharge\nD1\nD1.2=basePrice:number\nD1.2=qty:number\nD1.2=rate:number\nD5.1=(basePrice * qty) * 2`);
    const p: any = res.patches[0];
    expect(p.kind).toBe('replace_fn');
    expect(p.fileAlias).toBe('A1');
    expect(p.fnIndex).toBe(2);
    expect(p.dsl).toContain('D5.1=');
    expect(res.diagnostics).toEqual([]);
  });

  it('applies +P A1.F2: replaces the existing function body, keeps the rest', async () => {
    const dir = path.join(tmpDir, 'proj1');
    await fs.mkdir(path.join(dir, 'src'), { recursive: true });
    await fs.writeFile(path.join(dir, 'src', 'charge.ts'), SRC, 'utf-8');
    const built = await buildAgentRegistry({ rootDir: dir });
    // file alias is the numbered scheme A1..
    const tsEntry = built.registry.files.find(f => f.path === 'src/charge.ts')!;
    expect(tsEntry.alias).toMatch(/^[A-Z][1-9]$/);
    await saveAgentAliasRegistry(path.join(dir, '.tmc'), built.registry);
    await saveAgentNodeRegistry(path.join(dir, '.tmc'), built.nodeRegistry);
    await saveAgentRepoIndex(path.join(dir, '.tmc'), built.repoIndex);

    const alias = tsEntry.alias;
    const fnSyms = built.registry.symbols.filter(s => s.fileAlias === alias && s.kind === 'function');
    expect(fnSyms.length).toBe(2);
    const target = fnSyms.find(s => s.alias.endsWith('.F2'))!;
    expect(target.name).toBe('projectOrderCharge');

    const patch = parseOpcodePatch(`+P\n${alias}.F2\nD=projectOrderCharge\nD1\nD1.2=basePrice:number\nD1.2=qty:number\nD1.2=rate:number\nD5.1=(basePrice * qty) * 2`);
    expect(patch.diagnostics).toEqual([]);
    const res = await applyOpcodePatches({ patches: patch.patches, tmcDir: path.join(dir, '.tmc') });
    expect(res.diagnostics).toEqual([]);
    expect(res.ok).toBe(true);
    const after = await fs.readFile(path.join(dir, 'src', 'charge.ts'), 'utf-8');
    // first function untouched; second function replaced (body now returns (basePrice * qty) * 2)
    expect(after).toContain('clampValue');
    // generated code: sub * rate / 100 term gone, body now the new expression
    expect(after).toContain('return basePrice * qty * 2;');
    expect(after).not.toContain('sub + sub * rate / 100');
  });

  it('rejects +P on a non-existent function with UNKNOWN_FUNCTION (never adds)', async () => {
    const dir = path.join(tmpDir, 'proj2');
    await fs.mkdir(path.join(dir, 'src'), { recursive: true });
    await fs.writeFile(path.join(dir, 'src', 'charge.ts'), SRC, 'utf-8');
    const built = await buildAgentRegistry({ rootDir: dir });
    await saveAgentAliasRegistry(path.join(dir, '.tmc'), built.registry);
    await saveAgentNodeRegistry(path.join(dir, '.tmc'), built.nodeRegistry);
    await saveAgentRepoIndex(path.join(dir, '.tmc'), built.repoIndex);
    const alias = built.registry.files.find(f => f.path === 'src/charge.ts')!.alias;
    const patch = parseOpcodePatch(`+P\n${alias}.F9\nD=ghost\nD1\nD5.1=1`);
    const res = await applyOpcodePatches({ patches: patch.patches, tmcDir: path.join(dir, '.tmc') });
    expect(res.ok).toBe(false);
    expect(res.diagnostics.some(d => d.code === 'UNKNOWN_FUNCTION')).toBe(true);
    const after = await fs.readFile(path.join(dir, 'src', 'charge.ts'), 'utf-8');
    expect(after).toBe(SRC);
  });
});
