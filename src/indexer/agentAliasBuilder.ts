import { Project, SyntaxKind, Node, SourceFile, type FunctionDeclaration, type InterfaceDeclaration, type TypeAliasDeclaration, type ClassDeclaration } from 'ts-morph';
import * as path from 'path';
import type {
  AgentFileEntry,
  AgentSymbolEntry,
  AgentNodeEntry,
  AgentSymbolPosition,
  AgentNodeKind,
  AgentAliasRegistry,
  AgentNodeRegistry,
  AgentRepoIndex,
  AgentIndexWarning,
} from './agentAliasTypes.js';
import { scanFiles } from './fileScanner.js';
import { aliasFromIndex } from './layeredRepoMap.js';
import { buildHtmlAliases } from './htmlParser.js';
import { buildCssAliases } from './cssParser.js';
import { parsePythonForIndex } from './pythonParser.js';
import { parseJvmForIndex } from './jvmParser.js';
import { parseGenericForIndex } from './genericParser.js';
import { promises as fs } from 'fs';
import type { Diagnostic } from '../core/diagnostics.js';

// ── Helpers ────────────────────────────────────────────────────────────────

/** Generate a short letter-based file alias: 0→A, 1→B, …, 25→Z, 26→AA (legacy v1-v3 scheme) */
export function letterAlias(index: number): string {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let alias = '';
  let n = index;
  do {
    alias = letters[n % 26]! + alias;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return alias;
}

/** Generate a v4 numbered file alias: 0→A1, 8→A9, 9→B1, 80→AA1, … (never A10/Z10) */
export function numberedLetterAlias(index: number): string {
  return aliasFromIndex(index);
}

function normalise(p: string): string {
  return p.split(path.sep).join('/');
}

/**
 * Every named function in a file, at any depth.
 *
 * `SourceFile.getFunctions()` sees only top-level declarations. Real browser
 * JavaScript wraps its code in an IIFE, so a top-level-only lookup indexed two
 * files out of eighty-seven in a real project. The alias is what makes a
 * function addressable, so an unindexed function is an unreachable one.
 */
function allFunctionsIn(sourceFile: SourceFile): FunctionDeclaration[] {
  return sourceFile.getDescendantsOfKind(SyntaxKind.FunctionDeclaration);
}

/** Same reasoning as {@link allFunctionsIn}: nested declarations count. */
function allInterfacesIn(sourceFile: SourceFile): InterfaceDeclaration[] {
  return sourceFile.getDescendantsOfKind(SyntaxKind.InterfaceDeclaration);
}

function allTypeAliasesIn(sourceFile: SourceFile): TypeAliasDeclaration[] {
  return sourceFile.getDescendantsOfKind(SyntaxKind.TypeAliasDeclaration);
}

function allClassesIn(sourceFile: SourceFile): ClassDeclaration[] {
  return sourceFile.getDescendantsOfKind(SyntaxKind.ClassDeclaration);
}

function truncate(text: string, maxLen: number): string {
  const trimmed = text.replace(/\s+/g, ' ').trim();
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen - 1) + '…' : trimmed;
}

function makePosition(
  start: { line: number; column: number },
  end: { line: number; column: number }
): AgentSymbolPosition {
  return {
    startLine: start.line + 1,
    startColumn: start.column + 1,
    endLine: end.line + 1,
    endColumn: end.column + 1,
  };
}

// ── Public API ─────────────────────────────────────────────────────────────

export interface BuildAgentRegistryOptions {
  rootDir: string;
  /** Existing registry to merge with (for stable alias reuse) */
  existingRegistry?: AgentAliasRegistry | null | undefined;
  /** Map of legacyAlias ($f1) → relPath, for backward compat */
  legacyFileAliases?: Record<string, string> | undefined;
  /**
   * File alias scheme for newly assigned aliases:
   *   'numbered' (default, v4): A1..A9, B1..Z9, AA1..   (global, never A10/Z10)
   *   'letter' (legacy v1-v3):  A, B, ..., Z, AA, ...
   * Existing aliases from an existing registry are always reused as-is under either scheme.
   */
  aliasScheme?: 'numbered' | 'letter' | undefined;
}

