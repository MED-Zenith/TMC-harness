/**
 * Compact Opcode DSL converter.
 *
 * Converts standalone function source in TypeScript, JavaScript and Python into
 * TMC's compact opcode DSL (`A=name / A1 / A1.2=p:type / ...`), and derives
 * minimal opcode patches (`[A.F1.R1 expr=...]`, `+IF1`, `+R`, `+STMT`, delete)
 * from a before/after pair.
 *
 * Design contract:
 * - deterministic: the same source text always produces byte-identical DSL
 * - strict: anything the compact DSL cannot express is rejected with an explicit
 *   `unsupported_construct:<kind>` reason instead of being silently rewritten
 * - safe: output is checked against the compact-DSL contract and round-tripped
 *   through the real parser/validator before it is returned
 */
import { Project, SyntaxKind, Node } from 'ts-morph';
import type {
  ArrowFunction,
  Block,
  FunctionDeclaration,
  FunctionExpression,
  ParameterDeclaration,
  SourceFile,
  Statement,
  TypeNode,
} from 'ts-morph';
import { parseCompactOpcodeDsl } from '../parser/compactOpcodeParser.js';
import { buildIr } from '../ir/irBuilder.js';
import { validateProgram } from '../validator/rules.js';
import { parseOpcodePatch } from '../patch/opcodePatchParser.js';

export type CompactLanguage = 'typescript' | 'javascript' | 'python' | 'csharp';

export interface CompactIssue {
  /** e.g. `unsupported_construct:class`, `DUPLICATE_COMPACT_SLOT` */
  code: string;
  message: string;
  functionName?: string;
}

export interface CompactParam {
  name: string;
  type: string;
}

export type CompactBodyItem =
  | { kind: 'variable'; name: string; value: string }
  | { kind: 'if'; condition: string; body: string; elseBody?: string }
  | { kind: 'for'; init: string; condition: string; update: string; body: string[] }
  | { kind: 'return'; expression: string }
  | { kind: 'statement'; value: string };

export interface ConvertedFunction {
  name: string;
  alias: string;
  parameters: CompactParam[];
  returnType: string;
  bodyItems: CompactBodyItem[];
  /** Compact DSL for this single function. */
  dsl: string;
  /** Docstring / JSDoc / C# XML doc text when the source carried one. */
  docstring?: string;
  /** Which documentation style supplied `docstring`. */
  docKind?: 'docstring' | 'jsdoc' | 'xmldoc';
  /** Original function source snippet (for equivalence harnesses). */
  sourceSnippet: string;
  /** 1-based start line in the original source. */
  startLine: number;
}

export interface CompactConvertOptions {
  sourceText: string;
  language?: CompactLanguage;
  filePath?: string;
}

export interface CompactConvertResult {
  ok: boolean;
  language: CompactLanguage;
  filePath?: string;
  functions: ConvertedFunction[];
  /** All converted functions joined by a single newline. */
  dsl: string;
  /** Function-level rejections (a function that could not be converted). */
  rejections: CompactIssue[];
  /** Module-level constructs that were skipped (imports, classes, ...). */
  skipped: CompactIssue[];
  /** rejections + skipped. */
  diagnostics: CompactIssue[];
}

// ── small text helpers ────────────────────────────────────────────────────

/** Replace string-literal bodies with spaces so keyword checks ignore literals. */
export function maskStringLiterals(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      out += quote;
      i++;
      while (i < text.length) {
        const c = text[i]!;
        if (c === '\\' && i + 1 < text.length) {
          out += '  ';
          i += 2;
          continue;
        }
        if (c === quote) {
          out += quote;
          i++;
          break;
        }
        out += c === '\n' ? '\n' : ' ';
        i++;
      }
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/**
 * Collapse source line breaks (and indentation around them) to single spaces
 * outside string literals, trim, and drop a trailing semicolon. Spaces inside
 * a line are preserved so regex literals and literal strings are untouched.
 */
export function toSingleLine(text: string): string {
  let out = '';
  let i = 0;
  let quote: string | null = null;
  while (i < text.length) {
    const ch = text[i]!;
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < text.length) {
        out += text[i + 1]!;
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      out += ch;
      i++;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      while (i < text.length && /\s/.test(text[i]!)) i++;
      if (out.length > 0 && !out.endsWith(' ') && i < text.length) out += ' ';
      continue;
    }
    out += ch;
    i++;
  }
  return out.trim().replace(/;+\s*$/, '').trim();
}

function cleanDocText(raw: string): string | undefined {
  const lines = raw
    .replace(/^\s*\/\*\*?/, '')
    .replace(/\*\/\s*$/, '')
    .split(/\r?\n/)
    .map(l => l.replace(/^\s*\*\s?/, '').trim());
  const kept: string[] = [];
  for (const line of lines) {
    if (/^@\w+/.test(line)) break;
    if (!line) {
      if (kept.length > 0 && kept[kept.length - 1] !== '') kept.push('');
      continue;
    }
    kept.push(line);
  }
  const text = kept.join(' ').replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  return text.length > 600 ? `${text.slice(0, 597)}...` : text;
}

/** Python docstrings often carry Args/Returns/Examples sections and doctests; keep the summary. */
function cleanPythonDocText(raw: string): string | undefined {
  const lines = raw.split(/\r?\n/).map(l => l.trim());
  const kept: string[] = [];
  for (const line of lines) {
    if (/^(?:Args|Arguments|Parameters|Returns|Raises|Examples?|Note|Notes|Yields|Attributes|Time\s+complexity|Space\s+complexity)\s*:/i.test(line)) break;
    if (line.includes('>>>')) break;
    kept.push(line);
  }
  let text = kept.join(' ').replace(/\s+/g, ' ').trim();
  if (!text) text = raw.replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  return text.length > 600 ? `${text.slice(0, 597)}...` : text;
}

function issue(code: string, message: string, functionName?: string): CompactIssue {
  return functionName ? { code, message, functionName } : { code, message };
}

function unsupported(construct: string, message: string, functionName?: string): CompactIssue {
  return issue(`unsupported_construct:${construct}`, message, functionName);
}

// ── type mapping ──────────────────────────────────────────────────────────

type TypeMapResult = { ok: true; type: string } | { ok: false; message: string };

function mapType(text: string, allowVoid: boolean): TypeMapResult {
  const t = text.replace(/\s+/g, '');
  if (t === 'number' || t === 'int' || t === 'float') return { ok: true, type: 'number' };
  if (t === 'string' || t === 'str') return { ok: true, type: 'string' };
  if (t === 'boolean' || t === 'bool') return { ok: true, type: 'boolean' };
  if (t === 'any' || t === 'unknown' || t === 'Any' || t === 'object') return { ok: true, type: 'any' };
  if (t === 'void' || t === 'None') {
    return allowVoid ? { ok: true, type: 'void' } : { ok: false, message: 'void is not a parameter type' };
  }
  if (t === 'list') return { ok: true, type: 'any[]' };

  const arrayBracket = /^(.+)\[\]$/.exec(t);
  if (arrayBracket) {
    const inner = mapType(arrayBracket[1]!, false);
    if (!inner.ok || inner.type === 'void') return { ok: false, message: `unsupported array element type '${text}'` };
    return { ok: true, type: `${inner.type}[]` };
  }
  const arrayGeneric = /^(?:Readonly)?Array<(.+)>$/.exec(t);
  if (arrayGeneric) {
    const inner = mapType(arrayGeneric[1]!, false);
    if (!inner.ok || inner.type === 'void') return { ok: false, message: `unsupported array element type '${text}'` };
    return { ok: true, type: `${inner.type}[]` };
  }
  const listGeneric = /^(?:list|List|Sequence|Iterable)\[(.+)\]$/.exec(t);
  if (listGeneric) {
    const inner = mapType(listGeneric[1]!, false);
    if (!inner.ok || inner.type === 'void') return { ok: false, message: `unsupported list element type '${text}'` };
    return { ok: true, type: `${inner.type}[]` };
  }

  return { ok: false, message: `type '${text.trim()}' is outside the compact DSL type set (number, string, boolean, their arrays, any)` };
}

// ── expression checks ─────────────────────────────────────────────────────

function expressionConstructIssue(rawText: string): { construct: string; message: string } | null {
  const text = toSingleLine(rawText);
  if (!text) return { construct: 'empty_expression', message: 'empty expression is not supported' };
  if (text.includes('\n')) return { construct: 'multiline_expression', message: 'multi-line expressions are not supported' };
  const masked = maskStringLiterals(text);
  if (/\bawait\b/.test(masked) || /\byield\b/.test(masked)) {
    return { construct: 'async_await', message: 'await/yield in an expression is not supported' };
  }
  if (/=>/.test(masked) || /\bfunction\b/.test(masked)) {
    return { construct: 'closure', message: 'function expressions and arrow closures are not supported' };
  }
  if (/\bclass\b/.test(masked)) return { construct: 'class', message: 'class expressions are not supported' };
  if (/\bthis\b/.test(masked)) return { construct: 'this', message: 'this-binding is not supported in top-level functions' };
  if (/\blambda\b/.test(masked)) return { construct: 'closure', message: 'lambda expressions are not supported' };
  if (/:=\s*[^=]/.test(masked)) return { construct: 'walrus', message: 'walrus assignments are not supported' };
  return null;
}

function checkExpr(rawText: string, fnName: string): { ok: true; text: string } | { ok: false; issue: CompactIssue } {
  const bad = expressionConstructIssue(rawText);
  if (bad) return { ok: false, issue: unsupported(bad.construct, bad.message, fnName) };
  return { ok: true, text: toSingleLine(rawText) };
}

// ── neutral function spec ─────────────────────────────────────────────────

interface FnSpec {
  name: string;
  parameters: CompactParam[];
  /** Empty string means "infer after body conversion". */
  returnType: string;
  bodyItems: CompactBodyItem[];
  docstring?: string;
  docKind?: 'docstring' | 'jsdoc' | 'xmldoc';
  sourceSnippet: string;
  startLine: number;
}

type SpecResult = { ok: true; spec: FnSpec } | { ok: false; issue: CompactIssue };

function hasValueReturn(items: CompactBodyItem[]): boolean {
  for (const item of items) {
    if (item.kind === 'return') return true;
    if (item.kind === 'if') {
      if (/^\s*return\s+\S/.test(item.body)) return true;
      if (item.elseBody && /^\s*return\s+\S/.test(item.elseBody)) return true;
    }
    if (item.kind === 'for') {
      if (item.body.some(s => /^\s*return\s+\S/.test(s))) return true;
    }
  }
  return false;
}

// ── TypeScript / JavaScript conversion ────────────────────────────────────

type FunctionLikeNode = FunctionDeclaration | ArrowFunction | FunctionExpression;

function convertTsLikeFunction(
  node: FunctionLikeNode,
  name: string,
  sourceFile: SourceFile,
  sourceSnippet: string,
): SpecResult {
  const fail = (code: string, message: string): SpecResult => ({ ok: false, issue: issue(code, message, name) });
  const failUnsupported = (construct: string, message: string): SpecResult => ({ ok: false, issue: unsupported(construct, message, name) });

  if (node.isAsync()) return failUnsupported('async_await', 'async functions are not supported');
  const generatorable = node as unknown as { isGenerator?: () => boolean };
  if (typeof generatorable.isGenerator === 'function' && generatorable.isGenerator()) {
    return failUnsupported('generator', 'generator functions are not supported');
  }
  if (node.getTypeParameters().length > 0) return failUnsupported('generics', 'generic functions are not supported');

  const parameters: CompactParam[] = [];
  for (const p of node.getParameters()) {
    const pIssue = convertTsParam(p, name);
    if ('issue' in pIssue) return { ok: false, issue: pIssue.issue };
    parameters.push(pIssue.param);
  }

  let declaredReturn = '';
  const returnTypeNode = node.getReturnTypeNode();
  if (returnTypeNode) {
    const mapped = convertTsTypeNode(returnTypeNode, true, name);
    if ('issue' in mapped) return { ok: false, issue: mapped.issue };
    declaredReturn = mapped.type;
  }

  const ctx: TsBodyContext = {
    fnName: name,
    declared: new Set(parameters.map(p => p.name)),
    items: [],
  };

  if (node.getKind() === SyntaxKind.ArrowFunction) {
    const body = (node as ArrowFunction).getBody();
    if (body.getKind() === SyntaxKind.Block) {
      const stmts = (body as unknown as { getStatements(): Statement[] }).getStatements();
      const err = convertTsStatementList(stmts, ctx, true);
      if (err) return { ok: false, issue: err };
    } else {
      const expr = checkExpr(body.getText(), name);
      if (!expr.ok) return { ok: false, issue: expr.issue };
      ctx.items.push({ kind: 'return', expression: expr.text });
    }
  } else {
    const body = (node as FunctionDeclaration | FunctionExpression).getBody();
    if (!body) return failUnsupported('overload', 'function without a body is not supported');
    const stmts = (body as unknown as Block).getStatements();
    const err = convertTsStatementList(stmts, ctx, true);
    if (err) return { ok: false, issue: err };
  }

  const jsDocs = node.getJsDocs?.() ?? [];
  let docstring: string | undefined;
  if (jsDocs.length > 0) {
    const texts = jsDocs.map(d => cleanDocText(d.getText())).filter((t): t is string => !!t);
    if (texts.length > 0) docstring = texts.join(' ');
  }
  void sourceFile;

  const spec: FnSpec = {
    name,
    parameters,
    returnType: declaredReturn,
    bodyItems: ctx.items,
    ...(docstring ? { docstring, docKind: 'jsdoc' as const } : {}),
    sourceSnippet,
    startLine: node.getStartLineNumber(),
  };
  return { ok: true, spec };
}

function convertTsParam(
  p: ParameterDeclaration,
  fnName: string,
): { param: CompactParam } | { issue: CompactIssue } {
  if (p.isRestParameter()) {
    return { issue: unsupported('rest_parameter', 'rest parameters are not supported', fnName) };
  }
  if (p.hasInitializer()) {
    return { issue: unsupported('default_parameter', 'default parameter values are not supported', fnName) };
  }
  if (p.isOptional() || p.getQuestionTokenNode()) {
    return { issue: unsupported('optional_parameter', 'optional parameters are not supported', fnName) };
  }
  const pname = p.getName();
  if (!/^[A-Za-z_$][\w$]*$/.test(pname)) {
    return { issue: unsupported('destructuring', `destructured parameter '${pname}' is not supported`, fnName) };
  }
  const typeNode = p.getTypeNode();
  if (!typeNode) return { param: { name: pname, type: 'any' } };
  const mapped = convertTsTypeNode(typeNode, false, fnName);
  if ('issue' in mapped) return { issue: mapped.issue };
  return { param: { name: pname, type: mapped.type } };
}

function convertTsTypeNode(
  typeNode: TypeNode,
  allowVoid: boolean,
  fnName: string,
): { type: string } | { issue: CompactIssue } {
  const text = typeNode.getText();
  const mapped = mapType(text, allowVoid);
  if (!mapped.ok) {
    return { issue: unsupported('complex_type', `${mapped.message}`, fnName) };
  }
  return { type: mapped.type };
}

interface TsBodyContext {
  fnName: string;
  declared: Set<string>;
  items: CompactBodyItem[];
}

function convertTsStatementList(stmts: Statement[], ctx: TsBodyContext, topLevel: boolean): CompactIssue | null {
  for (let i = 0; i < stmts.length; i++) {
    const stmt = stmts[i]!;
    const err = convertTsStatement(stmt, ctx, topLevel, i === stmts.length - 1);
    if (err) return err;
  }
  return null;
}

function tsUnsupportedKind(kind: SyntaxKind): { construct: string; message: string } {
  switch (kind) {
    case SyntaxKind.WhileStatement:
    case SyntaxKind.DoStatement:
      return { construct: 'while', message: 'while/do-while loops are not supported; use a bounded for loop' };
    case SyntaxKind.SwitchStatement:
      return { construct: 'switch', message: 'switch statements are not supported' };
    case SyntaxKind.TryStatement:
      return { construct: 'try_catch', message: 'try/catch is not supported' };
    case SyntaxKind.ThrowStatement:
      return { construct: 'throw', message: 'throw statements are not supported' };
    case SyntaxKind.BreakStatement:
    case SyntaxKind.ContinueStatement:
      return { construct: 'break_continue', message: 'break/continue are not supported' };
    case SyntaxKind.ForOfStatement:
      return { construct: 'for_of', message: 'for-of iteration is not supported' };
    case SyntaxKind.ForInStatement:
      return { construct: 'for_in', message: 'for-in iteration is not supported' };
    case SyntaxKind.ClassDeclaration:
    case SyntaxKind.ClassExpression:
      return { construct: 'class', message: 'class declarations are not supported' };
    case SyntaxKind.FunctionDeclaration:
    case SyntaxKind.FunctionExpression:
    case SyntaxKind.ArrowFunction:
      return { construct: 'closure', message: 'nested functions and closures are not supported' };
    case SyntaxKind.LabeledStatement:
      return { construct: 'label', message: 'labeled statements are not supported' };
    case SyntaxKind.WithStatement:
      return { construct: 'with', message: 'with statements are not supported' };
    default:
      return { construct: `ts_${kind}`, message: 'statement kind is not supported' };
  }
}

