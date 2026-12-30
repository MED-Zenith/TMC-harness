/**
 * Realistic TMC measurement: a repo-sized codebase, many tasks, and the
 * context packet built ONCE and shared across every task.
 *
 * Why this exists
 * ---------------
 * The first measurement was wrong in three ways, and each one hid the effect the
 * project actually claims:
 *
 *  1. It gave both arms the same material. A TMC arm that receives the full
 *     file cannot save tokens, because the index never replaced anything. The
 *     claim in docs/architecture.md is that the *indexer* shortens what the
 *     model reads, so the baseline has to be the whole repo.
 *
 *  2. It used a 4-line fixture. Token savings cannot appear when the input is
 *     already 200 tokens; they appear at 5,000.
 *
 *  3. It counted one task per index build. The index is a fixed cost amortised
 *     over a session, so the amortised figure is the one that matters.
 *
 * Every metric is split into input / output / reasoning, because a single
 * total hides which side moved.
 */

import { execFile } from 'child_process';
import { existsSync, readFileSync } from 'fs';
import { mkdtemp, mkdir, readFile, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import * as path from 'path';

import { buildAgentRegistry } from '../indexer/agentAliasBuilder.js';
import {
  saveAgentAliasRegistry,
  saveAgentNodeRegistry,
  saveAgentRepoIndex,
} from '../indexer/agentAliasStorage.js';
import { parseAgentOutput } from '../agents/agentOutputParser.js';
import { parseOpcodePatch, applyOpcodePatches } from '../patch/index.js';
import { formatContextText, formatCreateContextText } from '../context/contextFormatter.js';
import { LlmClient, type LlmResult } from './llmClient.js';
import { REPO_FIXTURE, REPO_TASKS, type RepoTask } from './repoFixture.js';

export type Arm = 'tmc' | 'direct';

export interface ArmMetrics {
  arm: Arm;
  model: string;
  tasks: number;
  passed: number;
  passRate: number;

  /** Prompt tokens, summed over every call, including failures. */
  inputTokens: number;
  /** Completion tokens, summed over every call. */
  outputTokens: number;
  /** The reasoning sub-portion of completion tokens. */
  thinkingTokens: number;
  /** outputTokens with the reasoning sub-portion removed. */
  visibleOutputTokens: number;
  totalTokens: number;
  calls: number;

  /** One-time context cost, excluded from the per-task averages. */
  indexBuildInputTokens: number;

  avgInputTokens: number;
  avgOutputTokens: number;
  avgThinkingTokens: number;
  totalUsd: number;

  /** Mean characters of repo material the model had to read per task. */
  avgContextChars: number;
  outcomes: Record<string, number>;
  reports: TaskReport[];
}

export interface TaskReport {
  id: string;
  arm: Arm;
  outcome: 'pass' | 'noop' | 'unparseable' | 'patch_error' | 'not_generated' | 'runtime_fail';
  detail: string;
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  contextChars: number;
  fromCache: boolean;
  patchText: string;
}

export interface RealisticReport {
  model: string;
  fixture: { files: number; sourceChars: number; sourceLines: number };
  tmc: ArmMetrics;
  direct: ArmMetrics;

  /** Positive = TMC read less. */
  inputReductionPercent: number;
  /** Positive = TMC wrote less. */
  outputReductionPercent: number;
  /** Positive = TMC reasoned less. */
  thinkingReductionPercent: number;
  passRateDelta: number;

  /** Index build cost expressed in task-equivalents, the honest fixed cost. */
  indexBuildTaskEquivalents: number;
}

export interface RunRealisticOptions {
  apiKey: string;
  model: string;
  cacheDir: string;
  temperature?: number | undefined;
  maxTokens?: number | undefined;
  /** Use the pre-existing patch prompt instead of the create card. */
  promptMode?: 'create' | 'patch' | undefined;
}

function run(cmd: string, args: string[], cwd: string): Promise<{ code: number; out: string }> {
  return new Promise(resolve => {
    execFile(cmd, args, { cwd, timeout: 60_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) =>
      resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: `${stdout}${stderr}` }),
    );
  });
}

