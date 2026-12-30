import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as path from 'path';
import { promises as fs } from 'fs';
import { getAgentConfigTemplate } from '../setup/templates/agentConfigTemplate.js';
import { fccClaudePs1Template } from '../setup/templates/fccClaudePs1Template.js';
import { fccClaudeShTemplate } from '../setup/templates/fccClaudeShTemplate.js';
import { claudeCommandTemplate } from '../setup/templates/claudeCommandTemplate.js';
import { claudeMdTemplate } from '../setup/templates/claudeMdTemplate.js';
import { agentsMdTemplate } from '../setup/templates/agentsMdTemplate.js';
import { writeOrUpdateJson, writeOrUpdateMarkdown, MARKER_START, MARKER_END, removeMarkedSection } from '../setup/fileWriter.js';
import { getShellCommand } from '../setup/platform.js';

describe('Setup Templates', () => {
  it('should generate valid agent config template for Windows shell provider', () => {
    const config = getAgentConfigTemplate('powershell', ['-NoProfile', '-File', 'test.ps1']);
    expect(config.defaultProvider).toBe('shell');
    expect(config.agents.shell.command).toBe('powershell');
    expect(config.agents.shell.args).toContain('test.ps1');
  });

  it('should generate valid agent config template for POSIX shell provider', () => {
    const config = getAgentConfigTemplate('bash', ['./test.sh']);
    expect(config.agents.shell.command).toBe('bash');
    expect(config.agents.shell.args).toContain('./test.sh');
  });

  it('should disable fcc-claude tools with a value that survives argument passing', () => {
    // An empty --tools value loses its argument on Windows, so fcc-claude aborts
    // with "option '--tools <tools...>' argument missing" and tools stay enabled.
    // A tool name that matches nothing installed disables them reliably.
    expect(fccClaudePs1Template).toContain('stream-json');
    expect(fccClaudePs1Template).toContain('--no-session-persistence');
    expect(fccClaudePs1Template).toContain('--tools __none__');
    expect(fccClaudePs1Template).not.toContain('--tools ""');
  });

  it('should feed the prompt by file redirection instead of the stdin stream', () => {
    // Writing the prompt through Process.StandardInput delivered an EMPTY user
    // message to fcc-claude when the wrapper was spawned with a piped stdin, so the
    // prompt must reach the child through an OS-level redirect.
    expect(fccClaudePs1Template).toContain('System.Diagnostics.Process');
    expect(fccClaudePs1Template).toContain('cmd.exe');
    expect(fccClaudePs1Template).not.toContain('RedirectStandardInput');
  });

  it('should parse stream-json with real JSON parsing instead of regex scraping', () => {
    // A regex like "result":"(.*?)" stops at the first embedded escaped quote and
    // truncated valid patches such as [A.F1 +IF1 cond="a < 0" body="..."].
    expect(fccClaudePs1Template).toContain('ConvertFrom-Json');
    expect(fccClaudePs1Template).not.toContain('"type":"text","text":"(.*?)"');
  });

  it('should contain stream-json and fallback node logic in fccClaudeShTemplate', () => {
    expect(fccClaudeShTemplate).toContain('stream-json');
    expect(fccClaudeShTemplate).toContain('--no-session-persistence');
    expect(fccClaudeShTemplate).toContain('--tools __none__');
    expect(fccClaudeShTemplate).not.toContain('--tools ""');
    expect(fccClaudeShTemplate).toContain('node -e'); 
  });

  it('should use one apply call in claudeCommandTemplate', () => {
    expect(claudeCommandTemplate).toContain('--apply --yes');
    expect(claudeCommandTemplate).toContain('single TMC agent call');
    expect(claudeCommandTemplate).toContain('Do not run a separate dry-run first');
    expect(claudeCommandTemplate).toContain('MODE:DSL_ONLY');
  });

  it('should use a longer shell agent timeout for slow providers', () => {
    const config = getAgentConfigTemplate('powershell', ['-File', 'test.ps1']);
    expect(config.timeoutMs).toBe(600000);
  });

  it('should forbid direct file edits as a fallback from /tmc', () => {
    expect(claudeCommandTemplate).toContain('Do not use Write, Edit, MultiEdit');
    expect(claudeCommandTemplate).toContain('Do not complete the task by direct editing');
    expect(claudeCommandTemplate).toContain('If TMC times out or fails');
    expect(claudeCommandTemplate).toContain('use the TMC +FILE opcode');
    expect(claudeCommandTemplate).toContain('LLM writes intent, not code. The compiler writes the code.');
    expect(claudeCommandTemplate).toContain('compact opcode dsl=');
    expect(claudeCommandTemplate).toContain('Never put raw Python/TypeScript source inside `content=`');
    expect(claudeMdTemplate).toContain('DO NOT use Write, Edit, MultiEdit');
    expect(claudeMdTemplate).toContain('without TMC');
    expect(claudeMdTemplate).toContain('TMC `+FILE` opcode');
    expect(claudeMdTemplate).toContain('compact opcode `dsl=`');
    expect(agentsMdTemplate).toContain('Do not fall back to Write/Edit/MultiEdit');
    expect(agentsMdTemplate).toContain('If TMC times out or fails');
    expect(agentsMdTemplate).toContain('TMC `+FILE` opcode');
    expect(agentsMdTemplate).toContain('TMC must generate the target file from DSL');
  });
});

