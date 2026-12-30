import type {
  OpcodePatch,
  OpcodePatchDiagnostic,
  OpcodePatchParseResult,
  CreateFilePatch,
} from './opcodePatchTypes.js';

// ── Key=value parser ──────────────────────────────────────────────────────

/**
 * Parse "key=value key2="quoted value with spaces"" pairs.
 * Supports double-quoted values containing spaces, single quotes, parens etc.
 */
export function parseKeyValuePairs(input: string): Record<string, string> {
  const result: Record<string, string> = {};
  let i = 0;

  while (i < input.length) {
    // skip whitespace
    while (i < input.length && input[i] === ' ') i++;
    if (i >= input.length) break;

    // read key (up to '=')
    const keyStart = i;
    while (i < input.length && input[i] !== '=' && input[i] !== ' ') i++;
    const key = input.slice(keyStart, i).trim();
    if (!key || i >= input.length || input[i] !== '=') break;
    i++; // skip '='

    if (i >= input.length) break;

    // read value
    if (input[i] === '"') {
      i++; // skip opening quote
      const valueStart = i;
      while (i < input.length) {
        if (input[i] === '\\' && i + 1 < input.length) {
          i += 2; // skip escaped char
          continue;
        }
        if (input[i] === '"') break;
        i++;
      }
      result[key] = input.slice(valueStart, i).replace(/\\"/g, '"');
      i++; // skip closing quote
    } else {
      // Unquoted values run to the next `key=` boundary, not to the next space.
      // Otherwise `cond=n < 0 body="return 0"` truncates `cond` to `n` and
      // silently drops everything after it.
      const valueStart = i;
      let end = i;
      let cursor = i;
      while (cursor < input.length) {
        // A space that is followed by `name=` starts the next pair.
        if (input[cursor] === ' ' || input[cursor] === '\t') {
          const rest = input.slice(cursor);
          if (/^\s+[A-Za-z_][\w$]*\s*=/.test(rest)) break;
        }
        cursor++;
        end = cursor;
      }
      i = end;
      const value = input.slice(valueStart, end).trim();
      if (value) result[key] = value;
    }
  }

  return result;
}

function stripBalancedQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseReturnInsertFields(input: string): Record<string, string> {
  const trimmed = input.trim();
  if (!trimmed) return {};

  for (const key of ['expr', 'body']) {
    const prefix = `${key}=`;
    if (trimmed.startsWith(prefix)) {
      let value = stripBalancedQuotes(trimmed.slice(prefix.length));
      if (key === 'body') {
        value = value.replace(/^return\s+/i, '').replace(/;$/, '').trim();
      }
      return { expr: value };
    }
  }

  return { expr: stripBalancedQuotes(trimmed) };
}

function decodeEscapedValue(value: string): string {
  return value
    .replace(/\\\\r/g, '\r')
    .replace(/\\\\n/g, '\n')
    .replace(/\\\\t/g, '\t')
    .replace(/\\r/g, '\r')
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, '\t')
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\');
}

// ── Alias part count helpers ──────────────────────────────────────────────

/** "A.F1.R1" → 3 parts → node alias */
function aliasParts(alias: string): number {
  return alias.split('.').length;
}

// ── Line parser ───────────────────────────────────────────────────────────

