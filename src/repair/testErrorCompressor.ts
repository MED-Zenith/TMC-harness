import type { CompressedTestError, RepairRunnerType } from './repairTypes.js';
import type { AgentRepoIndex } from '../indexer/agentAliasTypes.js';

export function compressTestError(
  output: string,
  repoIndex?: AgentRepoIndex | null
): CompressedTestError {
  let runner: RepairRunnerType = 'generic';
  let file: string | undefined;
  let testCase: string | undefined;
  let message = '';
  let expected: string | undefined;
  let received: string | undefined;
  let stackTop: string | undefined;

  const lines = output.split('\n').map(l => l.trim()).filter(l => l.length > 0);

  // ── Heuristics to detect runner & parse details ────────────────────────
  if (output.includes('vitest') || output.includes('vitest run') || output.includes('AssertionError: expected')) {
    runner = 'vitest';
    // Look for lines like "FAIL src/...test.ts > ..."
    const failLine = lines.find(l => l.startsWith('FAIL ') || l.includes('FAIL '));
    if (failLine) {
      const cleaned = failLine.replace(/FAIL\s+/, '').trim();
      const parts = cleaned.split(' > ');
      file = parts[0]?.trim();
      if (parts.length > 1) {
        testCase = parts.slice(1).join(' > ').trim();
      }
    }
    
    // Parse AssertionError: expected ... to be ... or similar
    const assertLine = lines.find(l => l.includes('AssertionError:'));
    if (assertLine) {
      message = assertLine;
      const expectedMatch = assertLine.match(/expected\s+([^\s]+)\s+to/i) || assertLine.match(/expected\s+([^\s]+)/i);
      const receivedMatch = assertLine.match(/received\s+([^\s]+)/i) || assertLine.match(/to\s+be\s+([^\s]+)/i);
      if (expectedMatch) expected = expectedMatch[1];
      if (receivedMatch) received = receivedMatch[1];
    } else {
      // General error capture
      const errLine = lines.find(l => l.toLowerCase().includes('error:'));
      if (errLine) message = errLine;
    }
  } else if (output.includes('jest') || output.includes('●') || (output.includes('Expected:') && output.includes('Received:'))) {
    runner = 'jest';
    const failLine = lines.find(l => l.includes('FAIL') && l.includes('.test.'));
    if (failLine) {
      const match = failLine.match(/FAIL\s+([^\s]+)/);
      if (match) file = match[1];
    } else {
      // Look for any line with FAIL
      const anyFail = lines.find(l => l.includes('FAIL'));
      if (anyFail) {
        const match = anyFail.match(/FAIL\s+([^\s]+)/);
        if (match) file = match[1];
      }
    }
    const expectLine = lines.find(l => l.includes('Expected:'));
    const receivedLine = lines.find(l => l.includes('Received:'));
    if (expectLine) expected = expectLine.replace('Expected:', '').trim();
    if (receivedLine) received = receivedLine.replace('Received:', '').trim();
    
    // Extract test case from "●" line: "● getUserById › throws when user missing"
    const caseLine = lines.find(l => l.includes('●'));
    if (caseLine) {
      testCase = caseLine.replace('●', '').trim();
    }

    message = lines.find(l => l.toLowerCase().includes('error')) ?? 'Test failed';
  } else if (output.includes('tsc') || output.includes('error TS')) {
    runner = 'tsc';
    // e.g., "src/index.ts(26,1): error TS2308: ..."
    const errorLine = lines.find(l => l.includes('error TS'));
    if (errorLine) {
      message = errorLine;
      const match = errorLine.match(/^([^(\s]+)\((\d+),(\d+)\):/);
      if (match) file = match[1];
    }
  } else if (output.includes('eslint') || output.includes('error  ')) {
    runner = 'eslint';
    const errorLine = lines.find(l => l.includes('error  '));
    if (errorLine) {
      message = errorLine;
    }
  }

  // Fallback if no runner is matched or message is empty
  if (!message && lines.length > 0) {
    message = lines.find(l => l.toLowerCase().includes('error') || l.toLowerCase().includes('fail')) ?? lines[0] ?? 'Execution failed';
  }

  // Pick top of stack
  const stackLine = lines.find(l => l.startsWith('at ') || l.includes('    at '));
  if (stackLine) {
    stackTop = stackLine.trim();
  }

  // ── Alias Resolution Heuristics ─────────────────────────────────────────
  let likelyTargetAlias: string | undefined;
  const relatedAliases: string[] = [];

  if (repoIndex) {
    const activeFiles = repoIndex.files.filter(f => f.status === 'active');
    const activeSymbols = repoIndex.symbols.filter(s => s.status === 'active');
    const activeNodes = repoIndex.nodes.filter(n => n.status === 'active');

    // 1. Check testCase/message for function names
    for (const sym of activeSymbols) {
      if (sym.kind === 'function') {
        const hasFnName = (testCase && testCase.includes(sym.name)) || (message && message.includes(sym.name));
        if (hasFnName) {
          likelyTargetAlias = sym.alias;
          break;
        }
      }
    }

    // 2. Match error class names / type names in message/output
    for (const sym of activeSymbols) {
      if (sym.kind === 'class' || sym.kind === 'type' || sym.kind === 'interface') {
        if (message && message.includes(sym.name)) {
          relatedAliases.push(sym.alias);
        }
      }
    }

    // 3. Fallback: match file path from stack trace / error file
    if (!likelyTargetAlias && file) {
      const normFile = file.split(/\/|\\/).join('/');
      const matchingFile = activeFiles.find(f => normFile.includes(f.path) || f.path.includes(normFile));
      if (matchingFile) {
        // If file found, find first function in it
        const firstFunc = activeSymbols.find(s => s.fileAlias === matchingFile.alias && s.kind === 'function');
        if (firstFunc) {
          likelyTargetAlias = firstFunc.alias;
        }
      }
    }

    // 4. If we have a target function, add its key nodes as related
    if (likelyTargetAlias) {
      const targetSym = activeSymbols.find(s => s.alias === likelyTargetAlias);
      if (targetSym) {
        const childNodes = activeNodes.filter(n => n.parentAlias === targetSym.alias);
        for (const n of childNodes) {
          relatedAliases.push(n.alias);
        }
      }
    }
  }

  // Clean duplicates in relatedAliases
  const uniqueRelated = Array.from(new Set(relatedAliases));

  return {
    runner,
    file,
    testCase,
    message,
    expected,
    received,
    stackTop,
    likelyTargetAlias,
    relatedAliases: uniqueRelated,
    severity: 'error',
  };
}
