import { Project, SyntaxKind, Node, SourceFile } from 'ts-morph';
import * as path from 'path';
import { promises as fs } from 'fs';
import { applyTextPatch } from './textPatchApplier.js';
import { createSnapshots, rollbackSnapshots } from '../tx/index.js';
import { isCompactOpcodeDsl, parse, parseCompactOpcodeDsl, parseCompactHtmlDsl, parseCompactCssDsl } from '../parser/index.js';
import { buildIr } from '../ir/index.js';
import { generate, generatePython, generateJs, generateHtml, generateCss, generateCSharp, generateJava } from '../generator/index.js';
import { generateCFamily } from '../generator/cFamily.js';
import type {
  OpcodePatch,
  OpcodePatchDiagnostic,
  OpcodePatchPlan,
  OpcodePatchApplyResult,
  UpdateNodePatch,
  InsertNodePatch,
  DeleteNodePatch,
  UpdateFunctionPatch,
  InsertStatementPatch,
  CreateFilePatch,
  OpcodePatchRisk,
} from './opcodePatchTypes.js';
import type {
  AgentAliasRegistry,
  AgentNodeRegistry,
  AgentSymbolEntry,
  AgentNodeEntry,
} from '../indexer/agentAliasTypes.js';

// ── Registry load helpers ─────────────────────────────────────────────────

interface Registries {
  aliasRegistry: AgentAliasRegistry;
  nodeRegistry: AgentNodeRegistry;
  rootDir: string;
  /** v5: folder slot numbering from .tmc/map.json (byNum: "1" -> "src/orders") */
  folderByNum?: Record<string, string> | undefined;
}

async function loadRegistries(tmcDir: string): Promise<Registries | { error: OpcodePatchDiagnostic }> {
  let aliasRegistry: AgentAliasRegistry;
  let nodeRegistry: AgentNodeRegistry;
  let rootDir: string;

  try {
    const raw = await fs.readFile(path.join(tmcDir, 'aliases.json'), 'utf-8');
    aliasRegistry = JSON.parse(raw) as AgentAliasRegistry;
  } catch {
    return {
      error: {
        code: 'REGISTRY_NOT_FOUND',
        message: `Cannot load ${path.join(tmcDir, 'aliases.json')}. Run 'tmc index --agent' first.`,
        severity: 'error',
      },
    };
  }

  try {
    const raw = await fs.readFile(path.join(tmcDir, 'nodes.json'), 'utf-8');
    nodeRegistry = JSON.parse(raw) as AgentNodeRegistry;
  } catch {
    return {
      error: {
        code: 'NODE_REGISTRY_NOT_FOUND',
        message: `Cannot load ${path.join(tmcDir, 'nodes.json')}. Run 'tmc index --agent' first.`,
        severity: 'error',
      },
    };
  }

  try {
    const raw = await fs.readFile(path.join(tmcDir, 'repo-index.json'), 'utf-8');
    const repoIndex = JSON.parse(raw) as { rootDir?: string };
    rootDir = repoIndex.rootDir ?? process.cwd();
  } catch {
    rootDir = process.cwd();
  }

  // v5: folder slot numbering (map.json) — optional, used by numbered +P addresses
  let folderByNum: Record<string, string> | undefined;
  try {
    const raw = await fs.readFile(path.join(tmcDir, 'map.json'), 'utf-8');
    const mj = JSON.parse(raw) as { folderNumbers?: { byNum?: Record<string, string> } };
    folderByNum = mj.folderNumbers?.byNum;
  } catch { /* map.json not generated yet (v4 projects) */ }

  return { aliasRegistry, nodeRegistry, rootDir, folderByNum };
}

// ── Alias resolution ──────────────────────────────────────────────────────

interface AliasLookups {
  fileByAlias: Map<string, string>;              // "A" → "src/..."
  symbolByAlias: Map<string, AgentSymbolEntry>;  // "A.F1" → entry
  nodeByAlias: Map<string, AgentNodeEntry>;       // "A.F1.R1" → entry
  folderByNum?: Record<string, string> | undefined; // v5: "1" → "src/orders"
}

function buildLookups(reg: AgentAliasRegistry, nodeReg: AgentNodeRegistry, folderByNum?: Record<string, string>): AliasLookups {
  const fileByAlias = new Map<string, string>();
  const symbolByAlias = new Map<string, AgentSymbolEntry>();
  const nodeByAlias = new Map<string, AgentNodeEntry>();

  for (const f of reg.files) {
    if (f.status === 'active') fileByAlias.set(f.alias, f.path);
    if (f.status === 'tombstone') fileByAlias.set(f.alias, '__TOMBSTONE__');
  }
  for (const s of reg.symbols) {
    if (s.status === 'active') symbolByAlias.set(s.alias, s);
  }
  for (const n of nodeReg.nodes) {
    if (n.status === 'active') nodeByAlias.set(n.alias, n);
  }

  return { fileByAlias, symbolByAlias, nodeByAlias, ...(folderByNum ? { folderByNum } : {}) };
}

/**
 * Extract file alias from any alias (first segment before '.')
 * "A.F1.R1" → "A"
 */
function fileAliasOf(target: string): string {
  return target.split('.')[0]!;
}

/**
 * Extract symbol alias from a node alias
 * "A.F1.R1" → "A.F1"
 */
function symbolAliasOf(target: string): string {
  const parts = target.split('.');
  return parts.slice(0, 2).join('.');
}

// ── Plan building ─────────────────────────────────────────────────────────

