import type { IrBuildResult } from '../ir/irBuilder.js';
import type { IrFunctionBodyItem, IrFunctionNode } from '../ir/irTypes.js';

export type CLang = 'go' | 'rust' | 'c' | 'cpp' | 'kotlin' | 'php' | 'ruby' | 'dart' | 'scala' | 'awk';
export type DslType = 'number' | 'string' | 'boolean' | 'void' | 'any';

export function normDslType(t: string | undefined): DslType {
  const s = (t ?? '').trim();
  if (s === 'number' || s === 'double' || s === 'int' || s === 'float') return 'number';
  if (s === 'string' || s === 'str') return 'string';
  if (s === 'boolean' || s === 'bool') return 'boolean';
  if (s === 'void') return 'void';
  return 'any';
}

// ── tiny expression utilities ───────────────────────────────────────────────
function stripOuterParens(s: string): string {
  let cur = s.trim();
  while (cur.startsWith('(') && cur.endsWith(')')) {
    let depth = 0; let inStr: string | null = null; let ok = true;
    for (let i = 0; i < cur.length; i++) {
      const ch = cur[i]!;
      if (inStr) { if (ch === '\\') { i++; continue; } if (ch === inStr) inStr = null; continue; }
      if (ch === '"' || ch === "'") { inStr = ch; continue; }
      if (ch === '(') depth++;
      else if (ch === ')') { depth--; if (depth === 0 && i < cur.length - 1) { ok = false; break; } }
    }
    if (!ok) break;
    cur = cur.slice(1, -1).trim();
  }
  return cur;
}

/** Split an expression on a binary operator at nesting depth 0 (outside strings). */
export function splitTopLevel(s: string, op: string): string[] {
  const parts: string[] = [];
  let depth = 0; let inStr: string | null = null; let start = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (inStr) { if (ch === '\\') { i++; continue; } if (ch === inStr) inStr = null; continue; }
    if (ch === '"' || ch === "'") { inStr = ch; continue; }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (depth === 0 && s.startsWith(op, i)) {
      parts.push(s.slice(start, i));
      i += op.length - 1;
      start = i + 1;
    }
  }
  parts.push(s.slice(start));
  return parts.map(p => p.trim());
}

/** Find top-level ternary ? : and split into [cond, then, else]. */
function splitTernary(s: string): [string, string, string] | null {
  let depth = 0; let inStr: string | null = null;
  let q = -1; let colon = -1; let nested = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (inStr) { if (ch === '\\') { i++; continue; } if (ch === inStr) inStr = null; continue; }
    if (ch === '"' || ch === "'") { inStr = ch; continue; }
    if (ch === '(' || ch === '[' || ch === '{') { depth++; continue; }
    if (ch === ')' || ch === ']' || ch === '}') { depth--; continue; }
    if (depth !== 0) continue;
    if (ch === '?' && q < 0) { q = i; continue; }
    if (q >= 0) {
      if (ch === '?' && s[i + 1] !== '?') nested++;
      else if (ch === ':') {
        if (nested === 0) { colon = i; break; }
        nested--;
      }
    }
  }
  if (q < 0 || colon < 0) return null;
  return [s.slice(0, q).trim(), s.slice(q + 1, colon).trim(), s.slice(colon + 1).trim()];
}

function hasTopLevelComparison(s: string): boolean {
  let depth = 0; let inStr: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (inStr) { if (ch === '\\') { i++; continue; } if (ch === inStr) inStr = null; continue; }
    if (ch === '"' || ch === "'") { inStr = ch; continue; }
    if (ch === '(' || ch === '[' || ch === '{') { depth++; continue; }
    if (ch === ')' || ch === ']' || ch === '}') { depth--; continue; }
    if (depth !== 0) continue;
    const two = s.slice(i, i + 2);
    if (two === '==' || two === '!=' || two === '<=' || two === '>=' || two === '&&' || two === '||') return true;
    if (ch === '<' || ch === '>') return true;
    if (ch === '!' && s[i + 1] !== '=') return true;
  }
  return false;
}

