import type { TmcProgram } from '../core/tmcTypes.js';
import type { Diagnostic } from '../core/diagnostics.js';
import { validateProgram } from './rules.js';

export interface ValidationResult {
  valid: boolean;
  diagnostics: Diagnostic[];
}

export function validate(ast: TmcProgram): ValidationResult {
  const diagnostics = validateProgram(ast);
  const valid = !diagnostics.some(d => d.severity === 'error');
  return { valid, diagnostics };
}
