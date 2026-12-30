/**
 * TMC v5 "block DSL" — HTML-like block syntax with indentation (C3 = girinti):
 *
 *   +F 1/orderService.ts      <- file: <folder-number>/<file name>.<ext> (C2); optional Lg:ts
 *   Lg:ts                     <- optional language hint (from extension when omitted)
 *   #1                        <- function block 1
 *     add(a:n,b:n)->n         <- signature: name(params)->return type (short types allowed)
 *     r=a+b                   <- body: one operation per line
 *     R r                     <- return
 *     I x<0                   <- if; indented children = then-body
 *       R 0
 *     R x*2
 *
 * Single-letter ops: R=return, I=if, E=else, F=for, W=while, L=let (variable), C=call/statement.
 * The parser produces the same TmcProgram (function nodes with bodyItems) the code generators
 * already consume, so a v5 program compiles through the existing pipeline.
 */
import type { Diagnostic } from '../core/diagnostics.js';
import type { TmcFunctionBodyItem, TmcFunctionNode, TmcParameter, TmcProgram } from '../core/tmcTypes.js';
import { normalizeShortType, splitCompactHeader } from './compactOpcodeParser.js';

export interface BlockDslResult {
  ok: boolean;
  file?: { lang?: string; numberedFile?: string } | undefined;
  program: TmcProgram;
  diagnostics: Diagnostic[];
}

interface OpenBlock {
  kind: 'if' | 'else' | 'for' | 'while';
  indent: number;
  item: any;             // if: {kind:'if',condition,body,elseBody?}; for: {kind:'for',init,condition,update,body:[]}
}

function diag(code: string, message: string): Diagnostic {
  return { code, message, severity: 'error' };
}

function parseSignature(sig: string, diagnostics: Diagnostic[]): { name: string; params: TmcParameter[]; returnType?: string } {
  // `name(a:n,b:n)->n` or `name(a:n,b:n):n` (both arrow and colon return-type syntax accepted)
  const m = /^([A-Za-z_$][\w$]*)\s*\(([^)]*)\)\s*(?:(?:->|:)\s*([A-Za-z_$][\w$]*(?:\[[^\]]*\])?(?:<[^>]*>)?))?\s*$/.exec(sig);
  if (!m) {
    diagnostics.push(diag('INVALID_SIGNATURE', `Expected 'name(params)->type', got: ${sig}`));
    return { name: 'fn', params: [] };
  }
  const name = m[1]!;
  const params: TmcParameter[] = [];
  const inner = m[2]!.trim();
  if (inner) {
    const pRe = /^\s*([A-Za-z_$][\w$]*)\s*(?::\s*([A-Za-z_$][\w$]*(?:\[[^\]]*\])?(?:<[^>]*>)?))?\s*$/;
    for (const part of inner.split(',')) {
      const p = pRe.exec(part);
      if (p) params.push({ name: p[1]!, paramType: normalizeShortType(p[2] ?? 'number') });
      else diagnostics.push(diag('INVALID_PARAM', `Bad parameter '${part}' in signature ${sig}`));
    }
  }
  return { name, params, ...(m[3] ? { returnType: normalizeShortType(m[3]) } : {}) };
}

/** Render one body item to a compact body expression (kept for legacy body field). */
function renderItem(item: TmcFunctionBodyItem): string {
  switch (item.kind) {
    case 'return': return `return ${item.expression}`;
    case 'variable': return item.varType ? `${item.varType} ${item.name} = ${item.value}` : `${item.name} = ${item.value}`;
    case 'if': return `if (${item.condition}) { ${item.body} }${item.elseBody ? ` else { ${item.elseBody} }` : ''}`;
    case 'for': return `for (${item.init}; ${item.condition}; ${item.update}) { ${item.body.join('; ')} }`;
    case 'statement': return item.value;
  }
}