/** Parse a top-level function call `name(args)` into name and argument strings. */
function parseCall(s: string): { name: string; args: string[] } | null {
  const m = /^([A-Za-z_]\w*)\s*\(/.exec(s);
  if (!m) return null;
  let depth = 0; let inStr: string | null = null; let end = -1;
  for (let i = m[1]!.length; i < s.length; i++) {
    const ch = s[i]!;
    if (inStr) { if (ch === '\\') { i++; continue; } if (ch === inStr) inStr = null; continue; }
    if (ch === '"' || ch === "'") { inStr = ch; continue; }
    if (ch === '(') depth++;
    else if (ch === ')') { depth--; if (depth === 0) { end = i; break; } }
  }
  if (end !== s.length - 1) return null;
  const argText = s.slice(m[1]!.length + 1, end).trim();
  const args = argText === '' ? [] : splitTopLevel(argText, ',');
  return { name: m[1]!, args };
}

function hasStringLiteral(s: string): boolean {
  return /"(?:[^"\\]|\\.)*"/.test(s);
}

interface ExprCtx {
  vars: Map<string, DslType>;
  fnRet: Map<string, DslType>;
  fnParams: Map<string, DslType[]>;
  declaredRustStringVars: Set<string>;
}

function inferType(expr: string, ctx: ExprCtx): DslType {
  const e = stripOuterParens(expr);
  if (/^"(?:[^"\\]|\\.)*"$/.test(e)) return 'string';
  if (e === 'true' || e === 'false') return 'boolean';
  const tern = splitTernary(e);
  if (tern) return inferType(tern[1], ctx);
  if (hasTopLevelComparison(e)) return 'boolean';
  const call = parseCall(e);
  if (call) return ctx.fnRet.get(call.name) ?? 'number';
  if (hasStringLiteral(e)) return 'string';
  const ids = e.match(/[A-Za-z_]\w*/g) ?? [];
  if (ids.length > 0 && ids.every(id => ctx.vars.get(id) === 'string')) return 'string';
  if (ids.length > 0) {
    for (const id of ids) if (ctx.vars.get(id) === 'string') return 'string';
  }
  if (ids.length === 1 && ctx.vars.get(ids[0]!) === 'boolean') return 'boolean';
  return 'number';
}

// ── token-level rewrite helpers ─────────────────────────────────────────────
/** Replace numeric literal tokens with float literals (Rust). */
function numericLiteralsToFloat(expr: string): string {
  let out = ''; let i = 0; let inStr: string | null = null;
  while (i < expr.length) {
    const ch = expr[i]!;
    if (inStr) {
      out += ch;
      if (ch === '\\' && i + 1 < expr.length) { out += expr[i + 1]!; i += 2; continue; }
      if (ch === inStr) inStr = null;
      i++; continue;
    }
    if (ch === '"' || ch === "'") { inStr = ch; out += ch; i++; continue; }
    if (/[0-9]/.test(ch) && (i === 0 || !/[A-Za-z0-9_.]/.test(expr[i - 1]!))) {
      let j = i; while (j < expr.length && /[0-9]/.test(expr[j]!)) j++;
      const intPart = expr.slice(i, j);
      if (expr[j] === '.' && /[0-9]/.test(expr[j + 1] ?? '')) {
        let k = j + 1; while (k < expr.length && /[0-9]/.test(expr[k]!)) k++;
        if (/[eE]/.test(expr[k] ?? '')) { let m = k + 1; if (/[+-]/.test(expr[m] ?? '')) m++; while (m < expr.length && /[0-9]/.test(expr[m]!)) m++; k = m; }
        out += expr.slice(i, k); i = k; continue;
      }
      out += `${intPart}.0`; i = j; continue;
    }
    out += ch; i++;
  }
  return out;
}

/** Rewrite float `%` binary operator into a function call (`math.Mod`, `fmod`). */
function modTransform(expr: string, fn: string): string {
  if (!expr.includes('%')) return expr;
  const operand = '(?:[A-Za-z_]\\w*(?:\\([^()]*\\))?|\\([^()]*\\)|\\d+(?:\\.\\d+)?)';
  let out = expr.replace(new RegExp(`(${operand})\\s*%\\s*(${operand})`, 'g'), `${fn}($1, $2)`);
  // run once more for chained `%`
  if (out.includes('%')) out = out.replace(new RegExp(`(${operand})\\s*%\\s*(${operand})`, 'g'), `${fn}($1, $2)`);
  return out;
}

