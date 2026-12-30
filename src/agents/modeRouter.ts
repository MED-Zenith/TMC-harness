// Mode router: the model decides CODE vs CHAT by the first line of its output.
//   CODE: followed by a PATCH (opcode only) — handled by the TMC decoder.
//   CHAT: free-form reply — returned as-is, never touches the decoder.
export type ModelMode = 'code' | 'chat';

export function routeMode(rawOutput: string): { mode: ModelMode; body: string } {
  const trimmed = (rawOutput || '').trimStart();
  const m = trimmed.match(/^MODE\s*:\s*(CODE|CHAT)\s*\r?\n?/i);
  if (m) {
    return { mode: m[1]!.toUpperCase() === 'CODE' ? 'code' : 'chat', body: trimmed.slice(m[0].length).trim() };
  }
  // Legacy outputs without a MODE line: treat a PATCH header as code, anything
  // else as chat so old adapters keep working without breaking the decoder.
  if (/^PATCH\s*:?\s*\n/i.test(trimmed)) {
    return { mode: 'code', body: trimmed };
  }
  return { mode: 'chat', body: trimmed };
}
