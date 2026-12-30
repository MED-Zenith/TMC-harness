import type { Command } from 'commander';
import { runEval, runComparison, type EvalSummary, type EvalSuite } from '../../eval/llmPipelineEval.js';
import { runEditComparison } from '../../eval/editPipelineEval.js';
import { runRealisticComparison } from '../../eval/realisticEval.js';
import { writeFileSync, mkdirSync } from 'fs';
import * as path from 'path';

const DEFAULT_MODEL = 'stealth/space-bunny-alpha';

export interface EvalCommandOptions {
  model?: string | undefined;
  only?: string | undefined;
  tag?: string | undefined;
  json?: boolean | undefined;
  cacheDir?: string | undefined;
  out?: string | undefined;
  promptSuffix?: string | undefined;
  maxTokens?: string | undefined;
  arm?: string | undefined;
  compare?: boolean | undefined;
  suite?: string | undefined;
  promptMode?: string | undefined;
  edit?: boolean | undefined;
  repeats?: string | undefined;
  temperature?: string | undefined;
  realistic?: boolean | undefined;
}

function readApiKey(): string {
  const key = process.env['OPENROUTER_API_KEY'];
  if (!key || !key.trim()) {
    throw new Error(
      'OPENROUTER_API_KEY is not set. Put it in .env or export it before running `tmc eval`.',
    );
  }
  return key.trim();
}

function printReport(summary: EvalSummary, verbose: boolean): void {
  const out = process.stdout;
  out.write('\n=============== TMC EVAL ===============\n');
  out.write(`model            : ${summary.model}\n`);
  out.write(`tasks            : ${summary.total}\n`);
  out.write(`passed           : ${summary.passed} (${summary.passRate}%)\n`);
  out.write(`outcomes         : ${JSON.stringify(summary.outcomes)}\n`);
  out.write(`avg prompt tokens: ${summary.avgPromptTokens}\n`);
  out.write(`avg compl. tokens: ${summary.avgCompletionTokens}\n`);
  out.write(`total cost       : ${summary.totalCost}\n`);
  out.write('========================================\n');

  for (const r of summary.reports) {
    const mark = r.outcome === 'pass' ? 'PASS' : 'FAIL';
    out.write(`\n${mark}  ${r.id}  [${r.outcome}]  p=${r.promptTokens} c=${r.completionTokens} cost=${r.cost}\n`);
    if (r.detail) out.write(`      ${r.detail.split('\n')[0]?.slice(0, 300)}\n`);
    if (verbose) {
      if (r.rawResponse) {
        out.write('      --- llm response ---\n');
        for (const line of r.rawResponse.split('\n')) out.write(`      | ${line}\n`);
      }
      if (r.generatedSource) {
        out.write('      --- generated file ---\n');
        for (const line of r.generatedSource.split('\n')) out.write(`      > ${line}\n`);
      }
    }
  }
  out.write('\n');
}

