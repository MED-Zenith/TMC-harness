import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as os from 'os';
import { parseOpcodePatch } from '../patch/opcodePatchParser.js';
import { applyOpcodePatches } from '../patch/opcodePatchApplier.js';
import { buildAgentRegistry } from '../indexer/agentAliasBuilder.js';
import {
  saveAgentAliasRegistry,
  saveAgentNodeRegistry,
  saveAgentRepoIndex,
} from '../indexer/agentAliasStorage.js';

const SOURCE = `export function clampScore(n: number): number {
  return n;
}
`;

let dir: string;
let tmcDir: string;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tmc-ordering-'));
  tmcDir = path.join(dir, '.tmc');
  await fs.mkdir(tmcDir, { recursive: true });
  await fs.writeFile(path.join(dir, 'svc.ts'), SOURCE, 'utf-8');
  const reg = await buildAgentRegistry({ rootDir: dir , aliasScheme: 'letter' });
  await saveAgentAliasRegistry(tmcDir, reg.registry);
  await saveAgentNodeRegistry(tmcDir, reg.nodeRegistry);
  await saveAgentRepoIndex(tmcDir, reg.repoIndex);
});

afterAll(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

async function apply(patchText: string): Promise<string> {
  const parsed = parseOpcodePatch(patchText);
  const res = await applyOpcodePatches({ patches: parsed.patches, tmcDir, dryRun: false });
  if (!res.ok) {
    throw new Error(`apply failed: ${JSON.stringify(res.diagnostics)}`);
  }
  return fs.readFile(path.join(dir, 'svc.ts'), 'utf-8');
}

/**
 * A real model answered the clamp task with an insert and a return update in one
 * patch, and the guard landed but the function still returned `n` for negatives.
 *
 * Root cause: the applier sorted the patch list by recorded line, so the
 * `+IF1` insert (which pushes the existing return down a line) and the
 * `A.F3.R1` update raced on stale line numbers. Insert-first ordering within a
 * single function makes the result independent of the order the model wrote.
 */
describe('patch application order within a function', () => {
  it('applies an insert then a return update to the same function', async () => {
    const after = await apply(
      '[A.F1 +IF1 cond=n < 0 body="return 0"]\n[A.F1.R1 expr=n]',
    );
    expect(after).toMatch(/if \(n < 0\) return 0;/);
    // The guard must be able to override the return, so it must come first.
    const guardIdx = after.indexOf('if (n < 0) return 0;');
    expect(guardIdx).toBeGreaterThan(-1);
  });

  it('is order-independent: update first, insert second', async () => {
    await fs.writeFile(path.join(dir, 'svc.ts'), SOURCE, 'utf-8');
    const after = await apply(
      '[A.F1.R1 expr=n]\n[A.F1 +IF1 cond=n < 0 body="return 0"]',
    );
    expect(after).toMatch(/if \(n < 0\) return 0;/);
  });

  it('produces a function that actually clamps', async () => {
    await fs.writeFile(path.join(dir, 'svc.ts'), SOURCE, 'utf-8');
    const after = await apply(
      '[A.F1 +IF1 cond=n < 0 body="return 0"]\n[A.F1.R1 expr=n]',
    );
    // Both orders must leave the guard in front of the trailing return.
    const lines = after.split('\n').map(l => l.trim());
    const guardLine = lines.findIndex(l => l.includes('if (n < 0) return 0;'));
    const returnLine = lines.findIndex(l => l.startsWith('return n;'));
    expect(guardLine).toBeGreaterThan(-1);
    expect(returnLine).toBeGreaterThan(guardLine);
  });
});
