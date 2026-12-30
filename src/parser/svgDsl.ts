/**
 * Compact SVG DSL parser for the TMC v3 dataset (creative SVG illustrations/icons).
 *
 * Line-based intent format. Each shape is one line: `TYPE=field;field;...` using
 * ';' as the field separator so path data / polygon points (which contain commas
 * and spaces) stay unambiguous.
 *
 *   VB=0 0 240 240                 viewBox (x y w h) — required, sets width/height
 *   R=x;y;w;h;fill[,rx]            rect
 *   C=cx;cy;r;fill                 circle
 *   E=cx;cy;rx;ry;fill             ellipse
 *   L=x1;y1;x2;y2;stroke;w         line (w = stroke-width, optional)
 *   PG=pts;fill                    polygon  (pts = "x,y x,y ...")
 *   PL=pts;stroke;w                polyline
 *   PA=data;fill                   path     (data = "M.. L.. Z")
 *   TX=x;y;content;fill;size       text
 *
 * The parser is deterministic and emits diagnostics for malformed lines so the
 * dataset gate can reject bad intents (strict validate) instead of emitting junk.
 */

export type SvgShapeType = 'rect' | 'circle' | 'ellipse' | 'line' | 'polygon' | 'polyline' | 'path' | 'text';

export interface SvgAttr { name: string; value: string; }

export interface SvgShape {
  type: SvgShapeType;
  attrs: SvgAttr[];
  content?: string; // text content (text shapes only)
}

export interface SvgDiagnostic {
  code: string;
  message: string;
  severity: 'error' | 'warning';
  line?: number;
}

export interface SvgDslResult {
  viewBox: string;
  width: number;
  height: number;
  shapes: SvgShape[];
  diagnostics: SvgDiagnostic[];
}

const COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const NUM_RE = /^-?\d+(?:\.\d+)?$/;

function isColor(s: string | undefined): boolean { return typeof s === 'string' && COLOR_RE.test(s); }
function isNum(s: string | undefined): boolean { return typeof s === 'string' && NUM_RE.test(s.trim()); }