function buildPlan(
  patch: OpcodePatch,
  lookups: AliasLookups,
): { plan: OpcodePatchPlan } | { error: OpcodePatchDiagnostic } {
  if (patch.kind === 'create_file') {
    const p = patch as CreateFilePatch;
    const normalizedPath = path.normalize(p.path).replace(/\\/g, '/');
    const segments = normalizedPath.split('/');

    if (path.isAbsolute(p.path) || segments.includes('..') || normalizedPath.startsWith('../')) {
      return {
        error: {
          code: 'INVALID_FILE_PATH',
          message: `+FILE path must be a relative path inside the repository: ${p.path}`,
          severity: 'error',
        },
      };
    }

    if (!normalizedPath || normalizedPath === '.') {
      return {
        error: {
          code: 'INVALID_FILE_PATH',
          message: '+FILE path cannot be empty',
          severity: 'error',
        },
      };
    }

    return {
      plan: {
        patch: { ...p, target: normalizedPath, path: normalizedPath },
        filePath: normalizedPath,
        functionName: '(file)',
        description: `create file ${normalizedPath}`,
        risk: 'medium',
      },
    };
  }

  const target = patch.target;
  const fileAlias = fileAliasOf(target);

  // ── v4/v5 replace_fn: +P / A1.F1 or +P / 1/orderService.ts.F2 ───────────────────────
  if (patch.kind === 'replace_fn') {
    const p = patch as import('./opcodePatchTypes.js').ReplaceFnPatch;
    let filePath: string | undefined;
    let aliasOfFile: string | undefined;
    if (p.numberedFile) {
      // v5: folder slot number + file name, resolved through the folder numbering in map.json
      const nm = /^(\d+)\/([A-Za-z0-9_.\-/]+)$/.exec(p.numberedFile);
      if (!nm) return { error: { code: 'INVALID_ALIAS_FORMAT', message: `${p.target}`, severity: 'error' } };
      const num = nm[1]!;
      const fileName = nm[2]!;
      const folder = lookups.folderByNum?.[num];
      if (folder === undefined) {
        return { error: { code: 'UNKNOWN_FOLDER', message: `${p.target}: folder number ${num} not in map (run 'tmc map .' first)`, severity: 'error' } };
      }
      filePath = (folder === '' ? '' : folder + '/') + fileName;
      for (const [a, fp] of lookups.fileByAlias) if (fp === filePath) { aliasOfFile = a; break; }
      if (!aliasOfFile) return { error: { code: 'UNKNOWN_FILE', message: `${p.target}: file ${filePath} not indexed`, severity: 'error' } };
      const wantedSym = `${aliasOfFile}.F${p.fnIndex}`;
      const sym = lookups.symbolByAlias.get(wantedSym);
      if (!sym || sym.fileAlias !== aliasOfFile) {
        return { error: { code: 'UNKNOWN_FUNCTION', message: `${p.target}: function F${p.fnIndex} does not exist in ${filePath}. +P only edits an existing function.`, severity: 'error' } };
      }
      return { plan: { patch, filePath, functionName: sym.name, description: `replace function ${p.target} (${sym.name}) with new body`, risk: 'medium' } };
    }
    if (lookups.fileByAlias.get(p.fileAlias) === '__TOMBSTONE__') {
      return { error: { code: 'ALIAS_TOMBSTONED', message: `${p.target}`, severity: 'error' } };
    }
    filePath = lookups.fileByAlias.get(p.fileAlias);
    if (!filePath) {
      return { error: { code: 'UNKNOWN_ALIAS', message: `${p.fileAlias} (${p.target})`, severity: 'error' } };
    }
    // F<n> must exist in this file: the alias registry lists symbols as "<fileAlias>.F<k>"
    // in the same order the file indexer assigns them (F1 = first function in file order).
    const wantedSymAlias = `${p.fileAlias}.F${p.fnIndex}`;
    const sym = lookups.symbolByAlias.get(wantedSymAlias);
    if (!sym || sym.fileAlias !== p.fileAlias) {
      return {
        error: {
          code: 'UNKNOWN_FUNCTION',
          message: `${p.target}: function F${p.fnIndex} does not exist in ${p.fileAlias} (${filePath}). +P only edits an existing function; do not use it to add new ones.`,
          severity: 'error',
        },
      };
    }
    return {
      plan: {
        patch,
        filePath,
        functionName: sym.name,
        description: `replace function ${p.target} (${sym.name}) with new body`,
        risk: 'medium',
      },
    };
  }

  // Check tombstone
  if (lookups.fileByAlias.get(fileAlias) === '__TOMBSTONE__') {
    return { error: { code: 'ALIAS_TOMBSTONED', message: `${target}`, severity: 'error' } };
  }

  // Resolve file path
  const filePath = lookups.fileByAlias.get(fileAlias);
  if (!filePath) {
    return { error: { code: 'UNKNOWN_ALIAS', message: `${target}`, severity: 'error' } };
  }

  const parts = target.split('.');
  const isMethodSymbol = parts.length === 3 && parts[2]!.startsWith('M');
  const isNode = parts.length > 2 && !isMethodSymbol;

  // ── Node-level target (3+ parts: A.F1.R1 or A.C1.M1.R1) ─────────────────────────────
  if (isNode) {
    let sym = null;
    for (let len = parts.length - 1; len >= 2; len--) {
      const candidate = parts.slice(0, len).join('.');
      if (lookups.symbolByAlias.has(candidate)) {
        sym = lookups.symbolByAlias.get(candidate);
        break;
      }
    }
    let nodeEntry = lookups.nodeByAlias.get(target);
    if (!nodeEntry) {
      if (/\.I\d+$/.test(target)) {
        const alt = target.replace(/\.I(\d+)$/, '.IF$1');
        nodeEntry = lookups.nodeByAlias.get(alt);
      } else if (/\.IF\d+$/.test(target)) {
        const alt = target.replace(/\.IF(\d+)$/, '.I$1');
        nodeEntry = lookups.nodeByAlias.get(alt);
      }
    }
    if (!nodeEntry) {
      return { error: { code: 'UNKNOWN_ALIAS', message: `${target}`, severity: 'error' } };
    }

    // Kind mismatch validation for update_node
    if (patch.kind === 'update_node') {
      const p = patch as UpdateNodePatch;
      if ('expr' in p.changes && nodeEntry.kind !== 'return' && nodeEntry.kind !== 'jsx') {
        // Text-applier languages rewrite a variable initializer line directly.
        const textApplierExt = /\.(py|java|cs|go|rs|c|h|cc|cpp|cxx|hpp|kt|dart|scala|php|rb)$/i.test(filePath);
        if (!(textApplierExt && nodeEntry.kind === 'variable')) {
          return {
            error: {
              code: 'NODE_KIND_MISMATCH',
              message: `expected return or jsx, got ${nodeEntry.kind}. expr update only works on return/jsx nodes.`,
              severity: 'error',
            },
          };
        }
      }
      if ('init' in p.changes && nodeEntry.kind !== 'loop') {
        return {
          error: {
            code: 'NODE_KIND_MISMATCH',
            message: `expected loop, got ${nodeEntry.kind}. init update only works on loop nodes.`,
            severity: 'error',
          },
        };
      }
    }

    const risk: OpcodePatchRisk = patch.kind === 'delete_node' ? 'high' : 'low';
    const description = describeNodePatch(patch, nodeEntry);
    const functionName = sym ? sym.name : '(top-level)';
    return { plan: { patch, filePath, functionName, description, risk } };
  }

  // ── Symbol-level target (2 parts: A.F1 or 3 parts: A.C1.M1) ──────────────────────────────
  if (parts.length === 2 || isMethodSymbol) {
    const sym = lookups.symbolByAlias.get(target);
    if (!sym) {
      return { error: { code: 'UNKNOWN_ALIAS', message: `${target}`, severity: 'error' } };
    }

    const risk: OpcodePatchRisk = patch.kind === 'insert_node' ? 'medium' : 'low';
    const description = describeFunctionPatch(patch, sym);
    return { plan: { patch, filePath, functionName: sym.name, description, risk } };
  }

  return {
    error: {
      code: 'INVALID_ALIAS_FORMAT',
      message: `Cannot determine target type for: ${target}`,
      severity: 'error',
    },
  };
}

