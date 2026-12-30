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

const JAVA_SOURCE = `public class TmcGenerated {
    public static double clampScore(double n) {
        double result = n;
        if (n > 100) {
            result = 100;
        }
        return result;
    }
    public static int countDigits(int n) {
        int count = 0;
        for (int i = 0; i < n; i++) {
            count = count + 1;
        }
        return count;
    }
}
`;

const CS_SOURCE = `public static class TmcGenerated {
    public static double ClampScore(double n) {
        double result = n;
        if (n > 100) {
            result = 100;
        }
        return result;
    }
    public static int CountDigits(int n) {
        int count = 0;
        for (int i = 0; i < n; i++) {
            count = count + 1;
        }
        return count;
    }
}
`;

interface LangCtx {
  dir: string;
  tmcDir: string;
  fileName: string;
}

const roots: string[] = [];

async function setup(fileName: string, source: string): Promise<LangCtx> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tmc-jvmpatch-'));
  roots.push(dir);
  const tmcDir = path.join(dir, '.tmc');
  await fs.mkdir(tmcDir, { recursive: true });
  await fs.writeFile(path.join(dir, fileName), source, 'utf-8');
  const reg = await buildAgentRegistry({ rootDir: dir , aliasScheme: 'letter' });
  await saveAgentAliasRegistry(tmcDir, reg.registry);
  await saveAgentNodeRegistry(tmcDir, reg.nodeRegistry);
  await saveAgentRepoIndex(tmcDir, reg.repoIndex);
  return { dir, tmcDir, fileName };
}

let java: LangCtx;
let cs: LangCtx;

beforeAll(async () => {
  java = await setup('TmcGenerated.java', JAVA_SOURCE);
  cs = await setup('TmcGenerated.cs', CS_SOURCE);
});

afterAll(async () => {
  for (const r of roots) {
    await fs.rm(r, { recursive: true, force: true });
  }
});

async function applyOne(ctx: LangCtx, patchText: string): Promise<{ ok: boolean; diagnostics: unknown[]; source: string }> {
  const parsed = parseOpcodePatch(patchText);
  const res = await applyOpcodePatches({ patches: parsed.patches, tmcDir: ctx.tmcDir, dryRun: false });
  return {
    ok: res.ok,
    diagnostics: res.diagnostics,
    source: await fs.readFile(path.join(ctx.dir, ctx.fileName), 'utf-8'),
  };
}

for (const [label, ctx, cls] of [
  ['Java', () => java, 'clampScore'],
  ['C#', () => cs, 'ClampScore'],
] as const) {
  describe(`${label} opcode patch apply`, () => {
    it('indexes methods and nodes with A.F aliases', async () => {
      const c = ctx();
      const aliasRaw = await fs.readFile(path.join(c.tmcDir, 'aliases.json'), 'utf-8');
      expect(aliasRaw).toContain(cls);
      const nodesRaw = await fs.readFile(path.join(c.tmcDir, 'nodes.json'), 'utf-8');
      expect(nodesRaw).toContain('A.F1.R1');
      expect(nodesRaw).toContain('A.F1.IF1');
      expect(nodesRaw).toContain('A.F1.V1');
      expect(nodesRaw).toContain('A.F2.L1');
    });

    it('updates a return expression', async () => {
      const r = await applyOne(ctx(), '[A.F1.R1 expr="result * 2"]');
      expect(r.diagnostics).toEqual([]);
      expect(r.ok).toBe(true);
      expect(r.source).toMatch(/return result \* 2;/);
    });

    it('updates a variable initializer keeping the declaration', async () => {
      const r = await applyOne(ctx(), '[A.F1.V1 expr="n + 1"]');
      expect(r.ok).toBe(true);
      expect(r.source).toMatch(/double result = n \+ 1;/);
    });

    it('rewrites the trailing return via update_function', async () => {
      const r = await applyOne(ctx(), '[A.F1 ret="n / 2"]');
      expect(r.ok).toBe(true);
      expect(r.source).toMatch(/return n \/ 2;/);
    });

    it('inserts a statement before the trailing return', async () => {
      const r = await applyOne(ctx(), '[A.F2 +STMT "count = 5"]');
      expect(r.ok).toBe(true);
      const s = r.source;
      const stmtPos = s.indexOf('count = 5;');
      const returnPos = s.lastIndexOf('return count;');
      expect(stmtPos).toBeGreaterThan(-1);
      expect(returnPos).toBeGreaterThan(stmtPos);
    });

    it('inserts an early-return guard as the first statement', async () => {
      const r = await applyOne(ctx(), '[A.F2 +IF1 cond="n < 0" body="return 0"]');
      expect(r.ok).toBe(true);
      const s = r.source;
      expect(s).toMatch(/if \(n < 0\) \{\s*return 0;\s*\}/);
      const ifPos = s.indexOf('if (n < 0)');
      const countPos = s.indexOf('int count = 0;');
      expect(ifPos).toBeGreaterThan(-1);
      expect(ifPos).toBeLessThan(countPos);
    });

    it('deletes a single-line statement', async () => {
      const r = await applyOne(ctx(), '(A.F1.V1)');
      expect(r.ok).toBe(true);
      expect(r.source).not.toMatch(/double result = /);
    });
  });
}

// The TMC code generators emit Allman braces (opening brace on the line after
// the signature). Regression guard: the JVM indexer must still publish the
// A.F1 symbol contract and statement nodes for that layout.
const JAVA_ALLMAN_SOURCE = `public class TmcGenerated
{
    public static double addScaled(double a, double b)
    {
        return 2 * a - 4 * b - 9;
    }
}
`;

describe('Java Allman-brace indexing', () => {
  let allman: LangCtx;

  beforeAll(async () => {
    allman = await setup('TmcGeneratedAllman.java', JAVA_ALLMAN_SOURCE);
  });

  it('indexes Allman methods as A.F aliases with return nodes', async () => {
    const aliasRaw = await fs.readFile(path.join(allman.tmcDir, 'aliases.json'), 'utf-8');
    expect(aliasRaw).toContain('addScaled');
    expect(aliasRaw).toContain('A.F1');
    const nodesRaw = await fs.readFile(path.join(allman.tmcDir, 'nodes.json'), 'utf-8');
    expect(nodesRaw).toContain('A.F1.R1');
  });

  it('applies an expression update on an Allman return node', async () => {
    const r = await applyOne(allman, '[A.F1.R1 expr="42"]');
    expect(r.diagnostics).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.source).toMatch(/return 42;/);
  });

  it('applies an update_function ret rewrite on an Allman method', async () => {
    const r = await applyOne(allman, '[A.F1 ret="a + b"]');
    expect(r.ok).toBe(true);
    expect(r.source).toMatch(/return a \+ b;/);
  });
});
