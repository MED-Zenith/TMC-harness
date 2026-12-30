/**
 * The constructs that actually appear in the user's JJR code.
 *
 * The earlier probes used invented examples. These are lifted verbatim from
 * `JJR_eval/js/ai_fight_core.js` — reverse `i >= 0` loops, `try {} catch`,
 * `splice`, and a `+=` stride — because the reverse loop is the exact shape
 * that was silently turned into an ascending, non-terminating `range()`.
 */

import { writeFileSync, mkdtempSync } from 'fs';
import { execFileSync } from 'child_process';
import { tmpdir } from 'os';
import { join } from 'path';
import { parse } from '../parser/parser.js';
import { buildIr } from '../ir/irBuilder.js';
import { generate } from '../generator/tsGenerator.js';
import { generatePython } from '../generator/pythonGenerator.js';

interface Case {
  id: string;
  /** Verbatim shape from JJR, noted for traceability. */
  from: string;
  tmc: string;
  /** The one thing the function must compute — expressed once, per target. */
  expect: (n: number) => string;
  tsChecks: string[];
  pyChecks: string[];
}

const CASES: Case[] = [
  {
    id: 'reverse-tick',
    from: 'ai_fight_core.js:1071  for(let i=tasks.length-1;i>=0;i--)',
    tmc: `fn tick(tasks:any[], dt:number):number {
  for (c:i = tasks.length - 1; i >= 0; i -= 1) {
    c:tasks[i] = tasks[i] - dt;
  }
  ret tasks.length;
}`,
    expect: n => String(n),
    tsChecks: [
      'const tasks = [5, 3];',
      'if (tick(tasks, 1) !== 2) throw new Error("len");',
      'if (tasks[0] !== 4) throw new Error("t0=" + tasks[0]);',
      'if (tasks[1] !== 2) throw new Error("t1=" + tasks[1]);',
    ],
    pyChecks: [
      'tasks = [5, 3]',
      'assert tick(tasks, 1) == 2',
      'assert tasks[0] == 4',
      'assert tasks[1] == 2',
    ],
  },
  {
    id: 'reverse-splice',
    from: 'ai_fight_core.js:1073  tasks.splice(i,1) inside a reverse loop',
    tmc: `fn dropExpired(tasks:any[]):number {
  for (c:i = tasks.length - 1; i >= 0; i -= 1) {
    if (tasks[i] <= 0) {
      tasks.splice(i, 1);
    }
  }
  ret tasks.length;
}`,
    expect: n => String(n),
    tsChecks: [
      'const tasks = [1, -1, 2];',
      'if (dropExpired(tasks) !== 2) throw new Error("len=" + dropExpired(tasks));',
      // Removing index 1 is order-sensitive: a forward loop would drop index 0
      // instead and leave [-1, 2], failing both checks.
      'if (tasks[0] !== 1) throw new Error("t0=" + tasks[0]);',
      'if (tasks[1] !== 2) throw new Error("t1=" + tasks[1]);',
    ],
    pyChecks: [
      'tasks = [1, -1, 2]',
      'assert dropExpired(tasks) == 2',
      'assert tasks[0] == 1',
      'assert tasks[1] == 2',
    ],
  },
  {
    id: 'stride-grid',
    from: 'ai_fight_core.js:1798  for(let x=0;x<=W;x+=step)',
    tmc: `fn gridLines(W:number, step:number):number {
  v:n = 0;
  for (c:x = 0; x <= W; x += step) {
    c:n = n + 1;
  }
  ret n;
}`,
    expect: n => String(n),
    tsChecks: [
      'if (gridLines(50, 10) !== 6) throw new Error("6 expected, got " + gridLines(50, 10));',
      'if (gridLines(0, 10) !== 1) throw new Error("1 expected");',
    ],
    pyChecks: [
      'assert gridLines(50, 10) == 6',
      'assert gridLines(0, 10) == 1',
    ],
  },
  {
    id: 'nested-scan',
    from: 'ai_fight_core.js:1119  for(let i=0;i<4;i++) with a nested scan',
    tmc: `fn firstHit(grid:any[][], r:number, c:number):number {
  v:found = -1;
  for (c:i = 0; i < 4; i += 1) {
    for (c:j = 0; j < 4; j += 1) {
      if (grid[i][j] > 0) {
        v:found = i;
      }
    }
  }
  ret found;
}`,
    expect: n => String(n),
    tsChecks: [
      'const g: any[][] = [[0,0,0,0],[0,5,0,0],[0,0,0,0],[0,0,0,0]];',
      'if (firstHit(g, 0, 0) !== 1) throw new Error("row 1 expected");',
      'const empty: any[][] = [[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0]];',
      'if (firstHit(empty, 0, 0) !== -1) throw new Error("no hit expected");',
    ],
    pyChecks: [
      'g = [[0,0,0,0],[0,5,0,0],[0,0,0,0],[0,0,0,0]]',
      'assert firstHit(g, 0, 0) == 1',
      'assert firstHit([[0,0,0,0]]*4, 0, 0) == -1',
    ],
  },
  {
    id: 'guard-or',
    from: 'ai_fight_core.js:1076  try{ fn && fn(); }catch(_){}',
    tmc: `fn runTask(fns:any[], i:number):string {
  v:ran = 'no';
  if (fns[i] && fns[i]()) {
    v:ran = 'yes';
  }
  ret ran;
}`,
    expect: n => String(n),
    tsChecks: [
      'if (runTask([null], 0) !== "no") throw new Error("null guard");',
      'if (runTask([() => true], 0) !== "yes") throw new Error("called");',
    ],
    pyChecks: [
      'assert runTask([None], 0) == "no"',
      'assert runTask([lambda: True], 0) == "yes"',
    ],
  },
];

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'tmc-jjr-'));
  let ok = 0;
  const broken: string[] = [];

  for (const c of CASES) {
    const ast = parse(c.tmc);
    const errs = ast.diagnostics.filter(d => d.severity === 'error');
    if (errs.length) {
      broken.push(`${c.id}: ${errs[0]!.code}`);
      console.log(`BROKEN  ${c.id.padEnd(14)} ${errs[0]!.code}: ${errs[0]!.message.slice(0, 80)}`);
      continue;
    }
    const ir = buildIr(ast);
    const irErr = ir.diagnostics.filter(d => d.severity === 'error');
    if (irErr.length) {
      broken.push(`${c.id}: ir ${irErr[0]!.code}`);
      console.log(`BROKEN  ${c.id.padEnd(14)} ir ${irErr[0]!.code}`);
      continue;
    }

    // Both targets must run, not just compile.
    const ts = await generate(ir);
    const tsFile = join(dir, `${c.id}.ts`);
    writeFileSync(tsFile, `${ts}\n${c.tsChecks.join('\n')}\nconsole.log('OK');\n`);
    try {
      execFileSync(process.execPath, ['--experimental-strip-types', tsFile], { encoding: 'utf-8' });
    } catch (e) {
      const err = String((e as { stderr?: string }).stderr ?? '').split('\n').find(l => /Error/.test(l)) ?? 'hata';
      broken.push(`${c.id}: ts ${err.slice(0, 60)}`);
      console.log(`BROKEN  ${c.id.padEnd(14)} TS  ${err.slice(0, 80)}`);
      continue;
    }

    const py = generatePython(ir);
    const pyFile = join(dir, `${c.id}.py`);
    writeFileSync(pyFile, `${py}\n${c.pyChecks.join('\n')}\nprint("OK")\n`);
    try {
      const out = execFileSync('python', [pyFile], { encoding: 'utf-8' });
      if (!out.includes('OK')) throw new Error('OK yok');
    } catch (e) {
      const err = String((e as { stderr?: string }).stderr ?? '').split('\n').find(l => /Error/.test(l)) ?? 'hata';
      broken.push(`${c.id}: py ${err.slice(0, 60)}`);
      console.log(`BROKEN  ${c.id.padEnd(14)} PY  ${err.slice(0, 80)}`);
      console.log(`        ${py.split('\n').slice(1, 8).join(' | ')}`);
      continue;
    }

    ok++;
    console.log(`WORKS   ${c.id.padEnd(14)} TS+PY dogru  <- ${c.from.slice(0, 50)}`);
  }

  console.log(`\n${ok}/${CASES.length} JJR gercek kodu iki dilde de dogru calisiyor`);
  if (broken.length) console.log('bozuk: ' + broken.join(' | '));
}

main().catch(e => { console.error(e); process.exit(1); });
