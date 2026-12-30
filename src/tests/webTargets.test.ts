import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as os from 'os';

import { parseCompactHtmlDsl, parseCompactCssDsl, parseCompactOpcodeDsl } from '../parser/index.js';
import { parse } from '../parser/parser.js';
import { generateHtml, generateCss, generateJs } from '../generator/index.js';
import { buildIr } from '../ir/index.js';
import { parseHtmlForIndex } from '../indexer/htmlParser.js';
import { parseCssForIndex } from '../indexer/cssParser.js';
import { parseOpcodePatch } from '../patch/opcodePatchParser.js';
import { applyOpcodePatches } from '../patch/opcodePatchApplier.js';
import { buildAgentRegistry, buildRepoIndexText } from '../indexer/agentAliasBuilder.js';
import {
  saveAgentAliasRegistry,
  saveAgentNodeRegistry,
  saveAgentRepoIndex,
  saveAgentRepoIndexText,
} from '../indexer/agentAliasStorage.js';

/**
 * HTML, CSS and JavaScript targets. Each one is verified by feeding the generated
 * output back into TMC's own parsers (parseHtmlForIndex / parseCssForIndex) or by
 * executing it, because a file that merely looks right proves nothing.
 */

const PAGE_DSL = [
  'P=arena',
  'P1',
  'P1.T=JJR Arena',
  'P1.L=arena.css',
  'P1.J=arena.js',
  'P2=div id:hud class:"hud panel"',
  'P2.T=HP: 100',
  'P2#1=canvas id:game width:800 height:600',
  'P3=button id:start class:btn',
  'P3.T=Baslat',
  '',
].join('\n');

const CSS_DSL = [
  'S=arena',
  'S1=.hud',
  'S1.P1=background:#111827',
  'S1.P2=color:#e5e7eb',
  'S1.P3=display:flex',
  'S2=#game',
  'S2.P1=border:2px solid #22d3ee',
  'S3=.btn',
  'S3.P1=background:#22d3ee',
  'S3.P2=color:#030712',
  '',
].join('\n');

const JS_DSL = [
  'A=drawHud',
  'A1',
  'A1.2=ctx:object',
  'A1.2=hp:number',
  "A1.6=ctx.fillStyle='#22d3ee'",
  'A1.6=ctx.fillRect(20, 20, 200 * hp, 12)',
  'A5.1=220',
  '',
  'B=drawOrb',
  'B1',
  'B1.2=ctx:object',
  'B1.2=x:number',
  'B1.2=y:number',
  "B1.6=ctx.fillStyle='#f59e0b'",
  'B1.6=ctx.beginPath()',
  'B1.6=ctx.arc(x, y, 14, 0, Math.PI * 2)',
  'B1.6=ctx.fill()',
  'B5.1=ctx',
  '',
].join('\n');

/** A canvas context that records every call and property write. */
function recordingContext(): { ctx: Record<string, unknown>; calls: Array<{ name: string; args: unknown[] }> } {
  const calls: Array<{ name: string; args: unknown[] }> = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get(_target, prop: string) {
      return (...args: unknown[]) => {
        calls.push({ name: prop, args });
      };
    },
    set(_target, prop: string, value) {
      calls.push({ name: `set:${prop}`, args: [value] });
      return true;
    },
  });
  return { ctx, calls };
}

function errorsOf(diagnostics: Array<{ severity: string }>): number {
  return diagnostics.filter(d => d.severity === 'error').length;
}

