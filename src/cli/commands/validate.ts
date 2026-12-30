import type { Command } from 'commander';
import chalk from 'chalk';
import { readFile, printError } from '../io.js';
import { parse } from '../../parser/index.js';
import { validate } from '../../validator/index.js';

export function registerValidateCommand(program: Command): void {
  program
    .command('validate')
    .description('Validate TMC DSL file')
    .argument('<file>', 'DSL file to validate')
    .action(async (file: string) => {
      try {
        const content = await readFile(file);
        const ast = parse(content);
        const res = validate(ast);
        if (res.diagnostics.some(d => d.severity === 'error')) {
          for (const err of res.diagnostics) {
            const spanStr = err.span ? ` Line ${err.span.start.line}:${err.span.start.column}` : '';
            printError(chalk.red(`[${err.code}]${spanStr} - ${err.message}`));
          }
          console.log('valid: false');
          process.exitCode = 1;
          return;
        }
        console.log('valid: true');
      } catch (err: any) {
        printError(chalk.red(err.message || String(err)));
        console.log('valid: false');
        process.exitCode = 1;
      }
    });
}
