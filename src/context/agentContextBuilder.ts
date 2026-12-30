import { promises as fs } from 'fs';
import * as path from 'path';
import type { AgentRepoIndex } from '../indexer/agentAliasTypes.js';
import type {
  AgentContextJSON,
  AgentContextMode,
  AgentContextFile,
  AgentContextSymbol,
  AgentContextNode,
  AgentContextTargetJSON,
  AgentContextRelatedJSON,
} from './agentContextTypes.js';
import { selectRelevantElements } from './relevanceSelector.js';
import { enforceTokenBudget } from './tokenBudget.js';
import { formatContextText } from './contextFormatter.js';
import { resolveTarget } from './targetResolver.js';
import {
  TMC_PROTOCOL_FLAGS,
  TMC_PROTOCOL_ID,
  TMC_PROTOCOL_MODE,
  TMC_PROTOCOL_PRINCIPLES,
} from '../core/protocol.js';

/**
 * Default input token budget for an agent context packet.
 *
 * This is a token count, not a duration. Callers must not substitute a
 * millisecond timeout value here, otherwise the budget is never enforced.
 */
export const DEFAULT_MAX_INPUT_TOKENS = 2500;

export interface BuildAgentContextOptions {
  mode: AgentContextMode;
  task?: string | undefined;
  target?: string | undefined;
  format?: 'text' | 'json' | undefined;
  maxInputTokens?: number | undefined;
  maxOutputTokens?: number | undefined;
  tmcDir?: string | undefined;
  /**
   * v4: folder whose `tmc map` layer should be prepended to the context. Pass '' for the
   * repo root layer (folders only). When set, the context gains a `tmc map <dir>/ ...` block
   * with the global A1.. aliases of that folder. Omit to keep the legacy context unchanged.
   */
  mapDir?: string | undefined;
}

export interface BuildAgentContextResult {
  ok: boolean;
  content: string;
  estimatedInputTokens: number;
  error?: {
    code: string;
    message: string;
  } | undefined;
}

