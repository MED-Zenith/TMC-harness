import { execFile } from 'child_process';
import { existsSync } from 'fs';
import { mkdtemp, mkdir, readFile, writeFile, copyFile } from 'fs/promises';
import { tmpdir } from 'os';
import * as path from 'path';

import { buildAgentRegistry } from '../indexer/agentAliasBuilder.js';
import { saveAgentAliasRegistry, saveAgentNodeRegistry, saveAgentRepoIndex } from '../indexer/agentAliasStorage.js';
import { parseAgentOutput } from '../agents/agentOutputParser.js';
import { parseOpcodePatch, applyOpcodePatches } from '../patch/index.js';
import { formatContextText } from '../context/contextFormatter.js';
import { LlmClient, type LlmResult } from './llmClient.js';
import { EDIT_FIXTURE, EDIT_TASKS, type EditTask } from './tasks.js';

export type EditOutcome =
  | 'pass'
  | 'noop'
  | 'unparseable'
  | 'patch_error'
  | 'no_change'
  | 'regression'
  | 'runtime_fail';

export interface EditReport {
  id: string;
  arm: 'tmc' | 'direct';
  outcome: EditOutcome;
  detail: string;
  rawResponse: string;
  promptTokens: number;
  completionTokens: number;
  cost: number;
  fromCache: boolean;
  /** True when the untouched parts of the file survived. */
  otherFunctionsIntact: boolean;
}

export interface EditArmSummary {
  arm: 'tmc' | 'direct';
  total: number;
  passed: number;
  passRate: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalTokens: number;
  tokensPerPass: number | null;
  cost: number;
  outcomes: Record<string, number>;
  /** How much of the repo the model had to read, in characters. */
  avgContextChars: number;
  reports: EditReport[];
}

export interface EditComparison {
  model: string;
  tmc: EditArmSummary;
  direct: EditArmSummary;
  tokenSavingPercent: number;
  passRateDelta: number;
  contextReductionPercent: number;
}

export interface RunEditOptions {
  apiKey: string;
  model: string;
  cacheDir: string;
  temperature?: number | undefined;
  maxTokens?: number | undefined;
}

function execFileRun(cmd: string, args: string[], cwd: string): Promise<{ code: number; out: string }> {
  return new Promise(resolve => {
    execFile(cmd, args, { cwd, timeout: 60_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: `${stdout}${stderr}` });
    });
  });
}

/** Set up a workspace containing the fixture, its index, and a runner script. */
async function makeEditWorkspace(): Promise<{ dir: string; tmcDir: string }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'tmc-edit-'));
  const tmcDir = path.join(dir, '.tmc');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'service.ts'), EDIT_FIXTURE, 'utf-8');

  const reg = await buildAgentRegistry({ rootDir: dir });
  await saveAgentAliasRegistry(tmcDir, reg.registry);
  await saveAgentNodeRegistry(tmcDir, reg.nodeRegistry);
  await saveAgentRepoIndex(tmcDir, reg.repoIndex);
  return { dir, tmcDir };
}

/**
 * Do the unrelated parts of the file survive?
 *
 * A patch that quietly drops or rewrites something else is a failure even if
 * the requested change landed, so this is tracked separately.
 */
function otherFunctionsIntact(source: string): boolean {
  return (
    source.includes('export function getUserName') &&
    source.includes('export function formatCount') &&
    source.includes('export function clampScore') &&
    source.includes('export interface User')
  );
}

/**
 * Remove the runner scaffolding a task's `verify` block carries.
 *
 * The task text is written to be readable on its own (it imports the module and
 * defines its own assert helper). The harness concatenates it onto the patched
 * file instead, so the import and the helper definition have to go or the check
 * fails to compile for reasons that have nothing to do with the patch.
 */
