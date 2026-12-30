import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import * as path from 'path';

import { buildAgentRegistry } from '../indexer/agentAliasBuilder.js';
import {
  saveAgentAliasRegistry,
  saveAgentNodeRegistry,
  saveAgentRepoIndex,
} from '../indexer/agentAliasStorage.js';
import { applyAgentOutput, classifyAgentOutput } from '../cli/commands/apply.js';

/**
 * The four operations the agent round trip has to support.
 *
 * The LLM writes intent only: which node, and what to make it. It never writes
 * target-language code, and it never reads the function body. This suite pins
 * that contract end to end against a real indexed file.
 */

const SERVICE = `export interface User {
  id: number;
  name: string;
}

export function getUserName(user: User | null): string {
  return user ? user.name : 'unknown';
}

export function formatCount(n: number): string {
  return n + ' items';
}

export function clampScore(n: number): number {
  return n;
}
`;

let dir: string;
let tmcDir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'tmc-apply-'));
  tmcDir = path.join(dir, '.tmc');
  await mkdir(tmcDir, { recursive: true });
  await writeFile(path.join(dir, 'service.ts'), SERVICE, 'utf-8');
  const reg = await buildAgentRegistry({ rootDir: dir , aliasScheme: 'letter' });
  await saveAgentAliasRegistry(tmcDir, reg.registry);
  await saveAgentNodeRegistry(tmcDir, reg.nodeRegistry);
  await saveAgentRepoIndex(tmcDir, reg.repoIndex);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const read = (): Promise<string> => readFile(path.join(dir, 'service.ts'), 'utf-8');

describe('operation 1: revize', () => {
  it('replaces a return expression and leaves the rest alone', async () => {
    const out = await applyAgentOutput({
      agentOutput: 'PATCH:\n```tmc\n[A.F1.R1 expr=user === null ? "" : user.name]\n```',
      tmcDir,
    });
    expect(out.ok).toBe(true);
    expect(out.operation).toBe('edit');
    expect(out.applied).toBe(1);

    const after = await read();
    expect(after).toContain('"" : user.name');
    expect(after).toContain('function formatCount');
    expect(after).toContain('function clampScore');
    expect(after).toContain('interface User');
  });
});

describe('operation 2: ekleme', () => {
  it('inserts a guard before the return it guards', async () => {
    const out = await applyAgentOutput({
      agentOutput: '[A.F3 +IF1 cond=n < 0 body="return 0"]',
      tmcDir,
    });
    expect(out.ok).toBe(true);
    expect(out.applied).toBe(1);

    const after = await read();
    const guard = after.indexOf('if (n < 0) return 0;');
    const ret = after.indexOf('return n;', guard);
    expect(guard).toBeGreaterThan(-1);
    // The guard has to come first, or it is dead code.
    expect(ret).toBeGreaterThan(guard);
  });
});

describe('operation 3: silme', () => {
  it('removes a whole function addressed by its symbol alias', async () => {
    const out = await applyAgentOutput({ agentOutput: '(A.F2)', tmcDir });
    expect(out.ok).toBe(true);
    expect(out.operation).toBe('delete');

    const after = await read();
    expect(after).not.toContain('formatCount');
    expect(after).toContain('getUserName');
    expect(after).toContain('clampScore');
  });

  it('removes a single return node addressed by its node alias', async () => {
    const out = await applyAgentOutput({ agentOutput: '(A.F2.R1)', tmcDir });
    const after = await read();
    // Either the node is gone, or the alias is not addressable; what must not
    // happen is a silent success with the file untouched.
    if (out.ok) {
      expect(after).not.toContain('return n + ');
    } else {
      expect(out.diagnostics[0]!.code).toBe('UNKNOWN_ALIAS');
    }
  });

  it('refuses an unknown alias without touching the file', async () => {
    const out = await applyAgentOutput({ agentOutput: '(A.F99)', tmcDir });
    expect(out.ok).toBe(false);
    expect(await read()).toBe(SERVICE);
  });
});

describe('operation 4: yeni dosya', () => {
  it('generates a real Python file from compact opcodes', async () => {
    const out = await applyAgentOutput({
      agentOutput: [
        'PATCH:',
        '```tmc',
        '+FILE path="calc.py" lang="python"',
        '  A=add',
        '  A1',
        '  A1.2=a:number',
        '  A1.2=b:number',
        '  A5.1=a+b',
        '  B=checked',
        '  B1',
        '  B1.2=v:any',
        '  B3#1.1=!v',
        "  B3#1.2=raise ValueError('bad')",
        '  B5.1=v',
        '```',
      ].join('\n'),
      tmcDir,
    });

    expect(out.ok).toBe(true);
    expect(out.operation).toBe('create');

    const body = await readFile(path.join(dir, 'calc.py'), 'utf-8');
    // Both parameters must survive: `def add(a, b)`, not `def add(a)`.
    expect(body).toContain('def add(a, b):');
    expect(body).toContain('return a+b');
    // The guard must be translated, not copied verbatim.
    expect(body).toContain('if not v:');
    expect(body).toContain("raise ValueError('bad')");
    expect(body).not.toContain('!v');
    expect(body).not.toContain('A5.1');
  });

  it('generates TypeScript too', async () => {
    const out = await applyAgentOutput({
      agentOutput: [
        'PATCH:',
        '```tmc',
        '+FILE path="calc.ts" lang="typescript"',
        '  A=add',
        '  A1',
        '  A1.2=a:number',
        '  A1.2=b:number',
        '  A5.1=a+b',
        '```',
      ].join('\n'),
      tmcDir,
    });

    expect(out.ok).toBe(true);
    const body = await readFile(path.join(dir, 'calc.ts'), 'utf-8');
    expect(body).toContain('export function add(a: number, b: number): number');
  });
});

describe('agent decline', () => {
  it('treats NOOP as a successful decision, not a failure', async () => {
    const out = await applyAgentOutput({
      agentOutput: 'NOOP:\nreason=this cannot be expressed safely',
      tmcDir,
    });
    expect(out.ok).toBe(true);
    expect(out.operation).toBe('noop');
    expect(out.applied).toBe(0);
    expect(out.diagnostics[0]!.severity).toBe('info');
    expect(await read()).toBe(SERVICE);
  });

  it('treats garbage output as a failure and writes nothing', async () => {
    const out = await applyAgentOutput({ agentOutput: 'here is some code: const x = 1;', tmcDir });
    expect(out.applied).toBe(0);
    expect(await read()).toBe(SERVICE);
  });

  it('treats an empty turn as a no-op', async () => {
    const out = await applyAgentOutput({ agentOutput: '   ', tmcDir });
    expect(out.operation).toBe('noop');
    expect(await read()).toBe(SERVICE);
  });
});

describe('classifyAgentOutput', () => {
  it('labels each operation without applying it', () => {
    expect(classifyAgentOutput('(A.F1)').operation).toBe('delete');
    expect(classifyAgentOutput('[A.F1.R1 expr=x]').operation).toBe('edit');
    expect(classifyAgentOutput('+FILE path="a.py" lang="python"\n  A=f\n  A1').operation).toBe('create');
    expect(classifyAgentOutput('NOOP:\nreason=nope').operation).toBe('noop');
  });
});
