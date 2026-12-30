import type { Diagnostic } from '../core/diagnostics.js';
import type { TmcProgram } from '../core/tmcTypes.js';

export interface MacroField {
  name: string;
  fieldType: string;
}

export interface MacroInput {
  macroName: string;
  targetName: string;
  fields: MacroField[];
}

export interface MacroParseResult {
  macroInput?: MacroInput | undefined;
  diagnostics: Diagnostic[];
}

export interface MacroExpansionResult {
  program?: TmcProgram | undefined;
  diagnostics: Diagnostic[];
}

export interface MacroDefinition {
  name: string;
  description: string;
  expand(input: MacroInput): MacroExpansionResult;
}

export interface MacroRegistry {
  macros: Record<string, MacroDefinition>;
}
