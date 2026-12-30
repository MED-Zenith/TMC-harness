/**
 * Can the create-file path produce a real class?
 *
 * JJR is full of them — `SpatialHash`, `DialogueDirector`, `ArenaWorld` — so if
 * `+FILE` cannot emit a class, a large part of the user's actual work is out of
 * reach. This tries the compact DSL and the full TMC grammar and records what
 * each one does rather than what it should do.
 */

import { parseCompactOpcodeDsl } from '../parser/compactOpcodeParser.js';
import { parse } from '../parser/parser.js';
import { buildIr } from '../ir/irBuilder.js';
import { generate } from '../generator/tsGenerator.js';
import { generatePython } from '../generator/pythonGenerator.js';

async function main() {
  // ── 1. Compact DSL with a class ────────────────────────────────────────
  console.log('=== 1. compact opcode, sinif iceren ===');
  const compact = [
    'A=Health',
    'A1',
    'A1.2=max:number',
    'A4#1.1=hp',
    'A4#1.2=max',
    'A5.1=hp',
  ].join('\n');
  const a1 = parseCompactOpcodeDsl(compact);
  console.log('diags:', JSON.stringify(a1.diagnostics.map(d => `${d.code}: ${d.message}`)));
  if (!a1.diagnostics.length) {
    console.log(await generate(buildIr({ nodes: a1.nodes, diagnostics: a1.diagnostics } as never)));
  }

  // ── 2. Full TMC grammar, a class ───────────────────────────────────────
  console.log('=== 2. tam TMC dili, sinif ===');
  const full = `class Health {
  max: number = 100;
  hp: number = 100;

  pub damage(n: number): number {
    ret this.hp - n;
  }

  pub isAlive(): boolean {
    ret this.hp > 0;
  }
}`;
  const a2 = parse(full);
  const errs = a2.diagnostics.filter(d => d.severity === 'error');
  console.log('diags:', JSON.stringify(errs.map(d => `${d.code}: ${d.message}`)));
  if (!errs.length) {
    const ir = buildIr(a2);
    const irErr = ir.diagnostics.filter(d => d.severity === 'error');
    console.log('ir diags:', JSON.stringify(irErr.map(d => d.code)));
    if (!irErr.length) {
      console.log('--- TS ---');
      console.log(await generate(ir));
      console.log('--- PY ---');
      console.log(generatePython(ir));
    }
  }

  // ── 3. Interface, which the full grammar does support ──────────────────
  console.log('=== 3. tam TMC dili, interface ===');
  const intf = `intf Health { max: number hp: number }`;
  const a3 = parse(intf);
  const e3 = a3.diagnostics.filter(d => d.severity === 'error');
  console.log('diags:', JSON.stringify(e3.map(d => d.code)));
  if (!e3.length) {
    console.log(await generate(buildIr(a3)));
  }
}

main().catch(e => { console.error(e); process.exit(1); });