export async function evalCommand(options: EvalCommandOptions): Promise<void> {
  const apiKey = readApiKey();
  const model = options.model ?? DEFAULT_MODEL;
  const tag = options.tag ?? 'default';
  const cacheDir = options.cacheDir ?? path.join('.tmc', 'eval-cache', tag);
  const only = options.only ? options.only.split(',').map(s => s.trim()).filter(Boolean) : undefined;
  const maxTokens = options.maxTokens ? Number(options.maxTokens) : undefined;
  const suite: EvalSuite =
    options.suite === 'scale' || options.suite === 'all' ||
    options.suite === 'guard' || options.suite === 'transform'
      ? options.suite
      : 'core';
  const promptMode: 'create' | 'patch' = options.promptMode === 'patch' ? 'patch' : 'create';
  const repeats = Math.max(1, Number(options.repeats ?? '1') || 1);
  const temperature = options.temperature !== undefined ? Number(options.temperature) : undefined;
  const armOpt = {
    apiKey, model, cacheDir, only, maxTokens, suite, promptMode, repeats, temperature,
    promptSuffix: options.promptSuffix,
  };

  if (options.realistic) {
    const rr = await runRealisticComparison({ apiKey, model, cacheDir, maxTokens, temperature, promptMode });
    const out = process.stdout;
    out.write('\n=========== REALISTIC MEASUREMENT (repo-scale, input/output/thinking split) ===========\n');
    out.write(`model: ${rr.model}\n`);
    out.write(`fixture: ${rr.fixture.files} files, ${rr.fixture.sourceChars} chars, ${rr.fixture.sourceLines} lines, ${rr.tmc.tasks} edit tasks\n\n`);

    const row = (label: string, a: string | number, b: string | number) =>
      out.write(`${label.padEnd(30)} TMC=${String(a).padEnd(12)} DIRECT=${String(b).padEnd(12)}\n`);
    out.write('-- PASS RATE --\n');
    row('pass rate %', `${rr.tmc.passRate}%`, `${rr.direct.passRate}%`);
    row('outcomes', JSON.stringify(rr.tmc.outcomes), JSON.stringify(rr.direct.outcomes));
    out.write('\n-- INPUT --\n');
    row('input tokens (sum)', rr.tmc.inputTokens, rr.direct.inputTokens);
    row('index build (one-time)', rr.tmc.indexBuildInputTokens, 'n/a');
    row('input incl. index', rr.tmc.inputTokens + rr.tmc.indexBuildInputTokens, rr.direct.inputTokens);
    row('avg input per task', rr.tmc.avgInputTokens, rr.direct.avgInputTokens);
    row('context chars per task', rr.tmc.avgContextChars, rr.direct.avgContextChars);
    out.write('\n-- OUTPUT --\n');
    row('output tokens (sum)', rr.tmc.outputTokens, rr.direct.outputTokens);
    row('avg output per task', rr.tmc.avgOutputTokens, rr.direct.avgOutputTokens);
    row('visible output (no think)', rr.tmc.visibleOutputTokens, rr.direct.visibleOutputTokens);
    out.write('\n-- THINKING --\n');
    row('thinking tokens (sum)', rr.tmc.thinkingTokens, rr.direct.thinkingTokens);
    row('avg thinking per task', rr.tmc.avgThinkingTokens, rr.direct.avgThinkingTokens);
    out.write('\n-- TOTAL --\n');
    row('total tokens', rr.tmc.totalTokens, rr.direct.totalTokens);
    row('usd', `$${rr.tmc.totalUsd}`, `$${rr.direct.totalUsd}`);

    out.write('\n-- VERDICT (positive = TMC better) --\n');
    out.write(`input reduction  (amortised): ${rr.inputReductionPercent}%\n`);
    out.write(`output reduction           : ${rr.outputReductionPercent}%\n`);
    out.write(`thinking reduction         : ${rr.thinkingReductionPercent}%\n`);
    out.write(`pass rate delta            : ${rr.passRateDelta} pts\n`);
    out.write(`index build cost           : ${rr.indexBuildTaskEquivalents} avg-task-equivalents\n`);
    out.write('=======================================================================================\n\n');

    for (const r of rr.tmc.reports) {
      const d = rr.direct.reports.find(x => x.id === r.id);
      out.write(`${r.outcome === 'pass' ? 'PASS' : 'FAIL'} ${r.id.padEnd(24)} tmc=${String(r.outcome).padEnd(13)} direct=${d?.outcome ?? '-'}\n`);
      out.write(`      in=${r.inputTokens} out=${r.outputTokens} think=${r.thinkingTokens} ctx=${r.contextChars}\n`);
      if (r.outcome !== 'pass') out.write(`      ${r.detail.split('\n')[0]?.slice(0, 200)}\n`);
    }
    out.write('\n');
    if (options.out) {
      mkdirSync(path.dirname(path.resolve(options.out)), { recursive: true });
      writeFileSync(options.out, JSON.stringify(rr, null, 2), 'utf-8');
    }
    return;
  }

  if (options.edit) {
    const ed = await runEditComparison({ apiKey, model, cacheDir, maxTokens });
    const out = process.stdout;
    out.write('\n========= TMC vs DIRECT — EDIT EXISTING CODE (REPO_PATCH) =========\n');
    out.write(`model: ${ed.model}\n\n`);
    const row = (label: string, tmc: string | number, dir: string | number) =>
      out.write(`${label.padEnd(26)} TMC=${String(tmc).padEnd(12)} DIRECT=${String(dir).padEnd(12)}\n`);
    row('pass rate %', `${ed.tmc.passRate}%`, `${ed.direct.passRate}%`);
    row('total tokens', ed.tmc.totalTokens, ed.direct.totalTokens);
    row('  prompt', ed.tmc.totalPromptTokens, ed.direct.totalPromptTokens);
    row('  completion', ed.tmc.totalCompletionTokens, ed.direct.totalCompletionTokens);
    row('tokens per pass', ed.tmc.tokensPerPass ?? '-', ed.direct.tokensPerPass ?? '-');
    row('cost', ed.tmc.cost, ed.direct.cost);
    out.write(`\npass rate delta (TMC - direct): ${ed.passRateDelta} pts\n`);
    out.write(`token saving (TMC vs direct) : ${ed.tokenSavingPercent}%\n`);
    out.write('===================================================================\n\n');
    for (const r of ed.tmc.reports) {
      const d = ed.direct.reports.find(x => x.id === r.id);
      out.write(`${r.outcome === 'pass' ? 'PASS' : 'FAIL'} ${r.id.padEnd(24)} tmc=${String(r.outcome).padEnd(14)} direct=${d?.outcome ?? '-'}\n`);
      out.write(`      tmc: p=${r.promptTokens} c=${r.completionTokens}  ${r.detail.split('\n')[0]?.slice(0, 160)}\n`);
      if (r.arm === 'tmc' && r.rawResponse) {
        for (const line of r.rawResponse.split('\n').slice(0, 8)) out.write(`        | ${line}\n`);
      }
      if (d) out.write(`      dir: p=${d.promptTokens} c=${d.completionTokens}  ${d.detail.split('\n')[0]?.slice(0, 160)}\n`);
    }
    out.write('\n');
    if (options.out) {
      mkdirSync(path.dirname(path.resolve(options.out)), { recursive: true });
      writeFileSync(options.out, JSON.stringify(ed, null, 2), 'utf-8');
    }
    return;
  }

  if (options.compare) {
    const cmp = await runComparison(armOpt);

    const out = process.stdout;
    out.write('\n============ TMC vs DIRECT (same model, same tasks, same grader) ============\n');
    const row = (label: string, tmc: string | number, dir: string | number) =>
      out.write(`${label.padEnd(26)} TMC=${String(tmc).padEnd(12)} DIRECT=${String(dir).padEnd(12)}\n`);
    out.write(`model: ${cmp.model}\n\n`);
    row('pass rate %', `${cmp.tmc.passRate}%`, `${cmp.direct.passRate}%`);
    row('total tokens', cmp.tmc.totalTokens, cmp.direct.totalTokens);
    row('  prompt', cmp.tmc.totalPromptTokens, cmp.direct.totalPromptTokens);
    row('  completion', cmp.tmc.totalCompletionTokens, cmp.direct.totalCompletionTokens);
    row('MEDIAN prompt', cmp.tmc.medianPromptTokens, cmp.direct.medianPromptTokens);
    row('MEDIAN completion', cmp.tmc.medianCompletionTokens, cmp.direct.medianCompletionTokens);
    row('tokens per pass', cmp.tmc.tokensPerPass ?? '-', cmp.direct.tokensPerPass ?? '-');
    row('avg artifact chars', cmp.tmc.avgArtifactChars, cmp.direct.avgArtifactChars);
    row('api-reported cost', cmp.tmc.totalCost, cmp.direct.totalCost);
    row('estimated usd', `$${cmp.tmc.estimatedUsd}`, `$${cmp.direct.estimatedUsd}`);
    out.write(`\npass rate delta (TMC - direct): ${cmp.passRateDelta} pts\n`);
    out.write(`token saving (TMC vs direct) : ${cmp.tokenSavingPercent}%\n`);
    out.write(`artifact size reduction      : ${cmp.artifactSizeDelta}%\n`);
    out.write('\noutcomes  tmc: ' + JSON.stringify(cmp.tmc.outcomes) + '\n');
    out.write('outcomes  direct: ' + JSON.stringify(cmp.direct.outcomes) + '\n');
    out.write('=============================================================================\n\n');

    for (const r of cmp.tmc.reports) {
      const d = cmp.direct.reports.find(x => x.id === r.id);
      out.write(`${r.outcome === 'pass' ? 'PASS' : 'FAIL'} ${r.id.padEnd(20)} tmc=${String(r.outcome).padEnd(14)} direct=${d?.outcome ?? '-'}\n`);
      if (r.outcome !== 'pass') out.write(`     tmc detail: ${r.detail.split('\n')[0]?.slice(0, 200)}\n`);
      if (d && d.outcome !== 'pass') out.write(`     dir detail: ${d.detail.split('\n')[0]?.slice(0, 200)}\n`);
    }
    out.write('\n');

    if (options.out) {
      mkdirSync(path.dirname(path.resolve(options.out)), { recursive: true });
      writeFileSync(options.out, JSON.stringify(cmp, null, 2), 'utf-8');
    }
    if (cmp.tmc.passed !== cmp.tmc.total) process.exitCode = 1;
    return;
  }

  const summary = await runEval({
    ...armOpt,
    arm: options.arm === 'direct' ? 'direct' : 'tmc',
  });

  if (options.json) {
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } else {
    printReport(summary, true);
  }

  if (options.out) {
    mkdirSync(path.dirname(path.resolve(options.out)), { recursive: true });
    writeFileSync(options.out, JSON.stringify(summary, null, 2), 'utf-8');
  }

  // Non-zero exit when the pipeline does not actually work, so this is usable
  // as a gate in CI or a pre-commit check.
  if (summary.passed !== summary.total) {
    process.exitCode = 1;
  }
}