/** Prefix every variable reference with `$` for PHP (function names and keywords untouched). */
export function phpifyExpr(expr: string, fnNames: Set<string> = new Set()): string {
  let out = ''; let i = 0; let inStr: string | null = null;
  while (i < expr.length) {
    const ch = expr[i]!;
    if (inStr) {
      out += ch;
      if (ch === '\\' && i + 1 < expr.length) { out += expr[i + 1]!; i += 2; continue; }
      if (ch === inStr) inStr = null;
      i++; continue;
    }
    if (ch === '"' || ch === "'") { inStr = ch; out += ch; i++; continue; }
    if (/[A-Za-z_]/.test(ch) && (i === 0 || !/[A-Za-z0-9_$]/.test(expr[i - 1]!))) {
      let j = i; while (j < expr.length && /[A-Za-z0-9_]/.test(expr[j]!)) j++;
      const word = expr.slice(i, j);
      let k = j; while (k < expr.length && /\s/.test(expr[k]!)) k++;
      const isCall = expr[k] === '(';
      const isKeyword = word === 'true' || word === 'false' || word === 'null' || word === 'and' || word === 'or' || word === 'not';
      if (isCall || isKeyword || fnNames.has(word)) out += word;
      else out += `$${word}`;
      i = j; continue;
    }
    out += ch; i++;
  }
  return out;
}

// ── language-specific type mappings ─────────────────────────────────────────
function typeName(lang: CLang, t: DslType): string {
  switch (lang) {
    case 'go': return t === 'number' ? 'float64' : t === 'string' ? 'string' : t === 'boolean' ? 'bool' : 'any';
    case 'rust': return t === 'number' ? 'f64' : t === 'string' ? 'String' : t === 'boolean' ? 'bool' : '()';
    case 'c': return t === 'number' ? 'double' : t === 'string' ? 'const char*' : t === 'boolean' ? 'bool' : 'void';
    case 'cpp': return t === 'number' ? 'double' : t === 'string' ? 'std::string' : t === 'boolean' ? 'bool' : 'void';
    case 'kotlin': return t === 'number' ? 'Double' : t === 'string' ? 'String' : t === 'boolean' ? 'Boolean' : 'Unit';
    case 'dart': return t === 'number' ? 'double' : t === 'string' ? 'String' : t === 'boolean' ? 'bool' : 'void';
    case 'scala': return t === 'number' ? 'Double' : t === 'string' ? 'String' : t === 'boolean' ? 'Boolean' : 'Unit';
    case 'php': return t === 'number' ? 'float' : t === 'string' ? 'string' : t === 'boolean' ? 'bool' : 'void';
    default: return '';
  }
}

function paramTypeName(lang: CLang, t: DslType): string {
  if (lang === 'rust' && t === 'string') return '&str';
  return typeName(lang, t);
}

function signatureParams(lang: CLang, fn: IrFunctionNode): string {
  const parts = fn.parameters.map(p => {
    const t = normDslType(p.paramType);
    const tn = paramTypeName(lang, t);
    switch (lang) {
      case 'go': return `${p.name} ${tn}`;
      case 'rust': return `${p.name}: ${tn}`;
      case 'c': return `${tn} ${p.name}`;
      case 'cpp': return `${tn} ${p.name}`;
      case 'kotlin': return `${p.name}: ${tn}`;
      case 'dart': return `${tn} ${p.name}`;
      case 'scala': return `${p.name}: ${tn}`;
      case 'php': return `${tn} $${p.name}`;
      case 'ruby': return p.name;
      case 'awk': return p.name;
    }
  });
  return parts.join(', ');
}

