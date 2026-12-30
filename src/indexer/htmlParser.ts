/**
 * HTML Parser for TMC Agent Alias Builder
 *
 * Parses HTML5 files and extracts structured alias entries:
 *   - Elements with id/class → symbols (A.H1, A.H2, ...)
 *   - Attributes → nodes (A.H1.AT1)
 *   - Text content → nodes (A.H1.TX1)
 *   - Child elements → nodes (A.H1.CH1)
 *
 * Uses a lightweight regex+state-machine parser (no external dependencies)
 * to keep the TMC philosophy of minimal overhead.
 */

import type {
  AgentSymbolEntry,
  AgentNodeEntry,
  AgentSymbolPosition,
  AgentNodeKind,
} from './agentAliasTypes.js';

// ── Types ─────────────────────────────────────────────────────────────────

export interface HtmlElement {
  tag: string;
  id?: string | undefined;
  classes?: string[] | undefined;
  attributes: Array<{ name: string; value: string }>;
  startLine: number;
  endLine: number;
  children: HtmlElement[];
  textContent?: string;
}

export interface HtmlParseResult {
  elements: HtmlElement[];
  /** All elements flattened for easy iteration */
  allElements: HtmlElement[];
}

// ── Self-closing tags ─────────────────────────────────────────────────────

const VOID_ELEMENTS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

// ── Parser ────────────────────────────────────────────────────────────────

export function parseHtmlForIndex(source: string): HtmlParseResult {
  const lines = source.split('\n');
  const allElements: HtmlElement[] = [];

  // Simple state machine parser
  const stack: HtmlElement[] = [];
  const roots: HtmlElement[] = [];

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx]!;
    const lineNum = lineIdx + 1;

    // Find all opening tags on this line
    const openTagRegex = /<([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^>]*?)?)(\s*\/)?>/g;
    let match;
    while ((match = openTagRegex.exec(line)) !== null) {
      const tag = match[1]!.toLowerCase();
      const attrStr = match[2] ?? '';
      const selfClose = !!match[3];

      // Skip comments, doctype, scripts content etc.
      if (tag.startsWith('!') || tag.startsWith('?')) continue;

      const attrs = parseAttributes(attrStr);
      const id = attrs.find(a => a.name === 'id')?.value;
      const classAttr = attrs.find(a => a.name === 'class')?.value;
      const classes = classAttr ? classAttr.split(/\s+/).filter(c => c.length > 0) : undefined;

      const el: HtmlElement = {
        tag,
        id,
        classes,
        attributes: attrs,
        startLine: lineNum,
        endLine: lineNum,
        children: [],
      };

      allElements.push(el);

      if (stack.length > 0) {
        stack[stack.length - 1]!.children.push(el);
      } else {
        roots.push(el);
      }

      if (!selfClose && !VOID_ELEMENTS.has(tag)) {
        stack.push(el);
      }
    }

    // Find all closing tags on this line
    const closeTagRegex = /<\/([a-zA-Z][a-zA-Z0-9-]*)\s*>/g;
    while ((match = closeTagRegex.exec(line)) !== null) {
      const tag = match[1]!.toLowerCase();
      // Pop matching tag from stack
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i]!.tag === tag) {
          stack[i]!.endLine = lineNum;
          stack.splice(i, 1);
          break;
        }
      }
    }

    // Extract the text of the current line.
    //
    // Real HTML puts text on its own line, indented under the parent:
    //
    //     <div id="hud" class="hud panel">
    //       HP: 100
    //     </div>
    //
    // The old `>text<` pattern only saw text between a `>` and a `<` on the SAME
    // line, so every own-line text was silently dropped from textContent and the
    // alias index lost the words a patch might need to address. Stripping the tags
    // instead captures both shapes, and text spread over several lines
    // accumulates on the open element.
    const stripped = line.replace(/<[^>]*>/g, '');
    const text = stripped.trim();
    if (text.length > 0) {
      // Innermost open element first; otherwise the element that opened and
      // closed on this very line (`<h1>text</h1>`), found without findLast so the
      // ES2022 lib target keeps compiling.
      let target: HtmlElement | undefined =
        stack.length > 0 ? stack[stack.length - 1] : undefined;
      if (!target) {
        for (let i = allElements.length - 1; i >= 0; i--) {
          const candidate = allElements[i]!;
          if (candidate.startLine === lineNum) {
            target = candidate;
            break;
          }
          if (candidate.startLine < lineNum) break;
        }
      }
      if (target) {
        target.textContent = target.textContent
          ? `${target.textContent} ${text}`
          : text;
      }
    }
  }

  // Close any unclosed elements
  for (const el of stack) {
    el.endLine = lines.length;
  }

  return { elements: roots, allElements };
}

