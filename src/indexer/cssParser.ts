/**
 * CSS Parser for TMC Agent Alias Builder
 *
 * Parses CSS files and extracts structured alias entries:
 *   - Selectors → symbols (A.S1, A.S2, ...)
 *   - Properties → nodes (A.S1.P1, A.S1.P2, ...)
 *   - Values → nodes (A.S1.PV1)
 *
 * Uses a lightweight state-machine parser (no external dependencies)
 * to keep the TMC philosophy of minimal overhead.
 */

import type {
  AgentSymbolEntry,
  AgentNodeEntry,
  AgentSymbolPosition,
} from './agentAliasTypes.js';

// ── Types ─────────────────────────────────────────────────────────────────

export interface CssRule {
  selector: string;
  properties: CssProperty[];
  startLine: number;
  endLine: number;
  nested?: CssRule[] | undefined; // For @media, @keyframes etc.
}

export interface CssProperty {
  name: string;
  value: string;
  line: number;
}

export interface CssParseResult {
  rules: CssRule[];
}

// ── Parser ────────────────────────────────────────────────────────────────

export function parseCssForIndex(source: string): CssParseResult {
  const lines = source.split('\n');
  const rules: CssRule[] = [];

  let i = 0;
  while (i < lines.length) {
    const result = parseRuleBlock(lines, i);
    if (result) {
      rules.push(...result.rules);
      i = result.nextLine;
    } else {
      i++;
    }
  }

  return { rules };
}

interface ParseBlockResult {
  rules: CssRule[];
  nextLine: number;
}

function parseRuleBlock(lines: string[], startIdx: number): ParseBlockResult | null {
  // Find a line with '{' that starts a rule block
  let selectorParts: string[] = [];
  let braceOpenLine = -1;

  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i]!.trim();

    // Skip empty lines and comments at the top level
    if (line.length === 0 || line.startsWith('/*') || line.startsWith('//')) {
      if (selectorParts.length > 0) {
        // We were accumulating a selector, keep going
      }
      continue;
    }

    // Skip @import, @charset, @use etc (single-line at-rules)
    if (line.startsWith('@') && !line.includes('{') && line.endsWith(';')) {
      if (selectorParts.length === 0) {
        return { rules: [], nextLine: i + 1 };
      }
      continue;
    }

    if (line.includes('{')) {
      // Found the opening brace
      const beforeBrace = line.slice(0, line.indexOf('{')).trim();
      if (beforeBrace.length > 0) {
        selectorParts.push(beforeBrace);
      }
      braceOpenLine = i;
      break;
    }

    // Accumulate multi-line selector
    if (line.length > 0) {
      selectorParts.push(line);
    }

    // If nothing found yet and we haven't accumulated anything, skip
    if (selectorParts.length === 0) {
      return null;
    }
  }

  if (braceOpenLine === -1) return null;

  const selector = selectorParts.join(' ').trim();
  const isAtRule = selector.startsWith('@');

  // Find matching closing brace
  let depth = 0;
  let braceCloseLine = braceOpenLine;
  const properties: CssProperty[] = [];
  const nestedRules: CssRule[] = [];

  // Find matching closing brace and collect declarations.
  // The line is consumed character by character so that declarations which
  // share a line with `{` or `}` (e.g. `.a { color: red; }`) are not lost.
  const collectProperty = (segment: string, lineIdx: number): void => {
    if (depth !== 1) return;
    const trimmed = segment.trim();
    if (trimmed.length === 0) return;
    if (trimmed.startsWith('/*') || trimmed.startsWith('//')) return;
    if (trimmed.startsWith('@')) return;
    // A segment may hold several declarations (`color: red; margin: 0;`),
    // as happens in single-line rules. Split them on top-level semicolons.
    for (const decl of trimmed.split(';')) {
      const one = decl.trim();
      if (one.length === 0) continue;
      const colonIdx = one.indexOf(':');
      if (colonIdx <= 0) continue;
      const propName = one.slice(0, colonIdx).trim();
      const propValue = one.slice(colonIdx + 1).trim();
      if (propName.length > 0 && propValue.length > 0) {
        properties.push({
          name: propName,
          value: propValue,
          line: lineIdx + 1, // 1-indexed
        });
      }
    }
  };

  for (let i = braceOpenLine; i < lines.length; i++) {
    const line = lines[i]!;
    let segmentStart = 0;

    for (let c = 0; c < line.length; c++) {
      const ch = line[c]!;
      if (ch === '{') {
        collectProperty(line.slice(segmentStart, c), i);
        depth++;
        segmentStart = c + 1;
        continue;
      }
      if (ch === '}') {
        collectProperty(line.slice(segmentStart, c), i);
        depth--;
        segmentStart = c + 1;
        if (depth === 0) {
          braceCloseLine = i;
          break;
        }
      }
    }

    if (depth === 0) break;

    // Trailing segment of a line that contained no brace
    collectProperty(line.slice(segmentStart), i);
  }

  // For @media, @supports etc, parse nested rules
  if (isAtRule && (selector.startsWith('@media') || selector.startsWith('@supports') || selector.startsWith('@layer'))) {
    let nestedStart = braceOpenLine + 1;
    while (nestedStart < braceCloseLine) {
      const nestedResult = parseRuleBlock(lines, nestedStart);
      if (nestedResult) {
        nestedRules.push(...nestedResult.rules);
        nestedStart = nestedResult.nextLine;
      } else {
        nestedStart++;
      }
    }
  }

  const rule: CssRule = {
    selector,
    properties,
    startLine: startIdx + 1, // 1-indexed
    endLine: braceCloseLine + 1,
    nested: nestedRules.length > 0 ? nestedRules : undefined,
  };

  return { rules: [rule], nextLine: braceCloseLine + 1 };
}

