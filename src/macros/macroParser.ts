import type { MacroParseResult, MacroField } from './macroTypes.js';
import type { Diagnostic } from '../core/diagnostics.js';

export function parseMacro(source: string): MacroParseResult {
  const diagnostics: Diagnostic[] = [];

  const trimmed = source.trim();
  if (trimmed.length === 0) {
    diagnostics.push({
      code: 'EMPTY_MACRO_INPUT',
      message: 'Macro input is empty',
      severity: 'error',
    });
    return { diagnostics };
  }

  const parts = trimmed.split(/\s+/);
  if (parts[0] !== 'macro') {
    diagnostics.push({
      code: 'INVALID_MACRO_SYNTAX',
      message: "Macro definition must start with 'macro' keyword",
      severity: 'error',
    });
    return { diagnostics };
  }

  const macroName = parts[1];
  if (!macroName) {
    diagnostics.push({
      code: 'MISSING_MACRO_NAME',
      message: 'Expected macro name',
      severity: 'error',
    });
    return { diagnostics };
  }

  const targetName = parts[2];
  if (!targetName || targetName === '{') {
    diagnostics.push({
      code: 'MISSING_TARGET_NAME',
      message: 'Expected target name',
      severity: 'error',
    });
    return { diagnostics };
  }

  const braceOpenIdx = trimmed.indexOf('{');
  const braceCloseIdx = trimmed.lastIndexOf('}');

  if (braceOpenIdx === -1 || braceCloseIdx === -1 || braceCloseIdx < braceOpenIdx) {
    diagnostics.push({
      code: 'EXPECTED_BRACES',
      message: "Expected '{ fields: ... }' body in macro",
      severity: 'error',
    });
    return { diagnostics };
  }

  const bodyContent = trimmed.slice(braceOpenIdx + 1, braceCloseIdx).trim();
  if (!bodyContent.startsWith('fields:')) {
    diagnostics.push({
      code: 'MISSING_FIELDS_KEYWORD',
      message: "Expected 'fields:' inside macro body",
      severity: 'error',
    });
    return { diagnostics };
  }

  const fieldsContent = bodyContent.slice('fields:'.length).trim();
  if (fieldsContent.length === 0) {
    diagnostics.push({
      code: 'EMPTY_FIELDS',
      message: 'Macro fields list cannot be empty',
      severity: 'error',
    });
    return { diagnostics };
  }

  const fields: MacroField[] = [];
  const rawFields = fieldsContent.split(/[\s,]+/);
  for (const rawField of rawFields) {
    if (!rawField) continue;
    const fieldParts = rawField.split(':');
    const fName = fieldParts[0]?.trim();
    const fType = fieldParts[1]?.trim();

    if (!fName || !fType) {
      diagnostics.push({
        code: 'INVALID_FIELD_DEFINITION',
        message: `Invalid field definition: '${rawField}', expected format: name:type`,
        severity: 'error',
      });
      return { diagnostics };
    }

    fields.push({ name: fName, fieldType: fType });
  }

  return {
    macroInput: {
      macroName,
      targetName,
      fields,
    },
    diagnostics,
  };
}
