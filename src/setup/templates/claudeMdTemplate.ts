export const claudeMdTemplate = `
# TMC Workflow

This repository uses Token Minimized Coder (TMC) for code generation.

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

When a code change is requested:
- ALWAYS use TMC first.
- LLM writes intent, not code. The compiler writes the code.
- DO NOT try to edit source files directly with full-file rewrites.
- DO NOT use Write, Edit, MultiEdit, NotebookEdit, or any other direct file-writing tool as a fallback after TMC returns NOOP, EXPLAIN, INVALID_AGENT_OUTPUT, or unsupported.
- For /tmc, act only as an orchestrator: run the index command, run the agent command, report the result, and stop.
- Do not read created files, inspect source, debug TMC internals, or modify parser/applier/templates after a /tmc success or failure unless the user explicitly asks to develop TMC itself.
- For new files, use the TMC \`+FILE\` opcode with \`lang=\` and compact opcode \`dsl=\`, for example: \`[+FILE path="examples/calculator.py" lang="python" dsl="A=add\\nA1\\nA1.2=a:number\\nA1.2=b:number\\nA5.1=a+b"]\`.
- Allowed opcodes only: update node, update function ret, \`+IF\`, \`+R\`, \`+STMT\`, delete node, and \`+FILE\` with \`lang=\` plus \`dsl=\`.
- Never use \`+EXECUTE\`, \`content=\`, raw Python/TypeScript source, or markdown inside PATCH.
- Python \`+FILE\` generation supports simple function definitions with one return expression only. For CLI apps, menus, input loops, imports, classes, or executable entrypoints, report the limitation instead of inventing DSL.
- Never put raw Python/TypeScript source inside \`content=\` or \`dsl=\`; TMC must generate the target file from DSL.
- If TMC cannot express the requested change, report that limitation to the user and stop.
- If TMC times out or fails, report the TMC failure and stop. Do not suggest using Write/Edit/MultiEdit, direct file creation, or "without TMC" as a workaround.
- Use one provider call with \`--apply --yes\`; do not run a separate dry-run first unless the user explicitly asks for preview only.

Commands:
\`\`\`bash
pnpm tmc index . --agent
pnpm tmc agent run --provider shell --task "<TASK>" --apply --yes
\`\`\`

Slash command:
Use \`/tmc <task>\` to run the workflow safely.
`;
