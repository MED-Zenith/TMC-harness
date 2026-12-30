import type { Command } from 'commander';
import chalk from 'chalk';
import { readFile, printError, printJson } from '../io.js';
import { parse } from '../../parser/index.js';
import { validate } from '../../validator/index.js';
import { buildIr } from '../../ir/index.js';
import { generate, generatePython, generateGo, generateJs, generateHtml, generateCss, generateCSharp, generateJava } from '../../generator/index.js';
import { runTransaction } from '../../tx/transaction.js';
import { validateWriteTarget } from '../../planner/index.js';
import { detectFileKind } from '../../planner/languageDetector.js';
import { parseCompactHtmlDsl, parseCompactCssDsl, isCompactOpcodeDsl, parseCompactOpcodeDsl } from '../../parser/index.js';

type GenerateTarget = 'typescript' | 'python' | 'go' | 'javascript' | 'html' | 'css' | 'csharp' | 'java';
type GenerateRole = 'generated-typescript' | 'generated-python' | 'generated-go' | 'generated-javascript' | 'generated-html' | 'generated-css' | 'generated-csharp' | 'generated-java';

/**
 * Decide the output language and the matching write-target role.
 *
 * `tmc generate` used to hardcode the TypeScript generator and reject every other
 * extension ([INVALID_WRITE_TARGET] ... Expected: typescript, tsx), so Python and
 * Go -- both of which already have working generators and tests -- had no
 * user-facing path at all. The language is taken from --target, otherwise inferred
 * from the output extension.
 */
function resolveGenerateTarget(
  explicit: string | undefined,
  outPath: string
): { target: GenerateTarget; role: GenerateRole } | { error: string } {
  const requested = (explicit ?? '').trim().toLowerCase();
  if (requested) {
    if (requested === 'typescript' || requested === 'ts') {
      return { target: 'typescript', role: 'generated-typescript' };
    }
    if (requested === 'python' || requested === 'py') {
      return { target: 'python', role: 'generated-python' };
    }
    if (requested === 'go' || requested === 'golang') {
      return { target: 'go', role: 'generated-go' };
    }
    if (requested === 'javascript' || requested === 'js') {
      return { target: 'javascript', role: 'generated-javascript' };
    }
    if (requested === 'html') {
      return { target: 'html', role: 'generated-html' };
    }
    if (requested === 'css') {
      return { target: 'css', role: 'generated-css' };
    }
    if (requested === 'csharp' || requested === 'cs' || requested === 'c#') {
      return { target: 'csharp', role: 'generated-csharp' };
    }
    if (requested === 'java') {
      return { target: 'java', role: 'generated-java' };
    }
    return { error: `Unsupported --target '${explicit}'. Use typescript, python, go, javascript, html, css, csharp or java.` };
  }

  const kind = detectFileKind(outPath);
  if (kind === 'python') {
    return { target: 'python', role: 'generated-python' };
  }
  if (kind === 'go') {
    return { target: 'go', role: 'generated-go' };
  }
  if (kind === 'csharp') {
    return { target: 'csharp', role: 'generated-csharp' };
  }
  if (kind === 'java') {
    return { target: 'java', role: 'generated-java' };
  }
  if (kind === 'javascript' || kind === 'jsx') {
    return { target: 'javascript', role: 'generated-javascript' };
  }
  if (kind === 'html') {
    return { target: 'html', role: 'generated-html' };
  }
  if (kind === 'css') {
    return { target: 'css', role: 'generated-css' };
  }
  if (kind === 'typescript' || kind === 'tsx') {
    return { target: 'typescript', role: 'generated-typescript' };
  }

  // Anything else falls back to TypeScript, which was the only target before, so
  // the write planner still produces its precise INVALID_WRITE_TARGET for paths
  // like `--out output.md` instead of a vaguer "cannot infer" message here.
  return { target: 'typescript', role: 'generated-typescript' };
}

