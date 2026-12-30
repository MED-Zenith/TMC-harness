import type { ParsedAgentOutput } from './agentTypes.js';

export function parseAgentOutput(output: string): ParsedAgentOutput {
  const trimmed = (output || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    // Some providers wrap the answer in a reasoning envelope; the useful part
    // is the last fenced block.
    .replace(/^[\s\S]*?(?=```(?:tmc|typescript|javascript|python|py|ts|js)?\s*\n)/i, m =>
      m.includes('```') ? '' : m,
    )
    .trim();
  if (!trimmed) {
    return {
      kind: 'invalid',
      reason: 'Empty agent output'
    };
  }

  const lines = trimmed.split('\n').map(l => l.trim());

  // Prefer concrete PATCH payloads even if the model appends EXPLAIN/NOOP text.
  const tmcFenceRegex = /```tmc\s*\n([\s\S]*?)\n\s*```/;
  const tmcMatch = trimmed.match(tmcFenceRegex);
  if (tmcMatch && tmcMatch[1]) {
    return {
      kind: 'patch',
      patch: tmcMatch[1].trim()
    };
  }

  const generalFenceRegex = /```\s*\n([\s\S]*?)\n\s*```/;
  const generalMatch = trimmed.match(generalFenceRegex);
  if (generalMatch && generalMatch[1]) {
    const content = generalMatch[1].trim();
    if (content.startsWith('[') || content.startsWith('(')) {
      return {
        kind: 'patch',
        patch: content
      };
    }
  }

  // Models write the header with and without the colon ("PATCH" / "PATCH:").
  // Requiring the colon made a correct +FILE patch fall through to invalid,
  // because the un-stripped header stopped the payload from starting with +FILE.
  if (/^PATCH\s*:?\s*\n/i.test(trimmed)) {
    const noPrefix = trimmed.replace(/^PATCH\s*:?\s*\n/i, '').trim();
    const opcodeLines = extractOpcodeLines(noPrefix);
    if (opcodeLines.length > 0) {
      return { kind: 'patch', patch: opcodeLines.join('\n') };
    }
  }

  // Models also write the whole patch on one line with an equals sign:
  // `PATCH=[+FILE path="hud.html" ...]`. That is the same intent, so accept the
  // header instead of letting it hide the payload from every later check.
  const singleLinePatch = trimmed.match(/^PATCH\s*=\s*(\[[\s\S]+\])\s*$/i);
  if (singleLinePatch && singleLinePatch[1]) {
    return { kind: 'patch', patch: singleLinePatch[1].trim() };
  }

  // 1. Check for NOOP
  // Match "NOOP:" or "noop:" followed by space/newline and optionally "reason="
  const noopRegex = /^[*\s]*noop:?\s*(?:reason\s*=)?\s*([\s\S]+)$/i;
  const noopMatch = trimmed.match(noopRegex);
  if (noopMatch && noopMatch[1]) {
    return {
      kind: 'noop',
      reason: noopMatch[1].trim()
    };
  }

  // Also check if "noop" is present on a line
  const noopLine = lines.find(l => /^noop:?/i.test(l));
  if (noopLine) {
    const reasonPart = noopLine.replace(/^noop:?/i, '').replace(/^\s*reason\s*=\s*/i, '').trim();
    return {
      kind: 'noop',
      reason: reasonPart || 'No reason provided'
    };
  }

  // 2. Check for EXPLAIN
  const explainRegex = /^[*\s]*explain:?\s*(?:reason\s*=)?\s*([\s\S]+)$/i;
  const explainMatch = trimmed.match(explainRegex);
  if (explainMatch && explainMatch[1]) {
    return {
      kind: 'explain',
      reason: explainMatch[1].trim()
    };
  }

  const explainLine = lines.find(l => /^explain:?/i.test(l));
  if (explainLine) {
    const reasonPart = explainLine.replace(/^explain:?/i, '').replace(/^\s*reason\s*=\s*/i, '').trim();
    return {
      kind: 'explain',
      reason: reasonPart || 'No reason provided'
    };
  }

  // 4. Rejections (Full TS/JS source code or conversational phrases indicating full rewrite)
  const lowercase = trimmed.toLowerCase();
  if (
    lowercase.includes('here is the full updated file') ||
    lowercase.includes('i changed the code directly') ||
    lowercase.includes('full updated file')
  ) {
    return {
      kind: 'invalid',
      reason: 'INVALID_AGENT_OUTPUT\nreason: full source output is not allowed\nhint: return opcode patch only'
    };
  }

  if (trimmed.includes('```typescript') || trimmed.includes('```javascript') || trimmed.includes('```python') || trimmed.includes('```py') || trimmed.includes('```js') || trimmed.includes('```ts')) {
    return {
      kind: 'invalid',
      reason: 'INVALID_AGENT_OUTPUT\nreason: full source output is not allowed\nhint: return opcode patch only'
    };
  }

  // If there are signs of full source files without any opcode brackets, reject it.
  const hasTsKeywords = /(?:^|\s)(export\s+)?(function|class|interface|const|let|var|import)\b/.test(trimmed);
  const hasPythonKeywords = /(?:^|\s)(def|class|import|from)\s+\w+/.test(trimmed);
  // Insert opcodes start with a plus (`[+FILE ...]`, `[A.F1 +IF1 ...]`), which the
  // plain alias patterns do not cover. Without this, a correct web-DSL patch was
  // rejected as "full source" because its `class:panel` attribute tripped the
  // keyword heuristic while the opcode itself went unrecognised.
  const hasOpcodes = /\[[A-Za-z0-9_.]+\s+[^\]]+\]/.test(trimmed) || /\[[A-Za-z0-9_.]+\.[A-Za-z0-9_.]+\s*[^\]]*\]/.test(trimmed) || /\([A-Za-z0-9_.]+\)/.test(trimmed) || /\[\+[A-Z]/.test(trimmed);

  if ((hasTsKeywords || hasPythonKeywords) && !hasOpcodes) {
    return {
      kind: 'invalid',
      reason: 'INVALID_AGENT_OUTPUT\nreason: full source output is not allowed\nhint: return opcode patch only'
    };
  }

  // 5. Raw opcode list (either in PATCH: block or just as text)
  // Strip "PATCH:" label if present
  // Strip a leading PATCH header, with or without the colon, so the payload can be
  // recognised (notably a bare +FILE, which is not bracket-delimited).
  const cleanText = trimmed.replace(/^PATCH\s*:?[ \t]*\r?\n/i, '').trim();

  // Block-form +FILE: a header line followed by indented compact opcodes. The
  // model writes this without brackets or a fence often enough that recognising
  // it here is the difference between a new file and a rejected turn.
  if (/^\s*\+FILE\b/.test(cleanText)) {
    return { kind: 'patch', patch: cleanText };
  }

  // If there are opcodes, extract them
  if (cleanText.startsWith('[') || cleanText.startsWith('(') || hasOpcodes) {
    // Extract only lines containing [ or (
    const opcodeLines = extractOpcodeLines(cleanText);
    
    if (opcodeLines.length > 0) {
      return {
        kind: 'patch',
        patch: opcodeLines.join('\n')
      };
    }
  }

  return {
    kind: 'invalid',
    reason: 'Could not parse output as an opcode patch or explain/noop'
  };
}

function extractOpcodeLines(text: string): string[] {
  return text
    .split('\n')
    .map(l => l.trim())
    .filter(l => l.startsWith('[') || l.startsWith('('));
}
