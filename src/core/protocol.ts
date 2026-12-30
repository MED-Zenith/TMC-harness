export const TMC_PROTOCOL_ID = 'TMC:v0.1';
export const TMC_PROTOCOL_MODE = 'DSL_ONLY';

export const TMC_PROTOCOL_FLAGS = [
  'NO_FULL_CODE',
  'USE_REPO_INDEX',
  'USE_ALIASES',
  'PATCH=[]',
  'DELETE=()',
  'NO_EXPLANATION',
] as const;

export const TMC_PROTOCOL_PRINCIPLES = [
  'LLM_WRITES_INTENT',
  'COMPILER_WRITES_CODE',
] as const;

export const TMC_PROTOCOL_TEXT_LINES = [
  TMC_PROTOCOL_ID,
  `MODE:${TMC_PROTOCOL_MODE}`,
  ...TMC_PROTOCOL_FLAGS,
  ...TMC_PROTOCOL_PRINCIPLES,
] as const;

export function formatTmcProtocolBlock(): string {
  return ['[TMC_PROTOCOL]', ...TMC_PROTOCOL_TEXT_LINES].join('\n');
}
