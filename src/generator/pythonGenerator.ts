import type { IrBuildResult } from '../ir/irBuilder.js';
import type { IrFunctionBodyItem } from '../ir/irTypes.js';
import { convertForHeader, convertTernary, findTopLevel, skipStringLiteral, unwrapParens } from './pyControlFlow.js';

export function mapTypeToPython(typeStr: string): string {
  const t = typeStr.trim();
  if (t === 'number' || t === 'n') return 'float';
  if (t === 'string' || t === 's') return 'str';
  if (t === 'boolean' || t === 'b') return 'bool';
  if (t === 'any' || t === 'a') return 'Any';
  if (t === 'void' || t === 'v') return 'None';
  if (t.endsWith('[]')) {
    const inner = t.slice(0, -2);
    return `list[${mapTypeToPython(inner)}]`;
  }
  return t;
}

export function generatePython(ir: IrBuildResult): string {
  if (ir.diagnostics.some(d => d.severity === 'error')) {
    throw new Error('Cannot generate Python code from IR with errors');
  }

  const chunks: string[] = [];

  // `TypedDict` (interface nodes) and `Any` (mapped from `any`) are not
  // builtins, so the module has to import them or it fails at import time.
  let needsTyping = false;
  for (const node of ir.program.nodes) {
    if (node.type === 'interface') {
      needsTyping = true;
      break;
    }
    if (node.type === 'class') {
      if (node.properties.some(p => mapTypeToPython(p.propType) === 'Any')) {
        needsTyping = true;
        break;
      }
      if (node.methods.some(m => m.returnType === 'any')) {
        needsTyping = true;
        break;
      }
    }
  }
  if (needsTyping) {
    chunks.push('from typing import Any, TypedDict');
  }

  for (const node of ir.program.nodes) {
    if (node.type === 'interface') {
      const props = node.properties.map(p => {
        const pyType = mapTypeToPython(p.propType);
        return `    ${p.name}: ${pyType}`;
      }).join('\n');
      chunks.push(`class ${node.name}(TypedDict):\n${props || '    pass'}`);
    } else if (node.type === 'function') {
      const params = node.parameters.map(p => p.name).join(', ');
      const body = node.bodyItems
        ? renderPythonBodyItems(node.bodyItems)
        : renderPythonBody(node.body, 1);
      chunks.push(`def ${node.name}(${params}):\n${body}`);
    } else if (node.type === 'class') {
      const baseClass = node.extends ? `(${node.extends})` : '';
      const lines: string[] = [];
      for (const p of node.properties) {
        const pyType = mapTypeToPython(p.propType);
        // A Python class body cannot hold bare annotated declarations: without a
        // method or `pass` the class fails to import with IndentationError.
        // Fields become __init__ assignments, which is what they mean in Python.
        const init = p.initializer ? translateToPython(p.initializer) : 'None';
        lines.push(`__FIELD__${p.name}|${pyType}|${init}`);
      }
      for (const m of node.methods) {
        const selfParam = m.isStatic ? [] : ['self'];
        const mParams = [...selfParam, ...m.parameters.map(p => p.name)].join(', ');
        const deco = m.isStatic ? '    @staticmethod\n' : '';
        const asyncStr = m.isAsync ? 'async ' : '';
        const mName = m.name === 'constructor' ? '__init__' : m.name;
        // A bare assignment to a declared field is a field write in the source
        // language (`c:n = x`); in Python it has to become `self.n = x`, or it
        // silently creates a local that disappears when the method returns.
        let mBody = renderPythonBody(m.body, 2);
        const fieldNames = new Set(node.properties.map(p => p.name));
        mBody = mBody
          .split('\n')
          .map(line => {
            // Capture the right-hand side: a rewrite that drops it produces
            // `self.n = ` and a SyntaxError.
            const m = line.match(/^(\s+)([A-Za-z_]\w*)(\s*)=(\s*)(?!=)(.*)$/);
            if (!m) return line;
            const [, indent, name, sp1, sp2, rhs] = m;
            if (!fieldNames.has(name!)) return line;
            return `${indent}self.${name}${sp1}=${sp2}${rhs}`;
          })
          .join('\n');
        lines.push(`${deco}    ${asyncStr}def ${mName}(${mParams}):\n${mBody}`);
      }

      // Fields become __init__ assignments, and only when the class has no
      // constructor already claiming them.
      const fields = lines
        .filter(l => l.startsWith('__FIELD__'))
        .map(l => l.slice('__FIELD__'.length).split('|'));
      const hasCtor = node.methods.some(m => m.name === 'constructor');
      const kept = lines.filter(l => !l.startsWith('__FIELD__'));

      if (fields.length > 0) {
        // Annotations and assignments both live inside __init__, so both sit at
        // 8 spaces. A method body at 8 spaces is a sibling of the def, not a
        // child of the class.
        const ann = fields.map(([n, t]) => `        ${n}: ${t}`);
        const assigns = fields.map(([n, , init]) => `        self.${n} = ${init}`);

        if (hasCtor) {
          // The declared constructor already builds the object. Prefixing the
          // class fields it sets is what makes `self.n` resolve at all; without
          // it every method touching a field raises AttributeError.
          const ctorIdx = kept.findIndex(l => l.includes('def __init__'));
          const ctor = kept[ctorIdx] ?? '';
          const bodyStart = ctor.indexOf('\n') + 1;
          const head = ctor.slice(0, bodyStart);
          const body = ctor.slice(bodyStart);
          // Only a *declared field* may become self.<name>. Rewriting every
          // assignment turned a plain local into an instance attribute, so
          // `c:total = start` where `total` is not a field produced
          // `self.total = start`.
          const fieldNames = new Set(fields.map(([n]) => n));
          const fixedBody = body.replace(/^(\s+)(\w+)\s*=\s*/gm, (m, indent: string, name: string) => {
            if (/self\./.test(m)) return m;
            if (!fieldNames.has(name)) return m;
            return `${indent}self.${name} = `;
          });
          // `assigns` carries the declared field initializers (`n = 0`). The
          // no-constructor branch always emitted them; this branch only emitted
          // the bare annotations, so a declared default was dropped and `self.n`
          // was never assigned unless the constructor happened to set it.
          kept[ctorIdx] = `${head}${[...ann, ...assigns, fixedBody].join('\n')}`;
        } else {
          kept.unshift(`    def __init__(self):\n${[...ann, ...assigns].join('\n')}`);
        }
      }

      if (kept.length === 0) kept.push('    pass');
      chunks.push(`class ${node.name}${baseClass}:\n${kept.join('\n\n')}`);
    }
  }

  if (ir.program.entrypoint) {
    chunks.push(`if __name__ == "__main__":\n    ${ir.program.entrypoint}()`);
  }

  return `${chunks.join('\n\n\n')}\n`;
}

