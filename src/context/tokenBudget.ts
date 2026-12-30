import { estimateTokens } from './tokenEstimate.js';
import { formatContextText } from './contextFormatter.js';
import type { FormattedTarget } from './contextFormatter.js';
import type {
  AgentContextMode,
  AgentContextFile,
  AgentContextSymbol,
  AgentContextNode,
  AgentContextTruncation,
} from './agentContextTypes.js';

export interface BudgetResult {
  files: AgentContextFile[];
  symbols: AgentContextSymbol[];
  nodes: AgentContextNode[];
  truncation?: AgentContextTruncation | undefined;
  estimatedTokens: number;
}

export function enforceTokenBudget(
  mode: AgentContextMode,
  initialFiles: AgentContextFile[],
  initialSymbols: AgentContextSymbol[],
  initialNodes: AgentContextNode[],
  maxInputTokens: number,
  task?: string,
  target?: FormattedTarget | undefined
): BudgetResult {
  let files = [...initialFiles];
  let symbols = [...initialSymbols];
  let nodes = [...initialNodes];

  let nodesOmitted = 0;
  let symbolsOmitted = 0;
  let filesOmitted = 0;

  // Truncation loop
  while (true) {
    const truncation: AgentContextTruncation | undefined =
      (nodesOmitted > 0 || symbolsOmitted > 0 || filesOmitted > 0)
        ? { nodesOmitted, symbolsOmitted, filesOmitted, reason: 'max_input_tokens' }
        : undefined;

    const text = formatContextText(mode, files, symbols, nodes, task, target, truncation);
    const tokens = estimateTokens(text);

    if (tokens <= maxInputTokens) {
      return { files, symbols, nodes, truncation, estimatedTokens: tokens };
    }

    // Budget exceeded, decide what to truncate next
    if (nodes.length > 0) {
      nodes.pop();
      nodesOmitted++;
    } else if (symbols.length > 0) {
      symbols.pop();
      symbolsOmitted++;
    } else if (files.length > 0) {
      files.pop();
      filesOmitted++;
    } else {
      // Nothing left to truncate, return whatever is left (task/contract are never truncated)
      return { files, symbols, nodes, truncation, estimatedTokens: tokens };
    }
  }
}