function describeNodePatch(patch: OpcodePatch, node: AgentNodeEntry): string {
  if (patch.kind === 'delete_node') return `delete ${node.kind} node at ${patch.target}`;
  if (patch.kind === 'update_node') {
    const p = patch as UpdateNodePatch;
    if (p.changes['expr']) return `update return expression → ${p.changes['expr']}`;
    if (p.changes['init']) return `update loop init → ${p.changes['init']}`;
    return `update node ${patch.target}`;
  }
  return `patch ${patch.target}`;
}

function describeFunctionPatch(patch: OpcodePatch, sym: AgentSymbolEntry): string {
  if (patch.kind === 'insert_node') {
    const p = patch as InsertNodePatch;
    if (p.nodeKind === 'return') {
      return `insert return ${p.fields['expr'] ?? ''} into ${sym.name}`;
    }
    return `insert if (${p.fields['cond'] ?? ''}) into ${sym.name}`;
  }
  if (patch.kind === 'insert_statement') {
    const p = patch as InsertStatementPatch;
    return `insert statement into ${sym.name}: ${p.statement.slice(0, 40)}`;
  }
  if (patch.kind === 'update_function') {
    const p = patch as UpdateFunctionPatch;
    if (p.changes['ret']) return `update return of ${sym.name} → ${p.changes['ret']}`;
    return `update function ${sym.name}`;
  }
  return `patch function ${sym.name}`;
}

// ── ts-morph application ──────────────────────────────────────────────────

const LOOP_KINDS = [
  SyntaxKind.ForStatement,
  SyntaxKind.ForOfStatement,
  SyntaxKind.ForInStatement,
  SyntaxKind.WhileStatement,
  SyntaxKind.DoStatement,
];

/**
 * Index of the function's top-level trailing `return`, or undefined.
 *
 * An inserted guard is meaningless after the return it is supposed to guard,
 * so this is where a new statement has to go.
 */
function findTrailingReturn(fn: Node): number | undefined {
  const body = (fn as unknown as { getBody?: () => Node | undefined }).getBody?.();
  if (!body || !body.isKind(SyntaxKind.Block)) return undefined;
  const statements = (body as unknown as { getStatements?: () => Node[] }).getStatements?.();
  if (!Array.isArray(statements)) return undefined;
  for (let i = statements.length - 1; i >= 0; i--) {
    const stmt = statements[i];
    if (stmt && stmt.isKind(SyntaxKind.ReturnStatement)) return i;
  }
  return undefined;
}

function findNodeAtLine(
  sourceFile: SourceFile,
  fn: Node,
  targetLine: number,
  kinds: SyntaxKind[],
): Node | undefined {
  for (const k of kinds) {
    const found = fn.getDescendantsOfKind(k).find(n => {
      const { line } = sourceFile.getLineAndColumnAtPos(n.getStart());
      return line + 1 === targetLine;
    });
    if (found) return found;
  }
  return undefined;
}

/**
 * Find a function declaration by name anywhere in the file.
 *
 * `sourceFile.getFunctions()` returns only top-level declarations, while the
 * indexer walks every descendant. Browser code is routinely wrapped in an IIFE
 * (`(() => { function f() {} })()`), so the indexer published an alias for a
 * function the applier then reported as FUNCTION_NOT_FOUND -- the two halves of
 * the pipeline disagreed about what the file contains.
 */
function findFunctionDeclaration(sourceFile: SourceFile, name: string) {
  const topLevel = sourceFile.getFunctions().find(f => f.getName() === name);
  if (topLevel) {
    return topLevel;
  }
  return sourceFile
    .getDescendantsOfKind(SyntaxKind.FunctionDeclaration)
    .find(f => f.getName() === name);
}

