export const agentsMdTemplate = `
# TMC Agent Protocol

This repository is optimized for autonomous agents (Codex, Antigravity, generic AI) using the Token Minimized Coder (TMC).

Protocol:
\`\`\`tmc
TMC:v0.1
MODE:DSL_ONLY
NO_FULL_CODE
USE_REPO_INDEX
USE_ALIASES
PATCH=[]
DELETE=()
NO_EXPLANATION
\`\`\`

1. DO NOT write or edit source files directly.
2. ALWAYS use the TMC agent workflow to modify code.
3. First, run the indexer: \`pnpm run tmc -- index . --agent\`
4. Apply in one provider call: \`pnpm run tmc -- agent run --provider shell --task "<TASK>" --apply --yes\`
5. Do not run a separate dry-run first unless the user explicitly asks for preview only.
6. Report the TMC result to the user.
7. NEVER output full source files yourself. Only output patches if directly prompted by the TMC wrapper.
8. LLM writes intent, not code. The compiler writes the code.
9. If TMC returns NOOP, EXPLAIN, INVALID_AGENT_OUTPUT, or says the task is unsupported, stop and report that result. Do not fall back to Write/Edit/MultiEdit or any other direct file-writing tool.
10. For new files, use the TMC \`+FILE\` opcode with \`lang=\` and compact opcode \`dsl=\`, for example: \`[+FILE path="examples/calculator.py" lang="python" dsl="A=add\\nA1\\nA1.2=a:number\\nA1.2=b:number\\nA5.1=a+b"]\`.
11. For /tmc, act only as an orchestrator: run the index command, run the agent command, report the result, and stop.
12. Do not read created files, inspect source, debug TMC internals, or modify parser/applier/templates after a /tmc success or failure unless the user explicitly asks to develop TMC itself.
13. Allowed opcodes only: update node, update function ret, \`+IF\`, \`+R\`, \`+STMT\`, delete node, and \`+FILE\` with \`lang=\` plus \`dsl=\`.
14. Never use \`+EXECUTE\`, \`content=\`, raw Python/TypeScript source, or markdown inside PATCH.
15. Python \`+FILE\` generation supports simple function definitions with one return expression only. For CLI apps, menus, input loops, imports, classes, or executable entrypoints, report the limitation instead of inventing DSL.
16. Never put raw Python/TypeScript source inside \`content=\` or \`dsl=\`; TMC must generate the target file from DSL.
17. If TMC times out or fails, report the TMC failure and stop. Do not suggest direct file-writing or non-TMC workarounds.
`;
