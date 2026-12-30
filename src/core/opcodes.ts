export type OpcodeId = 1 | 2 | 3;

export interface OpcodeDef {
  id: OpcodeId;
  name: string;
  keyword: string;
  description: string;
}

export const OPCODES: Record<string, OpcodeDef> = {
  fn: { id: 1, name: 'function', keyword: 'fn', description: 'Function declaration' },
  intf: { id: 2, name: 'interface', keyword: 'intf', description: 'Interface declaration' },
  type: { id: 3, name: 'typeAlias', keyword: 'type', description: 'Type alias declaration' },
};

export function getOpcodeDefByKeyword(keyword: string): OpcodeDef | undefined {
  return OPCODES[keyword];
}