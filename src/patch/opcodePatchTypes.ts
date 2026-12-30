// ── Patch operation types ─────────────────────────────────────────────────

export type OpcodePatchKind =
  | 'update_node'
  | 'insert_node'
  | 'delete_node'
  | 'update_function'
  | 'insert_statement'
  | 'create_file'
  | 'replace_fn';

/** v4: +P / A1.F1 / <full function DSL body> — replace an existing function by its address
 *  v5: +P / 1/orderService.ts.F2 — address by folder-number/file name (numberedFile) */
export interface ReplaceFnPatch {
  kind: 'replace_fn';
  target: string;                   // "A1.F1" | "1/orderService.ts.F2"
  fileAlias: string;                // "A1" (v4); '' when numberedFile is used
  numberedFile?: string | undefined; // "1/orderService.ts" (v5)
  fnIndex: number;                  // 1-based function index in the file
  dsl: string;                      // compact DSL or v5 block DSL for the new function body
}

/** [A.F1.R1 expr=result]  [A.F1.L1 init=3] */
export interface UpdateNodePatch {
  kind: 'update_node';
  target: string;                   // "A.F1.R1"
  changes: Record<string, string>;  // { expr: "result" } | { init: "3" }
}

/** [A.F1 +IF1 cond=!user body="throw NotFoundError"] */
export interface InsertNodePatch {
  kind: 'insert_node';
  target: string;                   // "A.F1"
  nodeKind: 'if' | 'return' | 'while' | 'loop';
  requestedAlias: string;           // "IF1"
  fields: Record<string, string>;   // { cond: "!user", body: "throw NotFoundError" }
}

/** (A.F1.L2) */
export interface DeleteNodePatch {
  kind: 'delete_node';
  target: string;                   // "A.F1.L2"
}

/** [A.F1 ret=result] — shorthand single-return update */
export interface UpdateFunctionPatch {
  kind: 'update_function';
  target: string;                   // "A.F1"
  changes: Record<string, string>;  // { ret: "result" }
}

/** [A.F1 +STMT "const result = user.name"] */
export interface InsertStatementPatch {
  kind: 'insert_statement';
  target: string;                   // "A.F1"
  statement: string;                // "const result = user.name"
}

/** [+FILE path="examples/calculator.py" lang="python" dsl="A=add\nA1\nA1.2=a:number\nA1.2=b:number\nA5.1=a+b"] */
export interface CreateFilePatch {
  kind: 'create_file';
  target: string;                   // file path, e.g. "examples/calculator.py"
  path: string;
  lang: 'typescript' | 'python' | 'javascript' | 'html' | 'css' | 'csharp' | 'java'
    | 'go' | 'rust' | 'c' | 'cpp' | 'kotlin' | 'php' | 'ruby' | 'dart' | 'scala';
  dsl: string;
}

export type OpcodePatch =
  | UpdateNodePatch
  | InsertNodePatch
  | DeleteNodePatch
  | UpdateFunctionPatch
  | InsertStatementPatch
  | CreateFilePatch
  | ReplaceFnPatch;

// ── Diagnostics ───────────────────────────────────────────────────────────

export interface OpcodePatchDiagnostic {
  code: string;
  message: string;
  line?: number | undefined;
  input?: string | undefined;
  severity: 'error' | 'warning';
}

// ── Parse result ──────────────────────────────────────────────────────────

export interface OpcodePatchParseResult {
  patches: OpcodePatch[];
  diagnostics: OpcodePatchDiagnostic[];
}

// ── Plan and Apply ────────────────────────────────────────────────────────

export type OpcodePatchRisk = 'low' | 'medium' | 'high';

export interface OpcodePatchPlan {
  patch: OpcodePatch;
  filePath: string;      // "src/services/userService.ts"
  functionName: string;  // "getUserById"
  description: string;   // human-readable
  risk: OpcodePatchRisk;
}

export interface OpcodePatchApplyResult {
  ok: boolean;
  plans: OpcodePatchPlan[];
  applied: number;
  diagnostics: OpcodePatchDiagnostic[];
  dryRun: boolean;
}
