import type { MacroRegistry, MacroDefinition } from './macroTypes.js';

export function createMacroRegistry(): MacroRegistry {
  return {
    macros: {},
  };
}

export function registerMacro(registry: MacroRegistry, definition: MacroDefinition): MacroRegistry {
  registry.macros[definition.name] = definition;
  return registry;
}

export function getMacro(registry: MacroRegistry, name: string): MacroDefinition | undefined {
  return registry.macros[name];
}