export function parseBlockDsl(source: string): BlockDslResult {
  const diagnostics: Diagnostic[] = [];
  const text = source.replace(/\r\n/g, '\n').replace(/^\uFEFF/, '');
  const header = splitCompactHeader(text);
  const lines = header.body.split('\n');
  const numberedFile = header.numberedFile ?? (header.newFile && /^\d+\//.test(header.newFile.path) ? header.newFile.path : undefined);

  // file-level language hint: Lg:ts
  let fileLang: string | undefined;
  for (const l of lines) {
    const m = /^Lg\s*:\s*([a-z0-9]+)$/i.exec(l.trim());
    if (m) { fileLang = m[1]!.toLowerCase(); break; }
  }

  const bodyLines: Array<{ indent: number; text: string }> = [];
  for (const raw of lines) {
    const t = raw.trim();
    if (!t) continue;
    if (/^Lg\s*:/i.test(t)) continue;
    bodyLines.push({ indent: raw.length - raw.trimStart().length, text: t });
  }

  const nodes: TmcFunctionNode[] = [];
  let i = 0;
  let entryName: string | undefined;

  while (i < bodyLines.length) {
    const ln = bodyLines[i]!;
    // entry point marker: @main=<function name>
    const em = /^@main=([A-Za-z_$][\w$]*)$/.exec(ln.text);
    if (em) { entryName = em[1]!; i++; continue; }
    const fm = /^#(\d+)\s*(.*)$/.exec(ln.text);
    if (!fm) {
      diagnostics.push(diag('INVALID_BLOCK_HEADER', `Expected a function block header like #1, got: ${ln.text}`));
      i++;
      continue;
    }
    const fnIndent = ln.indent;
    let sig = (fm[2] ?? '').trim();
    i++;
    if (!sig && i < bodyLines.length && bodyLines[i]!.indent > fnIndent) {
      sig = bodyLines[i]!.text;
      i++;
    }
    const parsed = parseSignature(sig, diagnostics);
    const body: TmcFunctionBodyItem[] = [];
    const stack: OpenBlock[] = [];
    const target = () => (stack.length ? stack[stack.length - 1]! : null);

    const addItem = (item: TmcFunctionBodyItem) => {
      const top = target();
      if (top && top.kind === 'else') {
        top.item.elseBody = (top.item.elseBody ? top.item.elseBody + '\n' : '') + renderItem(item);
        return;
      }
      if (top && (top.kind === 'for' || top.kind === 'while')) {
        top.item.body.push(renderItem(item));
        return;
      }
      if (top && top.kind === 'if' && top.item.body !== '') {
        // an `if` frame whose then-body already exists: this indented line is the else body
        top.item.elseBody = (top.item.elseBody ? top.item.elseBody + '\n' : '') + renderItem(item);
        return;
      }
      if (top && top.kind === 'if' && top.item.body === '') {
        top.item.body = renderItem(item);
        return;
      }
      body.push(item);
    };

    while (i < bodyLines.length) {
      const cur = bodyLines[i]!;
      if (cur.indent <= fnIndent) break; // next function or top-level line
      // close blocks this line is not inside
      while (stack.length && stack[stack.length - 1]!.indent >= cur.indent) stack.pop();
      i++;
      const t = cur.text;

      // L = let / variable:  L x=5   or   L x:n=5   (bare `x=expr` also counts as a variable)
      let m = /^L\s+([A-Za-z_$][\w$]*)\s*(?::\s*([A-Za-z_$][\w$]*))?\s*=\s*(.+)$/.exec(t);
      if (m) { addItem({ kind: 'variable', name: m[1]!, value: m[3]!.trim(), ...(m[2] ? { varType: normalizeShortType(m[2]) } : {}) }); continue; }
      m = /^([A-Za-z_$][\w$]*)\s*(?::\s*([A-Za-z_$][\w$]*))?\s*=\s*(.+)$/.exec(t);
      if (m && !/^[A-Z]\b/.test(t)) { addItem({ kind: 'variable', name: m[1]!, value: m[3]!.trim(), ...(m[2] ? { varType: normalizeShortType(m[2]) } : {}) }); continue; }
      // R = return:  R expr  (or bare R)
      m = /^R(?:\s+(.*))?$/.exec(t);
      if (m) { addItem({ kind: 'return', expression: (m[1] ?? '').trim().replace(/^return\s+/, '') }); continue; }
      // I = if:  I cond   or single-line  I cond => stmt
      m = /^I\s+(.+?)(?:\s*=>\s*(.+))?$/.exec(t);
      if (m) {
        const cond = m[1]!.trim();
        const inline = m[2]?.trim();
        const item: any = { kind: 'if', condition: cond, body: '' };
        const top = target();
        // if the top block is an `if` whose then-body is complete and this is at the same indent
        // as an `else` sibling — handled via E below; here a new if is just a nested/body item
        if (top && top.kind === 'if' && top.item.body !== '') { top.item.elseBody = (top.item.elseBody ? top.item.elseBody + '\n' : '') + ''; }
        if (inline) { item.body = inline; addItem(item as TmcFunctionBodyItem); }
        else { addItem(item as TmcFunctionBodyItem); stack.push({ kind: 'if', indent: cur.indent, item }); }
        continue;
      }
      // E = else (E alone -> children become then/else), or E => stmt, or E: stmt
      m = /^E(?:\s*=>\s*(.+)|:\s*(.+))?$/.exec(t);
      if (m) {
        const inline = (m[1] ?? m[2] ?? '').trim();
        // the else belongs to the nearest `if` block at the previous indent level (its frame may
        // have been popped by the indent rule when the else line arrives — recover from the body)
        const top = target();
        if (top && top.kind === 'if') {
          if (inline) { top.item.elseBody = inline; }
          else { stack.pop(); stack.push({ kind: 'else', indent: cur.indent, item: top.item }); }
          continue;
        }
        // find the last if that is still inside the current function body and has no elseBody yet
        const lastIf = [...body].reverse().find(b => b.kind === 'if' && (b as any).elseBody === undefined) as any | undefined;
        if (lastIf) {
          if (inline) lastIf.elseBody = inline;
          else stack.push({ kind: 'else', indent: cur.indent, item: lastIf });
        } else {
          diagnostics.push(diag('ELSE_WITHOUT_IF', 'E (else) without a preceding I block'));
        }
        continue;
      }
      // F = for:  F i=1;i<=n;i+=1   or  F i=1 to n   or  F i=1..n (inclusive)
      m = /^F\s+(.+?)(?:\s*=>\s*(.+))?$/.exec(t);
      if (m) {
        const head = m[1]!.trim();
        const inline = m[2]?.trim();
        let init = '', cond = '', upd = '';
        const parts = head.split(';').map(x => x.trim()).filter(Boolean);
        if (parts.length >= 2) { init = parts[0]!; cond = parts[1]!; upd = parts[2] ?? 'i += 1'; }
        else {
          const to = /^([A-Za-z_$][\w$]*)\s*=\s*(.+?)\s+(?:to|\.\.)\s+(.+)$/.exec(head);
          if (to) { init = `${to[1]} = ${to[2]}`; cond = `${to[1]} <= ${to[3]}`; upd = `${to[1]} += 1`; }
        }
        const item: any = { kind: 'for', init, condition: cond, update: upd, body: [] };
        if (inline) { item.body.push(inline); addItem(item as TmcFunctionBodyItem); }
        else { addItem(item as TmcFunctionBodyItem); stack.push({ kind: 'for', indent: cur.indent, item }); }
        continue;
      }
      // W = while: W cond -> indented body
      m = /^W\s+(.+?)(?:\s*=>\s*(.+))?$/.exec(t);
      if (m) {
        const item: any = { kind: 'for', init: 'i = 0', condition: m[1]!.trim(), update: 'i += 1', body: [] };
        if (m[2]) { item.body.push(m[2].trim()); addItem(item as TmcFunctionBodyItem); }
        else { addItem(item as TmcFunctionBodyItem); stack.push({ kind: 'while', indent: cur.indent, item }); }
        continue;
      }
      // C = call/statement
      m = /^C\s+(.+)$/.exec(t);
      if (m) { addItem({ kind: 'statement', value: m[1]!.trim() }); continue; }
      // plain statement fallback (tolerate a body line without an opcode letter)
      if (!/^[A-Z]\b/.test(t)) { addItem({ kind: 'statement', value: t }); continue; }
      diagnostics.push(diag('INVALID_BLOCK_LINE', `Unknown line: ${t}`));
    }

    // validate open blocks
    for (const b of stack) {
      if (b.kind === 'if' && !b.item.body) diagnostics.push(diag('MISSING_IF_BODY', 'if block has no body'));
      if ((b.kind === 'for' || b.kind === 'while') && b.item.body.length === 0) diagnostics.push(diag('MISSING_LOOP_BODY', 'loop block has no body'));
    }

    const hasRet = body.some(b => b.kind === 'return');
    const returnType = parsed.returnType ?? (hasRet ? 'any' : 'void');
    nodes.push({
      type: 'function',
      id: `fn:${parsed.name}`,
      name: parsed.name,
      parameters: parsed.params,
      returnType,
      body: body.map(renderItem).join('\n'),
      bodyItems: body,
    });
  }

  const program: TmcProgram = { nodes, diagnostics, ...(entryName ? { entrypoint: entryName } : {}) };
  return {
    ok: diagnostics.every(d => d.severity !== 'error'),
    ...(fileLang || numberedFile ? { file: { ...(fileLang ? { lang: fileLang } : {}), ...(numberedFile ? { numberedFile } : {}) } } : {}),
    program,
    diagnostics,
  };
}