export interface BuildAgentRegistryResult {
  registry: AgentAliasRegistry;
  nodeRegistry: AgentNodeRegistry;
  repoIndex: AgentRepoIndex;
  /** General diagnostics for the overall index operation */
  diagnostics: Diagnostic[];
}

function extractFunctionNodes(
  fnNode: Node,
  alias: string,
  sourceFile: SourceFile,
  normRel: string,
  name: string,
  nodeEntries: AgentNodeEntry[]
) {
  let loopIdx = 1, ifIdx = 1, retIdx = 1, varIdx = 1, callIdx = 1, jsxIdx = 1;

  fnNode.forEachDescendant(node => {
    const kind = node.getKind();
    let nodeKind: AgentNodeKind | null = null;
    let description = '';
    let preview = '';

    if (kind === SyntaxKind.ForStatement ||
        kind === SyntaxKind.ForOfStatement ||
        kind === SyntaxKind.ForInStatement ||
        kind === SyntaxKind.WhileStatement ||
        kind === SyntaxKind.DoStatement) {
      nodeKind = 'loop';
      description = `loop at line ${sourceFile.getLineAndColumnAtPos(node.getStart()).line + 1}`;
      preview = truncate(node.getText(), 60);
    } else if (kind === SyntaxKind.IfStatement) {
      nodeKind = 'if';
      const condNode = node.getFirstChildByKind(SyntaxKind.ParenthesizedExpression);
      description = condNode
        ? `if (${truncate(condNode.getText().slice(1, -1), 40)})`
        : 'if statement';
      preview = truncate(node.getText(), 60);
    } else if (kind === SyntaxKind.ReturnStatement) {
      nodeKind = 'return';
      const expr = (node as any).getExpression?.()?.getText?.() ?? '';
      description = expr ? `return ${truncate(expr, 40)}` : 'return';
      preview = truncate(node.getText(), 60);
    } else if (kind === SyntaxKind.VariableDeclaration) {
      nodeKind = 'variable';
      description = `var ${(node as any).getName?.() ?? ''}`;
      preview = truncate(node.getText(), 60);
    } else if (kind === SyntaxKind.CallExpression) {
      nodeKind = 'call';
      const expr = (node as any).getExpression?.()?.getText?.() ?? '';
      description = `call ${truncate(expr, 40)}`;
      preview = truncate(node.getText(), 60);
    } else if (kind === SyntaxKind.JsxElement || kind === SyntaxKind.JsxSelfClosingElement) {
      nodeKind = 'jsx';
      const tagName = (node as any).getOpeningElement?.()?.getTagNameNode()?.getText() 
        ?? (node as any).getTagNameNode?.()?.getText() 
        ?? 'jsx';
      description = `<${tagName}> element`;
      preview = truncate(node.getText(), 60);
    }

    if (!nodeKind) return;

    let nodeAlias: string;
    switch (nodeKind) {
      case 'loop':     nodeAlias = `${alias}.L${loopIdx++}`; break;
      case 'if':       nodeAlias = `${alias}.IF${ifIdx++}`; break;
      case 'return':   nodeAlias = `${alias}.R${retIdx++}`; break;
      case 'variable': nodeAlias = `${alias}.V${varIdx++}`; break;
      case 'call':     nodeAlias = `${alias}.C${callIdx++}`; break;
      case 'jsx':      nodeAlias = `${alias}.JSX${jsxIdx++}`; break;
      default:         nodeAlias = `${alias}.N${jsxIdx++}`; break; // fallback
    }

    const nStart = sourceFile.getLineAndColumnAtPos(node.getStart());
    const nEnd = sourceFile.getLineAndColumnAtPos(node.getEnd());
    const nodeIdentityKey = `node:${nodeKind}:${normRel}:${name}:near:${description.slice(0, 40)}`;

    nodeEntries.push({
      alias: nodeAlias,
      parentAlias: alias,
      kind: nodeKind,
      description,
      preview,
      position: makePosition(nStart, nEnd),
      identityKey: nodeIdentityKey,
      status: 'active',
    });
  });
}

