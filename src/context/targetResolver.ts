import type { AgentRepoIndex, AgentSymbolEntry } from '../indexer/agentAliasTypes.js';

export interface ResolvedTarget {
  alias: string;
  file: string;
  kind: 'function' | 'interface' | 'type' | 'class' | 'html-element' | 'css-rule' | 'variable';
  name: string;
  signature: string;
}

export interface AmbiguousTargetError {
  code: 'AMBIGUOUS_TARGET';
  message: string;
  candidates: string[];
}

export function resolveTarget(
  repoIndex: AgentRepoIndex,
  options: {
    target?: string | undefined;
    task?: string | undefined;
    testCase?: string | undefined;
    file?: string | undefined;
  }
): { target?: ResolvedTarget | undefined; error?: AmbiguousTargetError | undefined } {
  const activeFiles = repoIndex.files.filter(f => f.status === 'active');
  const activeSymbols = repoIndex.symbols.filter(s => s.status === 'active');

  // Helper to map symbol to resolved structure
  const toResolved = (sym: AgentSymbolEntry): ResolvedTarget => {
    const fileEntry = activeFiles.find(f => f.alias === sym.fileAlias);
    return {
      alias: sym.alias,
      file: fileEntry?.path ?? '',
      kind: sym.kind,
      name: sym.name,
      signature: sym.signature,
    };
  };

  // 1. If user passed specific alias like A.F1 or A
  if (options.target && options.target.includes('.')) {
    const sym = activeSymbols.find(s => s.alias === options.target);
    if (sym) {
      return { target: toResolved(sym) };
    }
  }

  // Determine potential name query to search for
  let queryName: string | undefined = options.target;

  // 2. If target is a simple name like "getUserById"
  if (queryName && !queryName.includes('.')) {
    const matches = activeSymbols.filter(s => s.name.toLowerCase() === queryName!.toLowerCase());
    if (matches.length === 1) {
      return { target: toResolved(matches[0]!) };
    }
    if (matches.length > 1) {
      return buildAmbiguousError(queryName, matches, repoIndex);
    }
  }

  // 3. Search task text for symbol names
  //
  // A task that asks for a NEW file has no edit target at all, and the words in it
  // must not be mistaken for one: creating hud.html in a repository that happens
  // to contain a variable named `html` used to die as AMBIGUOUS_TARGET before the
  // provider was ever called. The run already supports a missing target
  // ("target: unknown"), so creation tasks skip the guesswork entirely.
  const CREATION_TASK = /\b(create|new|add|generate)\b[^.]{0,40}\b(file|page|module|component|document|stylesheet|script)\b/i;
  if (options.task && !CREATION_TASK.test(options.task)) {
    const matches = activeSymbols.filter(s => symbolNameMatchesText(s.name, options.task!));
    if (matches.length === 1) {
      return { target: toResolved(matches[0]!) };
    }
    if (matches.length > 1) {
      const fileScopedMatches = narrowMatchesByMentionedFile(matches, activeFiles, options.task);
      if (fileScopedMatches.length === 1) {
        return { target: toResolved(fileScopedMatches[0]!) };
      }
      if (fileScopedMatches.length > 1) {
        return buildAmbiguousError(options.task, fileScopedMatches, repoIndex);
      }

      // Find exact word matches if possible to reduce ambiguity
      const exactWordMatches = matches.filter(s => {
        return symbolNameMatchesText(s.name, options.task!);
      });
      if (exactWordMatches.length === 1) {
        return { target: toResolved(exactWordMatches[0]!) };
      }
      return buildAmbiguousError(options.task, matches, repoIndex);
    }
  }

  // 4. Search testCase text
  if (options.testCase) {
    const matches = activeSymbols.filter(s => symbolNameMatchesText(s.name, options.testCase!));
    if (matches.length === 1) {
      return { target: toResolved(matches[0]!) };
    }
    if (matches.length > 1) {
      return buildAmbiguousError(options.testCase, matches, repoIndex);
    }
  }

  // 5. Search file path/stack trace
  if (options.file) {
    const normFile = options.file.split(/[\\/]/).join('/');
    const matchingFile = activeFiles.find(f => normFile.includes(f.path) || f.path.includes(normFile));
    if (matchingFile) {
      const fileSymbols = activeSymbols.filter(s => s.fileAlias === matchingFile.alias && s.kind === 'function');
      if (fileSymbols.length === 1) {
        return { target: toResolved(fileSymbols[0]!) };
      }
    }
  }

  return {};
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

function narrowMatchesByMentionedFile(
  matches: AgentSymbolEntry[],
  files: AgentRepoIndex['files'],
  text: string,
): AgentSymbolEntry[] {
  const mentionedFileAliases = new Set<string>();
  const normalisedText = text.toLowerCase().split(/[\\/]/).join('/');

  for (const file of files) {
    const filePath = file.path.toLowerCase().split(/[\\/]/).join('/');
    const fileName = filePath.split('/').pop();

    if (normalisedText.includes(filePath) || (fileName && normalisedText.includes(fileName))) {
      mentionedFileAliases.add(file.alias);
    }
  }

  if (mentionedFileAliases.size === 0) {
    return [];
  }

  return matches.filter(match => mentionedFileAliases.has(match.fileAlias));
}

function buildAmbiguousError(
  name: string,
  matches: AgentSymbolEntry[],
  repoIndex: AgentRepoIndex
): { error: AmbiguousTargetError } {
  const candidates: string[] = [];
  for (const m of matches) {
    const file = repoIndex.files.find(f => f.alias === m.fileAlias);
    candidates.push(`${m.alias} = ${file?.path ?? ''}::${m.signature}`);
  }

  const message = `AMBIGUOUS_TARGET
name: ${name}

candidates:
${candidates.join('\n')}

hint:
Use --target ${matches[0]!.alias} or --target ${matches[1]!.alias}`;

  return {
    error: {
      code: 'AMBIGUOUS_TARGET',
      message,
      candidates,
    },
  };
}
