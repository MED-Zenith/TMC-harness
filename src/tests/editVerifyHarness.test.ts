import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { stripVerifyScaffold } from '../eval/editPipelineEval.js';
import { EDIT_TASKS, EDIT_FIXTURE, EDIT_REFERENCE_IMPLS } from '../eval/tasks.js';

function run(args: string[], cwd: string): Promise<{ code: number; out: string }> {
  return new Promise(resolve => {
    execFile(process.execPath, args, { cwd, timeout: 60_000 }, (err, stdout, stderr) =>
      resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: `${stdout}${stderr}` }),
    );
  });
}

describe('stripVerifyScaffold', () => {
  it('removes imports, the assert helper and the OK marker', () => {
    const stripped = stripVerifyScaffold(
      [
        'import { add } from "./x.js";',
        'function _a(c: boolean, m: string): void { if (!c) throw new Error(m); }',
        '_a(add(1, 2) === 3, "sum");',
        'console.log("OK");',
      ].join('\n'),
    );
    expect(stripped).not.toContain('import');
    expect(stripped).not.toContain('function _a');
    expect(stripped).not.toContain('console.log');
    expect(stripped).toContain('_a(add(1, 2) === 3, "sum");');
  });
});

describe('edit verification harness executes', () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'tmc-verify-run-'));
    await mkdir(dir, { recursive: true });
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('reports PASS on the unmodified fixture for the guard task', async () => {
    // The clamp task is the one the patch is supposed to add; on the untouched
    // fixture it must fail. If it passed, the harness would be a no-op.
    const task = EDIT_TASKS.find(t => t.id === 'edit_clamp_guard')!;
    await writeFile(path.join(dir, 'service.ts'), EDIT_FIXTURE, 'utf-8');
    const runner = path.join(dir, 'check.ts');
    await writeFile(
      runner,
      `${EDIT_FIXTURE}\n\nfunction _a(c: boolean, m: string): void { if (!c) throw new Error(m); }\n${stripVerifyScaffold(task.verify)}\nconsole.log("OK");\n`,
      'utf-8',
    );
    const r = await run(['--experimental-strip-types', runner], dir);
    expect(r.code).not.toBe(0);
  });

  it('reports PASS once the guard is present', async () => {
    const task = EDIT_TASKS.find(t => t.id === 'edit_clamp_guard')!;
    const patched = EDIT_FIXTURE.replace(
      'export function clampScore(n: number): number {\n  return n;',
      'export function clampScore(n: number): number {\n  if (n < 0) return 0;\n  return n;',
    );
    await writeFile(path.join(dir, 'service.ts'), patched, 'utf-8');
    const runner = path.join(dir, 'check.ts');
    await writeFile(
      runner,
      `${patched}\n\nfunction _a(c: boolean, m: string): void { if (!c) throw new Error(m); }\n${stripVerifyScaffold(task.verify)}\nconsole.log("OK");\n`,
      'utf-8',
    );
    const r = await run(['--experimental-strip-types', runner], dir);
    expect(r.code).toBe(0);
    expect(r.out).toContain('OK');
  });

  it('every edit task compiles and runs against a correct implementation', async () => {
    // Guards against a task whose `verify` block never passes for any input.
    for (const task of EDIT_TASKS) {
      const impl = EDIT_REFERENCE_IMPLS[task.id];
      expect(impl, `no reference implementation for ${task.id}`).toBeTruthy();
      const runner = path.join(dir, `check_${task.id}.ts`);
      await writeFile(
        runner,
        `${impl}\n\nfunction _a(c: boolean, m: string): void { if (!c) throw new Error(m); }\n${stripVerifyScaffold(task.verify)}\nconsole.log("OK");\n`,
        'utf-8',
      );
      const r = await run(['--experimental-strip-types', runner], dir);
      expect(r.code, `${task.id}: ${r.out}`).toBe(0);
    }
  });

  it('every edit task FAILS against the untouched fixture', async () => {
    // The other half of the guarantee: if a task passed without any change, it
    // would measure nothing.
    for (const task of EDIT_TASKS) {
      const runner = path.join(dir, `untouched_${task.id}.ts`);
      await writeFile(
        runner,
        `${EDIT_FIXTURE}\n\nfunction _a(c: boolean, m: string): void { if (!c) throw new Error(m); }\n${stripVerifyScaffold(task.verify)}\nconsole.log("OK");\n`,
        'utf-8',
      );
      const r = await run(['--experimental-strip-types', runner], dir);
      expect(r.code, `${task.id} should not pass unmodified`).not.toBe(0);
    }
  });
});