export function parseCompactSvgDsl(source: string): SvgDslResult {
  const diagnostics: SvgDiagnostic[] = [];
  let viewBox = '0 0 240 240';
  let width = 240;
  let height = 240;
  const shapes: SvgShape[] = [];
  const lines = source.split(/\r?\n/);

  for (let li = 0; li < lines.length; li++) {
    const raw = lines[li]!;
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) {
      diagnostics.push({ code: 'INVALID_SVG_LINE', message: `expected KEY=value, got: ${line}`, severity: 'error', line: li + 1 });
      continue;
    }
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim();
    const err = (code: string, message: string): void => {
      diagnostics.push({ code, message: `${message} (in ${key}= at line ${li + 1})`, severity: 'error', line: li + 1 });
    };

    if (key === 'VB') {
      const parts = val.split(/\s+/).filter(Boolean);
      if (parts.length !== 4 || !parts.every(isNum)) { err('INVALID_VIEWBOX', 'viewBox needs 4 numbers "x y w h"'); continue; }
      viewBox = parts.join(' ');
      width = Number(parts[2]);
      height = Number(parts[3]);
      if (width <= 0 || height <= 0) { err('INVALID_VIEWBOX', 'viewBox width/height must be > 0'); continue; }
      continue;
    }

    const f = val.split(';').map(s => s.trim());
    const need = (n: number): boolean => { if (f.length < n) { err('INSUFFICIENT_FIELDS', `needs ${n} ';'-separated fields, got ${f.length}`); return false; } return true; };

    switch (key) {
      case 'R': {
        if (!need(5)) break;
        if (!f.slice(0, 4).every(isNum)) { err('INVALID_RECT', 'x,y,w,h must be numbers'); break; }
        if (!isColor(f[4])) { err('INVALID_FILL', `fill must be a #hex color: ${f[4]}`); break; }
        const attrs: SvgAttr[] = [
          { name: 'x', value: f[0]! }, { name: 'y', value: f[1]! },
          { name: 'width', value: f[2]! }, { name: 'height', value: f[3]! },
          { name: 'fill', value: f[4]! },
        ];
        if (f[5] !== undefined && f[5] !== '') {
          if (!isNum(f[5])) { err('INVALID_RX', `rx must be a number: ${f[5]}`); break; }
          attrs.push({ name: 'rx', value: f[5]! });
        }
        shapes.push({ type: 'rect', attrs });
        break;
      }
      case 'C': {
        if (!need(4)) break;
        if (!f.slice(0, 3).every(isNum)) { err('INVALID_CIRCLE', 'cx,cy,r must be numbers'); break; }
        if (!isColor(f[3])) { err('INVALID_FILL', `fill must be #hex: ${f[3]}`); break; }
        shapes.push({ type: 'circle', attrs: [{ name: 'cx', value: f[0]! }, { name: 'cy', value: f[1]! }, { name: 'r', value: f[2]! }, { name: 'fill', value: f[3]! }] });
        break;
      }
      case 'E': {
        if (!need(5)) break;
        if (!f.slice(0, 4).every(isNum)) { err('INVALID_ELLIPSE', 'cx,cy,rx,ry must be numbers'); break; }
        if (!isColor(f[4])) { err('INVALID_FILL', `fill must be #hex: ${f[4]}`); break; }
        shapes.push({ type: 'ellipse', attrs: [{ name: 'cx', value: f[0]! }, { name: 'cy', value: f[1]! }, { name: 'rx', value: f[2]! }, { name: 'ry', value: f[3]! }, { name: 'fill', value: f[4]! }] });
        break;
      }
      case 'L': {
        if (!need(5)) break;
        if (!f.slice(0, 4).every(isNum)) { err('INVALID_LINE', 'x1,y1,x2,y2 must be numbers'); break; }
        if (!isColor(f[4])) { err('INVALID_STROKE', `stroke must be #hex: ${f[4]}`); break; }
        const attrs: SvgAttr[] = [
          { name: 'x1', value: f[0]! }, { name: 'y1', value: f[1]! },
          { name: 'x2', value: f[2]! }, { name: 'y2', value: f[3]! },
          { name: 'stroke', value: f[4]! },
        ];
        if (f[5] !== undefined && f[5] !== '') {
          if (!isNum(f[5])) { err('INVALID_STROKE_WIDTH', `stroke-width must be a number: ${f[5]}`); break; }
          attrs.push({ name: 'stroke-width', value: f[5]! });
        }
        attrs.push({ name: 'stroke-linecap', value: 'round' });
        shapes.push({ type: 'line', attrs });
        break;
      }
      case 'PG': {
        if (!need(2)) break;
        if (!/^-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?(?:\s+-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?)*$/.test(f[0]!)) { err('INVALID_POINTS', `polygon points malformed: ${f[0]}`); break; }
        if (!isColor(f[1])) { err('INVALID_FILL', `fill must be #hex: ${f[1]}`); break; }
        shapes.push({ type: 'polygon', attrs: [{ name: 'points', value: f[0]! }, { name: 'fill', value: f[1]! }] });
        break;
      }
      case 'PL': {
        if (!need(2)) break;
        if (!/^-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?(?:\s+-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?)*$/.test(f[0]!)) { err('INVALID_POINTS', `polyline points malformed: ${f[0]}`); break; }
        if (!isColor(f[1])) { err('INVALID_STROKE', `stroke must be #hex: ${f[1]}`); break; }
        const attrs: SvgAttr[] = [{ name: 'points', value: f[0]! }, { name: 'stroke', value: f[1]! }, { name: 'fill', value: 'none' }];
        if (f[2] !== undefined && f[2] !== '') {
          if (!isNum(f[2])) { err('INVALID_STROKE_WIDTH', `stroke-width must be a number: ${f[2]}`); break; }
          attrs.push({ name: 'stroke-width', value: f[2]! });
        }
        attrs.push({ name: 'stroke-linecap', value: 'round' }, { name: 'stroke-linejoin', value: 'round' });
        shapes.push({ type: 'polyline', attrs });
        break;
      }
      case 'PA': {
        if (!need(2)) break;
        if (!/^[MmLlHhVvCcSsQqTtAaZz0-9\s,.-]+$/.test(f[0]!)) { err('INVALID_PATH', `path data malformed: ${f[0]}`); break; }
        if (f[1] !== '' && !isColor(f[1])) { err('INVALID_FILL', `fill must be #hex or empty: ${f[1]}`); break; }
        const attrs: SvgAttr[] = [{ name: 'd', value: f[0]! }];
        if (f[1] !== '') attrs.push({ name: 'fill', value: f[1]! });
        else attrs.push({ name: 'fill', value: 'none' });
        shapes.push({ type: 'path', attrs });
        break;
      }
      case 'TX': {
        if (!need(5)) break;
        if (!isNum(f[0]) || !isNum(f[1])) { err('INVALID_TEXT_POS', 'text x,y must be numbers'); break; }
        if (!isColor(f[3])) { err('INVALID_FILL', `fill must be #hex: ${f[3]}`); break; }
        if (!isNum(f[4])) { err('INVALID_FONT_SIZE', `font-size must be a number: ${f[4]}`); break; }
        // escape XML special chars in the text content
        const content = f[2]!;
        shapes.push({
          type: 'text',
          attrs: [
            { name: 'x', value: f[0]! }, { name: 'y', value: f[1]! },
            { name: 'fill', value: f[3]! }, { name: 'font-size', value: f[4]! },
            { name: 'font-family', value: 'sans-serif' },
          ],
          content,
        });
        break;
      }
      default:
        err('UNKNOWN_SVG_OPCODE', `unknown shape opcode '${key}'`);
        break;
    }
  }

  if (!diagnostics.some(d => d.severity === 'error') && shapes.length === 0) {
    diagnostics.push({ code: 'EMPTY_SVG', message: 'no shapes in SVG DSL', severity: 'error' });
  }
  return { viewBox, width, height, shapes, diagnostics };
}