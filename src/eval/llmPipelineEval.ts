import { execFile } from 'child_process';
import { existsSync } from 'fs';
import { mkdtemp, mkdir, readFile, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import * as path from 'path';

import { buildAgentRegistry } from '../indexer/agentAliasBuilder.js';
import { saveAgentAliasRegistry, saveAgentNodeRegistry, saveAgentRepoIndex } from '../indexer/agentAliasStorage.js';
import { parseAgentOutput } from '../agents/agentOutputParser.js';
import { parseOpcodePatch, applyOpcodePatches } from '../patch/index.js';
import { formatContextText, formatCreateContextText } from '../context/contextFormatter.js';
import { LlmClient, type LlmResult } from './llmClient.js';
import { ALL_TASKS, EVAL_TASKS, SCALE_TASKS, GUARD_TASKS, TRANSFORM_TASKS, priceFor, type EvalTask } from './tasks.js';

export type EvalSuite = 'core' | 'scale' | 'guard' | 'transform' | 'all';

function poolFor(suite: EvalSuite): EvalTask[] {
  switch (suite) {
    case 'scale': return SCALE_TASKS;
    case 'guard': return GUARD_TASKS;
    case 'transform': return TRANSFORM_TASKS;
    case 'all': return ALL_TASKS;
    default: return EVAL_TASKS;
  }
}

export type TaskOutcome =
  | 'pass'
  | 'noop'
  | 'unparseable'
  | 'patch_error'
  | 'not_generated'
  | 'runtime_fail';

export interface TaskReport {
  id: string;
  lang: string;
  outcome: TaskOutcome;
  detail: string;
  rawResponse: string;
  generatedPath: string | null;
  generatedSource: string | null;
  promptTokens: number;
  completionTokens: number;
  cost: number;
  attempts: number;
  fromCache: boolean;
}

export interface EvalSummary {
  model: string;
  total: number;
  passed: number;
  outcomes: Record<string, number>;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalCost: number;
  passRate: number;
  avgPromptTokens: number;
  avgCompletionTokens: number;
  reports: TaskReport[];
}

export interface RunEvalOptions {
  apiKey: string;
  model: string;
  cacheDir: string;
  /** Only run these task ids; defaults to all. */
  only?: string[] | undefined;
  /** Which strategy to measure. Defaults to 'tmc'. */
  arm?: EvalArm | undefined;
  /** Task suite to draw from. */
  suite?: EvalSuite | undefined;
  /** Which prompt to send: the focused create card, or the general patch context. */
  promptMode?: 'create' | 'patch' | undefined;
  /** Run each task N times. Pass >1 with temperature>0 to measure variance. */
  repeats?: number | undefined;
  /** Extra guidance appended to the task line (used for ablations). */
  promptSuffix?: string | undefined;
  temperature?: number | undefined;
  maxTokens?: number | undefined;
}

interface ExecOutcome {
  code: number;
  out: string;
}

function exec(cmd: string, args: string[], cwd: string): Promise<ExecOutcome> {
  return new Promise(resolve => {
    execFile(cmd, args, { cwd, timeout: 60_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: `${stdout}${stderr}` });
    });
  });
}

/** Build a workspace with a valid `.tmc` index so the real applier can run. */
async function makeWorkspace(): Promise<{ dir: string; tmcDir: string }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'tmc-eval-'));
  const tmcDir = path.join(dir, '.tmc');
  await mkdir(dir, { recursive: true });
  // A seed file gives the indexer a repo to walk.
  await writeFile(path.join(dir, 'seed.ts'), 'export function placeholder(): void {}\n', 'utf-8');

  const reg = await buildAgentRegistry({ rootDir: dir });
  await saveAgentAliasRegistry(tmcDir, reg.registry);
  await saveAgentNodeRegistry(tmcDir, reg.nodeRegistry);
  await saveAgentRepoIndex(tmcDir, reg.repoIndex);
  return { dir, tmcDir };
}

function buildPrompt(task: EvalTask, suffix?: string, mode: 'create' | 'patch' = 'create'): string {
  const base =
    mode === 'create'
      ? formatCreateContextText(task.task)
      : formatContextText('patch', [], [], [], task.task, undefined, undefined);
  return suffix ? `${base}\n${suffix}` : base;
}

