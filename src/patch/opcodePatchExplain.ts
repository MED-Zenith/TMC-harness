import type { OpcodePatchPlan } from './opcodePatchTypes.js';
import type { InsertNodePatch, UpdateNodePatch, DeleteNodePatch, CreateFilePatch } from './opcodePatchTypes.js';

/**
 * Generate human+LLM readable explain text for a list of planned patch operations.
 * Used by `tmc patch --opcode ... --explain`
 */
export function buildExplainText(plans: OpcodePatchPlan[]): string {
  const lines: string[] = ['TMC_OPCODE_PATCH_EXPLAIN v1', ''];

  for (const plan of plans) {
    const { patch, filePath, functionName, risk } = plan;

    if (patch.kind === 'update_node') {
      const p = patch as UpdateNodePatch;
      lines.push(`MODIFY ${patch.target}`);
      lines.push(`file: ${filePath}`);
      lines.push(`function: ${functionName}`);

      if (p.changes['expr'] !== undefined) {
        lines.push(`kind: return`);
        lines.push(`change: expression → ${p.changes['expr']}`);
      } else if (p.changes['init'] !== undefined) {
        lines.push(`kind: loop`);
        lines.push(`change: init → ${p.changes['init']}`);
      } else {
        for (const [k, v] of Object.entries(p.changes)) {
          lines.push(`change: ${k} → ${v}`);
        }
      }
      lines.push(`risk: ${risk}`);
      lines.push('');
    }

    if (patch.kind === 'insert_node') {
      const p = patch as InsertNodePatch;
      lines.push(`INSERT ${p.nodeKind.toUpperCase()} INTO ${patch.target}`);
      lines.push(`file: ${filePath}`);
      lines.push(`function: ${functionName}`);
      if (p.nodeKind === 'return') {
        lines.push(`expression: ${p.fields['expr'] ?? '(none)'}`);
      } else {
        lines.push(`condition: ${p.fields['cond'] ?? '(none)'}`);
        lines.push(`body: ${p.fields['body'] ?? '(none)'}`);
      }
      lines.push(`risk: ${risk}`);
      lines.push('');
    }

    if (patch.kind === 'delete_node') {
      const p = patch as DeleteNodePatch;
      lines.push(`DELETE ${p.target}`);
      lines.push(`file: ${filePath}`);
      lines.push(`function: ${functionName}`);
      lines.push(`risk: ${risk}`);
      lines.push('');
    }

    if (patch.kind === 'update_function') {
      lines.push(`MODIFY FUNCTION ${patch.target}`);
      lines.push(`file: ${filePath}`);
      lines.push(`function: ${functionName}`);
      for (const [k, v] of Object.entries((patch as any).changes ?? {})) {
        lines.push(`change: ${String(k)} → ${String(v)}`);
      }
      lines.push(`risk: ${risk}`);
      lines.push('');
    }

    if (patch.kind === 'insert_statement') {
      lines.push(`INSERT STATEMENT INTO ${patch.target}`);
      lines.push(`file: ${filePath}`);
      lines.push(`function: ${functionName}`);
      lines.push(`statement: ${(patch as any).statement}`);
      lines.push(`risk: ${risk}`);
      lines.push('');
    }

    if (patch.kind === 'create_file') {
      const p = patch as CreateFilePatch;
      lines.push(`CREATE FILE ${p.path}`);
      lines.push(`file: ${filePath}`);
      lines.push(`lang: ${p.lang}`);
      lines.push(`dslBytes: ${Buffer.byteLength(p.dsl, 'utf-8')}`);
      lines.push(`risk: ${risk}`);
      lines.push('');
    }
  }

  return lines.join('\n');
}
