import { describe, it, expect } from 'vitest';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import * as path from 'path';

import { buildAgentRegistry } from '../indexer/agentAliasBuilder.js';
import { saveAgentAliasRegistry, saveAgentNodeRegistry, saveAgentRepoIndex } from '../indexer/agentAliasStorage.js';
import { parseAgentOutput } from '../agents/agentOutputParser.js';
import { parseOpcodePatch, applyOpcodePatches } from '../patch/index.js';
import { EDIT_FIXTURE } from '../eval/tasks.js';

/**
 * The edit suite measured 0% while the model emitted obviously correct patches,
 * so the failure was in the harness: the check script imported the module under
 * a `.js` specifier, which nothing could resolve to `service.ts`.
 *
 * These tests pin the harness contract: the fixture indexes to predictable
 * aliases, the documented patches apply cleanly, and the unrelated parts of the
 * file survive. A 0% score is a harness bug until proven otherwise.
 */
describe('edit pipeline harness', () => {
  async function workspace(): Promise<{ dir: string; tmcDir: string }> {
    const dir = await mkdtemp(path.join(tmpdir(), 'tmc-edit-harness-'));
    const tmcDir = path.join(dir, '.tmc');
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'service.ts'), EDIT_FIXTURE, 'utf-8');
    const reg = await buildAgentRegistry({ rootDir: dir , aliasScheme: 'letter' });
    await saveAgentAliasRegistry(tmcDir, reg.registry);
    await saveAgentNodeRegistry(tmcDir, reg.nodeRegistry);
    await saveAgentRepoIndex(tmcDir, reg.repoIndex);
    return { dir, tmcDir };
  }

  it('indexes the fixture to the aliases the model was shown', async () => {
    const { dir, tmcDir } = await workspace();
    try {
      const aliases = JSON.parse(await readFile(path.join(tmcDir, 'aliases.json'), 'utf-8'));
      const sigs = aliases.symbols.map((s: { signature: string }) => s.signature).join('\n');
      expect(sigs).toContain('getUserName');
      expect(sigs).toContain('formatCount');
      expect(sigs).toContain('clampScore');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // The exact patches space-bunny-alpha produced during the edit eval.
  const CASES: Array<{ alias: string; patch: string; expectLine: string }> = [
    {
      alias: 'return expression swap',
      patch: "[A.F1.R1 expr=user === null ? '' : user.name]",
      expectLine: "user === null ? '' : user.name",
    },
    {
      alias: 'guard plus unchanged return',
      patch: '[A.F3 +IF1 cond=n < 0 body="return 0"]\n[A.F3.R1 expr=n]',
      expectLine: 'n < 0',
    },
    {
      alias: 'string-literal return',
      patch: "[A.F2 +IF1 cond=n == 0 body=\"return 'none'\"]\n[A.F2.R1 expr=n + ' items']",
      expectLine: "n == 0",
    },
  ];

  for (const c of CASES) {
    it(`applies the model patch: ${c.alias}`, async () => {
      const { dir, tmcDir } = await workspace();
      try {
        const parsed = parseAgentOutput(`PATCH:\n\`\`\`tmc\n${c.patch}\n\`\`\``);
        expect(parsed.kind).toBe('patch');
        if (parsed.kind !== 'patch') return;

        const op = parseOpcodePatch(parsed.patch);
        expect(op.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
        expect(op.patches.length).toBeGreaterThan(0);

        const applied = await applyOpcodePatches({ patches: op.patches, tmcDir, dryRun: false });
        expect(applied.diagnostics).toEqual([]);
        expect(applied.ok).toBe(true);
        expect(applied.applied).toBeGreaterThan(0);

        const after = await readFile(path.join(dir, 'service.ts'), 'utf-8');
        expect(after).toContain(c.expectLine);
        // The patch must not damage the rest of the file.
        expect(after).toContain('export interface User');
        expect(after).toContain('export function getUserName');
        expect(after).toContain('export function formatCount');
        expect(after).toContain('export function clampScore');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  }
});