describe('File Writer Utils', () => {
  const tempDir = path.join(process.cwd(), '.tmc', 'temp_test_setup');

  beforeEach(async () => {
    await fs.mkdir(tempDir, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('JSON merge should preserve unknown fields', async () => {
    const filePath = path.join(tempDir, 'agent-config.json');
    await fs.writeFile(filePath, JSON.stringify({ customField: "hello", agents: { mock: { type: "mock" } } }), 'utf8');

    await writeOrUpdateJson(filePath, { defaultProvider: "shell", agents: { shell: { type: "shell" } } });

    const content = JSON.parse(await fs.readFile(filePath, 'utf8'));
    expect(content.customField).toBe("hello");
    expect(content.defaultProvider).toBe("shell");
    expect(content.agents.mock).toBeDefined();
    expect(content.agents.shell).toBeDefined();
  });

  it('Markdown update should use markers and be idempotent', async () => {
    const filePath = path.join(tempDir, 'CLAUDE.md');
    await fs.writeFile(filePath, 'Some existing text\n', 'utf8');

    await writeOrUpdateMarkdown(filePath, 'My TMC section');
    
    let content = await fs.readFile(filePath, 'utf8');
    expect(content).toContain('Some existing text');
    expect(content).toContain(MARKER_START);
    expect(content).toContain('My TMC section');
    expect(content).toContain(MARKER_END);

    // Update again
    await writeOrUpdateMarkdown(filePath, 'Updated TMC section');
    content = await fs.readFile(filePath, 'utf8');
    
    // Should only have one marker pair
    const starts = content.match(new RegExp(MARKER_START, 'g'));
    expect(starts?.length).toBe(1);
    expect(content).toContain('Updated TMC section');
    expect(content).not.toContain('My TMC section');
  });

  it('removeMarkedSection should clear the marked section', async () => {
    const filePath = path.join(tempDir, 'CLAUDE.md');
    await fs.writeFile(filePath, `Old Text\n${MARKER_START}\nDelete Me\n${MARKER_END}\nNew Text`, 'utf8');

    const result = await removeMarkedSection(filePath);
    expect(result).toBe(true);
    
    const content = await fs.readFile(filePath, 'utf8');
    expect(content).toContain('Old Text');
    expect(content).toContain('New Text');
    expect(content).not.toContain('Delete Me');
    expect(content).not.toContain(MARKER_START);
  });
});