function convertTsStatement(stmt: Statement, ctx: TsBodyContext, topLevel: boolean, isLast: boolean): CompactIssue | null {
  const kind = stmt.getKind();
  const fnName = ctx.fnName;

  if (kind === SyntaxKind.EmptyStatement) return null;

  if (kind === SyntaxKind.VariableStatement) {
    const varStmt = stmt.asKindOrThrow(SyntaxKind.VariableStatement);
    if (!topLevel) {
      return unsupported('declaration_in_branch', 'variable declarations are only supported at function top level', fnName);
    }
    for (const decl of varStmt.getDeclarations()) {
      const name = decl.getName();
      if (!/^[A-Za-z_$][\w$]*$/.test(name)) {
        return unsupported('destructuring', `destructured declaration '${name}' is not supported`, fnName);
      }
      const init = decl.getInitializer();
      if (!init) return unsupported('uninitialized_variable', `variable '${name}' has no initializer`, fnName);
      if (init.getKind() === SyntaxKind.ArrowFunction || init.getKind() === SyntaxKind.FunctionExpression) {
        return unsupported('closure', `variable '${name}' holds a function value`, fnName);
      }
      const expr = checkExpr(init.getText(), fnName);
      if (!expr.ok) return expr.issue;
      if (ctx.declared.has(name)) {
        return unsupported('redeclaration', `variable '${name}' is declared more than once`, fnName);
      }
      ctx.declared.add(name);
      ctx.items.push({ kind: 'variable', name, value: expr.text });
    }
    return null;
  }

  if (kind === SyntaxKind.ExpressionStatement) {
    const exprStmt = stmt.asKindOrThrow(SyntaxKind.ExpressionStatement);
    const expr = exprStmt.getExpression();
    const text = convertTsExpressionStatement(expr, ctx);
    if ('issue' in text) return text.issue;
    ctx.items.push({ kind: 'statement', value: text.value });
    return null;
  }

  if (kind === SyntaxKind.ReturnStatement) {
    const ret = stmt.asKindOrThrow(SyntaxKind.ReturnStatement);
    const exprNode = ret.getExpression();
    if (!topLevel) return unsupported('early_return', 'return is only allowed as the trailing function return or inside an if/for slot', fnName);
    if (!isLast) {
      return unsupported('early_return', 'a top-level return before the last statement is dead code and not supported', fnName);
    }
    if (!exprNode) return null; // bare trailing return adds nothing
    const expr = checkExpr(exprNode.getText(), fnName);
    if (!expr.ok) return expr.issue;
    ctx.items.push({ kind: 'return', expression: expr.text });
    return null;
  }

  if (kind === SyntaxKind.IfStatement) {
    const ifStmt = stmt.asKindOrThrow(SyntaxKind.IfStatement);
    const cond = checkExpr(ifStmt.getExpression().getText(), fnName);
    if (!cond.ok) return cond.issue;
    const thenStmt = singleBranchStatement(ifStmt.getThenStatement(), 'then', fnName);
    if ('issue' in thenStmt) return thenStmt.issue;
    const thenFlat = convertTsFlatStatement(thenStmt.statement, ctx);
    if ('issue' in thenFlat) return thenFlat.issue;
    let elseFlat: string | undefined;
    const elseStmt = ifStmt.getElseStatement();
    if (elseStmt) {
      if (elseStmt.getKind() === SyntaxKind.IfStatement) {
        return unsupported('else_if_chain', 'else-if chains are not supported; use sequential early-return if statements', fnName);
      }
      const eb = singleBranchStatement(elseStmt, 'else', fnName);
      if ('issue' in eb) return eb.issue;
      const flat = convertTsFlatStatement(eb.statement, ctx);
      if ('issue' in flat) return flat.issue;
      elseFlat = flat.value;
    }
    ctx.items.push({
      kind: 'if',
      condition: cond.text,
      body: thenFlat.value,
      ...(elseFlat !== undefined ? { elseBody: elseFlat } : {}),
    });
    return null;
  }

  if (kind === SyntaxKind.ForStatement) {
    const forStmt = stmt.asKindOrThrow(SyntaxKind.ForStatement);
    const initNode = forStmt.getInitializer();
    if (!initNode) return unsupported('for_init', 'for loop requires an initializer', fnName);
    let init: string;
    if (initNode.getKind() === SyntaxKind.VariableDeclarationList) {
      const list = initNode.asKindOrThrow(SyntaxKind.VariableDeclarationList);
      const decls = list.getDeclarations();
      if (decls.length !== 1) return unsupported('for_init', 'for initializer must declare exactly one variable', fnName);
      const d = decls[0]!;
      const name = d.getName();
      if (!/^[A-Za-z_$][\w$]*$/.test(name)) return unsupported('destructuring', 'destructured loop variable is not supported', fnName);
      const initExpr = d.getInitializer();
      if (!initExpr) return unsupported('for_init', 'loop variable has no initializer', fnName);
      const e = checkExpr(initExpr.getText(), fnName);
      if (!e.ok) return e.issue;
      init = `${name} = ${e.text}`;
    } else {
      const parsedInit = parseTsAssignment(initNode.getText());
      if (!parsedInit) return unsupported('for_init', 'for initializer must be a simple assignment', fnName);
      const left = parsedInit.left.trim();
      if (!/^[A-Za-z_$][\w$]*$/.test(left)) return unsupported('for_init', 'for initializer target must be a plain identifier', fnName);
      const e = checkExpr(parsedInit.right, fnName);
      if (!e.ok) return e.issue;
      init = `${left} = ${e.text}`;
    }
    const condNode = forStmt.getCondition();
    if (!condNode) return unsupported('for_infinite', 'for loop without a condition is not supported', fnName);
    const cond = checkExpr(condNode.getText(), fnName);
    if (!cond.ok) return cond.issue;
    if (hasDeclarationText(cond.text)) {
      return issue('CONTRACT_VIOLATION:declaration_in_loop_condition', `loop condition slot contains a declaration: ${cond.text}`, fnName);
    }
    const incNode = forStmt.getIncrementor();
    if (!incNode) return unsupported('for_update', 'for loop requires an update clause', fnName);
    const update = convertTsUpdate(incNode, ctx);
    if ('issue' in update) return update.issue;
    if (hasDeclarationText(update.value)) {
      return issue('CONTRACT_VIOLATION:declaration_in_loop_update', `loop update slot contains a declaration: ${update.value}`, fnName);
    }
    const bodyNode = forStmt.getStatement();
    if (bodyNode.getKind() !== SyntaxKind.Block) {
      return unsupported('multi_statement_branch', 'for loop body must be a braced block of flat statements', fnName);
    }
    const bodyStmts = bodyNode.asKindOrThrow(SyntaxKind.Block).getStatements();
    if (bodyStmts.length === 0) return unsupported('empty_loop', 'empty loop body is not supported', fnName);
    const body: string[] = [];
    for (const bs of bodyStmts) {
      const flat = convertTsLoopBodyStatement(bs, ctx);
      if ('issue' in flat) return flat.issue;
      body.push(flat.value);
    }
    ctx.items.push({ kind: 'for', init, condition: cond.text, update: update.value, body });
    return null;
  }

  // Unsupported statement kinds get an explicit classification.
  const classified = tsUnsupportedKind(kind);
  return unsupported(classified.construct, classified.message, fnName);
}

function singleBranchStatement(
  stmt: Statement,
  branch: string,
  fnName: string,
): { statement: Statement } | { issue: CompactIssue } {
  if (stmt.getKind() === SyntaxKind.Block) {
    const inner = stmt.asKindOrThrow(SyntaxKind.Block).getStatements();
    if (inner.length === 0) {
      return { issue: unsupported('empty_branch', `${branch} branch is empty`, fnName) };
    }
    if (inner.length > 1) {
      const nestedKinds = new Set([
        SyntaxKind.IfStatement, SyntaxKind.ForStatement, SyntaxKind.ForOfStatement, SyntaxKind.ForInStatement,
        SyntaxKind.WhileStatement, SyntaxKind.DoStatement, SyntaxKind.SwitchStatement, SyntaxKind.TryStatement,
      ]);
      if (inner.some(s => nestedKinds.has(s.getKind()))) {
        return { issue: unsupported('nested_control_flow', `${branch} branch contains nested control flow alongside other statements`, fnName) };
      }
      return { issue: unsupported('multi_statement_branch', `${branch} branch has ${inner.length} statements; compact if slots hold one statement`, fnName) };
    }
    return { statement: inner[0]! };
  }
  return { statement: stmt };
}

function convertTsFlatStatement(
  stmt: Statement,
  ctx: TsBodyContext,
): { value: string } | { issue: CompactIssue } {
  const fnName = ctx.fnName;
  const kind = stmt.getKind();
  if (kind === SyntaxKind.ReturnStatement) {
    const ret = stmt.asKindOrThrow(SyntaxKind.ReturnStatement);
    const exprNode = ret.getExpression();
    if (!exprNode) return { value: 'return' };
    const expr = checkExpr(exprNode.getText(), fnName);
    if (!expr.ok) return { issue: expr.issue };
    return { value: `return ${expr.text}` };
  }
  if (kind === SyntaxKind.ExpressionStatement) {
    const expr = stmt.asKindOrThrow(SyntaxKind.ExpressionStatement).getExpression();
    const res = convertTsExpressionStatement(expr, ctx);
    if ('issue' in res) return res;
    return { value: res.value };
  }
  if (kind === SyntaxKind.VariableStatement) {
    return { issue: unsupported('declaration_in_branch', 'variable declarations inside branches are not supported', fnName) };
  }
  if (kind === SyntaxKind.Block) {
    return { issue: unsupported('nested_control_flow', 'nested blocks are not supported in a branch slot', fnName) };
  }
  const classified = tsUnsupportedKind(kind);
  return { issue: unsupported('nested_control_flow', `nested ${classified.construct} inside a branch is not supported`, fnName) };
}

function convertTsLoopBodyStatement(
  stmt: Statement,
  ctx: TsBodyContext,
): { value: string } | { issue: CompactIssue } {
  const fnName = ctx.fnName;
  const kind = stmt.getKind();
  if (kind === SyntaxKind.VariableStatement) {
    return { issue: unsupported('declaration_in_loop', 'variable declarations inside a loop body are not supported', fnName) };
  }
  if (kind === SyntaxKind.IfStatement || kind === SyntaxKind.ForStatement || kind === SyntaxKind.WhileStatement
    || kind === SyntaxKind.DoStatement || kind === SyntaxKind.SwitchStatement || kind === SyntaxKind.TryStatement
    || kind === SyntaxKind.ForOfStatement || kind === SyntaxKind.ForInStatement) {
    return { issue: unsupported('nested_control_flow', 'control flow nested inside a loop body is not supported', fnName) };
  }
  if (kind === SyntaxKind.ReturnStatement) {
    const ret = stmt.asKindOrThrow(SyntaxKind.ReturnStatement);
    const exprNode = ret.getExpression();
    if (!exprNode) return { value: 'return' };
    const expr = checkExpr(exprNode.getText(), fnName);
    if (!expr.ok) return { issue: expr.issue };
    return { value: `return ${expr.text}` };
  }
  if (kind === SyntaxKind.ExpressionStatement) {
    const expr = stmt.asKindOrThrow(SyntaxKind.ExpressionStatement).getExpression();
    const res = convertTsExpressionStatement(expr, ctx);
    if ('issue' in res) return res;
    return { value: res.value };
  }
  const classified = tsUnsupportedKind(kind);
  return { issue: unsupported('nested_control_flow', `nested ${classified.construct} inside a loop body is not supported`, fnName) };
}

function convertTsExpressionStatement(
  expr: Node,
  ctx: TsBodyContext,
): { value: string } | { issue: CompactIssue } {
  const fnName = ctx.fnName;
  const kind = expr.getKind();

  if (kind === SyntaxKind.PostfixUnaryExpression || kind === SyntaxKind.PrefixUnaryExpression) {
    const inc = parseIncrementText(toSingleLine(expr.getText()));
    if (inc) {
      const operand = checkExpr(inc.operand, fnName);
      if (!operand.ok) return { issue: operand.issue };
      return { value: `${operand.text} ${inc.op} 1` };
    }
    const full = checkExpr(expr.getText(), fnName);
    if (!full.ok) return { issue: full.issue };
    return { value: full.text };
  }

  if (kind === SyntaxKind.BinaryExpression) {
    const bin = expr as unknown as { getOperatorToken(): Node; getLeft(): Node; getRight(): Node };
    const op = bin.getOperatorToken().getText();
    if (op === '=') {
      const left = checkExpr(bin.getLeft().getText(), fnName);
      if (!left.ok) return { issue: left.issue };
      const right = checkExpr(bin.getRight().getText(), fnName);
      if (!right.ok) return { issue: right.issue };
      if (/^[A-Za-z_$][\w$]*$/.test(left.text) && !ctx.declared.has(left.text)) {
        return { issue: unsupported('undeclared_assignment', `assignment to undeclared identifier '${left.text}'`, fnName) };
      }
      return { value: `${left.text} = ${right.text}` };
    }
    const compound = new Set(['+=', '-=', '*=', '/=', '%=', '**=', '<<=', '>>=', '>>>=', '&=', '|=', '^=', '&&=', '||=', '??=']);
    if (compound.has(op)) {
      const left = checkExpr(bin.getLeft().getText(), fnName);
      if (!left.ok) return { issue: left.issue };
      const right = checkExpr(bin.getRight().getText(), fnName);
      if (!right.ok) return { issue: right.issue };
      if (op === '&&=' || op === '||=' || op === '??=') {
        return { issue: unsupported('logical_assignment', `operator '${op}' is not supported in compact statements`, fnName) };
      }
      return { value: `${left.text} ${op} ${right.text}` };
    }
  }

  // Call expression or any other plain expression statement.
  const full = checkExpr(expr.getText(), fnName);
  if (!full.ok) return { issue: full.issue };
  if (/^[A-Za-z_$][\w$]*\s*=(?!=)/.test(full.text)) {
    return { issue: unsupported('undeclared_assignment', 'assignment expression is not supported as a statement', fnName) };
  }
  return { value: full.text };
}

function parseIncrementText(text: string): { operand: string; op: '+=' | '-=' } | null {
  const operandPattern = '([A-Za-z_$][\\w$]*(?:\\.[A-Za-z_$][\\w$]*|\\[[^\\]]+\\])*)';
  const prefix = new RegExp(`^(\\+\\+|--)\\s*${operandPattern}$`).exec(text);
  if (prefix) return { operand: prefix[2]!, op: prefix[1] === '++' ? '+=' : '-=' };
  const postfix = new RegExp(`^${operandPattern}\\s*(\\+\\+|--)$`).exec(text);
  if (postfix) return { operand: postfix[1]!, op: postfix[2] === '++' ? '+=' : '-=' };
  return null;
}

function convertTsUpdate(
  inc: Node,
  ctx: TsBodyContext,
): { value: string } | { issue: CompactIssue } {
  const fnName = ctx.fnName;
  const kind = inc.getKind();
  if (kind === SyntaxKind.PostfixUnaryExpression || kind === SyntaxKind.PrefixUnaryExpression) {
    const parsedInc = parseIncrementText(toSingleLine(inc.getText()));
    if (parsedInc) {
      const operand = checkExpr(parsedInc.operand, fnName);
      if (!operand.ok) return { issue: operand.issue };
      return { value: `${operand.text} ${parsedInc.op} 1` };
    }
  }
  const parsed = parseTsAssignment(toSingleLine(inc.getText()));
  if (parsed && /^[A-Za-z_$][\w$]*$/.test(parsed.left.trim()) && parsed.op !== '=') {
    const a = checkExpr(parsed.left, fnName);
    const b = checkExpr(parsed.right, fnName);
    if (!a.ok) return { issue: a.issue };
    if (!b.ok) return { issue: b.issue };
    return { value: `${a.text} ${parsed.op} ${b.text}` };
  }
  if (parsed && parsed.op === '=') {
    const a = checkExpr(parsed.left, fnName);
    const b = checkExpr(parsed.right, fnName);
    if (!a.ok) return { issue: a.issue };
    if (!b.ok) return { issue: b.issue };
    return { value: `${a.text} = ${b.text}` };
  }
  void ctx;
  return { issue: unsupported('for_update', 'loop update must be i++, i += n or a plain assignment', fnName) };
}

function parseTsAssignment(text: string): { left: string; op: string; right: string } | null {
  const masked = maskStringLiterals(text);
  // compound first
  for (const op of ['>>>=', '**=', '<<=', '>>=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=']) {
    const idx = masked.indexOf(op);
    if (idx >= 0) {
      return { left: text.slice(0, idx).trim(), op, right: text.slice(idx + op.length).trim() };
    }
  }
  const m = /^([^=!<>]+?)\s*=(?!=)([\s\S]*)$/.exec(masked);
  if (!m) return null;
  const left = text.slice(0, m[1]!.length).trim();
  const right = text.slice(m[1]!.length + 1).trim();
  void m;
  return { left, op: '=', right };
}

const DECLARATION_IN_SLOT_RE =
  /^(?:let|const|var)\s+|^(?:final\s+|readonly\s+)?(?:int|long|short|byte|float|double|boolean|char|String|number|string|bool)\s+[A-Za-z_$]|^[A-Za-z_$][\w$]*\s*:\s*[A-Za-z_$]/;

function hasDeclarationText(text: string): boolean {
  return DECLARATION_IN_SLOT_RE.test(text.trim());
}

function convertTsSource(result: CompactConvertResult, options: CompactConvertOptions, language: CompactLanguage): void {
  const fileName = options.filePath ?? (language === 'typescript' ? 'compact-input.ts' : 'compact-input.js');
  let project: Project;
  let sourceFile: SourceFile;
  try {
    project = new Project({ useInMemoryFileSystem: true, compilerOptions: { allowJs: true } });
    sourceFile = project.createSourceFile(fileName, options.sourceText);
  } catch (err: any) {
    result.rejections.push(issue(`parse_error:${language}`, String(err?.message ?? err)));
    return;
  }

  const functions: FnSpec[] = [];
  for (const stmt of sourceFile.getStatements()) {
    const kind = stmt.getKind();
    if (kind === SyntaxKind.FunctionDeclaration) {
      const fn = stmt.asKindOrThrow(SyntaxKind.FunctionDeclaration);
      const name = fn.getName();
      if (!name) {
        result.skipped.push(unsupported('anonymous_function', 'anonymous function declarations are skipped'));
        continue;
      }
      if (hasDecorators(fn)) {
        result.rejections.push(unsupported('decorator', 'decorated functions are not supported', name));
        continue;
      }
      const res = convertTsLikeFunction(fn, name, sourceFile, fn.getText());
      if (res.ok) functions.push(res.spec);
      else result.rejections.push(res.issue);
      continue;
    }
    if (kind === SyntaxKind.VariableStatement) {
      const varStmt = stmt.asKindOrThrow(SyntaxKind.VariableStatement);
      const decls = varStmt.getDeclarations();
      if (decls.length > 1) {
        result.skipped.push(unsupported('module_statement', 'multi-declarator variable statements are skipped', undefined));
        continue;
      }
      const decl = decls[0]!;
      const name = decl.getName();
      const init = decl.getInitializer();
      if (init && (init.getKind() === SyntaxKind.ArrowFunction || init.getKind() === SyntaxKind.FunctionExpression)
        && /^[A-Za-z_$][\w$]*$/.test(name)) {
        const fnNode = init as unknown as FunctionLikeNode;
        const res = convertTsLikeFunction(fnNode, name, sourceFile, varStmt.getText());
        if (res.ok) functions.push(res.spec);
        else result.rejections.push(res.issue);
      } else {
        result.skipped.push(unsupported('module_statement', `top-level variable '${name}' is skipped`, undefined));
      }
      continue;
    }
    if (kind === SyntaxKind.ImportDeclaration) {
      result.skipped.push(unsupported('import', 'import declarations are not expressible in +FILE compact DSL'));
      continue;
    }
    if (kind === SyntaxKind.ExportDeclaration) {
      result.skipped.push(unsupported('export', 're-export declarations are not supported'));
      continue;
    }
    if (kind === SyntaxKind.ClassDeclaration) {
      result.skipped.push(unsupported('class', 'class declarations are not supported'));
      continue;
    }
    if (kind === SyntaxKind.InterfaceDeclaration) {
      result.skipped.push(unsupported('interface', 'TypeScript interfaces are skipped'));
      continue;
    }
    if (kind === SyntaxKind.TypeAliasDeclaration) {
      result.skipped.push(unsupported('type_alias', 'TypeScript type aliases are skipped'));
      continue;
    }
    if (kind === SyntaxKind.EnumDeclaration) {
      result.skipped.push(unsupported('enum', 'enums are skipped'));
      continue;
    }
    if (kind === SyntaxKind.EmptyStatement) continue;
    result.skipped.push(unsupported('module_statement', `top-level statement (${stmt.getKindName()}) is skipped`));
  }

  result.functions.push(...finalizeSpecs(functions, result));
}

function hasDecorators(node: Node): boolean {
  const withMods = node as unknown as { getDecorators?: () => unknown[] };
  return typeof withMods.getDecorators === 'function' && withMods.getDecorators().length > 0;
}

// ── Python conversion ─────────────────────────────────────────────────────

interface PyLine {
  indent: number;
  text: string;
}

type PyNode =
  | { kind: 'simple'; text: string }
  | { kind: 'if'; cond: string; then: PyNode[]; elifs: { cond: string; body: PyNode[] }[]; elseBody?: PyNode[] }
  | { kind: 'for'; target: string; iterText: string; body: PyNode[] }
  | { kind: 'block'; keyword: string; header: string; body: PyNode[] };

function pythonIndent(raw: string): number {
  let width = 0;
  for (const ch of raw) {
    if (ch === ' ') width++;
    else if (ch === '\t') width += 4;
    else break;
  }
  return width;
}

