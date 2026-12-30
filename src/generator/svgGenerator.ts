import type { SvgDslResult, SvgShape } from '../parser/svgDsl.js';

/**
 * Render an SVG document from the compact SVG DSL.
 *
 * Output is deterministic: a single <svg> root with a consistent viewBox, then
 * one element per shape in DSL order. Each element carries its attributes once
 * (no duplicate XML attributes), and text content is XML-escaped so the result
 * is always well-formed.
 */
function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function renderAttrs(shape: SvgShape): string {
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const a of shape.attrs) {
    if (seen.has(a.name)) continue; // guarantee no duplicate attributes per element
    seen.add(a.name);
    parts.push(`${a.name}="${escapeXml(a.value)}"`);
  }
  return parts.join(' ');
}

function renderShape(shape: SvgShape): string {
  const attrs = renderAttrs(shape);
  if (shape.type === 'text') {
    return `  <text ${attrs}>${escapeXml(shape.content ?? '')}</text>`;
  }
  return `  <${shape.type} ${attrs}/>`;
}

export function generateSvg(result: SvgDslResult): string {
  const { viewBox, width, height, shapes } = result;
  const out: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${escapeXml(viewBox)}" width="${width}" height="${height}">`,
  ];
  for (const shape of shapes) out.push(renderShape(shape));
  out.push('</svg>');
  return `${out.join('\n')}\n`;
}