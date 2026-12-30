import { describe, it, expect } from 'vitest';
import { parseMacro } from '../macros/macroParser.js';
import { createMacroRegistry, getMacro, registerBuiltinMacros } from '../macros/index.js';
import { validate } from '../validator/index.js';
import { buildIr } from '../ir/index.js';
import { generate } from '../generator/index.js';

describe('TMC Macro System', () => {
  it('should parse crud-resource macro correctly', () => {
    const input = 'macro crud-resource User { fields: id:string name:string email:string }';
    const result = parseMacro(input);

    expect(result.diagnostics).toHaveLength(0);
    expect(result.macroInput).toBeDefined();
    expect(result.macroInput!.macroName).toBe('crud-resource');
    expect(result.macroInput!.targetName).toBe('User');
    expect(result.macroInput!.fields).toEqual([
      { name: 'id', fieldType: 'string' },
      { name: 'name', fieldType: 'string' },
      { name: 'email', fieldType: 'string' },
    ]);
  });

  it('should expand crud-resource macro and process it through compiler pipeline', async () => {
    const input = 'macro crud-resource User { fields: id:string name:string email:string }';
    const parsed = parseMacro(input);

    const registry = registerBuiltinMacros(createMacroRegistry());
    const macroDef = getMacro(registry, parsed.macroInput!.macroName);
    expect(macroDef).toBeDefined();

    const expansion = macroDef!.expand(parsed.macroInput!);
    expect(expansion.diagnostics).toHaveLength(0);
    expect(expansion.program).toBeDefined();

    const validation = validate(expansion.program!);
    expect(validation.valid).toBe(true);

    const ir = buildIr(expansion.program!);
    expect(ir.diagnostics).toHaveLength(0);

    const ts = await generate(ir);
    expect(ts).toContain('export interface User {');
    expect(ts).toContain('export function createUser(input: User): User {');
    expect(ts).toContain('export function getUser(id: string): User {');
  });

  it('should fail with empty macro input diagnostic', () => {
    const result = parseMacro('   ');
    expect(result.diagnostics.some(d => d.code === 'EMPTY_MACRO_INPUT')).toBe(true);
  });

  it('should fail with invalid syntax diagnostic', () => {
    const result = parseMacro('fn not-macro User { fields: id:string }');
    expect(result.diagnostics.some(d => d.code === 'INVALID_MACRO_SYNTAX')).toBe(true);
  });

  it('should fail with empty fields list diagnostic', () => {
    const result = parseMacro('macro crud-resource User { fields: }');
    expect(result.diagnostics.some(d => d.code === 'EMPTY_FIELDS')).toBe(true);
  });

  it('should fail with invalid field definition format', () => {
    const result = parseMacro('macro crud-resource User { fields: idstring }');
    expect(result.diagnostics.some(d => d.code === 'INVALID_FIELD_DEFINITION')).toBe(true);
  });

  it('should return controlled error diagnostic for unsupported macros', () => {
    const registry = registerBuiltinMacros(createMacroRegistry());
    const reactHook = getMacro(registry, 'react-hook')!;
    const result = reactHook.expand({ macroName: 'react-hook', targetName: 'User', fields: [] });

    expect(result.diagnostics.some(d => d.code === 'MACRO_NOT_IMPLEMENTED')).toBe(true);
  });
});
