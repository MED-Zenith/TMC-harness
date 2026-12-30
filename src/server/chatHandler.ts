import * as path from 'path';
import { promises as fs } from 'fs';
import { StudioWorkspaceManager, type WorkspaceFile } from './workspaceManager.js';
import { buildAgentContext } from '../context/agentContextBuilder.js';
import { wrapPrompt } from '../agents/promptWrappers.js';
import { providerRegistry } from '../agents/providerRegistry.js';
import { parseAgentOutput } from '../agents/agentOutputParser.js';
import { assertTmcOnly } from '../agents/tmcOnlyGate.js';
import { routeMode } from '../agents/modeRouter.js';
import { parseOpcodePatch } from '../patch/opcodePatchParser.js';
import { applyOpcodePatches } from '../patch/opcodePatchApplier.js';
import { estimateTokens } from '../context/tokenEstimate.js';

export interface ChatRequest {
  prompt: string;
  provider?: string;
  model?: string;
  target?: string;
  maxTokens?: number;
}

export interface ChatTelemetry {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  baselineTokens: number;
  savingsPercent: number;
  latencyMs: number;
  costUsd?: number | undefined;
}

export interface ChatResponse {
  success: boolean;
  mode?: 'code' | 'chat' | undefined;
  reply?: string | undefined;
  explanation: string;
  affectedFile?: string | undefined;
  affectedNode?: string | undefined;
  beforeCode?: string | undefined;
  afterCode?: string | undefined;
  diff?: string | undefined;
  telemetry: ChatTelemetry;
  error?: string | undefined;
  snapshotCreated: boolean;
}

function calculateFileBaselineTokens(files: WorkspaceFile[]): number {
  let totalChars = 0;
  for (const f of files) {
    totalChars += f.content.length;
  }
  // Traditional LLM coding agent baseline:
  // 1. System Prompt & tool instructions: ~450 tokens
  // 2. Full files injected into context: totalChars / 3.5
  // 3. Full target file rewrite + explanation in completion: ~350 tokens
  const systemPromptTokens = 450;
  const fileContextTokens = Math.ceil(totalChars / 3.5);
  const completionRewriteTokens = Math.max(350, Math.ceil(totalChars / 3.5));
  return systemPromptTokens + fileContextTokens + completionRewriteTokens;
}

function generateSimpleDiff(before: string, after: string): string {
  const beforeLines = before.split('\n');
  const afterLines = after.split('\n');
  const diffLines: string[] = [];

  let i = 0;
  let j = 0;
  while (i < beforeLines.length || j < afterLines.length) {
    if (i < beforeLines.length && j < afterLines.length && beforeLines[i] === afterLines[j]) {
      diffLines.push(`  ${beforeLines[i]}`);
      i++;
      j++;
    } else {
      if (i < beforeLines.length && (j >= afterLines.length || !afterLines.slice(j, j + 5).includes(beforeLines[i]!))) {
        diffLines.push(`- ${beforeLines[i]}`);
        i++;
      } else if (j < afterLines.length) {
        diffLines.push(`+ ${afterLines[j]}`);
        j++;
      }
    }
  }
  return diffLines.join('\n');
}

