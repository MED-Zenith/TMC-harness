import * as path from 'path';

export const setupPaths = {
  get agentConfig() { return path.join(process.cwd(), '.tmc', 'agent-config.json'); },
  get claudeCommand() { return path.join(process.cwd(), '.claude', 'commands', 'tmc.md'); },
  get claudeMd() { return path.join(process.cwd(), 'CLAUDE.md'); },
  get claudeDotMd() { return path.join(process.cwd(), '.claude', 'CLAUDE.md'); },
  get agentsMd() { return path.join(process.cwd(), 'AGENTS.md'); },
  get wrapperPs1() { return path.join(process.cwd(), 'scripts', 'tmc-fcc-claude.ps1'); },
  get wrapperSh() { return path.join(process.cwd(), 'scripts', 'tmc-fcc-claude.sh'); },
  get debugTxt() { return path.join(process.cwd(), '.tmc', 'debug', 'fcc-wrapper-debug.txt'); },
  get genericInstructionsDir() { return path.join(process.cwd(), '.agent-instructions'); },
  get tmcMd() { return path.join(process.cwd(), '.agent-instructions', 'tmc.md'); },
  get tmcApplyMd() { return path.join(process.cwd(), '.agent-instructions', 'tmc-apply.md'); },
  get tmcDebugMd() { return path.join(process.cwd(), '.agent-instructions', 'tmc-debug.md'); },
  get setupLog() { return path.join(process.cwd(), '.tmc', 'setup.json'); }
};
