import type {
  AgentContextMode,
  AgentContextFile,
  AgentContextSymbol,
  AgentContextNode,
  AgentContextTruncation,
} from './agentContextTypes.js';
import { formatTmcProtocolBlock } from '../core/protocol.js';

export interface FormattedTarget {
  alias: string;
  file: string;
  signature: string;
}

export function formatContextText(
  mode: AgentContextMode,
  files: AgentContextFile[],
  symbols: AgentContextSymbol[],
  nodes: AgentContextNode[],
  task?: string,
  target?: FormattedTarget | undefined,
  truncation?: AgentContextTruncation | undefined
): string {
  const lines: string[] = [];
  lines.push('TMC_AGENT_CONTEXT v1');
  lines.push('MODE:REPO_PATCH');
  lines.push(`CONTEXT_MODE:${mode}`);
  lines.push('');
  lines.push(formatTmcProtocolBlock());
  lines.push('');

  if (truncation && (truncation.nodesOmitted > 0 || truncation.symbolsOmitted > 0 || truncation.filesOmitted > 0)) {
    lines.push('TRUNCATED:');
    if (truncation.nodesOmitted > 0) lines.push(`nodes=${truncation.nodesOmitted}`);
    if (truncation.symbolsOmitted > 0) lines.push(`symbols=${truncation.symbolsOmitted}`);
    if (truncation.filesOmitted > 0) lines.push(`files=${truncation.filesOmitted}`);
    lines.push(`reason=${truncation.reason}`);
    lines.push('');
  }

  if (mode === 'repair') {
    lines.push('FAIL:');
    lines.push('runner=vitest');
    lines.push('file=src/services/userService.test.ts');
    lines.push('case="getUserById throws when user missing"');
    lines.push('error="expected NotFoundError, received null"');
    if (target) lines.push(`target=${target.alias}`);
    lines.push('');
  } else {
    if (task) {
      lines.push('TASK:');
      lines.push(task);
      lines.push('');
    }
  }

  if (target) {
    lines.push('TARGET:');
    lines.push(`${target.alias} = ${target.file}::${target.signature}`);
    lines.push('');
  }

  if (files.length > 0) {
    lines.push('FILES:');
    for (const f of files) {
      lines.push(`${f.alias} = ${f.path}`);
    }
    lines.push('');
  }

  if (symbols.length > 0) {
    lines.push('SYMBOLS:');
    for (const s of symbols) {
      lines.push(`${s.alias} = ${s.signature}`);
    }
    lines.push('');
  }

  if (nodes.length > 0) {
    lines.push('NODES:');
    for (const n of nodes) {
      lines.push(`${n.alias} = ${n.description}`);
    }
    lines.push('');
  }

  if (mode === 'patch' || mode === 'repair' || mode === 'benchmark') {
    // Kept deliberately short. The map is ~80 tokens; a 600-token instruction
    // block does not make the model smarter, it only makes every turn cost more
    // than the map it describes.
    lines.push('PATCH:');
    lines.push('Answer with opcodes only. Never write target-language source.');
    lines.push('Use aliases exactly as listed above.');
    lines.push('');
    const firstNode = nodes[0];
    const exAlias = firstNode ? firstNode.alias : 'A1.F1.R1';
    const exFunc = firstNode ? firstNode.alias.split('.').slice(0, 2).join('.') : 'A1.F1';
    lines.push(`EDIT a node:   [${exAlias} expr=NEW_EXPR]`);
    lines.push(`ADD a guard:   [${exFunc} +IF1 cond=COND body="return X"]`);
    lines.push(`ADD a stmt:    [${exFunc} +STMT "stmt"]`);
    lines.push(`DELETE a node: (${exAlias})`);
    lines.push('CREATE a file: [+FILE path="x.py" lang="python" dsl="..."]');
    lines.push('  HTML: [+FILE path="site/index.html" lang="html" dsl="P=site\\nP1\\nP1.J=game.js\\nP2=canvas id:game"]');
    lines.push('  CSS:  [+FILE path="site/s.css" lang="css" dsl="S=site\\nS1=.hud\\nS1.P1=color:#fff"]');
    lines.push('  JS:   [+FILE path="site/game.js" lang="javascript" dsl="A=move\\nA1\\nA1.2=x:number\\nA5.1=x+1"]');
    lines.push('');
    lines.push('+FILE dsl, one opcode per line, separated by \\n:');
    lines.push('  A=name  A1  A1.2=p:type  A1.6=stmt  A4#1.1=n  A4#1.2=val');
    lines.push('  A3#1.1=cond  A3#1.2=stmt  A5.1=expr  B=name ...');
    lines.push('  types: n s b a v');
    lines.push('No loops/else/classes. If needed, answer NOOP: reason=...');
  } else if (mode === 'explain') {
    lines.push('EXPLAIN_PROTOCOL:');
    lines.push('Explain the functionality or purpose of the targeted symbols.');
    lines.push('Keep explanations token-efficient and focused on logic.');
  } else if (mode === 'summary') {
    lines.push('SUMMARY_PROTOCOL:');
    lines.push('Provide a concise summary of the files and symbols.');
  }

  return lines.join('\n').trim();
}