async function runOne(
  client: LlmClient,
  task: EvalTask,
  opts: { promptSuffix?: string | undefined; promptMode?: 'create' | 'patch' | undefined },
): Promise<TaskReport> {
  let promptTokens = 0;
  let completionTokens = 0;
  let cost = 0;
  let fromCache = false;
  let attempts = 0;

  const empty: TaskReport = {
    id: task.id,
    lang: task.lang,
    outcome: 'not_generated',
    detail: '',
    rawResponse: '',
    generatedPath: null,
    generatedSource: null,
    promptTokens: 0,
    completionTokens: 0,
    cost: 0,
    attempts: 0,
    fromCache: false,
  };

  // Fresh workspace per task so generated files cannot leak between tasks.
  const { dir, tmcDir } = await makeWorkspace();

  const prompt = buildPrompt(task, opts.promptSuffix, opts.promptMode ?? 'create');
  attempts = 1;

  let llm: LlmResult;
  try {
    llm = await client.complete([{ role: 'user', content: prompt }]);
  } catch (err) {
    return { ...empty, detail: `llm_error: ${(err as Error).message}` };
  }

  promptTokens += llm.usage.promptTokens;
  completionTokens += llm.usage.completionTokens;
  cost += llm.usage.cost;
  fromCache = llm.cached;

  const parsed = parseAgentOutput(llm.content);
  if (parsed.kind !== 'patch') {
    return {
      ...empty,
      outcome: parsed.kind === 'noop' ? 'noop' : 'unparseable',
      detail: parsed.reason ?? `kind=${parsed.kind}`,
      rawResponse: llm.content,
      promptTokens,
      completionTokens,
      cost,
      attempts,
      fromCache,
    };
  }

  const opParsed = parseOpcodePatch(parsed.patch);
  if (opParsed.diagnostics.some(d => d.severity === 'error') || opParsed.patches.length === 0) {
    return {
      ...empty,
      outcome: 'unparseable',
      detail: `opcode_parse: ${JSON.stringify(opParsed.diagnostics).slice(0, 300)}`,
      rawResponse: llm.content,
      promptTokens,
      completionTokens,
      cost,
      attempts,
      fromCache,
    };
  }

  const applied = await applyOpcodePatches({ patches: opParsed.patches, tmcDir, dryRun: false });
  if (!applied.ok) {
    return {
      ...empty,
      outcome: 'patch_error',
      detail: `apply: ${JSON.stringify(applied.diagnostics).slice(0, 300)}`,
      rawResponse: llm.content,
      promptTokens,
      completionTokens,
      cost,
      attempts,
      fromCache,
    };
  }

  const target = path.join(dir, task.file);
  if (!existsSync(target)) {
    return {
      ...empty,
      outcome: 'not_generated',
      detail: `expected file not created: ${task.file}`,
      rawResponse: llm.content,
      promptTokens,
      completionTokens,
      cost,
      attempts,
      fromCache,
    };
  }

  const generated = await readFile(target, 'utf-8');

  // Execute the generated code together with its assertions.
  await writeFile(target, `${generated}\n\n${task.verify}`, 'utf-8');
  const run =
    task.lang === 'python'
      ? await exec('python', [target], dir)
      : await exec(process.execPath, [target], dir);

  const ok = run.code === 0 && /OK/.test(run.out);
  return {
    id: task.id,
    lang: task.lang,
    outcome: ok ? 'pass' : 'runtime_fail',
    detail: ok ? 'verified' : run.out.trim().slice(0, 400),
    rawResponse: llm.content,
    generatedPath: target,
    generatedSource: generated,
    promptTokens,
    completionTokens,
    cost,
    attempts,
    fromCache,
  };
}

export type EvalArm = 'tmc' | 'direct';

export interface ArmSummary {
  arm: EvalArm;
  model: string;
  total: number;
  passed: number;
  passRate: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalCost: number;
  /** Estimated USD at list price for this model. */
  estimatedUsd: number;
  /** Combined prompt+completion tokens spent, including failed attempts. */
  totalTokens: number;
  /** Tokens actually spent on tasks that ended up passing. */
  tokensPerPass: number | null;
  outcomes: Record<string, number>;
  /** Mean size of the artefact the model produced, in characters. */
  avgArtifactChars: number;
  /**
   * Per-task medians. Averages hide the shape of the distribution; the median
   * is what a single typical task actually costs.
   */
  medianPromptTokens: number;
  medianCompletionTokens: number;
  reports: TaskReport[];
}

