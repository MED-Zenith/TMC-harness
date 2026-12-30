import type { TmcProgram, TmcNode, TmcClassNode, TmcInterfaceNode } from '../core/tmcTypes.js';
import type { TmcPatchProgram } from './patchTypes.js';
import type { Diagnostic } from '../core/diagnostics.js';
import { parse } from '../parser/parser.js';

export function applyPatch(program: TmcProgram, patchProgram: TmcPatchProgram): TmcProgram {
  const patchedNodes: TmcNode[] = JSON.parse(JSON.stringify(program.nodes));
  const diagnostics: Diagnostic[] = [...program.diagnostics, ...patchProgram.diagnostics];

  for (const patch of patchProgram.patches) {
    if (patch.type === 'insert') {
      patchedNodes.push(patch.node);
      continue;
    }

    const targetId = patch.target.id;
    const targetKind = patch.target.kind;
    const targetName = patch.target.name;

    const nodeIdx = patchedNodes.findIndex(node => {
      if (node.id === targetId) return true;
      let nodeKind = '';
      if (node.type === 'function') nodeKind = 'fn';
      else if (node.type === 'interface') nodeKind = 'intf';
      else if (node.type === 'typeAlias') nodeKind = 'type';
      else if (node.type === 'class') nodeKind = 'class';
      const normalizedTargetKind = targetKind === 'cls' ? 'class' : targetKind;
      return nodeKind === normalizedTargetKind && node.name === targetName;
    });

    if (nodeIdx === -1) {
      diagnostics.push({
        code: 'TARGET_NOT_FOUND',
        message: `Patch target not found: '${targetKind} ${targetName}'`,
        severity: 'error',
        span: patch.target.span,
      });
      continue;
    }

    const node = patchedNodes[nodeIdx]!;

    if (patch.type === 'delete') {
      patchedNodes.splice(nodeIdx, 1);
    } else if (patch.type === 'revise') {
      if (node.type === 'function' && targetKind === 'fn') {
        node.body = patch.body;
      } else if (node.type === 'interface' && targetKind === 'intf') {
        const tempProg = parse(`intf Temp {\n${patch.body}\n}`);
        const tempNode = tempProg.nodes.find(n => n.type === 'interface') as TmcInterfaceNode | undefined;
        if (tempNode) {
          node.properties = tempNode.properties;
        } else {
          diagnostics.push(...tempProg.diagnostics);
        }
      } else if (node.type === 'typeAlias' && targetKind === 'type') {
        node.targetType = patch.body;
      } else if (node.type === 'class' && (targetKind === 'class' || targetKind === 'cls')) {
        const tempProg = parse(`class Temp {\n${patch.body}\n}`);
        const tempNode = tempProg.nodes.find(n => n.type === 'class') as TmcClassNode | undefined;
        if (tempNode) {
          node.properties = tempNode.properties;
          node.methods = tempNode.methods;
        } else {
          diagnostics.push(...tempProg.diagnostics);
        }
      } else {
        diagnostics.push({
          code: 'MISMATCHED_PATCH_KIND',
          message: `Cannot apply revise patch to mismatched node type`,
          severity: 'error',
          span: patch.span,
        });
      }
    }
  }

  return {
    nodes: patchedNodes,
    diagnostics,
  };
}
