import { describe, it, expect } from 'vitest';
import { parseCssForIndex, buildCssAliases } from '../indexer/cssParser.js';

describe('CSS Parser', () => {
  describe('parseCssForIndex', () => {
    it('should parse simple CSS rules', () => {
      const css = `body {
  margin: 0;
  padding: 0;
  font-family: Arial, sans-serif;
}

.container {
  max-width: 1200px;
  margin: 0 auto;
}`;
      const result = parseCssForIndex(css);
      expect(result.rules.length).toBe(2);
      expect(result.rules[0]!.selector).toBe('body');
      expect(result.rules[0]!.properties.length).toBe(3);
      expect(result.rules[1]!.selector).toBe('.container');
      expect(result.rules[1]!.properties.length).toBe(2);
    });

    it('should parse id selectors', () => {
      const css = `#header {
  background: #333;
  color: white;
}`;
      const result = parseCssForIndex(css);
      expect(result.rules.length).toBe(1);
      expect(result.rules[0]!.selector).toBe('#header');
    });

    it('should parse complex selectors', () => {
      const css = `.nav > ul li a:hover {
  color: red;
  text-decoration: underline;
}`;
      const result = parseCssForIndex(css);
      expect(result.rules.length).toBe(1);
      expect(result.rules[0]!.selector).toBe('.nav > ul li a:hover');
    });

    it('should parse property names and values', () => {
      const css = `.card {
  border-radius: 8px;
  box-shadow: 0 2px 4px rgba(0,0,0,0.1);
  background-color: #fff;
}`;
      const result = parseCssForIndex(css);
      const props = result.rules[0]!.properties;
      expect(props.length).toBe(3);
      expect(props[0]!.name).toBe('border-radius');
      expect(props[0]!.value).toBe('8px');
      expect(props[1]!.name).toBe('box-shadow');
      expect(props[2]!.name).toBe('background-color');
      expect(props[2]!.value).toBe('#fff');
    });

    it('should handle @media rules', () => {
      const css = `@media (max-width: 768px) {
  .container {
    padding: 10px;
  }
  .sidebar {
    display: none;
  }
}`;
      const result = parseCssForIndex(css);
      expect(result.rules.length).toBe(1);
      expect(result.rules[0]!.selector).toBe('@media (max-width: 768px)');
      expect(result.rules[0]!.nested).toBeDefined();
      expect(result.rules[0]!.nested!.length).toBe(2);
    });

    it('should handle empty rules', () => {
      const css = `.empty {}`;
      const result = parseCssForIndex(css);
      expect(result.rules.length).toBe(1);
      expect(result.rules[0]!.selector).toBe('.empty');
      expect(result.rules[0]!.properties.length).toBe(0);
    });

    it('should keep properties of single-line rules', () => {
      // Regression: depth was decremented by the line's own `}` before the
      // `depth === 1` guard ran, so single-line rules yielded no properties.
      const result = parseCssForIndex('.a { color: red; }');
      expect(result.rules).toHaveLength(1);
      expect(result.rules[0]!.properties).toHaveLength(1);
      expect(result.rules[0]!.properties[0]!.name).toBe('color');
      expect(result.rules[0]!.properties[0]!.value).toBe('red');
    });

    it('should split multiple declarations in a single-line rule', () => {
      const result = parseCssForIndex('.a { color: blue; font-size: 1px; }');
      expect(result.rules[0]!.properties.map(p => p.name)).toEqual(['color', 'font-size']);
      expect(result.rules[0]!.properties.map(p => p.value)).toEqual(['blue', '1px']);
    });

    it('should keep the last declaration when it shares the closing-brace line', () => {
      const result = parseCssForIndex('.b {\n  margin: 0;\n  padding: 2px }\n');
      expect(result.rules[0]!.properties.map(p => p.name)).toEqual(['margin', 'padding']);
    });

    it('should skip @import and @charset', () => {
      const css = `@import url('fonts.css');
@charset "UTF-8";

.main {
  color: black;
}`;
      const result = parseCssForIndex(css);
      // Should find .main but not @import/@charset as rules
      const mainRule = result.rules.find(r => r.selector === '.main');
      expect(mainRule).toBeDefined();
    });

    it('should parse pseudo-classes and pseudo-elements', () => {
      const css = `a::before {
  content: "→";
}

button:focus-visible {
  outline: 2px solid blue;
}`;
      const result = parseCssForIndex(css);
      expect(result.rules.length).toBe(2);
      expect(result.rules[0]!.selector).toBe('a::before');
      expect(result.rules[1]!.selector).toBe('button:focus-visible');
    });

    it('should track line numbers', () => {
      const css = `/* line 1 */
/* line 2 */
.rule1 {
  color: red;
}

.rule2 {
  color: blue;
}`;
      const result = parseCssForIndex(css);
      expect(result.rules[0]!.startLine).toBeLessThan(result.rules[1]!.startLine);
      // .rule1 property should have its correct line
      expect(result.rules[0]!.properties[0]!.line).toBeGreaterThan(0);
    });
  });

  describe('buildCssAliases', () => {
    it('should generate symbol entries for CSS rules', () => {
      const css = `.header {
  background: #333;
}

.footer {
  padding: 20px;
}`;
      const result = buildCssAliases({
        source: css,
        fileAlias: 'A',
        normRel: 'styles.css',
        existingByKey: new Map(),
      });

      expect(result.symbols.length).toBe(2);
      for (const sym of result.symbols) {
        expect(sym.kind).toBe('css-rule');
        expect(sym.alias).toMatch(/^A\.S\d+$/);
        expect(sym.fileAlias).toBe('A');
      }

      expect(result.symbols[0]!.name).toBe('.header');
      expect(result.symbols[1]!.name).toBe('.footer');
    });

    it('should generate property nodes', () => {
      const css = `.card {
  border: 1px solid #ccc;
  border-radius: 4px;
  padding: 16px;
}`;
      const result = buildCssAliases({
        source: css,
        fileAlias: 'A',
        normRel: 'styles.css',
        existingByKey: new Map(),
      });

      const propNodes = result.nodes.filter(n => n.kind === 'css-property');
      expect(propNodes.length).toBe(3);
      expect(propNodes[0]!.alias).toMatch(/^A\.S\d+\.P\d+$/);
      expect(propNodes[0]!.description).toContain('border');
    });

    it('should reuse existing aliases from existingByKey', () => {
      const css = `.header { color: red; }`;
      const existingByKey = new Map([
        ['symbol:css:styles.css:.header:L1', 'A.S3'],
      ]);

      const result = buildCssAliases({
        source: css,
        fileAlias: 'A',
        normRel: 'styles.css',
        existingByKey,
      });

      expect(result.symbols[0]!.alias).toBe('A.S3');
    });

    it('should handle nested @media rules', () => {
      const css = `@media (max-width: 768px) {
  .container {
    padding: 10px;
  }
}`;
      const result = buildCssAliases({
        source: css,
        fileAlias: 'A',
        normRel: 'styles.css',
        existingByKey: new Map(),
      });

      // Should have the @media rule AND the nested .container rule
      expect(result.symbols.length).toBe(2);
      const mediaRule = result.symbols.find(s => s.name.startsWith('@media'));
      const containerRule = result.symbols.find(s => s.name === '.container');
      expect(mediaRule).toBeDefined();
      expect(containerRule).toBeDefined();
    });

    it('should handle CSS custom properties', () => {
      const css = `:root {
  --primary-color: #3498db;
  --secondary-color: #2ecc71;
  --font-size: 16px;
}`;
      const result = buildCssAliases({
        source: css,
        fileAlias: 'A',
        normRel: 'styles.css',
        existingByKey: new Map(),
      });

      expect(result.symbols.length).toBe(1);
      expect(result.symbols[0]!.name).toBe(':root');

      const propNodes = result.nodes.filter(n => n.kind === 'css-property');
      expect(propNodes.length).toBe(3);
      expect(propNodes[0]!.description).toContain('--primary-color');
    });
  });
});