/**
 * Prompt for creating a new file from scratch.
 *
 * This is deliberately a separate, complete grammar card rather than a slice of
 * the patch prompt. Measured against the same model, the patch prompt left the
 * compact grammar underspecified, so the model burned ~1500 output tokens
 * deliberating about whether a construct was expressible and frequently hit the
 * token cap before emitting a patch at all.
 */
export function formatCreateContextText(task: string): string {
  const lines: string[] = [];

  lines.push('TMC_CREATE v1');
  lines.push('');
  lines.push('TASK:');
  lines.push(task);
  lines.push('');

  lines.push('OUTPUT FORMAT - follow exactly, output nothing else:');
  lines.push('```tmc');
  lines.push('+FILE path="<name>" lang="python|typescript"');
  lines.push('<one compact opcode per line>');
  lines.push('```');
  lines.push('The header line comes first, then one opcode per line, indented by two');
  lines.push('spaces. Do not put the opcodes inside a quoted dsl= string.');
  lines.push('');

  lines.push('COMPACT OPCODE GRAMMAR (complete - this is the whole language):');
  lines.push('  A=name            bind function name to alias A');
  lines.push('  A1                declare the function');
  lines.push('  A1.2=param:type   add a parameter (repeat for each)');
  lines.push('  A1.6=stmt         one statement');
  lines.push('  A4#1.1=name       declare a variable name');
  lines.push('  A4#1.2=value      set the variable value');
  lines.push('  A3#1.1=cond       if condition');
  lines.push('  A3#1.2=stmt       the single statement inside that if');
  lines.push('  A3#2.1=cond       a second independent if (not else-if)');
  lines.push('  A5.1=expr         return expression');
  lines.push('  @main=A          python: generate the __main__ guard');
  lines.push('  B=..., C=...      more functions in the same file');
  lines.push('');
  lines.push('NOT EXPRESSIBLE - do not attempt, do not reason about them:');
  lines.push('  loops (for/while), else/elif, classes, interfaces, imports,');
  lines.push('  type aliases, generators, async, raw source of any kind.');
  lines.push('  If the task needs one of these, reply with exactly:');
  lines.push('  NOOP: reason=<what is not expressible>');
  lines.push('');

  lines.push('WRONG - never write Python or TypeScript source, not even inside the');
  lines.push('fence. This is the single most common mistake:');
  lines.push('```tmc');
  lines.push('+FILE default_port.py');
  lines.push('def port_or_default(p):');
  lines.push('    return p if p > 0 else 8080');
  lines.push('```');
  lines.push('');

  lines.push('EXAMPLES (task -> exact answer):');
  lines.push('');
  lines.push('Task: Write a Python function add(a, b) that returns a + b.');
  lines.push('```tmc');
  lines.push('+FILE path="add.py" lang="python"');
  lines.push('  A=add');
  lines.push('  A1');
  lines.push('  A1.2=a:number');
  lines.push('  A1.2=b:number');
  lines.push('  A5.1=a+b');
  lines.push('```');
  lines.push('');
  lines.push('Task: Write a TypeScript function isPositive(n) returning true when n > 0.');
  lines.push('```tmc');
  lines.push('+FILE path="is_positive.ts" lang="typescript"');
  lines.push('  A=isPositive');
  lines.push('  A1');
  lines.push('  A1.2=n:number');
  lines.push('  A5.1=n>0');
  lines.push('```');
  lines.push('');
  lines.push('Task: Write a Python function clamp(v, lo, hi) clamping v into [lo, hi].');
  lines.push('```tmc');
  lines.push('+FILE path="clamp.py" lang="python"');
  lines.push('  A=clamp');
  lines.push('  A1');
  lines.push('  A1.2=v:number');
  lines.push('  A1.2=lo:number');
  lines.push('  A1.2=hi:number');
  lines.push('  A3#1.1=v < lo');
  lines.push('  A3#1.2=v = lo');
  lines.push('  A3#2.1=v > hi');
  lines.push('  A3#2.2=v = hi');
  lines.push('  A5.1=v');
  lines.push('```');
  lines.push('');
  lines.push('Task: Write a Python file with is_email(v) and is_even(n).');
  lines.push('```tmc');
  lines.push('+FILE path="validators.py" lang="python"');
  lines.push('  A=is_email');
  lines.push('  A1');
  lines.push('  A1.2=v:string');
  lines.push('  A5.1="@" in v');
  lines.push('  B=is_even');
  lines.push('  B1');
  lines.push('  B1.2=n:number');
  lines.push('  B5.1=n % 2 == 0');
  lines.push('```');
  lines.push('');

  lines.push('RULES:');
  lines.push('1. Output the fenced block first. No preamble, no reasoning, no');
  lines.push('   discussion of the grammar. Nothing after the closing fence.');
  lines.push('2. The header must be exactly: +FILE path="NAME" lang="LANG"');
  lines.push('   Both path= and lang= are required. Nothing else on that line.');
  lines.push('3. Every following line must be a compact opcode (A=..., A1, A1.2=...).');
  lines.push('   A literal " inside an opcode is fine; there is nothing to escape.');
  lines.push('4. Never write def/class/function/return/import. Compact opcodes only.');
  lines.push('5. Use the exact file name the task asks for in path=.');
  lines.push('6. Prefer the simplest opcode that expresses the intent.');
  lines.push('');

  return lines.join('\n');
}