function applyPatchToSource(
  patch: OpcodePatch,
  plan: OpcodePatchPlan,
  sourceFile: SourceFile,
  nodeByAlias: Map<string, AgentNodeEntry>,
  symbolByAlias: Map<string, AgentSymbolEntry>,
): OpcodePatchDiagnostic | null {
  let fn: Node | undefined;

  // Try to find as a function declaration anywhere in the file
  fn = findFunctionDeclaration(sourceFile, plan.functionName);
  
  // If not found, try to find it as a method or constructor in any class
  if (!fn) {
    for (const cls of sourceFile.getClasses()) {
      if (plan.functionName === 'constructor') {
        fn = cls.getConstructors().find(c => c.getBody() !== undefined) || cls.getConstructors()[0];
      } else {
        fn = cls.getMethods().find(m => m.getName() === plan.functionName);
      }
      if (fn) break;
    }
  }

  // Try to find as a variable declaration (e.g., arrow function component)
  if (!fn) {
    for (const varStmt of sourceFile.getVariableStatements()) {
      for (const decl of varStmt.getDeclarations()) {
        if (decl.getName() === plan.functionName) {
          const init = decl.getInitializer();
          if (init && (init.getKind() === SyntaxKind.ArrowFunction || init.getKind() === SyntaxKind.FunctionExpression)) {
            fn = init;
            break;
          }
        }
      }
      if (fn) break;
    }
  }

  // Same reasoning as above: an arrow function declared inside an IIFE is indexed
  // just like a top-level one, so it must be reachable here too.
  if (!fn) {
    for (const varStmt of sourceFile.getDescendantsOfKind(SyntaxKind.VariableStatement)) {
      for (const decl of varStmt.getDeclarations()) {
        if (decl.getName() === plan.functionName) {
          const init = decl.getInitializer();
          if (init && (init.getKind() === SyntaxKind.ArrowFunction || init.getKind() === SyntaxKind.FunctionExpression)) {
            fn = init;
            break;
          }
        }
      }
      if (fn) break;
    }
  }

  // Try to find as default export
  if (!fn && plan.functionName === 'default') {
    for (const exp of sourceFile.getExportAssignments()) {
      const expr = exp.getExpression();
      if (expr && (expr.getKind() === SyntaxKind.ArrowFunction || expr.getKind() === SyntaxKind.FunctionExpression)) {
        fn = expr;
        break;
      }
    }
  }

  if (!fn) {
    return {
      code: 'FUNCTION_NOT_FOUND',
      message: `Function or Method '${plan.functionName}' not found in ${plan.filePath}`,
      severity: 'error',
    };
  }

  // ── update_node ───────────────────────────────────────────────────────
  if (patch.kind === 'update_node') {
    const p = patch as UpdateNodePatch;
    const nodeEntry = nodeByAlias.get(p.target);
    if (!nodeEntry) {
      return { code: 'UNKNOWN_ALIAS', message: p.target, severity: 'error' };
    }
    const targetLine = nodeEntry.position.startLine;

    // Return expression or JSX expression update
    if ('expr' in p.changes) {
      if (nodeEntry.kind === 'jsx') {
        const jsxNode = findNodeAtLine(sourceFile, fn, targetLine, [SyntaxKind.JsxElement, SyntaxKind.JsxSelfClosingElement]);
        if (!jsxNode) {
          return { code: 'NODE_NOT_FOUND', message: `JSX node at line ${targetLine} not found`, severity: 'error' };
        }
        jsxNode.replaceWithText(p.changes['expr']!);
        return null;
      } else {
        const ret = findNodeAtLine(sourceFile, fn, targetLine, [SyntaxKind.ReturnStatement]);
        if (!ret) {
          return { code: 'NODE_NOT_FOUND', message: `Return node at line ${targetLine} not found`, severity: 'error' };
        }
        ret.replaceWithText(`return ${p.changes['expr']!};`);
        return null;
      }
    }

    // Loop init update
    if ('init' in p.changes) {
      const loop = findNodeAtLine(sourceFile, fn, targetLine, [SyntaxKind.ForStatement]);
      if (!loop) {
        return {
          code: 'NODE_NOT_FOUND',
          message: `For loop at line ${targetLine} not found. init update only supports for loops.`,
          severity: 'error',
        };
      }
      const forStmt = loop.asKindOrThrow(SyntaxKind.ForStatement);
      const init = forStmt.getInitializer();
      if (!init) {
        return { code: 'UNSUPPORTED_OPERATION', message: 'For loop has no initializer', severity: 'error' };
      }
      if (init.isKind(SyntaxKind.VariableDeclarationList)) {
        const firstDecl = init.getDeclarations()[0];
        if (!firstDecl) {
          return { code: 'UNSUPPORTED_OPERATION', message: 'For loop initializer has no declaration', severity: 'error' };
        }
        const initExpr = firstDecl.getInitializer();
        if (!initExpr) {
          return { code: 'UNSUPPORTED_OPERATION', message: 'For loop variable has no initializer', severity: 'error' };
        }
        initExpr.replaceWithText(p.changes['init']!);
        return null;
      }
      return { code: 'UNSUPPORTED_OPERATION', message: 'Unsupported loop initializer type', severity: 'error' };
    }

    return {
      code: 'UNSUPPORTED_OPERATION',
      message: `Unknown change keys: ${Object.keys(p.changes).join(', ')}`,
      severity: 'error',
    };
  }

  // ── insert_node (if / return) ─────────────────────────────────────────
  if (patch.kind === 'insert_node') {
    const p = patch as InsertNodePatch;
    let statement: string;
    if (p.nodeKind === 'return') {
      const expr = normalizeReturnExpression(p.fields['expr'] ?? p.fields['body'] ?? '');
      if (!expr) {
        return { code: 'MISSING_VALUE', message: 'return insert requires expr', severity: 'error' };
      }
      statement = `return ${expr};`;
    } else {
      if (p.nodeKind !== 'if') {
        // `while`/`loop` were accepted by the parser but the applier used to
        // emit them as `if`, silently changing the meaning of the patch and
        // reporting success. Refuse instead of guessing.
        return {
          code: 'UNSUPPORTED_OPERATION',
          message: `insert_node '${p.nodeKind}' is not supported; only 'if' and 'return' are implemented`,
          severity: 'error',
        };
      }
      const cond = (p.fields['cond'] ?? '').trim();
      const body = (p.fields['body'] ?? '').trim();
      if (!cond) {
        return { code: 'MISSING_VALUE', message: 'if insert requires cond', severity: 'error' };
      }
      if (!body) {
        return { code: 'MISSING_VALUE', message: 'if insert requires body', severity: 'error' };
      }
      // The body is a statement, not a block. `return 0` is common; a nested
      // `return` inside an if would be dead code, so a return body becomes the
      // guard itself (early return) rather than a nested block.
      const returnMatch = body.match(/^return\b\s*(.*?);?$/s);
      if (returnMatch) {
        const expr = normalizeReturnExpression(returnMatch[1] ?? '');
        statement = `if (${cond}) return ${expr || 'undefined'};`;
      } else {
        const bodyLine = body.endsWith(';') ? body : `${body};`;
        statement = `if (${cond}) {\n  ${bodyLine}\n}`;
      }
    }
    // A guard has to land *before* the function's existing return, otherwise it
    // is dead code. `addStatements` appends, which silently produced
    // `return n; if (n < 0) return 0;` and reported success.
    const anchor = findTrailingReturn(fn);
    if (anchor === undefined) {
      if (typeof (fn as any).addStatements !== 'function') {
        return { code: 'UNSUPPORTED_OPERATION', message: 'Function node does not support addStatements', severity: 'error' };
      }
      (fn as any).addStatements([statement]);
      return null;
    }

    // ts-morph's positional overload is `insertStatements(index, ...text)`.
    // Passing an array as the first argument is treated as the variadic list
    // and throws "statements is not iterable".
    (fn as any).insertStatements(anchor, statement);
    return null;
  }

  // ── delete_node ───────────────────────────────────────────────────────
  if (patch.kind === 'delete_node') {
    const p = patch as DeleteNodePatch;

    // A whole function/interface/class is addressed by a *symbol* alias
    // (`A.F2`), not a node alias. Removing it is part of the same contract as
    // editing a return, so it has to work here rather than erroring out.
    const symbolEntry = symbolByAlias.get(p.target);
    if (symbolEntry) {
      if (symbolEntry.kind === 'function') {
        const target = findFunctionDeclaration(sourceFile, symbolEntry.name);
        if (!target) {
          return { code: 'NODE_NOT_FOUND', message: `Function '${symbolEntry.name}' not found`, severity: 'error' };
        }
        target.remove();
        return null;
      }
      if (symbolEntry.kind === 'interface') {
        const target = sourceFile.getInterfaces().find(i => i.getName() === symbolEntry.name);
        if (!target) {
          return { code: 'NODE_NOT_FOUND', message: `Interface '${symbolEntry.name}' not found`, severity: 'error' };
        }
        target.remove();
        return null;
      }
      if (symbolEntry.kind === 'class') {
        const target = sourceFile.getClasses().find(c => c.getName() === symbolEntry.name);
        if (!target) {
          return { code: 'NODE_NOT_FOUND', message: `Class '${symbolEntry.name}' not found`, severity: 'error' };
        }
        target.remove();
        return null;
      }
      return {
        code: 'UNSUPPORTED_OPERATION',
        message: `Cannot delete symbol of kind '${symbolEntry.kind}'`,
        severity: 'error',
      };
    }

    const nodeEntry = nodeByAlias.get(p.target);
    if (!nodeEntry) {
      return { code: 'UNKNOWN_ALIAS', message: p.target, severity: 'error' };
    }
    const targetLine = nodeEntry.position.startLine;

    // Determine which kinds to look for
    let kindsToSearch: SyntaxKind[] = [];
    switch (nodeEntry.kind) {
      case 'loop':     kindsToSearch = LOOP_KINDS; break;
      case 'if':       kindsToSearch = [SyntaxKind.IfStatement]; break;
      case 'return':   kindsToSearch = [SyntaxKind.ReturnStatement]; break;
      case 'variable': kindsToSearch = [SyntaxKind.VariableDeclaration]; break;
      case 'call':     kindsToSearch = [SyntaxKind.CallExpression]; break;
      case 'jsx':      kindsToSearch = [SyntaxKind.JsxElement, SyntaxKind.JsxSelfClosingElement]; break;
    }

    if (kindsToSearch.length === 0) {
      return { code: 'UNSUPPORTED_OPERATION', message: `Cannot delete node of kind ${nodeEntry.kind}`, severity: 'error' };
    }

    const node = findNodeAtLine(sourceFile, fn, targetLine, kindsToSearch);
    if (!node) {
      return { code: 'NODE_NOT_FOUND', message: `${nodeEntry.kind} node at line ${targetLine} not found`, severity: 'error' };
    }

    // Navigate to removable statement
    let removable: Node = node;
    if (node.getKind() === SyntaxKind.VariableDeclaration) {
      const parent = node.getParent();
      if (parent) {
        const grandparent = parent.getParent();
        if (grandparent) removable = grandparent; // VariableStatement
      }
    } else if (node.getKind() === SyntaxKind.CallExpression) {
      const parent = node.getParent();
      if (parent?.getKind() === SyntaxKind.ExpressionStatement) {
        removable = parent;
      }
    }

    // ts-morph removes statements with .remove() on statement-level nodes
    if (typeof (removable as any).remove === 'function') {
      (removable as any).remove();
      return null;
    }
    removable.replaceWithText('');
    return null;
  }

  // ── update_function (ret=value) ───────────────────────────────────────
  if (patch.kind === 'update_function') {
    const p = patch as UpdateFunctionPatch;
    if ('ret' in p.changes) {
      const returns = fn.getDescendantsOfKind(SyntaxKind.ReturnStatement);
      if (returns.length === 0) {
        return { code: 'NODE_NOT_FOUND', message: `No return statement in function ${plan.functionName}`, severity: 'error' };
      }
      if (returns.length > 1) {
        const aliases = returns
          .map((_, idx) => {
            const symAlias = symbolAliasOf(p.target + '.X'); // file+func alias
            // Find which node alias corresponds
            return `${p.target}.R${idx + 1}`;
          })
          .join(' or ');
        return {
          code: 'AMBIGUOUS_RETURN',
          message: `Function '${plan.functionName}' has multiple return nodes. Use specific alias.`,
          input: `hint: use ${aliases}`,
          severity: 'error',
        };
      }
      returns[0]!.replaceWithText(`return ${p.changes['ret']!};`);
      return null;
    }

    return {
      code: 'UNSUPPORTED_OPERATION',
      message: `Unknown function-level change keys: ${Object.keys(p.changes).join(', ')}`,
      severity: 'error',
    };
  }

  // ── insert_statement ──────────────────────────────────────────────────
  if (patch.kind === 'insert_statement') {
    const p = patch as InsertStatementPatch;
    const stmt = p.statement.endsWith(';') ? p.statement : `${p.statement};`;
    if (typeof (fn as any).addStatements === 'function') {
      (fn as any).addStatements([stmt]);
    } else {
      return { code: 'UNSUPPORTED_OPERATION', message: 'Function node does not support addStatements', severity: 'error' };
    }
    return null;
  }

  return {
    code: 'UNSUPPORTED_OPERATION',
    message: `Unsupported patch kind: ${(patch as any).kind}`,
    severity: 'error',
  };
}

