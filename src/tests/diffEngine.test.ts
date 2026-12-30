import { describe, it, expect } from 'vitest';
import { parse } from '../parser/index.js';
import { parsePatch, applyPatch } from '../patch/index.js';
import { diffTmcPrograms } from '../diff/diffEngine.js';

describe('TMC Semantic Diff Engine', () => {
  it('Added function tespit edilir', () => {
    const before = parse('type UserId = string');
    const after = parse('type UserId = string\nfn multiply(a:number):number { ret a * 2 }');

    const res = diffTmcPrograms(before, after);
    expect(res.added).toHaveLength(1);
    expect(res.added[0]!.name).toBe('multiply');
    expect(res.added[0]!.nodeKind).toBe('function');
    expect(res.added[0]!.summary).toBe('Added function multiply');
  });

  it('Removed function tespit edilir', () => {
    const before = parse('fn oldFunction():void { ret }\ntype OldType = string');
    const after = parse('type OldType = string');

    const res = diffTmcPrograms(before, after);
    expect(res.removed).toHaveLength(1);
    expect(res.removed[0]!.name).toBe('oldFunction');
    expect(res.removed[0]!.nodeKind).toBe('function');
    expect(res.removed[0]!.summary).toBe('Removed function oldFunction');
  });

  it('Modified function body tespit edilir', () => {
    const before = parse('fn sum(a:number,b:number):number { ret a + b }');
    const after = parse('fn sum(a:number,b:number):number { ret a + b + 5 }');

    const res = diffTmcPrograms(before, after);
    expect(res.modified).toHaveLength(1);
    expect(res.modified[0]!.summary).toBe('Modified function sum');
  });

  it('Modified function params tespit edilir', () => {
    const before = parse('fn sum(a:number,b:number):number { ret a + b }');
    const after = parse('fn sum(a:number,b:number,c:number):number { ret a + b + c }');

    const res = diffTmcPrograms(before, after);
    expect(res.modified).toHaveLength(1);
    expect(res.modified[0]!.summary).toBe('Modified function sum');
  });

  it('Modified function return type tespit edilir', () => {
    const before = parse('fn sum(a:number,b:number):number { ret a + b }');
    const after = parse('fn sum(a:number,b:number):string { ret "result" }');

    const res = diffTmcPrograms(before, after);
    expect(res.modified).toHaveLength(1);
    expect(res.modified[0]!.summary).toBe('Modified function sum');
  });

  it('Added interface tespit edilir', () => {
    const before = parse('type A = number');
    const after = parse('type A = number\nintf User { id: string }');

    const res = diffTmcPrograms(before, after);
    expect(res.added).toHaveLength(1);
    expect(res.added[0]!.nodeKind).toBe('interface');
    expect(res.added[0]!.summary).toBe('Added interface User');
  });

  it('Removed interface tespit edilir', () => {
    const before = parse('intf User { id: string }');
    const after = parse('');

    const res = diffTmcPrograms(before, after);
    expect(res.removed).toHaveLength(1);
    expect(res.removed[0]!.nodeKind).toBe('interface');
    expect(res.removed[0]!.summary).toBe('Removed interface User');
  });

  it('Modified interface property tespit edilir', () => {
    const before = parse('intf User { id: string }');
    const after = parse('intf User { id: string name: string }');

    const res = diffTmcPrograms(before, after);
    expect(res.modified).toHaveLength(1);
    expect(res.modified[0]!.nodeKind).toBe('interface');
    expect(res.modified[0]!.summary).toBe('Modified interface User');
  });

  it('Added type alias tespit edilir', () => {
    const before = parse('');
    const after = parse('type UserId = string');

    const res = diffTmcPrograms(before, after);
    expect(res.added).toHaveLength(1);
    expect(res.added[0]!.nodeKind).toBe('type');
    expect(res.added[0]!.summary).toBe('Added type UserId');
  });

  it('Removed type alias tespit edilir', () => {
    const before = parse('type UserId = string');
    const after = parse('');

    const res = diffTmcPrograms(before, after);
    expect(res.removed).toHaveLength(1);
    expect(res.removed[0]!.nodeKind).toBe('type');
    expect(res.removed[0]!.summary).toBe('Removed type UserId');
  });

  it('Modified type alias tespit edilir', () => {
    const before = parse('type UserId = string');
    const after = parse('type UserId = number');

    const res = diffTmcPrograms(before, after);
    expect(res.modified).toHaveLength(1);
    expect(res.modified[0]!.nodeKind).toBe('type');
    expect(res.modified[0]!.summary).toBe('Modified type UserId');
  });

  it('Unchanged node tespit edilir', () => {
    const before = parse('type UserId = string');
    const after = parse('type UserId = string');

    const res = diffTmcPrograms(before, after);
    expect(res.unchanged).toHaveLength(1);
    expect(res.unchanged[0]!.nodeKind).toBe('type');
    expect(res.unchanged[0]!.summary).toBe('Unchanged type UserId');
  });

  it('Diff output deterministik olur', () => {
    // 1. removed, 2. added, 3. modified, 4. unchanged
    const before = parse('fn sub(a:number):void { ret }\nfn add(a:number):void { ret }');
    const after = parse('fn mul(a:number):void { ret }\nfn add(a:number):void { ret a }');

    const res = diffTmcPrograms(before, after);
    // sub -> removed (1)
    // mul -> added (2)
    // add -> modified (3)
    expect(res.entries[0]!.kind).toBe('removed');
    expect(res.entries[0]!.name).toBe('sub');
    
    expect(res.entries[1]!.kind).toBe('added');
    expect(res.entries[1]!.name).toBe('mul');

    expect(res.entries[2]!.kind).toBe('modified');
    expect(res.entries[2]!.name).toBe('add');
  });

  it('Patch sonrası before/after semantic diff doğru üretilir', () => {
    const beforeCode = 'fn sum(a:number,b:number):number { ret a + b }';
    const patchCode = '[fn sum] { ret a + b + 10 }';

    const programAST = parse(beforeCode);
    const patchAST = parsePatch(patchCode);

    const patchedAST = applyPatch(programAST, patchAST);

    const diffResult = diffTmcPrograms(programAST, patchedAST);

    expect(diffResult.modified).toHaveLength(1);
    expect(diffResult.modified[0]!.name).toBe('sum');
    expect(diffResult.modified[0]!.summary).toBe('Modified function sum');
  });

  it('Duplicate node durumunda diagnostic üretir', () => {
    const before = {
      nodes: [
        { type: 'function', id: 'fn:sum', name: 'sum', parameters: [], returnType: 'void', body: '' },
        { type: 'function', id: 'fn:sum', name: 'sum', parameters: [], returnType: 'void', body: '' },
      ],
      diagnostics: [],
    };
    const after = {
      nodes: [],
      diagnostics: [],
    };

    const res = diffTmcPrograms(before as any, after as any);
    expect(res.diagnostics.some(d => d.code === 'DUPLICATE_NODE_ID')).toBe(true);
  });
});
