import type { IrBuildResult } from '../ir/irBuilder.js';
import type { IrFunctionBodyItem } from '../ir/irTypes.js';
import { formatCode } from './format.js';

/**
 * @param classFields
 *   Field names already in scope on the enclosing class. Inside a method,
 *   `c:field = x` assigns the field, not a local — but the body expander only
 *   sees text, so the names have to be handed to it.
 * @param boundNames
 *   Parameters of the enclosing function. Same reason: a re-assignment to a
 *   parameter must be an assignment, not a fresh `const` that shadows it.
 */
export function expandShorthandBody(
  body: string,
  classFields: Iterable<string> = [],
  boundNames: Iterable<string> = [],
): string {
  let text = body
    .replace(/\bret\b/g, 'return')
    .replace(/\blen\s*\(([^)]+)\)/g, '$1.length')
    .replace(/\bnot\s*\(/g, '!(')
    .replace(/\bnot\s+([a-zA-Z_$][\w$]*)/g, '!$1')
    .replace(/\belif\b/g, 'else if');

  // Support paren-free conditionals: if / else if / while
  text = text.replace(/\b(if|else if|while)\s+([^({;\n][^{;\n]*?)\s*\{/g, (match, kw, cond) => {
    const trimmedCond = cond.trim();
    if (trimmedCond.startsWith('(') && trimmedCond.endsWith(')')) {
      return `${kw} ${trimmedCond} {`;
    }
    return `${kw} (${trimmedCond}) {`;
  });

  // Convert for (let/const x in arr) to for (... of arr) if x is accessed as an object (x.prop)
  text = text.replace(/for\s*\(\s*(let|const|var)\s+([a-zA-Z_$][\w$]*)\s+in\s+([^\)]+)\)\s*\{([^}]*)\}/g, (match, kind, item, coll, block) => {
    const propRegex = new RegExp(`\\b${item}\\.[a-zA-Z_$]`);
    if (propRegex.test(block)) {
      return `for (${kind} ${item} of ${coll}) {${block}}`;
    }
    return match;
  });

  // Lexical scope stack
  const classFieldSet = new Set(classFields);
  const scopeStack: Set<string>[] = [new Set<string>(boundNames)];

  function isInScope(name: string): boolean {
    for (let i = scopeStack.length - 1; i >= 0; i--) {
      if (scopeStack[i]!.has(name)) return true;
    }
    return false;
  }

  function addToCurrentScope(name: string): void {
    scopeStack[scopeStack.length - 1]!.add(name);
  }

  // Tokenize or scan text recognizing strings, braces, and [cv]:
  let result = '';
  let i = 0;
  const len = text.length;

  while (i < len) {
    const ch = text[i]!;

    // Skip string literals so braces or 'v:' inside strings are not affected
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      result += quote;
      i++;
      while (i < len) {
        const c = text[i]!;
        result += c;
        if (c === '\\' && i + 1 < len) {
          result += text[i + 1]!;
          i += 2;
          continue;
        }
        if (c === quote) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    // Line comment
    if (ch === '/' && text[i + 1] === '/') {
      while (i < len && text[i] !== '\n') {
        result += text[i]!;
        i++;
      }
      continue;
    }

    // Block comment
    if (ch === '/' && text[i + 1] === '*') {
      while (i < len && !(text[i] === '*' && text[i + 1] === '/')) {
        result += text[i]!;
        i++;
      }
      if (i < len) {
        result += '*/';
        i += 2;
      }
      continue;
    }

    if (ch === '{') {
      scopeStack.push(new Set<string>());
      result += '{';
      i++;
      continue;
    }

    if (ch === '}') {
      if (scopeStack.length > 1) {
        scopeStack.pop();
      }
      result += '}';
      i++;
      continue;
    }

    // Check for "for (c:name of/in ..." or "for (v:name of/in ..."
    const remaining = text.slice(i);
    const forMatch = remaining.match(/^for\s*\(\s*([cv]):\s*([a-zA-Z_$][\w$]*)\s+(of|in)\b/);
    if (forMatch) {
      const prefix = forMatch[1]!;
      const name = forMatch[2]!;
      const op = forMatch[3]!;
      addToCurrentScope(name);
      const decl = prefix === 'v' ? 'let' : 'const';
      result += `for (${decl} ${name} ${op}`;
      i += forMatch[0].length;
      continue;
    }

    // Check for "[cv]:name ="
    const declMatch = remaining.match(/^([cv]):\s*([a-zA-Z_$][\w$]*)\s*=/);
    if (declMatch) {
      const prefix = declMatch[1]!;
      const name = declMatch[2]!;
      const isClassField = classFieldSet.has(name);

      if (isClassField) {
        // `c:field = x` inside a method assigns the field on the instance.
        // Emitting a bare `field = x` would create a local and silently drop the
        // write, which is the kind of bug that only shows up much later.
        result += `this.${name} =`;
      } else if (isInScope(name)) {
        // Reassignment
        result += `${name} =`;
      } else {
        addToCurrentScope(name);
        if (prefix === 'v') {
          result += `let ${name} =`;
        } else {
          // Check if mutated after this point
          const after = remaining.slice(declMatch[0].length);
          const mutationRegex = new RegExp(`\\b${name}\\s*(\\+=|-=|\\*=|\\/=|\\+\\+|--|=(?!=))`);
          if (mutationRegex.test(after)) {
            result += `let ${name} =`;
          } else {
            result += `const ${name} =`;
          }
        }
      }
      i += declMatch[0].length;
      continue;
    }

    // Check for standalone "[cv]:name" references without "="
    const refMatch = remaining.match(/^[cv]:([a-zA-Z_$][\w$]*)\b/);
    if (refMatch) {
      result += refMatch[1]!;
      i += refMatch[0].length;
      continue;
    }

    result += ch;
    i++;
  }

  if (!result.trim().endsWith(';') && !result.trim().endsWith('}')) {
    result += ';';
  }
  return result;
}

function indentTypeScriptLine(line: string, level = 1): string {
  return `${'  '.repeat(level)}${line.replace(/;$/g, '')};`;
}

function isReassignedInItems(name: string, items: IrFunctionBodyItem[]): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|[^A-Za-z0-9_$.])${escaped}\\s*(?:\\+=|-=|\\*=|/=|%=|\\+\\+|--|=(?!=))`);
  const hasAssign = (text: string) => re.test(text);
  for (const item of items) {
    if (item.kind === 'variable' && item.name === name) continue;
    if (item.kind === 'statement' && hasAssign(item.value)) return true;
    if (item.kind === 'if') {
      if (hasAssign(item.body)) return true;
      if (item.elseBody && hasAssign(item.elseBody)) return true;
    }
    if (item.kind === 'for') {
      if (hasAssign(item.init) || hasAssign(item.update)) return true;
      if (item.body.some(hasAssign)) return true;
    }
  }
  return false;
}

/**
 * Render the structured compact-opcode body items as TypeScript.
 *
 * The legacy `node.body` text is Python-flavoured for `if` items
 * (`if cond:` + indented body), so it cannot be fed to `expandShorthandBody`
 * as-is. When the parser produced structured items we render them directly.
 */
function renderTypeScriptBodyItems(items: IrFunctionBodyItem[], baseIndent = 1, boundNames: string[] = []): string {
  const pad = '  '.repeat(baseIndent);
  if (items.length === 0) {
    return `${pad};`;
  }

  // A name may be declared only once: `const x = 1; const x = 2;` is a TS2451
  // duplicate identifier, and redeclaring a parameter shadows it. The first
  // occurrence declares, every later one assigns. Parameters are already bound.
  const declared = new Set<string>(boundNames);
  // A for-init name is scoped to its own statement, so a second loop that
  // reuses the counter must declare it again: `for (let i = 1; ...) {} for (i =
  // 1; ...)` is a TS2304. Names declared here are therefore tracked apart from
  // `declared`, which holds the enclosing function's bindings.
  const forInitNames = new Set<string>();

  const lines: string[] = [];
  for (const item of items) {
    switch (item.kind) {
      case 'statement':
        lines.push(indentTypeScriptLine(item.value, baseIndent));
        break;
      case 'variable': {
        const alreadyDeclared = declared.has(item.name) || forInitNames.has(item.name);
        declared.add(item.name);
        // A loop counter or accumulator declared with A4 is mutated later in the
        // body; `const` makes that a compile error (TS2588), so use `let` unless
        // the variable is never reassigned.
        const mutable = item.varKind === 'let' || item.varKind === 'var' || isReassignedInItems(item.name, items);
        const keyword = alreadyDeclared ? '' : mutable ? 'let ' : 'const ';
        lines.push(indentTypeScriptLine(`${keyword}${item.name} = ${item.value}`, baseIndent));
        break;
      }
      case 'if': {
        lines.push(`${pad}if (${item.condition}) {`);
        lines.push(indentTypeScriptLine(item.body, baseIndent + 1));
        if (item.elseBody) {
          lines.push(`${pad}} else {`);
          lines.push(indentTypeScriptLine(item.elseBody, baseIndent + 1));
        }
        lines.push(`${pad}}`);
        break;
      }
      case 'for': {
        // The loop variable must not shadow a parameter or an already declared
        // name; `let` matches the declaration rules of the variable opcode.
        const loopName = item.init.split('=')[0]!.trim();
        const keyword = declared.has(loopName) ? '' : 'let ';
        forInitNames.add(loopName);
        lines.push(`${pad}for (${keyword}${item.init}; ${item.condition}; ${item.update}) {`);
        for (const stmt of item.body) {
          lines.push(indentTypeScriptLine(stmt, baseIndent + 1));
        }
        if (item.body.length === 0) {
          lines.push(`${pad}  ;`);
        }
        lines.push(`${pad}}`);
        break;
      }
      case 'return':
        lines.push(indentTypeScriptLine(`return ${item.expression}`, baseIndent));
        break;
    }
  }

  return lines.join('\n');
}

export async function generate(ir: IrBuildResult): Promise<string> {
  if (ir.diagnostics.some(d => d.severity === 'error')) {
    throw new Error('Cannot generate code from IR with errors');
  }

  let code = '';

  for (const node of ir.program.nodes) {
    if (node.type === 'function') {
      const typeParams = node.typeParameters?.length ? `<${node.typeParameters.join(', ')}>` : '';
      const params = node.parameters.map(p => `${p.name}: ${p.paramType}`).join(', ');
      const retType = node.returnType !== 'void' ? `: ${node.returnType}` : '';
      const asyncStr = node.isAsync ? 'async ' : '';
      const genStr = node.isGenerator ? '*' : '';
      // Parameters are already in scope for the whole body. Without this, a
      // `c:param = ...` inside a loop shadows the parameter and the generated
      // code throws at runtime.
      const paramNames = node.parameters.map(p => p.name);
      const bodyText = node.bodyItems
        ? renderTypeScriptBodyItems(node.bodyItems, 1, paramNames)
        : expandShorthandBody(node.body, [], paramNames);
      code += `export ${asyncStr}function${genStr} ${node.name}${typeParams}(${params})${retType} {\n${bodyText}\n}\n\n`;
    } else if (node.type === 'interface') {
      const typeParams = node.typeParameters?.length ? `<${node.typeParameters.join(', ')}>` : '';
      const props = node.properties.map(p => `  ${p.name}: ${p.propType};`).join('\n');
      code += `export interface ${node.name}${typeParams} {\n${props}\n}\n\n`;
    } else if (node.type === 'typeAlias') {
      const typeParams = node.typeParameters?.length ? `<${node.typeParameters.join(', ')}>` : '';
      code += `export type ${node.name}${typeParams} = ${node.targetType};\n\n`;
    } else if (node.type === 'class') {
      const typeParams = node.typeParameters?.length ? `<${node.typeParameters.join(', ')}>` : '';
      const ext = node.extends ? ` extends ${node.extends}` : '';
      const impl = node.implements?.length ? ` implements ${node.implements.join(', ')}` : '';
      const props = node.properties.map(p => {
        const stat = p.isStatic ? 'static ' : '';
        const vis = p.visibility ? `${p.visibility} ` : '';
        const init = p.initializer ? ` = ${p.initializer}` : '';
        return `  ${vis}${stat}${p.name}: ${p.propType}${init};`;
      }).join('\n');
      // Method bodies see the class fields, so `c:field = x` assigns the field.
      const fieldNames = node.properties.map(p => p.name);
      const methods = node.methods.map(m => {
        const mTypeParams = m.typeParameters?.length ? `<${m.typeParameters.join(', ')}>` : '';
        const mParams = m.parameters.map(p => `${p.name}: ${p.paramType}`).join(', ');
        const mRetType = m.returnType !== 'void' ? `: ${m.returnType}` : '';
        const mAsyncStr = m.isAsync ? 'async ' : '';
        const mGenStr = m.isGenerator ? '*' : '';
        const mStat = m.isStatic ? 'static ' : '';
        const mVis = m.visibility ? `${m.visibility} ` : '';
        // Method bodies see the class fields and their own parameters, so
        // `c:field = x` assigns the field while `c:param = x` must assign the
        // parameter. Without the parameter names the generator emitted
        // `const step = step + 1;`, which is a self-referencing TDZ error.
        const mParamNames = m.parameters.map(p => p.name);
        const mBodyText = `    ${expandShorthandBody(m.body, fieldNames, mParamNames)}`;
        return `  ${mVis}${mStat}${mAsyncStr}${m.name}${mGenStr}${mTypeParams}(${mParams})${mRetType} {\n${mBodyText}\n  }`;
      }).join('\n');
      code += `export class ${node.name}${typeParams}${ext}${impl} {\n${props}\n${methods}\n}\n\n`;
    }
  }

  return await formatCode(code.trim());
}