export async function buildAgentRegistry(
  options: BuildAgentRegistryOptions
): Promise<BuildAgentRegistryResult> {
  const { rootDir } = options;
  const diagnostics: Diagnostic[] = [];
  const warnings: AgentIndexWarning[] = [];

  // ── Scan files ────────────────────────────────────────────────────────
  let scanned: string[] = [];
  try {
    scanned = await scanFiles(rootDir);
  } catch (err: any) {
    diagnostics.push({ code: 'AGENT_SCAN_ERROR', message: err.message || String(err), severity: 'error' });
    return emptyResult(rootDir, diagnostics);
  }

  // ── Stable file alias map from existing registry ──────────────────────
  const existingFileMap = new Map<string, AgentFileEntry>();
  const existingSymbolMap = new Map<string, AgentSymbolEntry>();

  if (options.existingRegistry) {
    for (const f of options.existingRegistry.files) {
      existingFileMap.set(f.identityKey, f);
    }
    for (const s of options.existingRegistry.symbols) {
      existingSymbolMap.set(s.identityKey, s);
    }
  }

  const legacyByPath = options.legacyFileAliases ?? {};

  // ── Assign file aliases ───────────────────────────────────────────────
  const usedLetters = new Set<string>();
  for (const fe of existingFileMap.values()) {
    if (fe.status === 'active') usedLetters.add(fe.alias);
  }

  const fileEntries: AgentFileEntry[] = [];
  const fileAliasByPath = new Map<string, string>();
  const presentPaths = new Set(scanned.map(normalise));

  // Tombstone deleted files
  const tombstoneEntries: AgentFileEntry[] = [];
  for (const fe of existingFileMap.values()) {
    if (!presentPaths.has(normalise(fe.path)) && fe.status !== 'tombstone') {
      tombstoneEntries.push({ ...fe, status: 'tombstone' });
    }
  }

  // Assign aliases: reuse existing if path matches
  let letterIdx = 0;
  for (const relPath of scanned) {
    const normRel = normalise(relPath);
    const identityKey = `file:${normRel}`;
    const existing = existingFileMap.get(identityKey);

    if (existing && existing.status === 'active') {
      fileEntries.push({ ...existing });
      fileAliasByPath.set(normRel, existing.alias);
      usedLetters.add(existing.alias);
    } else {
      // v4 numbered scheme: A1..A9, B1..Z9, AA1.. (deterministic, never shifts existing aliases);
      // an existing (legacy letter) alias in the registry is always reused above.
      // 'letter' is the legacy v1-v3 scheme kept for backwards-compatible tests/tools.
      const scheme = options.aliasScheme ?? 'numbered';
      const gen = (i: number) => (scheme === 'letter' ? letterAlias(i) : numberedLetterAlias(i));
      while (usedLetters.has(gen(letterIdx))) letterIdx++;
      const alias = gen(letterIdx);
      usedLetters.add(alias);
      letterIdx++;

      const legacyAlias = Object.entries(legacyByPath).find(([, p]) => normalise(p) === normRel)?.[0];
      const entry: AgentFileEntry = {
        alias,
        path: normRel,
        identityKey,
        status: 'active',
        ...(legacyAlias ? { legacyAlias } : {}),
      };
      fileEntries.push(entry);
      fileAliasByPath.set(normRel, alias);
    }
  }

  // ── Parse sources and build symbol + node entries ─────────────────────
  const project = new Project({ compilerOptions: { allowJs: true } });

  const symbolEntries: AgentSymbolEntry[] = [];
  const nodeEntries: AgentNodeEntry[] = [];

  for (const relPath of scanned) {
    const fullPath = path.join(rootDir, relPath);
    const normRel = normalise(relPath);
    const fileAlias = fileAliasByPath.get(normRel)!;
    const ext = path.extname(relPath).toLowerCase();

    // Build lookup from existing symbols for this file
    const existingByKey = new Map<string, string>();
    for (const s of existingSymbolMap.values()) {
      if (s.fileAlias === fileAlias && s.status === 'active') {
        existingByKey.set(s.identityKey, s.alias);
      }
    }

    // ── Route by file type ──────────────────────────────────────────────
    if (ext === '.html' || ext === '.htm') {
      try {
        const source = await fs.readFile(fullPath, 'utf-8');
        const result = buildHtmlAliases({ source, fileAlias, normRel, existingByKey });
        symbolEntries.push(...result.symbols);
        nodeEntries.push(...result.nodes);
      } catch (err: any) {
        warnings.push({ file: normRel, kind: 'parse_error', message: err.message || String(err), severity: 'warning' });
        diagnostics.push({ code: 'AGENT_PARSE_WARNING', message: `Could not parse HTML ${normRel}: ${err.message}`, severity: 'warning' });
      }
      continue;
    }

    if (ext === '.css') {
      try {
        const source = await fs.readFile(fullPath, 'utf-8');
        const result = buildCssAliases({ source, fileAlias, normRel, existingByKey });
        symbolEntries.push(...result.symbols);
        nodeEntries.push(...result.nodes);
      } catch (err: any) {
        warnings.push({ file: normRel, kind: 'parse_error', message: err.message || String(err), severity: 'warning' });
        diagnostics.push({ code: 'AGENT_PARSE_WARNING', message: `Could not parse CSS ${normRel}: ${err.message}`, severity: 'warning' });
      }
      continue;
    }

    if (ext === '.py') {
      try {
        const source = await fs.readFile(fullPath, 'utf-8');
        const result = parsePythonForIndex(source, fileAlias, normRel, existingByKey);
        symbolEntries.push(...result.symbols);
        nodeEntries.push(...result.nodes);
      } catch (err: any) {
        warnings.push({ file: normRel, kind: 'parse_error', message: err.message || String(err), severity: 'warning' });
        diagnostics.push({ code: 'AGENT_PARSE_WARNING', message: `Could not parse Python ${normRel}: ${err.message}`, severity: 'warning' });
      }
      continue;
    }

    if (ext === '.java' || ext === '.cs') {
      try {
        const source = await fs.readFile(fullPath, 'utf-8');
        const result = parseJvmForIndex(source, fileAlias, normRel, existingByKey);
        symbolEntries.push(...result.symbols);
        nodeEntries.push(...result.nodes);
      } catch (err: any) {
        warnings.push({ file: normRel, kind: 'parse_error', message: err.message || String(err), severity: 'warning' });
        diagnostics.push({ code: 'AGENT_PARSE_WARNING', message: `Could not parse ${ext} ${normRel}: ${err.message}`, severity: 'warning' });
      }
      continue;
    }

    if (['.go', '.rs', '.c', '.h', '.cc', '.cpp', '.cxx', '.hpp', '.kt', '.dart', '.scala', '.php', '.rb'].includes(ext)) {
      try {
        const source = await fs.readFile(fullPath, 'utf-8');
        const result = parseGenericForIndex(source, fileAlias, normRel, { family: ext === '.rb' ? 'ruby' : 'brace' });
        symbolEntries.push(...result.symbols);
        nodeEntries.push(...result.nodes);
      } catch (err: any) {
        warnings.push({ file: normRel, kind: 'parse_error', message: err.message || String(err), severity: 'warning' });
        diagnostics.push({ code: 'AGENT_PARSE_WARNING', message: `Could not parse ${ext} ${normRel}: ${err.message}`, severity: 'warning' });
      }
      continue;
    }

    // ── TypeScript / TSX processing ─────────────────────────────────────
    let funcIdx = 1, intfIdx = 1, typeIdx = 1, classIdx = 1;

    let sourceFile;
    try {
      sourceFile = project.addSourceFileAtPath(fullPath);
    } catch (err: any) {
      warnings.push({
        file: normRel,
        kind: 'parse_error',
        message: err.message || String(err),
        severity: 'warning',
      });
      diagnostics.push({
        code: 'AGENT_PARSE_WARNING',
        message: `Could not parse ${normRel}: ${err.message || String(err)}`,
        severity: 'warning',
      });
      continue;
    }

    // ── Functions ─────────────────────────────────────────────────────
    // `getFunctions()` only returns top-level declarations. Browser JavaScript
    // is usually wrapped in an IIFE (`(() => { ... })()`), which hides almost
    // every function from that call and left whole files unindexed. Descend
    // instead, so a function is addressable wherever it is declared.
    for (const fn of allFunctionsIn(sourceFile)) {
      const name = fn.getName();
      if (!name) continue;

      const params = fn.getParameters().map(p => {
        const typeText = p.getTypeNode()?.getText() ?? 'any';
        return `${p.getName()}:${typeText}`;
      }).join(',');
      const returnType = fn.getReturnTypeNode()?.getText() ?? 'void';
      const signature = `${name}(${params})->${returnType}`;
      const identityKey = `symbol:function:${normRel}:${signature}`;

      let alias: string;
      if (existingByKey.has(identityKey)) {
        alias = existingByKey.get(identityKey)!;
        const num = parseInt(alias.replace(`${fileAlias}.F`, ''), 10);
        if (!isNaN(num) && num >= funcIdx) funcIdx = num + 1;
      } else {
        alias = `${fileAlias}.F${funcIdx++}`;
      }

      const start = sourceFile.getLineAndColumnAtPos(fn.getStart());
      const end = sourceFile.getLineAndColumnAtPos(fn.getEnd());

      const symEntry: AgentSymbolEntry = {
        alias,
        fileAlias,
        kind: 'function',
        name,
        signature,
        exported: fn.isExported(),
        position: makePosition(start, end),
        identityKey,
        status: 'active',
      };
      symbolEntries.push(symEntry);

      // ── Function-internal node aliases ───────────────────────────
      extractFunctionNodes(fn, alias, sourceFile, normRel, name, nodeEntries);
    }

    // ── Interfaces ───────────────────────────────────────────────────
    for (const intf of allInterfacesIn(sourceFile)) {
      const name = intf.getName();
      const identityKey = `symbol:interface:${normRel}:${name}`;

      let alias: string;
      if (existingByKey.has(identityKey)) {
        alias = existingByKey.get(identityKey)!;
        const num = parseInt(alias.replace(`${fileAlias}.I`, ''), 10);
        if (!isNaN(num) && num >= intfIdx) intfIdx = num + 1;
      } else {
        alias = `${fileAlias}.I${intfIdx++}`;
      }

      const start = sourceFile.getLineAndColumnAtPos(intf.getStart());
      const end = sourceFile.getLineAndColumnAtPos(intf.getEnd());

      symbolEntries.push({
        alias,
        fileAlias,
        kind: 'interface',
        name,
        signature: name,
        exported: intf.isExported(),
        position: makePosition(start, end),
        identityKey,
        status: 'active',
      });
    }

    // ── Type Aliases ─────────────────────────────────────────────────
    for (const ta of allTypeAliasesIn(sourceFile)) {
      const name = ta.getName();
      const target = ta.getTypeNode()?.getText() ?? 'unknown';
      const identityKey = `symbol:type:${normRel}:${name}:${target}`;

      let alias: string;
      if (existingByKey.has(identityKey)) {
        alias = existingByKey.get(identityKey)!;
        const num = parseInt(alias.replace(`${fileAlias}.T`, ''), 10);
        if (!isNaN(num) && num >= typeIdx) typeIdx = num + 1;
      } else {
        alias = `${fileAlias}.T${typeIdx++}`;
      }

      const start = sourceFile.getLineAndColumnAtPos(ta.getStart());
      const end = sourceFile.getLineAndColumnAtPos(ta.getEnd());

      symbolEntries.push({
        alias,
        fileAlias,
        kind: 'type',
        name,
        signature: `${name}=${target}`,
        exported: ta.isExported(),
        position: makePosition(start, end),
        identityKey,
        status: 'active',
      });
    }

    // ── Classes ──────────────────────────────────────────────────────
    for (const cls of allClassesIn(sourceFile)) {
      const name = cls.getName();
      if (!name) continue;
      const identityKey = `symbol:class:${normRel}:${name}`;

      let alias: string;
      if (existingByKey.has(identityKey)) {
        alias = existingByKey.get(identityKey)!;
        const num = parseInt(alias.replace(`${fileAlias}.C`, ''), 10);
        if (!isNaN(num) && num >= classIdx) classIdx = num + 1;
      } else {
        alias = `${fileAlias}.C${classIdx++}`;
      }

      const start = sourceFile.getLineAndColumnAtPos(cls.getStart());
      const end = sourceFile.getLineAndColumnAtPos(cls.getEnd());

      symbolEntries.push({
        alias,
        fileAlias,
        kind: 'class',
        name,
        signature: name,
        exported: cls.isExported(),
        position: makePosition(start, end),
        identityKey,
        status: 'active',
      });

      // ── Class Constructors ───────────────────────────────────────────
      let ctorIdx = 1;
      for (const ctor of cls.getConstructors()) {
        const cParams = ctor.getParameters().map(p => {
          const typeText = p.getTypeNode()?.getText() ?? 'any';
          return `${p.getName()}:${typeText}`;
        }).join(',');
        const cSignature = `constructor(${cParams})`;
        const cIdentityKey = `symbol:method:${normRel}:${name}:constructor:${cSignature}`;

        let cAlias: string;
        if (existingByKey.has(cIdentityKey)) {
          cAlias = existingByKey.get(cIdentityKey)!;
          const num = parseInt(cAlias.replace(`${alias}.CTOR`, ''), 10);
          if (!isNaN(num) && num >= ctorIdx) ctorIdx = num + 1;
        } else {
          cAlias = `${alias}.CTOR${ctorIdx++}`;
        }

        const cStart = sourceFile.getLineAndColumnAtPos(ctor.getStart());
        const cEnd = sourceFile.getLineAndColumnAtPos(ctor.getEnd());

        symbolEntries.push({
          alias: cAlias,
          fileAlias,
          kind: 'function',
          name: 'constructor',
          signature: cSignature,
          exported: false,
          position: makePosition(cStart, cEnd),
          identityKey: cIdentityKey,
          status: 'active',
        });

        // ── Constructor-internal node aliases ────────────────────────
        extractFunctionNodes(ctor, cAlias, sourceFile, normRel, 'constructor', nodeEntries);
      }

      // ── Class Methods ────────────────────────────────────────────────
      let methodIdx = 1;
      for (const m of cls.getMethods()) {
        const mName = m.getName();
        const mParams = m.getParameters().map(p => {
          const typeText = p.getTypeNode()?.getText() ?? 'any';
          return `${p.getName()}:${typeText}`;
        }).join(',');
        const mReturnType = m.getReturnTypeNode()?.getText() ?? 'void';
        const mSignature = `${mName}(${mParams})->${mReturnType}`;
        const mIdentityKey = `symbol:method:${normRel}:${name}:${mSignature}`;

        // Because methods are inside the class, we alias them as A.C1.M1
        let mAlias: string;
        if (existingByKey.has(mIdentityKey)) {
          mAlias = existingByKey.get(mIdentityKey)!;
          const num = parseInt(mAlias.replace(`${alias}.M`, ''), 10);
          if (!isNaN(num) && num >= methodIdx) methodIdx = num + 1;
        } else {
          mAlias = `${alias}.M${methodIdx++}`;
        }

        const mStart = sourceFile.getLineAndColumnAtPos(m.getStart());
        const mEnd = sourceFile.getLineAndColumnAtPos(m.getEnd());

        symbolEntries.push({
          alias: mAlias,
          fileAlias,
          kind: 'function', // We map method to 'function' so opcodePatchApplier can handle it exactly like A.F1
          name: mName,
          signature: mSignature,
          exported: false, // Methods aren't file-exported
          position: makePosition(mStart, mEnd),
          identityKey: mIdentityKey,
          status: 'active',
        });

        // ── Method-internal node aliases ───────────────────────────
        extractFunctionNodes(m, mAlias, sourceFile, normRel, mName, nodeEntries);
      }
    }

    // ── Enums ────────────────────────────────────────────────────────
    let enumIdx = 1;
    for (const enm of sourceFile.getEnums()) {
      const name = enm.getName();
      const identityKey = `symbol:enum:${normRel}:${name}`;

      let alias: string;
      if (existingByKey.has(identityKey)) {
        alias = existingByKey.get(identityKey)!;
        const num = parseInt(alias.replace(`${fileAlias}.E`, ''), 10);
        if (!isNaN(num) && num >= enumIdx) enumIdx = num + 1;
      } else {
        alias = `${fileAlias}.E${enumIdx++}`;
      }

      const start = sourceFile.getLineAndColumnAtPos(enm.getStart());
      const end = sourceFile.getLineAndColumnAtPos(enm.getEnd());

      symbolEntries.push({
        alias,
        fileAlias,
        kind: 'type', // Map to type for display
        name,
        signature: `enum ${name}`,
        exported: enm.isExported(),
        position: makePosition(start, end),
        identityKey,
        status: 'active',
      });
    }

    // ── Variables ────────────────────────────────────────────────────
    let varDeclIdx = 1;
    for (const varStmt of sourceFile.getVariableStatements()) {
      for (const decl of varStmt.getDeclarations()) {
        const name = decl.getName();
        const identityKey = `symbol:variable:${normRel}:${name}`;

        let alias: string;
        if (existingByKey.has(identityKey)) {
          alias = existingByKey.get(identityKey)!;
          const num = parseInt(alias.replace(`${fileAlias}.V`, ''), 10);
          if (!isNaN(num) && num >= varDeclIdx) varDeclIdx = num + 1;
        } else {
          alias = `${fileAlias}.V${varDeclIdx++}`;
        }

        const start = sourceFile.getLineAndColumnAtPos(decl.getStart());
        const end = sourceFile.getLineAndColumnAtPos(decl.getEnd());

        symbolEntries.push({
          alias,
          fileAlias,
          kind: 'variable' as any,
          name,
          signature: `var ${name}`,
          exported: varStmt.isExported(),
          position: makePosition(start, end),
          identityKey,
          status: 'active',
        });

        // ── Variable-internal function node aliases ─────────────────
        const initializer = decl.getInitializer();
        if (initializer) {
          const kind = initializer.getKind();
          if (kind === SyntaxKind.ArrowFunction || kind === SyntaxKind.FunctionExpression) {
            extractFunctionNodes(initializer, alias, sourceFile, normRel, name, nodeEntries);
          }
        }
      }
    }

    // ── Export Assignments (export default) ──────────────────────────
    let expIdx = 1;
    for (const exp of sourceFile.getExportAssignments()) {
      const expr = exp.getExpression();
      const kind = expr.getKind();
      if (kind === SyntaxKind.ArrowFunction || kind === SyntaxKind.FunctionExpression) {
        const name = 'default';
        const identityKey = `symbol:export:${normRel}:default`;

        let alias: string;
        if (existingByKey.has(identityKey)) {
          alias = existingByKey.get(identityKey)!;
          const num = parseInt(alias.replace(`${fileAlias}.EXP`, ''), 10);
          if (!isNaN(num) && num >= expIdx) expIdx = num + 1;
        } else {
          alias = `${fileAlias}.EXP${expIdx++}`;
        }

        const start = sourceFile.getLineAndColumnAtPos(exp.getStart());
        const end = sourceFile.getLineAndColumnAtPos(exp.getEnd());

        symbolEntries.push({
          alias,
          fileAlias,
          kind: 'function',
          name,
          signature: `export default function`,
          exported: true,
          position: makePosition(start, end),
          identityKey,
          status: 'active',
        });

        extractFunctionNodes(expr, alias, sourceFile, normRel, name, nodeEntries);
      }
    }
  }

  // ── Assemble outputs ──────────────────────────────────────────────────
  const allFiles = [...fileEntries, ...tombstoneEntries];

  const registry: AgentAliasRegistry = {
    version: 1,
    mode: 'REPO_PATCH',
    files: allFiles,
    symbols: symbolEntries,
  };

  const nodeRegistry: AgentNodeRegistry = {
    version: 1,
    nodes: nodeEntries,
  };

  const repoIndex: AgentRepoIndex = {
    version: 1,
    mode: 'REPO_PATCH',
    rootDir: normalise(rootDir),
    generatedAt: new Date().toISOString(),
    files: allFiles,
    symbols: symbolEntries,
    nodes: nodeEntries,
    warnings,
    summary: {
      fileCount: fileEntries.length,
      symbolCount: symbolEntries.length,
      nodeCount: nodeEntries.length,
      warningCount: warnings.length,
    },
  };

  return { registry, nodeRegistry, repoIndex, diagnostics };
}

