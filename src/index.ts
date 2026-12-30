export { VERSION, PROTOCOL_VERSION, CLI_NAME, PROJECT_NAME, TAGLINE,
         getVersionInfo, getFullVersionInfo } from './core/version.js';

export { ok, err, isOk, isErr } from './utils/result.js';
export type { Result, Ok, Err } from './utils/result.js';

export { TmcError, FileNotFoundError, formatError, readFileSafe } from './utils/errors.js';

export * from './core/diagnostics.js';
export * from './core/tmcTypes.js';
export * from './core/opcodes.js';
export * from './core/spec.js';
export * from './core/protocol.js';

export * from './parser/index.js';
export * from './ir/index.js';
export * from './generator/index.js';
export * from './validator/index.js';
export * from './nodes/nodeId.js';
export * from './patch/index.js';
export * from './indexer/index.js';
export * from './macros/index.js';
export * from './tx/index.js';
export * from './testsRunner/index.js';
export * from './context/index.js';
export * from './metrics/index.js';
export * from './llm/index.js';
export * from './diff/index.js';
export * from './planner/index.js';
export * from './converter/index.js';
export * from './repair/index.js';
export * from './agents/index.js';
