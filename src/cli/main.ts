#!/usr/bin/env node

import { Command } from 'commander';
import { readFileSync, existsSync } from 'fs';
import * as path from 'path';
import { VERSION, CLI_NAME } from '../core/version.js';
import { envFileCandidates } from './envFiles.js';

function loadEnv() {
  const envCandidates = envFileCandidates(process.cwd());

  for (const envPath of envCandidates) {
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
loadEnv();
import { registerParseCommand } from './commands/parse.js';
import { registerValidateCommand } from './commands/validate.js';
import { registerGenerateCommand } from './commands/generate.js';
import { registerPatchCommand } from './commands/patch.js';
import { registerInspectCommand } from './commands/inspect.js';
import { registerIndexCommand } from './commands/indexRepo.js';
import { registerMapCommand } from './commands/map.js';
import { registerBenchmarkCommand } from './commands/benchmark.js';
import { registerMacroCommand } from './commands/macro.js';
import { registerConvertCommand } from './commands/convert.js';
import { registerLlmCommand } from './commands/llm.js';
import { registerContextCommand } from './commands/context.js';
import { registerAgentCommand } from './commands/agent.js';
import { registerRepairCommand } from './commands/repair.js';
import { registerSetupCommand } from './commands/setup.js';
import { registerApplyCommand } from './commands/apply.js';
import { registerEvalCommand } from './commands/eval.js';

const program = new Command();

program
  .name(CLI_NAME)
  .description('Token Minimized Coder - LLM writes intent, not code. The compiler writes the code.')
  .version(VERSION, '-v, --version', 'Display version number')
  .helpOption('-h, --help', 'Display help for command')
  .showHelpAfterError();

registerParseCommand(program);
registerValidateCommand(program);
registerGenerateCommand(program);
registerPatchCommand(program);
registerInspectCommand(program);
registerIndexCommand(program);
registerMapCommand(program);
registerBenchmarkCommand(program);
registerMacroCommand(program);
registerConvertCommand(program);
registerLlmCommand(program);
registerContextCommand(program);
registerAgentCommand(program);
registerRepairCommand(program);
registerSetupCommand(program);
registerApplyCommand(program);
registerEvalCommand(program);

if (process.argv.length <= 2) {
  program.help();
}

program.parse(process.argv);