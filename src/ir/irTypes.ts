import type { SourceSpan } from '../core/diagnostics.js';

export interface IrProgram {
  nodes: IrNode[];
  entrypoint?: string | undefined;
}

export interface IrBaseNode {
  type: string;
  id: string;
  name: string;
  span?: SourceSpan | undefined;
}

export interface IrParameter {
  name: string;
  paramType: string;
}

export type IrFunctionBodyItem =
  | { kind: 'statement'; value: string }
  | { kind: 'variable'; name: string; value: string; varType?: string | undefined; varKind?: string | undefined }
  | { kind: 'if'; condition: string; body: string; elseBody?: string | undefined }
  | { kind: 'for'; init: string; condition: string; update: string; body: string[] }
  | { kind: 'return'; expression: string };

export interface IrFunctionNode extends IrBaseNode {
  type: 'function';
  parameters: IrParameter[];
  returnType: string;
  body: string;
  bodyItems?: IrFunctionBodyItem[] | undefined;
  typeParameters?: string[] | undefined;
  isAsync?: boolean | undefined;
  isGenerator?: boolean | undefined;
}

export interface IrInterfaceProperty {
  name: string;
  propType: string;
}

export interface IrInterfaceNode extends IrBaseNode {
  type: 'interface';
  properties: IrInterfaceProperty[];
  typeParameters?: string[] | undefined;
}

export interface IrTypeAliasNode extends IrBaseNode {
  type: 'typeAlias';
  targetType: string;
  typeParameters?: string[] | undefined;
}

export interface IrClassProperty {
  name: string;
  propType: string;
  isStatic?: boolean | undefined;
  visibility?: string | undefined;
  initializer?: string | undefined;
}

export interface IrClassMethod {
  name: string;
  parameters: IrParameter[];
  returnType: string;
  body: string;
  typeParameters?: string[] | undefined;
  isAsync?: boolean | undefined;
  isGenerator?: boolean | undefined;
  isStatic?: boolean | undefined;
  visibility?: string | undefined;
}

export interface IrClassNode extends IrBaseNode {
  type: 'class';
  properties: IrClassProperty[];
  methods: IrClassMethod[];
  extends?: string | undefined;
  implements?: string[] | undefined;
  typeParameters?: string[] | undefined;
}

export type IrNode = IrFunctionNode | IrInterfaceNode | IrTypeAliasNode | IrClassNode;
