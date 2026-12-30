import type { Diagnostic } from '../core/diagnostics.js';
import type { TmcFunctionBodyItem, TmcFunctionNode, TmcParameter, TmcProgram } from '../core/tmcTypes.js';

interface CompactFunctionDraft {
  alias: string;
  name: string;
  parameters: TmcParameter[];
  returnType?: string;
  declared: boolean;
  bodyItems: CompactBodyItem[];
  variables: Map<string, CompactVariableDraft>;
  ifs: Map<string, CompactIfDraft>;
  fors: Map<string, CompactForDraft>;
}

interface CompactForDraft {
  order: number;
  init?: string;
  condition?: string;
  update?: string;
  body: { order: number; text: string }[];
}

interface CompactBodyItem {
  order: number;
  getItem: () => TmcFunctionBodyItem | null;
}

interface CompactVariableDraft {
  order: number;
  name?: string;
  value?: string;
  varType?: string;
  kind?: string;
}

interface CompactIfDraft {
  order: number;
  cond?: string;
  body?: string;
  elseBody?: string;
}

/**
 * v4 short type dictionary: n=number, s=string, b=boolean, i=int, v=void.
 * Long forms (number, string, boolean, int, void, any, f64, str, ...) pass through untouched.
 * Generics/subscripts are reduced element-wise: `list[n]` -> `list[number]`.
 */
export const SHORT_TYPE_MAP: Record<string, string> = {
  n: 'number',
  s: 'string',
  b: 'boolean',
  i: 'int',
  v: 'void',
  a: 'any',
};

export function normalizeShortType(t: string): string {
  const s = t.trim();
  const direct = SHORT_TYPE_MAP[s];
  if (direct) return direct;
  const generic = /^([A-Za-z_$][\w$]*)(\[|<)(.*)(\]|>)$/.exec(s);
  if (generic) {
    const inner = generic[3]!.split(',').map(x => normalizeShortType(x)).join(',');
    return `${normalizeShortType(generic[1]!)}${generic[2]}${inner}${generic[4]}`;
  }
  return s;
}

/**
 * Strip a leading v4 compact header line from a DSL body:
 *   `+F A1`                -> header { alias: 'A1' }   (no path/lang: resolved from the map)
 *   `+F NEW ph="x.ts" lg="ts"` -> header { newFile: { path: 'x.ts', lang: 'ts' } }
 *   `+FILE path="..." lang="..."` (v3) is returned unchanged (legacy path).
 * Returns the body without the header and an optional info object.
 */
export function splitCompactHeader(source: string): { body: string; alias?: string; newFile?: { path: string; lang: string }; numberedFile?: string } {
  const lines = source.replace(/^\uFEFF/, '').split(/\r?\n/);
  const firstIdx = lines.findIndex(l => l.trim().length > 0);
  if (firstIdx < 0) return { body: source };
  const first = lines[firstIdx]!.trim();
  // v5: +F <folder-number>/<file name>.<ext>  (e.g. +F 1/orderService.ts) — path resolved by the map
  const numMatch = /^\+F\s+(\d+)\/([A-Za-z0-9_.\-/]+)$/.exec(first);
  if (numMatch) {
    lines.splice(firstIdx, 1);
    return { body: lines.join('\n'), numberedFile: `${numMatch[1]}/${numMatch[2]}` };
  }
  // v5: +F NEW 1/orderService.ts  /  +F NEW ph=... lg=...
  if (/^\+F\s+NEW\s/.test(first)) {
    const rest = first.replace(/^\+F\s+NEW\s*/, '').trim();
    const numbered = /^(\d+\/[A-Za-z0-9_.\-/]+)$/.exec(rest);
    if (numbered) {
      lines.splice(firstIdx, 1);
      return { body: lines.join('\n'), newFile: { path: numbered[1]!, lang: '' } };
    }
  }
  // +F NEW ph="..." lg="py"   -> new file (no map alias)
  if (/^\+F\s+NEW\b/.test(first)) {
    const rest = first.replace(/^\+F\s+NEW\s*/, '');
    const ph = /(?:ph|path)="([^"]+)"/.exec(rest)?.[1] ?? /(?:ph|path)=(\S+)/.exec(rest)?.[1];
    const lg = /(?:lg|lang)="?([A-Za-z0-9]+)"?/.exec(rest)?.[1] ?? '';
    lines.splice(firstIdx, 1);
    return { body: lines.join('\n'), newFile: { path: ph ?? '', lang: lg } };
  }
  // +F <ALIAS>   (ALIAS: A1, A9, B1, Z9, AA1, ... or legacy single letter A)
  const m = /^\+F\s+([A-Za-z][A-Z0-9]*)(?:\s+(.*))?$/.exec(first);
  if (m) {
    const alias = m[1]!;
    const rest = (m[2] ?? '').trim();
    if (/^[A-Za-z][A-Z0-9]*$/.test(alias)) {
      const ph = /(?:ph|path)="([^"]+)"/.exec(rest)?.[1];
      const lg = /(?:lg|lang)="?([A-Za-z0-9]+)"?/.exec(rest)?.[1];
      lines.splice(firstIdx, 1);
      if (ph) return { body: lines.join('\n'), alias, newFile: { path: ph, lang: lg ?? '' } };
      return { body: lines.join('\n'), alias };
    }
  }
  return { body: source };
}