// ── Alias Builder ─────────────────────────────────────────────────────────

export interface CssIndexOptions {
  source: string;
  fileAlias: string;
  normRel: string;
  existingByKey: Map<string, string>;
}

function makePosition(startLine: number, endLine: number): AgentSymbolPosition {
  return {
    startLine,
    startColumn: 1,
    endLine,
    endColumn: 1,
  };
}

function truncate(text: string, maxLen: number): string {
  const trimmed = text.replace(/\s+/g, ' ').trim();
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen - 1) + '…' : trimmed;
}

/**
 * Build symbol and node entries for a CSS file.
 *
 * Alias scheme:
 *   A.S1     = first CSS rule selector
 *   A.S2     = second rule
 *   A.S1.P1  = first property in rule
 *   A.S1.P2  = second property
 */
export function buildCssAliases(options: CssIndexOptions): {
  symbols: AgentSymbolEntry[];
  nodes: AgentNodeEntry[];
} {
  const { source, fileAlias, normRel, existingByKey } = options;
  const { rules } = parseCssForIndex(source);
  const symbols: AgentSymbolEntry[] = [];
  const nodes: AgentNodeEntry[] = [];

  let ruleIdx = 1;

  function processRule(rule: CssRule) {
    const identityKey = `symbol:css:${normRel}:${rule.selector}:L${rule.startLine}`;

    let alias: string;
    if (existingByKey.has(identityKey)) {
      alias = existingByKey.get(identityKey)!;
      const num = parseInt(alias.replace(`${fileAlias}.S`, ''), 10);
      if (!isNaN(num) && num >= ruleIdx) ruleIdx = num + 1;
    } else {
      alias = `${fileAlias}.S${ruleIdx++}`;
    }

    symbols.push({
      alias,
      fileAlias,
      kind: 'css-rule',
      name: rule.selector,
      signature: truncate(rule.selector, 80),
      exported: false,
      position: makePosition(rule.startLine, rule.endLine),
      identityKey,
      status: 'active',
    });

    // ── Property nodes ─────────────────────────────────────────────────
    let propIdx = 1;
    for (const prop of rule.properties) {
      const propAlias = `${alias}.P${propIdx++}`;
      const description = `${prop.name}: ${truncate(prop.value, 40)}`;
      const nodeIdentityKey = `node:css-property:${normRel}:${rule.selector}:${prop.name}:L${prop.line}`;

      nodes.push({
        alias: propAlias,
        parentAlias: alias,
        kind: 'css-property',
        description,
        preview: `${prop.name}: ${prop.value};`,
        position: makePosition(prop.line, prop.line),
        identityKey: nodeIdentityKey,
        status: 'active',
      });
    }

    // ── Nested rules (e.g. inside @media) ──────────────────────────────
    if (rule.nested) {
      for (const nested of rule.nested) {
        processRule(nested);
      }
    }
  }

  for (const rule of rules) {
    processRule(rule);
  }

  return { symbols, nodes };
}
