import type { Diagnostic, SourceSpan } from './diagnostics.js';

export interface TmcProgram {
  nodes: TmcNode[];
  diagnostics: Diagnostic[];
  entrypoint?: string | undefined;
}

export interface TmcBaseNode {
  type: string;
  id: string;
  name: string;
  span?: SourceSpan | undefined;
}

export interface TmcParameter {
  name: string; // can be a destructured pattern like "{ a, b }"
  paramType: string;
  span?: SourceSpan | undefined;
}

export type TmcFunctionBodyItem =
  | { kind: 'statement'; value: string }
  | { kind: 'variable'; name: string; value: string; varType?: string | undefined; varKind?: string | undefined }
  | { kind: 'if'; condition: string; body: string; elseBody?: string | undefined }
  | { kind: 'for'; init: string; condition: string; update: string; body: string[] }
  | { kind: 'return'; expression: string };

export interface TmcFunctionNode extends TmcBaseNode {
  type: 'function';
  parameters: TmcParameter[];
  returnType: string;
  body: string;
  bodyItems?: TmcFunctionBodyItem[] | undefined;
  isAsync?: boolean | undefined;
  isGenerator?: boolean | undefined;
  typeParameters?: string[] | undefined;
}

export interface TmcInterfaceProperty {
  name: string;
  propType: string;
  span?: SourceSpan | undefined;
}

export interface TmcInterfaceNode extends TmcBaseNode {
  type: 'interface';
  properties: TmcInterfaceProperty[];
  typeParameters?: string[] | undefined;
}

export interface TmcTypeAliasNode extends TmcBaseNode {
  type: 'typeAlias';
  targetType: string;
  typeParameters?: string[] | undefined;
}

export interface TmcClassMethod {
  name: string;
  parameters: TmcParameter[];
  returnType: string;
  body: string;
  isAsync?: boolean | undefined;
  isGenerator?: boolean | undefined;
  isStatic?: boolean | undefined;
  visibility?: ('public' | 'private' | 'protected') | undefined;
  typeParameters?: string[] | undefined;
  span?: SourceSpan | undefined;
}

export interface TmcClassProperty {
  name: string;
  propType: string;
  isStatic?: boolean | undefined;
  visibility?: ('public' | 'private' | 'protected') | undefined;
  initializer?: string | undefined;
  span?: SourceSpan | undefined;
}

export interface TmcClassNode extends TmcBaseNode {
  type: 'class';
  typeParameters?: string[] | undefined;
  extends?: string | undefined;
  implements?: string[] | undefined;
  properties: TmcClassProperty[];
  methods: TmcClassMethod[];
}

export type TmcNode = TmcFunctionNode | TmcInterfaceNode | TmcTypeAliasNode | TmcClassNode;
