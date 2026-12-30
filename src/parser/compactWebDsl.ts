import type { Diagnostic } from '../core/diagnostics.js';

/**
 * Compact web DSL: the HTML and CSS counterparts of the function opcode DSL.
 *
 * The function DSL addresses intent with `A=fn / A1 / A1.2=param / A5.1=expr`.
 * These grammars follow the same shape so the model writes structure the same way
 * it writes behaviour:
 *
 *   HTML (lang="html")
 *     P=arena                          page name (used as <title> if no P1.T)
 *     P1                               declare the page
 *     P1.T=JJR Arena                   <title>
 *     P1.L=arena.css                   <link rel="stylesheet">
 *     P1.J=arena.js                    <script src> at the end of <body>
 *     P2=div id:main class:hud         top-level element 2
 *     P2.T=HP: 100                     text content
 *     P2#1=canvas id:game width:800    first child of element 2
 *     P2#1#2=div class:cell            deeper nesting
 *
 *   CSS (lang="css")
 *     S=arena                          stylesheet name
 *     S1=.hud                          rule 1 selector
 *     S1.P1=background:#111827         property 1 of rule 1
 *     S1.P2=display:flex
 *     S2=#game canvas                  rule 2
 *     S2.P1=border:2px solid #22d3ee
 *
 * Aliases are letters only, so the digit that follows is always an index and the
 * grammars stay unambiguous.
 */

export interface WebDslAttr {
  name: string;
  value: string;
}

export interface WebDslElement {
  tag: string;
  attrs: WebDslAttr[];
  text: string;
  children: WebDslElement[];
}

export interface HtmlPage {
  name: string;
  title: string;
  stylesheets: string[];
  scripts: string[];
  body: WebDslElement[];
}

export interface HtmlDslResult {
  page: HtmlPage | null;
  diagnostics: Diagnostic[];
}

export interface CssRuleDsl {
  selector: string;
  properties: WebDslAttr[];
}

export interface CssDslResult {
  name: string;
  rules: CssRuleDsl[];
  diagnostics: Diagnostic[];
}

const ALIAS = '[A-Z]+';

function meaningfulLines(source: string): string[] {
  return source
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.length > 0 && !line.startsWith('#') && !line.startsWith('//'));
}

function error(code: string, message: string, hint?: string): Diagnostic {
  return hint ? { code, message, severity: 'error', hint } : { code, message, severity: 'error' };
}

/** Split a payload into whitespace-separated tokens, honouring double quotes. */
function tokenize(payload: string): string[] | null {
  const tokens: string[] = [];
  let i = 0;
  while (i < payload.length) {
    while (i < payload.length && /\s/.test(payload[i]!)) i++;
    if (i >= payload.length) break;

    // A quote can appear anywhere inside a token (`class:"hud panel"`), so the
    // token boundary is *unquoted* whitespace, not just any whitespace.
    let token = '';
    while (i < payload.length) {
      const ch = payload[i]!;
      if (ch === '"') {
        const end = payload.indexOf('"', i + 1);
        if (end === -1) return null;
        token += payload.slice(i, end + 1);
        i = end + 1;
        continue;
      }
      if (/\s/.test(ch)) break;
      token += ch;
      i++;
    }
    tokens.push(token);
  }
  return tokens;
}

/** `tag id:main class:"hud panel"` -> tag + attributes. */
function parseElementPayload(payload: string): { tag: string; attrs: WebDslAttr[] } | Diagnostic {
  const tokens = tokenize(payload);
  if (!tokens || tokens.length === 0) {
    return error('WEB_DSL_EMPTY_ELEMENT', 'An element needs a tag, e.g. P2=div class:hud');
  }
  const tag = tokens[0]!;
  if (!/^[a-zA-Z][\w-]*$/.test(tag)) {
    return error('WEB_DSL_BAD_TAG', `Invalid tag '${tag}'`);
  }

  const attrs: WebDslAttr[] = [];
  for (const token of tokens.slice(1)) {
    const colon = token.indexOf(':');
    if (colon <= 0) {
      return error('WEB_DSL_BAD_ATTR', `Attribute '${token}' must be key:value`);
    }
    const name = token.slice(0, colon);
    if (!/^[a-zA-Z@:[\w-]*$/.test(name)) {
      return error('WEB_DSL_BAD_ATTR', `Invalid attribute name '${name}'`);
    }
    let value = token.slice(colon + 1);
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1);
    }
    if (value.length === 0) {
      return error('WEB_DSL_BAD_ATTR', `Attribute '${name}' has an empty value`);
    }
    attrs.push({ name, value });
  }
  return { tag, attrs };
}

