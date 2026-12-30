import { promises as fs } from 'fs';
import * as path from 'path';
import { Project } from 'ts-morph';
import type { AgentRunResult } from '../agents/agentTypes.js';

export interface ScenarioCustomResult {
  ok: boolean;
  message: string;
  patchRaw?: string;
  usage?: AgentRunResult['usage'];
  details?: Record<string, any>;
}

export interface ScenarioRunContext {
  scenario: HarnessScenario;
  sandboxDir: string;
  tmcDir: string;
  provider: string;
  model?: string | undefined;
  apiKey?: string | undefined;
}

export interface HarnessScenario {
  id: string;
  name: string;
  description: string;
  targetLanguage: 'typescript' | 'python' | 'html' | 'css';
  initialFiles: Record<string, string>;
  task: string;
  targetAlias?: string;
  mockPatch: string;
  runCustom?: (ctx: ScenarioRunContext) => Promise<ScenarioCustomResult>;
  verify: (sandboxDir: string) => Promise<{ ok: boolean; message: string; details?: any }>;
}

export const HARNESS_SCENARIOS: HarnessScenario[] = [
  // ── Scenario 1: AST Update Node (TypeScript) ─────────────────────────────
  {
    id: '01_ast_update_node',
    name: 'AST Update Node (TypeScript [A.F1.R1 expr=...])',
    description: 'Surgically update return expression of calculateFinalPrice using Math.max(0, basePrice - discount)',
    targetLanguage: 'typescript',
    targetAlias: 'A1.F1',
    initialFiles: {
      'src/pricing.ts': `export function calculateFinalPrice(basePrice: number, discount: number): number {
  return basePrice - discount;
}
`,
    },
    task: 'Update calculateFinalPrice return expression in src/pricing.ts so that the final price cannot be negative: use Math.max(0, basePrice - discount)',
    mockPatch: '[A1.F1.R1 expr=Math.max(0, basePrice - discount)]',
    verify: async (sandboxDir: string) => {
      const targetPath = path.join(sandboxDir, 'src', 'pricing.ts');
      const content = await fs.readFile(targetPath, 'utf-8');

      if (!content.includes('Math.max(0, basePrice - discount)')) {
        return {
          ok: false,
          message: 'Target file does not contain expected expression Math.max(0, basePrice - discount)',
          details: { content },
        };
      }

      // Check TS syntax validity
      const project = new Project({ compilerOptions: { noEmit: true } });
      const sourceFile = project.addSourceFileAtPath(targetPath);
      const diagnostics = sourceFile.getPreEmitDiagnostics();
      if (diagnostics.length > 0) {
        return {
          ok: false,
          message: `TypeScript diagnostics reported errors: ${diagnostics.map(d => d.getMessageText()).join(', ')}`,
          details: { diagnostics },
        };
      }

      return {
        ok: true,
        message: 'Successfully updated AST node with valid TypeScript syntax',
        details: { updatedContent: content.trim() },
      };
    },
  },

  // ── Scenario 2: AST Insert & Delete (TypeScript) ──────────────────────────
  {
    id: '02_ast_insert_and_delete',
    name: 'AST Insert Guard & Delete Loop (TypeScript [A.F1 +IF1 ...] and (A.F1.L1))',
    description: 'Insert an early guard check and remove a debug loop via atomic node opcodes',
    targetLanguage: 'typescript',
    targetAlias: 'A1.F1',
    initialFiles: {
      'src/userService.ts': `export function getUserById(userId: number): string {
  for (let i = 0; i < 3; i++) {
    console.log("Checking cache...", i);
  }
  return "user_" + userId;
}
`,
    },
    task: 'In src/userService.ts, guard getUserById by inserting an if check at the start: if userId is less than or equal to 0 throw new Error("Invalid user ID"), and delete the debug for loop.',
    mockPatch: `[A1.F1 +IF1 cond="userId <= 0" body="throw new Error(\\"Invalid user ID\\")"]
(A1.F1.L1)`,
    verify: async (sandboxDir: string) => {
      const targetPath = path.join(sandboxDir, 'src', 'userService.ts');
      const content = await fs.readFile(targetPath, 'utf-8');

      const hasGuard = content.includes('userId <= 0') && content.includes('Invalid user ID');
      const loopDeleted = !content.includes('for (let i = 0; i < 3; i++)');

      if (!hasGuard) {
        return { ok: false, message: 'Guard condition userId <= 0 was not inserted', details: { content } };
      }
      if (!loopDeleted) {
        return { ok: false, message: 'Debug for-loop was not deleted', details: { content } };
      }

      const project = new Project({ compilerOptions: { noEmit: true } });
      const sourceFile = project.addSourceFileAtPath(targetPath);
      const diagnostics = sourceFile.getPreEmitDiagnostics();
      if (diagnostics.length > 0) {
        return {
          ok: false,
          message: `TypeScript diagnostics reported errors: ${diagnostics.map(d => d.getMessageText()).join(', ')}`,
          details: { diagnostics },
        };
      }

      return {
        ok: true,
        message: 'Successfully inserted guard if-statement and removed loop from AST',
        details: { updatedContent: content.trim() },
      };
    },
  },

  // ── Scenario 3: Multi-Target Create File (Python +FILE DSL) ──────────────
  {
    id: '03_multi_target_create_file',
    name: 'Multi-Target Create File (Python +FILE DSL)',
    description: 'Create src/calculator.py in Python using compact TMC function opcodes with @main entrypoint',
    targetLanguage: 'python',
    initialFiles: {
      'README.md': '# Calculator Project\n',
    },
    task: 'Create src/calculator.py in Python with a function add(a: number, b: number) returning a + b, and define @main=A for entrypoint execution. (Remember: declare function with A1 right after A=add before parameters).',
    mockPatch: `[+FILE path="src/calculator.py" lang="python" dsl="A=add\\nA1\\nA1.2=a:number\\nA1.2=b:number\\nA5.1=a+b\\n@main=A"]`,
    verify: async (sandboxDir: string) => {
      const targetPath = path.join(sandboxDir, 'src', 'calculator.py');
      let content = '';
      try {
        content = await fs.readFile(targetPath, 'utf-8');
      } catch {
        return { ok: false, message: `Expected target file does not exist: ${targetPath}` };
      }

      const hasDef = /def add\s*\(\s*a\s*,\s*b\s*\)\s*:/.test(content);
      const hasReturn = /return\s+a\s*\+\s*b/.test(content);
      const hasMain = content.includes('__main__');

      if (!hasDef || !hasReturn) {
        return {
          ok: false,
          message: 'Python file missing def add(a, b) or return a + b',
          details: { content },
        };
      }
      if (!hasMain) {
        return {
          ok: false,
          message: 'Python file missing @main entrypoint guard (__name__ == "__main__")',
          details: { content },
        };
      }

      return {
        ok: true,
        message: 'Successfully generated clean Python module from compact TMC opcode DSL',
        details: { generatedCode: content.trim() },
      };
    },
  },

  // ── Scenario 4: Compact Web DSL (HTML & CSS +FILE) ───────────────────────
  {
    id: '04_compact_web_dsl',
    name: 'Compact Web DSL (HTML & CSS +FILE)',
    description: 'Compile compact P and S grammars into W3C HTML5 and CSS3 documents',
    targetLanguage: 'html',
    initialFiles: {
      'package.json': '{\n  "name": "arena-web",\n  "version": "1.0.0"\n}\n',
    },
    task: 'Create public/arena.html and public/arena.css using TMC compact web DSL. The HTML page is named arena with title "TMC Arena", stylesheet "arena.css", a div with class "hud" displaying "HP: 100", and a canvas with id "game" width 800 height 600. The CSS has .hud with background #111827 and #game with border 2px solid #22d3ee.',
    mockPatch: `[+FILE path="public/arena.html" lang="html" dsl="P=arena\\nP1\\nP1.T=TMC Arena\\nP1.L=arena.css\\nP2=div class:hud\\nP2.T=HP: 100\\nP2#1=canvas id:game width:800 height:600"]
[+FILE path="public/arena.css" lang="css" dsl="S=arena\\nS1=.hud\\nS1.P1=background:#111827\\nS2=#game\\nS2.P1=border:2px solid #22d3ee"]`,
    verify: async (sandboxDir: string) => {
      const htmlPath = path.join(sandboxDir, 'public', 'arena.html');
      const cssPath = path.join(sandboxDir, 'public', 'arena.css');

      let html = '';
      let css = '';
      try {
        html = await fs.readFile(htmlPath, 'utf-8');
        css = await fs.readFile(cssPath, 'utf-8');
      } catch (err: any) {
        return { ok: false, message: `Failed to read HTML or CSS file: ${err.message}` };
      }

      const hasTitle = html.includes('TMC Arena');
      const hasCssLink = html.includes('arena.css');
      const hasHud = html.includes('hud') && html.includes('HP: 100');
      const hasCanvas = html.includes('canvas') && html.includes('game') && html.includes('800');

      if (!hasTitle || !hasCssLink || !hasHud || !hasCanvas) {
        return { ok: false, message: 'HTML does not contain required title, css link, hud or canvas elements', details: { html } };
      }

      const hasHudStyle = css.includes('.hud') && css.includes('#111827');
      const hasGameStyle = css.includes('#game') && css.includes('#22d3ee');

      if (!hasHudStyle || !hasGameStyle) {
        return { ok: false, message: 'CSS missing .hud or #game style rules', details: { css } };
      }

      return {
        ok: true,
        message: 'Successfully generated valid HTML5 and CSS3 documents from compact web DSL',
        details: { htmlSnippet: html.slice(0, 200), cssSnippet: css.trim() },
      };
    },
  },

  // ── Scenario 5: ACID Rollback & Self-Healing Repair Loop ──────────────────
  {
    id: '05_self_healing_repair_rollback',
    name: 'ACID Rollback & Self-Healing Repair Loop',
    description: 'Verify 0-byte difference instant snapshot rollback and autonomous repair loop on test failure',
    targetLanguage: 'typescript',
    targetAlias: 'A1.F1',
    initialFiles: {
      'src/math.ts': `export function sum(a: number, b: number): number {
  return a - b;
}
`,
      'check.mjs': `import fs from 'fs';
const code = fs.readFileSync('src/math.ts', 'utf-8');
if (!code.includes('a + b')) {
  console.error('FAIL: sum should return a + b');
  process.exit(1);
}
console.log('PASS: sum test passed');
`,
    },
    task: 'Repair src/math.ts so that sum(a, b) returns a + b to make node check.mjs pass',
    mockPatch: '[A1.F1.R1 expr=a + b]',
    runCustom: async (ctx: ScenarioRunContext): Promise<ScenarioCustomResult> => {
      const { createSnapshots, rollbackSnapshots } = await import('../tx/index.js');
      const { runRepairLoop, MockRepairAgentAdapter } = await import('../repair/index.js');
      const mathTsPath = path.join(ctx.sandboxDir, 'src', 'math.ts');

      // 1. ACID Rollback Verification Phase
      const originalContent = await fs.readFile(mathTsPath, 'utf-8');
      const snapshots = await createSnapshots([mathTsPath]);

      // Intentionally corrupt the file
      await fs.writeFile(mathTsPath, 'CORRUPTED SYNTAX ERROR &&&', 'utf-8');
      const corruptedContent = await fs.readFile(mathTsPath, 'utf-8');
      if (corruptedContent === originalContent) {
        return { ok: false, message: 'Failed to write corruption to test rollback' };
      }

      // Rollback
      const rollbackStart = performance.now();
      const rollbackRes = await rollbackSnapshots(snapshots);
      const rollbackDurationMs = Number((performance.now() - rollbackStart).toFixed(2));

      if (!rollbackRes.success) {
        return { ok: false, message: 'rollbackSnapshots returned success=false', details: { rollbackRes } };
      }

      const restoredContent = await fs.readFile(mathTsPath, 'utf-8');
      if (restoredContent !== originalContent) {
        return {
          ok: false,
          message: 'Restored content does not match original file 100%',
          details: { expected: originalContent, got: restoredContent },
        };
      }

      // 2. Self-Healing Repair Loop Phase
      let mockAdapter: any;
      if (ctx.provider === 'mock') {
        mockAdapter = new MockRepairAgentAdapter([
          {
            kind: 'patch',
            rawOutput: 'PATCH:\n[A.F1.R1 expr=a + b]',
            patch: '[A1.F1.R1 expr=a + b]',
          },
        ]);
      }

      const repairResult = await runRepairLoop({
        testCommand: 'node check.mjs',
        provider: ctx.provider,
        tmcDir: ctx.tmcDir,
        agentAdapter: mockAdapter,
        maxAttempts: 2,
        target: ctx.scenario.targetAlias,
      });

      if (!repairResult.ok || repairResult.report.status !== 'success') {
        return {
          ok: false,
          message: `Self-healing repair loop failed: ${repairResult.error?.message ?? 'tests still failing'}`,
          details: { repairResult },
        };
      }

      const finalMath = await fs.readFile(mathTsPath, 'utf-8');
      return {
        ok: true,
        message: `ACID Rollback verified (${rollbackDurationMs}ms) & Self-Healing Repair succeeded on attempt ${repairResult.report.attempts.length}`,
        patchRaw: '[A1.F1.R1 expr=a + b]',
        details: {
          rollbackDurationMs,
          attempts: repairResult.report.attempts.length,
          finalCode: finalMath.trim(),
        },
      };
    },
    verify: async (sandboxDir: string) => {
      const mathTsPath = path.join(sandboxDir, 'src', 'math.ts');
      const content = await fs.readFile(mathTsPath, 'utf-8');
      if (!content.includes('a + b')) {
        return { ok: false, message: 'sum(a, b) does not return a + b', details: { content } };
      }
      return {
        ok: true,
        message: 'src/math.ts repaired and check.mjs passes',
        details: { content: content.trim() },
      };
    },
  },
];
