import type { IrBuildResult } from '../ir/irBuilder.js';
import type { IrFunctionBodyItem } from '../ir/irTypes.js';

/**
 * Generate Bash functions from TMC IR.
 *
 * Bash functions use positional parameters ($1, $2, ...) and echo their
 * result. Floating-point arithmetic is handled via `bc -l` so that the
 * same numeric semantics as Python/JS/Java/C# are preserved.
 *
 * Conditionals use `(( ... ))` for numeric comparisons.
 * For loops use C-style `for (( init; cond; update )); do ... done`.
 */
export function generateBash(ir: IrBuildResult): string {
  if (ir.diagnostics.some(d => d.severity === 'error')) {
    throw new Error('Cannot generate Bash code from IR with errors');
  }

  const chunks: string[] = ['#!/usr/bin/env bash', 'set -euo pipefail'];

  for (const node of ir.program.nodes) {
    if (node.type === 'function') {
      const params = node.parameters.map((p, i) => `local ${p.name}=\"${'$' + (i + 1)}\"`);
      const bodyText = node.bodyItems && node.bodyItems.length > 0
        ? renderBashBodyItems(node.bodyItems, 1, node.parameters.map(p => p.name))
        : renderBashBody(node.body, 1);
      const fnLines = [
        `${node.name}() {`,
        ...params.map(p => `  ${p}`),
        bodyText,
        `}`,
      ];
      chunks.push(fnLines.join('\n'));
    } else if (node.type === 'interface' || node.type === 'typeAlias') {
      chunks.push(`# ${node.type} ${node.name} omitted: Bash has no type declarations`);
    } else if (node.type === 'class') {
      chunks.push(`# class ${node.name} omitted: Bash has no class support`);
    }
  }

  if (chunks.length <= 2) {
    return '#!/usr/bin/env bash\nset -euo pipefail\n# no functions declared\n';
  }
  return `${chunks.join('\n\n')}\n`;
}

function renderBashBodyItems(items: IrFunctionBodyItem[], baseIndent: number, paramNames: string[]): string {
  const pad = '  '.repeat(baseIndent);
  const lines: string[] = [];

  for (const item of items) {
    switch (item.kind) {
      case 'statement':
        lines.push(`${pad}${translateExpr(item.value)}`);
        break;
      case 'variable': {
        lines.push(`${pad}local ${item.name}="${translateExpr(item.value)}"`);
        break;
      }
      case 'if': {
        const cond = translateCondition(item.condition);
        lines.push(`${pad}if (( ${cond} )); then`);
        lines.push(`${pad}  ${translateExpr(item.body)}`);
        if (item.elseBody) {
          lines.push(`${pad}else`);
          lines.push(`${pad}  ${translateExpr(item.elseBody)}`);
        }
        lines.push(`${pad}fi`);
        break;
      }
      case 'for': {
        // Convert JS-style for loop to bash C-style for loop
        const init = translateExpr(item.init);
        const cond = translateCondition(item.condition);
        const update = translateExpr(item.update);
        lines.push(`${pad}for (( ${init}; ${cond}; ${update} )); do`);
        for (const stmt of item.body) {
          lines.push(`${pad}  ${translateExpr(stmt.replace(/;\s*$/, ''))}`);
        }
        if (item.body.length === 0) {
          lines.push(`${pad}  :`);
        }
        lines.push(`${pad}done`);
        break;
      }
      case 'return': {
        lines.push(`${pad}echo "$(bc -l <<< "${translateExpr(item.expression)}")"`);
        break;
      }
    }
  }

  return lines.join('\n');
}

function renderBashBody(body: string, baseIndent: number): string {
  const pad = '  '.repeat(baseIndent);
  if (!body || !body.trim()) {
    return `${pad}echo ""`;
  }

  // Try to find a return expression in the body
  const returnMatch = body.match(/return\s+(.+)/);
  if (returnMatch) {
    return `${pad}echo "$(bc -l <<< "${translateExpr(returnMatch[1]!.trim())}")"`;
  }

  // If it's just an expression, treat it as the return value
  const trimmed = body.trim().replace(/;\s*$/, '');
  if (trimmed && !trimmed.includes('\n')) {
    return `${pad}echo "$(bc -l <<< "${translateExpr(trimmed)}")"`;
  }

  return `${pad}${translateExpr(trimmed)}`;
}

/**
 * Translate a JS/Python-style expression to bash-compatible form.
 * Variable names stay the same; arithmetic operators are compatible with bc.
 */
function translateExpr(expr: string): string {
  return expr
    .replace(/\bret\b/g, '')  // Remove 'ret' keyword
    .replace(/\bthis\./g, '')  // Remove 'this.' prefix
    .replace(/;\s*$/, '');     // Remove trailing semicolons
}

/**
 * Translate a condition expression to a bash numeric comparison.
 * bc returns 1 for true, 0 for false, which works with (( ... )).
 */
function translateCondition(cond: string): string {
  // bc uses the same comparison operators as C/JS
  // Just ensure the expression is bc-compatible
  return translateExpr(cond);
}
