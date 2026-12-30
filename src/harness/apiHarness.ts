import { promises as fs, existsSync, readFileSync } from 'fs';
import * as path from 'path';
import chalk from 'chalk';
import { HARNESS_SCENARIOS, type HarnessScenario } from './testFixtures.js';
import { buildAgentRegistry, buildRepoIndexText } from '../indexer/agentAliasBuilder.js';
import {
  saveAgentAliasRegistry,
  saveAgentNodeRegistry,
  saveAgentRepoIndex,
  saveAgentRepoIndexText,
} from '../indexer/agentAliasStorage.js';
import { buildAgentContext } from '../context/agentContextBuilder.js';
import { wrapPrompt } from '../agents/promptWrappers.js';
import { providerRegistry } from '../agents/providerRegistry.js';
import { parseAgentOutput } from '../agents/agentOutputParser.js';
import { assertTmcOnly } from '../agents/tmcOnlyGate.js';
import { routeMode } from '../agents/modeRouter.js';
import { parseOpcodePatch } from '../patch/opcodePatchParser.js';
import { applyOpcodePatches } from '../patch/opcodePatchApplier.js';
import { estimateTokens } from '../context/tokenEstimate.js';
import { envFileCandidates } from '../cli/envFiles.js';

// ── Environment Loading ───────────────────────────────────────────────────

function loadEnvironment(): void {
  const candidates = envFileCandidates(process.cwd());
  for (const envPath of candidates) {
    if (existsSync(envPath)) {
      try {
        const content = readFileSync(envPath, 'utf-8');
        for (const line of content.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith('#')) continue;
          const eqIdx = trimmed.indexOf('=');
          if (eqIdx > 0) {
            const key = trimmed.slice(0, eqIdx).trim();
            let val = trimmed.slice(eqIdx + 1).trim();
            if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
              val = val.slice(1, -1);
            }
            if (process.env[key] === undefined) {
              process.env[key] = val;
            }
          }
        }
      } catch {}
    }
  }
}

// ── Types ─────────────────────────────────────────────────────────────────

export interface ScenarioTelemetryResult {
  id: string;
  name: string;
  targetLanguage: string;
  status: 'PASSED' | 'FAILED' | 'SKIPPED';
  tmcInputTokens: number;
  tmcOutputTokens: number;
  tmcTotalTokens: number;
  baselineTokens: number;
  savingsPercent: number;
  latencyMs: number;
  costUsd?: number | undefined;
  rawPatch?: string | undefined;
  details?: Record<string, any> | undefined;
  error?: string | undefined;
}

export interface HarnessRunOptions {
  provider?: string | undefined;
  model?: string | undefined;
  scenarioId?: string | undefined;
  mock?: boolean | undefined;
}

// ── Baseline Calculator ───────────────────────────────────────────────────

function calculateBaselineTokens(scenario: HarnessScenario, sandboxDir: string): number {
  let promptText = scenario.task;
  let responseText = '';

  for (const [relPath, content] of Object.entries(scenario.initialFiles)) {
    promptText += `\nFile: ${relPath}\n${content}`;
  }

  // Baseline assumes rewriting the entire file or generating whole files
  if (scenario.id === '01_ast_update_node') {
    responseText = `export function calculateFinalPrice(basePrice: number, discount: number): number {\n  return Math.max(0, basePrice - discount);\n}\n`;
  } else if (scenario.id === '02_ast_insert_and_delete') {
    responseText = `export function getUserById(userId: number): string {\n  if (userId <= 0) {\n    throw new Error("Invalid user ID");\n  }\n  return "user_" + userId;\n}\n`;
  } else if (scenario.id === '03_multi_target_create_file') {
    responseText = `def add(a: float, b: float) -> float:\n    return a + b\n\nif __name__ == '__main__':\n    add(1, 2)\n`;
  } else if (scenario.id === '04_compact_web_dsl') {
    responseText = `<!DOCTYPE html>\n<html>\n<head>\n  <title>TMC Arena</title>\n  <link rel="stylesheet" href="arena.css">\n</head>\n<body>\n  <div class="hud">HP: 100</div>\n  <canvas id="game" width="800" height="600"></canvas>\n</body>\n</html>\n\n.hud {\n  background: #111827;\n}\n#game {\n  border: 2px solid #22d3ee;\n}\n`;
  } else {
    responseText = `export function sum(a: number, b: number): number {\n  return a + b;\n}\n`;
  }

  return estimateTokens(promptText) + estimateTokens(responseText);
}

