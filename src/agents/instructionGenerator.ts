import { promises as fs } from 'fs';
import * as path from 'path';

export interface InstructionGeneratorOptions {
  target: 'generic' | 'claude' | 'codex' | 'antigravity';
  rootDir?: string | undefined;
}

export function getInstructionTemplate(target: string): string {
  const genericRules = `# TMC Agent Instructions

This repo uses TMC Agent Protocol.

Rules:
1. Do not output full source files.
2. Use opcode patch syntax only.
3. Use aliases from \`.tmc/repo-index.tmc\`.
4. For repo edits, use \`MODE:REPO_PATCH\`.
5. Valid examples:
   - \`[A.F1.R1 expr=result]\`
   - \`[A.F1 +IF1 cond=!user body="throw new NotFoundError('User not found')"]\`
   - \`(A.F1.L2)\`
6. Before editing, run or request:
   - \`tmc index --agent\`
   - \`tmc context --mode patch --task "..."\`
7. Prefer small semantic patches.
8. Do not rewrite entire files.
9. Do not modify unrelated code.
10. If unsure, output \`NOOP: reason=...\`.
11. Output contract format:
PATCH:
\`\`\`tmc
[A.F1.R1 expr=result]
\`\`\`

EXPLAIN:
reason=...

NOOP:
reason=...`;

  if (target === 'claude') {
    return `# Claude Agent Instructions (TMC Agent Protocol)
${genericRules.replace('# TMC Agent Instructions\n\n', '')}
Note for Claude: Keep responses highly compact to maximize speed.`;
  }
  
  if (target === 'codex') {
    return `# Codex Agent Instructions (TMC Agent Protocol)
${genericRules.replace('# TMC Agent Instructions\n\n', '')}
Note for Codex: Prioritize structured comments within your explanation.`;
  }

  if (target === 'antigravity') {
    return `# Antigravity Agent Instructions (TMC Agent Protocol)
${genericRules.replace('# TMC Agent Instructions\n\n', '')}
Note for Antigravity: Strictly follow the transactional rollback safety measures.`;
  }

  return genericRules;
}

export async function generateInstructions(options: InstructionGeneratorOptions): Promise<void> {
  const root = path.resolve(options.rootDir ?? process.cwd());
  const agentsMdPath = path.join(root, 'AGENTS.md');
  const tmcDir = path.join(root, '.tmc');
  const protocolMdPath = path.join(tmcDir, 'agent-protocol.md');

  const content = getInstructionTemplate(options.target);

  // Write AGENTS.md in root
  await fs.writeFile(agentsMdPath, content, 'utf-8');

  // Write .tmc/agent-protocol.md
  await fs.mkdir(tmcDir, { recursive: true });
  await fs.writeFile(protocolMdPath, content, 'utf-8');
}
