import { describe, it, expect } from 'vitest';
import { parsePythonForIndex } from '../indexer/pythonParser.js';

describe('Python Parser', () => {
  it('parses classes and functions', () => {
    const source = `
def my_func():
    return 1

class MyClass:
    def __init__(self):
        self.val = 1
        
    def do_work(self):
        if self.val == 1:
            return 2
        return 0
`;
    
    const existing = new Map();
    const result = parsePythonForIndex(source, 'A', 'test.py', existing);
    
    expect(result.symbols.length).toBe(4);
    expect(result.symbols[0]!.alias).toBe('A.F1');
    expect(result.symbols[0]!.name).toBe('my_func');
    
    expect(result.symbols[1]!.alias).toBe('A.C1');
    expect(result.symbols[1]!.name).toBe('MyClass');
    
    expect(result.symbols[2]!.alias).toBe('A.C1.M1');
    expect(result.symbols[2]!.name).toBe('__init__');
    
    expect(result.symbols[3]!.alias).toBe('A.C1.M2');
    expect(result.symbols[3]!.name).toBe('do_work');
    
    const nodes = result.nodes;
    expect(nodes.some(n => n.alias === 'A.F1.R1')).toBe(true);
    expect(nodes.some(n => n.alias === 'A.C1.M1.V1')).toBe(true);
    expect(nodes.some(n => n.alias === 'A.C1.M2.IF1')).toBe(true);
    expect(nodes.some(n => n.alias === 'A.C1.M2.R1')).toBe(true);
    expect(nodes.some(n => n.alias === 'A.C1.M2.R2')).toBe(true);
  });
});
