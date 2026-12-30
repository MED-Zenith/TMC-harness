import type { TmcPatchProgram, PatchNode, PatchTarget, TargetKind } from './patchTypes.js';
import type { Diagnostic } from '../core/diagnostics.js';
import { parse } from '../parser/parser.js';

export function parsePatch(source: string): TmcPatchProgram {
  const patches: PatchNode[] = [];
  const diagnostics: Diagnostic[] = [];

  const trimmed = source.trim();
  if (trimmed.length === 0) {
    diagnostics.push({
      code: 'EMPTY_PATCH',
      message: 'Patch source is empty',
      severity: 'error',
    });
    return { patches, diagnostics };
  }

  let offset = 0;
  const length = source.length;

  while (offset < length) {
    const char = source[offset]!;

    if (/\s/.test(char)) {
      offset++;
      continue;
    }

    if (char === '/' && source[offset + 1] === '/') {
      while (offset < length && source[offset] !== '\n') {
        offset++;
      }
      continue;
    }

    if (char === '[') {
      const startOffset = offset;

      // Check if this is an insert patch [+ ... ]
      if (source[offset + 1] === '+') {
        const closingBracketIdx = findMatchingBracket(source, offset);
        if (closingBracketIdx === -1) {
          diagnostics.push({
            code: 'UNMATCHED_BRACKET',
            message: "Expected ']' to close insert patch",
            severity: 'error',
            span: { start: { line: 1, column: offset + 1, offset }, end: { line: 1, column: length + 1, offset: length } },
          });
          break;
        }

        const insertContent = source.slice(offset + 2, closingBracketIdx).trim();
        offset = closingBracketIdx + 1;

        const insertProg = parse(insertContent);
        if (insertProg.diagnostics.some(d => d.severity === 'error')) {
          diagnostics.push(...insertProg.diagnostics);
        } else {
          for (const node of insertProg.nodes) {
            patches.push({
              type: 'insert',
              node,
              span: {
                start: { line: 1, column: startOffset + 1, offset: startOffset },
                end: { line: 1, column: offset + 1, offset },
              },
            });
          }
        }
        continue;
      }

      const closingBracketIdx = source.indexOf(']', offset);
      if (closingBracketIdx === -1) {
        diagnostics.push({
          code: 'UNMATCHED_BRACKET',
          message: "Expected ']' to close patch target",
          severity: 'error',
          span: { start: { line: 1, column: offset + 1, offset }, end: { line: 1, column: length + 1, offset: length } },
        });
        break;
      }

      const targetText = source.slice(offset + 1, closingBracketIdx).trim();
      const target = parseTarget(targetText, offset + 1, closingBracketIdx);
      offset = closingBracketIdx + 1;

      while (offset < length && /\s/.test(source[offset]!)) {
        offset++;
      }

      if (offset >= length || source[offset] !== '{') {
        diagnostics.push({
          code: 'EXPECTED_BRACE',
          message: "Expected '{' to start revise patch body",
          severity: 'error',
          span: { start: { line: 1, column: offset + 1, offset }, end: { line: 1, column: offset + 2, offset: offset + 1 } },
        });
        break;
      }

      let braceCount = 1;
      offset++;
      let bodyText = '';

      while (offset < length && braceCount > 0) {
        const nextChar = source[offset]!;
        if (nextChar === '{') braceCount++;
        else if (nextChar === '}') braceCount--;

        if (braceCount > 0) {
          bodyText += nextChar;
        }
        offset++;
      }

      if (braceCount > 0) {
        diagnostics.push({
          code: 'UNMATCHED_BRACE',
          message: "Expected '}' to close revise patch body",
          severity: 'error',
        });
        break;
      }

      if (target) {
        patches.push({
          type: 'revise',
          target,
          body: bodyText.trim(),
          span: {
            start: { line: 1, column: startOffset + 1, offset: startOffset },
            end: { line: 1, column: offset + 1, offset },
          },
        });
      }
    } else if (char === '(') {
      const startOffset = offset;
      const closingParenIdx = source.indexOf(')', offset);
      if (closingParenIdx === -1) {
        diagnostics.push({
          code: 'UNMATCHED_PAREN',
          message: "Expected ')' to close patch target",
          severity: 'error',
          span: { start: { line: 1, column: offset + 1, offset }, end: { line: 1, column: length + 1, offset: length } },
        });
        break;
      }

      const targetText = source.slice(offset + 1, closingParenIdx).trim();
      const target = parseTarget(targetText, offset + 1, closingParenIdx);
      offset = closingParenIdx + 1;

      if (target) {
        patches.push({
          type: 'delete',
          target,
          span: {
            start: { line: 1, column: startOffset + 1, offset: startOffset },
            end: { line: 1, column: offset + 1, offset },
          },
        });
      }
    } else {
      diagnostics.push({
        code: 'UNKNOWN_PATCH_SYNTAX',
        message: `Unexpected token '${char}' outside of patch brackets`,
        severity: 'error',
        span: { start: { line: 1, column: offset + 1, offset }, end: { line: 1, column: offset + 2, offset: offset + 1 } },
      });
      offset++;
    }
  }

  function findMatchingBracket(str: string, startIndex: number): number {
    let depth = 1;
    let inString = false;
    let stringChar = '';
    for (let i = startIndex + 1; i < str.length; i++) {
      const c = str[i];
      if (inString) {
        if (c === '\\') {
          i++;
          continue;
        }
        if (c === stringChar) {
          inString = false;
        }
        continue;
      }
      if (c === '"' || c === "'" || c === '`') {
        inString = true;
        stringChar = c;
        continue;
      }
      if (c === '[') depth++;
      else if (c === ']') {
        depth--;
        if (depth === 0) return i;
      }
    }
    return -1;
  }

  function parseTarget(text: string, startCol: number, endCol: number): PatchTarget | undefined {
    let separator = ' ';
    if (text.includes(':')) {
      separator = ':';
    }

    const parts = text.split(separator);
    const kindStr = parts[0]?.trim() || '';
    const nameStr = parts.slice(1).join(separator).trim() || '';

    if (!['fn', 'intf', 'type', 'class', 'cls'].includes(kindStr)) {
      diagnostics.push({
        code: 'INVALID_TARGET_KIND',
        message: `Unsupported patch target kind: '${kindStr}'`,
        severity: 'error',
        span: { start: { line: 1, column: startCol + 1, offset: startCol }, end: { line: 1, column: endCol + 1, offset: endCol } },
      });
      return undefined;
    }

    const kind = (kindStr === 'cls' ? 'class' : kindStr) as TargetKind;
    return {
      kind,
      name: nameStr,
      id: `${kind}:${nameStr}`,
      span: { start: { line: 1, column: startCol + 1, offset: startCol }, end: { line: 1, column: endCol + 1, offset: endCol } },
    };
  }

  return { patches, diagnostics };
}
