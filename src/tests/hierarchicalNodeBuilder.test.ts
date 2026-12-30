import { describe, it, expect } from 'vitest';
import { Project } from 'ts-morph';
import { extractHierarchicalNodes } from '../indexer/hierarchicalNodeBuilder.js';

describe('Hierarchical Node Builder (A.W1.I1 Taxonomy)', () => {
  it('correctly maps nested while -> if -> return hierarchy (A.F1.W1.I1.R1)', () => {
    const project = new Project({ useInMemoryFileSystem: true });
    const code = `
export function processQueue(items: string[]) {
  while (items.length > 0) {
    const item = items.pop();
    if (!item) {
      return null;
    }
  }
  return true;
}
`;
    const sourceFile = project.createSourceFile('queue.ts', code);
    const fn = sourceFile.getFunctionOrThrow('processQueue');

    const nodes = extractHierarchicalNodes({
      rootNode: fn,
      baseAlias: 'A.F1',
      sourceFile,
      normRel: 'queue.ts',
      scopeName: 'processQueue'
    });

    const aliases = nodes.map(n => n.alias);

    // 1. While loop under function
    expect(aliases).toContain('A.F1.W1');

    // 2. Variable inside while loop
    expect(aliases).toContain('A.F1.W1.V1');

    // 3. If statement inside while loop
    expect(aliases).toContain('A.F1.W1.I1');

    // 4. Return statement inside if inside while
    expect(aliases).toContain('A.F1.W1.I1.R1');

    // 5. Final return statement directly under function
    expect(aliases).toContain('A.F1.R1');
  });

  it('correctly maps try-catch-finally and switch-case', () => {
    const project = new Project({ useInMemoryFileSystem: true });
    const code = `
export function handle(status: string) {
  try {
    switch (status) {
      case 'active':
        return 1;
      default:
        return 0;
    }
  } catch (err) {
    console.error(err);
  }
}
`;
    const sourceFile = project.createSourceFile('handler.ts', code);
    const fn = sourceFile.getFunctionOrThrow('handle');

    const nodes = extractHierarchicalNodes({
      rootNode: fn,
      baseAlias: 'A.F1',
      sourceFile,
      normRel: 'handler.ts',
      scopeName: 'handle'
    });

    const aliases = nodes.map(n => n.alias);

    // Try block
    expect(aliases).toContain('A.F1.T1');

    // Switch block inside try
    expect(aliases).toContain('A.F1.T1.S1');

    // Case blocks inside switch
    expect(aliases).toContain('A.F1.T1.S1.K1');
    expect(aliases).toContain('A.F1.T1.S1.K2');

    // Catch block inside try
    expect(aliases).toContain('A.F1.T1.X1');
  });

  it('correctly maps arrow functions / lambdas as containers', () => {
    const project = new Project({ useInMemoryFileSystem: true });
    const code = `
export function compute(nums: number[]) {
  return nums.map(x => {
    if (x < 0) {
      return 0;
    }
    return x * 2;
  });
}
`;
    const sourceFile = project.createSourceFile('compute.ts', code);
    const fn = sourceFile.getFunctionOrThrow('compute');

    const nodes = extractHierarchicalNodes({
      rootNode: fn,
      baseAlias: 'A.F1',
      sourceFile,
      normRel: 'compute.ts',
      scopeName: 'compute'
    });

    const aliases = nodes.map(n => n.alias);

    // Lambda inside map
    expect(aliases).toContain('A.F1.A1');

    // If inside lambda
    expect(aliases).toContain('A.F1.A1.I1');

    // Return inside if inside lambda
    expect(aliases).toContain('A.F1.A1.I1.R1');

    // Return inside lambda
    expect(aliases).toContain('A.F1.A1.R1');
  });

  it('correctly maps top-level while and if in a script (A.W1.I1)', () => {
    const project = new Project({ useInMemoryFileSystem: true });
    const code = `
let running = true;
while (running) {
  if (checkStop()) {
    running = false;
  }
}
`;
    const sourceFile = project.createSourceFile('script.ts', code);

    const nodes = extractHierarchicalNodes({
      rootNode: sourceFile,
      baseAlias: 'A',
      sourceFile,
      normRel: 'script.ts',
      scopeName: 'global'
    });

    const aliases = nodes.map(n => n.alias);

    // Top-level variable
    expect(aliases).toContain('A.V1');

    // Top-level while loop
    expect(aliases).toContain('A.W1');

    // If inside top-level while loop
    expect(aliases).toContain('A.W1.I1');
  });

  it('correctly maps parameters (P), else blocks (E), finally (Z), jumps (J), and assignments (O)', () => {
    const project = new Project({ useInMemoryFileSystem: true });
    const code = `
export function controlFlow(limit: number, retries: number) {
  let counter = 0;
  try {
    while (counter < limit) {
      counter += 1;
      if (counter === 10) {
        continue;
      } else if (counter === 20) {
        break;
      } else {
        throw new Error('boom');
      }
    }
  } finally {
    counter = 0;
  }
}
`;
    const sourceFile = project.createSourceFile('control.ts', code);
    const fn = sourceFile.getFunctionOrThrow('controlFlow');

    const nodes = extractHierarchicalNodes({
      rootNode: fn,
      baseAlias: 'A.F1',
      sourceFile,
      normRel: 'control.ts',
      scopeName: 'controlFlow'
    });

    const aliases = nodes.map(n => n.alias);

    // Function parameters
    expect(aliases).toContain('A.F1.P1');
    expect(aliases).toContain('A.F1.P2');

    // Try and Finally
    expect(aliases).toContain('A.F1.T1');
    expect(aliases).toContain('A.F1.T1.Z1');

    // While inside try
    expect(aliases).toContain('A.F1.T1.W1');

    // Assignment inside while
    expect(aliases).toContain('A.F1.T1.W1.O1');

    // If inside while
    expect(aliases).toContain('A.F1.T1.W1.I1');

    // Continue jump inside if
    expect(aliases).toContain('A.F1.T1.W1.I1.J1');
  });
});