describe('HTML target', () => {
  it('generates a page whose structure survives TMC\'s own HTML parser', () => {
    const parsed = parseCompactHtmlDsl(PAGE_DSL);
    expect(errorsOf(parsed.diagnostics)).toBe(0);
    const html = generateHtml(parsed.page!);

    // Head wiring the page declared.
    expect(html).toContain('<title>JJR Arena</title>');
    expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    expect(html).toContain('<link rel="stylesheet" href="arena.css">');
    expect(html).toContain('<script src="arena.js"></script>');

    const dom = parseHtmlForIndex(html);
    const all = dom.allElements;

    const hud = all.find(el => el.id === 'hud');
    expect(hud?.tag).toBe('div');
    expect(hud?.classes).toEqual(['hud', 'panel']);
    expect(hud?.textContent).toContain('HP: 100');

    const canvas = all.find(el => el.id === 'game');
    expect(canvas?.tag).toBe('canvas');
    expect(canvas?.attributes.find(a => a.name === 'width')?.value).toBe('800');
    expect(canvas?.attributes.find(a => a.name === 'height')?.value).toBe('600');
    expect(hud?.children.map(c => c.id)).toContain('game');

    const button = all.find(el => el.id === 'start');
    expect(button?.tag).toBe('button');
    expect(button?.textContent?.trim()).toBe('Baslat');
  });

  it('escapes text so model intent can never inject markup', () => {
    const parsed = parseCompactHtmlDsl(
      ['P=index', 'P1', 'P2=div id:msg', 'P2.T=<img src=x onerror=alert(1)> A & B', ''].join('\n'),
    );
    expect(errorsOf(parsed.diagnostics)).toBe(0);
    const html = generateHtml(parsed.page!);

    expect(html).not.toContain('<img src=x');
    const dom = parseHtmlForIndex(html);
    const msg = dom.allElements.find(el => el.id === 'msg');
    // Whatever the parser reports, the raw markup must not have made it through.
    expect(msg?.textContent ?? '').not.toContain('<img');
  });

  it('rejects a text line for an element that was never declared', () => {
    const parsed = parseCompactHtmlDsl(['P=x', 'P1', 'P2.T=hello', ''].join('\n'));
    expect(errorsOf(parsed.diagnostics)).toBeGreaterThan(0);
  });

  it('accepts anchors that resolve and rejects broken ones', () => {
    const linked = parseCompactHtmlDsl([
      'P=site',
      'P1',
      'P2=header id:top',
      'P2#1=a href:#projects class:nav',
      'P2#1.T=Work',
      'P3=main id:projects',
      'P3.T=Projects',
      'P4=a href:# class:placeholder',
      'P4.T=Back to top',
      '',
    ].join('\n'));
    expect(errorsOf(linked.diagnostics)).toBe(0);

    const broken = parseCompactHtmlDsl([
      'P=site',
      'P1',
      'P2=nav id:top',
      'P2#1=a href:#projects class:nav',
      'P2#1.T=Work',
      '',
    ].join('\n'));
    expect(broken.diagnostics.map(d => d.code)).toContain('WEB_DSL_UNRESOLVED_ANCHOR');
  });

  it('reports duplicate ids that would break anchors', () => {
    const parsed = parseCompactHtmlDsl(['P=site', 'P1', 'P2=section id:about', 'P3=section id:about', ''].join('\n'));
    expect(parsed.diagnostics.map(d => d.code)).toContain('WEB_DSL_DUPLICATE_ID');
  });
});

describe('CSS target', () => {
  it('generates rules that survive TMC\'s own CSS parser', () => {
    const parsed = parseCompactCssDsl(CSS_DSL);
    expect(errorsOf(parsed.diagnostics)).toBe(0);
    const css = generateCss(parsed);

    const { rules } = parseCssForIndex(css);
    expect(rules.map(r => r.selector)).toEqual(['.hud', '#game', '.btn']);

    const hud = rules.find(r => r.selector === '.hud')!;
    expect(hud.properties.map(p => `${p.name}: ${p.value}`)).toEqual([
      'background: #111827',
      'color: #e5e7eb',
      'display: flex',
    ]);

    const game = rules.find(r => r.selector === '#game')!;
    expect(game.properties.map(p => `${p.name}: ${p.value}`)).toContain('border: 2px solid #22d3ee');
  });

  it('rejects a property for an undeclared rule', () => {
    const parsed = parseCompactCssDsl(['S=x', 'S1.P1=color:red', ''].join('\n'));
    expect(errorsOf(parsed.diagnostics)).toBeGreaterThan(0);
  });

  it('rejects at-rules and points at fluid alternatives', () => {
    const parsed = parseCompactCssDsl([
      'S=x',
      'S1=@media (max-width: 600px)',
      'S1.P1=display:block',
      '',
    ].join('\n'));
    const diagnostic = parsed.diagnostics.find(d => d.code === 'WEB_DSL_AT_RULE_UNSUPPORTED');
    expect(diagnostic?.severity).toBe('error');
    expect(diagnostic?.hint).toContain('repeat(auto-fit');
  });
});

