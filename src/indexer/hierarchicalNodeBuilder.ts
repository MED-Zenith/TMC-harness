import { Node, SyntaxKind, SourceFile } from 'ts-morph';
import type {
  AgentNodeEntry,
  AgentNodeKind,
  AgentSymbolPosition,
} from './agentAliasTypes.js';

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

export interface HierarchyOptions {
  rootNode: Node;
  baseAlias: string;          // e.g. "A.F1" or "A"
  sourceFile: SourceFile;
  normRel: string;
  scopeName: string;
}

/**
 * Recursively traverses AST to extract hierarchical node entries with
 * single-letter semantic taxonomy:
 *   W = while
 *   L = loop (for)
 *   I = if
 *   E = else / elif
 *   R = return
 *   V = variable
 *   C = call
 *   T = try
 *   X = catch / except
 *   Z = finally
 *   S = switch
 *   K = case
 *   A = lambda / arrow function
 *   D = decorator
 */
export function extractHierarchicalNodes(options: HierarchyOptions): AgentNodeEntry[] {
  const { rootNode, baseAlias, sourceFile, normRel, scopeName } = options;
  const nodeEntries: AgentNodeEntry[] = [];

  // Stack of active container aliases: [ "A.F1", "A.F1.W1", "A.F1.W1.I1" ]
  function walk(currNode: Node, parentAlias: string, counters: Record<string, number>) {
    currNode.forEachChild(child => {
      const kind = child.getKind();
      let nodeKind: AgentNodeKind | null = null;
      let letter = 'N';
      let description = '';
      let isContainer = false;

      if (kind === SyntaxKind.WhileStatement || kind === SyntaxKind.DoStatement) {
        nodeKind = 'while';
        letter = 'W';
        isContainer = true;
        const cond = (child as any).getExpression?.()?.getText?.() ?? '';
        description = `while (${truncate(cond, 40)})`;
      } else if (
        kind === SyntaxKind.ForStatement ||
        kind === SyntaxKind.ForOfStatement ||
        kind === SyntaxKind.ForInStatement
      ) {
        nodeKind = 'loop';
        letter = 'L';
        isContainer = true;
        description = `for loop at line ${sourceFile.getLineAndColumnAtPos(child.getStart()).line + 1}`;
      } else if (kind === SyntaxKind.IfStatement) {
        nodeKind = 'if';
        letter = 'I';
        isContainer = true;
        const condNode = (child as any).getExpression?.();
        description = condNode ? `if (${truncate(condNode.getText(), 40)})` : 'if statement';
      } else if (kind === SyntaxKind.ReturnStatement) {
        nodeKind = 'return';
        letter = 'R';
        const expr = (child as any).getExpression?.()?.getText?.() ?? '';
        description = expr ? `return ${truncate(expr, 40)}` : 'return';
      } else if (kind === SyntaxKind.VariableDeclaration) {
        nodeKind = 'variable';
        letter = 'V';
        description = `var ${(child as any).getName?.() ?? ''}`;
      } else if (kind === SyntaxKind.CallExpression) {
        nodeKind = 'call';
        letter = 'C';
        const expr = (child as any).getExpression?.()?.getText?.() ?? '';
        description = `call ${truncate(expr, 40)}`;
      } else if (kind === SyntaxKind.TryStatement) {
        nodeKind = 'try';
        letter = 'T';
        isContainer = true;
        description = 'try block';
      } else if (kind === SyntaxKind.CatchClause) {
        nodeKind = 'catch';
        letter = 'X';
        isContainer = true;
        const param = (child as any).getVariableDeclaration?.()?.getText?.() ?? '';
        description = param ? `catch (${param})` : 'catch';
      } else if (kind === SyntaxKind.SwitchStatement) {
        nodeKind = 'switch';
        letter = 'S';
        isContainer = true;
        const expr = (child as any).getExpression?.()?.getText?.() ?? '';
        description = `switch (${truncate(expr, 30)})`;
      } else if (kind === SyntaxKind.CaseClause || kind === SyntaxKind.DefaultClause) {
        nodeKind = 'case';
        letter = 'K';
        isContainer = true;
        const expr = (child as any).getExpression?.()?.getText?.() ?? 'default';
        description = `case ${truncate(expr, 30)}`;
      } else if (kind === SyntaxKind.ArrowFunction || kind === SyntaxKind.FunctionExpression) {
        nodeKind = 'lambda';
        letter = 'A';
        isContainer = true;
        description = 'anonymous function / lambda';
      } else if (kind === SyntaxKind.Decorator) {
        nodeKind = 'decorator';
        letter = 'D';
        description = `decorator ${truncate(child.getText(), 40)}`;
      } else if (
        kind === SyntaxKind.Block &&
        currNode.getKind() === SyntaxKind.IfStatement &&
        (currNode as any).getElseStatement?.() === child
      ) {
        nodeKind = 'else';
        letter = 'E';
        isContainer = true;
        description = 'else block';
      } else if (
        kind === SyntaxKind.Block &&
        currNode.getKind() === SyntaxKind.TryStatement &&
        (currNode as any).getFinallyBlock?.() === child
      ) {
        nodeKind = 'finally';
        letter = 'Z';
        isContainer = true;
        description = 'finally block';
      } else if (
        kind === SyntaxKind.BreakStatement ||
        kind === SyntaxKind.ContinueStatement ||
        kind === SyntaxKind.ThrowStatement ||
        kind === SyntaxKind.YieldExpression
      ) {
        nodeKind = 'jump';
        letter = 'J';
        description = truncate(child.getText(), 40);
      } else if (
        kind === SyntaxKind.JsxElement ||
        kind === SyntaxKind.JsxSelfClosingElement
      ) {
        nodeKind = 'jsx';
        letter = 'H';
        isContainer = (kind === SyntaxKind.JsxElement);
        const tagName =
          (child as any).getOpeningElement?.()?.getTagNameNode()?.getText() ??
          (child as any).getTagNameNode?.()?.getText() ??
          'element';
        description = `<${tagName}>`;
      } else if (kind === SyntaxKind.BinaryExpression) {
        const op = (child as any).getOperatorToken?.()?.getText?.() ?? '';
        if (['=', '+=', '-=', '*=', '/=', '??='].includes(op)) {
          nodeKind = 'assign';
          letter = 'O';
          description = truncate(child.getText(), 40);
        }
      } else if (kind === SyntaxKind.Parameter) {
        nodeKind = 'param';
        letter = 'P';
        const pName = (child as any).getName?.() ?? '';
        const pType = (child as any).getTypeNode?.()?.getText?.() ?? 'any';
        description = `param ${pName}:${pType}`;
      }

      if (nodeKind) {
        const count = (counters[letter] || 0) + 1;
        counters[letter] = count;
        const alias = `${parentAlias}.${letter}${count}`;
        const preview = truncate(child.getText(), 60);

        const nStart = sourceFile.getLineAndColumnAtPos(child.getStart());
        const nEnd = sourceFile.getLineAndColumnAtPos(child.getEnd());
        const nodeIdentityKey = `node:${nodeKind}:${normRel}:${scopeName}:${alias}:near:${description.slice(0, 40)}`;

        nodeEntries.push({
          alias,
          parentAlias,
          kind: nodeKind,
          description,
          preview,
          position: makePosition(nStart, nEnd),
          identityKey: nodeIdentityKey,
          status: 'active',
        });

        if (isContainer) {
          // Recurse into container children with childAlias as the new parent
          const childCounters: Record<string, number> = {};
          walk(child, alias, childCounters);
          return;
        }
      }

      // For non-containers, continue walk under current parent
      walk(child, parentAlias, counters);
    });
  }

  const initialCounters: Record<string, number> = {};
  walk(rootNode, baseAlias, initialCounters);

  return nodeEntries;
}
