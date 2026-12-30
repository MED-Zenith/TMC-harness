import type { Diagnostic } from '../core/diagnostics.js';
import { stripBom } from '../utils/bom.js';

export interface PythonToTmcOptions {
  filePath?: string | undefined;
  sourceText: string;
}

export interface PythonToTmcDeclaration {
  kind: 'function' | 'class';
  name: string;
  tmc: string;
}

export interface PythonToTmcResult {
  filePath?: string | undefined;
  declarations: PythonToTmcDeclaration[];
  tmc: string;
  diagnostics: Diagnostic[];
}

/**
 * Converts Python types to TypeScript/TMC equivalent types
 */
function mapPythonType(pyType: string): string {
  const t = pyType.trim();
  if (!t) return 'any';
  if (t === 'int' || t === 'float') return 'number';
  if (t === 'str') return 'string';
  if (t === 'bool') return 'boolean';
  if (t === 'None') return 'void';
  if (t.startsWith('List[') && t.endsWith(']')) {
    return `${mapPythonType(t.slice(5, -1))}[]`;
  }
  if (t.startsWith('Dict[') && t.endsWith(']')) {
    const parts = t.slice(5, -1).split(',');
    const k = mapPythonType(parts[0] || 'string');
    const v = mapPythonType(parts.slice(1).join(',') || 'any');
    return `Record<${k}, ${v}>`;
  }
  if (t.startsWith('Optional[') && t.endsWith(']')) {
    return `${mapPythonType(t.slice(9, -1))} | null`;
  }
  return t;
}

/**
 * Converts Python parameter list to TMC parameter list
 */
function parsePythonParams(paramsStr: string, isMethod = false): string[] {
  const parts = paramsStr.split(',').map(p => p.trim()).filter(Boolean);
  const result: string[] = [];

  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    if (isMethod && i === 0 && (p === 'self' || p === 'cls')) {
      continue; // Skip self/cls in method signatures
    }

    if (p.includes(':')) {
      const [namePart, typePart] = p.split(':');
      const name = namePart!.trim();
      let type = typePart!.trim();
      if (type.includes('=')) {
        type = type.split('=')[0]!.trim();
      }
      result.push(`${name}: ${mapPythonType(type)}`);
    } else if (p.includes('=')) {
      const name = p.split('=')[0]!.trim();
      result.push(`${name}: any`);
    } else {
      result.push(`${p}: any`);
    }
  }

  return result;
}

/**
 * Converts Python statements inside a body into TMC shorthand syntax
 */
function convertPythonBody(lines: string[], baseIndent: number): string {
  const converted: string[] = [];
  const indentStack: number[] = [];

  for (let rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (trimmed === 'pass') continue;

    const currentIndent = rawLine.search(/\S|$/);

    // Pop any indents that are strictly greater than or equal to currentIndent when not an else/elif
    while (indentStack.length > 0 && currentIndent <= indentStack[indentStack.length - 1]!) {
      if (trimmed.startsWith('elif ') || trimmed === 'else:') {
        // Let elif/else handle its closing brace
        break;
      }
      indentStack.pop();
      converted.push('}');
    }

    // Convert returns
    if (trimmed.startsWith('return ') || trimmed === 'return') {
      const expr = trimmed.slice(6).trim();
      converted.push(`ret ${expr ? convertPythonExpressions(expr) : ''};`);
      continue;
    }

    // Convert if / elif / else
    if (trimmed.startsWith('if ') && trimmed.endsWith(':')) {
      const cond = trimmed.slice(3, -1).trim();
      converted.push(`if ${convertPythonExpressions(cond)} {`);
      indentStack.push(currentIndent);
      continue;
    }
    if (trimmed.startsWith('elif ') && trimmed.endsWith(':')) {
      const cond = trimmed.slice(5, -1).trim();
      converted.push(`elif ${convertPythonExpressions(cond)} {`);
      continue;
    }
    if (trimmed === 'else:') {
      converted.push('} else {');
      continue;
    }

    // Convert while
    if (trimmed.startsWith('while ') && trimmed.endsWith(':')) {
      const cond = trimmed.slice(6, -1).trim();
      converted.push(`while ${convertPythonExpressions(cond)} {`);
      indentStack.push(currentIndent);
      continue;
    }

    // Convert for in
    const forMatch = trimmed.match(/^for\s+([a-zA-Z_$][\w$]*)\s+in\s+([^:]+):$/);
    if (forMatch) {
      converted.push(`for (c:${forMatch[1]} of ${convertPythonExpressions(forMatch[2]!)}) {`);
      indentStack.push(currentIndent);
      continue;
    }

    // Convert variable assignment: x = val
    const assignMatch = trimmed.match(/^([a-zA-Z_$][\w$]*)\s*=\s*(.+)$/);
    if (assignMatch && !trimmed.startsWith('self.')) {
      converted.push(`c:${assignMatch[1]} = ${convertPythonExpressions(assignMatch[2]!)};`);
      continue;
    }

    // Default statement
    let stmt = convertPythonExpressions(trimmed);
    if (!stmt.endsWith(';') && !stmt.endsWith('{') && !stmt.endsWith('}')) {
      stmt += ';';
    }
    converted.push(stmt);
  }

  // Close any remaining open blocks
  while (indentStack.length > 0) {
    indentStack.pop();
    converted.push('}');
  }

  return converted.join('\n    ');
}