/**
 * Apply `transform` to every part of `text` that is *not* inside a string
 * literal, leaving literals byte-for-byte intact.
 *
 * Without this, shorthand rewrites corrupt string constants:
 * `"Hello, " + name + "!"` became `"Hello, " + name + "not "`.
 */
function applyOutsideStringLiterals(text: string, transform: (segment: string) => string): string {
  let out = '';
  let i = 0;
  let segmentStart = 0;
  let quote: string | null = null;

  while (i < text.length) {
    const ch = text[i]!;

    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < text.length) {
        out += text[i + 1]!;
        i += 2;
        continue;
      }
      if (ch === quote) {
        quote = null;
        i++;
        segmentStart = i;
        continue;
      }
      i++;
      continue;
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      // Flush the code run before the literal, then start copying the literal.
      out += transform(text.slice(segmentStart, i));
      out += ch;
      quote = ch;
      i++;
      segmentStart = i;
      continue;
    }

    i++;
  }

  return out + transform(text.slice(segmentStart));
}

/**
 * Translate the target-agnostic TMC shorthand into valid Python.
 *
 * The compact opcode DSL is written in a JS-flavoured shorthand (`ret`, `!x`,
 * `&&`, `null`, `this.`, `.push(`), so every text that reaches the Python
 * generator must go through this before being emitted. Replacements are applied
 * only outside string literals so string constants survive unchanged.
 */
function translateToPython(text: string): string {
  return applyOutsideStringLiterals(text, segment => translateSegment(segment));
}

function translateSegment(segment: string): string {
  return convertTernary(segment, s => applyShorthand(s));
}

