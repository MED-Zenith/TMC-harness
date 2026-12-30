import type { Diagnostic, SourceSpan } from '../core/diagnostics.js';
import type { TmcNode } from '../core/tmcTypes.js';

export type PatchKind = 'revise' | 'delete' | 'insert';
export type TargetKind = 'fn' | 'intf' | 'type' | 'class' | 'cls';

export interface PatchTarget {
  kind: TargetKind;
  name: string;
  id?: string | undefined;
  span?: SourceSpan | undefined;
}

export interface RevisePatch {
  type: 'revise';
  target: PatchTarget;
  body: string;
  span?: SourceSpan | undefined;
}

export interface DeletePatch {
  type: 'delete';
  target: PatchTarget;
  span?: SourceSpan | undefined;
}

export interface InsertPatch {
  type: 'insert';
  node: TmcNode;
  span?: SourceSpan | undefined;
}

export type PatchNode = RevisePatch | DeletePatch | InsertPatch;

export interface TmcPatchProgram {
  patches: PatchNode[];
  diagnostics: Diagnostic[];
}
