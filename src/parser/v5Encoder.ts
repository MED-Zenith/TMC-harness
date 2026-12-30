/**
 * v5 block DSL encoder: TmcProgram -> v5 text (+F file header, #n function blocks, indented body).
 * Used by the deterministic v3 -> v5 dataset conversion (scripts/v4) and tests.
 */
import type { TmcFunctionNode, TmcFunctionBodyItem, TmcProgram } from '../core/tmcTypes.js';

const SHORT: Record<string, string> = { number: 'n', string: 's', boolean: 'b', int: 'i', void: 'v', any: 'a' };

function shortT(t: string): string {
  return SHORT[t] ?? t;
}

function bodyLine(b: string): string {
  // legay compact item text uses `return x`; in v5 it becomes `R x`
  return b.startsWith('return ') ? `R ${b.slice(7)}` : b;
}

/** One body item -> v5 line(s) with a given indent. */
export function bodyItemToV5(item: TmcFunctionBodyItem, indent: string): string[] {
  switch (item.kind) {
    case 'return': return [`${indent}R ${item.expression}`];
    case 'variable': return [`${indent}${item.varType ? `${item.name}:${shortT(item.varType)}=` : `${item.name}=`}${item.value}`];
    case 'statement': return [`${indent}C ${item.value}`];
    case 'if': {
      const out = [`${indent}I ${item.condition}`];
      for (const b of item.body.split('\n').filter(Boolean)) out.push(`${indent}  ${bodyLine(b)}`);
      if (item.elseBody) {
        out.push(`${indent}E`);
        for (const b of item.elseBody.split('\n').filter(Boolean)) out.push(`${indent}  ${bodyLine(b)}`);
      }
      return out;
    }
    case 'for': {
      const out = [`${indent}F ${item.init};${item.condition};${item.update}`];
      for (const b of item.body) out.push(`${indent}  ${bodyLine(b)}`);
      return out;
    }
  }
}

/** Encode a TmcProgram to v5 block DSL (fileRef e.g. '1/x.ts'; lang optional). */
export function programToV5(program: TmcProgram, fileRef: string, lang?: string): string {
  const lines: string[] = [`+F ${fileRef}`];
  if (lang) lines.push(`Lg:${lang}`);
  program.nodes.forEach((node, idx) => {
    if (node.type !== 'function') return;
    const fn = node as TmcFunctionNode;
    const params = fn.parameters.map(p => `${p.name}:${shortT(p.paramType)}`).join(',');
    lines.push(`#${idx + 1}`);
    lines.push(`  ${fn.name}(${params})->${shortT(fn.returnType)}`);
    for (const item of (fn.bodyItems ?? [])) lines.push(...bodyItemToV5(item, '  '));
  });
  // entry point (v3 `@main=A`): v5 marks the entry function block with `@main` before its `#n`
  const entry = (program as any).entrypoint as string | undefined;
  if (entry) lines.push(`@main=${entry}`);
  return lines.join('\n');
}

/** Compare two generated code strings (tolerant to line endings and per-line surrounding whitespace). */
export function codesEqual(a: string, b: string): boolean {
  const n = (s: string) => s.replace(/\r\n/g, '\n').split('\n').map(l => l.trim()).filter(l => l.length > 0).join('\n');
  return n(a) === n(b);
}