export function parseCompactHtmlDsl(source: string): HtmlDslResult {
  const diagnostics: Diagnostic[] = [];
  const lines = meaningfulLines(source);

  let alias: string | null = null;
  let name = '';
  let title = '';
  let declared = false;
  const stylesheets: string[] = [];
  const scripts: string[] = [];

  // Index-addressed element store: top level by element number, children by slot.
  const topLevel = new Map<number, WebDslElement>();
  const byPath = new Map<string, WebDslElement>();

  const findElement = (index: number, childPath: number[]): WebDslElement | null => {
    if (childPath.length === 0) return topLevel.get(index) ?? null;
    const parentPath = [index, ...childPath.slice(0, -1)].join('#');
    const parent = byPath.get(parentPath);
    if (!parent) return null;
    return parent.children[childPath[childPath.length - 1]! - 1] ?? null;
  };

  const attachElement = (index: number, childPath: number[], el: WebDslElement): boolean => {
    if (childPath.length === 0) {
      if (topLevel.has(index)) return false;
      topLevel.set(index, el);
      byPath.set(String(index), el);
      return true;
    }
    const parentPath = [index, ...childPath.slice(0, -1)].join('#');
    const parent = byPath.get(parentPath);
    if (!parent) {
      diagnostics.push(error('WEB_DSL_MISSING_PARENT', `Parent ${parentPath} is not declared before its child`));
      return false;
    }
    const slot = childPath[childPath.length - 1]!;
    if (slot < 1 || slot > parent.children.length + 1) {
      diagnostics.push(error('WEB_DSL_BAD_CHILD_INDEX', `Child slot ${slot} must follow the existing children of ${parentPath}`));
      return false;
    }
    if (slot <= parent.children.length) return false; // already declared
    parent.children.push(el);
    byPath.set([index, ...childPath].join('#'), el);
    return true;
  };

  const declareRegex = new RegExp(`^(${ALIAS})=([\\w-]+)$`);
  const headRegex = new RegExp(`^(${ALIAS})1\\.([TLJ])=(.+)$`);
  const elementRegex = new RegExp(`^(${ALIAS})(\\d+)((?:#\\d+)*)=(.+)$`);
  const textRegex = new RegExp(`^(${ALIAS})(\\d+)((?:#\\d+)*)\\.T=(.*)$`);

  for (const line of lines) {
    const declaredMatch = line.match(declareRegex);
    if (declaredMatch) {
      if (alias) {
        diagnostics.push(error('WEB_DSL_ONE_PAGE', 'Only one page can be declared per file'));
        continue;
      }
      alias = declaredMatch[1]!;
      name = declaredMatch[2]!;
      continue;
    }

    if (!alias) {
      diagnostics.push(error('WEB_DSL_MISSING_PAGE', `Declare the page first, e.g. ${'P'}=index`));
      continue;
    }

    const declareOnly = new RegExp(`^${alias}1$`);
    if (declareOnly.test(line)) {
      declared = true;
      continue;
    }

    const head = line.match(headRegex);
    if (head && head[1] === alias) {
      const kind = head[2]!;
      const value = head[3]!.trim();
      if (kind === 'T') {
        title = value;
      } else if (kind === 'L') {
        stylesheets.push(value);
      } else {
        scripts.push(value);
      }
      declared = true;
      continue;
    }

    const textMatch = line.match(textRegex);
    if (textMatch && textMatch[1] === alias) {
      const el = findElement(Number(textMatch[2]!), textMatch[3]!.split('#').filter(Boolean).map(Number));
      if (!el) {
        diagnostics.push(error('WEB_DSL_UNKNOWN_ELEMENT', `No element declared at ${textMatch[2]!}${textMatch[3]!} before setting its text`));
        continue;
      }
      el.text = textMatch[4]!;
      continue;
    }

    const elementMatch = line.match(elementRegex);
    if (elementMatch && elementMatch[1] === alias) {
      const index = Number(elementMatch[2]!);
      if (index === 1) {
        diagnostics.push(error('WEB_DSL_RESERVED_INDEX', 'Index 1 is the page head (T/L/J); elements start at 2'));
        continue;
      }
      const childPath = elementMatch[3]!.split('#').filter(Boolean).map(Number);
      const parsed = parseElementPayload(elementMatch[4]!);
      if ('severity' in parsed) {
        diagnostics.push(parsed);
        continue;
      }
      const el: WebDslElement = { tag: parsed.tag, attrs: parsed.attrs, text: '', children: [] };
      if (!attachElement(index, childPath, el)) {
        diagnostics.push(error('WEB_DSL_DUPLICATE_ELEMENT', `Element ${elementMatch[2]!}${elementMatch[3]!} is declared twice`));
        continue;
      }
      continue;
    }

    diagnostics.push(error('WEB_DSL_BAD_LINE', `Unsupported HTML DSL line: ${line}`));
  }

  if (!alias) {
    diagnostics.push(error('WEB_DSL_EMPTY', 'The HTML DSL needs a page, e.g. P=index'));
    return { page: null, diagnostics };
  }
  if (!declared) {
    diagnostics.push(error('WEB_DSL_NOT_DECLARED', `Page ${alias} is named but never declared (${alias}1)`));
  }

  const body = [...topLevel.keys()].sort((a, b) => a - b).map(k => topLevel.get(k)!);

  const ids = new Map<string, number>();
  const anchors: string[] = [];
  const walk = (elements: WebDslElement[]): void => {
    for (const el of elements) {
      for (const attr of el.attrs) {
        if (attr.name === 'id') {
          ids.set(attr.value, (ids.get(attr.value) ?? 0) + 1);
        } else if (attr.name === 'href' && attr.value.startsWith('#')) {
          anchors.push(attr.value.slice(1));
        }
      }
      walk(el.children);
    }
  };
  walk(body);

  for (const [id, count] of ids) {
    if (count > 1) {
      diagnostics.push(error('WEB_DSL_DUPLICATE_ID', `id '${id}' is used ${count} times; anchors can only target one element`));
    }
  }
  for (const target of anchors) {
    if (target.length > 0 && !ids.has(target)) {
      diagnostics.push(error(
        'WEB_DSL_UNRESOLVED_ANCHOR',
        `href '#${target}' has no matching id:'${target}' element`,
        'Add id:' + target + ' to the section that the link should scroll to, or use href:# for a placeholder.',
      ));
    }
  }

  const page: HtmlPage = { name, title: title || name, stylesheets, scripts, body };
  return { page, diagnostics };
}