export function registerEvalCommand(program: Command): void {
  program
    .command('eval')
    .description('Run the LLM -> TMC compact DSL -> code pipeline against executable tasks')
    .option('--model <model>', `Model to use (default: ${DEFAULT_MODEL})`)
    .option('--only <ids>', 'Comma-separated task ids to run')
    .option('--tag <tag>', 'Cache/report tag, lets you re-run a variant for free', 'default')
    .option('--cache-dir <path>', 'Where to cache LLM responses')
    .option('--out <path>', 'Write the full JSON report to this path')
    .option('--prompt-suffix <text>', 'Append text to the prompt (for ablations)')
    .option('--max-tokens <n>', 'Max completion tokens per call')
    .option('--arm <arm>', 'Strategy to measure: tmc (default) or direct')
    .option('--compare', 'Run both arms on the same tasks and report the difference')
    .option('--edit', 'Measure the edit-existing-code path instead of file creation')
    .option('--realistic', 'Repo-scale A/B with input/output/thinking split and amortised index cost')
    .option('--suite <name>', 'Task suite: core, scale, guard, transform, all')
    .option('--repeats <n>', 'Run each task N times (use with --temperature > 0 for variance)')
    .option('--temperature <t>', 'Sampling temperature')
    .option('--prompt-mode <mode>', 'Prompt to send: create (focused grammar card) or patch (general context)')
    .option('--json', 'Print raw JSON only')
    .action(async (options: EvalCommandOptions) => {
      try {
        await evalCommand(options);
      } catch (err) {
        process.stderr.write(`eval failed: ${(err as Error).message}\n`);
        process.exitCode = 1;
      }
    });
}
