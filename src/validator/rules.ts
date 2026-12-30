import type { TmcProgram, TmcFunctionBodyItem } from '../core/tmcTypes.js';
import type { Diagnostic } from '../core/diagnostics.js';
import { TMC_SPEC } from '../core/spec.js';

/**
 * Decide whether a function body actually returns.
 *
 * Structured `bodyItems` are authoritative when present. Otherwise fall back
 * to the legacy body text, matching `ret` as a whole token so identifiers such
 * as `retried`, `secret`, `pret` or `caret` do not count as a return.
 */
function hasReturnStatement(
  bodyItems: readonly TmcFunctionBodyItem[] | undefined,
  body: string,
): boolean {
  if (bodyItems) {
    // A return inside an if/else branch or a loop body is still a return:
    // `if n > 0 return 1 else return -1` has no top-level return item, yet the
    // function plainly returns a value.
    return bodyItems.some(item => {
      if (item.kind === 'return') return true;
      if (item.kind === 'if') {
        if (/(^|\W)return(\W|$)/m.test(item.body)) return true;
        if (item.elseBody && /(^|\W)return(\W|$)/m.test(item.elseBody)) return true;
      }
      if (item.kind === 'for') {
        if (item.body.some(stmt => /(^|\W)return(\W|$)/m.test(stmt))) return true;
      }
      return false;
    });
  }
  return /(^|\W)ret(\W|$)/m.test(body);
}

export function validateProgram(ast: TmcProgram): Diagnostic[] {  const diagnostics: Diagnostic[] = [...ast.diagnostics];
  const seenNames = new Set<string>();

  for (const node of ast.nodes) {
    // 1. Function name cannot be empty
    if (!node.name || node.name.trim().length === 0) {
      diagnostics.push({
        code: 'EMPTY_NAME',
        message: 'Name cannot be empty',
        severity: 'error',
        span: node.span,
      });
    }

    // 7. Reserved keyword cannot be used as name
    if (TMC_SPEC.reservedKeywords.includes(node.name)) {
      diagnostics.push({
        code: 'RESERVED_KEYWORD_AS_NAME',
        message: `Reserved keyword '${node.name}' cannot be used as a name`,
        severity: 'error',
        span: node.span,
      });
    }

    // 2. Duplicate function/interface/type names
    if (seenNames.has(node.name)) {
      diagnostics.push({
        code: 'DUPLICATE_NAME',
        message: `Duplicate declaration of '${node.name}'`,
        severity: 'error',
        span: node.span,
      });
    } else {
      seenNames.add(node.name);
    }

    // Node-specific checks
    if (node.type === 'function') {
      // 3. Return type check: if returnType is not void, body must contain 'ret'
      if (node.returnType && node.returnType !== 'void') {
        // Must be a real `ret` token, not a substring of an identifier such
        // as `retried`, `secret` or `caret`.
        if (!hasReturnStatement(node.bodyItems, node.body)) {
          diagnostics.push({
            code: 'MISSING_RETURN',
            message: `Function '${node.name}' declares return type '${node.returnType}' but lacks a return statement ('ret')`,
            severity: 'error',
            span: node.span,
          });
        }
      }

      // 4. Duplicate parameter names
      const seenParams = new Set<string>();
      for (const param of node.parameters) {
        if (seenParams.has(param.name)) {
          diagnostics.push({
            code: 'DUPLICATE_PARAMETER',
            message: `Duplicate parameter name '${param.name}' in function '${node.name}'`,
            severity: 'error',
            span: param.span,
          });
        } else {
          seenParams.add(param.name);
        }
      }

      // 6. Complex logic that is still outside compact v1 support.
      // Word-boundary matched so identifiers like `before` / `className` do not trigger.
      // `for` is no longer listed: the A2 loop opcode renders a real for-loop in the
      // legacy body, so flagging it here contradicted the grammar that produced it.
      if (/(^|\W)(while|class|import)(\W|$)/m.test(node.body)) {
        diagnostics.push({
          code: 'UNSUPPORTED_COMPLEX_LOGIC',
          message: `Function '${node.name}' contains logic outside compact v1 support. Supported compact body forms are generic statements, variables, if/else blocks, for loops, and return expressions.`,
          severity: 'warning',
          span: node.span,
        });
      }
    } else if (node.type === 'interface') {
      // 5. Duplicate interface property names
      const seenProps = new Set<string>();
      for (const prop of node.properties) {
        if (seenProps.has(prop.name)) {
          diagnostics.push({
            code: 'DUPLICATE_PROPERTY',
            message: `Duplicate property name '${prop.name}' in interface '${node.name}'`,
            severity: 'error',
            span: prop.span,
          });
        } else {
          seenProps.add(prop.name);
        }
      }
    }
  }

  return diagnostics;
}
