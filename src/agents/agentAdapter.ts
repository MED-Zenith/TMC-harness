import { promises as fs } from 'fs';
import { stripBom } from '../utils/bom.js';
import * as path from 'path';
import { exec } from 'child_process';
import type { AgentConfig } from './agentTypes.js';

export function getDefaultAgentConfig(): AgentConfig {
  return {
    defaultProvider: 'mock',
    timeoutMs: 60000,
    agents: {
      mock: {
        type: 'mock',
        patch: '[A1.F1.R1 expr=result]'
      },
      shell: {
        type: 'shell',
        command: 'cat',
        args: []
      },
      'claude-code': {
        type: 'shell',
        command: 'claude',
        args: [],
        inputMode: 'stdin',
        outputMode: 'stdout',
        promptWrapper: 'claude-code'
      },
      codex: {
        type: 'shell',
        command: 'codex',
        args: [],
        inputMode: 'stdin',
        outputMode: 'stdout',
        promptWrapper: 'codex'
      },
      antigravity: {
        type: 'shell',
        command: 'antigravity',
        args: [],
        inputMode: 'stdin',
        outputMode: 'stdout',
        promptWrapper: 'antigravity'
      },
      'best-ai-agent': {
        type: 'shell',
        command: 'node',
        args: [],
        inputMode: 'stdin',
        outputMode: 'stdout',
        promptWrapper: 'generic'
      },
      generic: {
        type: 'shell',
        command: 'cat',
        args: [],
        inputMode: 'stdin',
        outputMode: 'stdout',
        promptWrapper: 'generic'
      },
      openrouter: {
        type: 'openrouter',
        model: 'anthropic/claude-3.5-sonnet',
        apiKeyEnv: 'OPENROUTER_API_KEY',
        baseUrl: 'https://openrouter.ai/api/v1',
        temperature: 0,
        // 500 was too small for any model that thinks before answering: a
        // reasoning model spent the whole budget on chain-of-thought, returned an
        // empty answer and the run failed with "Could not parse output".
        maxTokens: 4096,
        promptWrapper: 'generic'
      }
    }
  };
}

export async function loadAgentConfig(rootDir: string): Promise<AgentConfig> {
  const configPath = path.join(rootDir, '.tmc', 'agent-config.json');
  try {
    const data = await fs.readFile(configPath, 'utf-8');
    // stripBom matters here: a BOM makes JSON.parse throw, the catch below then
    // silently returns the built-in defaults, and the provider configuration the
    // user wrote is discarded without a word. Windows editors add BOMs.
    const parsed = JSON.parse(stripBom(data)) as AgentConfig;
    const defaultConfig = getDefaultAgentConfig();
    const result: AgentConfig = {
      defaultProvider: parsed.defaultProvider ?? defaultConfig.defaultProvider,
      timeoutMs: parsed.timeoutMs ?? defaultConfig.timeoutMs,
      agents: {
        ...defaultConfig.agents,
        ...(parsed.agents ?? {})
      }
    };
    return result;
  } catch {
    return getDefaultAgentConfig();
  }
}

export async function saveAgentConfig(rootDir: string, config: AgentConfig): Promise<void> {
  const tmcDir = path.join(rootDir, '.tmc');
  await fs.mkdir(tmcDir, { recursive: true });
  const configPath = path.join(tmcDir, 'agent-config.json');
  await fs.writeFile(configPath, JSON.stringify(config, null, 2), 'utf-8');
}

/**
 * Checks if a command/executable is available on the system PATH.
 */
export function isCommandAvailable(command: string): Promise<boolean> {
  return new Promise((resolve) => {
    // If the command is empty, it's not available
    if (!command) {
      resolve(false);
      return;
    }
    const checkCmd = process.platform === 'win32' ? `where "${command}"` : `which "${command}"`;
    exec(checkCmd, (error) => {
      if (error) {
        resolve(false);
      } else {
        resolve(true);
      }
    });
  });
}