// ── Public API ─────────────────────────────────────────────────────────────

export interface ApplyOpcodePatchOptions {
  patches: OpcodePatch[];
  tmcDir?: string | undefined;
  dryRun?: boolean | undefined;
}

export async function applyOpcodePatches(
  options: ApplyOpcodePatchOptions
): Promise<OpcodePatchApplyResult> {
  const tmcDir = path.resolve(options.tmcDir ?? '.tmc');
  const dryRun = options.dryRun ?? false;
  const diagnostics: OpcodePatchDiagnostic[] = [];

  // Load registries
  const regsOrError = await loadRegistries(tmcDir);
  if ('error' in regsOrError) {
    return { ok: false, plans: [], applied: 0, diagnostics: [regsOrError.error], dryRun };
  }
  const { aliasRegistry, nodeRegistry, rootDir } = regsOrError;

  const lookups = buildLookups(aliasRegistry, nodeRegistry, regsOrError.folderByNum);

  // Build plans for all patches
  const plans: OpcodePatchPlan[] = [];
  const planErrors: OpcodePatchDiagnostic[] = [];

  for (const patch of options.patches) {
    const result = buildPlan(patch, lookups);
    if ('error' in result) {
      planErrors.push(result.error);
    } else {
      plans.push(result.plan);
    }
  }

  if (planErrors.length > 0) {
    return { ok: false, plans, applied: 0, diagnostics: planErrors, dryRun };
  }

  const createTargets = new Set<string>();
  for (const plan of plans) {
    if (plan.patch.kind !== 'create_file') continue;
    if (createTargets.has(plan.filePath)) {
      return {
        ok: false,
        plans,
        applied: 0,
        diagnostics: [{
          code: 'DUPLICATE_CREATE_FILE',
          message: `Multiple +FILE patches target the same path: ${plan.filePath}`,
          severity: 'error',
        }],
        dryRun,
      };
    }
    createTargets.add(plan.filePath);
  }

  // Group patches by file path
  const patchesByFile = new Map<string, Array<{ patch: OpcodePatch; plan: OpcodePatchPlan }>>();
  for (let i = 0; i < plans.length; i++) {
    const plan = plans[i]!;
    const patch = options.patches[i]!;
    const list = patchesByFile.get(plan.filePath) ?? [];
    list.push({ patch, plan });
    patchesByFile.set(plan.filePath, list);
  }

  let applied = 0;
  const snapshots = dryRun
    ? []
    : await createSnapshots(Array.from(patchesByFile.keys()).map(filePath => path.resolve(rootDir, filePath)));

  for (const [filePath, itemsOrig] of patchesByFile) {
    let items = itemsOrig;
    const fullPath = path.resolve(rootDir, filePath);
    const relativeToRoot = path.relative(rootDir, fullPath);
    if (relativeToRoot.startsWith('..') || path.isAbsolute(relativeToRoot)) {
      diagnostics.push({
        code: 'INVALID_FILE_PATH',
        message: `Patch target escapes repository root: ${filePath}`,
        severity: 'error',
      });
      continue;
    }

    const createItems = items.filter(item => item.patch.kind === 'create_file');
    if (createItems.length > 0) {
      if (items.length > createItems.length) {
        diagnostics.push({
          code: 'MIXED_CREATE_FILE_PATCH',
          message: `Cannot combine +FILE with other patches for the same path: ${filePath}`,
          severity: 'error',
        });
        continue;
      }

      try {
        await fs.access(fullPath);
        diagnostics.push({
          code: 'FILE_ALREADY_EXISTS',
          message: `Cannot create file because it already exists: ${filePath}`,
          severity: 'error',
        });
        continue;
      } catch {
        // Expected for create-file patches.
      }

      try {
        const createPatch = createItems[0]!.patch as CreateFilePatch;
        const contentResult = await renderCreateFileContent(createPatch);
        if ('error' in contentResult) {
          diagnostics.push(contentResult.error);
          continue;
        }

        if (!dryRun) {
          await fs.mkdir(path.dirname(fullPath), { recursive: true });
          await fs.writeFile(fullPath, contentResult.content, 'utf-8');
          applied += 1;
        }
      } catch (err: any) {
        diagnostics.push({
          code: 'APPLY_ERROR',
          message: `Error creating file ${filePath}: ${err.message || String(err)}`,
          severity: 'error',
        });
      }
      continue;
    }

    try {
      await fs.access(fullPath);
    } catch {
      diagnostics.push({
        code: 'FILE_NOT_FOUND',
        message: `Source file not found: ${fullPath}`,
        severity: 'error',
      });
      continue;
    }

    try {
      const ext = path.extname(fullPath).toLowerCase();

      // ── HTML/CSS/Python/Java/C#: use text-based applier ─────────────────────
      if (ext === '.html' || ext === '.htm' || ext === '.css' || ext === '.py' || ext === '.java' || ext === '.cs'
        || ext === '.go' || ext === '.rs' || ext === '.c' || ext === '.h' || ext === '.cc' || ext === '.cpp' || ext === '.cxx' || ext === '.hpp'
        || ext === '.kt' || ext === '.dart' || ext === '.scala' || ext === '.php' || ext === '.rb') {
        const result = await applyTextPatch(fullPath, items, lookups.nodeByAlias, lookups.symbolByAlias, { dryRun });
        if (!dryRun) {
          applied += result.applied;
        }
        diagnostics.push(...result.diagnostics);
        continue;
      }

      // ── TypeScript/TSX: use ts-morph applier ─────────────────────────
      const project = new Project({ compilerOptions: { allowJs: true } });
      const sourceFile = project.addSourceFileAtPath(fullPath);

      // ── v4: +P A1.F1 on TS/TSX files (async: regenerate, then swap the declaration) ──
      const replaceItems = items.filter(item => item.patch.kind === 'replace_fn');
      if (replaceItems.length > 0) {
        let ok = true;
        for (const { patch, plan } of replaceItems) {
          const rf = patch as import('./opcodePatchTypes.js').ReplaceFnPatch;
          const rendered = await renderFunctionDslToCode(rf.dsl, ext, plan.functionName);
          if ('error' in rendered) { diagnostics.push(rendered.error); ok = false; continue; }
          const decl = sourceFile
            .getDescendantsOfKind(SyntaxKind.FunctionDeclaration)
            .find(f => f.getName() === plan.functionName);
          if (!decl) {
            diagnostics.push({ code: 'UNKNOWN_FUNCTION', message: `${rf.target}: function '${plan.functionName}' not found in ${filePath}`, severity: 'error' });
            ok = false;
            continue;
          }
          decl.replaceWithText(rendered.content.replace(/\s+$/, ''));
          applied++;
        }
        if (ok && !dryRun) await sourceFile.save();
        items = items.filter(item => item.patch.kind !== 'replace_fn');
        if (items.length === 0) continue;
      }
      // Sort items bottom-up to prevent line drift
      items.sort((a, b) => {
        const lineA = getPatchStartLine(a.patch, lookups);
        const lineB = getPatchStartLine(b.patch, lookups);
        return lineB - lineA;
      });

      let fileApplied = 0;
      const fileDiagnostics: OpcodePatchDiagnostic[] = [];
      for (const { patch, plan } of items) {
        const err = applyPatchToSource(patch, plan, sourceFile, lookups.nodeByAlias, lookups.symbolByAlias);
        if (err) {
          fileDiagnostics.push(err);
        } else {
          fileApplied++;
        }
      }

      diagnostics.push(...fileDiagnostics);
      if (fileDiagnostics.some(d => d.severity === 'error')) {
        continue;
      }

      if (!dryRun) {
        await sourceFile.save();
        applied += fileApplied;
      }
    } catch (err: any) {
      diagnostics.push({
        code: 'APPLY_ERROR',
        message: `Error applying patches to ${filePath}: ${err.message || String(err)}`,
        severity: 'error',
      });
    }
  }

  const ok = diagnostics.filter(d => d.severity === 'error').length === 0;
  if (!ok && !dryRun && snapshots.length > 0) {
    const rollbackResult = await rollbackSnapshots(snapshots);
    diagnostics.push(...rollbackResult.diagnostics.map(d => ({
      code: d.code,
      message: d.message,
      severity: d.severity === 'error' ? 'error' as const : 'warning' as const,
    })));
    if (!rollbackResult.success) {
      diagnostics.push({
        code: 'ROLLBACK_FAILED',
        message: 'Opcode patch apply failed and rollback did not complete cleanly.',
        severity: 'error',
      });
    }
    applied = 0;
  }

  return { ok, plans, applied, diagnostics, dryRun };
}

