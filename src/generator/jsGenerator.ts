import type { IrBuildResult } from '../ir/irBuilder.js';
import type { IrFunctionBodyItem, IrClassNode } from '../ir/irTypes.js';
import { expandShorthandBody } from './tsGenerator.js';

/**
 * Render JavaScript from the same IR that feeds the TypeScript generator.
 *
 * The compact function DSL is already language-neutral, so a browser target only
 * needs the types removed: parameters and returns lose their annotations and
 * nothing is exported, because these files are loaded as page scripts (JJR-style)
 * rather than as modules. Interfaces and type aliases have no JavaScript
 * representation and are marked in a comment instead of vanishing silently.
 */
export function generateJs(ir: IrBuildResult): string {
  if (ir.diagnostics.some(d => d.severity === 'error')) {
    throw new Error('Cannot generate JavaScript from IR with errors');
  }

  const chunks: string[] = [];

  for (const node of ir.program.nodes) {
    if (node.type === 'function') {
      const params = node.parameters.map(p => p.name).join(', ');
      const asyncStr = node.isAsync ? 'async ' : '';
      const genStr = node.isGenerator ? '*' : '';
      const paramNames = node.parameters.map(p => p.name);
      const bodyText = node.bodyItems
        ? renderJsBodyItems(node.bodyItems, 1, paramNames)
        // The TypeScript body expander already routes `c:field` to `this.field`,
        // keeps parameters from being shadowed by a fresh const, and folds the
        // shorthand keywords. Its output is plain JavaScript too, so reuse it
        // rather than maintain a second, weaker transform.
        : expandShorthandBody(node.body, [], paramNames);
      chunks.push(`${asyncStr}function${genStr} ${node.name}(${params}) {\n${bodyText}\n}`);
    } else if (node.type === 'class') {
      chunks.push(renderJsClass(node));
    } else if (node.type === 'interface') {
      chunks.push(`// interface ${node.name} omitted: JavaScript has no type declarations`);
    } else if (node.type === 'typeAlias') {
      chunks.push(`// type ${node.name} omitted: JavaScript has no type declarations`);
    }
  }

  if (chunks.length === 0) {
    return '// no functions declared\n';
  }
  return `${chunks.join('\n\n')}\n`;
}

function renderJsClass(node: IrClassNode): string {
  const lines: string[] = [`class ${node.name} {`];

  for (const prop of node.properties) {
    const stat = prop.isStatic ? 'static ' : '';
    lines.push(`  ${stat}${prop.name}${prop.initializer ? ` = ${prop.initializer}` : ''};`);
  }

  for (const method of node.methods) {
    const params = method.parameters.map(p => p.name).join(', ');
    const asyncStr = method.isAsync ? 'async ' : '';
    const genStr = method.isGenerator ? '*' : '';
    const stat = method.isStatic ? 'static ' : '';
    const paramNames = method.parameters.map(p => p.name);
    // Field names matter here: `c:hp = x` must write this.hp, not create a local
    // that vanishes when the method returns (and in a class body an undeclared
    // assignment is a hard error, since classes are always strict mode).
    const fieldNames = node.properties.map(p => p.name);
    const bodyText = expandShorthandBody(method.body, fieldNames, paramNames);
    lines.push(`  ${stat}${asyncStr}${genStr}${method.name}(${params}) {`);
    lines.push(bodyText);
    lines.push('  }');
    lines.push('');
  }

  while (lines[lines.length - 1] === '') lines.pop();
  lines.push('}');
  return lines.join('\n');
}

/**
 * A name is declared once; later assignments must not redeclare it, and a
 * parameter must never be shadowed by a declaration.
 */
function renderJsBodyItems(items: IrFunctionBodyItem[], baseIndent: number, boundNames: string[]): string {
  const pad = '  '.repeat(baseIndent);
  if (items.length === 0) {
    return `${pad};`;
  }

  const declared = new Set<string>(boundNames);
  // A for-init name is scoped to its own statement, so a sibling loop reusing
  // the counter must declare it again; see tsGenerator for the same rule.
  const forInitNames = new Set<string>();
  const lines: string[] = [];

  for (const item of items) {
    switch (item.kind) {
      case 'statement':
        lines.push(`${pad}${item.value};`);
        break;
      case 'variable': {
        const keyword = declared.has(item.name) || forInitNames.has(item.name) ? '' : 'let ';
        declared.add(item.name);
        lines.push(`${pad}${keyword}${item.name} = ${item.value};`);
        break;
      }
      case 'if': {
        lines.push(`${pad}if (${item.condition}) {`);
        lines.push(`${pad}  ${item.body}`);
        if (item.elseBody) {
          lines.push(`${pad}} else {`);
          lines.push(`${pad}  ${item.elseBody}`);
        }
        lines.push(`${pad}}`);
        break;
      }
      case 'for': {
        // The loop counter belongs to this statement's scope only: a later
        // sibling loop re-declares it, an A4 variable with the same name does not.
        const loopName = item.init.split('=')[0]!.trim();
        const loopVar = declared.has(loopName) ? '' : 'let ';
        forInitNames.add(loopName);
        lines.push(`${pad}for (${loopVar}${item.init}; ${item.condition}; ${item.update}) {`);
        for (const stmt of item.body) {
          lines.push(`${pad}  ${stmt.replace(/;\s*$/, '')};`);
        }
        if (item.body.length === 0) {
          lines.push(`${pad}  ;`);
        }
        lines.push(`${pad}}`);
        break;
      }
      case 'return':
        lines.push(`${pad}return ${item.expression};`);
        break;
    }
  }

  return lines.join('\n');
}
