import type { CompressedTestError } from './repairTypes.js';
import type { AgentRepoIndex } from '../indexer/agentAliasTypes.js';

export function formatRepairContextText(
  err: CompressedTestError,
  repoIndex?: AgentRepoIndex | null
): string {
  const lines: string[] = [];
  lines.push('TMC_REPAIR_CONTEXT v1');
  lines.push('MODE:REPO_PATCH');
  lines.push('');

  lines.push('FAIL:');
  lines.push(`runner=${err.runner}`);
  if (err.file) lines.push(`file=${err.file.split(/[\\/]/).join('/')}`);
  if (err.testCase) lines.push(`case="${err.testCase.replace(/"/g, '\\"')}"`);
  lines.push(`error="${err.message.replace(/"/g, '\\"')}"`);
  if (err.likelyTargetAlias) lines.push(`target=${err.likelyTargetAlias}`);
  if (err.relatedAliases.length > 0) {
    lines.push(`related=${err.relatedAliases.join(',')}`);
  }
  lines.push('');

  let targetLine = '';
  const fileAliases = new Set<string>();
  const symbolAliases = new Set<string>();
  const nodeAliases = new Set<string>();

  if (repoIndex) {
    const activeFiles = repoIndex.files.filter(f => f.status === 'active');
    const activeSymbols = repoIndex.symbols.filter(s => s.status === 'active');
    const activeNodes = repoIndex.nodes.filter(n => n.status === 'active');

    if (err.likelyTargetAlias) {
      const sym = activeSymbols.find(s => s.alias === err.likelyTargetAlias);
      const fileEntry = sym ? activeFiles.find(f => f.alias === sym.fileAlias) : undefined;
      if (sym && fileEntry) {
        targetLine = `${sym.alias} = ${fileEntry.path}::${sym.signature}`;
      }
      symbolAliases.add(err.likelyTargetAlias);
      fileAliases.add(err.likelyTargetAlias.split('.')[0]!);
    }

    for (const rel of err.relatedAliases) {
      const parts = rel.split('.');
      if (parts.length === 1) {
        fileAliases.add(rel);
      } else if (parts.length === 2) {
        symbolAliases.add(rel);
        fileAliases.add(parts[0]!);
      } else if (parts.length === 3) {
        nodeAliases.add(rel);
        symbolAliases.add(`${parts[0]}.${parts[1]}`);
        fileAliases.add(parts[0]!);
      }
    }

    if (targetLine) {
      lines.push('TARGET:');
      lines.push(targetLine);
      lines.push('');
    }

    if (fileAliases.size > 0) {
      lines.push('FILES:');
      for (const fa of fileAliases) {
        const entry = activeFiles.find(f => f.alias === fa);
        if (entry) lines.push(`${entry.alias} = ${entry.path}`);
      }
      lines.push('');
    }

    if (symbolAliases.size > 0) {
      lines.push('SYMBOLS:');
      for (const sa of symbolAliases) {
        const entry = activeSymbols.find(s => s.alias === sa);
        if (entry) lines.push(`${entry.alias} = ${entry.signature}`);
      }
      lines.push('');
    }

    if (nodeAliases.size > 0) {
      lines.push('NODES:');
      for (const na of nodeAliases) {
        const entry = activeNodes.find(n => n.alias === na);
        if (entry) lines.push(`${entry.alias} = ${entry.description}`);
      }
      lines.push('');
    }
  }

  lines.push('PATCH_PROTOCOL:');
  lines.push('Output only opcode patch.');
  lines.push('Do not output full source files.');
  lines.push('Do not rewrite entire files.');
  lines.push('Use existing aliases.');
  lines.push('Use TARGET as the primary edit location.');
  lines.push('Use RELATED aliases only when needed.');
  lines.push('If target is ambiguous, return NOOP with reason.');
  lines.push('');

  lines.push('VALID_EXAMPLES:');
  lines.push('[A.F1.R1 expr=result]');
  lines.push('[A.F1 +IF1 cond=!user body="throw new NotFoundError(\'User not found\')"]');
  lines.push('(A.F1.L2)');
  lines.push('');

  lines.push('OUTPUT_CONTRACT:');
  lines.push('Return exactly one of:');
  lines.push('');
  lines.push('PATCH:');
  lines.push('```tmc');
  lines.push('[A.F1.R1 expr=result]');
  lines.push('```');
  lines.push('');
  lines.push('EXPLAIN:');
  lines.push('reason=...');
  lines.push('');
  lines.push('NOOP:');
  lines.push('reason=...');

  return lines.join('\n').trim();
}

export function formatRepairContextJson(
  err: CompressedTestError,
  repoIndex?: AgentRepoIndex | null
): string {
  const activeFiles = repoIndex?.files.filter(f => f.status === 'active') ?? [];
  const activeSymbols = repoIndex?.symbols.filter(s => s.status === 'active') ?? [];
  const activeNodes = repoIndex?.nodes.filter(n => n.status === 'active') ?? [];

  // Target object format
  let targetJson: any = undefined;
  if (err.likelyTargetAlias) {
    const sym = activeSymbols.find(s => s.alias === err.likelyTargetAlias);
    const fileEntry = sym ? activeFiles.find(f => f.alias === sym.fileAlias) : undefined;
    if (sym && fileEntry) {
      targetJson = {
        alias: sym.alias,
        file: fileEntry.path,
        kind: sym.kind,
        name: sym.name,
        signature: sym.signature,
      };
    }
  }

  // Related array mapping
  const relatedJson: any[] = [];
  for (const rel of err.relatedAliases) {
    const sym = activeSymbols.find(s => s.alias === rel);
    if (sym) {
      const fileEntry = activeFiles.find(f => f.alias === sym.fileAlias);
      relatedJson.push({
        alias: sym.alias,
        kind: sym.kind,
        description: sym.signature,
      });
      continue;
    }
    const node = activeNodes.find(n => n.alias === rel);
    if (node) {
      relatedJson.push({
        alias: node.alias,
        kind: node.kind,
        description: node.description,
      });
    }
  }

  const jsonOutput = {
    version: 1,
    mode: 'REPO_PATCH',
    contextType: 'repair',
    fail: {
      runner: err.runner,
      file: err.file ? err.file.split(/[\\/]/).join('/') : undefined,
      case: err.testCase,
      error: err.message,
    },
    ...(targetJson ? { target: targetJson } : {}),
    ...(relatedJson.length > 0 ? { related: relatedJson } : {}),
    patchProtocol: {
      outputOnlyOpcode: true,
      allowFullFileOutput: false,
    },
  };

  return JSON.stringify(jsonOutput, null, 2);
}