function parseUpdateLine(
  inner: string,
  lineNum: number
): { patch: OpcodePatch } | { error: OpcodePatchDiagnostic } {
  if (inner.startsWith('+FILE')) {
    const fields = parseKeyValuePairs(inner.slice(5).trim());
    const filePath = fields['path']?.trim();

    if (!filePath) {
      return {
        error: {
          code: 'INVALID_OPCODE_SYNTAX',
          message: '+FILE requires path= field',
          line: lineNum,
          input: inner,
          severity: 'error',
        },
      };
    }

    if (fields['content'] !== undefined) {
      return {
        error: {
          code: 'FORBIDDEN_CREATE_FILE_CONTENT',
          message: '+FILE content= is not allowed. Use lang= and dsl= compact TMC intent only.',
          line: lineNum,
          input: inner,
          severity: 'error',
        },
      };
    }

    if (fields['dsl'] === undefined) {
      return {
        error: {
          code: 'INVALID_OPCODE_SYNTAX',
          message: '+FILE requires dsl= field',
          line: lineNum,
          input: inner,
          severity: 'error',
        },
      };
    }

    const lang = (fields['lang'] ?? inferLangFromPath(filePath)).toLowerCase();
    if (!['typescript', 'python', 'javascript', 'html', 'css', 'csharp', 'java', 'go', 'rust', 'c', 'cpp', 'kotlin', 'php', 'ruby', 'dart', 'scala', 'svg'].includes(lang)) {
      return {
        error: {
          code: 'INVALID_OPCODE_SYNTAX',
          message: '+FILE lang= must be one of typescript, python, javascript, html, css, csharp, java, go, rust, c, cpp, kotlin, php, ruby, dart, scala',
          line: lineNum,
          input: inner,
          severity: 'error',
        },
      };
    }

    return {
      patch: {
        kind: 'create_file',
        target: filePath,
        path: filePath,
        lang: lang as CreateFilePatch['lang'],
        dsl: decodeEscapedValue(fields['dsl']),
      },
    };
  }

  const spaceIdx = inner.search(/\s/);
  if (spaceIdx === -1) {
    return {
      error: {
        code: 'INVALID_OPCODE_SYNTAX',
        message: 'Missing changes after alias',
        line: lineNum,
        input: inner,
        severity: 'error',
      },
    };
  }

  const alias = inner.slice(0, spaceIdx).trim();
  const rest = inner.slice(spaceIdx + 1).trim();

  if (!alias) {
    return {
      error: {
        code: 'INVALID_OPCODE_SYNTAX',
        message: 'Empty alias',
        line: lineNum,
        input: inner,
        severity: 'error',
      },
    };
  }

  // ── +STMT insert ─────────────────────────────────────────────────────
  if (rest.startsWith('+STMT')) {
    const stmtRest = rest.slice(5).trim();
    let statement: string;
    if (stmtRest.startsWith('"')) {
      statement = stmtRest.slice(1, stmtRest.lastIndexOf('"'));
    } else {
      statement = stmtRest;
    }
    if (!statement) {
      return {
        error: {
          code: 'INVALID_OPCODE_SYNTAX',
          message: '+STMT requires a statement value',
          line: lineNum,
          input: inner,
          severity: 'error',
        },
      };
    }
    return { patch: { kind: 'insert_statement', target: alias, statement } };
  }

  // ── +KIND insert (IF / IF1 / IF2 etc) ────────────────────────────────
  const insertMatch = rest.match(/^\+([A-Z]+\d*)\s*(.*)?$/s);
  if (insertMatch) {
    const nodeKindStr = insertMatch[1]!;
    const fieldsStr = (insertMatch[2] ?? '').trim();

    if (nodeKindStr === 'IF' || nodeKindStr.startsWith('IF') || nodeKindStr === 'I' || /^I\d*$/.test(nodeKindStr)) {
      const fields = parseKeyValuePairs(fieldsStr);
      // Both fields are required: without them the applier would write `if ()`
      // or an empty block, which is syntactically invalid.
      if (!fields['cond'] || !(fields['body'] ?? '').trim()) {
        const missing = !fields['cond'] ? 'cond' : 'body';
        return {
          error: {
            code: 'INVALID_OPCODE_SYNTAX',
            message: `insert_node +IF requires a non-empty ${missing}= field`,
            line: lineNum,
            input: inner,
            severity: 'error',
          },
        };
      }
      return {
        patch: {
          kind: 'insert_node',
          target: alias,
          nodeKind: 'if',
          requestedAlias: nodeKindStr,
          fields,
        },
      };
    }

    if (/^W\d*$/.test(nodeKindStr) || nodeKindStr === 'WHILE') {
      const fields = parseKeyValuePairs(fieldsStr);
      return {
        patch: {
          kind: 'insert_node',
          target: alias,
          nodeKind: 'while',
          requestedAlias: nodeKindStr,
          fields,
        },
      };
    }

    if (/^L\d*$/.test(nodeKindStr) || nodeKindStr === 'LOOP' || nodeKindStr === 'FOR') {
      const fields = parseKeyValuePairs(fieldsStr);
      return {
        patch: {
          kind: 'insert_node',
          target: alias,
          nodeKind: 'loop',
          requestedAlias: nodeKindStr,
          fields,
        },
      };
    }

    if (/^R\d*$/.test(nodeKindStr) || nodeKindStr === 'RET') {
      const fields = parseReturnInsertFields(fieldsStr);
      if (!fields['expr']) {
        return {
          error: {
            code: 'INVALID_OPCODE_SYNTAX',
            message: 'insert_node return requires expr= field',
            line: lineNum,
            input: inner,
            severity: 'error',
          },
        };
      }
      return {
        patch: {
          kind: 'insert_node',
          target: alias,
          nodeKind: 'return',
          requestedAlias: nodeKindStr,
          fields,
        },
      };
    }

    return {
      error: {
        code: 'UNSUPPORTED_INSERT_KIND',
        message: `Unsupported insert kind: ${nodeKindStr}. Currently IF, I, W, L, and R are supported.`,
        line: lineNum,
        input: inner,
        severity: 'error',
      },
    };
  }

  // ── key=value update ──────────────────────────────────────────────────
  const changes = parseKeyValuePairs(rest);
  if (Object.keys(changes).length === 0) {
    return {
      error: {
        code: 'INVALID_OPCODE_SYNTAX',
        message: `No valid key=value pairs found`,
        line: lineNum,
        input: inner,
        severity: 'error',
      },
    };
  }

  // Validate values are not empty
  for (const [k, v] of Object.entries(changes)) {
    if (!v) {
      return {
        error: {
          code: 'INVALID_OPCODE_SYNTAX',
          message: `missing value for ${k}`,
          line: lineNum,
          input: inner,
          severity: 'error',
        },
      };
    }
  }

  const parts = aliasParts(alias);

  // If alias ends with .M\d+, it's a class method symbol, so treat it like a function
  const isMethod = /\.[A-Z]+\d+\.M\d+$/.test(alias);

  // If it's 2 parts or a class method, it's a symbol-level update
  if (parts === 2 || isMethod) {
    return { patch: { kind: 'update_function', target: alias, changes } };
  }

  // Otherwise treat it as a node update
  return { patch: { kind: 'update_node', target: alias, changes } };

  // 2-part alias can also be update_node for loop/variable etc.
  // Actually 2-part is symbol level. If user writes [A.F1 init=3] it's a bit ambiguous,
  // but the applier will handle it. Treat as update_function.
  return { patch: { kind: 'update_function', target: alias, changes } };
}

