import type { Diagnostic } from '../core/diagnostics.js';

export type SemanticDiffKind = "added" | "removed" | "modified" | "unchanged";

export type SemanticDiffNodeKind = "function" | "interface" | "type";

export interface SemanticDiffEntry {
  kind: SemanticDiffKind;
  nodeKind: SemanticDiffNodeKind;
  name: string;
  id: string;
  summary: string;
  before?: unknown;
  after?: unknown;
}

export interface SemanticDiffResult {
  entries: SemanticDiffEntry[];
  added: SemanticDiffEntry[];
  removed: SemanticDiffEntry[];
  modified: SemanticDiffEntry[];
  unchanged: SemanticDiffEntry[];
  diagnostics: Diagnostic[];
}
