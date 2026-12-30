import type { Diagnostic } from '../core/diagnostics.js';
import { stripBom } from '../utils/bom.js';

export interface GoToTmcOptions {
  filePath?: string | undefined;
  sourceText: string;
}

export interface GoToTmcDeclaration {
  kind: 'function' | 'interface' | 'class';
  name: string;
  tmc: string;
}

export interface GoToTmcResult {
  filePath?: string | undefined;
  declarations: GoToTmcDeclaration[];
  tmc: string;
  diagnostics: Diagnostic[];
}

function mapGoType(goType: string): string {
  const t = goType.trim();
  if (!t) return 'void';
  if (['int', 'int8', 'int16', 'int32', 'int64', 'uint', 'uint8', 'uint16', 'uint32', 'uint64', 'float32', 'float64', 'byte'].includes(t)) {
    return 'number';
  }
  if (t === 'string') return 'string';
  if (t === 'bool') return 'boolean';
  if (t === 'error') return 'Error | null';
  if (t === 'any' || t === 'interface{}') return 'any';
  if (t.startsWith('[]')) {
    return `${mapGoType(t.slice(2))}[]`;
  }
  if (t.startsWith('map[')) {
    const closeIdx = t.indexOf(']');
    if (closeIdx !== -1) {
      const k = mapGoType(t.slice(4, closeIdx));
      const v = mapGoType(t.slice(closeIdx + 1));
      return `Record<${k}, ${v}>`;
    }
  }
  if (t.startsWith('*')) {
    return mapGoType(t.slice(1));
  }
  return t;
}

function parseGoParams(paramsStr: string): string[] {
  const parts = paramsStr.split(',').map(p => p.trim()).filter(Boolean);
  const result: string[] = [];

  for (const part of parts) {
    const tokens = part.split(/\s+/);
    if (tokens.length >= 2) {
      const name = tokens[0]!;
      const type = tokens.slice(1).join(' ');
      result.push(`${name}: ${mapGoType(type)}`);
    } else if (tokens.length === 1) {
      result.push(`arg: ${mapGoType(tokens[0]!)}`);
    }
  }

  return result;
}

/** Go numeric conversion builtins that TMC has no representation for. */
const GO_NUMERIC_CONVERSIONS = [
  'float64', 'float32',
  'int', 'int8', 'int16', 'int32', 'int64',
  'uint', 'uint8', 'uint16', 'uint32', 'uint64', 'uintptr',
  'byte', 'rune',
];

/**
 * Strip Go's numeric conversion builtins from an expression.
 *
 * TMC carries types in declarations (`A1.2=a:number`), not in casts, and the DSL is
 * meant to be re-generated into another language. Passing them through produced
 * TypeScript that could not compile -- `return item.Price * float64(item.Quantity)`
 * failed with "Cannot find name 'float64'" -- because the builtin only exists in Go.
 * Go requires the explicit conversion for mixed-type arithmetic, so unwrapping it
 * keeps the intended value in the target language.
 */
export function stripGoConversions(expr: string): string {
  let out = expr;
  let previous: string;

  // Repeat so a nested conversion such as `int(float64(x))` fully unwraps.
  do {
    previous = out;
    for (const name of GO_NUMERIC_CONVERSIONS) {
      out = out.replace(new RegExp(`\\b${name}\\s*\\(([^()]*)\\)`, 'g'), '$1');
    }
  } while (out !== previous);

  return out;
}

function convertGoBody(bodyStr: string): string {
  let body = bodyStr.trim();
  if (body.startsWith('{') && body.endsWith('}')) {
    body = body.slice(1, -1).trim();
  }

  const lines = body.split('\n');
  const convertedLines: string[] = [];

  for (let rawLine of lines) {
    let trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('//')) continue;

    // Convert Go composite literal: TypeName{ ... } -> { ... }
    trimmed = trimmed.replace(/\b[A-Z][a-zA-Z0-9_]*\s*\{/g, '{');

    // Convert return
    if (trimmed.startsWith('return ') || trimmed === 'return') {
      const expr = stripGoConversions(trimmed.slice(6).trim().replace(/;$/, ''));
      if (!expr) {
        convertedLines.push('ret;');
      } else if (expr.endsWith('{')) {
        convertedLines.push(`ret ${expr}`);
      } else {
        convertedLines.push(`ret ${expr};`);
      }
      continue;
    }

    // Convert := (short variable declaration)
    const walrusMatch = trimmed.match(/^([a-zA-Z_$][\w$]*)\s*:=\s*(.+)$/);
    if (walrusMatch) {
      let val = stripGoConversions(walrusMatch[2]!.replace(/;$/, ''));
      convertedLines.push(`c:${walrusMatch[1]} = ${val};`);
      continue;
    }

    // Convert var x type = val
    const varMatch = trimmed.match(/^var\s+([a-zA-Z_$][\w$]*)(?:\s+([a-zA-Z0-9_*\[\]]+))?\s*=\s*(.+)$/);
    if (varMatch) {
      let val = stripGoConversions(varMatch[3]!.replace(/;$/, ''));
      convertedLines.push(`v:${varMatch[1]} = ${val};`);
      continue;
    }

    // Convert if / for
    if (trimmed.startsWith('if ') && trimmed.endsWith('{')) {
      const cond = stripGoConversions(trimmed.slice(3, -1).trim());
      convertedLines.push(`if ${cond} {`);
      continue;
    }
    if (trimmed.startsWith('for ') && trimmed.endsWith('{')) {
      convertedLines.push(`while true {`);
      continue;
    }

    let stmt = trimmed;
    if (!stmt.endsWith(';') && !stmt.endsWith('{') && !stmt.endsWith('}') && !stmt.endsWith(',')) {
      stmt += ';';
    }
    convertedLines.push(stmt);
  }

  return convertedLines.join('\n  ');
}

