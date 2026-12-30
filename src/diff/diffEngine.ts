import type { TmcProgram, TmcNode, TmcFunctionNode, TmcInterfaceNode, TmcTypeAliasNode } from '../core/tmcTypes.js';
import type { Diagnostic } from '../core/diagnostics.js';
import type { SemanticDiffResult, SemanticDiffEntry, SemanticDiffNodeKind, SemanticDiffKind } from './diffTypes.js';

function compareFunctions(a: TmcFunctionNode, b: TmcFunctionNode): boolean {
  if (a.returnType !== b.returnType) return false;
  if (a.body !== b.body) return false;
  if (a.parameters.length !== b.parameters.length) return false;
  for (let i = 0; i < a.parameters.length; i++) {
    if (a.parameters[i]!.name !== b.parameters[i]!.name) return false;
    if (a.parameters[i]!.paramType !== b.parameters[i]!.paramType) return false;
  }
  return true;
}

function compareInterfaces(a: TmcInterfaceNode, b: TmcInterfaceNode): boolean {
  if (a.properties.length !== b.properties.length) return false;
  for (let i = 0; i < a.properties.length; i++) {
    if (a.properties[i]!.name !== b.properties[i]!.name) return false;
    if (a.properties[i]!.propType !== b.properties[i]!.propType) return false;
  }
  return true;
}

function compareTypeAliases(a: TmcTypeAliasNode, b: TmcTypeAliasNode): boolean {
  return a.targetType === b.targetType;
}

export function diffTmcPrograms(before: TmcProgram, after: TmcProgram): SemanticDiffResult {
  const diagnostics: Diagnostic[] = [];

  if (!before || !Array.isArray(before.nodes)) {
    diagnostics.push({
      code: 'INVALID_PROGRAM',
      message: 'Before program is invalid or missing nodes',
      severity: 'error',
    });
    return { entries: [], added: [], removed: [], modified: [], unchanged: [], diagnostics };
  }

  if (!after || !Array.isArray(after.nodes)) {
    diagnostics.push({
      code: 'INVALID_PROGRAM',
      message: 'After program is invalid or missing nodes',
      severity: 'error',
    });
    return { entries: [], added: [], removed: [], modified: [], unchanged: [], diagnostics };
  }

  const beforeIds = new Set<string>();
  for (const node of before.nodes) {
    const nodeId = node.id || `${(node as any).type}:${node.name}`;
    if (beforeIds.has(nodeId)) {
      diagnostics.push({
        code: 'DUPLICATE_NODE_ID',
        message: `Duplicate node ID found in 'before' program: ${nodeId}`,
        severity: 'error',
      });
    }
    beforeIds.add(nodeId);

    const typeStr = (node as any).type;
    if (typeStr !== 'function' && typeStr !== 'interface' && typeStr !== 'typeAlias') {
      diagnostics.push({
        code: 'UNSUPPORTED_NODE_KIND',
        message: `Unsupported node kind in 'before' program: ${typeStr}`,
        severity: 'error',
      });
    }
  }

  const afterIds = new Set<string>();
  for (const node of after.nodes) {
    const nodeId = node.id || `${(node as any).type}:${node.name}`;
    if (afterIds.has(nodeId)) {
      diagnostics.push({
        code: 'DUPLICATE_NODE_ID',
        message: `Duplicate node ID found in 'after' program: ${nodeId}`,
        severity: 'error',
      });
    }
    afterIds.add(nodeId);

    const typeStr = (node as any).type;
    if (typeStr !== 'function' && typeStr !== 'interface' && typeStr !== 'typeAlias') {
      diagnostics.push({
        code: 'UNSUPPORTED_NODE_KIND',
        message: `Unsupported node kind in 'after' program: ${typeStr}`,
        severity: 'error',
      });
    }
  }

  const beforeMap = new Map<string, TmcNode>();
  for (const node of before.nodes) {
    const nodeId = node.id || `${(node as any).type}:${node.name}`;
    beforeMap.set(nodeId, node);
  }

  const afterMap = new Map<string, TmcNode>();
  for (const node of after.nodes) {
    const nodeId = node.id || `${(node as any).type}:${node.name}`;
    afterMap.set(nodeId, node);
  }

  const entries: SemanticDiffEntry[] = [];

  // 1. Process Removed
  for (const [id, beforeNode] of beforeMap.entries()) {
    if (!afterMap.has(id)) {
      const nodeKind = mapNodeKind(beforeNode.type);
      entries.push({
        kind: 'removed',
        nodeKind,
        name: beforeNode.name,
        id,
        summary: `Removed ${nodeKind} ${beforeNode.name}`,
        before: beforeNode,
      });
    }
  }

  // 2. Process Added
  for (const [id, afterNode] of afterMap.entries()) {
    if (!beforeMap.has(id)) {
      const nodeKind = mapNodeKind(afterNode.type);
      entries.push({
        kind: 'added',
        nodeKind,
        name: afterNode.name,
        id,
        summary: `Added ${nodeKind} ${afterNode.name}`,
        after: afterNode,
      });
    }
  }

  // 3. Process Modified / Unchanged
  for (const [id, beforeNode] of beforeMap.entries()) {
    const afterNode = afterMap.get(id);
    if (afterNode) {
      let isUnchanged = false;
      if (beforeNode.type === 'function' && afterNode.type === 'function') {
        isUnchanged = compareFunctions(beforeNode, afterNode);
      } else if (beforeNode.type === 'interface' && afterNode.type === 'interface') {
        isUnchanged = compareInterfaces(beforeNode, afterNode);
      } else if (beforeNode.type === 'typeAlias' && afterNode.type === 'typeAlias') {
        isUnchanged = compareTypeAliases(beforeNode, afterNode);
      }

      const nodeKind = mapNodeKind(beforeNode.type);
      const kind: SemanticDiffKind = isUnchanged ? 'unchanged' : 'modified';
      const actionWord = isUnchanged ? 'Unchanged' : 'Modified';

      entries.push({
        kind,
        nodeKind,
        name: beforeNode.name,
        id,
        summary: `${actionWord} ${nodeKind} ${beforeNode.name}`,
        before: beforeNode,
        after: afterNode,
      });
    }
  }

  // Sort entries deterministically
  // 1. removed, 2. added, 3. modified, 4. unchanged
  const priority = { removed: 1, added: 2, modified: 3, unchanged: 4 };

  entries.sort((a, b) => {
    const pA = priority[a.kind];
    const pB = priority[b.kind];
    if (pA !== pB) return pA - pB;
    
    if (a.nodeKind !== b.nodeKind) {
      return a.nodeKind.localeCompare(b.nodeKind);
    }
    return a.name.localeCompare(b.name);
  });

  const added = entries.filter(e => e.kind === 'added');
  const removed = entries.filter(e => e.kind === 'removed');
  const modified = entries.filter(e => e.kind === 'modified');
  const unchanged = entries.filter(e => e.kind === 'unchanged');

  return {
    entries,
    added,
    removed,
    modified,
    unchanged,
    diagnostics,
  };
}

function mapNodeKind(type: string): SemanticDiffNodeKind {
  if (type === 'function') return 'function';
  if (type === 'interface') return 'interface';
  return 'type';
}