async function renderCreateFileContent(
  patch: CreateFilePatch
): Promise<{ content: string } | { error: OpcodePatchDiagnostic }> {
  const safetyError = validateCreateFileDslSafety(patch.dsl);
  if (safetyError) {
    return { error: safetyError };
  }

  // HTML and CSS have their own compact grammars; they are not function-shaped, so
  // they never go through the classic IR. Everything else (typescript, python,
  // javascript) is the function DSL.
  if (patch.lang === 'html' || patch.lang === 'css') {
    const htmlResult = patch.lang === 'html' ? parseCompactHtmlDsl(patch.dsl) : null;
    const cssResult = patch.lang === 'css' ? parseCompactCssDsl(patch.dsl) : null;
    const parsed = htmlResult ?? cssResult!;
    const firstError = parsed.diagnostics.find(d => d.severity === 'error');
    if (firstError || (htmlResult && !htmlResult.page)) {
      return {
        error: {
          code: 'INVALID_CREATE_FILE_DSL',
          message: firstError?.message ?? 'The HTML DSL needs a page, e.g. P=index P1',
          severity: 'error',
        },
      };
    }
    try {
      const content = htmlResult
        ? generateHtml(htmlResult.page!)
        : generateCss(cssResult!);
      return { content };
    } catch (err: any) {
      return {
        error: {
          code: 'CREATE_FILE_GENERATION_FAILED',
          message: err.message || String(err),
          severity: 'error',
        },
      };
    }
  }

  const ast = isCompactOpcodeDsl(patch.dsl)
    ? parseCompactOpcodeDsl(patch.dsl)
    : parse(patch.dsl);
  const ir = buildIr(ast);
  const firstError = ir.diagnostics.find(d => d.severity === 'error');
  if (firstError) {
    return {
      error: {
        code: 'INVALID_CREATE_FILE_DSL',
        message: firstError.message,
        severity: 'error',
      },
    };
  }

  try {
    const cfLangs = ['go', 'rust', 'c', 'cpp', 'kotlin', 'php', 'ruby', 'dart', 'scala'];
    const content = patch.lang === 'python'
      ? generatePython(ir)
      : patch.lang === 'javascript'
        ? generateJs(ir)
        : patch.lang === 'csharp'
          ? generateCSharp(ir)
          : patch.lang === 'java'
            ? generateJava(ir)
            : cfLangs.includes(patch.lang)
              ? generateCFamily(ir, patch.lang as Parameters<typeof generateCFamily>[1])
              : await generate(ir);
    return { content };
  } catch (err: any) {
    return {
      error: {
        code: 'CREATE_FILE_GENERATION_FAILED',
        message: err.message || String(err),
        severity: 'error',
      },
    };
  }
}

