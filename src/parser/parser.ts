import type {
  TmcProgram,
  TmcNode,
  TmcFunctionNode,
  TmcInterfaceNode,
  TmcTypeAliasNode,
  TmcClassNode,
  TmcClassProperty,
  TmcClassMethod,
  TmcParameter,
  TmcInterfaceProperty,
} from '../core/tmcTypes.js';
import type { Diagnostic, SourceSpan } from '../core/diagnostics.js';
import { tokenize, type Token } from './tokenizer.js';

export function expandAtomicType(typeStr: string): string {
  // Atomic letters are single characters, so a naive replace also rewrites
  // them inside string-literal types such as `"n" | "s"`. Mask the literals
  // first, then restore them.
  const literals: string[] = [];
  const masked = typeStr.replace(/"[^"]*"|'[^']*'/g, m => {
    literals.push(m);
    return `\u0000${literals.length - 1}\u0000`;
  });

  const expanded = masked
    .replace(/\bn\[\]/g, 'number[]')
    .replace(/\bs\[\]/g, 'string[]')
    .replace(/\bb\[\]/g, 'boolean[]')
    .replace(/\ba\[\]/g, 'any[]')
    .replace(/\bv\[\]/g, 'void[]')
    .replace(/\bn\b/g, 'number')
    .replace(/\bs\b/g, 'string')
    .replace(/\bb\b/g, 'boolean')
    .replace(/\ba\b/g, 'any')
    .replace(/\bv\b/g, 'void');

  return expanded.replace(/\u0000(\d+)\u0000/g, (_, n) => literals[Number(n)] ?? '');
}

