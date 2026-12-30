import type { AgentRepoIndex, AgentFileEntry, AgentSymbolEntry, AgentNodeEntry } from '../indexer/agentAliasTypes.js';

export interface SelectedElements {
  files: AgentFileEntry[];
  symbols: AgentSymbolEntry[];
  nodes: AgentNodeEntry[];
}

export function selectRelevantElements(
  repoIndex: AgentRepoIndex,
  task?: string,
  target?: string
): SelectedElements {
  const selectedFiles = new Map<string, AgentFileEntry>();
  const selectedSymbols = new Map<string, AgentSymbolEntry>();
  const selectedNodes = new Map<string, AgentNodeEntry>();

  const activeFiles = repoIndex.files.filter(f => f.status === 'active');
  const activeSymbols = repoIndex.symbols.filter(s => s.status === 'active');
  const activeNodes = repoIndex.nodes.filter(n => n.status === 'active');

  // ── 1. Target-based selection ──────────────────────────────────────────
  if (target) {
    const parts = target.split('.');
    
    if (parts.length === 1) {
      // File alias targeted, e.g. "A"
      const file = activeFiles.find(f => f.alias === target);
      if (file) {
        selectedFiles.set(file.alias, file);
        // Include all symbols in this file
        for (const s of activeSymbols) {
          if (s.fileAlias === file.alias) {
            selectedSymbols.set(s.alias, s);
          }
        }
        // Include all nodes in this file
        for (const n of activeNodes) {
          if (n.alias.startsWith(file.alias + '.')) {
            selectedNodes.set(n.alias, n);
          }
        }
      }
    } else if (parts.length === 2) {
      // Symbol alias targeted, e.g. "A.F1"
      const sym = activeSymbols.find(s => s.alias === target);
      if (sym) {
        selectedSymbols.set(sym.alias, sym);
        const file = activeFiles.find(f => f.alias === sym.fileAlias);
        if (file) selectedFiles.set(file.alias, file);
        // Include all child nodes of this symbol
        for (const n of activeNodes) {
          if (n.parentAlias === sym.alias) {
            selectedNodes.set(n.alias, n);
          }
        }
      }
    } else if (parts.length === 3) {
      // Node alias targeted, e.g. "A.F1.R1"
      const node = activeNodes.find(n => n.alias === target);
      if (node) {
        selectedNodes.set(node.alias, node);
        const sym = activeSymbols.find(s => s.alias === node.parentAlias);
        if (sym) {
          selectedSymbols.set(sym.alias, sym);
          const file = activeFiles.find(f => f.alias === sym.fileAlias);
          if (file) selectedFiles.set(file.alias, file);
        }
      }
    }
    
    return {
      files: Array.from(selectedFiles.values()),
      symbols: Array.from(selectedSymbols.values()),
      nodes: Array.from(selectedNodes.values()),
    };
  }

  // ── 2. Task-based selection ─────────────────────────────────────────────
  if (task) {
    const taskLower = task.toLowerCase();

    // Check symbol name references in task
    for (const sym of activeSymbols) {
      if (symbolNameMatchesText(sym.name, task)) {
        selectedSymbols.set(sym.alias, sym);
        
        // Include the file it belongs to
        const file = activeFiles.find(f => f.alias === sym.fileAlias);
        if (file) selectedFiles.set(file.alias, file);

        // Include all child nodes of this symbol
        for (const n of activeNodes) {
          if (n.parentAlias === sym.alias) {
            selectedNodes.set(n.alias, n);
          }
        }
      }
    }

    // Check file path references in task
    for (const file of activeFiles) {
      const fileName = file.path.split('/').pop() || '';
      if (fileName && taskLower.includes(fileName.toLowerCase())) {
        selectedFiles.set(file.alias, file);
        
        // Include symbols in this file
        for (const s of activeSymbols) {
          if (s.fileAlias === file.alias) {
            selectedSymbols.set(s.alias, s);
          }
        }
      }
    }

    const languageExtensions = getLanguageExtensionsFromTask(task);
    if (languageExtensions.size > 0) {
      for (const file of activeFiles) {
        const ext = file.path.toLowerCase().split('.').pop();
        if (!ext || !languageExtensions.has(`.${ext}`)) continue;

        selectedFiles.set(file.alias, file);
        for (const s of activeSymbols) {
          if (s.fileAlias === file.alias) {
            selectedSymbols.set(s.alias, s);
          }
        }
        for (const n of activeNodes) {
          if (n.alias.startsWith(file.alias + '.')) {
            selectedNodes.set(n.alias, n);
          }
        }
      }
    }
  }

  // If nothing matched, default to first active file, its symbols & nodes to avoid empty context
  if (selectedFiles.size === 0 && selectedSymbols.size === 0 && activeFiles.length > 0) {
    const defaultFile = activeFiles[0]!;
    selectedFiles.set(defaultFile.alias, defaultFile);
    for (const s of activeSymbols) {
      if (s.fileAlias === defaultFile.alias) {
        selectedSymbols.set(s.alias, s);
        for (const n of activeNodes) {
          if (n.parentAlias === s.alias) {
            selectedNodes.set(n.alias, n);
          }
        }
      }
    }
  }

  return {
    files: Array.from(selectedFiles.values()),
    symbols: Array.from(selectedSymbols.values()),
    nodes: Array.from(selectedNodes.values()),
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function symbolNameMatchesText(name: string | undefined, text: string): boolean {
  const trimmedName = name?.trim();
  if (!trimmedName) return false;

  if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(trimmedName)) {
    const escaped = escapeRegExp(trimmedName);
    return new RegExp(`(^|[^A-Za-z0-9_$])${escaped}($|[^A-Za-z0-9_$])`, 'i').test(text);
  }

  return text.toLowerCase().includes(trimmedName.toLowerCase());
}

function hasTaskWord(text: string, word: string): boolean {
  return new RegExp(`(^|[^A-Za-z0-9_$])${escapeRegExp(word)}($|[^A-Za-z0-9_$])`, 'i').test(text);
}

function getLanguageExtensionsFromTask(task: string): Set<string> {
  const extensions = new Set<string>();

  if (hasTaskWord(task, 'typescript') || hasTaskWord(task, 'ts') || hasTaskWord(task, 'tsx')) {
    extensions.add('.ts');
    extensions.add('.tsx');
  }
  if (hasTaskWord(task, 'javascript') || hasTaskWord(task, 'js') || hasTaskWord(task, 'jsx')) {
    extensions.add('.js');
    extensions.add('.jsx');
  }
  if (hasTaskWord(task, 'html') || hasTaskWord(task, 'html5')) {
    extensions.add('.html');
    extensions.add('.htm');
  }
  if (hasTaskWord(task, 'css')) {
    extensions.add('.css');
  }
  if (hasTaskWord(task, 'python') || hasTaskWord(task, 'py')) {
    extensions.add('.py');
  }

  return extensions;
}
