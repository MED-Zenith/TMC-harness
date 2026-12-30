export type AgentContextMode =
  | 'patch'
  | 'repair'
  | 'explain'
  | 'summary'
  | 'benchmark';

export interface AgentContextBudget {
  maxInputTokens: number;
  maxOutputTokens: number;
  estimatedInputTokens: number;
}

export interface AgentContextFile {
  alias: string;
  path: string;
}

export interface AgentContextSymbol {
  alias: string;
  kind: 'function' | 'interface' | 'type' | 'class' | 'html-element' | 'css-rule' | 'variable';
  name: string;
  signature: string;
}

export interface AgentContextNode {
  alias: string;
  kind: string;
  description: string;
}

export interface AgentContextTruncation {
  nodesOmitted: number;
  symbolsOmitted: number;
  filesOmitted: number;
  reason: string;
}

export interface AgentContextTargetJSON {
  alias: string;
  file: string;
  kind: 'function' | 'interface' | 'type' | 'class' | 'html-element' | 'css-rule' | 'variable';
  name: string;
  signature: string;
}

export interface AgentContextRelatedJSON {
  alias: string;
  kind: string;
  description: string;
}

export interface AgentContextJSON {
  version: 1;
  mode: 'REPO_PATCH';
  contextMode: AgentContextMode;
  task?: string;
  target?: AgentContextTargetJSON;
  related?: AgentContextRelatedJSON[];
  budget: AgentContextBudget;
  files: AgentContextFile[];
  symbols: AgentContextSymbol[];
  nodes: AgentContextNode[];
  truncation?: AgentContextTruncation;
  tmcProtocol: {
    id: 'TMC:v0.1';
    mode: 'DSL_ONLY';
    flags: string[];
    principles: string[];
  };
  patchProtocol: {
    outputLanguage: 'TMC_DSL';
    llmWrites: 'intent';
    compilerWrites: 'code';
    outputOnlyOpcode: boolean;
    allowFullFileOutput: boolean;
    newFilesUseDsl: boolean;
    examples: string[];
  };
}