function parseAttributes(attrStr: string): Array<{ name: string; value: string }> {
  const attrs: Array<{ name: string; value: string }> = [];
  const regex = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|(\S+)))?/g;
  let match;
  while ((match = regex.exec(attrStr)) !== null) {
    const name = match[1]!.toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    attrs.push({ name, value });
  }
  return attrs;
}

// ── Alias Builder ─────────────────────────────────────────────────────────

export interface HtmlIndexOptions {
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
 * Build symbol and node entries for an HTML file.
 *
 * Alias scheme:
 *   A.H1  = first significant HTML element (with id or class)
 *   A.H2  = second
 *   A.H1.AT1 = first attribute node
 *   A.H1.CH1 = first child element node
 *   A.H1.TX1 = text content node
 */
export function buildHtmlAliases(options: HtmlIndexOptions): {
  symbols: AgentSymbolEntry[];
  nodes: AgentNodeEntry[];
} {
  const { source, fileAlias, normRel, existingByKey } = options;
  const { allElements } = parseHtmlForIndex(source);
  const symbols: AgentSymbolEntry[] = [];
  const nodes: AgentNodeEntry[] = [];

  let elemIdx = 1;

  for (const el of allElements) {
    // Index ALL elements — not just ones with id/class
    // This gives full HTML coverage
    const identifier = el.id
      ? `#${el.id}`
      : el.classes?.length
        ? `.${el.classes[0]}`
        : `<${el.tag}>`;

    const signature = el.id
      ? `${el.tag}#${el.id}`
      : el.classes?.length
        ? `${el.tag}.${el.classes.join('.')}`
        : el.tag;

    const identityKey = `symbol:html:${normRel}:${signature}:L${el.startLine}`;

    let alias: string;
    if (existingByKey.has(identityKey)) {
      alias = existingByKey.get(identityKey)!;
      const num = parseInt(alias.replace(`${fileAlias}.H`, ''), 10);
      if (!isNaN(num) && num >= elemIdx) elemIdx = num + 1;
    } else {
      alias = `${fileAlias}.H${elemIdx++}`;
    }

    symbols.push({
      alias,
      fileAlias,
      kind: 'html-element',
      name: identifier,
      signature,
      exported: false,
      position: makePosition(el.startLine, el.endLine),
      identityKey,
      status: 'active',
    });

    // ── Attribute nodes ────────────────────────────────────────────────
    let attrIdx = 1;
    for (const attr of el.attributes) {
      if (attr.name === 'id' || attr.name === 'class') continue; // Already in signature

      const attrAlias = `${alias}.AT${attrIdx++}`;
      const description = `${attr.name}="${truncate(attr.value, 30)}"`;
      const nodeIdentityKey = `node:html-attr:${normRel}:${signature}:${attr.name}`;

      nodes.push({
        alias: attrAlias,
        parentAlias: alias,
        kind: 'html-attr',
        description,
        preview: `${attr.name}="${attr.value}"`,
        position: makePosition(el.startLine, el.startLine),
        identityKey: nodeIdentityKey,
        status: 'active',
      });
    }

    // ── Text content node ──────────────────────────────────────────────
    if (el.textContent && el.textContent.trim().length > 0) {
      const txAlias = `${alias}.TX1`;
      const description = `text: "${truncate(el.textContent, 40)}"`;
      const nodeIdentityKey = `node:html-text:${normRel}:${signature}:text`;

      nodes.push({
        alias: txAlias,
        parentAlias: alias,
        kind: 'html-text',
        description,
        preview: truncate(el.textContent, 60),
        position: makePosition(el.startLine, el.endLine),
        identityKey: nodeIdentityKey,
        status: 'active',
      });
    }

    // ── Child element nodes ────────────────────────────────────────────
    let childIdx = 1;
    for (const child of el.children) {
      const childIdentifier = child.id
        ? `${child.tag}#${child.id}`
        : child.classes?.length
          ? `${child.tag}.${child.classes[0]}`
          : child.tag;

      const chAlias = `${alias}.CH${childIdx++}`;
      const description = `child <${childIdentifier}>`;
      const nodeIdentityKey = `node:html-child:${normRel}:${signature}:child:${childIdentifier}:L${child.startLine}`;

      nodes.push({
        alias: chAlias,
        parentAlias: alias,
        kind: 'html-child',
        description,
        preview: `<${childIdentifier}>`,
        position: makePosition(child.startLine, child.endLine),
        identityKey: nodeIdentityKey,
        status: 'active',
      });
    }
  }

  return { symbols, nodes };
}