function inferLangFromPath(filePath: string): 'typescript' | 'python' | 'javascript' | 'html' | 'css' | 'csharp' | 'java' | 'go' | 'rust' | 'c' | 'cpp' | 'kotlin' | 'php' | 'ruby' | 'dart' | 'scala' | 'svg' {
  if (filePath.endsWith('.py')) return 'python';
  if (filePath.endsWith('.html') || filePath.endsWith('.htm')) return 'html';
  if (filePath.endsWith('.css')) return 'css';
  if (filePath.endsWith('.js') || filePath.endsWith('.mjs')) return 'javascript';
  if (filePath.endsWith('.cs')) return 'csharp';
  if (filePath.endsWith('.java')) return 'java';
  if (filePath.endsWith('.go')) return 'go';
  if (filePath.endsWith('.rs')) return 'rust';
  if (filePath.endsWith('.c') || filePath.endsWith('.h')) return 'c';
  if (filePath.endsWith('.cpp') || filePath.endsWith('.cc') || filePath.endsWith('.hpp')) return 'cpp';
  if (filePath.endsWith('.kt')) return 'kotlin';
  if (filePath.endsWith('.php')) return 'php';
  if (filePath.endsWith('.rb')) return 'ruby';
  if (filePath.endsWith('.dart')) return 'dart';
  if (filePath.endsWith('.scala')) return 'scala';
  if (filePath.endsWith('.svg')) return 'svg';
  return 'typescript';
}

