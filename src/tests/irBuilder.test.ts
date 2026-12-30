import { describe, it, expect } from 'vitest';
import { parse } from '../parser/index.js';
import { buildIr } from '../ir/index.js';
import { computeNodeId } from '../nodes/nodeId.js';

describe('TMC IR Builder', () => {
  it('should build IR nodes with deterministic IDs', () => {
    const ast = parse('fn sum(a:number):void { ret }');
    const result = buildIr(ast);

    expect(result.diagnostics).toHaveLength(0);
    expect(result.program.nodes).toHaveLength(1);

    const node = result.program.nodes[0]!;
    expect(node.id).toBe(computeNodeId('fn', 'sum'));
    expect(node.name).toBe('sum');
  });

  it('should produce duplicate symbol diagnostics', () => {
    const ast = parse('fn test():void { ret }\nfn test():void { ret }');
    const result = buildIr(ast);

    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]!.code).toBe('DUPLICATE_SYMBOL');
  });
});