// ── Main Harness Runner ───────────────────────────────────────────────────

export async function runApiHarness(options: HarnessRunOptions = {}): Promise<{
  success: boolean;
  results: ScenarioTelemetryResult[];
  reportPath: string;
}> {
  loadEnvironment();

  console.log(chalk.bold.cyan('\n🚀 TMC (Token Minimized Coder) — Uçtan Uca Canlı API Test Harness'));
  console.log(chalk.gray('═'.repeat(75)));

  // 1. Resolve Provider & Model
  let provider = options.provider;
  if (options.mock) {
    provider = 'mock';
  } else if (!provider) {
    provider = process.env['FREEPI_API_KEY'] ? 'freepi'
      : process.env['OPENROUTER_API_KEY'] ? 'openrouter' : 'mock';
  }

  const apiKey = process.env['FREEPI_API_KEY'] || process.env['OPENROUTER_API_KEY'];
  const model = options.model || process.env['FREEPI_MODEL'] || process.env['OPENROUTER_MODEL'] || process.env['DEFAULT_MODEL'] || 'anthropic/claude-haiku-5.5';

  console.log(chalk.yellow(`[Ortam Bilgisi]`));
  console.log(`  Sağlayıcı (Provider) : ${chalk.bold.magenta(provider)}`);
  console.log(`  Model                : ${chalk.bold.blue(model)}`);
  console.log(`  API Anahtarı Durumu  : ${apiKey ? chalk.green('Mevcut (OpenRouter)') : chalk.red('Mevcut Değil (Mock moduna geçilebilir)')}`);

  if ((provider === 'openrouter' || provider === 'freepi') && !apiKey) {
    console.log(chalk.red('\n❌ HATA: OPENROUTER_API_KEY ortam değişkeni bulunamadı.'));
    console.log(chalk.gray('Lütfen .env dosyasını kontrol edin veya mock test için --provider mock bayrağını kullanın.\n'));
    process.exit(1);
  }

  const sandboxBase = path.resolve('.tmc_harness_sandbox');
  await fs.mkdir(sandboxBase, { recursive: true });

  const activeScenarios = options.scenarioId
    ? HARNESS_SCENARIOS.filter(s => s.id === options.scenarioId)
    : HARNESS_SCENARIOS;

  if (activeScenarios.length === 0) {
    console.log(chalk.red(`❌ Belirtilen senaryo bulunamadı: ${options.scenarioId}`));
    return { success: false, results: [], reportPath: '' };
  }

  const results: ScenarioTelemetryResult[] = [];
  let allPassed = true;

  // 2. Iterate Scenarios
  for (let idx = 0; idx < activeScenarios.length; idx++) {
    const scenario = activeScenarios[idx]!;
    const testNum = idx + 1;
    console.log(chalk.gray('\n' + '─'.repeat(75)));
    console.log(chalk.bold.white(`[${testNum}/${activeScenarios.length}] ${scenario.name}`));
    console.log(chalk.gray(`Hedef Dil: ${scenario.targetLanguage} | ID: ${scenario.id}`));
    console.log(chalk.italic.gray(`Görev: "${scenario.task}"`));

    const scenarioDir = path.join(sandboxBase, scenario.id);
    const tmcDir = path.join(scenarioDir, '.tmc');

    // Step A: Setup Sandbox
    try {
      await fs.rm(scenarioDir, { recursive: true, force: true });
      await fs.mkdir(scenarioDir, { recursive: true });
      await fs.mkdir(tmcDir, { recursive: true });

      for (const [relFile, content] of Object.entries(scenario.initialFiles)) {
        const fullFilePath = path.join(scenarioDir, relFile);
        await fs.mkdir(path.dirname(fullFilePath), { recursive: true });
        await fs.writeFile(fullFilePath, content, 'utf-8');
      }
      console.log(chalk.green(`  ✓ Sandbox hazırlandı (.tmc_harness_sandbox/${scenario.id})`));
    } catch (err: any) {
      console.log(chalk.red(`  ❌ Sandbox oluşturma hatası: ${err.message}`));
      results.push({
        id: scenario.id,
        name: scenario.name,
        targetLanguage: scenario.targetLanguage,
        status: 'FAILED',
        tmcInputTokens: 0,
        tmcOutputTokens: 0,
        tmcTotalTokens: 0,
        baselineTokens: 0,
        savingsPercent: 0,
        latencyMs: 0,
        error: err.message,
      });
      allPassed = false;
      continue;
    }

    // Step B: Indexing
    try {
      const regResult = await buildAgentRegistry({ rootDir: scenarioDir });
      await saveAgentAliasRegistry(tmcDir, regResult.registry);
      await saveAgentNodeRegistry(tmcDir, regResult.nodeRegistry);
      await saveAgentRepoIndex(tmcDir, regResult.repoIndex);
      const textIndex = buildRepoIndexText(regResult.repoIndex);
      await saveAgentRepoIndexText(tmcDir, textIndex);
      console.log(chalk.green(`  ✓ Repo indekslendi (${regResult.repoIndex.summary.fileCount} dosya, ${regResult.repoIndex.summary.symbolCount} sembol, ${regResult.repoIndex.summary.nodeCount} düğüm)`));
    } catch (err: any) {
      console.log(chalk.red(`  ❌ İndeksleme hatası: ${err.message}`));
      results.push({
        id: scenario.id,
        name: scenario.name,
        targetLanguage: scenario.targetLanguage,
        status: 'FAILED',
        tmcInputTokens: 0,
        tmcOutputTokens: 0,
        tmcTotalTokens: 0,
        baselineTokens: 0,
        savingsPercent: 0,
        latencyMs: 0,
        error: err.message,
      });
      allPassed = false;
      continue;
    }

    // Step C: Build Minimal Context
    let wrappedPrompt = '';
    let estimatedInputTokens = 0;
    try {
      const contextRes = await buildAgentContext({
        mode: 'patch',
        task: scenario.task,
        target: scenario.targetAlias,
        tmcDir,
      });
      if (!contextRes.ok) {
        throw new Error(contextRes.error?.message || 'Context generation failed');
      }
      wrappedPrompt = wrapPrompt(contextRes.content, 'generic');
      estimatedInputTokens = contextRes.estimatedInputTokens;
      console.log(chalk.green(`  ✓ TMC Bağlam paketi oluşturuldu (≈${estimatedInputTokens} input token)`));
    } catch (err: any) {
      console.log(chalk.red(`  ❌ Bağlam oluşturma hatası: ${err.message}`));
      results.push({
        id: scenario.id,
        name: scenario.name,
        targetLanguage: scenario.targetLanguage,
        status: 'FAILED',
        tmcInputTokens: 0,
        tmcOutputTokens: 0,
        tmcTotalTokens: 0,
        baselineTokens: 0,
        savingsPercent: 0,
        latencyMs: 0,
        error: err.message,
      });
      allPassed = false;
      continue;
    }

    // Step D: Execution (Custom Runner or Model API Call)
    const startTime = performance.now();
    let rawPatch = '';
    let tmcInputTokens = estimatedInputTokens;
    let tmcOutputTokens = 0;
    let costUsd: number | undefined;

    if (scenario.runCustom) {
      console.log(chalk.cyan(`  ⚡ Özel Senaryo Koşucusu Başlatılıyor (ACID / Self-Healing)...`));
      try {
        const customRes = await scenario.runCustom({
          scenario,
          sandboxDir: scenarioDir,
          tmcDir,
          provider,
          model,
          apiKey: apiKey ?? undefined,
        });
        const latencyMs = Math.round(performance.now() - startTime);

        if (!customRes.ok) {
          throw new Error(customRes.message);
        }

        rawPatch = customRes.patchRaw || scenario.mockPatch;
        tmcOutputTokens = estimateTokens(rawPatch);
        const baselineTokens = calculateBaselineTokens(scenario, scenarioDir);
        const tmcTotalTokens = tmcInputTokens + tmcOutputTokens;
        const savedTokens = Math.max(0, baselineTokens - tmcTotalTokens);
        const savingsPercent = baselineTokens > 0 ? Number(((savedTokens / baselineTokens) * 100).toFixed(1)) : 0;

        console.log(chalk.green(`  ✓ ${customRes.message}`));
        console.log(chalk.blue(`  📊 Telemetri: TMC=${tmcTotalTokens} tok | Geleneksel=${baselineTokens} tok | Tasarruf=%${savingsPercent} | Süre=${latencyMs}ms`));

        const passResult: ScenarioTelemetryResult = {
          id: scenario.id,
          name: scenario.name,
          targetLanguage: scenario.targetLanguage,
          status: 'PASSED',
          tmcInputTokens,
          tmcOutputTokens,
          tmcTotalTokens,
          baselineTokens,
          savingsPercent,
          latencyMs,
          rawPatch,
        };
        if (costUsd !== undefined) passResult.costUsd = costUsd;
        if (customRes.details !== undefined) passResult.details = customRes.details;

        results.push(passResult);
        continue;
      } catch (err: any) {
        const latencyMs = Math.round(performance.now() - startTime);
        console.log(chalk.red(`  ❌ Özel senaryo hatası: ${err.message}`));
        results.push({
          id: scenario.id,
          name: scenario.name,
          targetLanguage: scenario.targetLanguage,
          status: 'FAILED',
          tmcInputTokens,
          tmcOutputTokens: 0,
          tmcTotalTokens: tmcInputTokens,
          baselineTokens: calculateBaselineTokens(scenario, scenarioDir),
          savingsPercent: 0,
          latencyMs,
          error: err.message,
        });
        allPassed = false;
        continue;
      }
    }

    // Standard API Call
    let rawOutput = '';
    try {
      if (provider === 'mock') {
        rawOutput = `PATCH:\n${scenario.mockPatch}`;
        console.log(chalk.yellow(`  ⚡ [Mock Sağlayıcı] Deterministik yama simüle edildi.`));
      } else {
        console.log(chalk.cyan(`  ⚡ [${provider}] Modele canlı istek gönderiliyor (${model})...`));
        const adapter = providerRegistry.get(provider);
        if (!adapter) throw new Error(`Provider not registered: ${provider}`);

        const runResult = await adapter.run({
          context: wrappedPrompt,
          task: scenario.task,
          target: scenario.targetAlias,
          mode: 'patch',
          cwd: scenarioDir,
        });

        if (runResult.status !== 'success') {
          throw new Error(runResult.error || `Provider failed with status: ${runResult.status}`);
        }

        rawOutput = runResult.rawOutput;
        if (runResult.usage) {
          tmcInputTokens = runResult.usage.inputTokens;
          tmcOutputTokens = runResult.usage.outputTokens;
          costUsd = runResult.usage.costUsd;
        }
      }

      const latencyMs = Math.round(performance.now() - startTime);

      // Mode line (MODE: CODE / MODE: CHAT) is stripped before the TMC-only gate.
      const routed = routeMode(rawOutput);
      if (routed.mode === 'chat') {
        throw new Error(`Model CHAT modunda cevap verdi, kod yamasi uretmedi: ${routed.body.slice(0, 200)}`);
      }
      rawOutput = routed.body;

      // TMC-only gate: free-form code is rejected before decode/apply.
      if (provider !== 'mock') {
        try {
          rawOutput = 'PATCH:\n' + assertTmcOnly(rawOutput);
        } catch (err: any) {
          throw new Error(`TMC-only gate: ${err.message}`);
        }
      }

      // Parse Agent Output Envelope
      const parsedEnvelope = parseAgentOutput(rawOutput);
      if (parsedEnvelope.kind !== 'patch') {
        throw new Error(`Model geçerli bir yama döndürmedi: ${parsedEnvelope.kind} (${(parsedEnvelope as any).reason || 'no reason'})`);
      }

      rawPatch = parsedEnvelope.patch;
      if (tmcOutputTokens === 0) {
        tmcOutputTokens = estimateTokens(rawPatch);
      }

      console.log(chalk.green(`  ✓ Modelden geçerli yama alındı (${latencyMs}ms, ${tmcOutputTokens} output token)`));
      console.log(chalk.gray(`    Yama:`));
      rawPatch.split('\n').forEach(line => console.log(chalk.cyan(`      ${line}`)));

      // Step E: Apply Opcode Patch
      const patchParsed = parseOpcodePatch(rawPatch);
      if (patchParsed.diagnostics.some(d => d.severity === 'error')) {
        throw new Error(`Opcode ayrıştırma hatası: ${patchParsed.diagnostics.map(d => d.message).join('; ')}`);
      }

      const applyRes = await applyOpcodePatches({
        patches: patchParsed.patches,
        tmcDir,
      });

      if (!applyRes.ok || applyRes.applied === 0) {
        const diagMsg = applyRes.diagnostics.map(d => d.message).join('; ');
        throw new Error(`Yama uygulanamadı: ${diagMsg || 'Bilinmeyen hata'}`);
      }
      console.log(chalk.green(`  ✓ Yama hedef dosyalara cerrahi olarak uygulandı (${applyRes.applied} işlem)`));

      // Step F: Verification
      const verifyRes = await scenario.verify(scenarioDir);
      if (!verifyRes.ok) {
        throw new Error(`Doğrulama başarısız: ${verifyRes.message}`);
      }
      console.log(chalk.green(`  ✓ Doğrulama testi geçti: ${verifyRes.message}`));

      // Telemetry Calculation
      const baselineTokens = calculateBaselineTokens(scenario, scenarioDir);
      const tmcTotalTokens = tmcInputTokens + tmcOutputTokens;
      const savedTokens = Math.max(0, baselineTokens - tmcTotalTokens);
      const savingsPercent = baselineTokens > 0 ? Number(((savedTokens / baselineTokens) * 100).toFixed(1)) : 0;

      console.log(chalk.blue(`  📊 Telemetri: TMC=${tmcTotalTokens} tok | Geleneksel=${baselineTokens} tok | Tasarruf=%${savingsPercent} | Süre=${latencyMs}ms`));

      const standardPass: ScenarioTelemetryResult = {
        id: scenario.id,
        name: scenario.name,
        targetLanguage: scenario.targetLanguage,
        status: 'PASSED',
        tmcInputTokens,
        tmcOutputTokens,
        tmcTotalTokens,
        baselineTokens,
        savingsPercent,
        latencyMs,
        rawPatch,
      };
      if (costUsd !== undefined) standardPass.costUsd = costUsd;
      if (verifyRes.details !== undefined) standardPass.details = verifyRes.details;

      results.push(standardPass);
    } catch (err: any) {
      const latencyMs = Math.round(performance.now() - startTime);
      console.log(chalk.red(`  ❌ Test Başarısız: ${err.message}`));
      results.push({
        id: scenario.id,
        name: scenario.name,
        targetLanguage: scenario.targetLanguage,
        status: 'FAILED',
        tmcInputTokens,
        tmcOutputTokens: 0,
        tmcTotalTokens: tmcInputTokens,
        baselineTokens: calculateBaselineTokens(scenario, scenarioDir),
        savingsPercent: 0,
        latencyMs,
        error: err.message,
      });
      allPassed = false;
    }
  }

  // 3. Summary Table
  console.log(chalk.gray('\n' + '═'.repeat(75)));
  console.log(chalk.bold.green('📊 HARNESS TELEMETRİ VE KARŞILAŞTIRMA ÖZETİ'));
  console.log(chalk.gray('═'.repeat(75)));

  const displayTable = results.map(r => ({
    'Senaryo': r.id,
    'Durum': r.status === 'PASSED' ? '✅ PASSED' : '❌ FAILED',
    'TMC (Tok)': r.tmcTotalTokens,
    'Baseline (Tok)': r.baselineTokens,
    'Tasarruf': `${r.savingsPercent}%`,
    'Gecikme': `${r.latencyMs}ms`,
    'Maliyet': r.costUsd !== undefined ? `$${r.costUsd.toFixed(5)}` : 'N/A',
  }));
  console.table(displayTable);

  const totalTmc = results.reduce((a, b) => a + b.tmcTotalTokens, 0);
  const totalBase = results.reduce((a, b) => a + b.baselineTokens, 0);
  const totalSaved = Math.max(0, totalBase - totalTmc);
  const overallSavings = totalBase > 0 ? Number(((totalSaved / totalBase) * 100).toFixed(1)) : 0;
  const totalCost = results.reduce((a, b) => a + (b.costUsd || 0), 0);

  console.log(chalk.bold.cyan(`\nToplu Tasarruf Oranı: %${overallSavings} (${totalBase.toLocaleString()} tok ➔ ${totalTmc.toLocaleString()} tok) | Toplam Tasarruf: ${totalSaved.toLocaleString()} Token`));
  if (totalCost > 0) {
    console.log(chalk.bold.yellow(`Toplam Tahmini Maliyet: $${totalCost.toFixed(5)}`));
  }

  // 4. Save JSON Report
  const reportPath = path.resolve('harness_telemetry_report.json');
  const reportData = {
    timestamp: new Date().toISOString(),
    provider,
    model,
    success: allPassed,
    summary: {
      totalScenarios: results.length,
      passedScenarios: results.filter(r => r.status === 'PASSED').length,
      failedScenarios: results.filter(r => r.status === 'FAILED').length,
      totalTmcTokens: totalTmc,
      totalBaselineTokens: totalBase,
      totalSavedTokens: totalSaved,
      overallSavingsPercent: overallSavings,
      totalCostUsd: totalCost,
    },
    scenarios: results,
  };

  await fs.writeFile(reportPath, JSON.stringify(reportData, null, 2), 'utf-8');
  console.log(chalk.green(`\n📄 Canlı telemetri raporu kaydedildi: ${reportPath}\n`));

  return { success: allPassed, results, reportPath };
}

