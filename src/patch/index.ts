export * from './patchTypes.js';
export { parsePatch } from './patchParser.js';
export { applyPatch } from './patchEngine.js';
export type {
  OpcodePatchKind,
  UpdateNodePatch,
  InsertNodePatch,
  DeleteNodePatch,
  UpdateFunctionPatch,
  InsertStatementPatch,
  OpcodePatch,
  OpcodePatchDiagnostic,
  OpcodePatchParseResult,
  OpcodePatchRisk,
  OpcodePatchPlan,
  OpcodePatchApplyResult,
} from './opcodePatchTypes.js';
export { parseOpcodePatch, parseKeyValuePairs } from './opcodePatchParser.js';
export { applyOpcodePatches } from './opcodePatchApplier.js';
export { buildExplainText } from './opcodePatchExplain.js';
