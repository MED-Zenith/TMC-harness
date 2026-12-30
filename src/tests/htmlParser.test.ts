import { describe, it, expect } from 'vitest';
import { parseHtmlForIndex, buildHtmlAliases } from '../indexer/htmlParser.js';

describe('HTML Parser', () => {
  describe('parseHtmlForIndex', () => {
    it('should parse a simple HTML document', () => {
      const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <title>Test</title>
</head>
<body>
  <div id="app" class="container">
    <h1>Hello World</h1>
    <p class="intro">Welcome</p>
  </div>
</body>
</html>`;
      const result = parseHtmlForIndex(html);
      expect(result.allElements.length).toBeGreaterThan(0);

      // Should find html, head, title, body, div#app, h1, p.intro
      const tags = result.allElements.map(e => e.tag);
      expect(tags).toContain('html');
      expect(tags).toContain('body');
      expect(tags).toContain('div');
      expect(tags).toContain('h1');
      expect(tags).toContain('p');
    });

    it('should extract id and class attributes', () => {
      const html = '<div id="main" class="wrapper dark-theme"></div>';
      const result = parseHtmlForIndex(html);
      const div = result.allElements.find(e => e.tag === 'div');
      expect(div).toBeDefined();
      expect(div!.id).toBe('main');
      expect(div!.classes).toEqual(['wrapper', 'dark-theme']);
    });

    it('should handle self-closing and void elements', () => {
      const html = `<div>
  <img src="logo.png" alt="Logo">
  <br>
  <input type="text" name="query">
  <hr />
</div>`;
      const result = parseHtmlForIndex(html);
      const tags = result.allElements.map(e => e.tag);
      expect(tags).toContain('img');
      expect(tags).toContain('br');
      expect(tags).toContain('input');
      expect(tags).toContain('hr');
    });

    it('should extract text content', () => {
      const html = '<h1>Hello World</h1>';
      const result = parseHtmlForIndex(html);
      const h1 = result.allElements.find(e => e.tag === 'h1');
      expect(h1).toBeDefined();
      expect(h1!.textContent).toBe('Hello World');
    });

    it('should handle nested elements', () => {
      const html = `<nav>
  <ul>
    <li><a href="/">Home</a></li>
    <li><a href="/about">About</a></li>
  </ul>
</nav>`;
      const result = parseHtmlForIndex(html);
      const nav = result.allElements.find(e => e.tag === 'nav');
      expect(nav).toBeDefined();
      expect(nav!.children.length).toBeGreaterThan(0);
    });

    it('should parse attributes correctly', () => {
      const html = '<a href="/page" target="_blank" data-value="42">Link</a>';
      const result = parseHtmlForIndex(html);
      const a = result.allElements.find(e => e.tag === 'a');
      expect(a).toBeDefined();
      expect(a!.attributes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'href', value: '/page' }),
          expect.objectContaining({ name: 'target', value: '_blank' }),
          expect.objectContaining({ name: 'data-value', value: '42' }),
        ])
      );
    });
  });

  describe('buildHtmlAliases', () => {
    it('should generate symbol entries for HTML elements', () => {
      const html = `<div id="app" class="container">
  <h1>Title</h1>
  <p class="desc">Description</p>
</div>`;
      const result = buildHtmlAliases({
        source: html,
        fileAlias: 'A',
        normRel: 'index.html',
        existingByKey: new Map(),
      });

      expect(result.symbols.length).toBeGreaterThan(0);
      // All symbols should have html-element kind
      for (const sym of result.symbols) {
        expect(sym.kind).toBe('html-element');
        expect(sym.alias).toMatch(/^A\.H\d+$/);
        expect(sym.fileAlias).toBe('A');
      }
    });

    it('should generate attribute nodes', () => {
      const html = '<a href="/page" target="_blank">Link</a>';
      const result = buildHtmlAliases({
        source: html,
        fileAlias: 'A',
        normRel: 'index.html',
        existingByKey: new Map(),
      });

      // Should have attribute nodes for href and target (id and class are excluded)
      const attrNodes = result.nodes.filter(n => n.kind === 'html-attr');
      expect(attrNodes.length).toBe(2);
      expect(attrNodes[0]!.alias).toMatch(/^A\.H\d+\.AT\d+$/);
    });

    it('should generate text content nodes', () => {
      const html = '<h1>Hello World</h1>';
      const result = buildHtmlAliases({
        source: html,
        fileAlias: 'A',
        normRel: 'index.html',
        existingByKey: new Map(),
      });

      const textNodes = result.nodes.filter(n => n.kind === 'html-text');
      expect(textNodes.length).toBe(1);
      expect(textNodes[0]!.description).toContain('Hello World');
    });

    it('should generate child element nodes', () => {
      const html = `<div id="app">
  <h1>Title</h1>
  <p>Content</p>
</div>`;
      const result = buildHtmlAliases({
        source: html,
        fileAlias: 'A',
        normRel: 'index.html',
        existingByKey: new Map(),
      });

      const childNodes = result.nodes.filter(n => n.kind === 'html-child');
      expect(childNodes.length).toBeGreaterThan(0);
    });

    it('should use id in signature when available', () => {
      const html = '<div id="sidebar"></div>';
      const result = buildHtmlAliases({
        source: html,
        fileAlias: 'A',
        normRel: 'index.html',
        existingByKey: new Map(),
      });

      const sym = result.symbols[0]!;
      expect(sym.signature).toBe('div#sidebar');
      expect(sym.name).toBe('#sidebar');
    });

    it('should use class in signature when no id', () => {
      const html = '<div class="card highlight"></div>';
      const result = buildHtmlAliases({
        source: html,
        fileAlias: 'A',
        normRel: 'index.html',
        existingByKey: new Map(),
      });

      const sym = result.symbols[0]!;
      expect(sym.signature).toBe('div.card.highlight');
      expect(sym.name).toBe('.card');
    });

    it('should reuse existing aliases from existingByKey', () => {
      const html = '<div id="app"></div>';
      const existingByKey = new Map([
        ['symbol:html:index.html:div#app:L1', 'A.H5'],
      ]);

      const result = buildHtmlAliases({
        source: html,
        fileAlias: 'A',
        normRel: 'index.html',
        existingByKey,
      });

      expect(result.symbols[0]!.alias).toBe('A.H5');
    });
  });
});