function stripPythonComment(line: string): string {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '#') return line.slice(0, i);
  }
  return line;
}

function bracketDelta(text: string): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '#' ) break;
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
  }
  return depth;
}

function splitTopLevelCommas(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (ch === ',' && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function splitTopLevelSemicolons(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (ch === ';' && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function findTopLevelChar(text: string, target: string): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (ch === target && depth === 0) return i;
  }
  return -1;
}

function logicalizePythonLines(physical: string[]): { lines: PyLine[] } | { error: string } {
  const lines: PyLine[] = [];
  let buffer: string | null = null;
  let bufferIndent = 0;
  let depth = 0;

  for (const rawLine of physical) {
    const cleaned = stripPythonComment(rawLine).replace(/\s+$/, '');
    const trimmed = cleaned.trim();
    if (!trimmed) {
      if (buffer !== null) buffer += ' ';
      continue;
    }
    const indent = pythonIndent(rawLine);
    if (buffer === null) {
      buffer = trimmed;
      bufferIndent = indent;
      depth = bracketDelta(trimmed);
    } else {
      buffer += ' ' + trimmed;
      depth += bracketDelta(trimmed);
    }
    const backslash = /\\$/.test(buffer.trimEnd());
    if (depth <= 0 && !backslash) {
      let text = buffer.replace(/\\$/, '').trim();
      if (depth < 0) return { error: 'unbalanced brackets' };
      // top-level semicolon splitting
      const semi = splitTopLevelSemicolons(text);
      for (const part of semi) {
        const p = part.trim();
        if (p) lines.push({ indent: bufferIndent, text: p });
      }
      buffer = null;
      depth = 0;
    }
  }
  if (buffer !== null) {
    const text = buffer.trim();
    if (text) lines.push({ indent: bufferIndent, text });
  }
  return { lines };
}

interface PyParseState {
  lines: PyLine[];
  fnName: string;
}

function parsePyBlock(state: PyParseState, start: number, indent: number): { nodes: PyNode[]; next: number } | { error: string } {
  const { lines } = state;
  const nodes: PyNode[] = [];
  let i = start;

  while (i < lines.length) {
    const line = lines[i]!;
    if (line.indent < indent) break;
    if (line.indent > indent) return { error: `unexpected indentation at '${line.text.slice(0, 40)}'` };

    const text = line.text;
    const header = parsePyHeader(text);
    if (!header) {
      nodes.push({ kind: 'simple', text });
      i++;
      continue;
    }

    // Header ending with ':' at top level.
    let headerText = header.header.trim();
    const inline = header.inline.trim();
    let keyword = (headerText.match(/^([A-Za-z_]+)/)?.[1] ?? '').toLowerCase();
    if (keyword === 'async') {
      // async def/for/with: treat as async construct, header includes 'async ...'
      keyword = 'async';
    }

    const readChild = (childStart: number): { body: PyNode[]; next: number } | { error: string } => {
      if (inline) {
        if (inline.startsWith('if ') || inline.startsWith('for ') || inline.startsWith('while ')
          || inline.startsWith('try') || inline.startsWith('with ') || inline.startsWith('def ') || inline.startsWith('class ')) {
          return { error: 'inline control flow is not supported' };
        }
        return { body: [{ kind: 'simple', text: inline }], next: childStart };
      }
      if (childStart >= lines.length || lines[childStart]!.indent <= indent) {
        return { error: `expected an indented block after '${headerText.slice(0, 40)}:'` };
      }
      const childIndent = lines[childStart]!.indent;
      const res = parsePyBlock(state, childStart, childIndent);
      if ('error' in res) return res;
      return { body: res.nodes, next: res.next };
    };

    if (keyword === 'if') {
      const cond = headerText.slice(2).trim();
      if (!cond) return { error: 'if requires a condition' };
      const thenRes = readChild(i + 1);
      if ('error' in thenRes) return thenRes;
      let next = thenRes.next;
      const elifs: { cond: string; body: PyNode[] }[] = [];
      let elseBody: PyNode[] | undefined;
      while (next < lines.length && lines[next]!.indent === indent) {
        const peekText = lines[next]!.text;
        const peekHeader = parsePyHeader(peekText);
        if (!peekHeader) break;
        const peekKw = (peekHeader.header.trim().match(/^([A-Za-z_]+)/)?.[1] ?? '').toLowerCase();
        if (peekKw === 'elif') {
          const econd = peekHeader.header.trim().slice(5).trim();
          if (!econd) return { error: 'elif requires a condition' };
          const eligRes: { body: PyNode[]; next: number } | { error: string } = (() => {
            const inline2 = peekHeader.inline.trim();
            if (inline2) {
              if (/^(if|for|while|try|with|def|class)\b/.test(inline2)) return { error: 'inline control flow is not supported' };
              return { body: [{ kind: 'simple', text: inline2 }] as PyNode[], next: next + 1 };
            }
            const cs = next + 1;
            if (cs >= lines.length || lines[cs]!.indent <= indent) return { error: 'expected an indented block after elif:' };
            const childIndent = lines[cs]!.indent;
            const r = parsePyBlock(state, cs, childIndent);
            if ('error' in r) return r;
            return { body: r.nodes, next: r.next };
          })();
          if ('error' in eligRes) return eligRes;
          elifs.push({ cond: econd, body: eligRes.body });
          next = eligRes.next;
          continue;
        }
        if (peekKw === 'else') {
          const inline2 = peekHeader.inline.trim();
          if (inline2) {
            if (/^(if|for|while|try|with|def|class)\b/.test(inline2)) return { error: 'inline control flow is not supported' };
            elseBody = [{ kind: 'simple', text: inline2 }];
            next += 1;
          } else {
            const cs = next + 1;
            if (cs >= lines.length || lines[cs]!.indent <= indent) return { error: 'expected an indented block after else:' };
            const childIndent = lines[cs]!.indent;
            const r = parsePyBlock(state, cs, childIndent);
            if ('error' in r) return r;
            elseBody = r.nodes;
            next = r.next;
          }
          break;
        }
        break;
      }
      nodes.push({ kind: 'if', cond, then: thenRes.body, elifs, ...(elseBody ? { elseBody } : {}) });
      i = next;
      continue;
    }

    if (keyword === 'for') {
      const rest = headerText.slice(3).trim();
      const inIdx = findPyKeywordTopLevel(rest, 'in');
      if (inIdx < 0) return { error: 'for statement requires "in"' };
      const target = rest.slice(0, inIdx).trim();
      const iterText = rest.slice(inIdx + 2).trim();
      const bodyRes = readChild(i + 1);
      if ('error' in bodyRes) return bodyRes;
      nodes.push({ kind: 'for', target, iterText, body: bodyRes.body });
      i = bodyRes.next;
      continue;
    }

    // Any other block header: consume its block so parsing can continue.
    const bodyRes = readChild(i + 1);
    if ('error' in bodyRes) {
      // An unsupported block with no body still classifies cleanly.
      if (keyword === 'else' || keyword === 'elif' || keyword === 'except' || keyword === 'finally') {
        nodes.push({ kind: 'block', keyword, header: headerText, body: [] });
        i++;
        continue;
      }
      return bodyRes;
    }
    nodes.push({ kind: 'block', keyword, header: headerText, body: bodyRes.body });
    i = bodyRes.next;
  }

  return { nodes, next: i };
}

function parsePyHeader(text: string): { header: string; inline: string } | null {
  const keywordMatch = /^(if|elif|else|for|while|try|except|finally|with|def|class|match|case|async)\b/.test(text);
  if (!keywordMatch) return null;
  const colonIdx = findTopLevelColon(text);
  if (colonIdx < 0) return null;
  return { header: text.slice(0, colonIdx), inline: text.slice(colonIdx + 1) };
}

function findTopLevelColon(text: string): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (ch === ':' && depth === 0) return i;
  }
  return -1;
}

function findPyKeywordTopLevel(text: string, keyword: string): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (depth === 0 && text.startsWith(keyword, i)) {
      const before = i === 0 ? ' ' : text[i - 1]!;
      const after = text[i + keyword.length] ?? ' ';
      if (!/[A-Za-z0-9_]/.test(before) && !/[A-Za-z0-9_]/.test(after)) return i;
    }
  }
  return -1;
}

interface PyDefHeader {
  name: string;
  paramsText: string;
  returnTypeText: string | null;
}

function collectPyDefHeader(lines: string[], startIdx: number): { headerLine: string; headerEndIdx: number } | null {
  let text = stripPythonComment(lines[startIdx]!).trim();
  let depth = bracketDelta(text);
  let idx = startIdx;
  while (idx + 1 < lines.length) {
    const colon = findTopLevelColon(text);
    const afterColon = colon >= 0 ? text.slice(colon + 1).trim() : '';
    if (depth <= 0 && colon >= 0 && afterColon === '') break;
    idx++;
    const next = stripPythonComment(lines[idx]!).trim();
    if (!next) continue;
    text += ' ' + next;
    depth += bracketDelta(next);
    if (depth < 0) return null;
  }
  if (depth > 0 || findTopLevelColon(text) < 0) return null;
  return { headerLine: text, headerEndIdx: idx };
}

function parsePyDefHeader(line: string): PyDefHeader | null {
  const m = /^def\s+([A-Za-z_]\w*)\s*\(/.exec(line);
  if (!m) return null;
  const name = m[1]!;
  const open = m[0].length - 1;
  let depth = 0;
  let quote: string | null = null;
  let close = -1;
  for (let i = open; i < line.length; i++) {
    const ch = line[i]!;
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) {
        close = i;
        break;
      }
    }
  }
  if (close < 0) return null;
  const paramsText = line.slice(open + 1, close);
  let rest = line.slice(close + 1).trim();
  let returnTypeText: string | null = null;
  if (rest.startsWith('->')) {
    rest = rest.slice(2).trim();
    const colon = findTopLevelColon(rest);
    if (colon < 0) return null;
    returnTypeText = rest.slice(0, colon).trim();
    rest = rest.slice(colon + 1).trim();
  } else {
    const colon = rest.indexOf(':');
    if (colon < 0) return null;
    rest = rest.slice(colon + 1).trim();
  }
  if (rest.length > 0) return null;
  return { name, paramsText, returnTypeText };
}

