import { describe, it, expect } from 'vitest';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import * as path from 'path';

import { buildAgentRegistry } from '../indexer/agentAliasBuilder.js';
import { saveAgentAliasRegistry, saveAgentNodeRegistry, saveAgentRepoIndex } from '../indexer/agentAliasStorage.js';
import { parseAgentOutput } from '../agents/agentOutputParser.js';
import { parseOpcodePatch, applyOpcodePatches } from '../patch/index.js';
import { EDIT_FIXTURE } from '../eval/tasks.js';

async function workspace(): Promise<{ dir: string; tmcDir: string }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'tmc-edit-outcome-'));
  const tmcDir = path.join(dir, '.tmc');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'service.ts'), EDIT_FIXTURE, 'utf-8');
  const reg = await buildAgentRegistry({ rootDir: dir , aliasScheme: 'letter' });
  await saveAgentAliasRegistry(tmcDir, reg.registry);
  await saveAgentNodeRegistry(tmcDir, reg.nodeRegistry);
  await saveAgentRepoIndex(tmcDir, reg.repoIndex);
  return { dir, tmcDir };
}

/**
 * The edit eval reported a failure for a patch that was correct. The harness
 * must not be able to report a mislabelled outcome: these tests pin the three
 * signals the report is built from, so a "0% pass" is always a real defect.
 */
describe('edit outcome labelling', () => {
  const PATCHES: Array<{ name: string; patch: string; mustContain: string }> = [
    {
      name: 'return expression swap',
      patch: "[A.F1.R1 expr=user === null ? '' : user.name]",
      mustContain: "'' : user.name",
    },
    {
      name: 'guard then keep return',
      patch: '[A.F3 +IF1 cond=n < 0 body="return 0"]',
      mustContain: 'if (n < 0) return 0;',
    },
    {
      name: 'conditional return expression',
      patch: "[A.F2.R1 expr=n === 0 ? 'none' : n + ' items']",
      mustContain: "n === 0 ? 'none'",
    },
  ];

  for (const c of PATCHES) {
    it(`applies cleanly and preserves the rest of the file: ${c.name}`, async () => {
      const { dir, tmcDir } = await workspace();
      try {
        const parsed = parseAgentOutput(`PATCH:\n\`\`\`tmc\n${c.patch}\n\`\`\``);
        expect(parsed.kind).toBe('patch');
        if (parsed.kind !== 'patch') return;

        const op = parseOpcodePatch(parsed.patch);
        expect(op.diagnostics.filter(d => d.severity === 'error')).toEqual([]);

        const applied = await applyOpcodePatches({ patches: op.patches, tmcDir, dryRun: false });
        // No diagnostics at all: an edit that cannot be applied cleanly must be
        // visible as a patch error, never as a silent partial write.
        expect(applied.diagnostics).toEqual([]);
        expect(applied.applied).toBeGreaterThan(0);

        const after = await readFile(path.join(dir, 'service.ts'), 'utf-8');
        expect(after).toContain(c.mustContain);
        // Regression signal: the untouched parts must survive.
        for (const intact of [
          'export interface User',
          'export function getUserName',
          'export function formatCount',
          'export function clampScore',
        ]) {
          expect(after).toContain(intact);
        }
        // And the file must remain parseable TypeScript.
        expect(after).not.toMatch(/if\s*\(\s*\)\s*\{/);
        expect(after).not.toMatch(/\{\s*;/);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  }

  it('reports a no-op patch as applied=0 rather than claiming success', async () => {
    const { tmcDir } = await workspace();
    const op = parseOpcodePatch('[A.F9.R1 expr=x]');
    const applied = await applyOpcodePatches({ patches: op.patches, tmcDir, dryRun: true });
    // Unknown alias must surface as a diagnostic.
    expect(applied.ok).toBe(false);
    expect(applied.applied).toBe(0);
  });
});
