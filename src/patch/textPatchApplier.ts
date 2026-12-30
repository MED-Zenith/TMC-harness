/**
 * Text-based Patch Applier for HTML and CSS files
 *
 * Since ts-morph can't handle HTML/CSS, this module provides
 * line-based text manipulation for applying opcode patches
 * to HTML and CSS source files.
 *
 * Supported operations:
 *   - update_node: Update attribute values, text content, CSS properties
 *   - insert_node: Insert new HTML elements or CSS rules
 *   - delete_node: Remove HTML elements or CSS rules
 *   - update_function: Update CSS rule properties or HTML element attributes
 */

import * as path from 'path';
import { promises as fs } from 'fs';
import { adaptExpr } from '../generator/cFamily.js';
import type {
  OpcodePatch,
  OpcodePatchDiagnostic,
  OpcodePatchPlan,
  InsertNodePatch,
  UpdateNodePatch,
  UpdateFunctionPatch,
  InsertStatementPatch,
  ReplaceFnPatch,
} from './opcodePatchTypes.js';
import type {
  AgentSymbolEntry,
  AgentNodeEntry,
} from '../indexer/agentAliasTypes.js';

// ── HTML Patch Application ────────────────────────────────────────────────

export function applyHtmlPatch(
  lines: string[],
  patch: OpcodePatch,
  plan: OpcodePatchPlan,
  nodeByAlias: Map<string, AgentNodeEntry>,
  symbolByAlias: Map<string, AgentSymbolEntry>,
): OpcodePatchDiagnostic | null {

  // ── update_node: update an attribute or text ──────────────────────────
  if (patch.kind === 'update_node') {
    const p = patch as UpdateNodePatch;
    const node = nodeByAlias.get(p.target);
    if (!node) {
      return { code: 'UNKNOWN_ALIAS', message: p.target, severity: 'error' };
    }
    const lineIdx = node.position.startLine - 1;
    if (lineIdx < 0 || lineIdx >= lines.length) {
      return { code: 'NODE_NOT_FOUND', message: `Line ${node.position.startLine} out of range`, severity: 'error' };
    }

    if (node.kind === 'html-attr') {
      // Update attribute value: find attr="old" and replace with attr="new"
      const attrName = node.description.split('=')[0]?.replace(/"/g, '').trim();
      if (!attrName) {
        return { code: 'INVALID_NODE', message: 'Cannot determine attribute name', severity: 'error' };
      }

      const newValue = Object.values(p.changes)[0];
      if (!newValue) {
        return { code: 'MISSING_VALUE', message: 'No value provided for attribute update', severity: 'error' };
      }

      const line = lines[lineIdx]!;
      // Match attr="value" or attr='value'
      const attrRegex = new RegExp(`(${attrName}\\s*=\\s*)(?:"[^"]*"|'[^']*')`, 'i');
      if (attrRegex.test(line)) {
        lines[lineIdx] = line.replace(attrRegex, `$1"${newValue}"`);
        return null;
      }

      return { code: 'ATTR_NOT_FOUND', message: `Attribute '${attrName}' not found on line ${node.position.startLine}`, severity: 'error' };
    }

    if (node.kind === 'html-text') {
      // Update text content between tags
      const newText = Object.values(p.changes)[0];
      if (!newText) {
        return { code: 'MISSING_VALUE', message: 'No value for text update', severity: 'error' };
      }

      const line = lines[lineIdx]!;
      // Replace text between > and <
      const textRegex = /(>[^<]*<)/;
      if (textRegex.test(line)) {
        lines[lineIdx] = line.replace(textRegex, `>${newText}<`);
        return null;
      }

      return { code: 'TEXT_NOT_FOUND', message: `Text content not found on line ${node.position.startLine}`, severity: 'error' };
    }

    return { code: 'UNSUPPORTED_NODE_KIND', message: `Cannot update HTML node kind: ${node.kind}`, severity: 'error' };
  }

  // ── update_function: update element attributes ────────────────────────
  if (patch.kind === 'update_function') {
    const p = patch as UpdateFunctionPatch;
    const sym = symbolByAlias.get(p.target);
    if (!sym) {
      return { code: 'UNKNOWN_ALIAS', message: p.target, severity: 'error' };
    }
    const lineIdx = sym.position.startLine - 1;
    if (lineIdx < 0 || lineIdx >= lines.length) {
      return { code: 'SYMBOL_NOT_FOUND', message: `Line ${sym.position.startLine} out of range`, severity: 'error' };
    }

    let line = lines[lineIdx]!;

    for (const [key, value] of Object.entries(p.changes)) {
      if (key === 'text') {
        // Update inner text
        const textRegex = /(>[^<]*<)/;
        if (textRegex.test(line)) {
          line = line.replace(textRegex, `>${value}<`);
        }
      } else if (key === 'tag') {
        // Rename tag
        const tagRegex = /<([a-zA-Z][a-zA-Z0-9-]*)/;
        line = line.replace(tagRegex, `<${value}`);
        // Also update closing tag if on same line
        const closeRegex = new RegExp(`</${sym.name.replace(/[<>#.]/g, '')}\\s*>`, 'i');
        line = line.replace(closeRegex, `</${value}>`);
      } else {
        // Add/update attribute
        const attrRegex = new RegExp(`(${key}\\s*=\\s*)(?:"[^"]*"|'[^']*')`, 'i');
        if (attrRegex.test(line)) {
          line = line.replace(attrRegex, `$1"${value}"`);
        } else {
          // Add new attribute before the closing >
          line = line.replace(/(\/?>)/, ` ${key}="${value}"$1`);
        }
      }
    }

    lines[lineIdx] = line;
    return null;
  }

  // ── delete_node: Remove an element ────────────────────────────────────
  if (patch.kind === 'delete_node') {
    const node = nodeByAlias.get(patch.target);
    const sym = symbolByAlias.get(patch.target);
    const target = node ?? sym;
    if (!target) {
      return { code: 'UNKNOWN_ALIAS', message: patch.target, severity: 'error' };
    }

    const startIdx = target.position.startLine - 1;
    const endIdx = target.position.endLine - 1;

    if (startIdx >= 0 && endIdx < lines.length) {
      for (let i = startIdx; i <= endIdx; i++) {
        lines[i] = '';
      }
      return null;
    }

    return { code: 'LINE_RANGE_ERROR', message: `Lines ${target.position.startLine}-${target.position.endLine} out of range`, severity: 'error' };
  }

  // ── insert_statement: Insert raw HTML ─────────────────────────────────
  if (patch.kind === 'insert_statement') {
    const sym = symbolByAlias.get(patch.target);
    if (!sym) {
      return { code: 'UNKNOWN_ALIAS', message: patch.target, severity: 'error' };
    }

    const insertIdx = sym.position.endLine - 1;
    if (insertIdx >= 0 && insertIdx < lines.length) {
      lines.splice(insertIdx, 0, `  ${patch.statement}`);
      return null;
    }

    return { code: 'LINE_RANGE_ERROR', message: `Insert line ${sym.position.endLine} out of range`, severity: 'error' };
  }

  return { code: 'UNSUPPORTED_OPERATION', message: `Unsupported patch kind for HTML: ${patch.kind}`, severity: 'error' };
}

// ── CSS Patch Application ─────────────────────────────────────────────────

export function applyCssPatch(
  lines: string[],
  patch: OpcodePatch,
  plan: OpcodePatchPlan,
  nodeByAlias: Map<string, AgentNodeEntry>,
  symbolByAlias: Map<string, AgentSymbolEntry>,
): OpcodePatchDiagnostic | null {

  // ── update_node: update a CSS property ────────────────────────────────
  if (patch.kind === 'update_node') {
    const p = patch as UpdateNodePatch;
    const node = nodeByAlias.get(p.target);
    if (!node) {
      return { code: 'UNKNOWN_ALIAS', message: p.target, severity: 'error' };
    }

    if (node.kind === 'css-property') {
      const lineIdx = node.position.startLine - 1;
      if (lineIdx < 0 || lineIdx >= lines.length) {
        return { code: 'NODE_NOT_FOUND', message: `Line ${node.position.startLine} out of range`, severity: 'error' };
      }

      const line = lines[lineIdx]!;
      const propName = node.description.split(':')[0]?.trim();

      if (p.changes['value']) {
        // Update the property value
        const propRegex = new RegExp(`(${propName}\\s*:\\s*)([^;]+)(;?)`, 'i');
        if (propRegex.test(line)) {
          lines[lineIdx] = line.replace(propRegex, `$1${p.changes['value']}$3`);
          return null;
        }
        return { code: 'PROPERTY_NOT_FOUND', message: `Property '${propName}' not found on line`, severity: 'error' };
      }

      if (p.changes['name']) {
        // Rename the property
        const propRegex = new RegExp(`${propName}(\\s*:)`, 'i');
        if (propRegex.test(line)) {
          lines[lineIdx] = line.replace(propRegex, `${p.changes['name']}$1`);
          return null;
        }
      }

      return { code: 'MISSING_VALUE', message: 'No value or name key in changes', severity: 'error' };
    }

    return { code: 'UNSUPPORTED_NODE_KIND', message: `Cannot update CSS node kind: ${node.kind}`, severity: 'error' };
  }

  // ── update_function: update a CSS rule (selector rename or add properties) ───
  if (patch.kind === 'update_function') {
    const p = patch as UpdateFunctionPatch;
    const sym = symbolByAlias.get(p.target);
    if (!sym) {
      return { code: 'UNKNOWN_ALIAS', message: p.target, severity: 'error' };
    }
    const lineIdx = sym.position.startLine - 1;
    if (lineIdx < 0 || lineIdx >= lines.length) {
      return { code: 'SYMBOL_NOT_FOUND', message: `Line ${sym.position.startLine} out of range`, severity: 'error' };
    }

    if (p.changes['selector']) {
      // Rename selector
      const line = lines[lineIdx]!;
      const oldSelector = sym.name;
      if (line.includes(oldSelector)) {
        lines[lineIdx] = line.replace(oldSelector, p.changes['selector']);
        return null;
      }
    }

    // Add new properties: insert before closing brace
    const endIdx = sym.position.endLine - 1;
    for (const [key, value] of Object.entries(p.changes)) {
      if (key === 'selector') continue;
      // Check if property already exists
      let found = false;
      for (let i = lineIdx; i <= endIdx && i < lines.length; i++) {
        const propRegex = new RegExp(`(${key}\\s*:\\s*)([^;]+)(;?)`, 'i');
        if (propRegex.test(lines[i]!)) {
          lines[i] = lines[i]!.replace(propRegex, `$1${value}$3`);
          found = true;
          break;
        }
      }
      if (!found) {
        // Insert before closing brace
        if (endIdx >= 0 && endIdx < lines.length) {
          lines.splice(endIdx, 0, `  ${key}: ${value};`);
        }
      }
    }

    return null;
  }

  // ── delete_node: Remove a CSS rule or property ────────────────────────
  if (patch.kind === 'delete_node') {
    const node = nodeByAlias.get(patch.target);
    const sym = symbolByAlias.get(patch.target);
    const target = node ?? sym;
    if (!target) {
      return { code: 'UNKNOWN_ALIAS', message: patch.target, severity: 'error' };
    }

    const startIdx = target.position.startLine - 1;
    const endIdx = target.position.endLine - 1;

    if (startIdx >= 0 && endIdx < lines.length) {
      for (let i = startIdx; i <= endIdx; i++) {
        lines[i] = '';
      }
      return null;
    }

    return { code: 'LINE_RANGE_ERROR', message: `Lines out of range`, severity: 'error' };
  }

  // ── insert_statement: Insert raw CSS ──────────────────────────────────
  if (patch.kind === 'insert_statement') {
    const sym = symbolByAlias.get(patch.target);
    if (!sym) {
      return { code: 'UNKNOWN_ALIAS', message: patch.target, severity: 'error' };
    }

    const insertIdx = sym.position.endLine - 1;
    if (insertIdx >= 0 && insertIdx < lines.length) {
      lines.splice(insertIdx, 0, `  ${patch.statement}`);
      return null;
    }

    return { code: 'LINE_RANGE_ERROR', message: `Insert line out of range`, severity: 'error' };
  }

  return { code: 'UNSUPPORTED_OPERATION', message: `Unsupported patch kind for CSS: ${patch.kind}`, severity: 'error' };
}

// ── Python Patch Application ──────────────────────────────────────────────

export function applyPythonPatch(
  lines: string[],
  patch: OpcodePatch,
  plan: OpcodePatchPlan,
  nodeByAlias: Map<string, AgentNodeEntry>,
  symbolByAlias: Map<string, AgentSymbolEntry>,
): OpcodePatchDiagnostic | null {
  
  if (patch.kind === 'update_node') {
    const p = patch as UpdateNodePatch;
    const node = nodeByAlias.get(p.target);
    if (!node) return { code: 'UNKNOWN_ALIAS', message: p.target, severity: 'error' };
    
    const lineIdx = node.position.startLine - 1;
    if (lineIdx < 0 || lineIdx >= lines.length) return { code: 'NODE_NOT_FOUND', message: 'Line out of range', severity: 'error' };
    
    const line = lines[lineIdx]!;
    const indentMatch = line.match(/^(\s*)/);
    const indentStr = indentMatch ? indentMatch[1]! : '';

    if ('expr' in p.changes) {
      if (node.kind === 'return') {
        lines[lineIdx] = `${indentStr}return ${p.changes['expr']}`;
        return null;
      } else if (node.kind === 'variable') {
        const vName = node.description.replace('var ', '').trim();
        lines[lineIdx] = `${indentStr}${vName} = ${p.changes['expr']}`;
        return null;
      }
    } else if ('init' in p.changes && node.kind === 'loop') {
      // Very basic implementation: just replace the line but keep indent
      lines[lineIdx] = `${indentStr}${p.changes['init']}`;
      return null;
    } else if ('cond' in p.changes && node.kind === 'if') {
      const cond = p.changes['cond'].trim();
      if (!cond) return { code: 'MISSING_VALUE', message: 'cond is empty', severity: 'error' };
      lines[lineIdx] = `${indentStr}if ${cond}:`;
      return null;
    }
  } else if (patch.kind === 'insert_node') {
    const sym = symbolByAlias.get(patch.target);
    if (!sym) return { code: 'UNKNOWN_ALIAS', message: patch.target, severity: 'error' };

    const p = patch as InsertNodePatch;
    const startIdx = sym.position.startLine - 1;
    const funcIndent = lines[startIdx]?.match(/^(\s*)/)?.[1] || '';
    const bodyIndent = funcIndent + '    ';

    if (p.nodeKind === 'if') {
      const cond = p.fields['cond'];
      const body = p.fields['body'];
      if (!cond || !body) {
        return { code: 'MISSING_VALUE', message: 'Python if insert requires cond and body', severity: 'error' };
      }

      lines.splice(startIdx + 1, 0, `${bodyIndent}if ${cond}:`, `${bodyIndent}    ${body}`);
      return null;
    }

    if (p.nodeKind === 'return') {
      const expr = normalizePythonReturnExpression(p.fields['expr'] ?? p.fields['body'] ?? '');
      if (!expr) {
        return { code: 'MISSING_VALUE', message: 'Python return insert requires expr', severity: 'error' };
      }

      const insertIdx = findPythonReturnInsertIndex(lines, sym);
      lines.splice(insertIdx, 0, `${bodyIndent}return ${expr}`);
      return null;
    }
  } else if (patch.kind === 'delete_node') {
    const node = nodeByAlias.get(patch.target);
    if (node) {
      let last = deleteBlockEnd(lines, node);
      for (let i = node.position.startLine - 1; i <= last; i++) {
        lines[i] = (null as unknown as string); // Will be filtered out
      }
      return null;
    }
  } else if (patch.kind === 'insert_statement') {
    const p = patch as InsertStatementPatch;
    const sym = symbolByAlias.get(p.target);
    if (!sym) return { code: 'UNKNOWN_ALIAS', message: p.target, severity: 'error' };
    const stmt = p.statement.trim();
    if (!stmt) return { code: 'MISSING_VALUE', message: 'statement is empty', severity: 'error' };

    const startIdx = Math.max(sym.position.startLine - 1, 0);
    const bodyIndent = `${lines[startIdx]?.match(/^(\s*)/)?.[1] ?? ''}    `;
    const insertIdx = findPythonReturnInsertIndex(lines, sym);
    lines.splice(insertIdx, 0, `${bodyIndent}${stmt}`);
    return null;
  }

  return { code: 'UNSUPPORTED_OPERATION', message: `Unsupported patch kind for Python: ${patch.kind}`, severity: 'error' };
}

/**
 * End line (0-based) of the node's deletable region. Loop/if block nodes only
 * record their header line, so the indented (Python) or braced (Java/C#) body
 * that belongs to the node must be included for the delete to stay valid.
 */
function deleteBlockEnd(lines: string[], node: AgentNodeEntry): number {
  const first = node.position.startLine - 1;
  const last0 = Math.max(node.position.endLine - 1, first);
  if (node.kind !== 'loop' && node.kind !== 'if') return last0;
  const header = lines[last0] ?? '';
  if (/\bfor\b|if\b.*\{$/.test(header) && header.includes('{')) {
    let depth = 0;
    for (let i = last0; i < lines.length; i++) {
      for (const ch of lines[i]!) {
        if (ch === '{') depth++;
        else if (ch === '}') depth--;
      }
      if (depth <= 0) return i;
    }
    return last0;
  }
  if (/:\s*$/.test(header)) {
    const indent = (header.match(/^(\s*)/)?.[1] ?? '').length;
    let last = last0;
    for (let i = last0 + 1; i < lines.length; i++) {
      const l = lines[i]!;
      if (!l.trim()) continue;
      const ind = (l.match(/^(\s*)/)?.[1] ?? '').length;
      if (ind > indent) last = i;
      else break;
    }
    return last;
  }
  return last0;
}

function normalizePythonReturnExpression(expr: string): string {
  return expr.trim().replace(/^return\s+/i, '').replace(/;$/, '').trim();
}

function findPythonReturnInsertIndex(lines: string[], sym: AgentSymbolEntry): number {
  const startIdx = Math.max(sym.position.startLine - 1, 0);
  const endIdx = Math.min(Math.max(sym.position.endLine - 1, startIdx + 1), lines.length);

  for (let i = endIdx; i > startIdx; i--) {
    const line = lines[i];
    if (line !== undefined && /^\s*return\b/.test(line)) {
      return i;
    }
  }

  return Math.min(startIdx + 1, lines.length);
}

// ── Java / C# Patch Application ───────────────────────────────────────────

function normalizeJvmExpression(expr: string): string {
  return expr.trim().replace(/^return\s+/i, '').replace(/;$/, '').trim();
}

function normalizeJvmStatement(stmt: string): string {
  const s = stmt.trim();
  if (!s) return s;
  if (/[;{}]$/.test(s)) return s;
  return `${s};`;
}

function findJvmMethodBodyStart(lines: string[], startIdx: number): number {
  for (let i = startIdx; i < lines.length; i++) {
    if (lines[i]!.includes('{')) return i;
  }
  return -1;
}

function findJvmMethodBodyEnd(lines: string[], startIdx: number, fallbackEnd: number): number {
  let depth = 0;
  for (let i = startIdx; i < lines.length; i++) {
    for (const ch of lines[i]!) {
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
    }
    if (depth <= 0) return i;
  }
  return Math.min(fallbackEnd, lines.length - 1);
}

function findJvmReturnInsertIndex(lines: string[], bodyStart: number, bodyEnd: number): number {
  for (let i = bodyEnd; i > bodyStart; i--) {
    const line = lines[i];
    if (line !== undefined && /^\s*return\b/.test(line)) return i;
  }
  return bodyEnd;
}

export function applyJvmPatch(
  lines: string[],
  patch: OpcodePatch,
  plan: OpcodePatchPlan,
  nodeByAlias: Map<string, AgentNodeEntry>,
  symbolByAlias: Map<string, AgentSymbolEntry>,
): OpcodePatchDiagnostic | null {

  if (patch.kind === 'update_node') {
    const p = patch as UpdateNodePatch;
    const node = nodeByAlias.get(p.target);
    if (!node) return { code: 'UNKNOWN_ALIAS', message: p.target, severity: 'error' };

    const lineIdx = node.position.startLine - 1;
    if (lineIdx < 0 || lineIdx >= lines.length) return { code: 'NODE_NOT_FOUND', message: 'Line out of range', severity: 'error' };

    const line = lines[lineIdx]!;
    const indentStr = line.match(/^(\s*)/)?.[1] ?? '';

    if ('expr' in p.changes) {
      const expr = normalizeJvmExpression(p.changes['expr']);
      if (!expr) return { code: 'MISSING_VALUE', message: 'expr is empty', severity: 'error' };
      if (node.kind === 'return') {
        lines[lineIdx] = `${indentStr}return ${expr};`;
        return null;
      }
      if (node.kind === 'variable') {
        const eq = line.indexOf('=');
        if (eq === -1) return { code: 'NODE_NOT_FOUND', message: 'No assignment on target line', severity: 'error' };
        lines[lineIdx] = `${line.slice(0, eq + 1)} ${expr};`;
        return null;
      }
    }
    if ('init' in p.changes && node.kind === 'loop') {
      const init = p.changes['init'].trim();
      lines[lineIdx] = lines[lineIdx]!.replace(/(for\s*\()([^;]*;)/, `$1${init} `);
      return null;
    }
    if ('cond' in p.changes && node.kind === 'if') {
      lines[lineIdx] = lines[lineIdx]!.replace(/if\s*\((.*)\)/, `if (${p.changes['cond']})`);
      return null;
    }
    return { code: 'UNSUPPORTED_OPERATION', message: `Unsupported update for JVM node kind ${node.kind}`, severity: 'error' };
  }

  if (patch.kind === 'update_function') {
    const p = patch as UpdateFunctionPatch;
    const sym = symbolByAlias.get(p.target);
    if (!sym) return { code: 'UNKNOWN_ALIAS', message: p.target, severity: 'error' };
    if (!('ret' in p.changes)) return { code: 'UNSUPPORTED_OPERATION', message: 'update_function requires ret=', severity: 'error' };

    const startIdx = Math.max(sym.position.startLine - 1, 0);
    const bodyStart = findJvmMethodBodyStart(lines, startIdx);
    if (bodyStart === -1) return { code: 'SYMBOL_NOT_FOUND', message: 'Method opening brace not found', severity: 'error' };
    const bodyEnd = findJvmMethodBodyEnd(lines, bodyStart, Math.max(sym.position.endLine - 1, bodyStart));

    for (let i = bodyEnd; i >= bodyStart; i--) {
      const line = lines[i]!;
      if (/^\s*return\b/.test(line)) {
        const indentStr = line.match(/^(\s*)/)?.[1] ?? '';
        lines[i] = `${indentStr}return ${normalizeJvmExpression(p.changes['ret'])};`;
        return null;
      }
    }
    return { code: 'NODE_NOT_FOUND', message: 'No return statement in method', severity: 'error' };
  }

  if (patch.kind === 'insert_node') {
    const p = patch as InsertNodePatch;
    const sym = symbolByAlias.get(patch.target);
    if (!sym) return { code: 'UNKNOWN_ALIAS', message: patch.target, severity: 'error' };

    const startIdx = Math.max(sym.position.startLine - 1, 0);
    const bodyStart = findJvmMethodBodyStart(lines, startIdx);
    if (bodyStart === -1) return { code: 'SYMBOL_NOT_FOUND', message: 'Method opening brace not found', severity: 'error' };
    const bodyEnd = findJvmMethodBodyEnd(lines, bodyStart, Math.max(sym.position.endLine - 1, bodyStart));
    const stmtIndent = `${lines[bodyStart]!.match(/^(\s*)/)?.[1] ?? ''}    `;

    if (p.nodeKind === 'if') {
      const cond = p.fields['cond'];
      const body = (p.fields['body'] ?? '').trim();
      if (!cond || !body) {
        return { code: 'MISSING_VALUE', message: 'JVM if insert requires cond and body', severity: 'error' };
      }
      const insertIdx = bodyStart + 1;
      lines.splice(insertIdx, 0, `${stmtIndent}if (${cond}) {`, `${stmtIndent}    ${normalizeJvmStatement(body)}`, `${stmtIndent}}`);
      return null;
    }

    if (p.nodeKind === 'return') {
      const expr = normalizeJvmExpression(p.fields['expr'] ?? p.fields['body'] ?? '');
      if (!expr) return { code: 'MISSING_VALUE', message: 'JVM return insert requires expr', severity: 'error' };
      const insertIdx = findJvmReturnInsertIndex(lines, bodyStart, bodyEnd);
      lines.splice(insertIdx, 0, `${stmtIndent}return ${expr};`);
      return null;
    }

    return { code: 'UNSUPPORTED_OPERATION', message: `Unsupported JVM insert kind: ${p.nodeKind}`, severity: 'error' };
  }

  if (patch.kind === 'delete_node') {
    const node = nodeByAlias.get(patch.target);
    if (node) {
      const last = deleteBlockEnd(lines, node);
      for (let i = node.position.startLine - 1; i <= last; i++) {
        lines[i] = (null as unknown as string);
      }
      return null;
    }
    return { code: 'UNKNOWN_ALIAS', message: patch.target, severity: 'error' };
  }

  if (patch.kind === 'insert_statement') {
    const p = patch as InsertStatementPatch;
    const sym = symbolByAlias.get(p.target);
    if (!sym) return { code: 'UNKNOWN_ALIAS', message: p.target, severity: 'error' };

    const startIdx = Math.max(sym.position.startLine - 1, 0);
    const bodyStart = findJvmMethodBodyStart(lines, startIdx);
    if (bodyStart === -1) return { code: 'SYMBOL_NOT_FOUND', message: 'Method opening brace not found', severity: 'error' };
    const bodyEnd = findJvmMethodBodyEnd(lines, bodyStart, Math.max(sym.position.endLine - 1, bodyStart));
    const stmtIndent = `${lines[bodyStart]!.match(/^(\s*)/)?.[1] ?? ''}    `;
    const insertIdx = findJvmReturnInsertIndex(lines, bodyStart, bodyEnd);
    lines.splice(insertIdx, 0, `${stmtIndent}${normalizeJvmStatement(p.statement)}`);
    return null;
  }

  return { code: 'UNSUPPORTED_OPERATION', message: `Unsupported patch kind for JVM: ${patch.kind}`, severity: 'error' };
}

// ── Generic brace / Ruby patch application (v3 Stage 2/3 languages) ──────

interface GenericLangCfg {
  lang: string;
  semi: boolean;
  ifParens: boolean;
  loopStyle: 'c' | 'go' | 'while';
  ruby?: boolean;
  floatLoop?: boolean;
}

function genericCfgForExt(ext: string): GenericLangCfg | null {
  switch (ext) {
    case '.go': return { lang: 'go', semi: false, ifParens: false, loopStyle: 'go' };
    case '.rs': return { lang: 'rust', semi: true, ifParens: true, loopStyle: 'while', floatLoop: true };
    case '.c': case '.h': case '.cc': case '.cpp': case '.cxx': case '.hpp':
      return { lang: 'c', semi: true, ifParens: true, loopStyle: 'c' };
    case '.kt': return { lang: 'kotlin', semi: false, ifParens: true, loopStyle: 'while', floatLoop: true };
    case '.dart': return { lang: 'dart', semi: true, ifParens: true, loopStyle: 'c' };
    case '.scala': return { lang: 'scala', semi: false, ifParens: true, loopStyle: 'while', floatLoop: true };
    case '.php': return { lang: 'php', semi: true, ifParens: true, loopStyle: 'c' };
    case '.rb': return { lang: 'ruby', semi: false, ifParens: false, loopStyle: 'while', ruby: true };
    default: return null;
  }
}

function genericExpr(expr: string, cfg: GenericLangCfg, fnNames: Set<string>): string {
  const e = expr.trim().replace(/^return\s+/i, '').replace(/;$/, '').trim();
  return adaptExpr(cfg.lang as Parameters<typeof adaptExpr>[0], e, fnNames);
}
function genericStmtBody(stmt: string, cfg: GenericLangCfg, fnNames: Set<string>): string {
  const s = stmt.trim();
  if (/^return\b/.test(s)) {
    const rest = s.replace(/^return\b\s*/, '');
    return rest ? `return ${genericExpr(rest, cfg, fnNames)}` : 'return';
  }
  const m = /^([A-Za-z_]\w*)\s*=\s*([^=].*)$/.exec(s);
  if (m) {
    let lhs = m[1]!;
    if (cfg.lang === 'php') lhs = `$${lhs}`;
    return `${lhs} = ${genericExpr(m[2]!, cfg, fnNames)}`;
  }
  const c = /^([A-Za-z_]\w*)\s*(\+=|-=)\s*(.+)$/.exec(s);
  if (c) {
    let lhs = c[1]!;
    if (cfg.lang === 'php') lhs = `$${lhs}`;
    return `${lhs} ${c[2]} ${genericExpr(c[3]!, cfg, fnNames)}`;
  }
  return genericExpr(s, cfg, fnNames);
}
function genericStatement(stmt: string, cfg: GenericLangCfg, fnNames: Set<string>): string {
  const s = genericStmtBody(stmt, cfg, fnNames).trim();
  if (!s) return s;
  if (cfg.ruby) return s.replace(/;$/, '');
  if (/[;{}]$/.test(s)) return s;
  return cfg.semi ? `${s};` : s;
}
function genericReturn(expr: string, cfg: GenericLangCfg, fnNames: Set<string>): string {
  const e = genericExpr(expr, cfg, fnNames);
  return `return${e ? ' ' + e : ''}${cfg.semi ? ';' : ''}`;
}
function genericBlockEnd(lines: string[], startIdx: number, bodyStart: number, ruby: boolean, fallback: number): number {
  if (ruby) {
    for (let i = startIdx + 1; i < lines.length; i++) {
      if (/^end\b/.test(lines[i]!.trim()) && (lines[i]!.match(/^\s*/)?.[0].length ?? 0) === (lines[startIdx]!.match(/^\s*/)?.[0].length ?? 0)) return i;
    }
    return Math.min(fallback, lines.length - 1);
  }
  let depth = 0;
  for (let i = bodyStart; i < lines.length; i++) {
    for (const ch of lines[i]!) {
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
    }
    if (depth <= 0) return i;
  }
  return Math.min(fallback, lines.length - 1);
}
function genericBodyStart(lines: string[], startIdx: number, ruby: boolean): number {
  if (ruby) return startIdx;
  for (let i = startIdx; i < Math.min(lines.length, startIdx + 4); i++) if (lines[i]!.includes('{')) return i;
  return startIdx;
}
function findLastReturn(lines: string[], bodyStart: number, bodyEnd: number): number {
  for (let i = bodyEnd; i >= bodyStart; i--) {
    const t = lines[i]?.trim() ?? '';
    if (/^return\b/.test(t)) return i;
  }
  return -1;
}

export function applyGenericPatch(
  lines: string[],
  patch: OpcodePatch,
  plan: OpcodePatchPlan,
  nodeByAlias: Map<string, AgentNodeEntry>,
  symbolByAlias: Map<string, AgentSymbolEntry>,
  cfg: GenericLangCfg,
): OpcodePatchDiagnostic | null {
  const isRuby = !!cfg.ruby;
  const fnNames = new Set<string>();
  for (const s of symbolByAlias.values()) fnNames.add(s.name);

  if (patch.kind === 'update_node') {
    const p = patch as UpdateNodePatch;
    const node = nodeByAlias.get(p.target);
    if (!node) return { code: 'UNKNOWN_ALIAS', message: p.target, severity: 'error' };
    const lineIdx = node.position.startLine - 1;
    if (lineIdx < 0 || lineIdx >= lines.length) return { code: 'NODE_NOT_FOUND', message: 'Line out of range', severity: 'error' };
    const line = lines[lineIdx]!;
    const indent = line.match(/^(\s*)/)?.[1] ?? '';

    if ('expr' in p.changes) {
      const expr = genericExpr(p.changes['expr'], cfg, fnNames);
      if (!expr) return { code: 'MISSING_VALUE', message: 'expr is empty', severity: 'error' };
      if (node.kind === 'return') {
        lines[lineIdx] = `${indent}${genericReturn(expr, cfg, fnNames)}`;
        return null;
      }
      if (node.kind === 'variable') {
        const eq = line.indexOf('=');
        if (eq === -1) return { code: 'NODE_NOT_FOUND', message: 'No assignment on target line', severity: 'error' };
        const tail = cfg.semi && line.trimEnd().endsWith(';') ? ';' : '';
        lines[lineIdx] = `${line.slice(0, eq + 1)} ${expr}${tail}`;
        return null;
      }
    }

    if ('init' in p.changes && node.kind === 'loop') {
      const initRaw = p.changes['init'].trim();
      const im = /^([A-Za-z_]\w*)\s*=\s*(.+)$/.exec(initRaw);
      const v = im ? im[1]! : 'i';
      let val = im ? im[2]!.trim() : initRaw;
      if (cfg.floatLoop && /^-?\d+$/.test(val)) val = `${val}.0`;
      if (cfg.loopStyle === 'c') {
        const m = /^(\s*for\s*\()([^;]*)(;[\s\S]*)$/.exec(line);
        if (!m) return { code: 'NODE_NOT_FOUND', message: 'C-style for header not found', severity: 'error' };
        const seg = m[2]!.trim();
        const lhs = seg.includes('=') ? seg.slice(0, seg.indexOf('=')).trim() : seg;
        const eq = seg.indexOf('=');
        void eq;
        let newSeg: string;
        if (/^\$?[A-Za-z_]\w*$/.test(lhs) && !cfg.lang.includes('php')) newSeg = `${lhs} = ${val}`;
        else if (/^\$[A-Za-z_]\w*$/.test(lhs)) newSeg = `${lhs} = ${val}`;
        else newSeg = `${lhs} = ${val}`;
        lines[lineIdx] = `${m[1]}${newSeg}${m[3]}`;
        return null;
      }
      if (cfg.loopStyle === 'go') {
        const m = /^(\s*for\s+)([^;]*)(;[\s\S]*)$/.exec(line);
        if (!m) return { code: 'NODE_NOT_FOUND', message: 'Go for header not found', severity: 'error' };
        const seg = m[2]!.trim();
        const decl = seg.includes(':=');
        const vMatch = /^([A-Za-z_]\w*)/.exec(seg);
        const varName = vMatch ? vMatch[1]! : v;
        lines[lineIdx] = decl ? `${m[1]}${varName} := float64(${val})${m[3]}` : `${m[1]}${varName} = ${val}${m[3]}`;
        return null;
      }
      // while-style: node points at the initializer line
      const eq = line.indexOf('=');
      if (eq === -1) return { code: 'NODE_NOT_FOUND', message: 'Loop initializer line not found', severity: 'error' };
      const tail = cfg.semi && line.trimEnd().endsWith(';') ? ';' : '';
      lines[lineIdx] = `${line.slice(0, eq + 1)} ${val}${tail}`;
      return null;
    }

    if ('cond' in p.changes && node.kind === 'if') {
      const cond = adaptExpr(cfg.lang as Parameters<typeof adaptExpr>[0], p.changes['cond'].trim(), fnNames);
      if (cfg.ifParens && /if\s*\(/.test(line)) {
        const m = /^(\s*if\s*\()(.*)(\)\s*\{?\s*)$/.exec(line);
        if (m) lines[lineIdx] = `${m[1]}${cond}${m[3]}`;
        else lines[lineIdx] = line.replace(/if\s*\(.*\)/, `if (${cond})`);
      } else {
        const m = /^(\s*if\s+)(.*?)(\s*\{?\s*)$/.exec(line);
        if (m) lines[lineIdx] = `${m[1]}${cond}${m[3]}`;
        else lines[lineIdx] = line.replace(/^(\s*if\s+).*$/, `$1${cond}`);
      }
      return null;
    }
    return { code: 'UNSUPPORTED_OPERATION', message: `Unsupported ${cfg.lang} update for node kind ${node.kind}`, severity: 'error' };
  }

  if (patch.kind === 'update_function') {
    const p = patch as UpdateFunctionPatch;
    const sym = symbolByAlias.get(p.target);
    if (!sym) return { code: 'UNKNOWN_ALIAS', message: p.target, severity: 'error' };
    if (!('ret' in p.changes)) return { code: 'UNSUPPORTED_OPERATION', message: 'update_function requires ret=', severity: 'error' };
    const startIdx = Math.max(sym.position.startLine - 1, 0);
    const bodyStart = genericBodyStart(lines, startIdx, isRuby);
    const bodyEnd = genericBlockEnd(lines, startIdx, bodyStart, isRuby, Math.max(sym.position.endLine - 1, bodyStart));
    const rIdx = findLastReturn(lines, bodyStart, bodyEnd);
    if (rIdx < 0) return { code: 'NODE_NOT_FOUND', message: 'No return statement in function', severity: 'error' };
    const indent = lines[rIdx]!.match(/^(\s*)/)?.[1] ?? '';
    lines[rIdx] = `${indent}${genericReturn(p.changes['ret']!, cfg, fnNames)}`;
    return null;
  }

  if (patch.kind === 'insert_node') {
    const p = patch as InsertNodePatch;
    const sym = symbolByAlias.get(patch.target);
    if (!sym) return { code: 'UNKNOWN_ALIAS', message: patch.target, severity: 'error' };
    const startIdx = Math.max(sym.position.startLine - 1, 0);
    const bodyStart = genericBodyStart(lines, startIdx, isRuby);
    const bodyEnd = genericBlockEnd(lines, startIdx, bodyStart, isRuby, Math.max(sym.position.endLine - 1, bodyStart));
    const headerIndent = lines[startIdx]!.match(/^(\s*)/)?.[1] ?? '';
    const stmtIndent = `${headerIndent}  `;

    if (p.nodeKind === 'if') {
      const rawCond = p.fields['cond'];
      const cond = rawCond ? adaptExpr(cfg.lang as Parameters<typeof adaptExpr>[0], rawCond.trim(), fnNames) : '';
      const body = (p.fields['body'] ?? '').trim();
      if (!cond || !body) return { code: 'MISSING_VALUE', message: `${cfg.lang} if insert requires cond and body`, severity: 'error' };
      const insertIdx = bodyStart + 1;
      if (isRuby) {
        lines.splice(insertIdx, 0, `${headerIndent}if ${cond}`, `${stmtIndent}${genericStatement(body, cfg, fnNames)}`, `${headerIndent}end`);
      } else {
        const head = cfg.ifParens ? `${headerIndent}if (${cond}) {` : `${headerIndent}if ${cond} {`;
        lines.splice(insertIdx, 0, head, `${stmtIndent}${genericStatement(body, cfg, fnNames)}`, `${headerIndent}}`);
      }
      return null;
    }

    if (p.nodeKind === 'return') {
      const expr = genericExpr(p.fields['expr'] ?? p.fields['body'] ?? '', cfg, fnNames);
      if (!expr) return { code: 'MISSING_VALUE', message: `${cfg.lang} return insert requires expr`, severity: 'error' };
      const rIdx = findLastReturn(lines, bodyStart, bodyEnd);
      const insertIdx = rIdx >= 0 ? rIdx : bodyEnd;
      const ind = rIdx >= 0 ? (lines[rIdx]!.match(/^(\s*)/)?.[1] ?? stmtIndent) : stmtIndent;
      lines.splice(insertIdx, 0, `${ind}${genericReturn(expr, cfg, fnNames)}`);
      return null;
    }
    return { code: 'UNSUPPORTED_OPERATION', message: `Unsupported ${cfg.lang} insert kind: ${p.nodeKind}`, severity: 'error' };
  }

  if (patch.kind === 'delete_node') {
    const node = nodeByAlias.get(patch.target);
    if (!node) return { code: 'UNKNOWN_ALIAS', message: patch.target, severity: 'error' };
    let last = Math.max(node.position.endLine - 1, node.position.startLine - 1);
    if (!isRuby && (node.kind === 'loop' || node.kind === 'if')) last = deleteBlockEnd(lines, node);
    if (isRuby && (node.kind === 'loop' || node.kind === 'if')) {
      const header = lines[node.position.startLine - 1] ?? '';
      const ind = (header.match(/^(\s*)/)?.[1] ?? '').length;
      for (let i = node.position.startLine; i < lines.length; i++) {
        if (/^end\b/.test((lines[i] ?? '').trim()) && ((lines[i] ?? '').match(/^(\s*)/)?.[1] ?? '').length === ind) { last = i; break; }
      }
    }
    for (let i = node.position.startLine - 1; i <= last; i++) lines[i] = (null as unknown as string);
    return null;
  }

  if (patch.kind === 'insert_statement') {
    const p = patch as InsertStatementPatch;
    const sym = symbolByAlias.get(p.target);
    if (!sym) return { code: 'UNKNOWN_ALIAS', message: p.target, severity: 'error' };
    const startIdx = Math.max(sym.position.startLine - 1, 0);
    const bodyStart = genericBodyStart(lines, startIdx, isRuby);
    const bodyEnd = genericBlockEnd(lines, startIdx, bodyStart, isRuby, Math.max(sym.position.endLine - 1, bodyStart));
    const headerIndent = lines[startIdx]!.match(/^(\s*)/)?.[1] ?? '';
    const stmtIndent = `${headerIndent}  `;
    const rIdx = findLastReturn(lines, bodyStart, bodyEnd);
    const insertIdx = rIdx >= 0 ? rIdx : bodyEnd;
    const ind = rIdx >= 0 ? (lines[rIdx]!.match(/^(\s*)/)?.[1] ?? stmtIndent) : stmtIndent;
    lines.splice(insertIdx, 0, `${ind}${genericStatement(p.statement, cfg, fnNames)}`);
    return null;
  }

  return { code: 'UNSUPPORTED_OPERATION', message: `Unsupported patch kind for ${cfg.lang}: ${patch.kind}`, severity: 'error' };
}

// ── v4: replace_fn (+P / A1.F1) — regenerate the function body and swap it in ──────

let _fnRenderer: ((dsl: string, ext: string, name: string) => Promise<{ content: string } | { error: OpcodePatchDiagnostic }>) | null = null;

async function getFnRenderer(): Promise<typeof _fnRenderer> {
  if (!_fnRenderer) {
    const mod = await import('./opcodePatchApplier.js');
    _fnRenderer = mod.renderFunctionDslToCode;
  }
  return _fnRenderer;
}

async function replaceFunctionInText(
  lines: string[],
  rf: ReplaceFnPatch,
  sym: AgentSymbolEntry,
  _cfg: GenericLangCfg | null,
): Promise<OpcodePatchDiagnostic | null> {
  const renderer = await getFnRenderer();
  if (!renderer) return { code: 'UNSUPPORTED_OPERATION', message: 'replace_fn renderer unavailable', severity: 'error' };
  const ext = path.extname(sym.identityKey).toLowerCase();
  // Render the new function body in the target language
  const rendered = await renderer(rf.dsl, ext, sym.name);
  if ('error' in rendered) return rendered.error;
  // The generated code may contain extra helper functions (from the DSL body): take the
  // declaration matching the target name (the generator emits `name` function first or last).
  const code = rendered.content.replace(/\r\n/g, '\n');
  // Find function start/end in the current text from the symbol position (1-based lines)
  const startIdx = Math.max(sym.position.startLine - 1, 0);
  const endIdx = Math.max(sym.position.endLine - 1, startIdx);
  // For python: the indexed endLine covers the def block. For brace languages the parser
  // position ends at the closing brace line; use brace matching to be safe.
  let end = endIdx;
  const isPy = ext === '.py';
  if (isPy) {
    // extend to the last non-empty line of the block (def body is indented > header)
    const headerIndent = (lines[startIdx]!.match(/^(\s*)/)?.[1] ?? '').length;
    end = startIdx;
    for (let i = startIdx + 1; i < lines.length; i++) {
      const l = lines[i]!;
      if (l.trim() === '') { end = i; continue; }
      const ind = (l.match(/^(\s*)/)?.[1] ?? '').length;
      if (ind <= headerIndent) break;
      end = i;
    }
  } else {
    const bodyStart = genericBodyStart(lines, startIdx, false);
    end = genericBlockEnd(lines, startIdx, bodyStart, false, Math.max(endIdx, bodyStart));
  }
  // The new code: keep the function header indentation from the original
  const indent = lines[startIdx]!.match(/^(\s*)/)?.[1] ?? '';
  const newLines = code.replace(/\n+$/, '').split('\n').map(l => (l.trim() ? indent + l : l));
  lines.splice(startIdx, end - startIdx + 1, ...newLines);
  return null;
}

// ── File-level application (called from opcodePatchApplier) ───────────────

export async function applyTextPatch(
  fullPath: string,
  items: Array<{ patch: OpcodePatch; plan: OpcodePatchPlan }>,
  nodeByAlias: Map<string, AgentNodeEntry>,
  symbolByAlias: Map<string, AgentSymbolEntry>,
  options?: { dryRun?: boolean },
): Promise<{ applied: number; diagnostics: OpcodePatchDiagnostic[] }> {
  const diagnostics: OpcodePatchDiagnostic[] = [];
  let applied = 0;
  const dryRun = options?.dryRun ?? false;

  const ext = path.extname(fullPath).toLowerCase();
  const content = await fs.readFile(fullPath, 'utf-8');
  const lines = content.split('\n');

  // Sort bottom-up to avoid line drift
  items.sort((a, b) => {
    const lineA = a.plan.filePath ? (nodeByAlias.get(a.patch.target)?.position.startLine ?? symbolByAlias.get(a.patch.target)?.position.startLine ?? 0) : 0;
    const lineB = b.plan.filePath ? (nodeByAlias.get(b.patch.target)?.position.startLine ?? symbolByAlias.get(b.patch.target)?.position.startLine ?? 0) : 0;
    return lineB - lineA;
  });

  for (const { patch, plan } of items) {
    let err: OpcodePatchDiagnostic | null = null;

    // ── v4: +P / A1.F1 — replace an existing function with a regenerated one ──────────
    if (patch.kind === 'replace_fn') {
      const rf = patch as import('./opcodePatchTypes.js').ReplaceFnPatch;
      const sym = symbolByAlias.get(`${rf.fileAlias}.F${rf.fnIndex}`);
      if (!sym) {
        diagnostics.push({ code: 'UNKNOWN_FUNCTION', message: `${rf.target}: function not found in ${plan.filePath}`, severity: 'error' });
      } else {
        // The replacement function's NAME must stay the target function's name; the DSL body
        // is compiled then swapped into the file in place of the old declaration.
        err = await replaceFunctionInText(lines, rf, sym, genericCfgForExt(ext));
        if (err) diagnostics.push(err);
        else applied++;
      }
      continue;
    }

    if (ext === '.html' || ext === '.htm') {
      err = applyHtmlPatch(lines, patch, plan, nodeByAlias, symbolByAlias);
    } else if (ext === '.css') {
      err = applyCssPatch(lines, patch, plan, nodeByAlias, symbolByAlias);
    } else if (ext === '.py') {
      err = applyPythonPatch(lines, patch, plan, nodeByAlias, symbolByAlias);
    } else if (ext === '.java' || ext === '.cs') {
      err = applyJvmPatch(lines, patch, plan, nodeByAlias, symbolByAlias);
    } else if (genericCfgForExt(ext)) {
      err = applyGenericPatch(lines, patch, plan, nodeByAlias, symbolByAlias, genericCfgForExt(ext)!);
    } else {
      err = { code: 'UNSUPPORTED_FILE_TYPE', message: `Text patch not supported for ${ext}`, severity: 'error' };
    }

    if (err) {
      diagnostics.push(err);
    } else {
      applied++;
    }
  }

  if (diagnostics.some(d => d.severity === 'error')) {
    return { applied: 0, diagnostics };
  }

  if (!dryRun) {
    const result = lines.filter(l => l !== null).join('\n');
    await fs.writeFile(fullPath, result, 'utf-8');
  }

  return { applied, diagnostics };
}