function convertPythonSource(result: CompactConvertResult, options: CompactConvertOptions): void {
  const rawLines = options.sourceText.replace(/^\uFEFF/, '').split(/\r?\n/);
  const specs: FnSpec[] = [];
  let i = 0;

  while (i < rawLines.length) {
    const line = rawLines[i]!;
    const cleaned = stripPythonComment(line);
    const trimmed = cleaned.trim();
    const indent = pythonIndent(line);

    if (!trimmed) {
      i++;
      continue;
    }
    if (indent > 0) {
      // Top-level loop should only see indent 0; stray indented lines are skipped.
      i++;
      continue;
    }

    // Module docstring
    if (/^(?:[rRuUbB]{0,2})("""|''')/.test(trimmed)) {
      const delim = /^(?:[rRuUbB]{0,2})("""|''')/.exec(trimmed)![1]!;
      const rest = trimmed.slice(trimmed.indexOf(delim) + 3);
      if (rest.includes(delim)) {
        i++;
      } else {
        i++;
        while (i < rawLines.length && !rawLines[i]!.includes(delim)) i++;
        if (i < rawLines.length) i++;
      }
      continue;
    }

    if (/^@/.test(trimmed)) {
      // Decorator: skip decorator line and reject the decorated function when we reach `def`.
      const startLine = i;
      while (i < rawLines.length && /^\s*@/.test(rawLines[i]!.trim())) i++;
      const defLine = rawLines[i];
      if (defLine && /^(?:async\s+)?def\s+/.test(defLine.trim())) {
        const dm = /^(?:async\s+)?def\s+([A-Za-z_]\w*)/.exec(defLine.trim());
        result.rejections.push(unsupported('decorator', 'decorated functions are not supported', dm?.[1]));
        i = skipPyDefBlock(rawLines, i);
      }
      void startLine;
      continue;
    }

    if (/^(?:from\s+\S+\s+import\b|import\s+\S+)/.test(trimmed)) {
      result.skipped.push(unsupported('import', 'import statements are not expressible in +FILE compact DSL'));
      // consume multi-line parenthesised import
      let depth = bracketDelta(cleaned);
      i++;
      while (i < rawLines.length && depth > 0) {
        depth += bracketDelta(stripPythonComment(rawLines[i]!));
        i++;
      }
      continue;
    }

    if (/^class\s+/.test(trimmed)) {
      result.skipped.push(unsupported('class', 'class definitions are not supported'));
      i = skipPyIndentedBlock(rawLines, i);
      continue;
    }

    if (/^(?:async\s+)?def\s+/.test(trimmed)) {
      const isAsync = /^async\s+def\s+/.test(trimmed);
      const collected = collectPyDefHeader(rawLines, i);
      if (!collected) {
        const nm = /def\s+([A-Za-z_]\w*)/.exec(trimmed)?.[1];
        result.rejections.push(issue('parse_error:python', `could not parse function header: ${trimmed.slice(0, 80)}`, nm));
        i = skipPyIndentedBlock(rawLines, i);
        continue;
      }
      const defBody = isAsync ? collected.headerLine.replace(/^async\s+/, '') : collected.headerLine;
      const header = parsePyDefHeader(defBody);
      if (!header) {
        const nm = /def\s+([A-Za-z_]\w*)/.exec(collected.headerLine)?.[1];
        result.rejections.push(issue('parse_error:python', `could not parse function header: ${collected.headerLine.slice(0, 80)}`, nm));
        i = skipPyIndentedBlock(rawLines, i);
        continue;
      }
      const startIdx = i;
      const endIdx = findPyBlockEnd(rawLines, collected.headerEndIdx);
      const blockRaw = [collected.headerLine, ...rawLines.slice(collected.headerEndIdx + 1, endIdx)];
      const sourceSnippet = rawLines.slice(startIdx, endIdx).join('\n');
      i = endIdx;

      if (isAsync) {
        result.rejections.push(unsupported('async_await', 'async functions are not supported', header.name));
        continue;
      }
      const res = convertPythonFunction(header, blockRaw, sourceSnippet, startIdx + 1);
      if (res.ok) specs.push(res.spec);
      else result.rejections.push(res.issue);
      continue;
    }

    // Other top-level statements: skip (and their indented suite if a header).
    if (parsePyHeader(trimmed)) {
      result.skipped.push(unsupported('module_statement', `top-level block is skipped: ${trimmed.slice(0, 40)}`));
      i = skipPyIndentedBlock(rawLines, i);
      continue;
    }
    result.skipped.push(unsupported('module_statement', `top-level statement is skipped: ${trimmed.slice(0, 40)}`));
    i++;
  }

  result.functions.push(...finalizeSpecs(specs, result));
}

function skipPyIndentedBlock(lines: string[], headerIdx: number): number {
  let i = headerIdx + 1;
  while (i < lines.length) {
    const raw = lines[i]!;
    if (!raw.trim()) {
      i++;
      continue;
    }
    if (pythonIndent(raw) <= 0) break;
    i++;
  }
  return i;
}

function findPyBlockEnd(lines: string[], defIdx: number): number {
  let i = defIdx + 1;
  while (i < lines.length) {
    const raw = lines[i]!;
    if (!raw.trim() || raw.trim().startsWith('#')) {
      i++;
      continue;
    }
    if (pythonIndent(raw) <= 0) break;
    i++;
  }
  return i;
}

function skipPyDefBlock(lines: string[], defIdx: number): number {
  return findPyBlockEnd(lines, defIdx);
}

function convertPythonFunction(
  header: PyDefHeader,
  blockRaw: string[],
  sourceSnippet: string,
  startLine: number,
): SpecResult {
  const fnName = header.name;

  // Parameters
  const params: CompactParam[] = [];
  const rawParams = splitTopLevelCommas(header.paramsText);
  for (const rawParam of rawParams) {
    const p = rawParam.trim();
    if (!p) continue;
    if (p === '/' || p === '*') {
      return { ok: false, issue: unsupported('variadic_parameter', `positional/keyword marker '${p}' is not supported`, fnName) };
    }
    if (p.startsWith('*')) {
      return { ok: false, issue: unsupported('variadic_parameter', `variadic parameter '${p}' is not supported`, fnName) };
    }
    if (findTopLevelChar(p, '=') >= 0) {
      return { ok: false, issue: unsupported('default_parameter', `default parameter '${p}' is not supported`, fnName) };
    }
    const colon = findTopLevelChar(p, ':');
    if (colon >= 0) {
      const pname = p.slice(0, colon).trim();
      const ptypeRaw = p.slice(colon + 1).trim();
      if (!/^[A-Za-z_]\w*$/.test(pname)) {
        return { ok: false, issue: unsupported('destructuring', `parameter '${pname}' is not a plain identifier`, fnName) };
      }
      const mapped = mapType(ptypeRaw, false);
      if (!mapped.ok) return { ok: false, issue: unsupported('complex_type', mapped.message, fnName) };
      params.push({ name: pname, type: mapped.type });
    } else {
      if (!/^[A-Za-z_]\w*$/.test(p)) {
        return { ok: false, issue: unsupported('destructuring', `parameter '${p}' is not a plain identifier`, fnName) };
      }
      params.push({ name: p, type: 'any' });
    }
  }

  let declaredReturn = '';
  if (header.returnTypeText !== null) {
    const mapped = mapType(header.returnTypeText, true);
    if (!mapped.ok) return { ok: false, issue: unsupported('complex_type', mapped.message, fnName) };
    declaredReturn = mapped.type;
  }

  // Header line is blockRaw[0]; body physical lines follow.
  let bodyPhysical = blockRaw.slice(1);
  // Trim trailing blank lines.
  while (bodyPhysical.length > 0 && !bodyPhysical[bodyPhysical.length - 1]!.trim()) bodyPhysical.pop();

  // Function docstring: first non-empty statement is a string literal.
  let docstring: string | undefined;
  let firstIdx = 0;
  while (firstIdx < bodyPhysical.length && !bodyPhysical[firstIdx]!.trim()) firstIdx++;
  if (firstIdx < bodyPhysical.length) {
    const firstLine = bodyPhysical[firstIdx]!.trim();
    const docMatch = /^[rRuUbB]{0,2}("""|'''|"|')([\s\S]*)/.exec(firstLine);
    if (docMatch) {
      const delim = docMatch[1]!;
      const rest = docMatch[2]!;
      if (delim.length === 3) {
        let docContent = '';
        if (rest.includes(delim)) {
          docContent = rest.slice(0, rest.indexOf(delim));
          bodyPhysical.splice(firstIdx, 1);
        } else {
          docContent = rest;
          let j = firstIdx + 1;
          while (j < bodyPhysical.length) {
            const l = bodyPhysical[j]!;
            if (l.includes(delim)) {
              docContent += '\n' + l.slice(0, l.indexOf(delim));
              break;
            }
            docContent += '\n' + l;
            j++;
          }
          bodyPhysical.splice(firstIdx, j - firstIdx + 1);
        }
        const cleaned = cleanPythonDocText(docContent);
        if (cleaned) docstring = cleaned;
      } else if (rest.endsWith(delim) && rest.length >= 2) {
        // Single-line single-quoted docstring; only treat as docstring when the line is
        // exactly a string literal (accounting for a trailing comma-free literal).
        const inner = rest.slice(0, rest.length - 1);
        if (!inner.includes(delim)) {
          const cleaned = cleanDocText(inner);
          if (cleaned) docstring = cleaned;
          bodyPhysical.splice(firstIdx, 1);
        }
      }
    }
  }

  // De-indent the body by the def indentation for logicalization.
  const logical = logicalizePythonLines(bodyPhysical);
  if ('error' in logical) {
    return { ok: false, issue: issue('parse_error:python', logical.error, fnName) };
  }
  if (logical.lines.length === 0) {
    return { ok: true, spec: { name: fnName, parameters: params, returnType: declaredReturn || 'void', bodyItems: [], ...(docstring ? { docstring, docKind: 'docstring' as const } : {}), sourceSnippet, startLine } };
  }

  // Re-base indentation so the first body line is indent 0.
  const minIndent = Math.min(...logical.lines.filter(l => l.text.trim()).map(l => l.indent));
  const rebased: PyLine[] = logical.lines.map(l => ({ indent: l.indent - minIndent, text: l.text }));
  const state: PyParseState = { lines: rebased, fnName };
  const parsed = parsePyBlock(state, 0, 0);
  if ('error' in parsed) {
    return { ok: false, issue: issue('parse_error:python', parsed.error, fnName) };
  }
  if (parsed.next < rebased.length) {
    return { ok: false, issue: issue('parse_error:python', 'could not parse all statements in function body', fnName) };
  }

  const declared = new Set(params.map(p => p.name));
  const items: CompactBodyItem[] = [];
  const err = convertPyNodesToItems(parsed.nodes, { fnName, declared, items }, true);
  if (err) return { ok: false, issue: err };

  return {
    ok: true,
    spec: {
      name: fnName,
      parameters: params,
      returnType: declaredReturn,
      bodyItems: items,
      ...(docstring ? { docstring, docKind: 'docstring' as const } : {}),
      sourceSnippet,
      startLine,
    },
  };
}

interface PyBodyContext {
  fnName: string;
  declared: Set<string>;
  items: CompactBodyItem[];
}

function convertPyNodesToItems(nodes: PyNode[], ctx: PyBodyContext, topLevel: boolean): CompactIssue | null {
  const fnName = ctx.fnName;
  for (let idx = 0; idx < nodes.length; idx++) {
    const node = nodes[idx]!;
    const isLast = idx === nodes.length - 1;

    if (node.kind === 'block') {
      const classified = pyBlockUnsupported(node.keyword);
      return unsupported(classified.construct, classified.message, fnName);
    }

    if (node.kind === 'for') {
      if (!topLevel) {
        return unsupported('nested_control_flow', 'nested for loop is not supported', fnName);
      }
      const loop = pyForToCompact(node, ctx);
      if ('issue' in loop) return loop.issue;
      ctx.items.push(loop.item);
      continue;
    }

    if (node.kind === 'if') {
      if (!topLevel) {
        return unsupported('nested_control_flow', 'nested if is not supported', fnName);
      }
      if (node.elifs.length > 0) {
        return unsupported('else_if_chain', 'elif chains are not supported; use sequential early-return if statements', fnName);
      }
      if (topLevel) {
        const cond = checkPyExpr(node.cond, fnName);
        if (!cond.ok) return cond.issue;
        const thenFlat = pyBlockToFlatStatement(node.then, ctx, 'if');
        if ('issue' in thenFlat) return thenFlat.issue;
        let elseFlat: string | undefined;
        if (node.elseBody) {
          const eb = pyBlockToFlatStatement(node.elseBody, ctx, 'else');
          if ('issue' in eb) return eb.issue;
          elseFlat = eb.value;
        }
        ctx.items.push({
          kind: 'if',
          condition: cond.text,
          body: thenFlat.value,
          ...(elseFlat !== undefined ? { elseBody: elseFlat } : {}),
        });
        continue;
      }
      return unsupported('nested_control_flow', 'nested if is not supported', fnName);
    }

    // simple statement
    const err = convertPySimpleTop(node.text, ctx, isLast);
    if (err) return err;
  }
  return null;
}

function pyBlockUnsupported(keyword: string): { construct: string; message: string } {
  switch (keyword) {
    case 'while': return { construct: 'while', message: 'while loops are not supported; use a bounded for loop' };
    case 'try':
    case 'except':
    case 'finally':
      return { construct: 'try_catch', message: 'try/except/finally is not supported' };
    case 'with': return { construct: 'with', message: 'with blocks are not supported' };
    case 'class': return { construct: 'class', message: 'class definitions are not supported' };
    case 'def': return { construct: 'closure', message: 'nested function definitions are not supported' };
    case 'match':
    case 'case':
      return { construct: 'match', message: 'match/case is not supported' };
    case 'elif':
    case 'else':
      return { construct: 'else_if_chain', message: 'loose else/elif is not supported' };
    case 'async': return { construct: 'async_await', message: 'async constructs are not supported' };
    default: return { construct: keyword || 'unknown_block', message: `block '${keyword}' is not supported` };
  }
}

function checkPyExpr(rawText: string, fnName: string): { ok: true; text: string } | { ok: false; issue: CompactIssue } {
  const text = toSingleLine(rawText);
  if (!text) return { ok: false, issue: unsupported('empty_expression', 'empty expression is not supported', fnName) };
  const masked = maskStringLiterals(text);
  if (/\blambda\b/.test(masked)) return { ok: false, issue: unsupported('closure', 'lambda expressions are not supported', fnName) };
  if (/\bawait\b/.test(masked) || /\byield\b/.test(masked)) {
    return { ok: false, issue: unsupported('async_await', 'await/yield is not supported', fnName) };
  }
  if (text.includes('\n')) return { ok: false, issue: unsupported('multiline_expression', 'multi-line expressions are not supported', fnName) };
  return { ok: true, text };
}

function pyBlockToFlatStatement(
  block: PyNode[],
  ctx: PyBodyContext,
  branch: string,
): { value: string } | { issue: CompactIssue } {
  const fnName = ctx.fnName;
  if (block.length === 0) {
    return { issue: unsupported('empty_branch', `${branch} branch is empty`, fnName) };
  }
  if (block.length > 1) {
    if (block.some(n => n.kind !== 'simple')) {
      return { issue: unsupported('nested_control_flow', `${branch} branch contains nested control flow alongside other statements`, fnName) };
    }
    return { issue: unsupported('multi_statement_branch', `${branch} branch has ${block.length} statements; compact if slots hold one statement`, fnName) };
  }
  const node = block[0]!;
  return pyNodeToFlatString(node, ctx, branch);
}

function pyNodeToFlatString(
  node: PyNode,
  ctx: PyBodyContext,
  where: string,
): { value: string } | { issue: CompactIssue } {
  const fnName = ctx.fnName;
  if (node.kind === 'if' || node.kind === 'for') {
    return { issue: unsupported('nested_control_flow', `nested ${node.kind} inside ${where} is not supported`, fnName) };
  }
  if (node.kind === 'block') {
    return { issue: unsupported('nested_control_flow', `nested ${node.keyword} inside ${where} is not supported`, fnName) };
  }
  const text = node.text.trim();
  if (/^pass\b/.test(text)) {
    return { issue: unsupported('empty_branch', `${where} branch contains only pass`, fnName) };
  }
  const keyword = /^([A-Za-z_]+)/.exec(text)?.[1] ?? '';
  const simpleUnsupported = classifyPySimpleUnsupported(text, keyword);
  if (simpleUnsupported) return { issue: unsupported(simpleUnsupported.construct, simpleUnsupported.message, fnName) };

  if (/^return\b/.test(text)) {
    const exprRaw = text.slice(6).trim();
    if (!exprRaw) return { value: 'return' };
    const expr = checkPyExpr(exprRaw, fnName);
    if (!expr.ok) return { issue: expr.issue };
    return { value: `return ${expr.text}` };
  }
  const normalized = toSingleLine(text);
  if (!normalized) return { issue: unsupported('empty_expression', 'empty statement', fnName) };
  return { value: normalized };
}

function classifyPySimpleUnsupported(text: string, keyword: string): { construct: string; message: string } | null {
  if (keyword === 'import' || keyword === 'from') return { construct: 'import', message: 'import statements are not supported inside functions' };
  if (keyword === 'raise') return { construct: 'throw', message: 'raise statements are not supported' };
  if (keyword === 'break' || keyword === 'continue') return { construct: 'break_continue', message: 'break/continue are not supported' };
  if (keyword === 'del') return { construct: 'delete', message: 'del statements are not supported' };
  if (keyword === 'assert') return { construct: 'assert', message: 'assert statements are not supported' };
  if (keyword === 'global' || keyword === 'nonlocal') return { construct: 'nonlocal', message: 'global/nonlocal are not supported' };
  if (keyword === 'yield') return { construct: 'async_await', message: 'yield is not supported' };
  if (keyword === 'await') return { construct: 'async_await', message: 'await is not supported' };
  if (keyword === 'async') return { construct: 'async_await', message: 'async constructs are not supported' };
  if (keyword === 'while') return { construct: 'while', message: 'while loops are not supported' };
  if (keyword === 'with') return { construct: 'with', message: 'with blocks are not supported' };
  if (keyword === 'try') return { construct: 'try_catch', message: 'try blocks are not supported' };
  const masked = maskStringLiterals(text);
  if (/\blambda\b/.test(masked)) return { construct: 'closure', message: 'lambda expressions are not supported' };
  if (/\bawait\b/.test(masked) || /\byield\b/.test(masked)) return { construct: 'async_await', message: 'await/yield is not supported' };
  if (/:=\s*[^=]/.test(masked)) return { construct: 'walrus', message: 'walrus assignments are not supported' };
  return null;
}

function convertPySimpleTop(text: string, ctx: PyBodyContext, isLast: boolean): CompactIssue | null {
  const fnName = ctx.fnName;
  const trimmed = text.trim();
  if (/^pass\b/.test(trimmed)) return null;
  const keyword = /^([A-Za-z_]+)/.exec(trimmed)?.[1] ?? '';
  const simpleUnsupported = classifyPySimpleUnsupported(trimmed, keyword);
  if (simpleUnsupported) return unsupported(simpleUnsupported.construct, simpleUnsupported.message, fnName);

  if (/^return\b/.test(trimmed)) {
    if (!isLast) return unsupported('early_return', 'a top-level return before the last statement is dead code and not supported', fnName);
    const exprRaw = trimmed.slice(6).trim();
    if (!exprRaw) return null;
    const expr = checkPyExpr(exprRaw, fnName);
    if (!expr.ok) return expr.issue;
    ctx.items.push({ kind: 'return', expression: expr.text });
    return null;
  }

  // Augmented assignment: x += y
  const aug = findPyAugAssign(trimmed);
  if (aug) {
    const left = toSingleLine(aug.left);
    const right = checkPyExpr(aug.right, fnName);
    if (!right.ok) return right.issue;
    ctx.items.push({ kind: 'statement', value: `${left} ${aug.op} ${right.text}` });
    return null;
  }

  // Simple assignment
  const eq = findPySimpleAssign(trimmed);
  if (eq >= 0) {
    const left = trimmed.slice(0, eq).trim();
    const rightRaw = trimmed.slice(eq + 1).trim();
    if (!rightRaw) return issue('parse_error:python', 'assignment without a right-hand side', fnName);
    // chained assignment a = b = 1
    if (findPySimpleAssign(rightRaw) >= 0) {
      return unsupported('chained_assignment', 'chained assignments are not supported', fnName);
    }
    const right = checkPyExpr(rightRaw, fnName);
    if (!right.ok) return right.issue;

    // Annotated assignment at function level: x: int = 5
    const annot = /^([A-Za-z_]\w*)\s*:\s*(.+)$/.exec(left);
    let lhsName: string | null = null;
    if (annot) {
      const mapped = mapType(annot[2]!, false);
      if (!mapped.ok) return unsupported('complex_type', mapped.message, fnName);
      lhsName = annot[1]!;
    } else if (/^[A-Za-z_]\w*$/.test(left)) {
      lhsName = left;
    }

    if (lhsName) {
      if (ctx.declared.has(lhsName)) {
        ctx.items.push({ kind: 'statement', value: `${lhsName} = ${right.text}` });
      } else {
        ctx.declared.add(lhsName);
        ctx.items.push({ kind: 'variable', name: lhsName, value: right.text });
      }
      return null;
    }

    // Destructuring target
    if (splitTopLevelCommas(left).length > 1 || left.startsWith('(') || left.startsWith('[') || left.startsWith('{')) {
      return unsupported('destructuring', `destructuring assignment '${left}' is not supported`, fnName);
    }

    // Member / subscript assignment is a plain statement.
    const leftNorm = toSingleLine(left);
    if (!leftNorm) return unsupported('destructuring', 'unsupported assignment target', fnName);
    ctx.items.push({ kind: 'statement', value: `${leftNorm} = ${right.text}` });
    return null;
  }

  // Expression statement (call, etc.)
  const expr = checkPyExpr(trimmed, fnName);
  if (!expr.ok) return expr.issue;
  ctx.items.push({ kind: 'statement', value: expr.text });
  return null;
}

function findPyAugAssign(text: string): { left: string; op: string; right: string } | null {
  const ops = ['//=', '**=', '>>=', '<<=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '@='];
  const masked = maskStringLiterals(text);
  // Only look at depth 0 operators: run a small scanner.
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < masked.length; i++) {
    const ch = masked[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (depth === 0) {
      for (const op of ops) {
        if (masked.startsWith(op, i)) {
          return { left: text.slice(0, i).trim(), op, right: text.slice(i + op.length).trim() };
        }
      }
    }
  }
  return null;
}

function findPySimpleAssign(text: string): number {
  const masked = maskStringLiterals(text);
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < masked.length; i++) {
    const ch = masked[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (depth === 0 && ch === '=') {
      const prev = masked[i - 1] ?? '';
      const next = masked[i + 1] ?? '';
      if (next === '=' || prev === '=' || prev === '!' || prev === '<' || prev === '>' || prev === ':'
        || prev === '+' || prev === '-' || prev === '*' || prev === '/' || prev === '%' || prev === '&'
        || prev === '|' || prev === '^' || prev === '@') {
        if (next === '=') i++; // skip ==
        continue;
      }
      return i;
    }
  }
  return -1;
}

function pyForToCompact(
  node: Extract<PyNode, { kind: 'for' }>,
  ctx: PyBodyContext,
): { item: CompactBodyItem } | { issue: CompactIssue } {
  const fnName = ctx.fnName;
  if (!/^[A-Za-z_]\w*$/.test(node.target)) {
    return { issue: unsupported('destructuring', `loop target '${node.target}' is not a plain identifier`, fnName) };
  }
  const iter = node.iterText.trim();
  const rangeMatch = /^range\s*\(([\s\S]*)\)$/.exec(iter);
  if (!rangeMatch) {
    return { issue: unsupported('for_iter', `for loop over '${iter.slice(0, 40)}' is not supported; only range() loops map to the A2 opcode`, fnName) };
  }
  const argParts = splitTopLevelCommas(rangeMatch[1]!).map(a => a.trim());
  if (argParts.length === 0 || argParts.length > 3 || argParts.some(a => !a)) {
    return { issue: unsupported('for_iter', 'range() must take 1 to 3 arguments', fnName) };
  }
  const startRaw = argParts.length === 1 ? '0' : argParts[0]!;
  const stopRaw = argParts.length === 1 ? argParts[0]! : argParts[1]!;
  const stepRaw = argParts.length === 3 ? argParts[2]! : '1';

  const start = checkPyExpr(startRaw, fnName);
  if (!start.ok) return { issue: start.issue };
  const stop = checkPyExpr(stopRaw, fnName);
  if (!stop.ok) return { issue: stop.issue };
  const stepCheck = checkPyExpr(stepRaw, fnName);
  if (!stepCheck.ok) return { issue: stepCheck.issue };

  const stepLiteral = /^[+-]?\d+$/.test(stepCheck.text) ? Number(stepCheck.text) : null;
  if (stepLiteral === null || stepLiteral === 0) {
    return { issue: unsupported('range_step', 'range() step must be a non-zero integer literal', fnName) };
  }
  const descending = stepLiteral < 0;
  const target = node.target;
  const init = `${target} = ${start.text}`;
  const condition = `${target} ${descending ? '>' : '<'} ${stop.text}`;
  const update = `${target} += ${stepLiteral === 1 ? '1' : stepCheck.text.startsWith('+') ? stepCheck.text.slice(1) : stepCheck.text}`;

  if (node.body.length === 0) {
    return { issue: unsupported('empty_loop', 'empty loop body is not supported', fnName) };
  }
  const body: string[] = [];
  for (const stmt of node.body) {
    const flat = pyNodeToFlatString(stmt, ctx, 'loop');
    if ('issue' in flat) return { issue: flat.issue };
    body.push(flat.value);
  }
  return { item: { kind: 'for', init, condition, update, body } };
}

// ── emit compact DSL + contract validation ────────────────────────────────

export function emitCompactFunction(fn: {
  name: string;
  parameters: CompactParam[];
  returnType: string;
  bodyItems: CompactBodyItem[];
}, alias: string): string {
  const lines: string[] = [];
  lines.push(`${alias}=${fn.name}`);
  lines.push(`${alias}1`);
  for (const p of fn.parameters) {
    lines.push(`${alias}1.2=${p.name}:${p.type}`);
  }
  if (fn.returnType) {
    lines.push(`${alias}1.5=${fn.returnType}`);
  }
  let varIdx = 1;
  let ifIdx = 1;
  let forIdx = 1;
  for (const item of fn.bodyItems) {
    switch (item.kind) {
      case 'variable':
        lines.push(`${alias}4#${varIdx}.1=${item.name}`);
        lines.push(`${alias}4#${varIdx}.2=${item.value}`);
        varIdx++;
        break;
      case 'if':
        lines.push(`${alias}3#${ifIdx}.1=${item.condition}`);
        lines.push(`${alias}3#${ifIdx}.2=${item.body}`);
        if (item.elseBody !== undefined) lines.push(`${alias}3#${ifIdx}.3=${item.elseBody}`);
        ifIdx++;
        break;
      case 'for':
        lines.push(`${alias}2#${forIdx}.1=${item.init}`);
        lines.push(`${alias}2#${forIdx}.2=${item.condition}`);
        lines.push(`${alias}2#${forIdx}.3=${item.update}`);
        item.body.forEach((stmt, idx) => {
          lines.push(`${alias}2#${forIdx}.${4 + idx}=${stmt}`);
        });
        forIdx++;
        break;
      case 'return':
        lines.push(`${alias}5.1=${item.expression}`);
        break;
      case 'statement':
        lines.push(`${alias}1.6=${item.value}`);
        break;
    }
  }
  return lines.join('\n');
}

export interface ContractViolation {
  code: string;
  message: string;
  line: string;
}

const NESTED_CONTROL_RE = /^(?:if|elif|else|for|while|switch|try|catch|finally|do|with|match)\b/;
const RAW_SOURCE_LINE_RE = /^(?:def|class|import|from)\s+\w+|^(?:export\s+)?(?:function|class|interface|const|let|var|enum|type)\b/;

/**
 * Validate a compact-DSL string against the strict converter contract.
 * Returns an empty array when the DSL is clean.
 */
export function validateCompactContract(dsl: string): ContractViolation[] {
  const violations: ContractViolation[] = [];
  const lines = dsl.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const seenSlots = new Set<string>();
  let sawMarkdown = false;

  for (const line of lines) {
    if (/^```/.test(line)) {
      sawMarkdown = true;
      violations.push({ code: 'CONTRACT_VIOLATION:markdown', message: 'markdown code fences are forbidden in compact DSL', line });
      continue;
    }
    if (/^\+EXECUTE\b/.test(line)) {
      violations.push({ code: 'CONTRACT_VIOLATION:execute', message: '+EXECUTE is forbidden', line });
      continue;
    }
    if (/\bcontent\s*=/.test(line)) {
      violations.push({ code: 'CONTRACT_VIOLATION:content_field', message: 'content= is forbidden in compact DSL', line });
      continue;
    }
    if (RAW_SOURCE_LINE_RE.test(line)) {
      violations.push({ code: 'CONTRACT_VIOLATION:raw_source', message: 'raw source line found in compact DSL', line });
      continue;
    }

    const slotKey = /^([A-Z][A-Z0-9]*)(\d)(?:#(\d+))?\.(\d+)=/.exec(line);
    if (slotKey) {
      const key = slotKey[0].slice(0, -1);
      const family = slotKey[2]!;
      const field = slotKey[4]!;
      const repeatable = family === '1' && (field === '2' || field === '6');
      if (!repeatable) {
        if (seenSlots.has(key) || (family === '1' && field === '5' && seenSlots.has(`${slotKey[1]}1.5`))) {
          violations.push({ code: 'DUPLICATE_COMPACT_SLOT', message: `slot ${key} is written more than once`, line });
        }
        seenSlots.add(key);
      }
      if (family === '1' && field === '2' && repeatable) {
        seenSlots.add(`${slotKey[1]}1.2`);
      }
    }

    // A5.1 must not repeat the return keyword
    const retMatch = /^([A-Z][A-Z0-9]*)5\.1=(.*)$/.exec(line);
    if (retMatch) {
      const value = retMatch[2]!.trim();
      if (/^return\b/.test(value)) {
        violations.push({ code: 'CONTRACT_VIOLATION:return_in_return_slot', message: 'A5.1 takes a bare expression, not "return ..."', line });
      }
      if (!value) {
        violations.push({ code: 'CONTRACT_VIOLATION:empty_return_slot', message: 'A5.1 requires an expression', line });
      }
    }

    // A4#n.1 must be a bare name, no type suffix
    const varNameMatch = /^([A-Z][A-Z0-9]*)4#(\d+)\.1=(.*)$/.exec(line);
    if (varNameMatch) {
      const value = varNameMatch[3]!.trim();
      if (value.includes(':')) {
        violations.push({ code: 'CONTRACT_VIOLATION:type_leak_in_variable_slot', message: 'A4#n.1 must be a bare identifier without a type suffix', line });
      }
    }

    // A2 loop condition / update slots must not be declarations
    const loopMatch = /^([A-Z][A-Z0-9]*)2#(\d+)\.(\d+)=(.*)$/.exec(line);
    if (loopMatch) {
      const field = loopMatch[3]!;
      const value = loopMatch[4]!.trim();
      if ((field === '2' || field === '3') && hasDeclarationText(value)) {
        violations.push({
          code: 'CONTRACT_VIOLATION:declaration_in_loop_slot',
          message: `loop ${field === '2' ? 'condition' : 'update'} slot must not contain a declaration`,
          line,
        });
      }
      if (Number(field) >= 4 && NESTED_CONTROL_RE.test(value)) {
        violations.push({ code: 'CONTRACT_VIOLATION:nested_control_flow_in_slot', message: 'loop body slot must hold a flat statement', line });
      }
    }

    // A3 branch slots / A1.6 statement slot must not hold nested control flow or raw declarations
    const ifMatch = /^([A-Z][A-Z0-9]*)3#(\d+)\.(\d+)=(.*)$/.exec(line);
    if (ifMatch) {
      const field = ifMatch[3]!;
      const value = ifMatch[4]!.trim();
      if ((field === '2' || field === '3') && NESTED_CONTROL_RE.test(value)) {
        violations.push({ code: 'CONTRACT_VIOLATION:nested_control_flow_in_slot', message: 'if branch slot must hold a flat statement', line });
      }
      if ((field === '2' || field === '3') && hasDeclarationText(value)) {
        violations.push({ code: 'CONTRACT_VIOLATION:declaration_in_branch_slot', message: 'if branch slot must not declare a variable', line });
      }
    }
    const stmtMatch = /^([A-Z][A-Z0-9]*)1\.6=(.*)$/.exec(line);
    if (stmtMatch) {
      const value = stmtMatch[2]!.trim();
      if (NESTED_CONTROL_RE.test(value)) {
        violations.push({ code: 'CONTRACT_VIOLATION:nested_control_flow_in_slot', message: 'A1.6 slot must hold a flat statement', line });
      }
      if (RAW_SOURCE_LINE_RE.test(value)) {
        violations.push({ code: 'CONTRACT_VIOLATION:raw_source', message: 'A1.6 slot must not hold raw declarations or imports', line });
      }
    }
  }

  if (sawMarkdown && violations.length === 0) {
    violations.push({ code: 'CONTRACT_VIOLATION:markdown', message: 'markdown code fences are forbidden in compact DSL', line: '' });
  }
  return violations;
}

function finalizeSpecs(specs: FnSpec[], result: CompactConvertResult): ConvertedFunction[] {
  const out: ConvertedFunction[] = [];
  let aliasCounter = 0;
  for (const spec of specs) {
    const alias = aliasForIndex(aliasCounter);
    const returnType = spec.returnType || (hasValueReturn(spec.bodyItems) ? 'any' : 'void');
    const full = { ...spec, returnType };
    const dsl = emitCompactFunction(full, alias);

    const violations = validateCompactContract(dsl);
    if (violations.length > 0) {
      const v = violations[0]!;
      result.rejections.push(issue(v.code, `${v.message}${v.line ? `: ${v.line}` : ''}`, spec.name));
      continue;
    }

    let ast;
    try {
      ast = parseCompactOpcodeDsl(dsl);
    } catch (err: any) {
      result.rejections.push(issue('COMPACT_PARSE_ERROR', `compact DSL failed to parse: ${err?.message ?? err}`, spec.name));
      continue;
    }
    const validation = validateProgram(ast);
    const ir = buildIr(ast);
    const errors = [...ast.diagnostics, ...validation, ...ir.diagnostics].filter(d => d.severity === 'error');
    if (errors.length > 0) {
      const e = errors[0]!;
      result.rejections.push(issue(`COMPACT_PARSE_ERROR:${e.code}`, e.message, spec.name));
      continue;
    }
    const node = ast.nodes[0];
    if (!node || node.type !== 'function' || node.name !== spec.name) {
      result.rejections.push(issue('COMPACT_PARSE_ERROR:ROUND_TRIP_MISMATCH', 'parsed compact function does not match the source function', spec.name));
      continue;
    }

    aliasCounter++;
    out.push({
      name: spec.name,
      alias,
      parameters: spec.parameters,
      returnType,
      bodyItems: spec.bodyItems,
      dsl,
      ...(spec.docstring ? { docstring: spec.docstring } : {}),
      ...(spec.docKind ? { docKind: spec.docKind } : {}),
      sourceSnippet: spec.sourceSnippet,
      startLine: spec.startLine,
    });
  }
  return out;
}

function aliasForIndex(index: number): string {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const base = letters[index % 26]!;
  const cycle = Math.floor(index / 26);
  return cycle === 0 ? base : `${base}${cycle}`;
}

// ── C# conversion ─────────────────────────────────────────────────────────

interface CsToken {
  kind: 'ident' | 'number' | 'string' | 'char' | 'punct';
  text: string;
  start: number;
  end: number;
}

const CS_MODIFIERS = new Set([
  'public', 'private', 'protected', 'internal', 'static', 'sealed', 'abstract', 'virtual', 'override',
  'async', 'extern', 'unsafe', 'new', 'partial', 'readonly', 'required', 'volatile', 'const',
]);

const CS_TYPE_KEYWORDS = new Set([
  'int', 'long', 'double', 'float', 'short', 'byte', 'sbyte', 'ushort', 'uint', 'ulong', 'decimal',
  'bool', 'string', 'char', 'object', 'dynamic', 'var', 'void',
]);

const CS_EXPR_KEYWORDS = new Set([
  'true', 'false', 'null', 'new', 'typeof', 'sizeof', 'default', 'nameof', 'is', 'as', 'in',
  'checked', 'unchecked', 'int', 'long', 'double', 'float', 'short', 'byte', 'sbyte', 'ushort',
  'uint', 'ulong', 'decimal', 'bool', 'string', 'char', 'object', 'dynamic', 'void',
]);

const CS_BUILTIN_NAMES = new Set([
  'Math', 'String', 'Int32', 'Int64', 'Double', 'Single', 'Boolean', 'Char', 'Convert', 'Array',
  'System', 'Decimal', 'Int16', 'UInt32', 'UInt64',
]);

const CS_LINQ_METHODS = new Set([
  'Where', 'Select', 'SelectMany', 'OrderBy', 'OrderByDescending', 'ThenBy', 'ThenByDescending',
  'GroupBy', 'Join', 'GroupJoin', 'Sum', 'Min', 'Max', 'Average', 'Count', 'Any', 'All', 'First',
  'FirstOrDefault', 'Single', 'SingleOrDefault', 'Last', 'LastOrDefault', 'Aggregate', 'Distinct',
  'DistinctBy', 'ToList', 'ToArray', 'ToDictionary', 'ToHashSet', 'AsEnumerable', 'Zip', 'Skip',
  'SkipWhile', 'Take', 'TakeWhile', 'Concat', 'Union', 'Intersect', 'Except', 'Reverse',
  'SequenceEqual', 'ElementAt', 'DefaultIfEmpty', 'OfType', 'Cast', 'Append', 'Prepend', 'Chunk',
]);

function csPlainIdent(text: string): string | null {
  const t = text.startsWith('@') ? text.slice(1) : text;
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(t) ? t : null;
}

function isCsIdentStart(ch: string | undefined): boolean {
  return !!ch && /[A-Za-z_]/.test(ch);
}

function isCsIdentPart(ch: string | undefined): boolean {
  return !!ch && /[A-Za-z0-9_]/.test(ch);
}

const CS_MULTI_PUNCT = [
  '>>>=', '<<=', '>>=', '??=', '=>', '==', '!=', '<=', '>=', '&&', '||', '++', '--', '+=', '-=',
  '*=', '/=', '%=', '&=', '|=', '^=', '<<', '>>', '??', '?.', '::', '->', '..',
];

function lexCSharp(source: string): { tokens: CsToken[] } | { error: string } {
  const tokens: CsToken[] = [];
  const n = source.length;
  let i = 0;
  let atLineStart = true;
  const push = (kind: CsToken['kind'], start: number, end: number) => {
    tokens.push({ kind, text: source.slice(start, end), start, end });
  };

  const readQuoted = (start: number, quotePos: number, quote: string, verbatim: boolean): number | null => {
    if (quote === '"' && source[quotePos] === '"' && source[quotePos + 1] === '"' && source[quotePos + 2] === '"') {
      const close = source.indexOf('"""', quotePos + 3);
      if (close < 0) return null;
      let end = close + 3;
      while (source[end] === '"') end++;
      return end;
    }
    let j = quotePos + 1;
    while (j < n) {
      const c = source[j]!;
      if (!verbatim && c === '\\') { j += 2; continue; }
      if (verbatim && c === '"' && source[j + 1] === '"') { j += 2; continue; }
      if (c === quote) return j + 1;
      if (!verbatim && (c === '\n' || c === '\r')) return null;
      j++;
    }
    return null;
  };

  while (i < n) {
    const ch = source[i]!;
    if (ch === '\n') { atLineStart = true; i++; continue; }
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\f' || ch === '\v') { i++; continue; }
    if (ch === '#' && atLineStart) {
      while (i < n && source[i] !== '\n') i++;
      continue;
    }
    atLineStart = false;

    if (ch === '/' && source[i + 1] === '/') {
      i += 2;
      while (i < n && source[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const close = source.indexOf('*/', i + 2);
      if (close < 0) return { error: 'unterminated block comment' };
      i = close + 2;
      continue;
    }

    // String literals with optional @ / $ prefixes.
    let strPrefix = 0;
    if (ch === '$' && source[i + 1] === '"') strPrefix = 1;
    else if (ch === '$' && source[i + 1] === '@' && source[i + 2] === '"') strPrefix = 2;
    else if (ch === '@' && source[i + 1] === '$' && source[i + 2] === '"') strPrefix = 2;
    else if (ch === '@' && source[i + 1] === '"') strPrefix = 1;
    if (strPrefix > 0 || ch === '"') {
      const prefix = strPrefix > 0 ? source.slice(i, i + strPrefix) : '';
      const verbatim = prefix.includes('@');
      const quotePos = i + strPrefix;
      const end = readQuoted(i, quotePos, '"', verbatim);
      if (end === null) return { error: 'unterminated string literal' };
      push('string', i, end);
      i = end;
      continue;
    }
    if (ch === "'") {
      const end = readQuoted(i, i, "'", false);
      if (end === null) return { error: 'unterminated char literal' };
      push('char', i, end);
      i = end;
      continue;
    }
    if (ch === '@' && isCsIdentStart(source[i + 1])) {
      let j = i + 1;
      while (j < n && isCsIdentPart(source[j])) j++;
      push('ident', i, j);
      i = j;
      continue;
    }
    if (isCsIdentStart(ch)) {
      let j = i + 1;
      while (j < n && isCsIdentPart(source[j])) j++;
      push('ident', i, j);
      i = j;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(source[i + 1] ?? ''))) {
      let j = i;
      while (j < n) {
        const c = source[j]!;
        if (/[A-Za-z0-9_.]/.test(c)) {
          j++;
          if ((c === 'e' || c === 'E') && (source[j] === '+' || source[j] === '-')) j++;
          continue;
        }
        break;
      }
      push('number', i, j);
      i = j;
      continue;
    }
    let punct = '';
    for (const op of CS_MULTI_PUNCT) {
      if (source.startsWith(op, i)) { punct = op; break; }
    }
    if (!punct) punct = ch;
    push('punct', i, i + punct.length);
    i += punct.length;
  }
  return { tokens };
}

function buildCsMatches(tokens: CsToken[]): { map: Map<number, number>; error?: string } {
  const map = new Map<number, number>();
  const stack: Array<{ ch: string; idx: number }> = [];
  const openers: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
  const closers: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!.text;
    if (openers[t]) stack.push({ ch: t, idx: i });
    else if (closers[t]) {
      const top = stack.pop();
      if (!top || top.ch !== closers[t]) return { map, error: `unbalanced '${t}'` };
      map.set(top.idx, i);
      map.set(i, top.idx);
    }
  }
  if (stack.length > 0) return { map, error: 'unbalanced brackets' };
  return { map };
}

/** Remove C# comments from a token-slice while keeping string/char literals intact. */
function stripCsComments(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += ' ';
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      out += ' ';
      i = close < 0 ? text.length : close + 2;
      continue;
    }
    if (ch === '@' && text[i + 1] === '"') {
      let j = i + 2;
      while (j < text.length) {
        if (text[j] === '"' && text[j + 1] === '"') { j += 2; continue; }
        if (text[j] === '"') { j++; break; }
        j++;
      }
      out += text.slice(i, j);
      i = j;
      continue;
    }
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === '\\') { j += 2; continue; }
        if (text[j] === ch) { j++; break; }
        j++;
      }
      out += text.slice(i, j);
      i = j;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function csRawText(tokens: CsToken[], source: string, start: number, end: number): string {
  if (end <= start) return '';
  const raw = source.slice(tokens[start]!.start, tokens[end - 1]!.end);
  return toSingleLine(stripCsComments(raw));
}

function mapCSharpType(raw: string, allowVoid: boolean): TypeMapResult {
  const t = raw.replace(/\s+/g, '');
  if (!t) return { ok: false, message: 'empty type' };
  if (t.includes('<') || t.includes('>')) return { ok: false, message: `generic type '${raw.trim()}' is not supported` };
  if (t === 'void') return allowVoid ? { ok: true, type: 'void' } : { ok: false, message: 'void is not a parameter type' };
  if (t === 'var') return { ok: false, message: 'var is only allowed for local variables' };
  if (['int', 'long', 'double', 'float', 'short', 'byte', 'sbyte', 'ushort', 'uint', 'ulong', 'decimal'].includes(t)) {
    return { ok: true, type: 'number' };
  }
  if (t === 'bool' || t === 'Boolean') return { ok: true, type: 'boolean' };
  if (t === 'string' || t === 'String') return { ok: true, type: 'string' };
  if (t === 'object' || t === 'dynamic') return { ok: true, type: 'any' };
  const arr = /^(.+)\[\]$/.exec(t);
  if (arr) {
    if (arr[1]!.endsWith(']')) return { ok: false, message: `multi-dimensional array type '${raw.trim()}' is not supported` };
    const inner = mapCSharpType(arr[1]!, false);
    if (!inner.ok || inner.type === 'void') return { ok: false, message: `unsupported array element type '${raw.trim()}'` };
    return { ok: true, type: `${inner.type}[]` };
  }
  return { ok: false, message: `type '${raw.trim()}' is outside the compact DSL type set (int, long, double, bool, string and arrays)` };
}

function cleanXmlDocText(raw: string): string | undefined {
  const decode = (s: string) => s
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  const strip = (s: string) => decode(s.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
  const parts: string[] = [];
  for (const tag of ['summary', 'remarks', 'description']) {
    const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'gi');
    for (const m of raw.matchAll(re)) {
      const t = strip(m[1] ?? '');
      if (t) parts.push(t);
    }
  }
  let text = parts.length > 0 ? parts.join(' ') : strip(raw);
  text = text.replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  return text.length > 600 ? `${text.slice(0, 597)}...` : text;
}

// ── C# expression / statement validation ─────────────────────────────────

interface CsFnCtx {
  fnName: string;
  declared: Set<string>;
  items: CompactBodyItem[];
}

function csTypeIssue(raw: string, allowVoid: boolean, fnName: string): { type: string } | { issue: CompactIssue } {
  if (/[<>]/.test(raw)) return { issue: unsupported('generics', `generic type '${raw.trim()}' is not supported`, fnName) };
  const mapped = mapCSharpType(raw, allowVoid);
  if (!mapped.ok) return { issue: unsupported('complex_type', mapped.message, fnName) };
  return { type: mapped.type };
}

function checkCsExpr(
  state: CsState,
  start: number,
  end: number,
  ctx: CsFnCtx,
): { ok: true; text: string } | { ok: false; issue: CompactIssue } {
  const { tokens, source } = state;
  const fnName = ctx.fnName;
  if (end <= start) return { ok: false, issue: unsupported('empty_expression', 'empty expression is not supported', fnName) };

  let sawFrom = false;
  let sawIn = false;
  let sawSelect = false;
  for (let i = start; i < end; i++) {
    const tx = tokens[i]!.text;
    // Classify lambdas before identifier resolution so closures always report
    // their own construct (and LINQ-without-lambda still reports linq below).
    if (tx === '=>') return { ok: false, issue: unsupported('closure', 'lambda expressions and arrow closures are not supported', fnName) };
    if (tx === 'from') sawFrom = true;
    else if (tx === 'in') sawIn = true;
    else if (tx === 'select' || tx === 'group') sawSelect = true;
  }

  for (let i = start; i < end; i++) {
    const tok = tokens[i]!;
    const prev = i > start ? tokens[i - 1]!.text : '';
    const next = i + 1 < end ? tokens[i + 1]!.text : '';
    const tx = tok.text;

    if (tx === '=>') return { ok: false, issue: unsupported('closure', 'lambda expressions and arrow closures are not supported', fnName) };
    if (tx === 'await' || tx === 'yield' || tx === 'async') {
      return { ok: false, issue: unsupported('async_await', `'${tx}' is not supported`, fnName) };
    }
    if (tx === 'this') return { ok: false, issue: unsupported('class_state', 'this-binding (instance/class state) is not supported', fnName) };
    if (tx === 'base') return { ok: false, issue: unsupported('inheritance', 'base access (inheritance) is not supported', fnName) };
    if (tx === 'ref' || tx === 'out') return { ok: false, issue: unsupported('ref_out', `'${tx}' parameters/arguments are not supported`, fnName) };
    if (tx === 'unsafe' || tx === 'stackalloc' || tx === '->') return { ok: false, issue: unsupported('unsafe', `'${tx}' is not supported`, fnName) };
    if (tx === 'switch') return { ok: false, issue: unsupported('switch', 'switch expressions are not supported', fnName) };
    if (tx === 'delegate') return { ok: false, issue: unsupported('closure', 'anonymous delegates are not supported', fnName) };
    if (tx === '=') return { ok: false, issue: unsupported('assignment_expression', 'assignment inside an expression is not supported', fnName) };

    if (sawFrom && sawIn && sawSelect && (tx === 'from' || tx === 'in' || tx === 'select' || tx === 'group')) {
      return { ok: false, issue: unsupported('linq', 'LINQ query expressions are not supported', fnName) };
    }
    if ((prev === '.' || prev === '?.') && CS_LINQ_METHODS.has(tx)) {
      return { ok: false, issue: unsupported('linq', `LINQ method '${tx}' is not supported`, fnName) };
    }

    if (tok.kind === 'ident') {
      const name = tok.text.startsWith('@') ? tok.text.slice(1) : tok.text;
      if (prev === '.' || prev === '?.') continue; // member name
      if (next === ':' && (prev === '(' || prev === ',')) continue; // named argument
      if (ctx.declared.has(name) || name === fnName) continue;
      if (CS_EXPR_KEYWORDS.has(tx) || CS_BUILTIN_NAMES.has(tx)) continue;
      return {
        ok: false,
        issue: unsupported('undeclared_reference', `identifier '${tx}' is not a parameter, local, or supported built-in (class fields/members are not supported)`, fnName),
      };
    }
  }

  const text = csRawText(tokens, source, start, end);
  if (!text) return { ok: false, issue: unsupported('empty_expression', 'empty expression is not supported', fnName) };
  return { ok: true, text };
}

function findCsTopLevelSemicolon(tokens: CsToken[], start: number, end: number): number {
  let depth = 0;
  for (let i = start; i < end; i++) {
    const tx = tokens[i]!.text;
    if (tx === '(' || tx === '[' || tx === '{') depth++;
    else if (tx === ')' || tx === ']' || tx === '}') {
      if (depth === 0) return -1;
      depth--;
    } else if (tx === ';' && depth === 0) {
      return i;
    }
  }
  return -1;
}

function skipCsToSemicolon(tokens: CsToken[], start: number, end: number): number {
  return findCsTopLevelSemicolon(tokens, start, end);
}

function findCsTopLevelAssignment(tokens: CsToken[], start: number, end: number): number {
  let depth = 0;
  for (let i = start; i < end; i++) {
    const tx = tokens[i]!.text;
    if (tx === '(' || tx === '[' || tx === '{') depth++;
    else if (tx === ')' || tx === ']' || tx === '}') {
      if (depth === 0) return -1;
      depth--;
    } else if (depth === 0) {
      if (tx === '=') return i;
      if (tx === ';') return -1;
    }
  }
  return -1;
}

function hasCsTopLevelComma(tokens: CsToken[], start: number, end: number): boolean {
  let depth = 0;
  let angle = 0;
  for (let i = start; i < end; i++) {
    const tx = tokens[i]!.text;
    if (tx === '(' || tx === '[' || tx === '{') depth++;
    else if (tx === ')' || tx === ']' || tx === '}') depth--;
    else if (depth === 0 && tx === '<') angle++;
    else if (depth === 0 && tx === '>') { if (angle > 0) angle--; }
    else if (depth === 0 && angle === 0 && tx === ',') return true;
  }
  return false;
}

interface CsDeclShape {
  name: string;
  nameIdx: number;
  typeText: string;
  hasInit: boolean;
  initStart: number;
  initEnd: number;
  multiple: boolean;
}

const CS_DECL_TYPE_RE = /^(?:const)?(?:[A-Za-z_@][A-Za-z0-9_@]*\.)*[A-Za-z_@][A-Za-z0-9_@]*(?:<.*>)?(?:\?)?(?:\[,*\])*$/;

function csDeclShape(tokens: CsToken[], start: number, end: number): CsDeclShape | null {
  if (end <= start) return null;
  let eq = -1;
  let depth = 0;
  for (let i = start; i < end; i++) {
    const tx = tokens[i]!.text;
    if (tx === '(' || tx === '[' || tx === '{') depth++;
    else if (tx === ')' || tx === ']' || tx === '}') { if (depth === 0) return null; depth--; }
    else if (depth === 0 && tx === '=') { eq = i; break; }
  }
  const lhsEnd = eq >= 0 ? eq : end;
  const lhs = tokens.slice(start, lhsEnd);
  if (lhs.length < 2) return null;
  const nameTok = lhs[lhs.length - 1]!;
  if (nameTok.kind !== 'ident') return null;
  const name = csPlainIdent(nameTok.text);
  if (!name) return null;
  // Reject names that are type keywords.
  if (CS_TYPE_KEYWORDS.has(nameTok.text)) return null;
  const typeText = lhs.slice(0, -1).map(t => t.text).join('');
  if (!typeText || !/^[A-Za-z_@]/.test(typeText)) return null;
  if (!CS_DECL_TYPE_RE.test(typeText)) return null;
  // A plus/minus/operator before the identifier means this is an expression.
  const first = lhs[0]!.text;
  if (first === '+' || first === '-' || first === '!' || first === '(') return null;
  const multiple = hasCsTopLevelComma(tokens, start, end);
  return {
    name,
    nameIdx: start + lhs.length - 1,
    typeText,
    hasInit: eq >= 0,
    initStart: eq >= 0 ? eq + 1 : -1,
    initEnd: end,
    multiple,
  };
}

function csIsDeclStart(tokens: CsToken[], start: number, end: number): boolean {
  return csDeclShape(tokens, start, end) !== null;
}

interface CsState {
  source: string;
  tokens: CsToken[];
  match: Map<number, number>;
  lines: string[];
  specs: FnSpec[];
  result: CompactConvertResult;
}

const CS_ASSIGNABLE_RE = /^[A-Za-z_@][A-Za-z0-9_@]*(?:\s*(?:\.|\?\.)\s*[A-Za-z_@][A-Za-z0-9_@]*|\s*\[[^\]]*\])*$/;
const CS_ASSIGN_OPS = new Set(['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=', '??=']);

function csTopLevelAssignOp(tokens: CsToken[], start: number, end: number): number {
  let depth = 0;
  for (let i = start; i < end; i++) {
    const tx = tokens[i]!.text;
    if (tx === '(' || tx === '[' || tx === '{') depth++;
    else if (tx === ')' || tx === ']' || tx === '}') {
      if (depth === 0) return -1;
      depth--;
    } else if (depth === 0 && CS_ASSIGN_OPS.has(tx)) {
      return i;
    }
  }
  return -1;
}

function convertCsExprStatement(
  state: CsState,
  start: number,
  end: number,
  ctx: CsFnCtx,
): { ok: true; text: string } | { ok: false; issue: CompactIssue } {
  const { tokens } = state;
  const fnName = ctx.fnName;
  if (end <= start) return { ok: false, issue: unsupported('empty_expression', 'empty statement', fnName) };

  const first = tokens[start]!.text;
  const last = tokens[end - 1]!.text;
  const incDec = (opText: string, operandStart: number, operandEnd: number) => {
    const operandText = csRawText(tokens, state.source, operandStart, operandEnd);
    if (!CS_ASSIGNABLE_RE.test(operandText)) return null;
    const operand = checkCsExpr(state, operandStart, operandEnd, ctx);
    if (!operand.ok) return operand;
    return { ok: true as const, text: `${operand.text} ${opText === '++' ? '+=' : '-='} 1` };
  };
  if ((first === '++' || first === '--') && end - start >= 2) {
    const res = incDec(first, start + 1, end);
    if (res) return res;
  }
  if ((last === '++' || last === '--') && end - start >= 2) {
    const res = incDec(last, start, end - 1);
    if (res) return res;
  }

  const opIdx = csTopLevelAssignOp(tokens, start, end);
  if (opIdx >= 0) {
    const op = tokens[opIdx]!.text;
    const lhsText = csRawText(tokens, state.source, start, opIdx);
    if (!CS_ASSIGNABLE_RE.test(lhsText)) {
      if (lhsText.startsWith('(') || tokens.slice(start, opIdx).some(t => t.text === ',')) {
        return { ok: false, issue: unsupported('destructuring', `destructuring assignment '${lhsText}' is not supported`, fnName) };
      }
      return { ok: false, issue: unsupported('assignment_target', `unsupported assignment target '${lhsText}'`, fnName) };
    }
    if (csTopLevelAssignOp(tokens, opIdx + 1, end) >= 0) {
      return { ok: false, issue: unsupported('chained_assignment', 'chained assignments are not supported', fnName) };
    }
    const lhs = checkCsExpr(state, start, opIdx, ctx);
    if (!lhs.ok) return lhs;
    const rhs = checkCsExpr(state, opIdx + 1, end, ctx);
    if (!rhs.ok) return rhs;
    return { ok: true, text: `${lhs.text} ${op} ${rhs.text}` };
  }

  return checkCsExpr(state, start, end, ctx);
}

function convertCsFlatStatement(
  state: CsState,
  start: number,
  end: number,
  ctx: CsFnCtx,
  where: 'branch' | 'loop',
): { ok: true; value: string } | { ok: false; issue: CompactIssue } {
  const { tokens } = state;
  const fnName = ctx.fnName;
  if (end <= start) return { ok: false, issue: unsupported('empty_branch', `${where} body is empty`, fnName) };
  const first = tokens[start]!.text;
  const nested = () => unsupported('nested_control_flow', `nested '${first}' inside a ${where} is not supported`, fnName);
  if (first === '{') return { ok: false, issue: nested() };
  if (first === 'if' || first === 'for' || first === 'foreach' || first === 'while' || first === 'do'
    || first === 'switch' || first === 'try' || first === 'lock' || first === 'using' || first === 'goto') {
    return { ok: false, issue: nested() };
  }
  if (first === 'break' || first === 'continue') {
    return { ok: false, issue: unsupported('break_continue', 'break/continue are not supported', fnName) };
  }
  if (first === 'throw') return { ok: false, issue: unsupported('throw', 'throw statements are not supported', fnName) };
  if (first === 'yield') return { ok: false, issue: unsupported('async_await', 'yield is not supported', fnName) };

  if (first === 'return') {
    if (end === start + 1) return { ok: true, value: 'return' };
    const expr = checkCsExpr(state, start + 1, end, ctx);
    if (!expr.ok) return { ok: false, issue: expr.issue };
    return { ok: true, value: `return ${expr.text}` };
  }
  if (csIsDeclStart(tokens, start, end)) {
    return {
      ok: false,
      issue: unsupported(where === 'loop' ? 'declaration_in_loop' : 'declaration_in_branch', 'variable declarations inside branches/loops are not supported', fnName),
    };
  }
  const exprStmt = convertCsExprStatement(state, start, end, ctx);
  if (!exprStmt.ok) return { ok: false, issue: exprStmt.issue };
  return { ok: true, value: exprStmt.text };
}

interface CsFlatPart { start: number; end: number; next: number; }

const CS_CONTROL_STMT_KEYWORDS = ['if', 'for', 'foreach', 'while', 'do', 'switch', 'try', 'lock', 'using'];

function splitCsFlatStatements(tokens: CsToken[], start: number, end: number): { parts: CsFlatPart[]; error?: string } {
  const parts: CsFlatPart[] = [];
  let i = start;
  while (i < end) {
    if (tokens[i]!.text === ';') { i++; continue; }
    const partStart = i;
    if (CS_CONTROL_STMT_KEYWORDS.includes(tokens[partStart]!.text)) {
      // Nested control flow cannot be a flat statement; hand it to the caller
      // as one part so the rejection is classified as nested_control_flow.
      parts.push({ start: partStart, end, next: end });
      break;
    }
    let depth = 0;
    let semi = -1;
    for (; i < end; i++) {
      const tx = tokens[i]!.text;
      if (tx === '(' || tx === '[' || tx === '{') depth++;
      else if (tx === ')' || tx === ']' || tx === '}') {
        if (depth === 0) return { parts, error: 'unbalanced statement block' };
        depth--;
      } else if (tx === ';' && depth === 0) {
        semi = i;
        break;
      }
    }
    if (semi < 0) {
      if (i < end || partStart < end) return { parts, error: `missing semicolon near '${tokens[partStart]!.text}'` };
      break;
    }
    parts.push({ start: partStart, end: semi, next: semi + 1 });
    i = semi + 1;
  }
  return { parts };
}

function readCsBranchFlat(
  state: CsState,
  start: number,
  blockEnd: number,
  ctx: CsFnCtx,
  where: 'then' | 'else',
): { ok: true; value: string; next: number } | { ok: false; issue: CompactIssue } {
  const { tokens, match } = state;
  const fnName = ctx.fnName;
  if (start >= blockEnd) return { ok: false, issue: unsupported('empty_branch', `${where} branch is empty`, fnName) };
  if (tokens[start]!.text === '{') {
    const close = match.get(start);
    if (close === undefined || close > blockEnd) {
      return { ok: false, issue: issue('parse_error:csharp', `${where} branch block is unbalanced`, fnName) };
    }
    if (close === start + 1) return { ok: false, issue: unsupported('empty_branch', `${where} branch is empty`, fnName) };
    const firstInner = tokens[start + 1]!.text;
    if (['if', 'for', 'foreach', 'while', 'do', 'switch', 'try', 'lock', 'using'].includes(firstInner)) {
      return { ok: false, issue: unsupported('nested_control_flow', `${where} branch contains nested control flow`, fnName) };
    }
    const split = splitCsFlatStatements(tokens, start + 1, close);
    if (split.error) return { ok: false, issue: issue('parse_error:csharp', split.error, fnName) };
    if (split.parts.length === 0) return { ok: false, issue: unsupported('empty_branch', `${where} branch is empty`, fnName) };
    if (split.parts.length > 1) {
      if (split.parts.some(p => CS_CONTROL_STMT_KEYWORDS.includes(tokens[p.start]!.text))) {
        return { ok: false, issue: unsupported('nested_control_flow', `${where} branch contains nested control flow`, fnName) };
      }
      return { ok: false, issue: unsupported('multi_statement_branch', `${where} branch has ${split.parts.length} statements; compact if slots hold one statement`, fnName) };
    }
    const part = split.parts[0]!;
    const flat = convertCsFlatStatement(state, part.start, part.end, ctx, 'branch');
    if (!flat.ok) return flat;
    return { ok: true, value: flat.value, next: close + 1 };
  }
  const first = tokens[start]!.text;
  if (['if', 'for', 'foreach', 'while', 'do', 'switch', 'try', 'lock', 'using'].includes(first)) {
    return { ok: false, issue: unsupported('nested_control_flow', `${where} branch contains nested control flow`, fnName) };
  }
  const semi = findCsTopLevelSemicolon(tokens, start, blockEnd);
  if (semi < 0) return { ok: false, issue: issue('parse_error:csharp', `${where} branch statement is missing ';'`, fnName) };
  const flat = convertCsFlatStatement(state, start, semi, ctx, 'branch');
  if (!flat.ok) return flat;
  return { ok: true, value: flat.value, next: semi + 1 };
}

function convertCsIf(
  state: CsState,
  start: number,
  blockEnd: number,
  ctx: CsFnCtx,
): { ok: true; next: number } | { ok: false; issue: CompactIssue } {
  const { tokens, match } = state;
  const fnName = ctx.fnName;
  if (tokens[start + 1]?.text !== '(') return { ok: false, issue: issue('parse_error:csharp', 'if requires a parenthesized condition', fnName) };
  const condClose = match.get(start + 1);
  if (condClose === undefined || condClose >= blockEnd) return { ok: false, issue: issue('parse_error:csharp', 'if condition is unbalanced', fnName) };
  const cond = checkCsExpr(state, start + 2, condClose, ctx);
  if (!cond.ok) return cond;
  const thenRes = readCsBranchFlat(state, condClose + 1, blockEnd, ctx, 'then');
  if (!thenRes.ok) return thenRes;
  let next = thenRes.next;
  let elseBody: string | undefined;
  if (next < blockEnd && tokens[next]!.text === 'else') {
    if (tokens[next + 1]?.text === 'if') {
      return { ok: false, issue: unsupported('else_if_chain', 'else-if chains are not supported; use sequential early-return if statements', fnName) };
    }
    const elseRes = readCsBranchFlat(state, next + 1, blockEnd, ctx, 'else');
    if (!elseRes.ok) return elseRes;
    elseBody = elseRes.value;
    next = elseRes.next;
  }
  ctx.items.push({
    kind: 'if',
    condition: cond.text,
    body: thenRes.value,
    ...(elseBody !== undefined ? { elseBody } : {}),
  });
  return { ok: true, next };
}

function convertCsFor(
  state: CsState,
  start: number,
  blockEnd: number,
  ctx: CsFnCtx,
): { ok: true; next: number } | { ok: false; issue: CompactIssue } {
  const { tokens, match, source } = state;
  const fnName = ctx.fnName;
  if (tokens[start + 1]?.text !== '(') return { ok: false, issue: issue('parse_error:csharp', 'for requires a parenthesized header', fnName) };
  const close = match.get(start + 1);
  if (close === undefined || close >= blockEnd) return { ok: false, issue: issue('parse_error:csharp', 'for header is unbalanced', fnName) };
  const headerStart = start + 2;
  const segs: Array<[number, number]> = [];
  let segStart = headerStart;
  for (let i = headerStart; i < close; i++) {
    if (tokens[i]!.text === ';') {
      segs.push([segStart, i]);
      segStart = i + 1;
    }
  }
  segs.push([segStart, close]);
  if (segs.length !== 3) return { ok: false, issue: unsupported('for_init', 'for header must have init; condition; update', fnName) };
  const [initS, initE] = segs[0]!;
  const [condS, condE] = segs[1]!;
  const [updS, updE] = segs[2]!;

  if (initE <= initS) return { ok: false, issue: unsupported('for_init', 'for loop requires an initializer', fnName) };
  const shape = csDeclShape(tokens, initS, initE);
  let init: string;
  let loopVar: string | null = null;
  let addedLoopVar = false;
  if (shape) {
    if (shape.multiple) return { ok: false, issue: unsupported('for_init', 'for initializer must declare exactly one variable', fnName) };
    if (!shape.hasInit) return { ok: false, issue: unsupported('for_init', 'loop variable has no initializer', fnName) };
    const rawType = shape.typeText.replace(/^const/, '');
    if (rawType !== 'var') {
      const mapped = csTypeIssue(rawType, false, fnName);
      if ('issue' in mapped) return { ok: false, issue: mapped.issue };
    }
    const initExpr = checkCsExpr(state, shape.initStart, shape.initEnd, ctx);
    if (!initExpr.ok) return { ok: false, issue: initExpr.issue };
    if (ctx.declared.has(shape.name)) return { ok: false, issue: unsupported('redeclaration', `variable '${shape.name}' is declared more than once`, fnName) };
    loopVar = shape.name;
    init = `${shape.name} = ${initExpr.text}`;
    ctx.declared.add(shape.name);
    addedLoopVar = true;
  } else {
    const opIdx = csTopLevelAssignOp(tokens, initS, initE);
    if (opIdx < 0 || tokens[opIdx]!.text !== '=') return { ok: false, issue: unsupported('for_init', 'for initializer must be a declaration or a simple assignment', fnName) };
    const lhsText = csRawText(tokens, source, initS, opIdx);
    const lhsName = csPlainIdent(lhsText);
    if (!lhsName) return { ok: false, issue: unsupported('for_init', 'for initializer target must be a plain identifier', fnName) };
    if (!ctx.declared.has(lhsName)) return { ok: false, issue: unsupported('undeclared_assignment', `assignment to undeclared identifier '${lhsName}'`, fnName) };
    const initExpr = checkCsExpr(state, opIdx + 1, initE, ctx);
    if (!initExpr.ok) return { ok: false, issue: initExpr.issue };
    init = `${lhsName} = ${initExpr.text}`;
  }

  const cleanup = () => { if (addedLoopVar && loopVar) ctx.declared.delete(loopVar); };
  if (condE <= condS) { cleanup(); return { ok: false, issue: unsupported('for_infinite', 'for loop without a condition is not supported', fnName) }; }
  const condExpr = checkCsExpr(state, condS, condE, ctx);
  if (!condExpr.ok) { cleanup(); return { ok: false, issue: condExpr.issue }; }
  if (hasDeclarationText(condExpr.text) || csDeclShape(tokens, condS, condE)) {
    cleanup();
    return { ok: false, issue: unsupported('for_init', 'loop condition must not contain a declaration', fnName) };
  }

  if (updE <= updS) { cleanup(); return { ok: false, issue: unsupported('for_update', 'for loop requires an update clause', fnName) }; }
  const updFirst = tokens[updS]!.text;
  const updLast = tokens[updE - 1]!.text;
  const updIsUpdate = csTopLevelAssignOp(tokens, updS, updE) >= 0 || updFirst === '++' || updFirst === '--' || updLast === '++' || updLast === '--';
  if (!updIsUpdate) { cleanup(); return { ok: false, issue: unsupported('for_update', 'loop update must be an increment, decrement, or assignment', fnName) }; }
  const update = convertCsExprStatement(state, updS, updE, ctx);
  if (!update.ok) { cleanup(); return { ok: false, issue: update.issue }; }

  const bodyStart = close + 1;
  if (bodyStart >= blockEnd) { cleanup(); return { ok: false, issue: issue('parse_error:csharp', 'for loop body is missing', fnName) }; }
  const body: string[] = [];
  let next: number;
  if (tokens[bodyStart]!.text === '{') {
    const bodyClose = match.get(bodyStart);
    if (bodyClose === undefined || bodyClose > blockEnd) { cleanup(); return { ok: false, issue: issue('parse_error:csharp', 'for body block is unbalanced', fnName) }; }
    const split = splitCsFlatStatements(tokens, bodyStart + 1, bodyClose);
    if (split.error) { cleanup(); return { ok: false, issue: issue('parse_error:csharp', split.error, fnName) }; }
    if (split.parts.length === 0) { cleanup(); return { ok: false, issue: unsupported('empty_loop', 'empty loop body is not supported', fnName) }; }
    for (const part of split.parts) {
      const flat = convertCsFlatStatement(state, part.start, part.end, ctx, 'loop');
      if (!flat.ok) { cleanup(); return { ok: false, issue: flat.issue }; }
      body.push(flat.value);
    }
    next = bodyClose + 1;
  } else {
    if (CS_CONTROL_STMT_KEYWORDS.includes(tokens[bodyStart]!.text)) {
      cleanup();
      return { ok: false, issue: unsupported('nested_control_flow', 'control flow nested inside a loop body is not supported', fnName) };
    }
    const semi = findCsTopLevelSemicolon(tokens, bodyStart, blockEnd);
    if (semi < 0) { cleanup(); return { ok: false, issue: issue('parse_error:csharp', 'for body statement is missing ";"', fnName) }; }
    const flat = convertCsFlatStatement(state, bodyStart, semi, ctx, 'loop');
    if (!flat.ok) { cleanup(); return { ok: false, issue: flat.issue }; }
    body.push(flat.value);
    next = semi + 1;
  }
  cleanup();
  ctx.items.push({ kind: 'for', init, condition: condExpr.text, update: update.text, body });
  return { ok: true, next };
}

function csLineIndexAt(source: string, offset: number): number {
  let line = 0;
  for (let i = 0; i < offset && i < source.length; i++) if (source[i] === '\n') line++;
  return line;
}

function convertCsBlock(
  state: CsState,
  openBrace: number,
  closeBrace: number,
  ctx: CsFnCtx,
): CompactIssue | null {
  const { tokens, match, source } = state;
  const fnName = ctx.fnName;
  let i = openBrace + 1;
  while (i < closeBrace) {
    const tx = tokens[i]!.text;
    if (tx === ';') { i++; continue; }
    if (['while', 'do'].includes(tx)) return unsupported('while', 'while/do-while loops are not supported; use a bounded for loop', fnName);
    if (tx === 'switch') return unsupported('switch', 'switch statements are not supported', fnName);
    if (tx === 'try') return unsupported('try_catch', 'try/catch is not supported', fnName);
    if (tx === 'throw') return unsupported('throw', 'throw statements are not supported', fnName);
    if (tx === 'foreach') return unsupported('foreach', 'foreach iteration is not supported', fnName);
    if (tx === 'lock') return unsupported('lock', 'lock statements are not supported', fnName);
    if (tx === 'using') return unsupported('using_statement', 'using statements are not supported', fnName);
    if (tx === 'fixed') return unsupported('unsafe', 'fixed statements are not supported', fnName);
    if (tx === 'checked' || tx === 'unchecked') return unsupported('nested_control_flow', `'${tx}' blocks are not supported`, fnName);
    if (tx === 'break' || tx === 'continue') return unsupported('break_continue', 'break/continue are not supported', fnName);
    if (tx === 'goto') return unsupported('goto', 'goto statements are not supported', fnName);
    if (tx === 'yield') return unsupported('async_await', 'yield is not supported', fnName);
    if (tx === '{') return unsupported('nested_control_flow', 'nested blocks are not supported', fnName);

    if (tx === 'if') {
      const res = convertCsIf(state, i, closeBrace, ctx);
      if (!res.ok) return res.issue;
      i = res.next;
      continue;
    }
    if (tx === 'for') {
      const res = convertCsFor(state, i, closeBrace, ctx);
      if (!res.ok) return res.issue;
      i = res.next;
      continue;
    }
    if (tx === 'return') {
      const semi = findCsTopLevelSemicolon(tokens, i, closeBrace);
      if (semi < 0) return issue('parse_error:csharp', 'return statement is missing ";"', fnName);
      if (semi !== closeBrace - 1) return unsupported('early_return', 'return is only allowed as the trailing function return or inside an if/for slot', fnName);
      if (semi > i + 1) {
        const expr = checkCsExpr(state, i + 1, semi, ctx);
        if (!expr.ok) return expr.issue;
        ctx.items.push({ kind: 'return', expression: expr.text });
      }
      i = semi + 1;
      continue;
    }

    // Local function declaration: identifier(...) { ... } or => inside a body.
    let localFnBrace = -1;
    {
      let depth = 0;
      for (let k = i; k < closeBrace; k++) {
        const t = tokens[k]!.text;
        if (t === '(' || t === '[') depth++;
        else if (t === ')' || t === ']') { if (depth > 0) depth--; }
        else if (t === '{' && depth === 0) { localFnBrace = k; break; }
        else if (t === ';' && depth === 0) break;
      }
    }
    if (localFnBrace > i + 1 && tokens[localFnBrace - 1]!.text === ')') {
      const openParen = match.get(localFnBrace - 1);
      if (openParen !== undefined && openParen > i) {
        const beforeName = tokens[openParen - 1];
        const hasTopEq = csTopLevelAssignOp(tokens, i, openParen) >= 0;
        if (beforeName?.kind === 'ident' && !hasTopEq) {
          return unsupported('closure', 'nested local functions are not supported', fnName);
        }
      }
    }

    const semi = findCsTopLevelSemicolon(tokens, i, closeBrace);
    if (semi < 0) {
      return issue('parse_error:csharp', `could not find ';' after '${tokens[i]!.text}'`, fnName);
    }

    const shape = csDeclShape(tokens, i, semi);
    if (shape) {
      if (shape.multiple) return unsupported('multiple_declarators', 'declaring multiple variables in one statement is not supported', fnName);
      const rawType = shape.typeText.replace(/^const/, '');
      if (rawType === 'var') {
        // inferred local type
      } else {
        const mapped = csTypeIssue(rawType, false, fnName);
        if ('issue' in mapped) return mapped.issue;
      }
      if (!shape.hasInit || shape.initStart >= shape.initEnd) {
        return unsupported('uninitialized_variable', `variable '${shape.name}' has no initializer`, fnName);
      }
      const init = checkCsExpr(state, shape.initStart, shape.initEnd, ctx);
      if (!init.ok) return init.issue;
      if (ctx.declared.has(shape.name)) {
        return unsupported('redeclaration', `variable '${shape.name}' is declared more than once`, fnName);
      }
      ctx.declared.add(shape.name);
      ctx.items.push({ kind: 'variable', name: shape.name, value: init.text });
      i = semi + 1;
      continue;
    }

    const stmt = convertCsExprStatement(state, i, semi, ctx);
    if (!stmt.ok) return stmt.issue;
    ctx.items.push({ kind: 'statement', value: stmt.text });
    i = semi + 1;
  }
  void source;
  return null;
}

function scanCsMemberBoundary(tokens: CsToken[], start: number, end: number): { idx: number; text: string } | null {
  for (let i = start; i < end; i++) {
    const tx = tokens[i]!.text;
    if (tx === '(' || tx === '{' || tx === '=' || tx === ';' || tx === '=>') return { idx: i, text: tx };
  }
  return null;
}

function csFindGenericOpen(tokens: CsToken[], closeIdx: number, lowerBound: number): number {
  let depth = 0;
  for (let k = closeIdx; k >= lowerBound; k--) {
    const tx = tokens[k]!.text;
    if (tx === '>' || tx === '>>') depth += tx === '>>' ? 2 : 1;
    else if (tx === '<' && depth > 0) {
      depth--;
      if (depth === 0) return k;
    }
  }
  return -1;
}

function parseCsMember(
  state: CsState,
  start: number,
  end: number,
  className: string | null,
): number {
  const { tokens, match, source, result } = state;
  const boundary = scanCsMemberBoundary(tokens, start, end);
  if (!boundary) return end;

  if (boundary.text !== '(') {
    // Property, field, event, indexer, etc.: class state is not a pure function.
    if (boundary.text === '{') {
      const close = match.get(boundary.idx);
      if (close === undefined) return end;
      let next = close + 1;
      if (next < end && tokens[next]!.text === '=') {
        const semi = findCsTopLevelSemicolon(tokens, next, end);
        next = semi < 0 ? end : semi + 1;
      }
      return next;
    }
    if (boundary.text === '=>' || boundary.text === '=' || boundary.text === ';') {
      const semi = findCsTopLevelSemicolon(tokens, boundary.idx, end);
      return semi < 0 ? end : semi + 1;
    }
    return boundary.idx + 1;
  }

  const openParen = boundary.idx;
  const closeParen = match.get(openParen);
  if (closeParen === undefined || closeParen >= end) {
    result.rejections.push(issue('parse_error:csharp', 'unbalanced method parameter list'));
    return openParen + 1;
  }

  // Find the body / semicolon after optional generic constraints.
  let scan = closeParen + 1;
  let bodyKind: 'block' | 'expr' | 'none' = 'none';
  let bodyOpen = -1;
  let bodyClose = -1;
  let exprStart = -1;
  let exprEnd = -1;
  let endTok = end;
  while (scan < end) {
    const t = tokens[scan]!.text;
    if (t === '(' || t === '[') {
      const m = match.get(scan);
      if (m === undefined) break;
      scan = m + 1;
      continue;
    }
    if (t === '{') {
      bodyKind = 'block';
      bodyOpen = scan;
      bodyClose = match.get(scan) ?? -1;
      if (bodyClose < 0) return end;
      endTok = bodyClose + 1;
      break;
    }
    if (t === '=>') {
      bodyKind = 'expr';
      const semi = findCsTopLevelSemicolon(tokens, scan + 1, end);
      exprStart = scan + 1;
      exprEnd = semi < 0 ? end : semi;
      endTok = semi < 0 ? end : semi + 1;
      break;
    }
    if (t === ';') {
      bodyKind = 'none';
      endTok = scan + 1;
      break;
    }
    scan++;
  }

  const reject = (iss: CompactIssue): number => {
    result.rejections.push(iss);
    return endTok;
  };

  // Method name (possibly generic: Name<T>(...)).
  let genericMethod = false;
  let nameIdx = openParen - 1;
  if (nameIdx >= start && (tokens[nameIdx]!.text === '>' || tokens[nameIdx]!.text === '>>')) {
    const openAngle = csFindGenericOpen(tokens, nameIdx, start);
    if (openAngle >= 0) {
      genericMethod = true;
      nameIdx = openAngle - 1;
    }
  }
  const nameTok = nameIdx >= start ? tokens[nameIdx] : undefined;
  if (!nameTok || nameTok.kind !== 'ident') {
    result.skipped.push(unsupported('operator_member', `non-function member near '${tokens[start]!.text}' is skipped`));
    return endTok;
  }
  const name = csPlainIdent(nameTok.text);
  if (!name) return endTok;

  const prefixEnd = nameIdx;
  const mods = new Set<string>();
  const typeToks: CsToken[] = [];
  for (let k = start; k < prefixEnd; k++) {
    const tx = tokens[k]!.text;
    if (CS_MODIFIERS.has(tx) && typeToks.length === 0) mods.add(tx);
    else typeToks.push(tokens[k]!);
  }
  if (typeToks.length === 0) {
    if (className && name === className) {
      result.skipped.push(unsupported('constructor', 'constructors are skipped (class state is not supported)'));
    }
    return endTok;
  }

  if (genericMethod) return reject(unsupported('generics', `generic method '${name}' is not supported`, name));
  if (mods.has('async')) return reject(unsupported('async_await', `async method '${name}' is not supported`, name));
  if (!mods.has('static')) {
    return reject(unsupported('instance_method', `instance method '${name}' depends on class state; only static pure methods are supported`, name));
  }
  if (mods.has('virtual') || mods.has('override') || mods.has('abstract') || mods.has('sealed') || mods.has('new')) {
    return reject(unsupported('inheritance', `virtual/override/abstract/new methods ('${name}') are not supported`, name));
  }
  if (mods.has('unsafe')) return reject(unsupported('unsafe', `unsafe method '${name}' is not supported`, name));
  if (mods.has('extern')) return reject(unsupported('extern', `extern method '${name}' is not supported`, name));
  if (mods.has('partial')) return reject(unsupported('partial_method', `partial method '${name}' is not supported`, name));
  if (typeToks.some(t => t.text === 'ref')) return reject(unsupported('ref_out', `ref-returning method '${name}' is not supported`, name));

  const returnRaw = typeToks.map(t => t.text).join('');
  const retMapped = csTypeIssue(returnRaw, true, name);
  if ('issue' in retMapped) return reject(retMapped.issue);
  const returnType = retMapped.type;

  // Parameters
  const params: CompactParam[] = [];
  const paramRanges: Array<[number, number]> = [];
  {
    const pStart = openParen + 1;
    let segStart = pStart;
    let depth = 0;
    for (let k = pStart; k < closeParen; k++) {
      const tx = tokens[k]!.text;
      if (tx === '(' || tx === '[' || tx === '{') depth++;
      else if (tx === ')' || tx === ']' || tx === '}') { if (depth > 0) depth--; }
      else if (tx === ',' && depth === 0) {
        paramRanges.push([segStart, k]);
        segStart = k + 1;
      }
    }
    paramRanges.push([segStart, closeParen]);
  }
  for (const [ps, pe] of paramRanges) {
    if (pe <= ps) {
      if (paramRanges.length === 1) continue; // zero parameters
      return reject(unsupported('complex_type', `empty parameter declaration in '${name}'`, name));
    }
    const firstTok = tokens[ps]!.text;
    if (firstTok === 'this') return reject(unsupported('extension_method', `extension method parameter 'this' is not supported ('${name}')`, name));
    if (firstTok === 'ref' || firstTok === 'out' || firstTok === 'in') {
      return reject(unsupported('ref_out', `'${firstTok}' parameter is not supported ('${name}')`, name));
    }
    if (firstTok === 'params') return reject(unsupported('params', `params parameter is not supported ('${name}')`, name));
    let eqIdx = -1;
    let pd = 0;
    for (let k = ps; k < pe; k++) {
      const tx = tokens[k]!.text;
      if (tx === '(' || tx === '[' || tx === '{') pd++;
      else if (tx === ')' || tx === ']' || tx === '}') pd--;
      else if (tx === '=' && pd === 0) { eqIdx = k; break; }
    }
    if (eqIdx >= 0) return reject(unsupported('default_parameter', `default parameter values are not supported ('${name}')`, name));
    const nameTokP = tokens[pe - 1]!;
    if (nameTokP.kind !== 'ident') {
      return reject(unsupported('destructuring', `parameter '${csRawText(tokens, source, ps, pe)}' is not a plain identifier`, name));
    }
    const pname = csPlainIdent(nameTokP.text);
    if (!pname || CS_TYPE_KEYWORDS.has(nameTokP.text)) {
      return reject(unsupported('destructuring', `parameter '${csRawText(tokens, source, ps, pe)}' is not a plain identifier`, name));
    }
    const ptypeRaw = tokens.slice(ps, pe - 1).map(t => t.text).join('');
    if (!ptypeRaw) return reject(unsupported('complex_type', `parameter '${pname}' has no type`, name));
    const pMapped = csTypeIssue(ptypeRaw, false, name);
    if ('issue' in pMapped) return reject(pMapped.issue);
    params.push({ name: pname, type: pMapped.type });
  }

  if (bodyKind === 'none') return reject(unsupported('no_body', `method '${name}' has no body`, name));

  const ctx: CsFnCtx = { fnName: name, declared: new Set(params.map(p => p.name)), items: [] };
  if (bodyKind === 'expr') {
    const expr = checkCsExpr(state, exprStart, exprEnd, ctx);
    if (!expr.ok) return reject(expr.issue);
    if (returnType === 'void') ctx.items.push({ kind: 'statement', value: expr.text });
    else ctx.items.push({ kind: 'return', expression: expr.text });
  } else {
    const err = convertCsBlock(state, bodyOpen, bodyClose, ctx);
    if (err) return reject(err);
  }

  const sourceSnippet = source.slice(tokens[start]!.start, tokens[endTok - 1]!.end);
  const startLineIdx = csLineIndexAt(source, tokens[start]!.start);
  let di = startLineIdx - 1;
  while (di >= 0 && state.lines[di]!.trim().startsWith('[')) di--;
  const docLines: string[] = [];
  while (di >= 0 && state.lines[di]!.trim().startsWith('///')) {
    docLines.unshift(state.lines[di]!.trim().replace(/^\/\/\/\s?/, ''));
    di--;
  }
  const docstring = docLines.length > 0 ? cleanXmlDocText(docLines.join('\n')) : undefined;

  state.specs.push({
    name,
    parameters: params,
    returnType,
    bodyItems: ctx.items,
    ...(docstring ? { docstring, docKind: 'xmldoc' as const } : {}),
    sourceSnippet,
    startLine: startLineIdx + 1,
  });
  return endTok;
}

function parseCsContainer(state: CsState, start: number, end: number, className: string | null): void {
  const { tokens, match, result } = state;
  let i = start;
  while (i < end) {
    const t = tokens[i]!;
    if (t.text === ';') { i++; continue; }
    if (t.text === '[') {
      const close = match.get(i);
      i = close === undefined || close >= end ? i + 1 : close + 1;
      continue;
    }

    if (className === null && ['using', 'namespace', 'extern', 'global'].includes(t.text)) {
      if (t.text === 'using' && tokens[i + 1]?.text === '(') {
        const semi = findCsTopLevelSemicolon(tokens, i, end);
        result.skipped.push(unsupported('module_statement', 'top-level using statements are skipped'));
        i = semi < 0 ? end : semi + 1;
        continue;
      }
      if (t.text === 'namespace') {
        let j = i + 1;
        while (j < end && tokens[j]!.text !== '{' && tokens[j]!.text !== ';') j++;
        if (j < end && tokens[j]!.text === '{') {
          const close = match.get(j);
          if (close !== undefined) {
            parseCsContainer(state, j + 1, close, null);
            i = close + 1;
            continue;
          }
        }
        const semi = findCsTopLevelSemicolon(tokens, i, end);
        i = semi < 0 ? end : semi + 1;
        continue;
      }
      const semi = findCsTopLevelSemicolon(tokens, i, end);
      if (semi >= 0) {
        const dir = csRawText(tokens, state.source, i, semi + 1);
        result.skipped.push(unsupported('using_directive', `C# ${t.text} directive is skipped: ${dir.slice(0, 80)}`));
        i = semi + 1;
        continue;
      }
      i++;
      continue;
    }

    const boundary = scanCsMemberBoundary(tokens, i, end);
    if (!boundary) break;
    const headerTokens = tokens.slice(i, boundary.idx).map(x => x.text);
    const typeKwPos = headerTokens.findIndex(x => x === 'class' || x === 'struct' || x === 'interface' || x === 'record' || x === 'enum' || x === 'delegate');
    if (typeKwPos >= 0) {
      const kw = headerTokens[typeKwPos]!;
      if (kw === 'delegate') {
        const semi = findCsTopLevelSemicolon(tokens, i, end);
        result.skipped.push(unsupported('delegate', 'delegate declarations are skipped'));
        i = semi < 0 ? end : semi + 1;
        continue;
      }
      const kwTokIdx = i + typeKwPos;
      const nameTok = tokens[kwTokIdx + 1];
      const cname = nameTok && nameTok.kind === 'ident' ? (csPlainIdent(nameTok.text) ?? '') : '';
      let j = kwTokIdx + 1;
      let pd = 0;
      let genericType = false;
      let hasBase = false;
      let bodyOpen = -1;
      let semiIdx = -1;
      while (j < end) {
        const tx = tokens[j]!.text;
        if (tx === '(' || tx === '[') pd++;
        else if (tx === ')' || tx === ']') { if (pd > 0) pd--; }
        else if (pd === 0) {
          if (tx === '<') genericType = true;
          else if (tx === ':' && !genericType) hasBase = true;
          else if (tx === '{') { bodyOpen = j; break; }
          else if (tx === ';') { semiIdx = j; break; }
        }
        j++;
      }
      if (bodyOpen >= 0) {
        const bodyClose = match.get(bodyOpen);
        if (bodyClose === undefined) { i = end; continue; }
        if (kw === 'class' || kw === 'struct') {
          if (genericType) {
            result.skipped.push(unsupported('generics', `generic ${kw} '${cname || '?'}' is skipped`));
          } else if (hasBase) {
            result.rejections.push(unsupported('inheritance', `${kw} '${cname || '?'}' uses a base class or interfaces; only standalone static classes are supported`));
          } else {
            parseCsContainer(state, bodyOpen + 1, bodyClose, cname);
          }
        } else {
          result.skipped.push(unsupported(kw, `${kw} declarations are skipped`));
        }
        i = bodyClose + 1;
        continue;
      }
      result.skipped.push(unsupported(kw, `${kw} declarations are skipped`));
      i = semiIdx >= 0 ? semiIdx + 1 : end;
      continue;
    }

    const before = i;
    const next = parseCsMember(state, i, end, className);
    i = next > before ? next : before + 1;
  }
}

function convertCSharpSource(result: CompactConvertResult, options: CompactConvertOptions): void {
  const source = options.sourceText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const lexed = lexCSharp(source);
  if ('error' in lexed) {
    result.rejections.push(issue('parse_error:csharp', lexed.error));
    return;
  }
  const tokens = lexed.tokens;
  if (tokens.length === 0) return;
  const matched = buildCsMatches(tokens);
  if (matched.error) {
    result.rejections.push(issue('parse_error:csharp', matched.error));
    return;
  }
  const state: CsState = {
    source,
    tokens,
    match: matched.map,
    lines: source.split('\n'),
    specs: [],
    result,
  };
  parseCsContainer(state, 0, tokens.length, null);
  result.functions.push(...finalizeSpecs(state.specs, result));
}

// ── public API ────────────────────────────────────────────────────────────

export function detectCompactLanguage(filePath?: string): CompactLanguage | undefined {
  if (!filePath) return undefined;
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.ts') || lower.endsWith('.tsx') || lower.endsWith('.mts') || lower.endsWith('.cts')) return 'typescript';
  if (lower.endsWith('.js') || lower.endsWith('.jsx') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return 'javascript';
  if (lower.endsWith('.py')) return 'python';
  if (lower.endsWith('.cs')) return 'csharp';
  return undefined;
}

export function convertToCompactDsl(options: CompactConvertOptions): CompactConvertResult {
  const language = options.language ?? detectCompactLanguage(options.filePath) ?? 'typescript';
  const result: CompactConvertResult = {
    ok: false,
    language,
    ...(options.filePath ? { filePath: options.filePath } : {}),
    functions: [],
    dsl: '',
    rejections: [],
    skipped: [],
    diagnostics: [],
  };

  if (!options.sourceText || options.sourceText.trim().length === 0) {
    result.rejections.push(issue('empty_source', 'source text is empty'));
    result.diagnostics = [...result.rejections, ...result.skipped];
    return result;
  }

  if (language === 'python') {
    convertPythonSource(result, options);
  } else if (language === 'typescript' || language === 'javascript') {
    convertTsSource(result, options, language);
  } else if (language === 'csharp') {
    convertCSharpSource(result, options);
  } else {
    result.rejections.push(issue(`unsupported_language:${String(language)}`, `language '${String(language)}' is not supported by the compact converter`));
  }

  result.dsl = result.functions.map(f => f.dsl).join('\n');
  result.diagnostics = [...result.rejections, ...result.skipped];
  result.ok = result.functions.length > 0 && result.rejections.length === 0;
  return result;
}

/** Wrap compact DSL in a +FILE patch. `inline` uses the dsl="..." attribute form. */
export function toCompactFilePatch(options: {
  path: string;
  lang: string;
  dsl: string;
  form?: 'block' | 'inline';
}): string {
  const form = options.form ?? 'inline';
  const escPath = options.path.replace(/\\/g, '/').replace(/"/g, '\\"');
  if (form === 'block') {
    return `+FILE path="${escPath}" lang="${options.lang}"\n${options.dsl}`;
  }
  const escDsl = options.dsl
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r?\n/g, '\\n');
  return `+FILE path="${escPath}" lang="${options.lang}" dsl="${escDsl}"`;
}

// ── minimal opcode patch from before/after ────────────────────────────────

export interface MinimalPatchInput {
  sourceText: string;
  language?: CompactLanguage;
  filePath?: string;
}

export interface MinimalPatchResult {
  ok: boolean;
  /** `PATCH:\n` header followed by opcode lines. */
  patch: string;
  /** Opcode lines only (directly parseable by parseOpcodePatch). */
  ops: string[];
  beforeDsl: string;
  afterDsl: string;
  diagnostics: CompactIssue[];
}

interface AliasedItem {
  item: CompactBodyItem;
  alias: string;
  signature: string;
}

function itemSignature(item: CompactBodyItem): string {
  switch (item.kind) {
    case 'variable': return `var:${item.name}=${item.value}`;
    case 'if': return `if:${item.condition}|${item.body}|${item.elseBody ?? ''}`;
    case 'for': return `for:${item.init};${item.condition};${item.update}|${item.body.join(';')}`;
    case 'return': return `return:${item.expression}`;
    case 'statement': return `stmt:${item.value}`;
  }
}

function assignAliases(items: CompactBodyItem[]): AliasedItem[] {
  let varIdx = 1, ifIdx = 1, loopIdx = 1, retIdx = 1, callIdx = 1, otherIdx = 1;
  return items.map(item => {
    let alias: string;
    if (item.kind === 'variable') alias = `V${varIdx++}`;
    else if (item.kind === 'if') alias = `IF${ifIdx++}`;
    else if (item.kind === 'for') alias = `L${loopIdx++}`;
    else if (item.kind === 'return') alias = `R${retIdx++}`;
    else if (/^[A-Za-z_$][\w$.]*\s*\(/.test(item.value)) alias = `C${callIdx++}`;
    else alias = `N${otherIdx++}`;
    return { item, alias, signature: itemSignature(item) };
  });
}

function quotePatchValue(value: string): string {
  if (/^\S+$/.test(value) && !value.includes('"') && !value.includes('=')) return value;
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function languageStatementDecl(lang: CompactLanguage, name: string, value: string): string {
  if (lang === 'python') return `${name} = ${value}`;
  if (lang === 'csharp') return /^-?\d+(?:\.\d+)?$/.test(value.trim()) ? `double ${name} = ${value}` : `var ${name} = ${value}`;
  return `let ${name} = ${value}`;
}

export function buildMinimalOpcodePatch(before: MinimalPatchInput, after: MinimalPatchInput): MinimalPatchResult {
  const lang = before.language ?? after.language ?? detectCompactLanguage(before.filePath) ?? 'typescript';
  const beforeRes = convertToCompactDsl({ ...before, language: lang });
  const afterRes = convertToCompactDsl({ ...after, language: lang });
  const empty: MinimalPatchResult = { ok: false, patch: '', ops: [], beforeDsl: beforeRes.dsl, afterDsl: afterRes.dsl, diagnostics: [] };

  if (beforeRes.functions.length === 0) {
    const rej = beforeRes.rejections[0];
    return { ...empty, diagnostics: [{ code: rej ? rej.code : 'patch_before_unconvertible', message: rej ? rej.message : 'before source could not be converted' }] };
  }
  if (afterRes.functions.length === 0) {
    const rej = afterRes.rejections[0];
    return { ...empty, diagnostics: [{ code: rej ? rej.code : 'patch_after_unconvertible', message: rej ? rej.message : 'after source could not be converted' }] };
  }

  const beforeNames = beforeRes.functions.map(f => f.name);
  const afterNames = afterRes.functions.map(f => f.name);
  if (beforeNames.length !== afterNames.length || beforeNames.some((n, i) => n !== afterNames[i])) {
    return { ...empty, diagnostics: [{ code: 'unsupported_patch:function_set_changed', message: 'before/after must define the same functions in the same order' }] };
  }

  const ops: string[] = [];
  const diagnostics: CompactIssue[] = [];

  for (let fi = 0; fi < beforeRes.functions.length; fi++) {
    const bf = beforeRes.functions[fi]!;
    const af = afterRes.functions[fi]!;
    const sym = `A.F${fi + 1}`;

    const sameParams = bf.parameters.length === af.parameters.length
      && bf.parameters.every((p, i) => p.name === af.parameters[i]!.name && p.type === af.parameters[i]!.type);
    if (!sameParams) {
      diagnostics.push({ code: 'unsupported_patch:signature_changed', message: `parameter list of '${bf.name}' changed`, functionName: bf.name });
      continue;
    }
    if (bf.returnType !== af.returnType) {
      diagnostics.push({ code: 'unsupported_patch:return_type_changed', message: `return type of '${bf.name}' changed`, functionName: bf.name });
      continue;
    }

    const bItems = assignAliases(bf.bodyItems);
    const aItems = assignAliases(af.bodyItems);
    if (bItems.every((x, i) => aItems[i] && x.signature === aItems[i]!.signature) && bItems.length === aItems.length) {
      continue; // function unchanged
    }

    // Longest common prefix / suffix
    let prefix = 0;
    while (prefix < bItems.length && prefix < aItems.length && bItems[prefix]!.signature === aItems[prefix]!.signature) prefix++;
    let suffix = 0;
    while (
      suffix < bItems.length - prefix && suffix < aItems.length - prefix
      && bItems[bItems.length - 1 - suffix]!.signature === aItems[aItems.length - 1 - suffix]!.signature
    ) suffix++;

    const bMid = bItems.slice(prefix, bItems.length - suffix);
    const aMid = aItems.slice(prefix, aItems.length - suffix);

    // Paired replacement of a single item
    if (bMid.length === 1 && aMid.length === 1) {
      const b = bMid[0]!;
      const a = aMid[0]!;
      const paired = pairItemUpdate(sym, b, a, lang);
      if (paired.ok) {
        ops.push(paired.op);
        continue;
      }
      // A statement-to-statement edit becomes an explicit delete + insert below.
      const isStmtReplace = paired.reason === 'unsupported_patch:statement_update';
      if (paired.reason && !isStmtReplace) {
        diagnostics.push({ code: paired.reason, message: paired.message ?? 'item update is not expressible as an opcode patch', functionName: bf.name });
        continue;
      }
    }

    // Same-length middle: pair every changed item for a minimal patch.
    if (bMid.length > 0 && bMid.length === aMid.length) {
      const pairedOps: string[] = [];
      let allPaired = true;
      let hardFailure: { reason: string; message?: string } | null = null;
      for (let k = 0; k < bMid.length; k++) {
        const paired = pairItemUpdate(sym, bMid[k]!, aMid[k]!, lang);
        if (paired.ok) {
          pairedOps.push(paired.op);
        } else if (paired.reason === 'unsupported_patch:statement_update') {
          allPaired = false;
          break;
        } else {
          allPaired = false;
          hardFailure = paired.reason ? { reason: paired.reason, ...(paired.message ? { message: paired.message } : {}) } : null;
          break;
        }
      }
      if (allPaired && pairedOps.length > 0) {
        ops.push(...pairedOps);
        continue;
      }
      if (hardFailure) {
        diagnostics.push({ code: hardFailure.reason, message: hardFailure.message ?? 'item update is not expressible as an opcode patch', functionName: bf.name });
        continue;
      }
    }

    // Pure deletion / insertion when only one side changed.
    for (const b of bMid) {
      ops.push(`(${sym}.${b.alias})`);
    }
    for (const a of aMid) {
      const ins = renderInsertOp(sym, a, lang);
      if (!ins.ok) {
        diagnostics.push({ code: ins.reason!, message: ins.message ?? 'insertion is not expressible as an opcode patch', functionName: bf.name });
        break;
      }
      ops.push(ins.op);
    }
  }

  if (diagnostics.length > 0 || ops.length === 0) {
    if (diagnostics.length === 0) {
      diagnostics.push({ code: 'unsupported_patch:no_changes', message: 'before and after produce identical compact DSL' });
    }
    return { ok: false, patch: '', ops: [], beforeDsl: beforeRes.dsl, afterDsl: afterRes.dsl, diagnostics };
  }

  const opsText = ops.join('\n');
  const parsed = parseOpcodePatch(opsText);
  const parseErrors = parsed.diagnostics.filter(d => d.severity === 'error');
  if (parseErrors.length > 0 || parsed.patches.length !== ops.length) {
    return {
      ok: false,
      patch: '',
      ops: [],
      beforeDsl: beforeRes.dsl,
      afterDsl: afterRes.dsl,
      diagnostics: [{
        code: 'patch_parse_failed',
        message: parseErrors.map(e => `${e.code}:${e.message}`).join(' | ') || 'generated patch did not parse',
      }],
    };
  }

  return {
    ok: true,
    patch: `PATCH:\n${opsText}`,
    ops,
    beforeDsl: beforeRes.dsl,
    afterDsl: afterRes.dsl,
    diagnostics: [],
  };
}

function pairItemUpdate(
  sym: string,
  b: AliasedItem,
  a: AliasedItem,
  lang: CompactLanguage,
): { ok: true; op: string } | { ok: false; reason?: string; message?: string } {
  if (b.item.kind === 'return' && a.item.kind === 'return') {
    return { ok: true, op: `[${sym}.${b.alias} expr=${quotePatchValue(a.item.expression)}]` };
  }
  if (b.item.kind === 'for' && a.item.kind === 'for'
    && b.item.condition === a.item.condition
    && b.item.update === a.item.update
    && b.item.body.join('\n') === a.item.body.join('\n')) {
    const bInitVal = b.item.init.includes('=') ? b.item.init.slice(b.item.init.indexOf('=') + 1).trim() : b.item.init;
    const aInitVal = a.item.init.includes('=') ? a.item.init.slice(a.item.init.indexOf('=') + 1).trim() : a.item.init;
    if (bInitVal !== aInitVal) {
      return { ok: true, op: `[${sym}.${b.alias} init=${quotePatchValue(aInitVal)}]` };
    }
    return { ok: false, reason: 'unsupported_patch:loop_body_changed', message: 'loop body/condition updates are not expressible as a single node opcode; delete and re-add the loop' };
  }
  if (b.item.kind === 'variable' && a.item.kind === 'variable' && b.item.name === a.item.name) {
    return { ok: true, op: `[${sym}.${b.alias} value=${quotePatchValue(a.item.value)}]` };
  }
  if (b.item.kind === 'statement' && a.item.kind === 'statement'
    && b.alias.startsWith('C') && a.alias.startsWith('C')) {
    return { ok: false, reason: 'unsupported_patch:statement_update', message: 'a changed statement needs delete + +STMT' };
  }
  void lang;
  return { ok: false };
}

function renderInsertOp(
  sym: string,
  a: AliasedItem,
  lang: CompactLanguage,
): { ok: true; op: string } | { ok: false; reason?: string; message?: string } {
  const item = a.item;
  if (item.kind === 'statement') {
    return { ok: true, op: `[${sym} +STMT ${quotePatchValue(item.value)}]` };
  }
  if (item.kind === 'return') {
    return { ok: true, op: `[${sym} +R expr=${quotePatchValue(item.expression)}]` };
  }
  if (item.kind === 'if') {
    if (item.elseBody !== undefined) {
      return { ok: false, reason: 'unsupported_patch:if_else_insert', message: 'inserting an if/else pair via +IF is not supported by the opcode patch protocol' };
    }
    return { ok: true, op: `[${sym} +${a.alias} cond=${quotePatchValue(item.condition)} body=${quotePatchValue(item.body)}]` };
  }
  if (item.kind === 'variable') {
    const decl = languageStatementDecl(lang, item.name, item.value);
    return { ok: true, op: `[${sym} +STMT ${quotePatchValue(decl)}]` };
  }
  if (item.kind === 'for') {
    const bodyText = item.body.join('; ');
    return {
      ok: true,
      op: `[${sym} +${a.alias} init=${quotePatchValue(item.init)} cond=${quotePatchValue(item.condition)} update=${quotePatchValue(item.update)} body=${quotePatchValue(bodyText)}]`,
    };
  }
  return { ok: false, reason: 'unsupported_patch:unknown_item' };
}
