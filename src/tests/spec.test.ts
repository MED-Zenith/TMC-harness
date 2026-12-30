import { describe, it, expect } from 'vitest';
import { OPCODES, getOpcodeDefByKeyword } from '../core/opcodes.js';
import { TMC_SPEC } from '../core/spec.js';

describe('TMC Spec and Opcodes', () => {
  it('should have standard opcodes defined', () => {
    expect(OPCODES['fn']).toEqual({
      id: 1,
      name: 'function',
      keyword: 'fn',
      description: 'Function declaration',
    });
    expect(OPCODES['intf']).toEqual({
      id: 2,
      name: 'interface',
      keyword: 'intf',
      description: 'Interface declaration',
    });
    expect(OPCODES['type']).toEqual({
      id: 3,
      name: 'typeAlias',
      keyword: 'type',
      description: 'Type alias declaration',
    });
  });

  it('should find opcodes by keyword', () => {
    expect(getOpcodeDefByKeyword('fn')).toBeDefined();
    expect(getOpcodeDefByKeyword('unknown')).toBeUndefined();
  });

  it('should define reserved keywords in language specification', () => {
    expect(TMC_SPEC.reservedKeywords).toContain('function');
    expect(TMC_SPEC.reservedKeywords).toContain('class');
    expect(TMC_SPEC.reservedKeywords).toContain('interface');
  });
});
