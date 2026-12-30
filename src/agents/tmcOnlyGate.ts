import { parseAgentOutput } from './agentOutputParser.js';
import { parseOpcodePatch } from '../patch/opcodePatchParser.js';

// TMC-only gate: the model must produce a PATCH made of opcode lines only.
// Free-form code, prose, or a patch that does not parse is rejected here —
// nothing reaches the decoder/applier unless it is valid TMC.
export function assertTmcOnly(rawOutput: string): string {
  const trimmed = (rawOutput || '').trim();
  if (!/^PATCH\s*:?\s*\n/i.test(trimmed)) {
    throw new Error('TMC-only gate: output must start with a PATCH header');
  }
  const body = trimmed.replace(/^PATCH\s*:?\s*\n/i, '').trim();
  if (!body) {
    throw new Error('TMC-only gate: empty PATCH body');
  }
  const bodyLines = body.split('\n').map(l => l.trim()).filter(Boolean);
  if (bodyLines.some(l => !l.startsWith('[') && !l.startsWith('('))) {
    throw new Error('TMC-only gate: non-opcode lines present in raw output');
  }
  const parsed = parseAgentOutput(rawOutput);
  if (parsed.kind !== 'patch') {
    throw new Error(`TMC-only gate: model did not return a PATCH (kind=${parsed.kind})`);
  }
  const patch = parsed.patch.trim();
  const lines = patch.split('\n').map(l => l.trim()).filter(Boolean);
  if (lines.length === 0 || lines.some(l => !l.startsWith('[') && !l.startsWith('('))) {
    throw new Error('TMC-only gate: patch contains non-opcode lines');
  }
  const parsedPatch = parseOpcodePatch(patch);
  if (parsedPatch.diagnostics.some(d => d.severity === 'error')) {
    throw new Error(`TMC-only gate: opcode parse errors: ${parsedPatch.diagnostics.filter(d => d.severity === 'error').map(d => d.message).join('; ')}`);
  }
  return patch;
}
