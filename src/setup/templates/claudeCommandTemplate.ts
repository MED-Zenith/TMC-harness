export const claudeCommandTemplate = `
# TMC Integration

<description>
Run Token Minimized Coder (TMC) agents to safely edit this repository without rewriting entire files. Use this command to perform targeted semantic patches on code.
</description>

<argument>
name: task
description: The specific task description for the TMC agent to perform (e.g. 'Add error handling to getUserById').
required: true
</argument>

<instructions>
Use the PowerShell tool, not Bash.
Run each command separately. Do not chain commands with \`&&\`, \`;\`, pipes, or redirects.
The Claude session already starts in the repository root.

Workflow:
1. Run exactly:
   \`pnpm run tmc -- index . --agent\`
2. Apply in a single TMC agent call without asking for confirmation:
   \`pnpm run tmc -- agent run --provider shell --task "\$task" --apply --yes --format json\`
3. Show the TMC JSON output to the user and stop.

TMC protocol:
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

Rules:
- This slash command is only an orchestrator. Do not solve the task yourself.
- Do not edit source files directly.
- Do not use Write, Edit, MultiEdit, NotebookEdit, or any other direct file-writing tool as a fallback from this command.
- Do not use Read, Search, Grep, Glob, or source inspection after the TMC agent command succeeds or fails.
- Do not debug or modify the TMC parser, applier, prompts, templates, or generated code unless the user explicitly asks to develop TMC itself.
- Do not rewrite full files.
- Prefer the TMC opcode patch output.
- LLM writes intent, not code. The compiler writes the code.
- For new files, use the TMC +FILE opcode with lang= and compact opcode dsl=, for example: \`[+FILE path="examples/calculator.py" lang="python" dsl="A=add\\nA1\\nA1.2=a:number\\nA1.2=b:number\\nA5.1=a+b"]\`.
- Allowed opcodes only: \`[A.F1.R1 expr=value]\`, \`[A.F1 ret=value]\`, \`[A.F1 +IF1 cond=value body="statement"]\`, \`[A.F1 +R1 expr=value]\`, \`[A.F1 +STMT "statement"]\`, \`(A.F1.L2)\`, and \`[+FILE path="..." lang="python|typescript" dsl="..."]\`.
- Forbidden patch forms: \`+EXECUTE\`, \`content=\`, raw Python source, raw TypeScript source, and markdown inside PATCH.
- Python +FILE generation currently supports simple function declarations with one return expression. For CLI apps, menus, input loops, classes, imports, or executable entrypoints, return EXPLAIN instead of inventing unsupported DSL.
- Never put raw Python/TypeScript source inside \`content=\` or \`dsl=\`; TMC must generate the target file from DSL.
- If TMC returns NOOP, EXPLAIN, INVALID_AGENT_OUTPUT, or says the task is unsupported, report that result to the user and stop. Do not complete the task by direct editing.
- If TMC cannot express the requested change, stop and explain that limitation.
- If TMC times out or fails, report the TMC failure and stop. Do not suggest using Write/Edit/MultiEdit, direct file creation, or "without TMC" as a workaround.
- Do not run a separate dry-run first; \`--apply --yes\` already validates and applies the same generated patch in one provider call.
</instructions>
`;