// ── Main parse function ───────────────────────────────────────────────────

/** Does this line look like a compact-DSL opcode rather than a new patch? */
function isCompactDslLine(line: string): boolean {
  return /^@[a-z][a-z0-9_]*=/i.test(line) || /^[A-Z][A-Z0-9]*[=\d]/.test(line);
}

export function parseOpcodePatch(input: string): OpcodePatchParseResult {
  // raw (untrimmed) lines: the v5 block DSL keeps indentation for its nested blocks;
  // `lines` is the trimmed view used by all v4 opcodes.
  const rawLines = input.split('\n');
  const keep = rawLines.map(l => l.trim()).map((t, i) => ({ t, i }))
    .filter(x => x.t.length > 0 && !(x.t.startsWith('#') && !/^#\d+/.test(x.t)) && !x.t.startsWith('//'));
  const lines = keep.map(x => x.t);
  const rawOf = keep.map(x => rawLines[x.i] ?? x.t);

  const patches: OpcodePatch[] = [];
  const diagnostics: OpcodePatchDiagnostic[] = [];

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx]!;
    const lineNum = lineIdx + 1;

    // ── Create file, block form ────────────────────────────────────────
    //   +FILE path="x.py" lang="python"
    //   A=add
    //   A1
    //   A5.1=a+b
    //
    // Preferred over the bracketed `+FILE ... dsl="a\nb"` form: it needs no
    // newline escaping, which makes it cheaper in tokens, and a model that
    // emits a real newline instead of `\n` no longer breaks the parse.
    if (line.startsWith('+FILE')) {
      const header = line.slice('+FILE'.length).trim();
      const fields = parseKeyValuePairs(header);
      const filePath = (fields['path'] ?? '').trim();
      const lang = (fields['lang'] ?? inferLangFromPath(filePath)).toLowerCase();

      if (!filePath) {
        diagnostics.push({
          code: 'INVALID_OPCODE_SYNTAX',
          message: '+FILE requires path= field',
          line: lineNum,
          input: line,
          severity: 'error',
        });
        continue;
      }
      if (!['typescript', 'python', 'javascript', 'html', 'css', 'csharp', 'java', 'go', 'rust', 'c', 'cpp', 'kotlin', 'php', 'ruby', 'dart', 'scala', 'svg'].includes(lang)) {
        diagnostics.push({
          code: 'INVALID_OPCODE_SYNTAX',
          message: '+FILE lang= must be one of typescript, python, javascript, html, css, csharp, java, go, rust, c, cpp, kotlin, php, ruby, dart, scala',
          line: lineNum,
          input: line,
          severity: 'error',
        });
        continue;
      }

      // An inline dsl= wins; otherwise consume the following DSL lines.
      let dsl = decodeEscapedValue(fields['dsl'] ?? '');
      if (!dsl) {
        const body: string[] = [];
        let j = lineIdx + 1;
        while (j < lines.length && isCompactDslLine(lines[j]!)) {
          body.push(lines[j]!);
          j++;
        }
        dsl = body.join('\n');
        lineIdx = j - 1;
      }

      if (!dsl.trim()) {
        diagnostics.push({
          code: 'INVALID_OPCODE_SYNTAX',
          message: '+FILE has no dsl= and no following compact opcode lines',
          line: lineNum,
          input: line,
          severity: 'error',
        });
        continue;
      }

      patches.push({ kind: 'create_file', target: filePath, path: filePath, lang: lang as CreateFilePatch['lang'], dsl });
      continue;
    }

    // ── v4 replace function: +P / A1.F1 / <full function DSL body> ────
    //   +P
    //   A1.F1
    //   D=projectOrderCharge
    //   D1
    //   D5.1=(applyRate(guarded, rate)) * 5
    //
    // The first segment is the file alias (global map), the second is the function index (F<n>).
    // The body is a compact function DSL block; the function's name binds the body (D=name).
    if (line === '+P') {
      // v4 address: A1.F2  (file alias + function index)
      // v5 address: 1/orderService.ts.F2  (folder-number/file name + function index)
      let j = lineIdx + 1;
      const v4Addr = j < lines.length ? /^([A-Za-z][A-Z0-9]*)\.F(\d+)$/.exec(lines[j]!) : null;
      const v5Addr = j < lines.length ? /^(\d+\/[A-Za-z0-9_.\-/]+)\.F(\d+)$/.exec(lines[j]!) : null;
      if (!v4Addr && !v5Addr) {
        diagnostics.push({
          code: 'INVALID_OPCODE_SYNTAX',
          message: '+P must be followed by a function address line like A1.F1 or 1/orderService.ts.F2',
          line: lineNum,
          input: line,
          severity: 'error',
        });
        continue;
      }
      const addr = lines[j]!;
      const alias = v4Addr ? v4Addr[1]! : '';
      const numberedFile = v5Addr ? v5Addr[1]! : undefined;
      const fnIndex = Number(v4Addr ? v4Addr[2] : v5Addr![2]);
      // collect the DSL body lines until the next opcode-like line / end (keep raw indentation
      // for the v5 block DSL: `#1` + indented body)
      const body: string[] = [];
      j++;
      while (j < lines.length) {
        const l = lines[j]!;
        if (l === '+P' || l.startsWith('+F ') || l.startsWith('+FILE') || (l.startsWith('[') && l.endsWith(']')) || (l.startsWith('(') && l.endsWith(')'))) break;
        body.push((rawOf[j] ?? l).replace(/\t/g, '  '));
        j++;
      }
      lineIdx = j - 1;
      const dsl = body.join('\n');
      if (!dsl.trim()) {
        diagnostics.push({
          code: 'INVALID_OPCODE_SYNTAX',
          message: '+P requires the full new function body (compact DSL) after the address line',
          line: lineNum,
          input: line,
          severity: 'error',
        });
        continue;
      }
      patches.push({ kind: 'replace_fn', target: addr, fileAlias: alias, ...(numberedFile ? { numberedFile } : {}), fnIndex, dsl });
      continue;
    }

    // ── Delete: (ALIAS) ───────────────────────────────────────────────
    if (line.startsWith('(') && line.endsWith(')')) {
      const target = line.slice(1, -1).trim();
      if (!target) {
        diagnostics.push({
          code: 'INVALID_OPCODE_SYNTAX',
          message: 'Empty delete target',
          line: lineNum,
          input: line,
          severity: 'error',
        });
        continue;
      }
      patches.push({ kind: 'delete_node', target });
      continue;
    }

    // ── Update/Insert: [...] ──────────────────────────────────────────
    if (line.startsWith('[') && line.endsWith(']')) {
      const inner = line.slice(1, -1).trim();
      const result = parseUpdateLine(inner, lineNum);
      if ('error' in result) {
        diagnostics.push(result.error);
      } else {
        patches.push(result.patch);
      }
      continue;
    }

    diagnostics.push({
      code: 'INVALID_OPCODE_SYNTAX',
      message: `Unrecognized opcode format (expected [...] or (...))`,
      line: lineNum,
      input: line,
      severity: 'error',
    });
  }

  return { patches, diagnostics };
}
