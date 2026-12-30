import { describe, it, expect } from 'vitest';
import { parse } from '../parser/index.js';

describe('TMC Parser', () => {
  it('should parse function node correctly', () => {
    const source = 'fn sum(a:number,b:number):number { ret a + b }';
    const result = parse(source);
    expect(result.diagnostics).toHaveLength(0);
    expect(result.nodes).toHaveLength(1);

    const node = result.nodes[0]!;
    expect(node.type).toBe('function');
    expect(node.name).toBe('sum');
    expect(node.id).toBe('fn:sum');

    const fnNode = node as any;
    expect(fnNode.parameters).toHaveLength(2);
    expect(fnNode.parameters[0].name).toBe('a');
    expect(fnNode.parameters[0].paramType).toBe('number');
    expect(fnNode.parameters[1].name).toBe('b');
    expect(fnNode.parameters[1].paramType).toBe('number');
    expect(fnNode.returnType).toBe('number');
    expect(fnNode.body).toBe('ret a + b');
  });

  it('should parse interface node correctly', () => {
    const source = 'intf User { id: string name: string }';
    const result = parse(source);
    expect(result.diagnostics).toHaveLength(0);
    expect(result.nodes).toHaveLength(1);

    const node = result.nodes[0]!;
    expect(node.type).toBe('interface');
    expect(node.name).toBe('User');
    expect(node.id).toBe('intf:User');

    const intfNode = node as any;
    expect(intfNode.properties).toHaveLength(2);
    expect(intfNode.properties[0].name).toBe('id');
    expect(intfNode.properties[0].propType).toBe('string');
    expect(intfNode.properties[1].name).toBe('name');
    expect(intfNode.properties[1].propType).toBe('string');
  });

  it('should parse type alias node correctly', () => {
    const source = 'type UserId = string';
    const result = parse(source);
    expect(result.diagnostics).toHaveLength(0);
    expect(result.nodes).toHaveLength(1);

    const node = result.nodes[0]!;
    expect(node.type).toBe('typeAlias');
    expect(node.name).toBe('UserId');
    expect(node.id).toBe('type:UserId');

    const typeNode = node as any;
    expect(typeNode.targetType).toBe('string');
  });

  it('deterministik parser snapshot testi', () => {
    const source = `
      fn calculateTotal(price:number,tax:number):number { ret price + tax }
      intf Order { id:string total:number }
      type Status = string
    `;
    const result = parse(source);
    // diagnostics array'ini yok sayıp sadece ast yapısını snapshot ile koruyoruz
    const astWithoutDiagnostics = { nodes: result.nodes };
    expect(astWithoutDiagnostics).toMatchSnapshot();
  });

  it('should report diagnostic for empty input', () => {
    const result = parse('   ');
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]!.code).toBe('EMPTY_INPUT');
  });

  it('should report diagnostic for unknown syntax', () => {
    const result = parse('unknown test');
    expect(result.diagnostics.length).toBeGreaterThanOrEqual(1);
    expect(result.diagnostics[0]!.code).toBe('UNRECOGNIZED_SYNTAX');
  });
});