describe('JavaScript target', () => {
  it('generates canvas code that really draws when run', () => {
    const ast = parseCompactOpcodeDsl(JS_DSL);
    expect(errorsOf(ast.diagnostics)).toBe(0);
    const js = generateJs(buildIr(ast));

    // A page script, not a module.
    expect(js).toContain('function drawHud(ctx, hp)');
    expect(js).not.toContain('export');

    const loaded = new Function(`${js}\nreturn { drawHud, drawOrb };`)() as {
      drawHud: (ctx: Record<string, unknown>, hp: number) => unknown;
      drawOrb: (ctx: Record<string, unknown>, x: number, y: number) => unknown;
    };

    const { ctx, calls } = recordingContext();
    expect(loaded.drawHud(ctx, 0.5)).toBe(220);
    expect(calls[0]).toEqual({ name: 'set:fillStyle', args: ['#22d3ee'] });
    expect(calls[1]).toEqual({ name: 'fillRect', args: [20, 20, 100, 12] });

    const orb = recordingContext();
    const returned = loaded.drawOrb(orb.ctx, 40, 80);
    expect(returned).toBe(orb.ctx);
    expect(orb.calls.map(c => c.name)).toEqual([
      'set:fillStyle', 'beginPath', 'arc', 'fill',
    ]);
    expect(orb.calls[2]!.args).toEqual([40, 80, 14, 0, Math.PI * 2]);
  });

  it('emits a class that runs, with fields initialised', () => {
    const classic = [
      'class Fighter {',
      '  hp: number = 100;',
      '',
      '  pub damage(n: number): number {',
      '    c:hp = this.hp - n;',
      '    ret this.hp;',
      '  }',
      '}',
      '',
    ].join('\n');
    const js = generateJs(buildIr(parse(classic)));
    expect(js).toContain('class Fighter');
    expect(js).toContain('hp = 100;');

    const Fighter = new Function(`${js}\nreturn Fighter;`)() as new () => {
      hp: number;
      damage: (n: number) => number;
    };
    const f = new Fighter();
    expect(f.hp).toBe(100);
    expect(f.damage(30)).toBe(70);
    expect(f.hp).toBe(70);
  });
});

describe('+FILE for web targets', () => {
  let dir: string;
  let tmcDir: string;

  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tmc-web-target-'));
    tmcDir = path.join(dir, '.tmc');
    await fs.writeFile(path.join(dir, 'service.js'), 'export function main() { return 1; }\n', 'utf-8');
    const registry = await buildAgentRegistry({ rootDir: dir });
    await saveAgentAliasRegistry(tmcDir, registry.registry);
    await saveAgentNodeRegistry(tmcDir, registry.nodeRegistry);
    await saveAgentRepoIndex(tmcDir, registry.repoIndex);
    await saveAgentRepoIndexText(tmcDir, buildRepoIndexText(registry.repoIndex));
  });

  afterAll(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('creates an HTML file from lang="html" and the file parses back', async () => {
    const dsl = 'P=hud\\nP1\\nP2=h1 class:title\\nP2.T=JJR Arena';
    const { patches, diagnostics } = parseOpcodePatch(
      `[+FILE path="hud.html" lang="html" dsl="${dsl}"]`
    );
    expect(diagnostics.filter(d => d.severity === 'error')).toEqual([]);
    expect(patches).toHaveLength(1);

    const applied = await applyOpcodePatches({ patches, tmcDir });
    expect(applied.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
    expect(applied.ok).toBe(true);

    const html = await fs.readFile(path.join(dir, 'hud.html'), 'utf-8');
    const dom = parseHtmlForIndex(html);
    const h1 = dom.allElements.find(el => el.tag === 'h1');
    expect(h1?.classes).toEqual(['title']);
    expect(h1?.textContent?.trim()).toBe('JJR Arena');
  });

  it('infers lang from the path when lang= is omitted', async () => {
    const dsl = 'S=hud\\nS1=.title\\nS1.P1=color:#22d3ee';
    const { patches } = parseOpcodePatch(`[+FILE path="hud.css" dsl="${dsl}"]`);
    expect(patches[0]).toMatchObject({ kind: 'create_file', lang: 'css' });

    const applied = await applyOpcodePatches({ patches, tmcDir });
    expect(applied.ok).toBe(true);

    const css = await fs.readFile(path.join(dir, 'hud.css'), 'utf-8');
    expect(parseCssForIndex(css).rules[0]!.selector).toBe('.title');
  });

  it('creates a JavaScript file from lang="javascript"', async () => {
    const dsl = 'A=double\\nA1\\nA1.2=v:number\\nA5.1=v*2';
    const { patches } = parseOpcodePatch(
      `[+FILE path="math.js" lang="javascript" dsl="${dsl}"]`
    );
    expect(patches[0]).toMatchObject({ kind: 'create_file', lang: 'javascript' });

    const applied = await applyOpcodePatches({ patches, tmcDir });
    expect(applied.ok).toBe(true);

    const js = await fs.readFile(path.join(dir, 'math.js'), 'utf-8');
    const double = new Function(`${js}\nreturn double;`)() as (v: number) => number;
    expect(double(21)).toBe(42);
  });
});