function applyShorthand(segment: string): string {
  return convertJsMembers(
    //
    segment
      .replace(/\r\n/g, '\n')
      // return shorthand
      .replace(/\bret\b/g, 'return')
      // boolean and null constants
      .replace(/\btrue\b/g, 'True')
      .replace(/\bfalse\b/g, 'False')
      .replace(/\bnull\b/g, 'None')
      // this. -> self.
      .replace(/\bthis\./g, 'self.')
      // list push -> append
      .replace(/\.push\(/g, '.append(')
      // strict equality, which has no Python spelling
      .replace(/===/g, '==')
      .replace(/!==/g, '!=')
      // logical operators (careful with !=)
      .replace(/\s*&&\s*/g, ' and ')
      .replace(/\s*\|\|\s*/g, ' or ')
      .replace(/!(?!=)/g, 'not ')
      // Variable markers c:x and v:x
      .replace(/\b[cv]:([a-zA-Z_$][\w$]*)/g, '$1'),
  );
}

/**
 * JS-only member access -> its Python equivalent.
 *
 * `xs.length` and `xs.splice(i, 1)` are the two that appear in nearly every
 * real function body, and neither has a Python spelling — emitting them as-is
 * produces `AttributeError: 'list' object has no attribute 'length'`, which
 * reads like a data bug rather than a translation gap.
 *
 * `splice` returns the removed element, which `del` cannot express, so the
 * rewrite is only valid where the value is discarded — which is how it appears
 * in the source: `tasks.splice(i, 1)` is a statement.
 */
function convertJsMembers(text: string): string {
  // `a.b.length` -> `len(a.b)`, where the base may itself be a chain.
  return text.replace(/((?:[A-Za-z_$][\w$]*(?:\(\))?)(?:\.[A-Za-z_$][\w$]*)*)\.length\b/g, 'len($1)');
}

/**
 * `xs.splice(i, n)` -> `del xs[i:i + n]`.
 *
 * A `splice` whose result is used would be mis-translated by this, so the
 * rewrite is limited to statement position: `convertSplices` runs over a
 * statement, and a `return xs.splice(...)` is turned into `return
 * xs.splice(...)` deliberately left failing rather than silently becoming
 * `None`.
 */
function convertSplices(text: string): string {
  let out = '';
  let i = 0;

  while (i < text.length) {
    const m = /((?:[A-Za-z_$][\w$]*(?:\(\))?)(?:\.[A-Za-z_$][\w$]*)*)\.splice\(/.exec(text.slice(i));
    if (!m || m.index !== 0) {
      out += text[i];
      i++;
      continue;
    }

    const base = m[1]!;
    const argsStart = i + m[0].length;
    const argsEnd = matchParenEnd(text, argsStart - 1);
    if (argsEnd < 0) {
      out += text[i];
      i++;
      continue;
    }

    const args = text.slice(argsStart, argsEnd).split(',').map(a => a.trim());
    const start = args[0] ?? '0';
    const count = args[1] ?? '1';
    out += `del ${base}[${start}:${start} + ${count}]`;
    i = argsEnd + 1;
  }

  return out;
}

/** Index of the `)` closing the `(` at `openIdx`. */
function matchParenEnd(text: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"' || ch === "'" || ch === '`') {
      i++;
      while (i < text.length && text[i] !== ch) i++;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function renderPythonBodyItems(items: IrFunctionBodyItem[]): string {
  if (items.length === 0) {
    return '    pass';
  }

  // Each body kind renders as one or more lines, because an opcode may stand
  // for a statement that itself contains a nested return opcode.
  const lines: string[] = [];
  for (const item of items) {
    lines.push(...renderPythonItem(item));
  }

  return lines.join('\n');
}

function renderPythonItem(item: IrFunctionBodyItem): string[] {
  switch (item.kind) {
    case 'statement':
      return [indentPythonLine(translateToPython(expandNestedReturn(item.value)))];
    case 'variable':
      return [indentPythonLine(translateToPython(`${item.name} = ${expandNestedReturn(item.value)}`))];
    case 'if': {
      const lines = [
        indentPythonLine(`if ${translateToPython(item.condition)}:`),
        indentPythonLine(translateToPython(expandNestedReturn(item.body)), 2),
      ];
      if (item.elseBody) {
        lines.push(indentPythonLine('else:'));
        lines.push(indentPythonLine(translateToPython(expandNestedReturn(item.elseBody)), 2));
      }
      return lines;
    }
    case 'for':
      return renderPythonFor(item);
    case 'return':
      return [indentPythonLine(`return ${translateToPython(item.expression)}`)];
  }
}

/**
 * Render a C-style loop opcode as Python.
 *
 * Python has no `for (init; cond; update)`. The canonical counting shape
 * (`i = 0 / i < n / i += 1`) lowers to `range`, which is what a Python reader
 * expects; anything else lowers to `while`, which is semantically identical for
 * every other init/condition/update combination.
 */
function renderPythonFor(item: Extract<IrFunctionBodyItem, { kind: 'for' }>): string[] {
  const name = item.init.match(/([A-Za-z_$][\w$]*)/)![1]!;
  const bodyLines = item.body.length
    ? item.body.map(b => indentPythonLine(translateToPython(expandNestedReturn(b)), 2))
    : [indentPythonLine('pass', 2)];

  // Range lowering is shared with convertForHeader so `i <= n` becomes
  // `range(start, n + 1)` instead of a broken `range(start, = n)`.
  const header = convertForHeader(`${item.init}; ${item.condition}; ${item.update}`);
  if (header.kind === 'range' || header.kind === 'range-step') {
    return [
      indentPythonLine(`${translateToPython(header.head)}:`),
      ...bodyLines,
    ];
  }

  return [
    indentPythonLine(translateToPython(`${name} = ${item.init.split('=').slice(1).join('=').trim()}`)),
    indentPythonLine(`while ${translateToPython(item.condition)}:`),
    ...bodyLines,
    indentPythonLine(translateToPython(item.update), 2),
  ];
}

const NESTED_RETURN = /^\s*[A-Z][A-Z0-9]*5\.1=(.+)$/;

/**
 * Expand a body that is itself a bare return opcode.
 *
 * A model asked for "a / b if b != 0 else 0" writes the if-body as
 * `A5.1=a / b`, reusing the return opcode. The grammar has no "evaluate this
 * expression" form, so treat it as the return it stands for instead of emitting
 * the literal text `A5.1=a / b` into the Python.
 */
function expandNestedReturn(text: string): string {
  const m = text.match(NESTED_RETURN);
  return m?.[1] ? `return ${m[1].trim()}` : text;
}

/**
 * One statement, split at the first top-level ';' , '{' or newline.
 */
type StopKind = 'brace' | 'close' | 'semi' | 'newline' | 'eof';

interface Stop {
  index: number;
  kind: StopKind;
}

function findStatementEnd(text: string, from: number): Stop {
  let i = from;
  let depth = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipStringLiteral(text, i);
      continue;
    }
    if (ch === '(' || ch === '[') { depth++; i++; continue; }
    if (ch === '{') {
      // A brace at statement level opens a block; one nested inside a call is
      // an object literal and must not end the statement.
      if (depth === 0) return { index: i, kind: 'brace' };
      depth++;
      i++;
      continue;
    }
    if (ch === ')' || ch === ']') { depth--; i++; continue; }
    if (depth === 0) {
      // A `}` ends the enclosing block. Without this stop the scan ran past it
      // to the next `{`, so `x = 1 } else {` was read as a single statement.
      if (ch === '}') return { index: i, kind: 'close' };
      if (ch === ';') return { index: i, kind: 'semi' };
      if (ch === '\n') return { index: i, kind: 'newline' };
    }
    i++;
  }
  return { index: text.length, kind: 'eof' };
}

/** Index just past the '}' that closes the '{' at 'openIdx'. */
function matchClosingBrace(text: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"' || ch === "'" || ch === '`') { i = skipStringLiteral(text, i) - 1; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return text.length;
}

type Header =
  | { kind: 'header'; text: string }
  | { kind: 'unsupported' };

/**
 * Turn a control-flow header into its Python head.
 *
 * Only `if` / `elif` / `else` / `while` / `for` are translated. Anything else —
 * `switch` above all — is refused here so the caller can drop the block instead
 * of emitting statements that would run unconditionally.
 */
function convertHeader(raw: string): Header {
  const m = /^([A-Za-z]+)\b([\s\S]*)$/.exec(raw.trim());
  if (!m) return { kind: 'unsupported' };
  const keyword = m[1]!;
  const rest = m[2] ?? '';

  if (keyword === 'else' && !rest.trim()) return { kind: 'header', text: 'else:' };

  const inner = unwrapParens(rest);
  switch (keyword) {
    case 'if':
    case 'elif':
      return { kind: 'header', text: keyword + ' ' + translateToPython(inner) + ':' };
    case 'else':
      return { kind: 'header', text: 'elif ' + translateToPython(inner) + ':' };
    case 'while':
      return { kind: 'header', text: 'while ' + translateToPython(inner) + ':' };
    case 'for': {
      const f = convertForHeader(translateToPython(inner));
      if (f.kind === 'unsupported') return { kind: 'unsupported' };
      return { kind: 'header', text: f.head + ':' };
    }
    default:
      return { kind: 'unsupported' };
  }
}

/**
 * Convert one statement that owns no block.
 *
 * A brace-less `if (a) doThing();` has to become two lines, which is why this
 * returns an array rather than a string.
 */
function convertStatement(raw: string): string[] {
  const text = expandNestedReturn(raw).trim().replace(/;+$/, '').trim();
  if (!text) return [];

  // `ret` is a statement keyword, not part of the expression. Left in place it
  // became the condition of the ternary, giving `-1 if return n > 0 else 1`.
  const ret = /^ret\b\s*/.exec(text);
  if (ret) {
    // A bare `ret` has no expression; `return ` with a trailing space is
    // syntactically fine but differs from every other emitted `return`.
    const expr = translateToPython(text.slice(ret[0].length)).trim();
    return [expr ? 'return ' + expr : 'return'];
  }

  // `del` is a statement, so `splice` is rewritten here rather than in the
  // expression translation — a `del` nested inside a call or a ternary would
  // not parse.
  if (/\.splice\(/.test(text)) return [convertSplices(translateToPython(text))];

  const braceLess = /^(if|while)\s*\(([\s\S]*)\)\s*([\s\S]+)$/.exec(text);
  if (braceLess) {
    const [, keyword, cond, inner] = braceLess;
    return [keyword + ' ' + translateToPython(cond!) + ':', ...convertStatement(inner!).map(l => '    ' + l)];
  }

  return [translateToPython(text)];
}

function renderBlock(text: string, from: number, indent: number, out: string[]): number {
  const pad = '    '.repeat(indent);
  let i = from;

  while (i < text.length) {
    while (i < text.length && /[\s;]/.test(text[i]!)) i++;
    if (i >= text.length) return i;
    if (text[i] === '}') return i + 1;

    const stop = findStatementEnd(text, i);
    const raw = text.slice(i, stop.index).trim();

    if (stop.kind === 'close') {
      // The `}` terminates the statement as well as the block. Returning here
      // without emitting `raw` dropped `ret 1` from `if (a) { ret 1 }`.
      for (const line of convertStatement(raw)) out.push(pad + line);
      return stop.index + 1;
    }

    if (stop.kind === 'brace') {
      const header = convertHeader(raw);
      if (header.kind === 'unsupported') {
        // Report and drop the whole block. Emitting the body anyway would run
        // every branch unconditionally, which is worse than not generating it.
        out.push(pad + '# unsupported: ' + raw);
        out.push(pad + '    pass');
        i = matchClosingBrace(text, stop.index);
        continue;
      }
      out.push(pad + header.text);
      i = renderElseChain(text, renderBlock(text, stop.index + 1, indent + 1, out), indent, out);
      continue;
    }

    for (const line of convertStatement(raw)) out.push(pad + line);
    i = stop.index + 1;
  }

  return i;
}

/** Fold a trailing `else` / `else if` into the chain of the block just closed. */
function renderElseChain(text: string, from: number, indent: number, out: string[]): number {
  const pad = '    '.repeat(indent);
  let i = from;

  for (;;) {
    let p = i;
    while (p < text.length && /\s/.test(text[p]!)) p++;
    if (!/^else\b/.test(text.slice(p))) return i;
    p += 'else'.length;
    while (p < text.length && /[ \t]/.test(text[p]!)) p++;

    if (/^if\b/.test(text.slice(p))) {
      p += 'if'.length;
      while (p < text.length && /[ \t]/.test(text[p]!)) p++;
      const stop = findStatementEnd(text, p);
      const header = convertHeader('if ' + text.slice(p, stop.index).trim());
      if (header.kind === 'header' && stop.kind === 'brace') {
        out.push(pad + header.text.replace(/^if\b/, 'elif'));
        i = renderElseChain(text, renderBlock(text, stop.index + 1, indent + 1, out), indent, out);
        continue;
      }
    }

    out.push(pad + 'else:');
    // `else {` — the block opener has to be consumed, or renderBlock sees a
    // bare `{` and reports the whole else branch as unsupported.
    let q = p;
    while (q < text.length && /\s/.test(text[q]!)) q++;
    if (text[q] === '{') q++;
    else if (text[q] === ':') q += 2; // `else:` on its own line
    return renderBlock(text, q, indent + 1, out);
  }
}

export function renderPythonBody(body: string, baseIndentLevel = 1): string {
  if (!body || !body.trim()) {
    return '    '.repeat(baseIndentLevel) + 'pass';
  }

  const out: string[] = [];
  renderBlock(body, 0, baseIndentLevel, out);
  return out.length ? out.join('\n') : '    '.repeat(baseIndentLevel) + 'pass';
}

function indentPythonLine(line: string, level = 1): string {
  return `${'    '.repeat(level)}${line.replace(/;$/g, '')}`;
}

/**
 * Split a line on `;` separators that are not inside a string literal.
 *
 * A plain regex cannot do this: `;` inside a `'...'` literal must not split,
 * and a `;` inside a `"..."` literal must not split either.
 */
function splitTopLevelStatements(line: string): string[] {
  const parts: string[] = [];
  let current = '';
  let quote: string | null = null;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote) {
      current += ch;
      if (ch === '\\' && i + 1 < line.length) {
        current += line[i + 1]!;
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === ';') {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  parts.push(current);

  return parts;
}