function signatureReturn(lang: CLang, ret: DslType): string {
  if (ret === 'void') {
    if (lang === 'rust') return '';
    if (lang === 'kotlin') return ': Unit';
    if (lang === 'scala') return ': Unit';
    return '';
  }
  const tn = typeName(lang, ret);
  switch (lang) {
    case 'go': return ` ${tn}`;
    case 'rust': return ` -> ${tn}`;
    case 'c': return ` ${tn}`;
    case 'cpp': return ` ${tn}`;
    case 'kotlin': return `: ${tn}`;
    case 'dart': return ` ${tn}`;
    case 'scala': return `: ${tn}`;
    case 'php': return `: ${tn}`;
    default: return '';
  }
}

function functionHeader(lang: CLang, fn: IrFunctionNode, ret: DslType): string {
  const params = signatureParams(lang, fn);
  const retTxt = signatureReturn(lang, ret);
  switch (lang) {
    case 'go': return `func ${fn.name}(${params})${retTxt} {`;
    case 'rust': return `pub fn ${fn.name}(${params})${retTxt} {`;
    case 'c':
    case 'cpp':
    case 'dart': return `${ret === 'void' ? 'void' : retTxt.trim()} ${fn.name}(${params}) {`;
    case 'kotlin': return `fun ${fn.name}(${params})${retTxt} {`;
    case 'scala': return `def ${fn.name}(${params})${retTxt} = {`;
    case 'php': return `function ${fn.name}(${params})${retTxt} {`;
    case 'ruby': return `def ${fn.name}(${params})`;
    case 'awk': return `function ${fn.name}(${params}) {`;
  }
}

// ── main generator ──────────────────────────────────────────────────────────
export function generateCFamily(ir: IrBuildResult, lang: CLang): string {
  if (ir.diagnostics.some(d => d.severity === 'error')) {
    throw new Error(`Cannot generate ${lang} code from IR with errors`);
  }
  const fns = ir.program.nodes.filter((n): n is IrFunctionNode => n.type === 'function');
  const fnRet = new Map<string, DslType>();
  const fnParams = new Map<string, DslType[]>();
  for (const fn of fns) {
    fnRet.set(fn.name, normDslType(fn.returnType));
    fnParams.set(fn.name, fn.parameters.map(p => normDslType(p.paramType)));
  }

  const fnChunks = fns.map(fn => renderFunction(lang, fn, fnRet, fnParams));
  let header = renderHeader(lang);
  if (lang === 'go' && fnChunks.some(c => c.includes('math.Mod('))) header = 'package main\n\nimport "math"\n\n';
  const footer = renderFooter(lang);
  return `${header}${fnChunks.join('\n\n')}\n${footer}`;
}

function renderHeader(lang: CLang): string {
  switch (lang) {
    case 'go': return 'package main\n\n';
    case 'c': return '#include <stdio.h>\n#include <stdlib.h>\n#include <string.h>\n#include <stdbool.h>\n#include <math.h>\n\nstatic char* tmc_cat(const char* a, const char* b);\n\n';
    case 'cpp': return '#include <iostream>\n#include <string>\n#include <cmath>\n\n';
    case 'php': return '<?php\n';
    default: return '';
  }
}

function renderFooter(lang: CLang): string {
  if (lang === 'c') {
    // String concatenation helper appended after the user functions; user functions
    // are indexed as F1..Fn, helpers stay at the tail.
    return '\nstatic char* tmc_cat(const char* a, const char* b) {\n    size_t la = strlen(a);\n    size_t lb = strlen(b);\n    char* r = (char*)malloc(la + lb + 1);\n    memcpy(r, a, la);\n    memcpy(r + la, b, lb);\n    r[la + lb] = \'\\0\';\n    return r;\n}\n';
  }
  return '';
}