/**
 * Replaces Python specific syntax with JS/TS syntax in expressions
 */
function convertPythonExpressions(expr: string): string {
  return expr
    .replace(/\bTrue\b/g, 'true')
    .replace(/\bFalse\b/g, 'false')
    .replace(/\bNone\b/g, 'null')
    .replace(/\band\b/g, '&&')
    .replace(/\bor\b/g, '||')
    .replace(/\bnot\s+/g, '!')
    .replace(/\bself\./g, 'this.');
}

export function convertPythonSourceToTmc(options: PythonToTmcOptions): PythonToTmcResult {
  const diagnostics: Diagnostic[] = [];
  const declarations: PythonToTmcDeclaration[] = [];

  if (!options.sourceText || options.sourceText.trim().length === 0) {
    diagnostics.push({
      code: 'EMPTY_PYTHON_SOURCE',
      message: 'Python source text is empty',
      severity: 'error',
    });
    return { filePath: options.filePath, declarations, tmc: '', diagnostics };
  }

  const lines = stripBom(options.sourceText).split('\n');
  let i = 0;

  while (i < lines.length) {
    const rawLine = lines[i]!;
    const trimmed = rawLine.trim();

    if (!trimmed || trimmed.startsWith('#')) {
      i++;
      continue;
    }

    const indent = rawLine.search(/\S|$/);

    // Top-level function
    if (indent === 0 && (trimmed.startsWith('def ') || trimmed.startsWith('async def '))) {
      const isAsync = trimmed.startsWith('async def ');
      const header = isAsync ? trimmed.slice(10) : trimmed.slice(4);
      const colonIdx = header.lastIndexOf(':');
      if (colonIdx === -1) {
        i++;
        continue;
      }

      const sigPart = header.slice(0, colonIdx).trim();
      const fnNameMatch = sigPart.match(/^([a-zA-Z_$][\w$]*)\s*\(([\s\S]*?)\)(?:\s*->\s*(.+))?$/);
      if (!fnNameMatch) {
        i++;
        continue;
      }

      const fnName = fnNameMatch[1]!;
      const params = parsePythonParams(fnNameMatch[2] || '');
      const retType = fnNameMatch[3] ? mapPythonType(fnNameMatch[3]) : 'any';

      // Collect body lines
      i++;
      const bodyLines: string[] = [];
      while (i < lines.length) {
        const nextRaw = lines[i]!;
        if (!nextRaw.trim() || nextRaw.trim().startsWith('#')) {
          bodyLines.push(nextRaw);
          i++;
          continue;
        }
        const nextIndent = nextRaw.search(/\S|$/);
        if (nextIndent <= 0) break;
        bodyLines.push(nextRaw);
        i++;
      }

      const bodyText = convertPythonBody(bodyLines, 4);
      const asyncStr = isAsync ? 'afn' : 'fn';
      const tmc = `${asyncStr} ${fnName}(${params.join(', ')}): ${retType} {\n  ${bodyText}\n}`;

      declarations.push({
        kind: 'function',
        name: fnName,
        tmc,
      });
      continue;
    }

    // Top-level class
    if (indent === 0 && trimmed.startsWith('class ')) {
      const clsHeader = trimmed.slice(6, trimmed.endsWith(':') ? -1 : undefined).trim();
      const clsMatch = clsHeader.match(/^([a-zA-Z_$][\w$]*)(?:\(([^)]+)\))?$/);
      if (!clsMatch) {
        i++;
        continue;
      }

      const clsName = clsMatch[1]!;
      const baseClass = clsMatch[2]?.trim();
      const extStr = baseClass ? ` extends ${baseClass}` : '';

      i++;
      const memberDeclarations: string[] = [];

      while (i < lines.length) {
        const nextRaw = lines[i]!;
        if (!nextRaw.trim() || nextRaw.trim().startsWith('#')) {
          i++;
          continue;
        }
        const nextIndent = nextRaw.search(/\S|$/);
        if (nextIndent <= 0) break;

        const nextTrimmed = nextRaw.trim();
        let isStatic = false;

        if (nextTrimmed === '@staticmethod') {
          isStatic = true;
          i++;
          if (i >= lines.length) break;
        }

        const methodLine = lines[i]!.trim();
        if (methodLine.startsWith('def ') || methodLine.startsWith('async def ')) {
          const isAsync = methodLine.startsWith('async def ');
          const mHeader = isAsync ? methodLine.slice(10) : methodLine.slice(4);
          const colon = mHeader.lastIndexOf(':');
          const sig = colon !== -1 ? mHeader.slice(0, colon).trim() : mHeader;

          const mMatch = sig.match(/^([a-zA-Z_$][\w$]*)\s*\(([\s\S]*?)\)(?:\s*->\s*(.+))?$/);
          if (mMatch) {
            const mName = mMatch[1] === '__init__' ? 'constructor' : mMatch[1]!;
            const mParams = parsePythonParams(mMatch[2] || '', true);
            const mRet = mMatch[3] ? mapPythonType(mMatch[3]) : 'void';

            i++;
            const mBodyLines: string[] = [];
            while (i < lines.length) {
              const bRaw = lines[i]!;
              if (!bRaw.trim() || bRaw.trim().startsWith('#')) {
                mBodyLines.push(bRaw);
                i++;
                continue;
              }
              const bIndent = bRaw.search(/\S|$/);
              if (bIndent <= nextIndent) break;
              mBodyLines.push(bRaw);
              i++;
            }

            const mBody = convertPythonBody(mBodyLines, nextIndent + 4);
            const statStr = isStatic ? 'stat ' : '';
            const asyncStr = isAsync ? 'async ' : '';
            memberDeclarations.push(`  pub ${statStr}${asyncStr}${mName}(${mParams.join(', ')}): ${mRet} {\n    ${mBody}\n  }`);
            continue;
          }
        }

        i++;
      }

      const tmc = `class ${clsName}${extStr} {\n${memberDeclarations.join('\n\n')}\n}`;
      declarations.push({
        kind: 'class',
        name: clsName,
        tmc,
      });
      continue;
    }

    i++;
  }

  if (declarations.length === 0) {
    diagnostics.push({
      code: 'NO_SUPPORTED_DECLARATIONS',
      message: 'No supported Python declarations were found in the source file',
      severity: 'error',
    });
  }

  const tmcOutput = declarations.map(d => d.tmc).join('\n\n');

  return {
    filePath: options.filePath,
    declarations,
    tmc: tmcOutput,
    diagnostics,
  };
}
