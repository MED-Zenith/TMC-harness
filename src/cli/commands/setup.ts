import type { Command } from 'commander';
import { setupAgentsCommand } from '../../setup/setupAgents.js';
import { setupDoctorCommand } from '../../setup/setupDoctor.js';
import { setupUninstallCommand } from '../../setup/setupUninstall.js';

export function registerSetupCommand(program: Command): void {
  const setupCmd = program
    .command('setup')
    .description('Manage TMC agent integrations and instructions');

  setupCmd
    .command('agents')
    .description('Setup agent integrations (Claude Code, fcc-claude, Codex, Antigravity, generic)')
    .option('--all', 'Install all available integrations non-interactively')
    .option('--provider <provider>', 'Default provider to use (e.g. fcc-claude)')
    .option('--claude-code', 'Install Claude Code integrations')
    .option('--codex', 'Install Codex integrations')
    .option('--antigravity', 'Install Antigravity integrations')
    .option('--generic', 'Install generic shell integrations')
    .option('--force', 'Overwrite existing files')
    .option('--dry-run', 'Preview changes without modifying files')
    .action(setupAgentsCommand);

  setupCmd
    .command('doctor')
    .description('Check the health of the agent setup')
    .action(setupDoctorCommand);

  setupCmd
    .command('uninstall')
    .description('Uninstall created integrations and configurations')
    .option('--force', 'Force removal of files')
    .option('--dry-run', 'Preview changes without modifying files')
    .action(setupUninstallCommand);
}