function renderFunction(lang: CLang, fn: IrFunctionNode, fnRet: Map<string, DslType>, fnParams: Map<string, DslType[]>): string {
  const ret = normDslType(fn.returnType);
  const ctx: ExprCtx = { vars: new Map(), fnRet, fnParams, declaredRustStringVars: new Set() };
  for (const p of fn.parameters) ctx.vars.set(p.name, normDslType(p.paramType));
  const body: string[] = [];
  const items = fn.bodyItems ?? [];
  for (const item of items) {
    body.push(...renderItem(lang, item, ret, ctx, 1));
  }
  if (lang === 'ruby') {
    const lines = [functionHeader(lang, fn, ret), ...body.map(l => (l ? `  ${l}` : l)), 'end'];
    return lines.join('\n');
  }
  if (lang === 'awk') {
    // Each awk function receives its local variables as extra parameters (awk makes
    // all parameters local). Collect variable names from `var` items and loops.
    const locals: string[] = [];
    for (const it of items) {
      if (it.kind === 'variable' && !locals.includes(it.name)) locals.push(it.name);
      if (it.kind === 'for') {
        const lv = it.init.split('=')[0]!.trim();
        if (lv && !locals.includes(lv)) locals.push(lv);
      }
    }
    const params = signatureParams(lang, fn);
    const allParams = locals.length ? `${params}${params ? ', ' : ''}${locals.join(', ')}` : params;
    const header = `function ${fn.name}(${allParams}) {`;
    const lines = [header, ...body.map(l => (l ? `  ${l}` : l)), '}'];
    return lines.join('\n');
  }
  const header = functionHeader(lang, fn, ret);
  const lines = [header, ...body, '}'];
  return lines.join('\n');
}

function pad(indent: number): string {
  return '  '.repeat(indent);
}

/** Kotlin/Scala reserve `val`; escape template variable names that collide. */
function vname(lang: CLang, name: string): string {
  if ((lang === 'kotlin' || lang === 'scala') && name === 'val') return 'v_val';
  return name;
}

