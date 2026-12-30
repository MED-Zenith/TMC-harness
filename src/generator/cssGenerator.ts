import type { CssDslResult } from '../parser/compactWebDsl.js';

/**
 * Render a stylesheet from the compact CSS DSL.
 *
 * Selectors and values are taken verbatim: the DSL carries them as intent and CSS
 * has no escaping to do beyond what the author wrote. Rules and properties keep
 * their declaration order so the output is deterministic.
 */
export function generateCss(result: CssDslResult): string {
  const blocks = result.rules.map(rule => {
    const props = rule.properties.map(p => `  ${p.name}: ${p.value};`);
    return `${rule.selector} {\n${props.join('\n')}\n}`;
  });

  if (blocks.length === 0) {
    return '/* no rules */\n';
  }
  return `${blocks.join('\n\n')}\n`;
}
