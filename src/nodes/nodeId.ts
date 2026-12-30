export type NodeKind = 'fn' | 'intf' | 'type' | 'var' | 'file' | 'class';

export function computeNodeId(kind: NodeKind, name: string): string {
  return `${kind}:${name}`;
}
