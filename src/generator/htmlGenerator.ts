import type { HtmlPage, WebDslElement } from '../parser/compactWebDsl.js';

/** Elements that must not be given a closing tag. */
const VOID_ELEMENTS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

// Built by concatenation so the entities cannot be silently collapsed.
const AMP = '&' + 'amp;';
const LT = '&' + 'lt;';
const GT = '&' + 'gt;';
const QUOT = '&' + 'quot;';

function escapeText(text: string): string {
  return text.replace(/&/g, AMP).replace(/</g, LT).replace(/>/g, GT);
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, AMP).replace(/"/g, QUOT).replace(/</g, LT).replace(/>/g, GT);
}

function renderElement(el: WebDslElement, depth: number, out: string[]): void {
  const pad = '  '.repeat(depth);
  const attrs = el.attrs.map(a => ` ${a.name}="${escapeAttr(a.value)}"`).join('');
  const open = `${pad}<${el.tag}${attrs}>`;

  if (VOID_ELEMENTS.has(el.tag)) {
    out.push(open);
    return;
  }

  const hasChildren = el.children.length > 0;
  if (!el.text && !hasChildren) {
    out.push(`${open}</${el.tag}>`);
    return;
  }

  out.push(open);
  if (el.text) {
    out.push(`${pad}  ${escapeText(el.text)}`);
  }
  for (const child of el.children) {
    renderElement(child, depth + 1, out);
  }
  out.push(`${pad}</${el.tag}>`);
}

/**
 * Render an HTML page from the compact web DSL.
 *
 * Text and attribute values are escaped here, because the DSL never carries
 * markup: an element is a tag plus attributes plus text, and anything the model
 * writes as text must stay text.
 */
export function generateHtml(page: HtmlPage): string {
  const out: string[] = [];
  out.push('<!DOCTYPE html>');
  out.push('<html lang="en">');
  out.push('<head>');
  out.push('  <meta charset="utf-8">');
  out.push('  <meta name="viewport" content="width=device-width, initial-scale=1">');
  out.push(`  <title>${escapeText(page.title)}</title>`);
  for (const sheet of page.stylesheets) {
    out.push(`  <link rel="stylesheet" href="${escapeAttr(sheet)}">`);
  }
  out.push('</head>');
  out.push('<body>');

  for (const el of page.body) {
    renderElement(el, 1, out);
  }

  for (const src of page.scripts) {
    out.push(`  <script src="${escapeAttr(src)}"></script>`);
  }

  out.push('</body>');
  out.push('</html>');
  return `${out.join('\n')}\n`;
}
