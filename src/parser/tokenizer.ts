import type { Diagnostic } from '../core/diagnostics.js';

export type TokenKind =
  | 'KEYWORD'     // fn, intf, type, ret, class, etc.
  | 'IDENTIFIER'  // name, sum, a, b, number
  | 'SYMBOL'      // (, ), :, {, }, =, etc.
  | 'STRING'      // "Hello "
  | 'EOF';

export interface Token {
  kind: TokenKind;
  value: string;
  line: number;
  column: number;
  offset: number;
}

const SYMBOL_CHARS = new Set([
  '(', ')', ':', '{', '}', '=', ',', '+', '-', '|', '&', ';', '<', '>', '[', ']', '?', '*', '.', '!', '@',
  '/', '%', '^', '~', '$', '`',
]);

const KEYWORDS = new Set([
  'fn', 'intf', 'type', 'ret', 'class', 'cls', 'async', 'afn',
  'pub', 'priv', 'prot', 'stat', 'extends', 'implements', 'ext', 'impl',
]);

export function tokenize(source: string): { tokens: Token[]; diagnostics: Diagnostic[] } {
  const tokens: Token[] = [];
  const diagnostics: Diagnostic[] = [];
  let offset = 0;
  let line = 1;
  let column = 1;

  const length = source.length;

  while (offset < length) {
    const char = source[offset]!;

    // Whitespace
    if (/\s/.test(char)) {
      if (char === '\n') {
        line++;
        column = 1;
      } else {
        column++;
      }
      offset++;
      continue;
    }

    // Line comments
    if (char === '/' && offset + 1 < length && source[offset + 1] === '/') {
      while (offset < length && source[offset] !== '\n') {
        offset++;
      }
      continue;
    }

    // Block comments
    if (char === '/' && offset + 1 < length && source[offset + 1] === '*') {
      offset += 2;
      column += 2;
      while (offset < length && !(source[offset] === '*' && offset + 1 < length && source[offset + 1] === '/')) {
        if (source[offset] === '\n') {
          line++;
          column = 1;
        } else {
          column++;
        }
        offset++;
      }
      if (offset < length) {
        offset += 2;
        column += 2;
      }
      continue;
    }

    // Strings (double quote, single quote, template backtick)
    if (char === '"' || char === "'" || char === '`') {
      const quote = char;
      const startCol = column;
      const startOffset = offset;
      let val = '';
      offset++; // skip quote
      column++;
      while (offset < length && source[offset] !== quote) {
        const cur = source[offset];
        const nxt = offset + 1 < length ? source[offset + 1] : undefined;
        if (cur === '\\' && nxt !== undefined) {
          val += cur + nxt;
          offset += 2;
          column += 2;
          continue;
        }
        if (cur === '\n') {
          line++;
          column = 1;
        } else {
          column++;
        }
        val += cur ?? '';
        offset++;
      }
      if (offset >= length) {
        diagnostics.push({
          code: 'UNTERMINATED_STRING',
          message: 'Unterminated string literal',
          severity: 'error',
          span: {
            start: { line, column: startCol, offset: startOffset },
            end: { line, column, offset },
          },
        });
      } else {
        offset++; // skip end quote
        column++;
      }
      tokens.push({
        kind: 'STRING',
        value: val,
        line,
        column: startCol,
        offset: startOffset,
      });
      continue;
    }

    // Symbols
    if (SYMBOL_CHARS.has(char)) {
      tokens.push({
        kind: 'SYMBOL',
        value: char,
        line,
        column,
        offset,
      });
      offset++;
      column++;
      continue;
    }

    // Keywords and Identifiers
    const identMatch = source.slice(offset).match(/^[a-zA-Z_]\w*/);
    if (identMatch) {
      const value = identMatch[0];
      const kind = KEYWORDS.has(value) ? 'KEYWORD' : 'IDENTIFIER';
      tokens.push({
        kind,
        value,
        line,
        column,
        offset,
      });
      offset += value.length;
      column += value.length;
      continue;
    }

    // Numbers
    const numMatch = source.slice(offset).match(/^[0-9]+/);
    if (numMatch) {
      const value = numMatch[0];
      tokens.push({
        kind: 'IDENTIFIER',
        value,
        line,
        column,
        offset,
      });
      offset += value.length;
      column += value.length;
      continue;
    }

    // Unknown character
    diagnostics.push({
      code: 'UNKNOWN_CHARACTER',
      message: `Unknown character: '${char}'`,
      severity: 'error',
      span: {
        start: { line, column, offset },
        end: { line, column: column + 1, offset: offset + 1 },
      },
    });
    offset++;
    column++;
  }

  tokens.push({
    kind: 'EOF',
    value: '',
    line,
    column,
    offset,
  });

  return { tokens, diagnostics };
}