export function parse(source: string): TmcProgram {
  const nodes: TmcNode[] = [];
  const diagnostics: Diagnostic[] = [];

  const trimmed = source.trim();
  if (trimmed.length === 0) {
    diagnostics.push({
      code: 'EMPTY_INPUT',
      message: 'Source file is empty',
      severity: 'error',
    });
    return { nodes, diagnostics };
  }

  const { tokens, diagnostics: tokenDiagnostics } = tokenize(source);
  diagnostics.push(...tokenDiagnostics);

  let cursor = 0;

  function peek(steps = 0): Token | undefined {
    return tokens[cursor + steps];
  }

  function peekPrev(): Token | undefined {
    const t = tokens[cursor - 1];
    if (t && t.kind !== 'EOF') return t;
    return undefined;
  }

  function consume(): Token | undefined {
    const t = tokens[cursor];
    if (t && t.kind !== 'EOF') {
      cursor++;
    }
    return t;
  }

  function expectSymbol(sym: string, errorMsg: string): SourceSpan | undefined {
    const t = peek();
    if (t && t.kind === 'SYMBOL' && t.value === sym) {
      consume();
      return {
        start: { line: t.line, column: t.column, offset: t.offset },
        end: { line: t.line, column: t.column + 1, offset: t.offset + 1 },
      };
    }
    diagnostics.push({
      code: 'SYNTAX_ERROR',
      message: errorMsg,
      severity: 'error',
      span: t ? { start: { line: t.line, column: t.column, offset: t.offset }, end: { line: t.line, column: t.column + t.value.length, offset: t.offset + t.value.length } } : undefined,
    });
    return undefined;
  }

  function parseTypeParameters(): string[] | undefined {
    if (peek()?.kind === 'SYMBOL' && peek()?.value === '<') {
      consume(); // <
      const params: string[] = [];
      let current = '';
      let depth = 0;
      while (cursor < tokens.length) {
        const t = peek();
        if (!t || t.kind === 'EOF') break;
        if (depth === 0 && t.kind === 'SYMBOL' && t.value === '>') {
          if (current.trim()) params.push(current.trim());
          consume(); // >
          break;
        }
        if (depth === 0 && t.kind === 'SYMBOL' && t.value === ',') {
          if (current.trim()) params.push(current.trim());
          current = '';
          consume();
          continue;
        }
        if (t.kind === 'SYMBOL') {
          if (t.value === '<') depth++;
          else if (t.value === '>') depth = Math.max(0, depth - 1);
        }
        current += (current && (t.kind === 'IDENTIFIER' || t.kind === 'KEYWORD') ? ' ' : '') + t.value;
        consume();
      }
      return params.length > 0 ? params : undefined;
    }
    return undefined;
  }

  function parseType(inInterface = false): string {
    let typeStr = '';
    let angleDepth = 0;
    let parenDepth = 0;
    let braceDepth = 0;
    let bracketDepth = 0;

    while (cursor < tokens.length) {
      const t = peek();
      if (!t || t.kind === 'EOF') break;

      if (angleDepth === 0 && parenDepth === 0 && braceDepth === 0 && bracketDepth === 0) {
        if (t.kind === 'SYMBOL') {
          if (t.value === '=' && peek(1)?.value === '>') {
            // Arrow function type `=>`, do NOT break
          } else if ([',', ')', ';', '{', '}', '='].includes(t.value)) {
            break;
          }
        }
        if (typeStr.length > 0 && ['fn', 'intf', 'type', 'class', 'cls', 'afn', 'async', 'pub', 'priv', 'prot', 'stat'].includes(t.value)) {
          break;
        }
        if (inInterface && (t.kind === 'IDENTIFIER' || t.kind === 'KEYWORD') && typeStr.length > 0) {
          const nextTok = peek(1);
          if (nextTok && nextTok.kind === 'SYMBOL' && (nextTok.value === ':' || nextTok.value === '?')) {
            break;
          }
        }
      }

      if (t.kind === 'SYMBOL') {
        if (t.value === '<') angleDepth++;
        else if (t.value === '>') angleDepth = Math.max(0, angleDepth - 1);
        else if (t.value === '(') parenDepth++;
        else if (t.value === ')') parenDepth = Math.max(0, parenDepth - 1);
        else if (t.value === '{') braceDepth++;
        else if (t.value === '}') braceDepth = Math.max(0, braceDepth - 1);
        else if (t.value === '[') bracketDepth++;
        else if (t.value === ']') bracketDepth = Math.max(0, bracketDepth - 1);
      }

      if (t.kind === 'STRING') {
        typeStr += `"${t.value}"`;
      } else if (t.value === '|' || t.value === '&') {
        typeStr += ` ${t.value} `;
      } else if (t.value === ',') {
        typeStr += ', ';
      } else {
        const prev = peekPrev();
        if (prev && (prev.kind === 'IDENTIFIER' || prev.kind === 'KEYWORD') && (t.kind === 'IDENTIFIER' || t.kind === 'KEYWORD')) {
          typeStr += ' ';
        }
        typeStr += t.value;
      }
      consume();
    }

    const raw = typeStr.replace(/\s+/g, ' ').trim() || 'any';
    return expandAtomicType(raw);
  }

  const VALID_ROOT_KEYWORDS = new Set(['fn', 'afn', 'async', 'intf', 'type', 'class', 'cls']);

  while (cursor < tokens.length) {
    const tok = peek();
    if (!tok || tok.kind === 'EOF') {
      break;
    }

    if (tok.kind === 'KEYWORD' || tok.kind === 'IDENTIFIER') {
      const keyword = tok.value;
      if (keyword === 'fn') {
        const fnNode = parseFunction(false);
        if (fnNode) nodes.push(fnNode);
      } else if (keyword === 'afn') {
        const fnNode = parseFunction(true);
        if (fnNode) nodes.push(fnNode);
      } else if (keyword === 'async' && peek(1)?.value === 'fn') {
        consume(); // consume 'async'
        const fnNode = parseFunction(true);
        if (fnNode) nodes.push(fnNode);
      } else if (keyword === 'intf') {
        const intfNode = parseInterface();
        if (intfNode) nodes.push(intfNode);
      } else if (keyword === 'type') {
        const typeNode = parseTypeAlias();
        if (typeNode) nodes.push(typeNode);
      } else if (keyword === 'class' || keyword === 'cls') {
        const clsNode = parseClass();
        if (clsNode) nodes.push(clsNode);
      } else if (tok.kind === 'KEYWORD') {
        diagnostics.push({
          code: 'UNEXPECTED_KEYWORD',
          message: `Unexpected keyword: '${keyword}'`,
          severity: 'error',
          span: {
            start: { line: tok.line, column: tok.column, offset: tok.offset },
            end: { line: tok.line, column: tok.column + keyword.length, offset: tok.offset + keyword.length },
          },
        });
        consume();
      } else {
        diagnostics.push({
          code: 'UNRECOGNIZED_SYNTAX',
          message: `Expected 'fn', 'intf', 'type', or 'class', got '${tok.value}'`,
          severity: 'error',
          span: {
            start: { line: tok.line, column: tok.column, offset: tok.offset },
            end: { line: tok.line, column: tok.column + tok.value.length, offset: tok.offset + tok.value.length },
          },
        });
        consume();
      }
    } else {
      diagnostics.push({
        code: 'UNRECOGNIZED_SYNTAX',
        message: `Expected 'fn', 'intf', 'type', or 'class', got '${tok.value}'`,
        severity: 'error',
        span: {
          start: { line: tok.line, column: tok.column, offset: tok.offset },
          end: { line: tok.line, column: tok.column + tok.value.length, offset: tok.offset + tok.value.length },
        },
      });
      consume();
    }
  }

  function parseFunction(isAsync = false): TmcFunctionNode | undefined {
    const fnKeywordTok = consume(); // fn or afn
    if (!fnKeywordTok) return undefined;

    let isGenerator = false;
    if (peek()?.kind === 'SYMBOL' && peek()?.value === '*') {
      consume();
      isGenerator = true;
    }

    const nameTok = peek();
    if (!nameTok || (nameTok.kind !== 'IDENTIFIER' && nameTok.kind !== 'KEYWORD')) {
      diagnostics.push({
        code: 'EXPECTED_IDENTIFIER',
        message: 'Expected function name',
        severity: 'error',
        span: nameTok ? { start: { line: nameTok.line, column: nameTok.column, offset: nameTok.offset }, end: { line: nameTok.line, column: nameTok.column + nameTok.value.length, offset: nameTok.offset + nameTok.value.length } } : undefined,
      });
      return undefined;
    }
    const name = nameTok.value;
    consume();

    const typeParameters = parseTypeParameters();

    expectSymbol('(', "Expected '(' after function name");

    const parameters: TmcParameter[] = [];
    while (cursor < tokens.length) {
      const next = peek();
      if (!next || next.kind === 'EOF' || (next.kind === 'SYMBOL' && next.value === ')')) {
        break;
      }

      if (next.kind !== 'IDENTIFIER' && next.kind !== 'KEYWORD' && next.value !== '{') {
        diagnostics.push({
          code: 'EXPECTED_IDENTIFIER',
          message: 'Expected parameter name',
          severity: 'error',
          span: { start: { line: next.line, column: next.column, offset: next.offset }, end: { line: next.line, column: next.column + next.value.length, offset: next.offset + next.value.length } },
        });
        consume();
        continue;
      }

      let paramName = next.value;
      const paramStart = { line: next.line, column: next.column, offset: next.offset };
      consume();

      // Handle destructured parameter like { a, b }
      if (paramName === '{') {
        while (cursor < tokens.length) {
          const dt = peek();
          if (!dt || dt.kind === 'EOF') break;
          paramName += (paramName.endsWith('{') ? '' : ' ') + dt.value;
          consume();
          if (dt.kind === 'SYMBOL' && dt.value === '}') break;
        }
      }

      // Handle optional param marker: ?
      if (peek()?.kind === 'SYMBOL' && peek()?.value === '?') {
        consume();
        paramName += '?';
      }

      let paramType = 'any';
      if (peek()?.kind === 'SYMBOL' && peek()?.value === ':') {
        consume();
        paramType = parseType(false);
      }

      const lastTok = peekPrev();
      const paramEnd = lastTok
        ? { line: lastTok.line, column: lastTok.column + lastTok.value.length, offset: lastTok.offset + lastTok.value.length }
        : paramStart;

      parameters.push({
        name: paramName,
        paramType,
        span: { start: paramStart, end: paramEnd },
      });

      const commaOrParen = peek();
      if (commaOrParen && commaOrParen.kind === 'SYMBOL' && commaOrParen.value === ',') {
        consume();
      }
    }

    expectSymbol(')', "Expected ')' after parameters");

    let returnType = 'void';
    const maybeColon = peek();
    if (maybeColon && maybeColon.kind === 'SYMBOL' && maybeColon.value === ':') {
      consume();
      returnType = parseType(false);
    }

    const openBraceSpan = expectSymbol('{', "Expected '{' before function body");
    const bodyStartOffset = openBraceSpan ? openBraceSpan.end.offset : (peekPrev()?.offset ?? 0) + 1;

    let braceCount = 1;
    let bodyEndOffset = bodyStartOffset;
    while (cursor < tokens.length) {
      const t = peek();
      if (!t || t.kind === 'EOF') {
        break;
      }
      if (t.kind === 'SYMBOL' && t.value === '{') {
        braceCount++;
      }
      if (t.kind === 'SYMBOL' && t.value === '}') {
        braceCount--;
        if (braceCount === 0) {
          bodyEndOffset = t.offset;
          consume();
          break;
        }
      }
      consume();
    }

    if (braceCount > 0) {
      diagnostics.push({
        code: 'UNMATCHED_BRACE',
        message: "Expected '}' to close function body",
        severity: 'error',
      });
    }

    const body = source.slice(bodyStartOffset, bodyEndOffset).trim();

    const lastTok = peekPrev();
    const endSpan = lastTok
      ? { line: lastTok.line, column: lastTok.column + lastTok.value.length, offset: lastTok.offset + lastTok.value.length }
      : { line: fnKeywordTok.line, column: fnKeywordTok.column + 2, offset: fnKeywordTok.offset + 2 };

    const fnNode: TmcFunctionNode = {
      type: 'function',
      id: `fn:${name}`,
      name,
      parameters,
      returnType,
      body,
      span: {
        start: { line: fnKeywordTok.line, column: fnKeywordTok.column, offset: fnKeywordTok.offset },
        end: endSpan,
      },
    };
    if (isAsync) fnNode.isAsync = true;
    if (isGenerator) fnNode.isGenerator = true;
    if (typeParameters) fnNode.typeParameters = typeParameters;

    return fnNode;
  }

  function parseInterface(): TmcInterfaceNode | undefined {
    const intfKeywordTok = consume(); // intf
    if (!intfKeywordTok) return undefined;

    const nameTok = peek();
    if (!nameTok || nameTok.kind !== 'IDENTIFIER') {
      diagnostics.push({
        code: 'EXPECTED_IDENTIFIER',
        message: 'Expected interface name',
        severity: 'error',
        span: nameTok ? { start: { line: nameTok.line, column: nameTok.column, offset: nameTok.offset }, end: { line: nameTok.line, column: nameTok.column + nameTok.value.length, offset: nameTok.offset + nameTok.value.length } } : undefined,
      });
      return undefined;
    }
    const name = nameTok.value;
    consume();

    const typeParameters = parseTypeParameters();

    expectSymbol('{', "Expected '{' before interface body");

    const properties: TmcInterfaceProperty[] = [];
    while (cursor < tokens.length) {
      const next = peek();
      if (!next || next.kind === 'EOF' || (next.kind === 'SYMBOL' && next.value === '}')) {
        break;
      }

      if (next.kind !== 'IDENTIFIER' && next.kind !== 'KEYWORD') {
        diagnostics.push({
          code: 'EXPECTED_IDENTIFIER',
          message: 'Expected property name',
          severity: 'error',
          span: { start: { line: next.line, column: next.column, offset: next.offset }, end: { line: next.line, column: next.column + next.value.length, offset: next.offset + next.value.length } },
        });
        consume();
        continue;
      }
      let propName = next.value;
      const propStart = { line: next.line, column: next.column, offset: next.offset };
      consume();

      if (peek()?.kind === 'SYMBOL' && peek()?.value === '?') {
        consume();
        propName += '?';
      }

      expectSymbol(':', "Expected ':' after property name");

      const propType = parseType(true);
      const lastTok = peekPrev();
      const propEnd = lastTok
        ? { line: lastTok.line, column: lastTok.column + lastTok.value.length, offset: lastTok.offset + lastTok.value.length }
        : propStart;

      properties.push({
        name: propName,
        propType,
        span: { start: propStart, end: propEnd },
      });

      const commaOrSemicolon = peek();
      if (commaOrSemicolon && commaOrSemicolon.kind === 'SYMBOL' && (commaOrSemicolon.value === ',' || commaOrSemicolon.value === ';')) {
        consume();
      }
    }

    expectSymbol('}', "Expected '}' to close interface body");

    const lastTok = peekPrev();
    const endSpan = lastTok
      ? { line: lastTok.line, column: lastTok.column + lastTok.value.length, offset: lastTok.offset + lastTok.value.length }
      : { line: intfKeywordTok.line, column: intfKeywordTok.column + 4, offset: intfKeywordTok.offset + 4 };

    const intfNode: TmcInterfaceNode = {
      type: 'interface',
      id: `intf:${name}`,
      name,
      properties,
      span: {
        start: { line: intfKeywordTok.line, column: intfKeywordTok.column, offset: intfKeywordTok.offset },
        end: endSpan,
      },
    };
    if (typeParameters) intfNode.typeParameters = typeParameters;

    return intfNode;
  }

  function parseTypeAlias(): TmcTypeAliasNode | undefined {
    const typeKeywordTok = consume(); // type
    if (!typeKeywordTok) return undefined;

    const nameTok = peek();
    if (!nameTok || nameTok.kind !== 'IDENTIFIER') {
      diagnostics.push({
        code: 'EXPECTED_IDENTIFIER',
        message: 'Expected type alias name',
        severity: 'error',
        span: nameTok ? { start: { line: nameTok.line, column: nameTok.column, offset: nameTok.offset }, end: { line: nameTok.line, column: nameTok.column + nameTok.value.length, offset: nameTok.offset + nameTok.value.length } } : undefined,
      });
      return undefined;
    }
    const name = nameTok.value;
    consume();

    const typeParameters = parseTypeParameters();

    expectSymbol('=', "Expected '=' after type alias name");

    const targetType = parseType(false);

    if (peek()?.kind === 'SYMBOL' && peek()?.value === ';') {
      consume();
    }

    const lastTok = peekPrev();
    const typeNode: TmcTypeAliasNode = {
      type: 'typeAlias',
      id: `type:${name}`,
      name,
      targetType,
      span: {
        start: { line: typeKeywordTok.line, column: typeKeywordTok.column, offset: typeKeywordTok.offset },
        end: lastTok
          ? { line: lastTok.line, column: lastTok.column + lastTok.value.length, offset: lastTok.offset + lastTok.value.length }
          : { line: typeKeywordTok.line, column: typeKeywordTok.column, offset: typeKeywordTok.offset },
      },
    };
    if (typeParameters) typeNode.typeParameters = typeParameters;

    return typeNode;
  }

  function parseClass(): TmcClassNode | undefined {
    const clsKeywordTok = consume(); // class or cls
    if (!clsKeywordTok) return undefined;

    const nameTok = peek();
    if (!nameTok || (nameTok.kind !== 'IDENTIFIER' && nameTok.kind !== 'KEYWORD')) {
      diagnostics.push({
        code: 'EXPECTED_IDENTIFIER',
        message: 'Expected class name',
        severity: 'error',
      });
      return undefined;
    }
    const name = nameTok.value;
    consume();

    const typeParameters = parseTypeParameters();

    let extendsClass: string | undefined;
    if (peek()?.value === 'extends' || peek()?.value === 'ext') {
      consume();
      const baseTok = peek();
      if (baseTok) {
        extendsClass = baseTok.value;
        consume();
      }
    }

    const implementsList: string[] = [];
    if (peek()?.value === 'implements' || peek()?.value === 'impl') {
      consume();
      while (cursor < tokens.length) {
        const iTok = peek();
        if (!iTok || iTok.kind === 'EOF' || iTok.value === '{') break;
        if (iTok.value !== ',') {
          implementsList.push(iTok.value);
        }
        consume();
      }
    }

    expectSymbol('{', "Expected '{' before class body");

    const properties: TmcClassProperty[] = [];
    const methods: TmcClassMethod[] = [];

    while (cursor < tokens.length) {
      const t = peek();
      if (!t || t.kind === 'EOF' || (t.kind === 'SYMBOL' && t.value === '}')) break;

      let visibility: 'public' | 'private' | 'protected' | undefined;
      let isStatic = false;
      let isAsync = false;

      // Modifiers
      while (cursor < tokens.length) {
        const mod = peek();
        if (!mod) break;
        if (mod.value === 'pub' || mod.value === 'public') {
          visibility = 'public';
          consume();
        } else if (mod.value === 'priv' || mod.value === 'private') {
          visibility = 'private';
          consume();
        } else if (mod.value === 'prot' || mod.value === 'protected') {
          visibility = 'protected';
          consume();
        } else if (mod.value === 'stat' || mod.value === 'static') {
          isStatic = true;
          consume();
        } else if (mod.value === 'async' || mod.value === 'afn') {
          isAsync = true;
          consume();
        } else {
          break;
        }
      }

      const memberNameTok = peek();
      if (!memberNameTok || (memberNameTok.kind !== 'IDENTIFIER' && memberNameTok.kind !== 'KEYWORD')) {
        consume();
        continue;
      }
      const memberName = memberNameTok.value;
      consume();

      // Check if method or property
      const memberTypeParams = parseTypeParameters();
      if (peek()?.kind === 'SYMBOL' && peek()?.value === '(') {
        // Method
        consume(); // (
        const parameters: TmcParameter[] = [];
        while (cursor < tokens.length) {
          const pTok = peek();
          if (!pTok || pTok.kind === 'EOF' || pTok.value === ')') break;
          let pName = pTok.value;
          consume();
          if (peek()?.value === '?') {
            consume();
            pName += '?';
          }
          let pType = 'any';
          if (peek()?.value === ':') {
            consume();
            pType = parseType(false);
          }
          parameters.push({ name: pName, paramType: pType });
          if (peek()?.value === ',') consume();
        }
        expectSymbol(')', "Expected ')' after method parameters");

        let returnType = 'void';
        if (peek()?.value === ':') {
          consume();
          returnType = parseType(false);
        }

        const mOpenBraceSpan = expectSymbol('{', "Expected '{' before method body");
        const mStartOffset = mOpenBraceSpan ? mOpenBraceSpan.end.offset : (peekPrev()?.offset ?? 0) + 1;
        let mBraceCount = 1;
        let mEndOffset = mStartOffset;
        while (cursor < tokens.length) {
          const mb = peek();
          if (!mb || mb.kind === 'EOF') break;
          if (mb.kind === 'SYMBOL' && mb.value === '{') mBraceCount++;
          if (mb.kind === 'SYMBOL' && mb.value === '}') {
            mBraceCount--;
            if (mBraceCount === 0) {
              mEndOffset = mb.offset;
              consume();
              break;
            }
          }
          consume();
        }

        const mBody = source.slice(mStartOffset, mEndOffset).trim();

        const methodObj: TmcClassMethod = {
          name: memberName,
          parameters,
          returnType,
          body: mBody,
        };
        if (isAsync) methodObj.isAsync = true;
        if (isStatic) methodObj.isStatic = true;
        if (visibility) methodObj.visibility = visibility;
        if (memberTypeParams) methodObj.typeParameters = memberTypeParams;

        methods.push(methodObj);
      } else {
        // Property
        let propType = 'any';
        if (peek()?.value === ':') {
          consume();
          propType = parseType(false);
        }
        let initializer: string | undefined;
        if (peek()?.value === '=') {
          consume();
          let initVal = '';
          let parenDepth = 0;
          let bracketDepth = 0;
          let braceDepth = 0;
          while (cursor < tokens.length) {
            const it = peek();
            if (!it || it.kind === 'EOF') break;

            if (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
              if (it.value === ';' || it.value === '}') break;
              if (['pub', 'priv', 'prot', 'stat', 'async', 'afn', 'fn'].includes(it.value)) break;
              const prev = peekPrev();
              if (prev && it.line > prev.line) {
                const nextTok = peek(1);
                if (nextTok && (nextTok.value === ':' || nextTok.value === '(' || nextTok.value === '=')) {
                  break;
                }
              }
            }

            if (it.value === '(') parenDepth++;
            else if (it.value === ')') parenDepth = Math.max(0, parenDepth - 1);
            else if (it.value === '[') bracketDepth++;
            else if (it.value === ']') bracketDepth = Math.max(0, bracketDepth - 1);
            else if (it.value === '{') braceDepth++;
            else if (it.value === '}') braceDepth = Math.max(0, braceDepth - 1);

            // The tokenizer strips the quotes from STRING tokens, so a string
            // default has to be re-quoted here. Without this the initializer loses
            // its quotes and `name: string = "bob"` became `= bob`, which does not
            // compile in any target language. The type path does the same at
            // parser.ts:169.
            initVal += (initVal ? ' ' : '') + (it.kind === 'STRING' ? `"${it.value}"` : it.value);
            consume();
          }
          initializer = initVal.trim();
        }
        if (peek()?.value === ';') consume();

        const propObj: TmcClassProperty = {
          name: memberName,
          propType,
        };
        if (isStatic) propObj.isStatic = true;
        if (visibility) propObj.visibility = visibility;
        if (initializer) propObj.initializer = initializer;

        properties.push(propObj);
      }
    }

    expectSymbol('}', "Expected '}' to close class body");

    const lastTok = peekPrev();
    const classObj: TmcClassNode = {
      type: 'class',
      id: `class:${name}`,
      name,
      properties,
      methods,
      span: {
        start: { line: clsKeywordTok.line, column: clsKeywordTok.column, offset: clsKeywordTok.offset },
        end: lastTok
          ? { line: lastTok.line, column: lastTok.column + lastTok.value.length, offset: lastTok.offset + lastTok.value.length }
          : { line: clsKeywordTok.line, column: clsKeywordTok.column, offset: clsKeywordTok.offset },
      },
    };
    if (typeParameters) classObj.typeParameters = typeParameters;
    if (extendsClass) classObj.extends = extendsClass;
    if (implementsList.length > 0) classObj.implements = implementsList;

    return classObj;
  }

  return { nodes, diagnostics };
}