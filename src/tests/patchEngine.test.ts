import { describe, it, expect } from 'vitest';
import { parse } from '../parser/index.js';
import { parsePatch, applyPatch } from '../patch/index.js';
import { buildIr } from '../ir/index.js';
import { generate } from '../generator/index.js';

describe('TMC Patch Engine', () => {
  it('should apply function body revise patch correctly', async () => {
    const source = 'fn sum(a:number,b:number):number { ret a + b }';
    const patch = '[fn sum] { ret a + b + 5 }';

    const program = parse(source);
    const patches = parsePatch(patch);
    const patched = applyPatch(program, patches);

    expect(patched.diagnostics).toHaveLength(0);
    expect(patched.nodes).toHaveLength(1);

    const ir = buildIr(patched);
    const output = await generate(ir);

    expect(output).toContain('export function sum(a: number, b: number): number {');
    expect(output).toContain('return a + b + 5;');
  });

  it('should apply interface property revise patch correctly', async () => {
    const source = 'intf User { id: string name: string }';
    const patch = '[intf User] { id: string name: string email: string }';

    const program = parse(source);
    const patches = parsePatch(patch);
    const patched = applyPatch(program, patches);

    expect(patched.diagnostics).toHaveLength(0);

    const ir = buildIr(patched);
    const output = await generate(ir);

    expect(output).toContain('export interface User {');
    expect(output).toContain('id: string;');
    expect(output).toContain('name: string;');
    expect(output).toContain('email: string;');
  });

  it('should apply type alias revise patch correctly', async () => {
    const source = 'type UserId = string';
    const patch = '[type UserId] { string | number }';

    const program = parse(source);
    const patches = parsePatch(patch);
    const patched = applyPatch(program, patches);

    expect(patched.diagnostics).toHaveLength(0);

    const ir = buildIr(patched);
    const output = await generate(ir);

    expect(output).toContain('export type UserId = string | number;');
  });

  it('should apply function delete patch correctly', async () => {
    const source = 'fn sum(a:number,b:number):number { ret a + b }\nfn oldFunc():void { ret }';
    const patch = '(fn oldFunc)';

    const program = parse(source);
    const patches = parsePatch(patch);
    const patched = applyPatch(program, patches);

    expect(patched.nodes).toHaveLength(1);
    expect(patched.nodes[0]!.name).toBe('sum');

    const ir = buildIr(patched);
    const output = await generate(ir);
    expect(output).not.toContain('oldFunc');
  });

  it('should support target matching by Node ID', async () => {
    const source = 'fn sum(a:number,b:number):number { ret a + b }';
    const patch = '[fn:sum] { ret a + b + 10 }';

    const program = parse(source);
    const patches = parsePatch(patch);
    const patched = applyPatch(program, patches);

    expect(patched.diagnostics).toHaveLength(0);

    const ir = buildIr(patched);
    const output = await generate(ir);
    expect(output).toContain('return a + b + 10;');
  });

  it('should produce TARGET_NOT_FOUND diagnostic if target doesn\'t exist', () => {
    const source = 'fn sum(a:number):void { ret }';
    const patch = '[fn diff] { ret }';

    const program = parse(source);
    const patches = parsePatch(patch);
    const patched = applyPatch(program, patches);

    expect(patched.diagnostics.some(d => d.code === 'TARGET_NOT_FOUND')).toBe(true);
  });

  it('should apply class revise patch correctly', async () => {
    const source = 'class UserStore { users: string[] = []; pub count(): number { ret this.users.length; } }';
    const patch = '[class:UserStore] { users: string[] = []; pub count(): number { ret this.users.length; } pub clear(): void { this.users = []; } }';

    const program = parse(source);
    const patches = parsePatch(patch);
    const patched = applyPatch(program, patches);

    expect(patched.diagnostics).toHaveLength(0);
    const ir = buildIr(patched);
    const output = await generate(ir);
    expect(output).toContain('export class UserStore {');
    expect(output).toContain('clear()');
    expect(output).toContain('this.users = [];');
  });

  it('should apply insert patch to append new functions or classes', async () => {
    const source = 'fn sum(a:number, b:number): number { ret a + b; }';
    const patch = '[+fn multiply(a:number, b:number): number { ret a * b; }]';

    const program = parse(source);
    const patches = parsePatch(patch);
    const patched = applyPatch(program, patches);

    expect(patched.diagnostics).toHaveLength(0);
    expect(patched.nodes).toHaveLength(2);

    const ir = buildIr(patched);
    const output = await generate(ir);
    expect(output).toContain('export function sum(');
    expect(output).toContain('export function multiply(');
  });

  it('should apply class delete patch correctly', async () => {
    const source = 'class Temp { id: number = 0; }\nfn run(): void { ret; }';
    const patch = '(class Temp)';

    const program = parse(source);
    const patches = parsePatch(patch);
    const patched = applyPatch(program, patches);

    expect(patched.diagnostics).toHaveLength(0);
    expect(patched.nodes).toHaveLength(1);
    expect(patched.nodes[0]!.name).toBe('run');
  });

  it('should produce UNKNOWN_PATCH_SYNTAX diagnostic for invalid formatting', () => {
    const patch = 'invalid { ret }';
    const patches = parsePatch(patch);
    expect(patches.diagnostics.some(d => d.code === 'UNKNOWN_PATCH_SYNTAX')).toBe(true);
  });
});