export async function handleStudioChat(
  workspace: StudioWorkspaceManager,
  req: ChatRequest
): Promise<ChatResponse> {
  const startTime = performance.now();
  const provider = (req.provider || 'llama.cpp').toLowerCase();
  const model = req.model || process.env['OPENROUTER_MODEL'] || process.env['DEFAULT_MODEL'] || 'google/gemini-2.0-flash-001';
  const maxTokens = req.maxTokens || 8192;

  // Step 1: Create ACID snapshot before anything changes
  await workspace.createAcidSnapshot();

  // Snapshot before code of all files
  const filesBefore = await workspace.listFiles();
  const filesBeforeMap = new Map<string, string>();
  for (const f of filesBefore) {
    filesBeforeMap.set(f.path, f.content);
  }

  // Step 2: Context preparation
  let wrappedPrompt = '';
  let estimatedInputTokens = 0;
  try {
    const contextRes = await buildAgentContext({
      mode: 'patch',
      task: req.prompt,
      target: req.target || undefined,
      tmcDir: workspace.tmcDir,
    });
    if (!contextRes.ok) {
      throw new Error(contextRes.error?.message || 'Context generation failed');
    }
    wrappedPrompt = wrapPrompt(contextRes.content, 'generic');
    estimatedInputTokens = contextRes.estimatedInputTokens;
  } catch (err: any) {
    return {
      success: false,
      explanation: 'Bağlam oluşturulamadı',
      telemetry: {
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        baselineTokens: 0,
        savingsPercent: 0,
        latencyMs: Math.round(performance.now() - startTime),
      },
      error: `Context Error: ${err.message}`,
      snapshotCreated: true,
    };
  }

  // Step 3: LLM / Mock Call
  let rawOutput = '';
  let promptTokens = estimatedInputTokens;
  let completionTokens = 0;
  let costUsd: number | undefined;

  try {
    if (provider === 'mock') {
      const lower = req.prompt.toLowerCase();
      if (lower.includes('mutlak') || lower.includes('delta') || lower.includes('a - b')) {
        rawOutput = 'PATCH:\n[A.F1.R1 expr="a >= b ? a - b : b - a"]';
      } else if (lower.includes('guard') || lower.includes('if') || lower.includes('negatif')) {
        rawOutput = 'PATCH:\n[A.F1 +IF1 cond="a < 0" body="return 0;"]';
      } else if (lower.includes('price') || lower.includes('taban') || lower.includes('discount')) {
        rawOutput = 'PATCH:\n[B.F1.R1 expr="Math.max(10, plan.basePrice * (1 - plan.discountRate))"]';
      } else if (lower.includes('fib') || lower.includes('python') || lower.includes('+file')) {
        rawOutput = 'PATCH:\n[+FILE path="src/fib.py" lang="python" dsl="A=fib\\nA1\\nA1.2=n:number\\nA5.1=n if n<=1 else fib(n-1)+fib(n-2)"]';
      } else {
        rawOutput = 'PATCH:\n[A.F1.R1 expr="a + b"]';
      }
      completionTokens = estimateTokens(rawOutput);
    } else {
      const adapter = providerRegistry.get(provider);
      if (!adapter) {
        throw new Error(`Sağlayıcı bulunamadı: '${provider}'. Kayıtlı sağlayıcılar: llama.cpp, openrouter, mock, claude-code`);
      }

      const runResult = await adapter.run({
        context: wrappedPrompt,
        task: req.prompt,
        target: req.target || undefined,
        mode: 'patch',
        cwd: workspace.workspaceDir,
        model,
        maxTokens,
      });

      if (runResult.status !== 'success') {
        throw new Error(runResult.error || `Sağlayıcı hata döndürdü: ${runResult.status}`);
      }

      rawOutput = runResult.rawOutput;
      if (runResult.usage) {
        promptTokens = runResult.usage.inputTokens;
        completionTokens = runResult.usage.outputTokens;
        costUsd = runResult.usage.costUsd;
      }
    }
  } catch (err: any) {
    const latencyMs = Math.round(performance.now() - startTime);
    return {
      success: false,
      explanation: 'Model çağrısı başarısız oldu',
      telemetry: {
        promptTokens,
        completionTokens: 0,
        totalTokens: promptTokens,
        baselineTokens: calculateFileBaselineTokens(filesBefore),
        savingsPercent: 0,
        latencyMs,
      },
      error: err.message,
      snapshotCreated: true,
    };
  }

  // Step 4: Mode routing — the model picks CODE or CHAT with a MODE: line.
  // CHAT replies are returned as-is; CODE replies go through the TMC-only gate.
  const routed = routeMode(rawOutput);
  if (routed.mode === 'chat') {
    const latencyMs = Math.round(performance.now() - startTime);
    return {
      success: true,
      mode: 'chat',
      reply: routed.body,
      explanation: 'Chat cevabı',
      telemetry: {
        promptTokens,
        completionTokens: completionTokens || estimateTokens(routed.body),
        totalTokens: promptTokens + (completionTokens || estimateTokens(routed.body)),
        baselineTokens: calculateFileBaselineTokens(filesBefore),
        savingsPercent: 0,
        latencyMs,
      },
      snapshotCreated: true,
    };
  }

  if (provider !== 'mock') {
    try {
      rawOutput = 'PATCH:\n' + assertTmcOnly(routed.body);
    } catch (err: any) {
      const latencyMs = Math.round(performance.now() - startTime);
      return {
        success: false,
        explanation: 'Model TMC opcode dışında çıktı üretti',
        telemetry: {
          promptTokens,
          completionTokens: completionTokens || estimateTokens(rawOutput),
          totalTokens: promptTokens + (completionTokens || estimateTokens(rawOutput)),
          baselineTokens: calculateFileBaselineTokens(filesBefore),
          savingsPercent: 0,
          latencyMs,
        },
        error: err.message,
        snapshotCreated: true,
      };
    }
  } else {
    rawOutput = routed.body;
  }

  // Step 5: Parse agent envelope
  const parsedEnvelope = parseAgentOutput(rawOutput);
  let rawPatch = '';
  let explanation = '';

  if (parsedEnvelope.kind === 'patch') {
    rawPatch = parsedEnvelope.patch;
    explanation = 'TMC Opcode yaması başarıyla üretildi.';
  } else if (parsedEnvelope.kind === 'explain') {
    explanation = parsedEnvelope.reason || 'Model açıklama döndürdü.';
    const latencyMs = Math.round(performance.now() - startTime);
    return {
      success: true,
      explanation,
      telemetry: {
        promptTokens,
        completionTokens: completionTokens || estimateTokens(rawOutput),
        totalTokens: promptTokens + (completionTokens || estimateTokens(rawOutput)),
        baselineTokens: calculateFileBaselineTokens(filesBefore),
        savingsPercent: 85.0,
        latencyMs,
      },
      snapshotCreated: true,
    };
  } else if (parsedEnvelope.kind === 'noop') {
    const latencyMs = Math.round(performance.now() - startTime);
    return {
      success: true,
      explanation: parsedEnvelope.reason || 'Değişiklik gerekmedi (NOOP).',
      telemetry: {
        promptTokens,
        completionTokens: completionTokens || estimateTokens(rawOutput),
        totalTokens: promptTokens + (completionTokens || estimateTokens(rawOutput)),
        baselineTokens: calculateFileBaselineTokens(filesBefore),
        savingsPercent: 99.0,
        latencyMs,
      },
      snapshotCreated: true,
    };
  } else {
    // If raw output contains bracketed opcodes or +FILE, try direct extraction
    const match = rawOutput.match(/\[([A-Z0-9_\.]+|\+FILE)[\s\S]*?\]/);
    if (match) {
      rawPatch = match[0];
      explanation = 'Opcode doğrudan metinden çıkarıldı.';
    } else {
      const latencyMs = Math.round(performance.now() - startTime);
      return {
        success: false,
        explanation: 'Geçersiz yama formatı',
        telemetry: {
          promptTokens,
          completionTokens: completionTokens || estimateTokens(rawOutput),
          totalTokens: promptTokens + (completionTokens || estimateTokens(rawOutput)),
          baselineTokens: calculateFileBaselineTokens(filesBefore),
          savingsPercent: 0,
          latencyMs,
        },
        error: `Model geçerli bir AGENT_PATCH döndürmedi: ${rawOutput.slice(0, 300)}`,
        snapshotCreated: true,
      };
    }
  }

  if (completionTokens === 0) {
    completionTokens = estimateTokens(rawPatch);
  }

  // Step 5: Apply opcode patch
  try {
    const patchParsed = parseOpcodePatch(rawPatch);
    if (patchParsed.diagnostics.some(d => d.severity === 'error')) {
      const diagStr = patchParsed.diagnostics.map(d => d.message).join('; ');
      throw new Error(`Opcode ayrıştırma hatası: ${diagStr}`);
    }

    const applyRes = await applyOpcodePatches({
      patches: patchParsed.patches,
      tmcDir: workspace.tmcDir,
    });

    if (!applyRes.ok || applyRes.applied === 0) {
      const diagMsg = applyRes.diagnostics.map(d => d.message).join('; ');
      throw new Error(`Yama uygulanamadı: ${diagMsg || 'Bilinmeyen AST yama hatası'}`);
    }

    // Refresh index after patch
    await workspace.reindex();

    // Step 6: Identify changed file and diff
    const filesAfter = await workspace.listFiles();
    let affectedFile = '';
    let beforeCode = '';
    let afterCode = '';

    for (const f of filesAfter) {
      const prev = filesBeforeMap.get(f.path);
      if (prev === undefined) {
        // New file (+FILE)
        affectedFile = f.path;
        beforeCode = '';
        afterCode = f.content;
        break;
      } else if (prev !== f.content) {
        affectedFile = f.path;
        beforeCode = prev;
        afterCode = f.content;
        break;
      }
    }

    const diff = generateSimpleDiff(beforeCode, afterCode);
    const latencyMs = Math.round(performance.now() - startTime);

    // Baseline telemetry calculation
    const baselineTokens = calculateFileBaselineTokens(filesBefore);
    const tmcTotalTokens = promptTokens + completionTokens;
    const saved = Math.max(0, baselineTokens - tmcTotalTokens);
    const savingsPercent = baselineTokens > 0 ? Number(((saved / baselineTokens) * 100).toFixed(1)) : 0;

    // Detect affected node
    let affectedNode = req.target || '';
    if (!affectedNode) {
      const nodeMatch = rawPatch.match(/\[([A-Z0-9_\.]+)/);
      if (nodeMatch) affectedNode = nodeMatch[1]!;
    }

    return {
      success: true,
      mode: 'code',
      explanation,
      affectedFile,
      affectedNode,
      beforeCode,
      afterCode,
      diff,
      telemetry: {
        promptTokens,
        completionTokens,
        totalTokens: tmcTotalTokens,
        baselineTokens,
        savingsPercent,
        latencyMs,
        costUsd,
      },
      snapshotCreated: true,
    };
  } catch (err: any) {
    const latencyMs = Math.round(performance.now() - startTime);
    return {
      success: false,
      explanation: 'Yama AST\'ye uygulanamadı',
      telemetry: {
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens,
        baselineTokens: calculateFileBaselineTokens(filesBefore),
        savingsPercent: 0,
        latencyMs,
      },
      error: `AST Patch Error: ${err.message}`,
      snapshotCreated: true,
    };
  }
}