export function convertGoSourceToTmc(options: GoToTmcOptions): GoToTmcResult {
  const diagnostics: Diagnostic[] = [];
  const declarations: GoToTmcDeclaration[] = [];

  if (!options.sourceText || options.sourceText.trim().length === 0) {
    diagnostics.push({
      code: 'EMPTY_GO_SOURCE',
      message: 'Go source text is empty',
      severity: 'error',
    });
    return { filePath: options.filePath, declarations, tmc: '', diagnostics };
  }

  const src = stripBom(options.sourceText);
  let pos = 0;

  while (pos < src.length) {
    // Skip single-line comments
    if (src.slice(pos, pos + 2) === '//') {
      const nextNl = src.indexOf('\n', pos);
      pos = nextNl === -1 ? src.length : nextNl + 1;
      continue;
    }

    // Match type Struct / Interface
    const typeMatch = src.slice(pos).match(/^type\s+([a-zA-Z0-9_]+)\s+(struct|interface)\s*\{/);
    if (typeMatch) {
      const name = typeMatch[1]!;
      const kind = typeMatch[2]!;
      const braceStart = pos + typeMatch[0].length - 1;

      // Find matching closing brace
      let depth = 1;
      let endIdx = braceStart + 1;
      while (endIdx < src.length && depth > 0) {
        if (src[endIdx] === '{') depth++;
        else if (src[endIdx] === '}') depth--;
        endIdx++;
      }

      const structBody = src.slice(braceStart + 1, endIdx - 1);
      const fieldLines: string[] = [];

      for (const line of structBody.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('//')) continue;
        const parts = trimmed.split(/\s+/);
        if (parts.length >= 2) {
          const fieldName = parts[0]!;
          const fieldType = mapGoType(parts[1]!);
          fieldLines.push(`  ${fieldName}: ${fieldType};`);
        }
      }

      const tmc = `intf ${name} {\n${fieldLines.join('\n')}\n}`;
      declarations.push({
        kind: 'interface',
        name,
        tmc,
      });

      pos = endIdx;
      continue;
    }

    // Match func with optional receiver: func (r *Type) Name(...)
    const funcMatch = src.slice(pos).match(/^func\s+(?:\(([^)]+)\)\s+)?([a-zA-Z0-9_]+)\s*\(([^)]*)\)(?:\s*([a-zA-Z0-9_*\[\]\s,\(\)]+))?\s*\{/);
    if (funcMatch) {
      const receiverPart = funcMatch[1]?.trim();
      const name = funcMatch[2]!;
      const params = parseGoParams(funcMatch[3] || '');

      if (receiverPart) {
        const rTokens = receiverPart.split(/\s+/);
        if (rTokens.length >= 2) {
          const rName = rTokens[0]!;
          const rType = mapGoType(rTokens.slice(1).join(' '));
          params.unshift(`${rName}: ${rType}`);
        }
      }

      const rawRet = funcMatch[4]?.trim();
      const retType = rawRet ? mapGoType(rawRet) : 'void';

      const braceStart = pos + funcMatch[0].length - 1;
      let depth = 1;
      let endIdx = braceStart + 1;
      while (endIdx < src.length && depth > 0) {
        if (src[endIdx] === '{') depth++;
        else if (src[endIdx] === '}') depth--;
        endIdx++;
      }

      const bodyRaw = src.slice(braceStart + 1, endIdx - 1);
      const bodyConverted = convertGoBody(bodyRaw);

      const tmc = `fn ${name}(${params.join(', ')}): ${retType} {\n  ${bodyConverted}\n}`;
      declarations.push({
        kind: 'function',
        name,
        tmc,
      });

      pos = endIdx;
      continue;
    }

    pos++;
  }

  if (declarations.length === 0) {
    diagnostics.push({
      code: 'NO_SUPPORTED_DECLARATIONS',
      message: 'No supported Go declarations were found in the source file',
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
