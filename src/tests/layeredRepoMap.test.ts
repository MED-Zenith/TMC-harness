import { describe, it, expect } from 'vitest';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  aliasFromIndex, buildLayeredRepoMap, buildLayeredRepoMapFromFiles, renderLayer, resolveAlias, normalizeDirArg, detectLangByExt,
} from '../indexer/layeredRepoMap.js';

describe('v4 alias scheme (numbered letter)', () => {
  it('A1..A9, then B1; never A10', () => {
    expect(aliasFromIndex(0)).toBe('A1');
    expect(aliasFromIndex(8)).toBe('A9');
    expect(aliasFromIndex(9)).toBe('B1');
    expect(aliasFromIndex(17)).toBe('B9');
    expect(aliasFromIndex(18)).toBe('C1');
    expect(aliasFromIndex(80)).toBe('I9');
    expect(aliasFromIndex(233)).toBe('Z9');
    expect(aliasFromIndex(234)).toBe('AA1');
    expect(aliasFromIndex(235)).toBe('AA2');
    expect(aliasFromIndex(243)).toBe('AB1');
    expect(aliasFromIndex(234 + 9 * 26 * 26 - 1)).toBe('ZZ9');
    expect(aliasFromIndex(234 + 9 * 26 * 26)).toBe('AAA1');
    // never a two-digit number attached to one letter
    for (let i = 0; i < 300; i++) {
      const a = aliasFromIndex(i);
      expect(a).toMatch(/^[A-Z]+[1-9]$/);
      expect(a).not.toMatch(/^[A-Z]10$/);
    }
  });
});

describe('layered repo map', () => {
  const files = [
    { path: 'src/orders/orders.py', lang: 'py' },
    { path: 'src/orders/orderService.ts', lang: 'ts' },
    { path: 'src/utils/format.ts', lang: 'ts' },
    { path: 'public/index.html', lang: 'html' },
    { path: 'README.md', lang: 'md' },
  ];
  const map = buildLayeredRepoMapFromFiles('.', files);

  it('assigns global aliases deterministically by path', () => {
    // sorted: README.md, public/index.html, src/orders/orderService.ts, src/orders/orders.py, src/utils/format.ts
    expect(map.files.map(f => f.alias)).toEqual(['A1', 'A2', 'A3', 'A4', 'A5']);
    expect(resolveAlias(map, 'A1')?.path).toBe('README.md');
    expect(resolveAlias(map, 'A2')?.path).toBe('public/index.html');
    expect(resolveAlias(map, 'A3')?.path).toBe('src/orders/orderService.ts');
    expect(resolveAlias(map, 'A5')?.path).toBe('src/utils/format.ts');
  });

  it('root layer shows numbered folders + README, not nested source files (v5)', () => {
    const r = renderLayer(map, '');
    expect(r.text).toContain('=public/');
    expect(r.text).toContain('=src/');
    expect(r.text).toContain('README.md');
    expect(r.text).not.toContain('orders.py');
    expect(r.text).toContain('root');
  });

  it('folder layer shows only that folder (its files + subfolders)', () => {
    const orders = renderLayer(map, 'src/orders/');
    expect(orders.text).toContain('A3=orderService.ts');
    expect(orders.text).toContain('A4=orders.py');
    expect(orders.text).not.toContain('format.ts');
    expect(orders.text).toContain('parent src/');
    const src = renderLayer(map, 'src');
    expect(src.text).toContain('orders/');
    expect(src.text).toContain('utils/');
    expect(src.text).not.toContain('orders.py');
  });

  it('unknown folder -> null layer', () => {
    expect(renderLayer(map, 'nope/').layer).toBeNull();
  });

  it('normalises folder args', () => {
    expect(normalizeDirArg('./src/orders/')).toBe('src/orders');
    expect(normalizeDirArg('src\\orders')).toBe('src/orders');
    expect(normalizeDirArg('.')).toBe('');
  });

  it('detectLangByExt covers web/ejs and code languages', () => {
    expect(detectLangByExt('a.ejs')).toBe('html');
    expect(detectLangByExt('a.py')).toBe('py');
    expect(detectLangByExt('a.ts')).toBe('ts');
    expect(detectLangByExt('a.rs')).toBe('rust');
  });

  it('scans a real temp repo and keeps aliases stable when a file is added', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tmc-map-'));
    try {
      await fs.mkdir(path.join(dir, 'src', 'a'), { recursive: true });
      await fs.writeFile(path.join(dir, 'src', 'a', 'one.py'), 'def one():\n    return 1\n');
      await fs.writeFile(path.join(dir, 'README.md'), '# hi\n');
      const m1 = await buildLayeredRepoMap(dir);
      const a1 = m1.files.find(f => f.path === 'src/a/one.py')!.alias;
      await fs.writeFile(path.join(dir, 'src', 'a', 'two.py'), 'def two():\n    return 2\n');
      const m2 = await buildLayeredRepoMap(dir);
      // sorted by path: README.md=A1, src/a/one.py=A2, src/a/two.py=A3; one.py keeps its alias
      expect(a1).toBe('A2');
      expect(m2.files.find(f => f.path === 'src/a/one.py')!.alias).toBe(a1);
      expect(m2.files.find(f => f.path === 'src/a/two.py')!.alias).toBe('A3');
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