export function stripVerifyScaffold(verify: string): string {
  return verify
    .split('\n')
    .filter(line => !/^\s*import\s/.test(line))
    .filter(line => !/^\s*function\s+_a\s*\(/.test(line))
    .filter(line => !/^\s*console\.log\("OK"\);\s*$/.test(line))
    .join('\n');
}

async function verifyEdit(
  dir: string,
  task: EditTask,
): Promise<{ ok: boolean; detail: string; intact: boolean }> {
  const service = path.join(dir, 'service.ts');
  const source = await readFile(service, 'utf-8');
  const intact = otherFunctionsIntact(source);

  // Concatenate rather than import: the functions are then in scope, and we do
  // not depend on a TS loader resolving an extensionless specifier.
  // The assert helper is defined here, so drop any copy the task text carries —
  // a duplicate declaration is a compile error, not a test failure.
  const checks = stripVerifyScaffold(task.verify);

  const runner = path.join(dir, 'check.ts');
  await writeFile(
    runner,
    `${source}\n\nfunction _a(c: boolean, m: string): void { if (!c) throw new Error(m); }\n${checks}\nconsole.log("OK");\n`,
    'utf-8',
  );

  const r = await execFileRun(process.execPath, ['--experimental-strip-types', runner], dir);
  const out = r.out || '';
  const ok = r.code === 0 && /OK/.test(out);
  return {
    ok,
    intact,
    detail: ok ? 'verified' : out.trim().slice(0, 400) || `exit ${r.code}`,
  };
}

type AgentSymbolKind =
  | 'function' | 'variable' | 'interface' | 'class' | 'type' | 'html-element' | 'css-rule';

function buildEditPromptTmc(
  task: EditTask,
  symbols: Array<{ alias: string; signature: string; kind?: AgentSymbolKind | undefined; name?: string | undefined }>,
  files: Array<{ alias: string; path: string }>,
): string {
  return formatContextText(
    'patch',
    files.map(f => ({ alias: f.alias, path: f.path })),
    symbols.map(s => ({
      alias: s.alias,
      signature: s.signature,
      kind: s.kind ?? ('function' as const),
      name: s.name ?? s.signature,
    })),
    [],
    task.task,
    undefined,
    undefined,
  );
}

function buildEditPromptDirect(task: EditTask, source: string): string {
  return [
    'Edit the following TypeScript file so that:',
    task.task,
    '',
    'Reply with the complete updated file contents only. No explanation.',
    '',
    '--- service.ts ---',
    source,
  ].join('\n');
}

interface SymbolLike {
  alias: string;
  signature: string;
  file?: string;
  kind?: AgentSymbolKind;
}

interface FileLike {
  alias: string;
  path: string;
}

async function loadIndexShapes(
  tmcDir: string,
): Promise<{ symbols: SymbolLike[]; files: FileLike[] }> {
  const { readFile: rf } = await import('fs/promises');
  const readJson = async (name: string): Promise<any> => {
    const p = path.join(tmcDir, name);
    return existsSync(p) ? JSON.parse(await rf(p, 'utf-8')) : null;
  };
  const aliasReg = await readJson('aliases.json');
  const symbols: SymbolLike[] = aliasReg?.symbols ?? [];
  const seen = new Map<string, string>();
  const files: FileLike[] = [];
  for (const s of symbols) {
    const file = typeof s.file === 'string' ? s.file : '';
    if (file && !seen.has(file)) {
      seen.set(file, file);
      files.push({ alias: `A.F${files.length + 1}`, path: file });
    }
  }
  return { symbols, files };
}

export async function runEditArm(
  options: RunEditOptions,
  arm: 'tmc' | 'direct',
): Promise<EditArmSummary> {
  const client = new LlmClient({
    apiKey: options.apiKey,
    model: options.model,
    cacheDir: options.cacheDir,
    temperature: options.temperature ?? 0,
    maxTokens: options.maxTokens ?? 1500,
    retries: 3,
  });

  const reports: EditReport[] = [];
  const contextChars: number[] = [];

  for (const task of EDIT_TASKS) {
    process.stderr.write(`  [edit:${arm}] ${task.id} ... `);
    const { dir, tmcDir } = await makeEditWorkspace();

    let prompt: string;
    if (arm === 'tmc') {
      const { symbols, files } = await loadIndexShapes(tmcDir);
      prompt = buildEditPromptTmc(task, symbols, files);
    } else {
      prompt = buildEditPromptDirect(task, EDIT_FIXTURE);
    }
    contextChars.push(prompt.length);

    let llm: LlmResult;
    try {
      llm = await client.complete([{ role: 'user', content: prompt }]);
    } catch (err) {
      reports.push({
        id: task.id, arm, outcome: 'unparseable', detail: `llm_error: ${(err as Error).message}`,
        rawResponse: '', promptTokens: 0, completionTokens: 0, cost: 0, fromCache: false,
        otherFunctionsIntact: true,
      });
      process.stderr.write('llm_error\n');
      continue;
    }

    const base = {
      id: task.id,
      arm,
      rawResponse: llm.content,
      promptTokens: llm.usage.promptTokens,
      completionTokens: llm.usage.completionTokens,
      cost: llm.usage.cost,
      fromCache: llm.cached,
    } as const;

    if (arm === 'direct') {
      const fenced = llm.content.match(/```[a-zA-Z]*\n([\s\S]*?)```/);
      const code = (fenced?.[1] ?? llm.content).replace(/^```[a-zA-Z]*\n?/, '').replace(/\n?```$/, '').trim();
      await writeFile(path.join(dir, 'service.ts'), `${code}\n`, 'utf-8');
    } else {
      const parsed = parseAgentOutput(llm.content);
      if (parsed.kind !== 'patch') {
        reports.push({
          ...base,
          outcome: parsed.kind === 'noop' ? 'noop' : 'unparseable',
          detail: parsed.reason ?? `kind=${parsed.kind}`,
          otherFunctionsIntact: true,
        });
        process.stderr.write(`${parsed.kind}\n`);
        continue;
      }
      const op = parseOpcodePatch(parsed.patch);
      if (op.diagnostics.some(d => d.severity === 'error') || op.patches.length === 0) {
        reports.push({
          ...base,
          outcome: 'unparseable',
          detail: `opcode_parse: ${JSON.stringify(op.diagnostics).slice(0, 250)}`,
          otherFunctionsIntact: true,
        });
        process.stderr.write('unparseable\n');
        continue;
      }
      const applied = await applyOpcodePatches({ patches: op.patches, tmcDir, dryRun: false });
      if (!applied.ok) {
        reports.push({
          ...base,
          outcome: 'patch_error',
          detail: `apply: ${JSON.stringify(applied.diagnostics).slice(0, 250)}`,
          otherFunctionsIntact: true,
        });
        process.stderr.write('patch_error\n');
        continue;
      }
      if (applied.applied === 0) {
        reports.push({ ...base, outcome: 'no_change', detail: 'patch applied 0 changes', otherFunctionsIntact: true });
        process.stderr.write('no_change\n');
        continue;
      }
    }

    const { ok, detail, intact } = await verifyEdit(dir, task);
    const outcome: EditOutcome = ok ? 'pass' : !intact ? 'regression' : 'runtime_fail';
    reports.push({ ...base, outcome, detail, otherFunctionsIntact: intact });
    process.stderr.write(`${outcome}\n`);
  }

  const passed = reports.filter(r => r.outcome === 'pass').length;
  const totalPromptTokens = reports.reduce((s, r) => s + r.promptTokens, 0);
  const totalCompletionTokens = reports.reduce((s, r) => s + r.completionTokens, 0);
  const passTokens = reports.filter(r => r.outcome === 'pass').reduce((s, r) => s + r.promptTokens + r.completionTokens, 0);
  const outcomes: Record<string, number> = {};
  for (const r of reports) outcomes[r.outcome] = (outcomes[r.outcome] ?? 0) + 1;

  return {
    arm,
    total: reports.length,
    passed,
    passRate: reports.length ? Number(((passed / reports.length) * 100).toFixed(1)) : 0,
    totalPromptTokens,
    totalCompletionTokens,
    totalTokens: totalPromptTokens + totalCompletionTokens,
    tokensPerPass: passed ? Math.round(passTokens / passed) : null,
    cost: reports.reduce((s, r) => s + r.cost, 0),
    outcomes,
    avgContextChars: contextChars.length
      ? Math.round(contextChars.reduce((a, b) => a + b, 0) / contextChars.length)
      : 0,
    reports,
  };
}

export async function runEditComparison(options: RunEditOptions): Promise<EditComparison> {
  const tmc = await runEditArm(options, 'tmc');
  const direct = await runEditArm(options, 'direct');

  const tokenSavingPercent = direct.totalTokens
    ? Number((((direct.totalTokens - tmc.totalTokens) / direct.totalTokens) * 100).toFixed(1))
    : 0;
  const contextReductionPercent = direct.avgContextChars
    ? Number((((direct.avgContextChars - tmc.avgContextChars) / direct.avgContextChars) * 100).toFixed(1))
    : 0;

  return {
    model: options.model,
    tmc,
    direct,
    tokenSavingPercent,
    passRateDelta: Number((tmc.passRate - direct.passRate).toFixed(1)),
    contextReductionPercent,
  };
}
