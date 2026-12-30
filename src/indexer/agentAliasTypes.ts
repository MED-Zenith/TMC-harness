/**
 * Agent Alias System — Type Definitions (MODE:REPO_PATCH)
 *
 * In REPO_PATCH mode:
 *   A        = file alias
 *   A.F1     = function symbol alias
 *   A.I1     = interface symbol alias
 *   A.T1     = type alias symbol
 *   A.C1     = class symbol alias
 *   A.F1.L1  = loop node
 *   A.F1.I1  = if node
 *   A.F1.R1  = return node
 *   A.F1.V1  = variable declaration node
 *   A.F1.C1  = call expression node
 *
 * STANDALONE_GENERATE mode is reserved for future use.
 */

export type AliasMode = 'REPO_PATCH' | 'STANDALONE_GENERATE';

export type AliasStatus = 'active' | 'tombstone';

export interface AgentFileEntry {
  alias: string;                  // "A", "B", "C"
  path: string;                   // "src/services/userService.ts" (forward slashes)
  legacyAlias?: string | undefined; // "$f1" backward compat
  identityKey: string;            // "file:src/services/userService.ts"
  status: AliasStatus;
}

export interface AgentSymbolPosition {
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
}

export interface AgentSymbolEntry {
  alias: string;                  // "A.F1", "A.I1", "A.T1"
  fileAlias: string;              // "A"
  kind: 'function' | 'interface' | 'type' | 'class' | 'html-element' | 'css-rule' | 'variable';
  name: string;                   // "getUserById"
  signature: string;              // "getUserById(id:string)->User|null"
  exported: boolean;
  position: AgentSymbolPosition;
  identityKey: string;            // "symbol:function:src/...:getUserById(id:string)"
  status: AliasStatus;
}

export type AgentNodeKind =
  | 'loop'
  | 'while'
  | 'if'
  | 'else'
  | 'return'
  | 'variable'
  | 'call'
  | 'try'
  | 'catch'
  | 'finally'
  | 'switch'
  | 'case'
  | 'using'
  | 'defer'
  | 'lambda'
  | 'decorator'
  | 'doc'
  | 'jsx'
  | 'jump'
  | 'assign'
  | 'param'
  | 'html-attr'
  | 'html-text'
  | 'html-child'
  | 'css-property'
  | 'css-value';

export interface AgentNodeEntry {
  alias: string;                  // "A.F1.L1", "A.F1.R1"
  parentAlias: string;            // "A.F1"
  kind: AgentNodeKind;
  description: string;            // "first loop", "return user"
  preview: string;                // "return user;"
  position: AgentSymbolPosition;
  identityKey: string;            // "node:return:src/...:getUserById:near:return user"
  status: AliasStatus;
}

export interface AgentIndexWarning {
  file: string;
  kind: string;
  message: string;
  severity: 'warning' | 'error';
}

export interface AgentAliasRegistry {
  version: 1;
  mode: AliasMode;
  files: AgentFileEntry[];
  symbols: AgentSymbolEntry[];
}

export interface AgentNodeRegistry {
  version: 1;
  nodes: AgentNodeEntry[];
}

export interface AgentRepoIndex {
  version: 1;
  mode: AliasMode;
  rootDir: string;
  generatedAt: string;
  files: AgentFileEntry[];
  symbols: AgentSymbolEntry[];
  nodes: AgentNodeEntry[];
  warnings: AgentIndexWarning[];
  summary: {
    fileCount: number;
    symbolCount: number;
    nodeCount: number;
    warningCount: number;
  };
}
