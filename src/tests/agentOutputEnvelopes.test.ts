import { describe, it, expect } from 'vitest';
import { parseAgentOutput } from '../agents/agentOutputParser.js';

/**
 * Free-tier models wrap the answer in a reasoning envelope, or answer with raw
 * target-language source inside a ```tmc fence. Both shapes were scored as
 * "unparseable", which understated the pipeline and looked like a DSL failure.
 */
describe('parseAgentOutput envelope handling', () => {
  it('strips a reasoning preamble before the fence', () => {
    const raw = [
      'We need answer constrained. Need create config.ts...',
      'Let me think about the grammar. The protocol says...',
      '```tmc',
      '+FILE path="add.py" lang="python"',
      '  A=add',
      '  A1',
      '  A5.1=1',
      '```',
    ].join('\n');

    const r = parseAgentOutput(raw);
    expect(r.kind).toBe('patch');
    if (r.kind === 'patch') {
      expect(r.patch).toContain('+FILE path="add.py"');
    }
  });

  it('keeps a clean fenced patch untouched', () => {
    const raw = '```tmc\n[+FILE path="a.py" lang="python" dsl="A=f\\nA1"]\n```';
    const r = parseAgentOutput(raw);
    expect(r.kind).toBe('patch');
    if (r.kind === 'patch') expect(r.patch).toBe('[+FILE path="a.py" lang="python" dsl="A=f\\nA1"]');
  });

  it('keeps a plain PATCH: block working', () => {
    const r = parseAgentOutput('PATCH:\n[A.F1.R1 expr=result]');
    expect(r.kind).toBe('patch');
    if (r.kind === 'patch') expect(r.patch).toContain('A.F1.R1');
  });

  it('accepts a PATCH header without the colon', () => {
    // Models write the header both ways. Requiring the colon left the un-stripped
    // "PATCH" line in front of the payload, so a correct bare +FILE patch (which is
    // not bracket-delimited) was reported as INVALID_AGENT_OUTPUT.
    const r = parseAgentOutput(
      'PATCH\n+FILE path="src/stats.py" lang="python" dsl="A=mean\\nA1\\nA1.2=a:n\\nA1.3=b:n\\nA5.1=(a+b)/2"'
    );
    expect(r.kind).toBe('patch');
    if (r.kind === 'patch') {
      expect(r.patch).toContain('+FILE path="src/stats.py"');
    }
  });

  it('accepts the whole patch on one line after PATCH=', () => {
    // Real models write `PATCH=[+FILE ...]`. The header hid the payload from every
    // later check and the run failed as INVALID_AGENT_OUTPUT even though the
    // opcode itself was exactly right.
    const r = parseAgentOutput(
      'PATCH=[+FILE path="hud.html" lang="html" dsl="P=hud\\nP1\\nP1.T=HUD\\nP2=div id:hud class:panel\\nP2#1=canvas id:board width:800 height:600"]'
    );
    expect(r.kind).toBe('patch');
    if (r.kind === 'patch') {
      expect(r.patch).toContain('[+FILE path="hud.html"');
    }
  });

  it('does not reject a web patch whose class: attribute looks like a keyword', () => {
    // `class:panel` matches the TS `class` keyword heuristic; the patch must still
    // be recognised because insert opcodes start with a plus.
    const r = parseAgentOutput('[+FILE path="hud.html" lang="html" dsl="P=hud\\nP2=div id:hud class:panel"]');
    expect(r.kind).toBe('patch');
  });

  it('still classifies a bare NOOP as noop', () => {
    const r = parseAgentOutput('NOOP:\nreason=interfaces are not expressible');
    expect(r.kind).toBe('noop');
  });

  it('still rejects unadorned TypeScript source', () => {
    const r = parseAgentOutput('def f():\n    return 1');
    expect(r.kind).toBe('invalid');
  });

  it('does not strip everything when there is no fence at all', () => {
    const r = parseAgentOutput('NOOP:\nreason=nope');
    expect(r.kind).toBe('noop');
  });
});
