import type { Command } from 'commander';
import chalk from 'chalk';
import { readFile, printJson, printError } from '../io.js';
import { parse } from '../../parser/index.js';

export function registerParseCommand(program: Command): void {
  program
    .command('parse')
    .description('Parse TMC DSL file and output AST as JSON')
    .argument('<file>', 'DSL file to parse')
    .action(async (file: string) => {
      try {
        const content = await readFile(file);
        const result = parse(content);
        if (result.diagnostics.some(d => d.severity === 'error')) {
          for (const err of result.diagnostics) {
            const spanStr = err.span ? ` Line ${err.span.start.line}:${err.span.start.column}` : '';
            printError(chalk.red(`[${err.code}]${spanStr} - ${err.message}`));
          }
          process.exitCode = 1;
          return;
        }
        printJson(result);
      } catch (err: any) {
        printError(chalk.red(err.message || String(err)));
        process.exitCode = 1;
      }
    });
}