/** Map a file extension to the TMC create-file lang used by renderCreateFileContent. */
export function langForExt(ext: string): CreateFilePatch['lang'] {
  switch (ext) {
    case '.py': return 'python';
    case '.ts': case '.tsx': return 'typescript';
    case '.js': case '.jsx': case '.mjs': case '.cjs': return 'javascript';
    case '.java': return 'java';
    case '.cs': return 'csharp';
    case '.go': return 'go';
    case '.rs': return 'rust';
    case '.c': case '.h': return 'c';
    case '.cc': case '.cpp': case '.cxx': case '.hpp': return 'cpp';
    case '.kt': return 'kotlin';
    case '.php': return 'php';
    case '.rb': return 'ruby';
    case '.dart': return 'dart';
    case '.scala': return 'scala';
    case '.html': case '.htm': return 'html';
    case '.css': return 'css';
    default: return 'typescript';
  }
}

/**
 * v4: compile a +P function body (compact DSL) into source code in the target language.
 * `nameOverride` forces the generated function name to the target function's name.
 */
export async function renderFunctionDslToCode(dsl: string, ext: string, nameOverride: string): Promise<{ content: string } | { error: OpcodePatchDiagnostic }> {
  const safetyError = validateCreateFileDslSafety(dsl);
  if (safetyError) return { error: safetyError };
  const lang = langForExt(ext);
  // v5 block DSL (#1 / indented body)? The patch parser captured the block body including the
  // +P / address header lines; strip everything before the first `#<n>` block header.
  const { parseBlockDsl } = await import('../parser/blockDslParser.js');
  const lines = dsl.split(/\r?\n/);
  const firstHash = lines.findIndex(l => /^\s*#\d+/.test(l));
  const blockDsl = firstHash >= 0 ? lines.slice(firstHash).join('\n') : dsl;
  const blockRes = parseBlockDsl(blockDsl);
  let ast: any;
  if (blockRes.program.nodes.length > 0) {
    const first = blockRes.program.nodes[0]!;
    first.name = nameOverride;
    first.id = `fn:${nameOverride}`;
    ast = blockRes.program;
  } else {
    // legacy compact DSL: the DSL binds its own function alias (e.g. D=name); the generated
    // function must keep the target function's name.
    const rebound = dsl
      .split(/\r?\n/)
      .map(l => l.replace(/^([A-Z][A-Z0-9]*)=[A-Za-z_$][\w$]*$/, `$1=${nameOverride}`))
      .join('\n');
    ast = isCompactOpcodeDsl(rebound) ? parseCompactOpcodeDsl(rebound) : parse(rebound);
  }
  const ir = buildIr(ast);
  const firstError = ir.diagnostics.find(d => d.severity === 'error');
  if (firstError) {
    return { error: { code: 'INVALID_REPLACE_FN_DSL', message: firstError.message, severity: 'error' } };
  }
  try {
    const cfLangs = ['go', 'rust', 'c', 'cpp', 'kotlin', 'php', 'ruby', 'dart', 'scala'];
    const content = lang === 'python'
      ? generatePython(ir)
      : lang === 'javascript'
        ? generateJs(ir)
        : lang === 'csharp'
          ? generateCSharp(ir)
          : lang === 'java'
            ? generateJava(ir)
            : cfLangs.includes(lang)
              ? generateCFamily(ir, lang as Parameters<typeof generateCFamily>[1])
              : await generate(ir);
    return { content };
  } catch (err: any) {
    return { error: { code: 'REPLACE_FN_GENERATION_FAILED', message: err.message || String(err), severity: 'error' } };
  }
}

function validateCreateFileDslSafety(dsl: string): OpcodePatchDiagnostic | null {
  const lines = dsl
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.length > 0 && !line.startsWith('#') && !line.startsWith('//'));

  for (const line of lines) {
    if (/^\+EXECUTE\b/i.test(line)) {
      return {
        code: 'FORBIDDEN_CREATE_FILE_DSL',
        message: '+EXECUTE is not a supported TMC create-file DSL opcode.',
        severity: 'error',
      };
    }

    if (/\bcontent\s*=/.test(line)) {
      return {
        code: 'FORBIDDEN_CREATE_FILE_DSL',
        message: 'content= is not allowed inside +FILE dsl. Use compact TMC intent only.',
        severity: 'error',
      };
    }

    if (/^(def|class|import|from)\s+\w+/.test(line) || /^(export\s+)?(function|class|interface|const|let|var)\b/.test(line)) {
      return {
        code: 'RAW_SOURCE_IN_CREATE_FILE_DSL',
        message: '+FILE dsl must contain TMC DSL, not raw Python or TypeScript source.',
        severity: 'error',
      };
    }
  }

  return null;
}

function getPatchStartLine(patch: OpcodePatch, lookups: { nodeByAlias: Map<string, any>; symbolByAlias: Map<string, any> }): number {
  const parts = patch.target.split('.');
  if (parts.length === 3) {
    const node = lookups.nodeByAlias.get(patch.target);
    if (node) return node.position.startLine;
  } else if (parts.length === 2) {
    const sym = lookups.symbolByAlias.get(patch.target);
    if (sym && sym.position) return sym.position.startLine;
  }
  return 0;
}

function normalizeReturnExpression(expr: string): string {
  return expr.trim().replace(/^return\s+/i, '').replace(/;$/, '').trim();
}
