import type { TmcProgram } from '../core/tmcTypes.js';
import type { IrProgram, IrNode } from './irTypes.js';
import type { Diagnostic } from '../core/diagnostics.js';
import { computeNodeId } from '../nodes/nodeId.js';

export interface IrBuildResult {
  program: IrProgram;
  diagnostics: Diagnostic[];
}

export function buildIr(ast: TmcProgram): IrBuildResult {
  const irNodes: IrNode[] = [];
  const diagnostics: Diagnostic[] = [...ast.diagnostics];
  const seenIds = new Set<string>();

  for (const node of ast.nodes) {
    let kind: 'fn' | 'intf' | 'type' | 'class';
    if (node.type === 'function') {
      kind = 'fn';
    } else if (node.type === 'interface') {
      kind = 'intf';
    } else if (node.type === 'class') {
      kind = 'class';
    } else {
      kind = 'type';
    }

    const id = computeNodeId(kind, node.name);

    if (seenIds.has(id)) {
      diagnostics.push({
        code: 'DUPLICATE_SYMBOL',
        message: `Duplicate symbol declared: '${node.name}'`,
        severity: 'error',
        span: node.span,
      });
      continue;
    }

    seenIds.add(id);

    if (node.type === 'function') {
      irNodes.push({
        type: 'function',
        id,
        name: node.name,
        parameters: node.parameters.map(p => ({ name: p.name, paramType: p.paramType })),
        returnType: node.returnType,
        body: node.body,
        isAsync: node.isAsync,
        isGenerator: node.isGenerator,
        typeParameters: node.typeParameters,
        ...(node.bodyItems ? { bodyItems: node.bodyItems.map(item => ({ ...item })) } : {}),
        span: node.span,
      });
    } else if (node.type === 'interface') {
      irNodes.push({
        type: 'interface',
        id,
        name: node.name,
        typeParameters: node.typeParameters,
        properties: node.properties.map(p => ({ name: p.name, propType: p.propType })),
        span: node.span,
      });
    } else if (node.type === 'typeAlias') {
      irNodes.push({
        type: 'typeAlias',
        id,
        name: node.name,
        typeParameters: node.typeParameters,
        targetType: node.targetType,
        span: node.span,
      });
    } else if (node.type === 'class') {
      irNodes.push({
        type: 'class',
        id,
        name: node.name,
        typeParameters: node.typeParameters,
        extends: node.extends,
        implements: node.implements,
        properties: node.properties.map(p => ({
          name: p.name,
          propType: p.propType,
          isStatic: p.isStatic,
          visibility: p.visibility,
          initializer: p.initializer,
        })),
        methods: node.methods.map(m => ({
          name: m.name,
          parameters: m.parameters.map(p => ({ name: p.name, paramType: p.paramType })),
          returnType: m.returnType,
          body: m.body,
          typeParameters: m.typeParameters,
          isAsync: m.isAsync,
          isGenerator: m.isGenerator,
          isStatic: m.isStatic,
          visibility: m.visibility,
        })),
        span: node.span,
      });
    }
  }

  return {
    program: {
      nodes: irNodes,
      ...(ast.entrypoint ? { entrypoint: ast.entrypoint } : {}),
    },
    diagnostics,
  };
}