export interface ComparisonSummary {
  model: string;
  tmc: ArmSummary;
  direct: ArmSummary;
  /** positive = TMC used fewer tokens for the same task set. */
  tokenSavingPercent: number;
  passRateDelta: number;
  artifactSizeDelta: number;
}

/**
 * Baseline prompt: the same task, but the model is asked for ordinary
 * target-language source. This is the honest control group — same model, same
 * grader, same task text; only the strategy differs.
 */
function buildDirectPrompt(task: EvalTask): string {
  const lang = task.lang === 'python' ? 'Python' : 'TypeScript';
  return [
    `Write a complete ${lang} file named ${task.file}.`,
    '',
    task.task,
    '',
    'Respond with the file contents only. No explanation, no markdown fences.',
  ].join('\n');
}

function extractCode(raw: string): string {
  const fenced = raw.match(/```[a-zA-Z]*\n([\s\S]*?)```/);
  if (fenced?.[1]) return fenced[1].trim();
  return raw.replace(/^```[a-zA-Z]*\n?/, '').replace(/\n?```$/, '').trim();
}

/** Write `code` plus the task's assertions and execute it. */
async function verify(
  dir: string,
  task: EvalTask,
  code: string,
): Promise<{ ok: boolean; detail: string }> {
  const target = path.join(dir, task.file);
  await writeFile(target, `${code}\n\n${task.verify}`, 'utf-8');
  const run =
    task.lang === 'python' ? await exec('python', [target], dir) : await exec(process.execPath, [target], dir);
  const ok = run.code === 0 && /OK/.test(run.out);
  return { ok, detail: ok ? 'verified' : run.out.trim().slice(0, 400) };
}

export async function runEval(options: RunEvalOptions): Promise<EvalSummary> {
  const arm = options.arm ?? 'tmc';
  const client = new LlmClient({
    apiKey: options.apiKey,
    model: options.model,
    cacheDir: options.cacheDir,
    temperature: options.temperature ?? 0,
    maxTokens: options.maxTokens ?? 1500,
    retries: 3,
  });

  const pool = poolFor(options.suite ?? 'core');

  const tasks = options.only?.length
    ? pool.filter(t => options.only!.includes(t.id))
    : pool;

  const repeats = Math.max(1, options.repeats ?? 1);
  const reports: TaskReport[] = [];
  for (const task of tasks) {
    for (let rep = 0; rep < repeats; rep++) {
      const label = repeats > 1 ? `${task.id}#${rep + 1}` : task.id;
      process.stderr.write(`  [eval:${arm}] ${label} ... `);
      const report =
        arm === 'direct'
          ? await runOneDirect(client, task, options.temperature ?? 0)
          : await runOne(client, task, {
              promptSuffix: options.promptSuffix,
              promptMode: options.promptMode,
            });
      process.stderr.write(`${report.outcome}\n`);
      reports.push({ ...report, id: label });
    }
  }

  const passed = reports.filter(r => r.outcome === 'pass').length;
  const totalPromptTokens = reports.reduce((s, r) => s + r.promptTokens, 0);
  const totalCompletionTokens = reports.reduce((s, r) => s + r.completionTokens, 0);
  const totalCost = reports.reduce((s, r) => s + r.cost, 0);

  const outcomes: Record<string, number> = {};
  for (const r of reports) {
    outcomes[r.outcome] = (outcomes[r.outcome] ?? 0) + 1;
  }

  return {
    model: options.model,
    total: reports.length,
    passed,
    outcomes,
    totalPromptTokens,
    totalCompletionTokens,
    totalCost,
    passRate: reports.length ? Number(((passed / reports.length) * 100).toFixed(1)) : 0,
    avgPromptTokens: reports.length ? Math.round(totalPromptTokens / reports.length) : 0,
    avgCompletionTokens: reports.length ? Math.round(totalCompletionTokens / reports.length) : 0,
    reports,
  };
}

