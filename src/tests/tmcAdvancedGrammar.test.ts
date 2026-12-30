import { describe, it, expect } from 'vitest';
import { parse } from '../parser/index.js';
import { buildIr } from '../ir/index.js';
import { generate } from '../generator/index.js';
import { generatePython } from '../generator/index.js';

describe('TMC Advanced Grammar & Shorthand Expansions', () => {
  it('should parse and generate async functions with complex generic types', async () => {
    const tmc = 'afn fetchUserMap<T>(ids: string[], options?: Record<string, T>): Promise<Map<string, T>> { c:map = new Map(); ret map; }';
    const ast = parse(tmc);
    expect(ast.diagnostics).toHaveLength(0);
    expect(ast.nodes).toHaveLength(1);

    const fnNode = ast.nodes[0] as any;
    expect(fnNode.type).toBe('function');
    expect(fnNode.name).toBe('fetchUserMap');
    expect(fnNode.isAsync).toBe(true);
    expect(fnNode.typeParameters).toEqual(['T']);
    expect(fnNode.parameters).toHaveLength(2);
    expect(fnNode.parameters[0].name).toBe('ids');
    expect(fnNode.parameters[0].paramType).toBe('string[]');
    expect(fnNode.parameters[1].name).toBe('options?');
    expect(fnNode.parameters[1].paramType).toBe('Record<string, T>');
    expect(fnNode.returnType).toBe('Promise<Map<string, T>>');

    const ir = buildIr(ast);
    expect(ir.diagnostics).toHaveLength(0);

    const tsCode = await generate(ir);
    expect(tsCode).toContain('export async function fetchUserMap<T>(');
    expect(tsCode).toContain('ids: string[]');
    expect(tsCode).toContain('options?: Record<string, T>');
    expect(tsCode).toContain(': Promise<Map<string, T>>');
    expect(tsCode).toContain('const map = new Map();');
    expect(tsCode).toContain('return map;');
  });

  it('should parse and generate classes with shorthand properties and methods', async () => {
    const tmc = `
      class RateLimiter {
        priv windowMs: number = 60000;
        priv maxRequests: number = 100;
        priv requests: Map<string, number[]> = new Map();

        pub isAllowed(ip: string): boolean {
          c:now = Date.now();
          c:timestamps = this.requests.get(ip) || [];
          c:valid = timestamps.filter(t => now - t < this.windowMs);
          if (valid.length >= this.maxRequests) {
            ret false;
          }
          valid.push(now);
          this.requests.set(ip, valid);
          ret true;
        }
      }
    `;

    const ast = parse(tmc);
    expect(ast.diagnostics).toHaveLength(0);
    expect(ast.nodes).toHaveLength(1);

    const clsNode = ast.nodes[0] as any;
    expect(clsNode.type).toBe('class');
    expect(clsNode.name).toBe('RateLimiter');
    expect(clsNode.properties).toHaveLength(3);
    expect(clsNode.properties[0].visibility).toBe('private');
    expect(clsNode.properties[0].name).toBe('windowMs');
    expect(clsNode.properties[0].initializer).toBe('60000');
    expect(clsNode.methods).toHaveLength(1);
    expect(clsNode.methods[0].name).toBe('isAllowed');

    const ir = buildIr(ast);
    const tsCode = await generate(ir);
    expect(tsCode).toContain('export class RateLimiter {');
    expect(tsCode).toContain('private windowMs: number = 60000;');
    expect(tsCode).toContain('isAllowed(ip: string): boolean {');
    expect(tsCode).toContain('const now = Date.now();');
    expect(tsCode).toContain('const timestamps = this.requests.get(ip) || [];');
    expect(tsCode).toContain('return false;');
    expect(tsCode).toContain('return true;');
  });

  it('should generate valid Python classes and methods from TMC class node', () => {
    const tmc = `
      class Calculator {
        pub stat add(a: number, b: number): number {
          ret a + b;
        }
      }
    `;

    const ast = parse(tmc);
    const ir = buildIr(ast);
    const pyCode = generatePython(ir);

    expect(pyCode).toContain('class Calculator:');
    expect(pyCode).toContain('@staticmethod');
    expect(pyCode).toContain('def add(a, b):');
    expect(pyCode).toContain('return a + b');
  });

  it('should parse union types and template expressions properly', async () => {
    const tmc = 'type HttpMethod = "GET" | "POST" | "PUT" | "DELETE";';
    const ast = parse(tmc);
    expect(ast.diagnostics).toHaveLength(0);
    expect(ast.nodes).toHaveLength(1);

    const typeNode = ast.nodes[0] as any;
    expect(typeNode.type).toBe('typeAlias');
    expect(typeNode.name).toBe('HttpMethod');
    expect(typeNode.targetType).toContain('"GET" | "POST" | "PUT" | "DELETE"');

    const ir = buildIr(ast);
    const tsCode = await generate(ir);
    expect(tsCode).toContain('export type HttpMethod = "GET" | "POST" | "PUT" | "DELETE";');
  });

  it('should expand elif and variable shorthand in function bodies', async () => {
    const tmc = `
      fn classifyNumber(n: number): string {
        v:result = "zero";
        if (n > 0) {
          result = "positive";
        } elif (n < 0) {
          result = "negative";
        }
        ret result;
      }
    `;

    const ast = parse(tmc);
    const ir = buildIr(ast);
    const tsCode = await generate(ir);

    expect(tsCode).toContain('let result = "zero";');
    expect(tsCode).toContain('else if (n < 0) {');
    expect(tsCode).toContain('return result;');
  });
});