// ── CLI Direct Invocation ─────────────────────────────────────────────────

if (process.argv[1] && (process.argv[1].endsWith('apiHarness.ts') || process.argv[1].endsWith('apiHarness.js'))) {
  const args = process.argv.slice(2);
  let providerArg: string | undefined;
  let modelArg: string | undefined;
  let scenarioArg: string | undefined;
  let mockArg = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--provider' && i + 1 < args.length) {
      providerArg = args[++i];
    } else if (arg === '--model' && i + 1 < args.length) {
      modelArg = args[++i];
    } else if (arg === '--scenario' && i + 1 < args.length) {
      scenarioArg = args[++i];
    } else if (arg === '--mock') {
      mockArg = true;
    } else if (arg === '-h' || arg === '--help') {
      console.log(`
Kullanım: tsx src/harness/apiHarness.ts [SEÇENEKLER]

Seçenekler:
  --provider <name>   Kullanılacak sağlayıcı (mock, openrouter, shell) [varsayılan: openrouter]
  --model <name>      Model tanımlayıcısı (örn: anthropic/claude-haiku-5.5)
  --scenario <id>     Yalnızca belirtilen senaryoyu çalıştır (örn: 01_ast_update_node)
  --mock              Mock sağlayıcı ile hızlı yerel test
  -h, --help          Bu yardım mesajını göster
`);
      process.exit(0);
    }
  }

  const runOpts: HarnessRunOptions = {};
  if (providerArg !== undefined) runOpts.provider = providerArg;
  if (modelArg !== undefined) runOpts.model = modelArg;
  if (scenarioArg !== undefined) runOpts.scenarioId = scenarioArg;
  if (mockArg) runOpts.mock = true;

  runApiHarness(runOpts)
    .then(({ success }) => {
      process.exit(success ? 0 : 1);
    })
    .catch((err) => {
      console.error(chalk.red(`Fatal harness error: ${err.message}`));
      process.exit(1);
    });
}
