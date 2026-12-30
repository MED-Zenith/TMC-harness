import type { IrBuildResult } from '../ir/irBuilder.js';
import type { IrFunctionBodyItem } from '../ir/irTypes.js';

export function mapTypeToGo(typeStr: string): string {
  const t = typeStr.trim();
  if (t === 'number') return 'float64';
  if (t === 'string') return 'string';
  if (t === 'boolean') return 'bool';
  if (t === 'void') return '';
  // `object` and `any` are the DSL's "don't care" types; Go's any (interface{})
  // is the equivalent, and passing `object` through produced invalid Go.
  if (t === 'object' || t === 'any') return 'any';
  if (t.endsWith('[]')) return `[]${mapTypeToGo(t.slice(0, -2))}`;
  return t;
}

export function generateGo(ir: IrBuildResult, packageName = 'main'): string {
  if (ir.diagnostics.some(d => d.severity === 'error')) {
    throw new Error('Cannot generate Go code from IR with errors');
  }

  const chunks: string[] = [`package ${packageName}`];

  for (const node of ir.program.nodes) {
    if (node.type === 'interface') {
      const fieldLines = node.properties.map(p => {
        return `\t${p.name} ${mapTypeToGo(p.propType)}`;
      });
      chunks.push(`type ${node.name} struct {\n${fieldLines.join('\n')}\n}`);
    } else if (node.type === 'function') {
      const params = node.parameters.map(p => `${p.name} ${mapTypeToGo(p.paramType)}`).join(', ');
      const retType = node.returnType && node.returnType !== 'void' ? ` ${mapTypeToGo(node.returnType)}` : '';
      // Prefer the structured items, as the TypeScript and Python generators do.
      // Rendering the legacy text kept Python/TypeScript-shaped bodies (`x = 1`,
      // one-line `if c { ... }`) which are not valid Go.
      const body = node.bodyItems && node.bodyItems.length > 0
        ? renderGoBodyItems(node.bodyItems, 1, node.parameters.map(p => p.name))
        : renderGoBody(node.body);
      chunks.push(`func ${node.name}(${params})${retType} {\n${body}\n}`);
    } else if (node.type === 'class') {
      // Struct definition
      const fieldLines = node.properties.map(p => {
        return `\t${p.name} ${mapTypeToGo(p.propType)}`;
      });
      chunks.push(`type ${node.name} struct {\n${fieldLines.join('\n')}\n}`);

      // Methods
      for (const m of node.methods) {
        const receiver = m.isStatic ? '' : `(self *${node.name}) `;
        const params = m.parameters.map(p => `${p.name} ${mapTypeToGo(p.paramType)}`).join(', ');
        const retType = m.returnType && m.returnType !== 'void' ? ` ${mapTypeToGo(m.returnType)}` : '';
        const body = renderGoBody(m.body);
        chunks.push(`func ${receiver}${m.name}(${params})${retType} {\n${body}\n}`);
      }
    }
  }

  return `${chunks.join('\n\n')}\n`;
}

export function renderGoBody(body: string, baseIndentLevel = 1): string {
  if (!body || !body.trim()) {
    return `${'\t'.repeat(baseIndentLevel)}return`;
  }

  let text = body
    .replace(/\r\n/g, '\n')
    .replace(/\bret\b/g, 'return')
    .replace(/\bthis\./g, 'self.')
    .replace(/\b[cv]:([a-zA-Z_$][\w$]*)\s*=/g, '$1 :=');

  const lines = text.split('\n');
  const result: string[] = [];
  const indent = '\t'.repeat(baseIndentLevel);

  for (let l of lines) {
    let trimmed = l.trim();
    if (!trimmed) continue;
    const expanded = expandInlineBlock(trimmed, indent);
    if (expanded) {
      result.push(...expanded);
      continue;
    }
    result.push(`${indent}${trimmed}`);
  }

  return result.join('\n');
}

/**
 * Go has no single-line block form: `if c { stmt }` needs the statement on its own
 * line, because Go's automatic semicolon insertion never fires before a `}`. The
 * legacy body text is written that way, so expand it into a real block.
 */
function expandInlineBlock(line: string, indent: string): string[] | null {
  const m = line.match(/^(if|for)\s+(.*?)\s*\{(.*\S)\s*\}$/);
  if (!m) return null;
  const keyword = m[1]!;
  const header = m[2]!;
  const inner = m[3]!;
  return [`${indent}${keyword} ${header} {`, `${indent}\t${inner.trim()}`, `${indent}}`];
}

/**
 * Render the structured compact-opcode body as Go.
 *
 * `boundNames` are the parameters, which are already declared; Go requires `:=`
 * for a new name and `=` for a later assignment, so a second assignment to the
 * same name must not be emitted as `:=`.
 */
export function renderGoBodyItems(
  items: IrFunctionBodyItem[],
  baseIndent = 1,
  boundNames: string[] = [],
): string {
  const pad = '\t'.repeat(baseIndent);
  if (items.length === 0) {
    return `${pad}return`;
  }

  const declared = new Set<string>(boundNames);
  const lines: string[] = [];

  for (const item of items) {
    switch (item.kind) {
      case 'statement':
        lines.push(`${pad}${item.value}`);
        break;
      case 'variable': {
        const op = declared.has(item.name) ? '=' : ':=';
        declared.add(item.name);
        lines.push(`${pad}${item.name} ${op} ${item.value}`);
        break;
      }
      case 'if': {
        lines.push(`${pad}if ${item.condition} {`);
        lines.push(`${pad}\t${item.body}`);
        if (item.elseBody) {
          lines.push(`${pad}} else {`);
          lines.push(`${pad}\t${item.elseBody}`);
        }
        lines.push(`${pad}}`);
        break;
      }
      case 'for': {
        // Go's for is C-style: for init; cond; update { }. The loop variable is new
        // inside the statement, so := is correct unless the name already exists.
        const loopName = item.init.split('=')[0]!.trim();
        const op = declared.has(loopName) ? '=' : ':=';
        declared.add(loopName);
        lines.push(`${pad}for ${loopName} ${op} ${item.init.split('=').slice(1).join('=').trim()}; ${item.condition}; ${item.update} {`);
        for (const stmt of item.body) {
          lines.push(`${pad}\t${stmt}`);
        }
        if (item.body.length === 0) {
          lines.push(`${pad}\t;`);
        }
        lines.push(`${pad}}`);
        break;
      }
      case 'return':
        lines.push(`${pad}return ${item.expression}`);
        break;
    }
  }

  return lines.join('\n');
}