function renderItem(lang: CLang, item: IrFunctionBodyItem, ret: DslType, ctx: ExprCtx, indent: number): string[] {
  const p = pad(indent);
  const semi = lang === 'rust' || lang === 'c' || lang === 'cpp' || lang === 'dart' || lang === 'php';
  switch (item.kind) {
    case 'statement':
      return [`${p}${trStmt(lang, item.value, ret, ctx)}`];
    case 'variable': {
      const type: DslType = item.varType ? normDslType(item.varType) : inferType(item.value, ctx);
      const first = !ctx.vars.has(item.name);
      const vn = vname(lang, item.name);
      let value = trExpr(lang, item.value, type, ctx);
      if (lang === 'rust' && type === 'string') {
        const atom = stripOuterParens(item.value.trim());
        const owned = /^"/.test(atom) ? false
          : /^format!|^\(if/.test(value) ? true
          : ctx.declaredRustStringVars.has(atom) ? true
          : (parseCall(atom) ? ctx.fnRet.get(parseCall(atom)!.name) === 'string' : false);
        if (!owned) value = `${value}.to_string()`;
      }
      ctx.vars.set(item.name, type);
      if (lang === 'rust' && type === 'string') ctx.declaredRustStringVars.add(item.name);
      if (first) {
        switch (lang) {
          case 'go': return [`${p}var ${vn} ${typeName(lang, type)} = ${value}`];
          case 'rust': return [`${p}let mut ${vn}: ${typeName(lang, type)} = ${value};`];
          case 'c':
          case 'cpp':
          case 'dart': return [`${p}${typeName(lang, type)} ${vn} = ${value};`];
          case 'kotlin': return [`${p}var ${vn}: ${typeName(lang, type)} = ${value}`];
          case 'scala': return [`${p}var ${vn}: ${typeName(lang, type)} = ${value}`];
          case 'php': return [`${p}$${vn} = ${value};`];
          case 'ruby': return [`${p}${vn} = ${value}`];
          case 'awk': return [`${p}${vn} = ${value}`];
        }
      }
      switch (lang) {
        case 'go':
        case 'kotlin':
        case 'scala':
        case 'ruby': return [`${p}${vn} = ${value}`];
        case 'php': return [`${p}$${vn} = ${value};`];
        case 'awk': return [`${p}${vn} = ${value}`];
        default: return [`${p}${vn} = ${value}${semi ? ';' : ''}`];
      }
    }
    case 'if': {
      const cond = trExpr(lang, item.condition, 'boolean', ctx);
      const thenLines = trStmt(lang, item.body, ret, ctx).split('\n');
      const elseLines = item.elseBody ? trStmt(lang, item.elseBody, ret, ctx).split('\n') : [];
      if (lang === 'ruby') {
        const out = [`${p}if ${cond}`, ...thenLines.map(l => `${p}  ${l}`)];
        if (elseLines.length) out.push(`${p}else`, ...elseLines.map(l => `${p}  ${l}`));
        out.push(`${p}end`);
        return out;
      }
      const condTxt = (lang === 'go' || lang === 'rust' || lang === 'awk' || lang === 'scala' || lang === 'kotlin') ? cond : `(${cond})`;
      const kw = (lang === 'awk' || lang === 'php') ? `if (${cond}) {` : `if (${condTxt}) {`;
      const out = [`${p}${kw}`, ...thenLines.map(l => `${p}  ${l}`)];
      if (elseLines.length) {
        out.push(`${p}} else {`, ...elseLines.map(l => `${p}  ${l}`));
      }
      out.push(`${p}}`);
      return out;
    }
    case 'for': {
      const m = /^([A-Za-z_]\w*)\s*=\s*(.+)$/.exec(item.init.trim());
      const loopVar = m ? m[1]! : 'i';
      const initExpr = m ? m[2]! : item.init;
      const initT = trExpr(lang, initExpr, 'number', ctx);
      const cond = trExpr(lang, item.condition, 'boolean', ctx);
      const upd = trUpdate(lang, loopVar, item.update, ctx);
      const wasDeclared = ctx.vars.has(loopVar);
      ctx.vars.set(loopVar, 'number');
      const bodyLines = item.body.flatMap(st => trStmt(lang, st, ret, ctx).split('\n'));
      const ind = `${p}  `;
      switch (lang) {
        case 'go': {
          if (wasDeclared) return [`${p}for ${loopVar} = ${initT}; ${cond}; ${upd} {`, ...bodyLines.map(l => `${ind}${l}`), `${p}}`];
          return [`${p}for ${loopVar} := float64(${initT}); ${cond}; ${upd} {`, ...bodyLines.map(l => `${ind}${l}`), `${p}}`];
        }
        case 'rust': {
          const initLine = wasDeclared ? `${p}${loopVar} = ${initT};` : `${p}let mut ${loopVar}: f64 = ${initT};`;
          return [initLine, `${p}while ${cond} {`, ...bodyLines.map(l => `${ind}${l}`), `${ind}${upd};`, `${p}}`];
        }
        case 'kotlin': {
          const initLine = wasDeclared ? `${p}${loopVar} = ${initT}` : `${p}var ${loopVar}: Double = ${initT}`;
          return [initLine, `${p}while (${cond}) {`, ...bodyLines.map(l => `${ind}${l}`), `${ind}${upd}`, `${p}}`];
        }
        case 'scala': {
          const initLine = wasDeclared ? `${p}${loopVar} = ${initT}` : `${p}var ${loopVar}: Double = ${initT}`;
          return [initLine, `${p}while (${cond}) {`, ...bodyLines.map(l => `${ind}${l}`), `${ind}${upd}`, `${p}}`];
        }
        case 'ruby': {
          return [`${p}${loopVar} = ${initT}`, `${p}while ${cond}`, ...bodyLines.map(l => `${ind}${l}`), `${ind}${upd}`, `${p}end`];
        }
        case 'php': {
          return [`${p}for ($${loopVar} = ${initT}; ${cond}; ${upd}) {`, ...bodyLines.map(l => `${ind}${l}`), `${p}}`];
        }
        case 'awk': {
          return [`${p}for (${loopVar} = ${initT}; ${cond}; ${upd}) {`, ...bodyLines.map(l => `${ind}${l}`), `${p}}`];
        }
        default: {
          const initDecl = wasDeclared ? `${loopVar} = ${initT}` : `double ${loopVar} = ${initT}`;
          return [`${p}for (${initDecl}; ${cond}; ${upd}) {`, ...bodyLines.map(l => `${ind}${l}`), `${p}}`];
        }
      }
    }
    case 'return': {
      const exprT = trExpr(lang, item.expression, ret === 'void' ? undefined : ret, ctx);
      switch (lang) {
        case 'go': return [`${p}return${exprT ? ' ' + exprT : ''}`];
        case 'rust': return [`${p}return${exprT ? ' ' + exprT : ''};`];
        case 'c':
        case 'cpp':
        case 'dart':
        case 'php': return [`${p}return${exprT ? ' ' + exprT : ''};`];
        case 'kotlin':
        case 'scala': return [`${p}return${exprT ? ' ' + exprT : ''}`];
        case 'ruby':
        case 'awk': return [`${p}return${exprT ? ' ' + exprT : ''}`];
      }
    }
  }
}

function trUpdate(lang: CLang, loopVar: string, update: string, ctx: ExprCtx): string {
  const u = update.trim();
  let op: string | null = null; let val = '';
  let m = /^([A-Za-z_]\w*)\s*(\+=|-=)\s*(.+)$/.exec(u);
  if (m) { op = m[2]!; val = trExpr(lang, m[3]!, 'number', ctx); }
  else if (new RegExp(`^${loopVar}\\s*\\+\\+$`).test(u)) { op = '+='; val = '1'; }
  else if (new RegExp(`^${loopVar}\\s*--$`).test(u)) { op = '-='; val = '1'; }
  else {
    m = new RegExp(`^${loopVar}\\s*=\\s*${loopVar}\\s*([+-])\\s*(.+)$`).exec(u);
    if (m) { op = m[1] === '+' ? '+=' : '-='; val = trExpr(lang, m[2]!, 'number', ctx); }
    else {
      const eq = /^[A-Za-z_]\w*\s*=\s*(.+)$/.exec(u);
      if (eq) { op = '='; val = trExpr(lang, eq[1]!, 'number', ctx); }
    }
  }
  if (!op) return `${loopVar} += 1`;
  const name = lang === 'php' ? `$${loopVar}` : vname(lang, loopVar);
  return `${name} ${op} ${val}`;
}

function trStmt(lang: CLang, stmt: string, ret: DslType, ctx: ExprCtx): string {
  const s = stmt.trim();
  if (/^return(\s|$)/.test(s)) {
    const expr = s.replace(/^return\s*/, '');
    if (lang === 'rust' && ret === 'void') return 'return;';
    const v = expr ? trExpr(lang, expr, ret === 'void' ? undefined : ret, ctx) : '';
    switch (lang) {
      case 'go': return `return${v ? ' ' + v : ''}`;
      case 'rust': return `return${v ? ' ' + v : ''};`;
      case 'c':
      case 'cpp':
      case 'dart':
      case 'php': return `return${v ? ' ' + v : ''};`;
      case 'kotlin':
      case 'scala':
      case 'ruby':
      case 'awk': return `return${v ? ' ' + v : ''}`;
    }
  }
  let m = /^([A-Za-z_]\w*)\s*(\+=|-=)\s*(.+)$/.exec(s);
  if (m) {
    const rhs = trExpr(lang, m[3]!, 'number', ctx);
    const name = lang === 'php' ? `$${m[1]!}` : vname(lang, m[1]!);
    const term = lang === 'php' || lang === 'rust' || lang === 'c' || lang === 'cpp' || lang === 'dart' ? ';' : '';
    return `${name} ${m[2]!} ${rhs}${term}`;
  }
  m = /^([A-Za-z_]\w*)\s*=\s*([^=].*)$/.exec(s);
  if (m && !/==/.test(s)) {
    const name = m[1]!;
    const type = ctx.vars.get(name) ?? inferType(m[2]!, ctx);
    const rhs = trExpr(lang, m[2]!, type, ctx);
    const lhs = lang === 'php' ? `$${name}` : vname(lang, name);
    const term = lang === 'php' || lang === 'rust' || lang === 'c' || lang === 'cpp' || lang === 'dart' ? ';' : '';
    return `${lhs} = ${rhs}${term}`;
  }
  // Generic expression statement.
  return trExpr(lang, s, undefined, ctx);
}

export function trExpr(lang: CLang, expr: string, forceType: DslType | undefined, ctx: ExprCtx): string {
  let e = stripOuterParens(expr.trim());
  if (!e) return e;
  const type: DslType = forceType ?? inferType(e, ctx);

  // ternary at top level
  const tern = splitTernary(e);
  if (tern) {
    const cond = trExpr(lang, tern[0], 'boolean', ctx);
    const a = trExpr(lang, tern[1], type, ctx);
    const b = trExpr(lang, tern[2], type, ctx);
    if (lang === 'rust') return `(if ${cond} { ${a} } else { ${b} })`;
    if (lang === 'kotlin') return `(if (${cond}) ${a} else ${b})`;
    if (lang === 'scala') return `(if (${cond}) ${a} else ${b})`;
    if (lang === 'awk') return `(${cond} ? ${a} : ${b})`;
    return `(${cond} ? ${a} : ${b})`;
  }

  if (type === 'string') {
    const parts = splitTopLevel(e, '+');
    if (parts.length > 1) {
      const trParts = parts.map(p => trExpr(lang, p, 'string', ctx));
      if (lang === 'rust') {
        return `format!(${JSON.stringify(trParts.map(() => '{}').join(''))}, ${trParts.join(', ')})`;
      }
      if (lang === 'php') return trParts.join(' . ');
      if (lang === 'awk') return trParts.join(' ');
      if (lang === 'c') return trParts.reduce((acc, p) => (acc === null ? p : `tmc_cat(${acc}, ${p})`), null as string | null) ?? '""';
      return trParts.join(' + ');
    }
  }

  // function call at top level
  const call = parseCall(e);
  if (call && ctx.fnRet.has(call.name)) {
    const ptypes = ctx.fnParams.get(call.name) ?? [];
    const args = call.args.map((a, i) => {
      const pt = ptypes[i] ?? inferType(a, ctx);
      let t = trExpr(lang, a, pt, ctx);
      if (lang === 'rust' && pt === 'string') {
        // &str parameters: borrow owned Strings; literals/&str params pass through
        const atom = stripOuterParens(a.trim());
        const isOwned = ctx.declaredRustStringVars.has(atom) || /^format!|^\(if/.test(t) || (parseCall(atom) && ctx.fnRet.get(parseCall(atom)!.name) === 'string');
        if (isOwned && !/^"\s*"$/.test(atom)) t = `&${t}`;
      }
      return t;
    });
    return `${call.name}(${args.join(', ')})`;
  }

  // token-level rewrite
  return adaptExpr(lang, e, new Set(ctx.fnRet.keys()));
}

/** Token-level expression adaptation shared by codegen and opcode patch application. */
export function adaptExpr(lang: CLang, expr: string, fnNames: Set<string> = new Set()): string {
  let out = expr;
  if (lang === 'go' || lang === 'c' || lang === 'cpp') out = modTransform(out, lang === 'go' ? 'math.Mod' : 'fmod');
  if (lang === 'rust' || lang === 'kotlin' || lang === 'scala') out = numericLiteralsToFloat(out);
  else if (lang === 'php') out = phpifyExpr(out, fnNames);
  if (lang === 'kotlin' || lang === 'scala') out = out.replace(/\bval\b/g, 'v_val');
  else if (lang === 'awk') {
    out = out.replace(/\btrue\b/g, '1').replace(/\bfalse\b/g, '0');
  }
  return out;
}

// convenience wrappers used by the generator index / tests
export function generateGoCode(ir: IrBuildResult): string { return generateCFamily(ir, 'go'); }
export function generateRust(ir: IrBuildResult): string { return generateCFamily(ir, 'rust'); }
export function generateC(ir: IrBuildResult): string { return generateCFamily(ir, 'c'); }
export function generateCpp(ir: IrBuildResult): string { return generateCFamily(ir, 'cpp'); }
export function generateKotlin(ir: IrBuildResult): string { return generateCFamily(ir, 'kotlin'); }
export function generatePhp(ir: IrBuildResult): string { return generateCFamily(ir, 'php'); }
export function generateRuby(ir: IrBuildResult): string { return generateCFamily(ir, 'ruby'); }
export function generateDart(ir: IrBuildResult): string { return generateCFamily(ir, 'dart'); }
export function generateScala(ir: IrBuildResult): string { return generateCFamily(ir, 'scala'); }
export function generateAwk(ir: IrBuildResult): string { return generateCFamily(ir, 'awk'); }
