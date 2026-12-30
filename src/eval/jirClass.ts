/**
 * TMC against a real class from the user's own project.
 *
 * `SpatialHash` is taken from JJR's `meguna_vs_gojo_systems.js`. It is not a
 * convenient sample: it has a constructor with a default, a Map, nested loops,
 * and a template literal. Recording what TMC produces for it — including where
 * it stops — is more useful than another synthetic fixture.
 */

import { writeFileSync, mkdtempSync } from 'fs';
import { execFileSync } from 'child_process';
import { tmpdir } from 'os';
import { join } from 'path';
import { parse } from '../parser/parser.js';
import { buildIr } from '../ir/irBuilder.js';
import { generate } from '../generator/tsGenerator.js';

// The first two methods of SpatialHash, in TMC's own grammar.
const TMC_SOURCE = `class SpatialHash {
  cellSize: number = 240;
  cells: any = new Map();

  pub constructor(size: number) {
    c:cellSize = size;
    c:cells = new Map();
  }

  pub clear(): void {
    ret void this.cells.clear();
  }

  pub key(x: number, y: number): string {
    ret x + "," + y;
  }
}`;

async function main() {
  console.log('=== JJR / SpatialHash -> TMC dili ===');
  console.log(TMC_SOURCE);
  console.log('');

  const ast = parse(TMC_SOURCE);
  const errs = ast.diagnostics.filter(d => d.severity === 'error');
  if (errs.length) {
    console.log('PARSE HATALARI:');
    for (const e of errs) console.log(`  [${e.code}] ${e.message}`);
    return;
  }
  console.log('parse: temiz');

  const ir = buildIr(ast);
  const irErrs = ir.diagnostics.filter(d => d.severity === 'error');
  if (irErrs.length) {
    console.log('IR HATALARI:');
    for (const e of irErrs) console.log(`  [${e.code}] ${e.message}`);
    return;
  }
  console.log('ir: temiz');

  const ts = await generate(ir);
  console.log('');
  console.log('=== uretilen TypeScript ===');
  console.log(ts);

  // Does it actually behave like the original?
  const dir = mkdtempSync(join(tmpdir(), 'tmc-spatial-'));
  const file = join(dir, 'spatial.ts');
  writeFileSync(file, `${ts}
const h = new SpatialHash(240);
h.key(1, 2);
if (h.cellSize !== 240) throw new Error("cellSize");
h.clear();
console.log("OK");
`);
  try {
    const out = execFileSync(process.execPath, ['--experimental-strip-types', file], { encoding: 'utf-8' });
    console.log('calistirma: ' + out.trim());
  } catch (e) {
    console.log('calistirma BASARISIZ:');
    console.log(String((e as { stderr?: string }).stderr ?? '').slice(0, 400));
  }
}

main().catch(e => { console.error(e); process.exit(1); });