async function makeWorkspace(): Promise<{ dir: string; tmcDir: string }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'tmc-real-'));
  const tmcDir = path.join(dir, '.tmc');
  await mkdir(tmcDir, { recursive: true });
  for (const [rel, content] of Object.entries(REPO_FIXTURE)) {
    const full = path.join(dir, rel);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, content, 'utf-8');
  }
  const reg = await buildAgentRegistry({ rootDir: dir });
  await saveAgentAliasRegistry(tmcDir, reg.registry);
  await saveAgentNodeRegistry(tmcDir, reg.nodeRegistry);
  await saveAgentRepoIndex(tmcDir, reg.repoIndex);
  return { dir, tmcDir };
}

function stripScaffold(verify: string): string {
  return verify
    .split('\n')
    .filter(l => !/^\s*import\s/.test(l))
    .filter(l => !/^\s*function\s+_a\s*\(/.test(l))
    .filter(l => !/^\s*console\.log\("OK"\);\s*$/.test(l))
    .join('\n');
}

async function verify(dir: string, task: RepoTask): Promise<{ ok: boolean; detail: string }> {
  const file = path.join(dir, task.file);
  if (!existsSync(file)) return { ok: false, detail: `missing ${task.file}` };
  const source = await readFile(file, 'utf-8');
  if (!task.mustContain.every(m => source.includes(m))) {
    return { ok: false, detail: 'expected content not found' };
  }
  if (!task.intact.every(m => source.includes(m))) {
    return { ok: false, detail: 'REGRESSION: untouched code was lost' };
  }
  const runner = path.join(dir, `check_${task.id}.ts`);
  await writeFile(
    runner,
    `${source}\n\nfunction _a(c: boolean, m: string): void { if (!c) throw new Error(m); }\n${stripScaffold(task.verify)}\nconsole.log("OK");\n`,
    'utf-8',
  );
  const r = await run(process.execPath, ['--experimental-strip-types', runner], dir);
  const ok = r.code === 0 && /OK/.test(r.out);
  return { ok, detail: ok ? 'verified' : r.out.trim().slice(0, 300) };
}

interface FixtureSymbol {
  alias: string;
  signature: string;
  file?: string;
}

function readRegistrySymbols(tmcDir: string): FixtureSymbol[] {
  const p = path.join(tmcDir, 'aliases.json');
  if (!existsSync(p)) return [];
  try {
    const reg = JSON.parse(readFileSync(p, 'utf-8')) as { symbols?: FixtureSymbol[] };
    return reg.symbols ?? [];
  } catch {
    return [];
  }
}

/** The whole repo slice the task needs: the honest control condition. */
function buildDirectPrompt(task: RepoTask): string {
  const files = task.readFiles
    .map(f => `--- ${f} ---\n${REPO_FIXTURE[f] ?? ''}`)
    .join('\n\n');
  return [
    'Edit the TypeScript files below so that:',
    task.task,
    '',
    'Reply with the complete updated contents of only the file that changed.',
    'No explanation, no markdown fences.',
    '',
    files,
  ].join('\n');
}

function buildTmcPrompt(task: RepoTask, tmcDir: string): string {
  const symbols = readRegistrySymbols(tmcDir);

  // Aliases are the whole point: `A.F7` instead of a path, and a signature
  // instead of a body. Group by file so the FILES block is complete.
  const files: Array<{ alias: string; path: string }> = [];
  const seen = new Set<string>();
  for (const s of symbols) {
    if (typeof s.file !== 'string' || seen.has(s.file)) continue;
    seen.add(s.file);
    files.push({ alias: `A.F${files.length + 1}`, path: s.file });
  }

  // Relevance selection: keep the symbols the task names, plus the symbols in
  // the files it will touch, capped so the packet stays small.
  const needle = task.task.toLowerCase();
  const named = symbols.filter(s => {
    const m = (s.signature ?? '').match(/(\w+)\s*\(/);
    const name = (m?.[1] ?? '').toLowerCase();
    return name.length > 0 && needle.includes(name);
  });
  const inFiles = symbols.filter(
    s => typeof s.file === 'string' && task.readFiles.some(f => s.file!.endsWith(f)),
  );
  const seenAlias = new Set<string>();
  const chosen = [...named, ...inFiles]
    .filter(s => (seenAlias.has(s.alias) ? false : (seenAlias.add(s.alias), true)))
    .slice(0, 20);

  return formatContextText(
    'patch',
    files,
    chosen.map(s => ({
      alias: s.alias,
      signature: s.signature,
      kind: 'function' as const,
      name: s.alias,
    })),
    [],
    task.task,
    undefined,
    undefined,
  );
}

async function runTask(
  client: LlmClient,
  task: RepoTask,
  arm: Arm,
  dir: string,
  tmcDir: string,
  promptMode: 'create' | 'patch',
): Promise<TaskReport> {
  const prompt = arm === 'tmc' ? buildTmcPrompt(task, tmcDir) : buildDirectPrompt(task);
  const contextChars = prompt.length;

  let llm: LlmResult;
  try {
    llm = await client.complete([{ role: 'user', content: prompt }]);
  } catch (err) {
    return {
      id: task.id, arm, outcome: 'unparseable', detail: `llm_error: ${(err as Error).message}`,
      inputTokens: 0, outputTokens: 0, thinkingTokens: 0, contextChars, fromCache: false, patchText: '',
    };
  }

  const base = {
    id: task.id,
    arm,
    inputTokens: llm.usage.promptTokens,
    outputTokens: llm.usage.completionTokens,
    thinkingTokens: llm.usage.reasoningTokens,
    contextChars,
    fromCache: llm.cached,
  };

  if (arm === 'direct') {
    const fenced = llm.content.match(/```[a-zA-Z]*\n([\s\S]*?)```/);
    const code = (fenced?.[1] ?? llm.content)
      .replace(/^```[a-zA-Z]*\n?/, '')
      .replace(/\n?```$/, '')
      .trim();
    await writeFile(path.join(dir, task.file), `${code}\n`, 'utf-8');
  } else {
    const parsed = parseAgentOutput(llm.content);
    if (parsed.kind !== 'patch') {
      return { ...base, outcome: parsed.kind === 'noop' ? 'noop' : 'unparseable', detail: parsed.reason ?? parsed.kind, patchText: llm.content };
    }
    const op = parseOpcodePatch(parsed.patch);
    if (op.diagnostics.some(d => d.severity === 'error') || op.patches.length === 0) {
      return { ...base, outcome: 'unparseable', detail: `opcode_parse: ${JSON.stringify(op.diagnostics).slice(0, 200)}`, patchText: llm.content };
    }
    const applied = await applyOpcodePatches({ patches: op.patches, tmcDir, dryRun: false });
    if (!applied.ok) {
      return { ...base, outcome: 'patch_error', detail: `apply: ${JSON.stringify(applied.diagnostics).slice(0, 200)}`, patchText: llm.content };
    }
    if (applied.applied === 0) {
      return { ...base, outcome: 'patch_error', detail: 'applied 0 changes', patchText: llm.content };
    }
  }

  const { ok, detail } = await verify(dir, task);
  return { ...base, outcome: ok ? 'pass' : 'runtime_fail', detail, patchText: llm.content };
}

export async function runRealistic(
  options: RunRealisticOptions,
  arm: Arm,
): Promise<ArmMetrics> {
  const client = new LlmClient({
    apiKey: options.apiKey,
    model: options.model,
    cacheDir: options.cacheDir,
    temperature: options.temperature ?? 0,
    maxTokens: options.maxTokens ?? 2000,
    retries: 3,
  });

  const promptMode = options.promptMode ?? 'patch';
  const { dir, tmcDir } = await makeWorkspace();

  // The index build is a one-time cost that has to be paid before any task.
  // Measure it in characters so it can be reported honestly instead of being
  // omitted from the comparison.
  const indexChars = readFileSync(path.join(tmcDir, 'aliases.json'), 'utf-8').length;

  const reports: TaskReport[] = [];
  for (const task of REPO_TASKS) {
    process.stderr.write(`  [${arm}] ${task.id} ... `);
    const r = await runTask(client, task, arm, dir, tmcDir, promptMode);
    process.stderr.write(`${r.outcome}\n`);
    reports.push(r);
  }

  const passed = reports.filter(r => r.outcome === 'pass').length;
  const inputTokens = reports.reduce((s, r) => s + r.inputTokens, 0);
  const outputTokens = reports.reduce((s, r) => s + r.outputTokens, 0);
  const thinkingTokens = reports.reduce((s, r) => s + r.thinkingTokens, 0);

  const outcomes: Record<string, number> = {};
  for (const r of reports) outcomes[r.outcome] = (outcomes[r.outcome] ?? 0) + 1;

  return {
    arm,
    model: options.model,
    tasks: reports.length,
    passed,
    passRate: reports.length ? Number(((passed / reports.length) * 100).toFixed(1)) : 0,
    inputTokens,
    outputTokens,
    thinkingTokens,
    visibleOutputTokens: outputTokens - thinkingTokens,
    totalTokens: inputTokens + outputTokens,
    calls: reports.length,
    indexBuildInputTokens: Math.ceil(indexChars / 4),
    avgInputTokens: reports.length ? Math.round(inputTokens / reports.length) : 0,
    avgOutputTokens: reports.length ? Math.round(outputTokens / reports.length) : 0,
    avgThinkingTokens: reports.length ? Math.round(thinkingTokens / reports.length) : 0,
    totalUsd: 0,
    avgContextChars: reports.length
      ? Math.round(reports.reduce((s, r) => s + r.contextChars, 0) / reports.length)
      : 0,
    outcomes,
    reports,
  };
}

export async function runRealisticComparison(
  options: RunRealisticOptions,
): Promise<RealisticReport> {
  process.stderr.write('\n=== TMC arm ===\n');
  const tmc = await runRealistic(options, 'tmc');
  process.stderr.write('\n=== DIRECT arm ===\n');
  const direct = await runRealistic(options, 'direct');

  const pct = (from: number, to: number): number =>
    from ? Number((((from - to) / from) * 100).toFixed(1)) : 0;

  const sourceChars = Object.values(REPO_FIXTURE).reduce((s, c) => s + c.length, 0);
  const sourceLines = Object.values(REPO_FIXTURE).reduce((s, c) => s + c.split('\n').length, 0);

  // Amortised view: the index is built once, so its cost is spread over every
  // task. This is the number that decides whether the indexer pays for itself.
  const tmcAmortisedInput = tmc.inputTokens + tmc.indexBuildInputTokens;
  const directAmortisedInput = direct.inputTokens;

  return {
    model: options.model,
    fixture: { files: Object.keys(REPO_FIXTURE).length, sourceChars, sourceLines },
    tmc,
    direct,
    inputReductionPercent: pct(directAmortisedInput, tmcAmortisedInput),
    outputReductionPercent: pct(direct.outputTokens, tmc.outputTokens),
    thinkingReductionPercent: pct(direct.thinkingTokens, tmc.thinkingTokens),
    passRateDelta: Number((tmc.passRate - direct.passRate).toFixed(1)),
    indexBuildTaskEquivalents: tmc.avgInputTokens
      ? Number((tmc.indexBuildInputTokens / tmc.avgInputTokens).toFixed(2))
      : 0,
  };
}
