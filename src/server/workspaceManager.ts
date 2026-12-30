import { promises as fs, existsSync } from 'fs';
import * as path from 'path';
import { buildAgentRegistry, buildRepoIndexText } from '../indexer/agentAliasBuilder.js';
import {
  saveAgentAliasRegistry,
  saveAgentNodeRegistry,
  saveAgentRepoIndex,
  saveAgentRepoIndexText,
} from '../indexer/agentAliasStorage.js';
import { createSnapshots, rollbackSnapshots, type FileSnapshot } from '../tx/index.js';
import type { AgentAliasRegistry, AgentNodeRegistry, AgentRepoIndex } from '../indexer/agentAliasTypes.js';

export interface WorkspaceFile {
  path: string; // relative path e.g. "src/math.ts"
  content: string;
  lang: string;
  sizeBytes: number;
}

export interface WorkspaceState {
  workspaceDir: string;
  tmcDir: string;
  files: WorkspaceFile[];
  repoIndex: AgentRepoIndex | null;
  aliases: AgentAliasRegistry | null;
  nodes: AgentNodeRegistry | null;
  lastSnapshotTime: string | null;
}

export const INITIAL_WORKSPACE_FILES: Record<string, string> = {
  'src/math.ts': `export function calculateDelta(a: number, b: number): number {
  return a - b;
}

export function calculateHypotenuse(a: number, b: number): number {
  return Math.sqrt(a * a + b * b);
}
`,
  'src/pricing.ts': `export interface PricePlan {
  basePrice: number;
  discountRate: number;
}

export function computeFinalPrice(plan: PricePlan): number {
  return plan.basePrice * (1 - plan.discountRate);
}
`,
  'src/validator.py': `def validate_email(email: str) -> bool:
    return "@" in email and "." in email
`,
};

export class StudioWorkspaceManager {
  readonly workspaceDir: string;
  readonly tmcDir: string;
  private lastSnapshots: FileSnapshot[] | null = null;
  private lastSnapshotTime: string | null = null;

  constructor(baseDir?: string) {
    this.workspaceDir = baseDir || path.resolve('.tmc_studio_workspace');
    this.tmcDir = path.join(this.workspaceDir, '.tmc');
  }

  async initialize(forceReset = false): Promise<void> {
    if (forceReset || !existsSync(this.workspaceDir)) {
      await fs.rm(this.workspaceDir, { recursive: true, force: true }).catch(() => {});
      await fs.mkdir(this.workspaceDir, { recursive: true });
      await fs.mkdir(this.tmcDir, { recursive: true });

      for (const [relPath, content] of Object.entries(INITIAL_WORKSPACE_FILES)) {
        const fullPath = path.join(this.workspaceDir, relPath);
        await fs.mkdir(path.dirname(fullPath), { recursive: true });
        await fs.writeFile(fullPath, content, 'utf-8');
      }
    } else {
      await fs.mkdir(this.tmcDir, { recursive: true });
    }

    await this.reindex();
  }

  async reindex(): Promise<{ repoIndex: AgentRepoIndex; aliases: AgentAliasRegistry; nodes: AgentNodeRegistry }> {
    const regResult = await buildAgentRegistry({
      rootDir: this.workspaceDir,
    });

    await saveAgentRepoIndex(this.tmcDir, regResult.repoIndex);
    await saveAgentAliasRegistry(this.tmcDir, regResult.registry);
    await saveAgentNodeRegistry(this.tmcDir, regResult.nodeRegistry);
    const textIndex = buildRepoIndexText(regResult.repoIndex);
    await saveAgentRepoIndexText(this.tmcDir, textIndex);

    return {
      repoIndex: regResult.repoIndex,
      aliases: regResult.registry,
      nodes: regResult.nodeRegistry,
    };
  }

  async listFiles(): Promise<WorkspaceFile[]> {
    const results: WorkspaceFile[] = [];
    const scanDir = async (dir: string) => {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name === '.tmc' || entry.name === 'node_modules' || entry.name.startsWith('.')) {
          continue;
        }
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await scanDir(fullPath);
        } else if (entry.isFile()) {
          const rel = path.relative(this.workspaceDir, fullPath).replace(/\\/g, '/');
          const content = await fs.readFile(fullPath, 'utf-8');
          const ext = path.extname(entry.name).toLowerCase();
          let lang = 'plaintext';
          if (ext === '.ts' || ext === '.tsx') lang = 'typescript';
          else if (ext === '.js' || ext === '.jsx') lang = 'javascript';
          else if (ext === '.py') lang = 'python';
          else if (ext === '.html') lang = 'html';
          else if (ext === '.css') lang = 'css';
          else if (ext === '.json') lang = 'json';

          results.push({
            path: rel,
            content,
            lang,
            sizeBytes: Buffer.byteLength(content, 'utf-8'),
          });
        }
      }
    };

    if (existsSync(this.workspaceDir)) {
      await scanDir(this.workspaceDir);
    }
    return results.sort((a, b) => a.path.localeCompare(b.path));
  }

  async getAllFilePaths(): Promise<string[]> {
    const files = await this.listFiles();
    return files.map(f => path.join(this.workspaceDir, f.path));
  }

  async createAcidSnapshot(): Promise<{ snapshotCount: number; timestamp: string }> {
    const filePaths = await this.getAllFilePaths();
    this.lastSnapshots = await createSnapshots(filePaths);
    this.lastSnapshotTime = new Date().toISOString();
    return {
      snapshotCount: this.lastSnapshots.length,
      timestamp: this.lastSnapshotTime,
    };
  }

  async rollbackAcidSnapshot(): Promise<{ success: boolean; latencyMs: number; logs: string[]; error?: string }> {
    if (!this.lastSnapshots || this.lastSnapshots.length === 0) {
      return {
        success: false,
        latencyMs: 0,
        logs: [],
        error: 'Geri alınacak bir ACID snapshot bulunamadı (önceden yapılmış değişiklik yok).',
      };
    }

    const t0 = performance.now();
    const rbResult = await rollbackSnapshots(this.lastSnapshots);
    const latencyMs = Number((performance.now() - t0).toFixed(2));

    await this.reindex();

    return {
      success: rbResult.success,
      latencyMs,
      logs: rbResult.logs,
      ...(rbResult.diagnostics.length > 0 ? { error: rbResult.diagnostics.map(d => d.message).join('; ') } : {}),
    };
  }

  async saveFile(relPath: string, content: string): Promise<void> {
    const normalized = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
    const fullPath = path.join(this.workspaceDir, normalized);
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, content, 'utf-8');
    await this.reindex();
  }

  async getState(): Promise<WorkspaceState> {
    const files = await this.listFiles();
    let repoIndex: AgentRepoIndex | null = null;
    let aliases: AgentAliasRegistry | null = null;
    let nodes: AgentNodeRegistry | null = null;

    try {
      const idxRaw = await fs.readFile(path.join(this.tmcDir, 'repo-index.json'), 'utf-8');
      repoIndex = JSON.parse(idxRaw);
    } catch {}

    try {
      const aliasRaw = await fs.readFile(path.join(this.tmcDir, 'aliases.json'), 'utf-8');
      aliases = JSON.parse(aliasRaw);
    } catch {}

    try {
      const nodeRaw = await fs.readFile(path.join(this.tmcDir, 'nodes.json'), 'utf-8');
      nodes = JSON.parse(nodeRaw);
    } catch {}

    return {
      workspaceDir: this.workspaceDir,
      tmcDir: this.tmcDir,
      files,
      repoIndex,
      aliases,
      nodes,
      lastSnapshotTime: this.lastSnapshotTime,
    };
  }
}
