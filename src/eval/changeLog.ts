/**
 * Which changes touched TMC's own language, and which only added measurement?
 *
 * I modified the DSL prompt, its parser, and its generators while measuring. That
 * makes any token comparison suspect: I was comparing a *changed* TMC against an
 * unchanged baseline. This script exists so the split is auditable rather than a
 * claim in a chat message.
 */

export interface ChangeRecord {
  file: string;
  kind: 'measurement' | 'language' | 'bugfix-pre-existing';
  what: string;
  why: string;
}

export const CHANGES: ChangeRecord[] = [
  // ── Measurement only: no effect on the DSL or its semantics ──────────────
  { file: 'src/eval/llmClient.ts', kind: 'measurement', what: 'OpenRouter client with disk cache + retry', why: 'Instrumentation' },
  { file: 'src/eval/tasks.ts', kind: 'measurement', what: 'Task suites (core/scale/guard/transform)', why: 'Instrumentation' },
  { file: 'src/eval/llmPipelineEval.ts', kind: 'measurement', what: 'Create-path A/B harness', why: 'Instrumentation' },
  { file: 'src/eval/editPipelineEval.ts', kind: 'measurement', what: 'Edit-path A/B harness', why: 'Instrumentation' },
  { file: 'src/cli/commands/eval.ts', kind: 'measurement', what: 'tmc eval command', why: 'Instrumentation' },
  { file: 'src/cli/main.ts', kind: 'measurement', what: 'register eval command', why: 'Instrumentation' },
  { file: 'src/context/index.ts', kind: 'measurement', what: 'export DEFAULT_MAX_INPUT_TOKENS', why: 'Instrumentation' },

  // ── Language changes: these alter what the DSL is and what it produces ────
  { file: 'src/context/contextFormatter.ts', kind: 'language', what: 'Rewrote the create prompt: new grammar card, block-format +FILE, NOT-EXPRESSIBLE rule', why: 'Told the model a language that did not exist before' },
  { file: 'src/parser/compactOpcodeParser.ts', kind: 'language', what: 'Accept generic/bracketed param types; late alias binding; nested return opcode', why: 'Widened the accepted grammar' },
  { file: 'src/generator/pythonGenerator.ts', kind: 'language', what: 'translateToPython + string-literal safety + nested return expansion', why: 'Changed generated output' },
  { file: 'src/generator/tsGenerator.ts', kind: 'language', what: 'Render structured bodyItems instead of the legacy Python-flavoured body text', why: 'Changed generated output' },
  { file: 'src/patch/opcodePatchParser.ts', kind: 'language', what: 'Block-form +FILE; unquoted values run to the next key=; +IF requires body', why: 'New wire format + new strictness' },

  // ── Pre-existing bugs: found by running the pipeline, not by redesign ────
  { file: 'src/agents/agentOutputParser.ts', kind: 'bugfix-pre-existing', what: 'Strip reasoning envelope before the fence', why: 'Output was valid but wrapped' },
  { file: 'src/patch/opcodePatchApplier.ts', kind: 'bugfix-pre-existing', what: 'Guard inserted before the trailing return; refuse while/loop; require if fields', why: 'Patch landed as dead code and reported success' },
  { file: 'src/validator/rules.ts', kind: 'bugfix-pre-existing', what: 'MISSING_RETURN word-boundary + bodyItems', why: 'Identifiers like `secret` defeated the check' },
  { file: 'src/tx/snapshot.ts', kind: 'bugfix-pre-existing', what: 'Only ENOENT means absent', why: 'Rollback could unlink a pre-existing file' },
  { file: 'src/repair/repairRunner.ts', kind: 'bugfix-pre-existing', what: 'timeout/maxBuffer on exec', why: 'tmc repair could hang forever' },
  { file: 'src/indexer/tmcRepoMap.ts', kind: 'bugfix-pre-existing', what: 'Extension allowlist instead of dead lang truthiness', why: 'Junk files consumed the index budget' },
  { file: 'src/indexer/cssParser.ts', kind: 'bugfix-pre-existing', what: 'Char-driven property scan', why: 'Single-line CSS rules lost every property' },
  { file: 'src/parser/parser.ts', kind: 'bugfix-pre-existing', what: 'Mask string literals in expandAtomicType', why: '"n" became "number"' },
];

export function languageChanges(): ChangeRecord[] {
  return CHANGES.filter(c => c.kind === 'language');
}