export function registerGenerateCommand(program: Command): void {
  program
    .command('generate')
    .description('Generate code from a TMC DSL file (TypeScript, Python, Go, JavaScript, HTML, CSS, C# or Java)')
    .argument('<file>', 'DSL file to generate from')
    .requiredOption('-o, --out <file>', 'Output file path')
    .option('--target <language>', 'Output language: typescript, python, go, javascript, html, css, csharp (inferred from --out when omitted)')
    .option('--dry-run', 'Skip writing to files')
    .action(async (file: string, options: { out: string; target?: string; dryRun?: boolean }) => {
      const isDryRun = !!options.dryRun;

      const resolved = resolveGenerateTarget(options.target, options.out);
      if ('error' in resolved) {
        printError(chalk.red(`[INVALID_TARGET] - ${resolved.error}`));
        printJson({
          ok: false,
          dryRun: isDryRun,
          changedFiles: [],
          diagnostics: [{ code: 'INVALID_TARGET', message: resolved.error, severity: 'error' }],
        });
        process.exitCode = 1;
        return;
      }

      // Validate output path using write planner
      const plan = validateWriteTarget({
        path: options.out,
        role: resolved.role,
      });

      if (!plan.ok) {
        for (const err of plan.diagnostics) {
          printError(chalk.red(`[${err.code}] - ${err.message}`));
        }
        printJson({
          ok: false,
          dryRun: isDryRun,
          changedFiles: [],
          diagnostics: plan.diagnostics,
        });
        process.exitCode = 1;
        return;
      }

      try {
        const content = await readFile(file);

        // HTML and CSS have their own compact grammars; they are page/stylesheet
        // shaped, not function-shaped, so they never pass through the classic
        // parser and IR.
        if (resolved.target === 'html' || resolved.target === 'css') {
          const htmlResult = resolved.target === 'html' ? parseCompactHtmlDsl(content) : null;
          const cssResult = resolved.target === 'css' ? parseCompactCssDsl(content) : null;
          const parsed = htmlResult ?? cssResult!;
          const errors = parsed.diagnostics.filter(d => d.severity === 'error');
          if (errors.length > 0 || (htmlResult && !htmlResult.page)) {
            for (const err of parsed.diagnostics) {
              printError(chalk.red(`[${err.code}] - ${err.message}`));
            }
            printJson({
              ok: false,
              dryRun: isDryRun,
              changedFiles: [],
              diagnostics: parsed.diagnostics,
            });
            process.exitCode = 1;
            return;
          }

          const output = htmlResult
            ? generateHtml(htmlResult.page!)
            : generateCss(cssResult!);

          const txResult = await runTransaction(
            [{ path: options.out, content: output }],
            { dryRun: isDryRun }
          );
          if (!txResult.ok) {
            for (const err of txResult.diagnostics) {
              printError(chalk.red(`[${err.code}] - ${err.message}`));
            }
            printJson({
              ok: false,
              dryRun: txResult.dryRun,
              changedFiles: txResult.changedFiles,
              diagnostics: txResult.diagnostics,
            });
            process.exitCode = 1;
            return;
          }
          printJson({
            ok: true,
            dryRun: txResult.dryRun,
            changedFiles: txResult.changedFiles,
            diagnostics: txResult.diagnostics,
          });
          return;
        }

        // A function-DSL file may be either the classic grammar (`fn sum(...)`)
        // or the compact opcode grammar (`A=sum / A1 / A5.1=a+b`). The +FILE path
        // already accepted both; the CLI used to accept only the classic one and
        // reported UNRECOGNIZED_SYNTAX for a compact file.
        const ast = isCompactOpcodeDsl(content)
          ? parseCompactOpcodeDsl(content)
          : parse(content);

        const res = validate(ast);
        const allDiagnostics = [...ast.diagnostics, ...res.diagnostics];

        if (allDiagnostics.some(d => d.severity === 'error')) {
          for (const err of allDiagnostics) {
            const spanStr = err.span ? ` Line ${err.span.start.line}:${err.span.start.column}` : '';
            printError(chalk.red(`[${err.code}]${spanStr} - ${err.message}`));
          }
          printJson({
            ok: false,
            dryRun: isDryRun,
            changedFiles: [],
            diagnostics: allDiagnostics,
          });
          process.exitCode = 1;
          return;
        }

        const ir = buildIr(ast);
        const irDiagnostics = [...allDiagnostics, ...ir.diagnostics];
        if (irDiagnostics.some(d => d.severity === 'error')) {
          for (const err of ir.diagnostics) {
            const spanStr = err.span ? ` Line ${err.span.start.line}:${err.span.start.column}` : '';
            printError(chalk.red(`[${err.code}]${spanStr} - ${err.message}`));
          }
          printJson({
            ok: false,
            dryRun: isDryRun,
            changedFiles: [],
            diagnostics: irDiagnostics,
          });
          process.exitCode = 1;
          return;
        }

        const output = resolved.target === 'python'
          ? await generatePython(ir)
          : resolved.target === 'go'
            ? await generateGo(ir)
            : resolved.target === 'javascript'
              ? generateJs(ir)
              : resolved.target === 'csharp'
                ? generateCSharp(ir)
                : resolved.target === 'java'
                  ? generateJava(ir)
                  : await generate(ir);
        
        const txResult = await runTransaction(
          [{ path: options.out, content: output }],
          { dryRun: isDryRun }
        );

        if (!txResult.ok) {
          for (const err of txResult.diagnostics) {
            printError(chalk.red(`[${err.code}] - ${err.message}`));
          }
          printJson({
            ok: false,
            dryRun: txResult.dryRun,
            changedFiles: txResult.changedFiles,
            diagnostics: txResult.diagnostics,
          });
          process.exitCode = 1;
          return;
        }

        printJson({
          ok: true,
          dryRun: txResult.dryRun,
          changedFiles: txResult.changedFiles,
          diagnostics: txResult.diagnostics,
        });
      } catch (err: any) {
        printError(chalk.red(err.message || String(err)));
        printJson({
          ok: false,
          dryRun: isDryRun,
          changedFiles: [],
          diagnostics: [{ code: 'CLI_ERROR', message: err.message || String(err), severity: 'error' }],
        });
        process.exitCode = 1;
      }
    });
}
