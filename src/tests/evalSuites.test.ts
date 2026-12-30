import { describe, it, expect } from 'vitest';
import { tmpdir } from 'os';
import { join } from 'path';
import { ALL_TASKS, EVAL_TASKS, GUARD_TASKS, SCALE_TASKS, TRANSFORM_TASKS, priceFor } from '../eval/tasks.js';
import { runEval } from '../eval/llmPipelineEval.js';

describe('eval task suites', () => {
  const suites: Array<[string, typeof ALL_TASKS]> = [
    ['core', EVAL_TASKS],
    ['scale', SCALE_TASKS],
    ['guard', GUARD_TASKS],
    ['transform', TRANSFORM_TASKS],
  ];

  for (const [name, tasks] of suites) {
    describe(name, () => {
      it('is non-empty', () => {
        expect(tasks.length).toBeGreaterThan(0);
      });

      it('has unique ids', () => {
        expect(new Set(tasks.map(t => t.id)).size).toBe(tasks.length);
      });

      it('gives every task a file name and a verification body', () => {
        for (const t of tasks) {
          expect(t.file, `${t.id} file`).toMatch(/\.(py|ts)$/);
          expect(t.verify, `${t.id} verify`).toContain('OK');
          expect(t.task.length, `${t.id} task`).toBeGreaterThan(20);
        }
      });

      it('does not reuse a file name across tasks in the suite', () => {
        const files = tasks.map(t => t.file);
        expect(new Set(files).size, `duplicate files in ${name}`).toBe(files.length);
      });
    });
  }

  it('has no duplicate ids across the whole task set', () => {
    expect(new Set(ALL_TASKS.map(t => t.id)).size).toBe(ALL_TASKS.length);
  });

  it('covers both languages and both sizes', () => {
    expect(ALL_TASKS.some(t => t.lang === 'python')).toBe(true);
    expect(ALL_TASKS.some(t => t.lang === 'typescript')).toBe(true);
    // `scale` is the boilerplate-heavy suite; it must stay in the full set.
    expect(ALL_TASKS.length).toBeGreaterThanOrEqual(
      EVAL_TASKS.length + SCALE_TASKS.length + GUARD_TASKS.length + TRANSFORM_TASKS.length,
    );
  });
});

describe('runEval', () => {
  it('returns an empty, non-throwing summary for an empty task selection', async () => {
    // Used for smoke tests and for --only with a typo; it must not crash.
    const summary = await runEval({
      apiKey: 'unused',
      model: 'stealth/space-bunny-alpha',
      cacheDir: join(tmpdir(), 'tmc-eval-cache-empty'),
      only: ['__no_such_task__'],
    });

    expect(summary.total).toBe(0);
    expect(summary.passed).toBe(0);
    expect(summary.passRate).toBe(0);
    expect(summary.reports).toEqual([]);
  });
});

describe('model pricing', () => {
  it('prices the free models at zero', () => {
    expect(priceFor('stealth/space-bunny-alpha')).toEqual({ input: 0, output: 0 });
    expect(priceFor('nvidia/nemotron-3-super-120b-a12b:free')).toEqual({ input: 0, output: 0 });
  });

  it('falls back to zero for an unknown model rather than NaN', () => {
    expect(priceFor('who/knows')).toEqual({ input: 0, output: 0 });
  });
});