/** Control arm: the model writes ordinary target-language source directly. */
async function runOneDirect(client: LlmClient, task: EvalTask, temperature: number): Promise<TaskReport> {
  const dir = await mkdtemp(path.join(tmpdir(), 'tmc-direct-'));
  const prompt = buildDirectPrompt(task);

  let llm: LlmResult;
  try {
    llm = await client.complete([{ role: 'user', content: prompt }], temperature);
  } catch (err) {
    return {
      id: task.id, lang: task.lang, outcome: 'not_generated',
      detail: `llm_error: ${(err as Error).message}`, rawResponse: '', generatedPath: null,
      generatedSource: null, promptTokens: 0, completionTokens: 0, cost: 0, attempts: 1, fromCache: false,
    };
  }

  const code = extractCode(llm.content);
  if (!code) {
    return {
      id: task.id, lang: task.lang, outcome: 'not_generated', detail: 'empty response',
      rawResponse: llm.content, generatedPath: null, generatedSource: null,
      promptTokens: llm.usage.promptTokens, completionTokens: llm.usage.completionTokens,
      cost: llm.usage.cost, attempts: 1, fromCache: llm.cached,
    };
  }

  const { ok, detail } = await verify(dir, task, code);
  return {
    id: task.id, lang: task.lang, outcome: ok ? 'pass' : 'runtime_fail', detail,
    rawResponse: llm.content, generatedPath: path.join(dir, task.file), generatedSource: code,
    promptTokens: llm.usage.promptTokens, completionTokens: llm.usage.completionTokens,
    cost: llm.usage.cost, attempts: 1, fromCache: llm.cached,
  };
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? Math.round((sorted[mid - 1]! + sorted[mid]!) / 2)
    : sorted[mid]!;
}

function summariseArm(arm: EvalArm, summary: EvalSummary): ArmSummary {
  const totalTokens = summary.totalPromptTokens + summary.totalCompletionTokens;
  const passedReports = summary.reports.filter(r => r.outcome === 'pass');
  const tokensOfPasses = passedReports.reduce(
    (s, r) => s + r.promptTokens + r.completionTokens, 0,
  );
  const artifactChars = summary.reports
    .map(r => r.generatedSource?.length ?? 0)
    .filter(n => n > 0);

  const price = priceFor(summary.model);
  const estimatedUsd = Number(
    (
      (summary.totalPromptTokens / 1_000_000) * price.input +
      (summary.totalCompletionTokens / 1_000_000) * price.output
    ).toFixed(6),
  );

  return {
    arm,
    model: summary.model,
    total: summary.total,
    passed: summary.passed,
    passRate: summary.passRate,
    totalPromptTokens: summary.totalPromptTokens,
    totalCompletionTokens: summary.totalCompletionTokens,
    totalCost: summary.totalCost,
    estimatedUsd,
    totalTokens,
    tokensPerPass: summary.passed ? Math.round(tokensOfPasses / summary.passed) : null,
    outcomes: summary.outcomes,
    avgArtifactChars: artifactChars.length
      ? Math.round(artifactChars.reduce((a, b) => a + b, 0) / artifactChars.length)
      : 0,
    medianPromptTokens: median(summary.reports.map(r => r.promptTokens)),
    medianCompletionTokens: median(summary.reports.map(r => r.completionTokens)),
    reports: summary.reports,
  };
}

export interface CompareOptions extends Omit<RunEvalOptions, 'arm'> {}

/**
 * Run the same task set through both strategies and report the difference.
 * This is the experiment that actually tests the token-minimisation thesis.
 */
export async function runComparison(options: CompareOptions): Promise<ComparisonSummary> {
  const tmcSummary = await runEval({ ...options, arm: 'tmc' });
  const directSummary = await runEval({ ...options, arm: 'direct' });

  const tmc = summariseArm('tmc', tmcSummary);
  const direct = summariseArm('direct', directSummary);

  const tokenSavingPercent = direct.totalTokens
    ? Number((((direct.totalTokens - tmc.totalTokens) / direct.totalTokens) * 100).toFixed(1))
    : 0;
  const artifactSizeDelta = direct.avgArtifactChars
    ? Number((((direct.avgArtifactChars - tmc.avgArtifactChars) / direct.avgArtifactChars) * 100).toFixed(1))
    : 0;

  return {
    model: options.model,
    tmc,
    direct,
    tokenSavingPercent,
    passRateDelta: Number((tmc.passRate - direct.passRate).toFixed(1)),
    artifactSizeDelta,
  };
}