// ── Text Format Generator ──────────────────────────────────────────────────

/**
 * Generates a compact human+LLM-readable repo-index.tmc text.
 * This is the minimal context sent to LLMs.
 */
export function buildRepoIndexText(repoIndex: AgentRepoIndex): string {
  const lines: string[] = [];
  lines.push(`TMC_REPO_INDEX v${repoIndex.version}`);
  lines.push(`MODE:${repoIndex.mode}`);
  lines.push('');

  const activeFiles = repoIndex.files.filter(f => f.status === 'active');
  const activeSymbols = repoIndex.symbols.filter(s => s.status === 'active');
  const activeNodes = repoIndex.nodes.filter(n => n.status === 'active');

  if (activeFiles.length > 0) {
    lines.push('FILES:');
    for (const f of activeFiles) {
      lines.push(`${f.alias} = ${f.path}`);
    }
    lines.push('');
  }

  if (activeSymbols.length > 0) {
    lines.push('SYMBOLS:');
    for (const s of activeSymbols) {
      lines.push(`${s.alias} = ${s.signature}`);
    }
    lines.push('');
  }

  if (activeNodes.length > 0) {
    lines.push('NODES:');
    for (const n of activeNodes) {
      lines.push(`${n.alias} = ${n.description}`);
    }
    lines.push('');
  }

  if (repoIndex.warnings.length > 0) {
    lines.push('WARNINGS:');
    for (const w of repoIndex.warnings) {
      lines.push(`# [${w.kind}] ${w.file}: ${w.message}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

// ── helpers ────────────────────────────────────────────────────────────────

function emptyResult(rootDir: string, diagnostics: Diagnostic[]): BuildAgentRegistryResult {
  const registry: AgentAliasRegistry = { version: 1, mode: 'REPO_PATCH', files: [], symbols: [] };
  const nodeRegistry: AgentNodeRegistry = { version: 1, nodes: [] };
  const repoIndex: AgentRepoIndex = {
    version: 1,
    mode: 'REPO_PATCH',
    rootDir: normalise(rootDir),
    generatedAt: new Date().toISOString(),
    files: [],
    symbols: [],
    nodes: [],
    warnings: [],
    summary: { fileCount: 0, symbolCount: 0, nodeCount: 0, warningCount: 0 },
  };
  return { registry, nodeRegistry, repoIndex, diagnostics };
}