export function isCompactOpcodeDsl(source: string): boolean {
  const lines = meaningfulLines(source);
  return lines.some(line => /^[A-Z][A-Z0-9]*=/.test(line))
    || lines.some(line => /^[A-Z][A-Z0-9]*1(?:$|\.)/.test(line))
    || lines.some(line => /^[A-Z][A-Z0-9]*[234](?:#\d+)?\./.test(line))
    || lines.some(line => /^@main=/.test(line))
    || lines.some(line => /^[A-Z][A-Z0-9]*5\.1=/.test(line));
}

export function parseCompactOpcodeDsl(source: string): TmcProgram {
  const diagnostics: Diagnostic[] = [];
  const drafts = new Map<string, CompactFunctionDraft>();
  const aliasNames = new Map<string, string>();
  const seenSlots = new Set<string>();
  const explicitReturnTypeAliases = new Set<string>();
  let mainAlias: string | undefined;
  let order = 0;

  for (const line of meaningfulLines(source)) {
    order++;

    const entryMatch = line.match(/^@main=([A-Z][A-Z0-9]*)$/);
    if (entryMatch) {
      mainAlias = entryMatch[1]!;
      continue;
    }

    const fnMatch = line.match(/^([A-Z][A-Z0-9]*)1$/);
    if (fnMatch) {
      const alias = fnMatch[1]!;
      const draft = getDraft(drafts, aliasNames, alias, diagnostics);
      draft.declared = true;
      continue;
    }

    const stmtMatch = line.match(/^([A-Z][A-Z0-9]*)1\.6=(.+)$/);
    if (stmtMatch) {
      const draft = getDraft(drafts, aliasNames, stmtMatch[1]!, diagnostics);
      const stmt = stmtMatch[2]!.trim();
      if (isUnsupportedRawStatement(stmt)) {
        diagnostics.push(unsupportedDiagnostic('UNSUPPORTED_COMPACT_STATEMENT', line, 'Generic statements cannot contain imports, declarations, classes, or raw function definitions in v1.'));
        continue;
      }
      const nested = nestedControlFlowDiagnostic(line, stmt);
      if (nested) {
        diagnostics.push(nested);
        continue;
      }
      draft.bodyItems.push({ order, getItem: () => ({ kind: 'statement', value: stmt }) });
      continue;
    }

    // Types may be plain (`number`, `int`), subscripted (`list[number]`,
    // `dict[str,int]`) or angle-bracket generics (`Array<string>`).
    //
    // The documented form repeats slot 2 for every parameter (`A1.2=a:n`,
    // `A1.2=b:n`), but models routinely number them sequentially (`A1.2`, `A1.3`).
    // The intent is unambiguous, and every other slot number is a hard error today,
    // so accept any slot here. Slot 6 is the statement slot and is matched earlier,
    // so it can never be mistaken for a parameter.
    const paramMatch = line.match(
      /^([A-Z][A-Z0-9]*)1\.(\d+)=([A-Za-z_$][\w$]*):([A-Za-z_$][\w$]*(?:(?:\[[^\]]*\])|(?:<[^>]*>))*(?:\[\])*)$/,
    );
    if (paramMatch) {
      const alias = paramMatch[1]!;
      const draft = getDraft(drafts, aliasNames, alias, diagnostics);
      draft.declared = true;
      draft.parameters.push({
        name: paramMatch[3]!,
        paramType: normalizeShortType(paramMatch[4]!),
      });
      continue;
    }

    // v4: one line may carry several parameters: A1.2=a:n,b:s or A1.2=amount:number,qty:i
    const multiParamMatch = line.match(/^([A-Z][A-Z0-9]*)1\.(\d+)=(.+,.+)$/);
    if (multiParamMatch && !multiParamMatch[3]!.includes('(')) {
      const alias = multiParamMatch[1]!;
      const raw = multiParamMatch[3]!.trim();
      const parts = raw.split(',');
      let ok = true;
      for (const part of parts) {
        if (!/^\s*[A-Za-z_$][\w$]*\s*:\s*[A-Za-z_$][\w$]*(?:(?:\[[^\]]*\])|(?:<[^>]*>))*(?:\[\])*\s*$/.test(part)) { ok = false; break; }
      }
      if (ok) {
        const draft = getDraft(drafts, aliasNames, alias, diagnostics);
        draft.declared = true;
        for (const part of parts) {
          const m = /^\s*([A-Za-z_$][\w$]*)\s*:\s*([A-Za-z_$][\w$]*(?:(?:\[[^\]]*\])|(?:<[^>]*>))*(?:\[\])*)\s*$/.exec(part);
          if (m) draft.parameters.push({ name: m[1]!, paramType: normalizeShortType(m[2]!) });
        }
        continue;
      }
    }

    // Optional explicit return type: A1.5=number. Without it the return type is
    // inferred from the parameter list / return opcodes, which yields `number`
    // for any all-number signature even when the body returns a string or
    // boolean. A1.5 is additive: lines without it parse exactly as before.
    const returnTypeMatch = line.match(/^([A-Z][A-Z0-9]*)1\.5=(.+)$/);
    if (returnTypeMatch) {
      const alias = returnTypeMatch[1]!;
      const draft = getDraft(drafts, aliasNames, alias, diagnostics);
      const returnType = returnTypeMatch[2]!.trim();
      if (!/^[A-Za-z_$][\w$]*(?:(?:\[[^\]]*\])|(?:<[^>]*>))*(?:\[\])*$/.test(returnType)) {
        diagnostics.push(unsupportedDiagnostic(
          'INVALID_COMPACT_RETURN_TYPE',
          line,
          `Slot A1.5 takes a single type name such as number, string, boolean, any or void.`,
        ));
        continue;
      }
      if (explicitReturnTypeAliases.has(alias)) {
        diagnostics.push(unsupportedDiagnostic(
          'DUPLICATE_COMPACT_SLOT',
          line,
          `Slot ${alias}1.5 is written more than once; each slot key takes exactly one line.`,
        ));
        continue;
      }
      explicitReturnTypeAliases.add(alias);
      draft.declared = true;
      draft.returnType = normalizeShortType(returnType);
      continue;
    }

    // Aliases used by the body opcodes, collected before the body is ordered so
    // a function may be referenced before its `X=name` binding line appears.
    const aliasMatch = line.match(/^([A-Z][A-Z0-9]*)=([A-Za-z_$][\w$]*)$/);
    if (aliasMatch) {
      const alias = aliasMatch[1]!;
      const name = aliasMatch[2]!;
      aliasNames.set(alias, name);
      // A draft created before the binding line must pick up the real name.
      const existing = drafts.get(alias);
      if (existing && existing.name !== name) {
        existing.name = name;
      }
      continue;
    }

    // One line per slot. A repeated non-repeatable slot key (e.g. two declarations packed
    // into `A2#1.1`) used to resolve last-wins and silently drop one value, which reached
    // the generators as an undeclared name. Parameter (X1.<n>), statement (X1.6) and loop
    // body (X2#n.4+) slots append instead of overwriting, so they may repeat.
    const slotKeyMatch = line.match(/^([A-Z][A-Z0-9]*)(\d)(?:#(\d+))?\.(\d+)=/);
    if (slotKeyMatch) {
      const slot = slotKeyMatch[0];
      const repeatable = slotKeyMatch[2] === '1' || (slotKeyMatch[2] === '2' && Number(slotKeyMatch[4]) >= 4);
      if (!repeatable && seenSlots.has(slot)) {
        diagnostics.push(unsupportedDiagnostic('DUPLICATE_COMPACT_SLOT', line, `Slot ${slot.slice(0, -1)} is written more than once; each slot key takes exactly one line.`));
        continue;
      }
      seenSlots.add(slot);
    }

    const variableMatch = line.match(/^([A-Z][A-Z0-9]*)4(?:#(\d+))?\.(\d+)=(.+)$/);
    if (variableMatch) {
      const draft = getDraft(drafts, aliasNames, variableMatch[1]!, diagnostics);
      const slot = variableMatch[2] ?? '1';
      const field = variableMatch[3]!;
      const value = variableMatch[4]!.trim();
      const variable = getVariableDraft(draft, slot, order);
      if (field === '1') {
        // Models annotate the declaration inline (`A4#1.1=sum:number`). A name can never
        // contain ':', so the suffix is a type: splitting it here keeps it out of the
        // identifier, which otherwise reaches every generator as `double sum:number = 0`.
        const annotated = /^([A-Za-z_$][\w$]*)\s*:\s*(\S.*)$/.exec(value);
        if (annotated) {
          variable.name = annotated[1]!;
          if (!variable.varType) variable.varType = annotated[2]!.trim();
        } else {
          variable.name = value;
        }
      }
      else if (field === '2') variable.value = value;
      else if (field === '3') variable.varType = value;
      else if (field === '4') variable.kind = value;
      else {
        diagnostics.push(unsupportedDiagnostic('UNSUPPORTED_COMPACT_OPCODE_VARIABLE_FIELD', line, 'Variable opcodes support A4#n.1=name, A4#n.2=value, A4#n.3=type, and A4#n.4=kind only.'));
      }
      continue;
    }

    const ifMatch = line.match(/^([A-Z][A-Z0-9]*)3(?:#(\d+))?\.(\d+)=(.+)$/);
    if (ifMatch) {
      const draft = getDraft(drafts, aliasNames, ifMatch[1]!, diagnostics);
      const slot = ifMatch[2] ?? '1';
      const field = ifMatch[3]!;
      const value = ifMatch[4]!.trim();
      const ifDraft = getIfDraft(draft, slot, order);
      if (field === '1') ifDraft.cond = value;
      else if (field === '2' || field === '3') {
        const nested = nestedControlFlowDiagnostic(line, value);
        if (nested) {
          diagnostics.push(nested);
          continue;
        }
        if (field === '2') ifDraft.body = value;
        else ifDraft.elseBody = value;
      }
      else {
        diagnostics.push(unsupportedDiagnostic('UNSUPPORTED_COMPACT_OPCODE_IF_BRANCH', line, 'If opcodes support A3#n.1=condition, A3#n.2=body and A3#n.3=else body only.'));
      }
      continue;
    }

    const returnMatch = line.match(/^([A-Z][A-Z0-9]*)5\.1=(.+)$/);
    if (returnMatch) {
      const alias = returnMatch[1]!;
      const draft = getDraft(drafts, aliasNames, alias, diagnostics);
      draft.declared = true;
      // A5.1 already means "return", but models copy the host-language habit that
      // the body slots teach (`return -x`) into it, yielding `return return x`.
      const rawReturn = returnMatch[2]!.trim();
      const returnExpr = /^return\s+\S/.test(rawReturn) ? rawReturn.replace(/^return\s+/, '') : rawReturn;
      // An explicit A1.5 return type is authoritative; inference only fills the gap.
      if (!draft.returnType) draft.returnType = inferReturnType(draft);
      draft.bodyItems.push({ order, getItem: () => ({ kind: 'return', expression: returnExpr }) });
      continue;
    }

    // A2 is the loop opcode: A2#n.1=init, A2#n.2=condition, A2#n.3=update, and
    // every further field (.4, .5, ...) is a body statement. Real game logic --
    // canvas grids, particle systems, animation frames -- is loops, so v1's
    // blanket rejection made most edits of a project like JJR unexpressible.
    const loopMatch = line.match(/^([A-Z][A-Z0-9]*)2#(\d+)\.(\d+)=(.+)$/);
    if (loopMatch) {
      const draft = getDraft(drafts, aliasNames, loopMatch[1]!, diagnostics);
      const slot = loopMatch[2]!;
      const field = loopMatch[3]!;
      const value = loopMatch[4]!.trim();
      const loopDraft = getForDraft(draft, slot, order);
      if (field === '1') loopDraft.init = normalizeLoopInit(value);
      else if (field === '2' || field === '3') {
        if (DECLARATION_IN_SLOT.test(value)) {
          diagnostics.push(unsupportedDiagnostic(
            'COMPACT_OPCODE_DECLARATION_IN_LOOP_SLOT',
            line,
            `Loop slot A2#${slot}.${field} takes an ${field === '2' ? 'condition' : 'update'} expression, not a declaration. Declare the counter with A4#n.1=name and A4#n.2=value, or write the bare expression (\`i <= n\`, \`i += 1\`).`,
          ));
          continue;
        }
        if (field === '2') loopDraft.condition = value;
        else loopDraft.update = value;
      } else {
        const nested = nestedControlFlowDiagnostic(line, value);
        if (nested) {
          diagnostics.push(nested);
          continue;
        }
        loopDraft.body.push({ order, text: value });
      }
      continue;
    }

    if (/^[A-Z][A-Z0-9]*2(?:#\d+)?(?:\.|$)/.test(line)) {
      diagnostics.push(unsupportedDiagnostic('UNSUPPORTED_COMPACT_OPCODE_LOOP', line, 'Loop opcodes use A2#n.1=init, A2#n.2=condition, A2#n.3=update, A2#n.4=body statement.'));
      continue;
    }

    if (/^\+EXECUTE\b/.test(line)) {
      diagnostics.push(unsupportedDiagnostic('FORBIDDEN_COMPACT_OPCODE_EXECUTE', line, '+EXECUTE is not supported. Use @main=A for Python main guard generation.'));
      continue;
    }

    if (/^(def|class|import|from)\s+\w+/.test(line) || /^(export\s+)?(function|class|interface|const|let|var)\b/.test(line)) {
      diagnostics.push(unsupportedDiagnostic('RAW_SOURCE_IN_COMPACT_DSL', line, 'Compact DSL must contain TMC opcodes, not raw Python or TypeScript source.'));
      continue;
    }

    diagnostics.push({
      code: 'INVALID_COMPACT_OPCODE',
      message: `Unsupported compact opcode line: ${line}. Supported v1 forms: A=name, A1, A1.2=param:type, A1.5=returnType, A1.6=stmt, A4#n.1=name, A4#n.2=value, A3#n.1=cond, A3#n.2=stmt, A3#n.3=else stmt, A2#n.1=init, A2#n.2=cond, A2#n.3=update, A2#n.4=body stmt, A5.1=expr, @main=A.`,
      severity: 'error',
    });
  }

  const nodes: TmcFunctionNode[] = [];
  for (const draft of drafts.values()) {
    validateDraftBody(draft, diagnostics);

    if (!draft.declared) {
      diagnostics.push({
        code: 'MISSING_FUNCTION_OPCODE',
        message: `Function alias ${draft.alias} must include ${draft.alias}1`,
        severity: 'error',
      });
      continue;
    }

    const bodyItems = draft.bodyItems
      .sort((a, b) => a.order - b.order)
      .map(item => item.getItem())
      .filter((item): item is TmcFunctionBodyItem => !!item);
    const body = bodyItems
      .map(renderLegacyBodyItem)
      .join('\n');

    // A function that returns from inside a branch still returns; the type is
    // 'any' unless an explicit A5.1 (or the all-number-parameter heuristic)
    // already decided something more specific.
    const returnType = draft.returnType
      ?? (hasValueReturningItem(bodyItems) ? 'any' : 'void');

    nodes.push({
      type: 'function',
      id: `fn:${draft.name}`,
      name: draft.name,
      parameters: draft.parameters,
      returnType,
      body,
      bodyItems,
    });
  }

  let entrypoint: string | undefined;
  if (mainAlias) {
    entrypoint = aliasNames.get(mainAlias);
    if (!entrypoint) {
      diagnostics.push({
        code: 'UNKNOWN_ENTRYPOINT_ALIAS',
        message: `Unknown @main alias '${mainAlias}'. Add ${mainAlias}=functionName before @main=${mainAlias}.`,
        severity: 'error',
      });
    }
  }

  return {
    nodes,
    diagnostics,
    ...(entrypoint ? { entrypoint } : {}),
  };
}

function meaningfulLines(source: string): string[] {
  return source
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.length > 0 && !line.startsWith('#') && !line.startsWith('//'));
}

function getDraft(
  drafts: Map<string, CompactFunctionDraft>,
  aliasNames: Map<string, string>,
  alias: string,
  diagnostics: Diagnostic[]
): CompactFunctionDraft {
  const existing = drafts.get(alias);
  if (existing) return existing;

  const name = aliasNames.get(alias);
  if (!name) {
    diagnostics.push({
      code: 'MISSING_ALIAS_BINDING',
      message: `Missing alias binding for ${alias}. Expected ${alias}=functionName`,
      severity: 'error',
    });
  }

  const draft: CompactFunctionDraft = {
    alias,
    name: name ?? alias.toLowerCase(),
    parameters: [],
    declared: false,
    bodyItems: [],
    variables: new Map(),
    ifs: new Map(),
    fors: new Map(),
  };
  drafts.set(alias, draft);
  return draft;
}

function getVariableDraft(draft: CompactFunctionDraft, slot: string, order: number): CompactVariableDraft {
  let variable = draft.variables.get(slot);
  if (!variable) {
    variable = { order };
    draft.variables.set(slot, variable);
    draft.bodyItems.push({
      order,
      getItem: () => {
        if (!variable?.name || !variable.value) return null;
        return {
          kind: 'variable',
          name: variable.name,
          value: variable.value,
          ...(variable.varType ? { varType: variable.varType } : {}),
          ...(variable.kind ? { varKind: variable.kind } : {}),
        };
      },
    });
  }
  return variable;
}

function getIfDraft(draft: CompactFunctionDraft, slot: string, order: number): CompactIfDraft {
  let ifDraft = draft.ifs.get(slot);
  if (!ifDraft) {
    ifDraft = { order };
    draft.ifs.set(slot, ifDraft);
    draft.bodyItems.push({
      order,
      getItem: () => {
        if (!ifDraft?.cond || !ifDraft.body) return null;
        return {
          kind: 'if',
          condition: ifDraft.cond,
          body: ifDraft.body,
          ...(ifDraft.elseBody ? { elseBody: ifDraft.elseBody } : {}),
        };
      },
    });
  }
  return ifDraft;
}

function getForDraft(draft: CompactFunctionDraft, slot: string, order: number): CompactForDraft {
  let forDraft = draft.fors.get(slot);
  if (!forDraft) {
    forDraft = { order, body: [] };
    draft.fors.set(slot, forDraft);
    draft.bodyItems.push({
      order,
      getItem: () => {
        if (!forDraft?.init || !forDraft.condition || !forDraft.update) return null;
        return {
          kind: 'for',
          init: forDraft.init,
          condition: forDraft.condition,
          update: forDraft.update,
          body: [...forDraft.body].sort((a, b) => a.order - b.order).map(b => b.text),
        };
      },
    });
  }
  return forDraft;
}

/**
 * Teacher models copy host-language habits into the loop init opcode, so
 * `A2#1.1` arrives as `let i = 0`, `i:number = 0`, `i:number` or
 * `let i:number = 0`. Every generator prepends its own declaration keyword and
 * derives the loop variable name from the text before the first '=', so an
 * unstripped keyword produced `for (let let i = 0; ...)` and a leftover
 * annotation reached JavaScript, C# and Java as `i:number`. The declaration
 * belongs to the generator, so the parser reduces the init to a bare
 * `name = value` (or a bare name).
 */
function normalizeLoopInit(value: string): string {
  const withoutKeyword = value.replace(/^(?:let|const|var)\s+/i, '');
  // C-style targets are declared by the generator (`int i`, `let i`), so a
  // model-written element type is a host habit to drop, not part of the intent.
  const typed = /^(?:final\s+|readonly\s+)?(?:int|long|short|byte|float|double|boolean|char|String|number|string|bool)\s+([A-Za-z_$][\w$]*)\s*(=.*)?$/i.exec(withoutKeyword);
  if (typed) return typed[2] ? `${typed[1]} ${typed[2]}` : typed[1]!;
  const declared = /^([A-Za-z_$][\w$]*)\s*:\s*([^=]+?)\s*=\s*(.+)$/.exec(withoutKeyword);
  if (declared) return `${declared[1]} = ${declared[3]!.trim()}`;
  const bare = /^([A-Za-z_$][\w$]*)\s*:\s*[A-Za-z_$][\w$.<>\[\]]*$/.exec(withoutKeyword);
  if (bare) return bare[1]!;
  return withoutKeyword;
}

/** A statement slot that starts with a host-language declaration. */
const DECLARATION_IN_SLOT = /^(?:let|const|var)\s+|^(?:final\s+|readonly\s+)?(?:int|long|short|byte|float|double|boolean|char|String|number|string|bool)\s+[A-Za-z_$]|^[A-Za-z_$][\w$]*\s*:\s*[A-Za-z_$]/;

/**
 * Every body slot of the compact DSL holds one flat statement, so a model
 * writing `A2#1.4=if i % k == 0:` produced Python with an unindented block
 * (or a brace language with a Python colon) and failed in the compiler with a
 * message that said nothing about the DSL. Telling the model which opcode to
 * use instead is the useful diagnosis.
 */
const NESTED_CONTROL_FLOW = /^(?:if|else|elif|for|while|switch|try|catch|finally|do)\b/;

function nestedControlFlowDiagnostic(line: string, value: string): Diagnostic | null {
  if (!NESTED_CONTROL_FLOW.test(value)) return null;
  return unsupportedDiagnostic(
    'UNSUPPORTED_COMPACT_OPCODE_NESTED_CONTROL_FLOW',
    line,
    'Compact body slots hold one flat statement; control flow cannot be nested inside them. Use A3#n.1/A3#n.2 for a branch and A2#n.* for a loop, or pick loop bounds that make the branch unnecessary (e.g. step `i += k` instead of testing `i % k == 0`).',
  );
}

function validateDraftBody(draft: CompactFunctionDraft, diagnostics: Diagnostic[]): void {
  for (const [slot, variable] of draft.variables) {
    if (!variable.name) {
      diagnostics.push({
        code: 'MISSING_VARIABLE_NAME',
        message: `Variable opcode ${draft.alias}4#${slot} requires ${draft.alias}4#${slot}.1=name.`,
        severity: 'error',
      });
    }
    if (!variable.value) {
      diagnostics.push({
        code: 'MISSING_VARIABLE_VALUE',
        message: `Variable opcode ${draft.alias}4#${slot} requires ${draft.alias}4#${slot}.2=value.`,
        severity: 'error',
      });
    }
  }

  for (const [slot, ifDraft] of draft.ifs) {
    if (!ifDraft.cond) {
      diagnostics.push({
        code: 'MISSING_IF_CONDITION',
        message: `If opcode ${draft.alias}3#${slot} requires ${draft.alias}3#${slot}.1=condition.`,
        severity: 'error',
      });
    }
    if (!ifDraft.body) {
      diagnostics.push({
        code: 'MISSING_IF_BODY',
        message: `If opcode ${draft.alias}3#${slot} requires ${draft.alias}3#${slot}.2=body statement.`,
        severity: 'error',
      });
    }
  }

  for (const [slot, forDraft] of draft.fors) {
    if (!forDraft.init) {
      diagnostics.push({
        code: 'MISSING_LOOP_INIT',
        message: `Loop opcode ${draft.alias}2#${slot} requires ${draft.alias}2#${slot}.1=init (e.g. i = 0).`,
        severity: 'error',
      });
    }
    if (!forDraft.condition) {
      diagnostics.push({
        code: 'MISSING_LOOP_CONDITION',
        message: `Loop opcode ${draft.alias}2#${slot} requires ${draft.alias}2#${slot}.2=condition (e.g. i < 10).`,
        severity: 'error',
      });
    }
    if (!forDraft.update) {
      diagnostics.push({
        code: 'MISSING_LOOP_UPDATE',
        message: `Loop opcode ${draft.alias}2#${slot} requires ${draft.alias}2#${slot}.3=update (e.g. i += 1).`,
        severity: 'error',
      });
    }
  }
}

function unsupportedDiagnostic(code: string, line: string, message: string): Diagnostic {
  return {
    code,
    message: `${message} Offending line: ${line}`,
    severity: 'error',
  };
}

function isUnsupportedRawStatement(stmt: string): boolean {
  return /^(def|class|import|from)\s+\w+/.test(stmt)
    || /^(export\s+)?(function|class|interface|const|let|var)\b/.test(stmt);
}

function inferReturnType(draft: CompactFunctionDraft): string {
  if (draft.parameters.length > 0 && draft.parameters.every(p => p.paramType === 'number')) {
    return 'number';
  }
  return 'any';
}

/**
 * True when any body item returns a value -- including returns nested inside an
 * if/else branch or a loop body.
 *
 * The return type is otherwise inferred only from an explicit A5.1 opcode, so a
 * function whose returns live in branches (`if n > 0 return 1 else return -1`)
 * came out as `void` while its body said `return 1` -- a compile error in
 * TypeScript and a signature without a result in Go.
 */
function hasValueReturningItem(items: TmcFunctionBodyItem[]): boolean {
  for (const item of items) {
    if (item.kind === 'return' && item.expression.trim().length > 0) return true;
    if (item.kind === 'if') {
      if (/^\s*return\s+\S/.test(item.body)) return true;
      if (item.elseBody && /^\s*return\s+\S/.test(item.elseBody)) return true;
    }
    if (item.kind === 'for') {
      if (item.body.some(b => /^\s*return\s+\S/.test(b))) return true;
    }
  }
  return false;
}

function renderLegacyBodyItem(item: TmcFunctionBodyItem): string {
  switch (item.kind) {
    case 'statement':
      return item.value;
    case 'variable':
      return `${item.name} = ${item.value}`;
    case 'if':
      return item.elseBody
        ? `if ${item.condition}:\n    ${item.body}\nelse:\n    ${item.elseBody}`
        : `if ${item.condition}:\n    ${item.body}`;
    case 'for':
      return `for (${item.init}; ${item.condition}; ${item.update}) {\n  ${item.body.join('\n  ')}\n}`;
    case 'return':
      return `ret ${item.expression}`;
  }
}
