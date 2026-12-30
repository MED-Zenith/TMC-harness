import * as path from 'path';
import { promises as fs } from 'fs';
import type {
  AgentAliasRegistry,
  AgentNodeRegistry,
  AgentRepoIndex,
} from './agentAliasTypes.js';

export async function loadAgentAliasRegistry(filePath: string): Promise<AgentAliasRegistry | null> {
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    return JSON.parse(raw) as AgentAliasRegistry;
  } catch {
    return null;
  }
}

export async function saveAgentAliasRegistry(
  dir: string,
  registry: AgentAliasRegistry
): Promise<void> {
  const filePath = path.join(dir, 'aliases.json');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(registry, null, 2), 'utf-8');
}

export async function saveAgentNodeRegistry(
  dir: string,
  nodeRegistry: AgentNodeRegistry
): Promise<void> {
  const filePath = path.join(dir, 'nodes.json');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(nodeRegistry, null, 2), 'utf-8');
}

export async function saveAgentRepoIndex(
  dir: string,
  repoIndex: AgentRepoIndex
): Promise<void> {
  const filePath = path.join(dir, 'repo-index.json');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(repoIndex, null, 2), 'utf-8');
}

export async function saveAgentRepoIndexText(
  dir: string,
  text: string
): Promise<void> {
  const filePath = path.join(dir, 'repo-index.tmc');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(filePath, text, 'utf-8');
}