export async function buildAgentContext(
  options: BuildAgentContextOptions
): Promise<BuildAgentContextResult> {
  const tmcDir = path.resolve(options.tmcDir ?? '.tmc');
  const repoIndexPath = path.join(tmcDir, 'repo-index.json');

  let repoIndex: AgentRepoIndex;
  try {
    const raw = await fs.readFile(repoIndexPath, 'utf-8');
    repoIndex = JSON.parse(raw) as AgentRepoIndex;
  } catch {
    return {
      ok: false,
      content: '',
      estimatedInputTokens: 0,
      error: {
        code: 'MISSING_AGENT_INDEX',
        message: 'run `tmc index --agent` first',
      },
    };
  }

  // Resolve target & check ambiguity
  const targetRes = resolveTarget(repoIndex, {
    target: options.target,
    task: options.task,
  });

  if (targetRes.error) {
    return {
      ok: false,
      content: '',
      estimatedInputTokens: 0,
      error: {
        code: targetRes.error.code,
        message: targetRes.error.message,
      },
    };
  }

  const resolvedTarget = targetRes.target;

  // If a target was resolved, we can use its alias to select relevant elements,
  // otherwise fallback to using options.target directly.
  const selectQuery = resolvedTarget ? resolvedTarget.alias : options.target;

  // Determine relevance
  const { files: selFiles, symbols: selSymbols, nodes: selNodes } = selectRelevantElements(
    repoIndex,
    options.task,
    selectQuery
  );

  // Map to context types
  const contextFiles: AgentContextFile[] = selFiles.map(f => ({
    alias: f.alias,
    path: f.path,
  }));

  const contextSymbols: AgentContextSymbol[] = selSymbols.map(s => ({
    alias: s.alias,
    kind: s.kind,
    name: s.name,
    signature: s.signature,
  }));

  const contextNodes: AgentContextNode[] = selNodes.map(n => ({
    alias: n.alias,
    kind: n.kind,
    description: n.description,
  }));

  // v4: optional `tmc map` layer for the current folder (or root when '') — prepended as text
  let mapText = '';
  if (options.mapDir !== undefined) {
    try {
      const { buildLayeredRepoMapFromFiles, renderLayer, normalizeDirArg } = await import('../indexer/layeredRepoMap.js');
      const rootDir = repoIndex.rootDir || process.cwd();
      const files = repoIndex.files
        .filter(f => f.status === 'active')
        .map(f => ({ path: f.path, lang: '' }));
      const map = buildLayeredRepoMapFromFiles(rootDir, files, 1);
      const rendered = renderLayer(map, normalizeDirArg(options.mapDir));
      mapText = rendered.text;
    } catch {
      mapText = '';
    }
  }

  const maxInputTokens = options.maxInputTokens ?? DEFAULT_MAX_INPUT_TOKENS;
  const maxOutputTokens = options.maxOutputTokens ?? 300;

  const formattedTarget = resolvedTarget ? {
    alias: resolvedTarget.alias,
    file: resolvedTarget.file,
    signature: resolvedTarget.signature,
  } : undefined;

  // Enforce budget
  const budgetResult = enforceTokenBudget(
    options.mode,
    contextFiles,
    contextSymbols,
    contextNodes,
    maxInputTokens,
    options.task,
    formattedTarget
  );

  if (options.format === 'json') {
    // Map budget result target & related fields
    const targetJson: AgentContextTargetJSON | undefined = resolvedTarget ? {
      alias: resolvedTarget.alias,
      file: resolvedTarget.file,
      kind: resolvedTarget.kind,
      name: resolvedTarget.name,
      signature: resolvedTarget.signature,
    } : undefined;

    const relatedJson: AgentContextRelatedJSON[] = [];
    for (const n of budgetResult.nodes) {
      relatedJson.push({
        alias: n.alias,
        kind: n.kind,
        description: n.description,
      });
    }
    for (const s of budgetResult.symbols) {
      if (resolvedTarget && s.alias !== resolvedTarget.alias) {
        relatedJson.push({
          alias: s.alias,
          kind: s.kind,
          description: s.signature,
        });
      }
    }

    const jsonOutput: AgentContextJSON = {
      version: 1,
      mode: 'REPO_PATCH',
      contextMode: options.mode,
      ...(options.task ? { task: options.task } : {}),
      ...(targetJson ? { target: targetJson } : {}),
      ...(relatedJson.length > 0 ? { related: relatedJson } : {}),
      budget: {
        maxInputTokens,
        maxOutputTokens,
        estimatedInputTokens: budgetResult.estimatedTokens,
      },
      files: budgetResult.files,
      symbols: budgetResult.symbols,
      nodes: budgetResult.nodes,
      ...(budgetResult.truncation ? { truncation: budgetResult.truncation } : {}),
      tmcProtocol: {
        id: TMC_PROTOCOL_ID,
        mode: TMC_PROTOCOL_MODE,
        flags: [...TMC_PROTOCOL_FLAGS],
        principles: [...TMC_PROTOCOL_PRINCIPLES],
      },
      patchProtocol: {
        outputLanguage: 'TMC_DSL',
        llmWrites: 'intent',
        compilerWrites: 'code',
        outputOnlyOpcode: true,
        allowFullFileOutput: false,
        newFilesUseDsl: true,
        examples: [
          '[A.F1.R1 expr=result]',
          '[A.F1 +IF1 cond=!user body="throw new NotFoundError(\'User not found\')"]',
          '(A.F1.L2)',
          '[+FILE path="examples/calculator.py" lang="python" dsl="A=add\\nA1\\nA1.2=a:number\\nA1.2=b:number\\nA5.1=a+b"]',
        ],
      },
    };

    return {
      ok: true,
      content: JSON.stringify(jsonOutput, null, 2),
      estimatedInputTokens: budgetResult.estimatedTokens,
    };
  }

  // Default: text format
  const textOutput = formatContextText(
    options.mode,
    budgetResult.files,
    budgetResult.symbols,
    budgetResult.nodes,
    options.task,
    formattedTarget,
    budgetResult.truncation
  );

  const contentWithMap = mapText ? `${mapText}\n\n${textOutput}` : textOutput;

  return {
    ok: true,
    content: contentWithMap,
    estimatedInputTokens: budgetResult.estimatedTokens,
  };
}
