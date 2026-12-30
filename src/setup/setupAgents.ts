import chalk from 'chalk';
import * as path from 'path';
import { promises as fs } from 'fs';
import { setupPaths } from './paths.js';
import { getShellCommand, getGenericShellCommand, isWindows } from './platform.js';
import { writeOrUpdateJson, writeOrUpdateMarkdown, writeScript, readIfExists, MARKER_START } from './fileWriter.js';
import type { SetupOptions, SetupFilePlan } from './setupTypes.js';
import { getAgentConfigTemplate } from './templates/agentConfigTemplate.js';
import { fccClaudePs1Template } from './templates/fccClaudePs1Template.js';
import { fccClaudeShTemplate } from './templates/fccClaudeShTemplate.js';
import { claudeCommandTemplate } from './templates/claudeCommandTemplate.js';
import { claudeMdTemplate } from './templates/claudeMdTemplate.js';
import { agentsMdTemplate } from './templates/agentsMdTemplate.js';

export async function setupAgentsCommand(options: SetupOptions): Promise<void> {
  const plans: SetupFilePlan[] = [];
  const logData: any = { timestamp: new Date().toISOString(), files: [] };

  let installClaude = options.all || options.claudeCode;
  let installCodex = options.all || options.codex;
  let installAntigravity = options.all || options.antigravity;
  let installGeneric = options.all || options.generic;
  let provider = options.provider;

  const noOptionsPassed = !options.all && !options.claudeCode && !options.codex && !options.antigravity && !options.generic && !options.provider;

  if (noOptionsPassed) {
    console.log(chalk.blue('No flags provided. Starting interactive setup...'));
    const readline = await import('readline/promises');
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    
    console.log('\nWhich agent integrations would you like to install? (y/N for each)');
    installClaude = (await rl.question('Claude Code? ')).toLowerCase().startsWith('y');
    installCodex = (await rl.question('Codex? ')).toLowerCase().startsWith('y');
    installAntigravity = (await rl.question('Antigravity? ')).toLowerCase().startsWith('y');
    installGeneric = (await rl.question('Generic shell agents? ')).toLowerCase().startsWith('y');
    
    if (!installClaude && !installCodex && !installAntigravity && !installGeneric) {
      console.log(chalk.yellow('No integrations selected. Defaulting to generic shell.'));
      installGeneric = true;
    }

    console.log('\nWhich provider would you like to use by default?');
    console.log('Available providers: shell, openrouter, anthropic, openai');
    provider = (await rl.question('Provider [shell]: ')).trim() || 'shell';
    
    rl.close();
    console.log('');
  }

  if (installGeneric === undefined) {
    installGeneric = !installClaude && !installCodex && !installAntigravity;
  }
  
  provider = provider || 'shell';
  const force = options.force;
  const isDryRun = options.dryRun;

  console.log(chalk.blue('Running TMC agent setup...'));

  // 1. Agent Config
  const shellCmd = getShellCommand();
  const genericCmd = getGenericShellCommand();
  const configContent = getAgentConfigTemplate(shellCmd.command, shellCmd.args);
  configContent.defaultProvider = provider;
  
  plans.push({
    path: setupPaths.agentConfig,
    action: await fileAction(setupPaths.agentConfig, force),
    content: JSON.stringify(configContent, null, 2)
  });

  // 2. Shell Wrappers
  plans.push({
    path: setupPaths.wrapperPs1,
    action: await fileAction(setupPaths.wrapperPs1, force),
    content: fccClaudePs1Template.trim()
  });
  
  plans.push({
    path: setupPaths.wrapperSh,
    action: await fileAction(setupPaths.wrapperSh, force),
    content: fccClaudeShTemplate.trim()
  });

  // 3. Integrations
  if (installClaude) {
    plans.push({
      path: setupPaths.claudeCommand,
      action: await fileAction(setupPaths.claudeCommand, force),
      content: claudeCommandTemplate.trim()
    });
    const mdPath = (await readIfExists(setupPaths.claudeMd)) ? setupPaths.claudeMd : setupPaths.claudeDotMd;
    plans.push({
      path: mdPath,
      action: await mdFileAction(mdPath, force),
      content: claudeMdTemplate.trim()
    });
  }

  if (installCodex || installAntigravity || installGeneric) {
    plans.push({
      path: setupPaths.agentsMd,
      action: await mdFileAction(setupPaths.agentsMd, force),
      content: agentsMdTemplate.trim()
    });
  }

  if (isDryRun) {
    console.log(chalk.yellow('\nDry Run Plan:'));
    for (const plan of plans) {
      if (plan.action === 'skip') {
        console.log(chalk.gray(`- Skip (exists): ${path.relative(process.cwd(), plan.path)}`));
      } else {
        const color = plan.action === 'create' ? chalk.green : chalk.cyan;
        console.log(color(`- ${plan.action.toUpperCase()}: ${path.relative(process.cwd(), plan.path)}`));
      }
    }
    return;
  }

  // Execute plans
  for (const plan of plans) {
    logData.files.push({ path: plan.path, action: plan.action });
    
    if (plan.path.endsWith('.json')) {
      await writeOrUpdateJson(plan.path, JSON.parse(plan.content), force);
    } else if (plan.path.endsWith('.ps1') || plan.path.endsWith('.sh') || plan.path.endsWith('.md')) {
      if (plan.path.includes('CLAUDE.md') || plan.path.includes('AGENTS.md')) {
        await writeOrUpdateMarkdown(plan.path, plan.content, force);
      } else {
        if (plan.action !== 'skip') {
          await writeScript(plan.path, plan.content);
        }
      }
    }
    
    if (plan.action === 'skip') {
      console.log(chalk.gray(`Skipped ${path.relative(process.cwd(), plan.path)} (already exists, use --force to overwrite)`));
    } else {
      console.log(chalk.green(`Updated ${path.relative(process.cwd(), plan.path)}`));
    }
  }

  await writeOrUpdateJson(setupPaths.setupLog, logData, true);
  console.log(chalk.green.bold('\nSetup completed successfully!'));
  if (installClaude) {
    console.log(chalk.cyan('You can now use `/tmc <task>` in Claude Code.'));
  }
}

async function fileAction(filePath: string, force?: boolean): Promise<'create' | 'update' | 'skip'> {
  const exists = (await readIfExists(filePath)) !== null;
  if (!exists) return 'create';
  if (force) return 'update';
  if (filePath.endsWith('.json')) return 'update'; // merge json
  return 'skip';
}

async function mdFileAction(filePath: string, force?: boolean): Promise<'create' | 'update' | 'skip'> {
  const exists = (await readIfExists(filePath)) !== null;
  if (!exists) return 'create';
  return 'update'; // Markdown merges automatically with markers
}
