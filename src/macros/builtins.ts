import type { MacroDefinition, MacroExpansionResult, MacroInput, MacroRegistry } from './macroTypes.js';
import type { TmcNode } from '../core/tmcTypes.js';
import { registerMacro } from './macroRegistry.js';

export const crudResourceMacro: MacroDefinition = {
  name: 'crud-resource',
  description: 'Generates CRUD operations for a resource',
  expand(input: MacroInput): MacroExpansionResult {
    const nodes: TmcNode[] = [];
    const target = input.targetName;

    nodes.push({
      type: 'interface',
      id: `intf:${target}`,
      name: target,
      properties: input.fields.map(f => ({
        name: f.name,
        propType: f.fieldType,
      })),
    });

    nodes.push({
      type: 'function',
      id: `fn:create${target}`,
      name: `create${target}`,
      parameters: [{ name: 'input', paramType: target }],
      returnType: target,
      body: 'ret input',
    });

    nodes.push({
      type: 'function',
      id: `fn:update${target}`,
      name: `update${target}`,
      parameters: [
        { name: 'id', paramType: 'string' },
        { name: 'input', paramType: target },
      ],
      returnType: target,
      body: 'ret input',
    });

    nodes.push({
      type: 'function',
      id: `fn:delete${target}`,
      name: `delete${target}`,
      parameters: [{ name: 'id', paramType: 'string' }],
      returnType: 'boolean',
      body: 'ret true',
    });

    nodes.push({
      type: 'function',
      id: `fn:get${target}`,
      name: `get${target}`,
      parameters: [{ name: 'id', paramType: 'string' }],
      returnType: target,
      body: 'ret undefined',
    });

    return {
      program: { nodes, diagnostics: [] },
      diagnostics: [],
    };
  },
};

const createPlaceholderMacro = (name: string): MacroDefinition => ({
  name,
  description: `Placeholder for ${name} macro`,
  expand(): MacroExpansionResult {
    return {
      diagnostics: [
        {
          code: 'MACRO_NOT_IMPLEMENTED',
          message: `Macro '${name}' is not implemented in MVP`,
          severity: 'error',
        },
      ],
    };
  },
});

export const reactHookMacro = createPlaceholderMacro('react-hook');
export const expressRouteMacro = createPlaceholderMacro('express-route');
export const zodSchemaMacro = createPlaceholderMacro('zod-schema');
export const vitestTestMacro = createPlaceholderMacro('vitest-test');

export function registerBuiltinMacros(registry: MacroRegistry): MacroRegistry {
  registerMacro(registry, crudResourceMacro);
  registerMacro(registry, reactHookMacro);
  registerMacro(registry, expressRouteMacro);
  registerMacro(registry, zodSchemaMacro);
  registerMacro(registry, vitestTestMacro);
  return registry;
}
