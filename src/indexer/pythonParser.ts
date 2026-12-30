import type {
  AgentSymbolEntry,
  AgentNodeEntry,
  AgentSymbolPosition,
  AgentNodeKind,
} from './agentAliasTypes.js';

export interface PythonBlock {
  kind: 'class' | 'def' | 'if' | 'for' | 'while' | 'try' | 'except' | 'with';
  name: string;
  indent: number;
  startLine: number;
  endLine: number;
  alias?: string; // e.g. A.C1, A.F1, A.C1.M1
  symbolIdx?: number;
}

export interface PythonNode {
  kind: AgentNodeKind;
  description: string;
  preview: string;
  startLine: number;
  endLine: number;
}

export interface PythonParseResult {
  symbols: AgentSymbolEntry[];
  nodes: AgentNodeEntry[];
}

/**
 * Truncates text for preview
 */
function truncate(text: string, len: number): string {
  if (text.length <= len) return text;
  return text.substring(0, len) + '...';
}

export function parsePythonForIndex(
  source: string,
  fileAlias: string,
  normRel: string,
  existingByKey: Map<string, string>
): PythonParseResult {
  const lines = source.split('\n');
  const symbols: AgentSymbolEntry[] = [];
  const nodes: AgentNodeEntry[] = [];
  
  const stack: PythonBlock[] = [];
  
  let classIdx = 1;
  let fnIdx = 1;
  let varIdx = 1;

  // Track node indices for current scope
  let loopIdx = 1, ifIdx = 1, retIdx = 1, callIdx = 1, varNodeIdx = 1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const lineNum = i + 1;
    
    // Skip empty lines and full comments
    if (line.trim() === '' || line.trim().startsWith('#')) continue;

    const indent = line.search(/\S|$/); // number of leading spaces
    const trimmed = line.trim();

    // Pop stack to match current indentation
    while (stack.length > 0 && stack[stack.length - 1]!.indent >= indent) {
      const top = stack.pop()!;
      top.endLine = lineNum - 1;
      
      // Update symbol position if it's a class or def
      const sym = symbols.find(s => s.alias === top.alias);
      if (sym) {
        sym.position.endLine = top.endLine;
      }
      
      // Reset node indices when a function scope ends
      if (top.kind === 'def') {
        loopIdx = 1; ifIdx = 1; retIdx = 1; callIdx = 1; varNodeIdx = 1;
      }
    }

    // Determine current parent symbol (function or method)
    let parentAlias = fileAlias;
    let parentName = '';
    
    for (let j = stack.length - 1; j >= 0; j--) {
      if (stack[j]!.kind === 'def' || stack[j]!.kind === 'class') {
        parentAlias = stack[j]!.alias!;
        parentName = stack[j]!.name;
        break;
      }
    }

    // Parse structures
    if (trimmed.startsWith('class ')) {
      const match = trimmed.match(/^class\s+([a-zA-Z0-9_]+)/);
      if (match) {
        const name = match[1]!;
        const identityKey = `symbol:class:${normRel}:${name}`;
        
        let alias: string;
        if (existingByKey.has(identityKey)) {
          alias = existingByKey.get(identityKey)!;
          const num = parseInt(alias.replace(`${fileAlias}.C`, ''), 10);
          if (!isNaN(num) && num >= classIdx) classIdx = num + 1;
        } else {
          alias = `${fileAlias}.C${classIdx++}`;
        }

        symbols.push({
          alias,
          fileAlias,
          kind: 'class',
          name,
          signature: `class ${name}`,
          exported: true, // Python classes are usually accessible
          position: { startLine: lineNum, endLine: lineNum, startColumn: indent + 1, endColumn: line.length + 1 },
          identityKey,
          status: 'active',
        });

        stack.push({ kind: 'class', name, indent, startLine: lineNum, endLine: lineNum, alias, symbolIdx: symbols.length - 1 });
      }
    } else if (trimmed.startsWith('def ')) {
      const match = trimmed.match(/^def\s+([a-zA-Z0-9_]+)/);
      if (match) {
        const name = match[1]!;
        
        // Is it a method?
        const isMethod = stack.length > 0 && stack[stack.length - 1]!.kind === 'class';
        let alias: string;
        let identityKey: string;
        let kind: 'function' = 'function';

        if (isMethod) {
          const classAlias = stack[stack.length - 1]!.alias!;
          const className = stack[stack.length - 1]!.name;
          identityKey = `symbol:method:${normRel}:${className}:${name}`;
          
          if (existingByKey.has(identityKey)) {
            alias = existingByKey.get(identityKey)!;
          } else {
            // Find next available M index for this class (not robust but fine for now, assume sequential parsing)
            const mCount = symbols.filter(s => s.alias.startsWith(`${classAlias}.M`)).length + 1;
            alias = `${classAlias}.M${mCount}`;
          }
        } else {
          identityKey = `symbol:function:${normRel}:${name}`;
          if (existingByKey.has(identityKey)) {
            alias = existingByKey.get(identityKey)!;
            const num = parseInt(alias.replace(`${fileAlias}.F`, ''), 10);
            if (!isNaN(num) && num >= fnIdx) fnIdx = num + 1;
          } else {
            alias = `${fileAlias}.F${fnIdx++}`;
          }
        }

        symbols.push({
          alias,
          fileAlias,
          kind,
          name,
          signature: `def ${name}`,
          exported: true,
          position: { startLine: lineNum, endLine: lineNum, startColumn: indent + 1, endColumn: line.length + 1 },
          identityKey,
          status: 'active',
        });

        stack.push({ kind: 'def', name, indent, startLine: lineNum, endLine: lineNum, alias, symbolIdx: symbols.length - 1 });
      }
    } else {
      // It's a statement inside a block or global scope
      // We only extract nodes if we are inside a function or method
      const currentDef = stack.slice().reverse().find(s => s.kind === 'def');
      if (currentDef && currentDef.alias) {
        let nodeKind: AgentNodeKind | null = null;
        let description = '';
        let nodeAlias = '';

        if (trimmed.startsWith('if ') || trimmed.startsWith('elif ')) {
          nodeKind = 'if';
          description = `if (${truncate(trimmed, 40)})`;
          nodeAlias = `${currentDef.alias}.IF${ifIdx++}`;
          stack.push({ kind: 'if', name: 'if', indent, startLine: lineNum, endLine: lineNum });
        } else if (trimmed.startsWith('for ') || trimmed.startsWith('while ')) {
          nodeKind = 'loop';
          description = `loop at line ${lineNum}`;
          nodeAlias = `${currentDef.alias}.L${loopIdx++}`;
          stack.push({ kind: 'for', name: 'loop', indent, startLine: lineNum, endLine: lineNum });
        } else if (trimmed.startsWith('return ') || trimmed === 'return') {
          nodeKind = 'return';
          description = truncate(trimmed, 40);
          nodeAlias = `${currentDef.alias}.R${retIdx++}`;
        } else if (trimmed.match(/^[a-zA-Z0-9_.]+\s*=/)) {
          // Assignment
          nodeKind = 'variable';
          const vName = trimmed.split('=')[0]!.trim();
          description = `var ${vName}`;
          nodeAlias = `${currentDef.alias}.V${varNodeIdx++}`;
        } else if (trimmed.match(/^[a-zA-Z0-9_.]+\(/)) {
          // Call
          nodeKind = 'call';
          description = truncate(trimmed, 40);
          nodeAlias = `${currentDef.alias}.C${callIdx++}`;
        }

        if (nodeKind) {
          nodes.push({
            alias: nodeAlias,
            parentAlias: currentDef.alias,
            kind: nodeKind,
            description,
            preview: truncate(trimmed, 60),
            position: { startLine: lineNum, endLine: lineNum, startColumn: indent + 1, endColumn: line.length + 1 },
            identityKey: `node:${nodeKind}:${normRel}:${currentDef.name}:near:${description.slice(0, 40)}`,
            status: 'active',
          });
        }
      } else if (!currentDef && stack.length === 0) {
        // Global variables / top level assignments
        if (trimmed.match(/^[a-zA-Z0-9_.]+\s*=/)) {
          const vName = trimmed.split('=')[0]!.trim();
          const identityKey = `symbol:variable:${normRel}:${vName}`;
          let alias: string;
          if (existingByKey.has(identityKey)) {
            alias = existingByKey.get(identityKey)!;
            const num = parseInt(alias.replace(`${fileAlias}.V`, ''), 10);
            if (!isNaN(num) && num >= varIdx) varIdx = num + 1;
          } else {
            alias = `${fileAlias}.V${varIdx++}`;
          }

          symbols.push({
            alias,
            fileAlias,
            kind: 'variable',
            name: vName,
            signature: `var ${vName}`,
            exported: true,
            position: { startLine: lineNum, endLine: lineNum, startColumn: indent + 1, endColumn: line.length + 1 },
            identityKey,
            status: 'active',
          });
        }
      }
    }
  }

  // Close remaining blocks
  for (const block of stack) {
    if (block.alias) {
      const sym = symbols.find(s => s.alias === block.alias);
      if (sym) {
        sym.position.endLine = lines.length;
      }
    }
  }

  return { symbols, nodes };
}