export function parseCompactCssDsl(source: string): CssDslResult {
  const diagnostics: Diagnostic[] = [];
  const lines = meaningfulLines(source);

  let alias: string | null = null;
  let name = '';
  const rules = new Map<number, CssRuleDsl>();

  const declareRegex = new RegExp(`^(${ALIAS})=([\\w-]+)$`);
  const ruleRegex = new RegExp(`^(${ALIAS})(\\d+)=(.+)$`);
  const propRegex = new RegExp(`^(${ALIAS})(\\d+)\\.P(\\d+)=(.+)$`);

  for (const line of lines) {
    const declaredMatch = line.match(declareRegex);
    if (declaredMatch) {
      if (alias) {
        diagnostics.push(error('WEB_DSL_ONE_STYLESHEET', 'Only one stylesheet can be declared per file'));
        continue;
      }
      alias = declaredMatch[1]!;
      name = declaredMatch[2]!;
      continue;
    }

    if (!alias) {
      diagnostics.push(error('WEB_DSL_MISSING_STYLESHEET', 'Declare the stylesheet first, e.g. S=arena'));
      continue;
    }

    const propMatch = line.match(propRegex);
    if (propMatch && propMatch[1] === alias) {
      const rule = rules.get(Number(propMatch[2]!));
      if (!rule) {
        diagnostics.push(error('WEB_DSL_UNKNOWN_RULE', `Rule ${propMatch[2]!} is not declared before its properties`));
        continue;
      }
      const payload = propMatch[4]!;
      const colon = payload.indexOf(':');
      if (colon <= 0) {
        diagnostics.push(error('WEB_DSL_BAD_PROPERTY', `Property '${payload}' must be name:value`));
        continue;
      }
      const propName = payload.slice(0, colon).trim();
      const value = payload.slice(colon + 1).trim();
      if (!propName || !value) {
        diagnostics.push(error('WEB_DSL_BAD_PROPERTY', `Property '${payload}' must be name:value`));
        continue;
      }
      rule.properties.push({ name: propName, value });
      continue;
    }

    const ruleMatch = line.match(ruleRegex);
    if (ruleMatch && ruleMatch[1] === alias) {
      const index = Number(ruleMatch[2]!);
      const selector = ruleMatch[3]!.trim();
      if (!selector) {
        diagnostics.push(error('WEB_DSL_BAD_SELECTOR', `Rule ${index} has an empty selector`));
        continue;
      }
      if (selector.startsWith('@')) {
        diagnostics.push(error(
          'WEB_DSL_AT_RULE_UNSUPPORTED',
          `At-rule '${selector}' is not supported; the compact CSS DSL emits flat rules only`,
          'Make the layout fluid instead: width:100%, max-width, clamp(), flex-wrap, and repeat(auto-fit,minmax(min(280px,100%),1fr)).',
        ));
        continue;
      }
      if (rules.has(index)) {
        diagnostics.push(error('WEB_DSL_DUPLICATE_RULE', `Rule ${index} is declared twice`));
        continue;
      }
      rules.set(index, { selector, properties: [] });
      continue;
    }

    diagnostics.push(error('WEB_DSL_BAD_LINE', `Unsupported CSS DSL line: ${line}`));
  }

  if (!alias) {
    diagnostics.push(error('WEB_DSL_EMPTY', 'The CSS DSL needs a stylesheet, e.g. S=arena'));
  }

  const ordered = [...rules.keys()].sort((a, b) => a - b).map(k => rules.get(k)!);
  return { name, rules: ordered, diagnostics };
}
