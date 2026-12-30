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

let dir: string;
let tmcDir: string;

const SOURCE = `export function clampScore(n: number): number {
  return n;
}
`;

async function applyOne(patchText: string): Promise<{ ok: boolean; diagnostics: unknown[]; source: string }> {
  const parsed = parseOpcodePatch(patchText);
  const res = await applyOpcodePatches({ patches: parsed.patches, tmcDir, dryRun: false });
  return {
    ok: res.ok,
    diagnostics: res.diagnostics,
    source: await fs.readFile(path.join(dir, 'svc.ts'), 'utf-8'),
  };
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tmc-insertnode-'));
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

describe('insert_node +IF', () => {
  it('turns a return body into an early return, not a nested block', async () => {
    // A nested `if { return }` before the existing return is dead code, so the
    // guard has to become an early return.
    const r = await applyOne('[A.F1 +IF1 cond=n < 0 body="return 0"]');
    expect(r.diagnostics).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.source).toMatch(/if \(n < 0\) return 0;/);
    expect(r.source).not.toMatch(/if \(n < 0\) \{\s*return 0;\s*\}/);
  });

  it('keeps a non-return body as a block', async () => {
    const r = await applyOne('[A.F1 +IF1 cond=n > 0 body="console.log(n)"]');
    expect(r.diagnostics).toEqual([]);
    expect(r.source).toMatch(/if \(n > 0\) \{\s*console\.log\(n\);\s*\}/);
  });

  it('rejects a missing condition instead of writing `if ()`', () => {
    // Caught at parse time, so nothing is ever written.
    const r = parseOpcodePatch('[A.F1 +IF1 body="return 0"]');
    expect(r.patches).toHaveLength(0);
    expect(r.diagnostics.some(d => d.message.includes('cond'))).toBe(true);
  });

  it('rejects a missing body', () => {
    const r = parseOpcodePatch('[A.F1 +IF1 cond=n < 0]');
    expect(r.patches).toHaveLength(0);
    expect(r.diagnostics.some(d => d.message.includes('body'))).toBe(true);
  });

  it('refuses while/loop rather than silently emitting an if', async () => {
    // Regression: `+W1`/`+L1` were accepted and applied as `if`, changing the
    // meaning of the patch while reporting success.
    const r = await applyOne('[A.F1 +W1 cond="i < 10" body="console.log(i)"]');
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r.diagnostics)).toContain('UNSUPPORTED_OPERATION');
  });
});
