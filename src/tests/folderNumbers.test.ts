import { describe, it, expect } from 'vitest';
import { assignFolderNumbers, buildLayeredRepoMapFromFiles, renderLayer, resolveNumberedFile } from '../indexer/layeredRepoMap.js';

const FOLDERS = ['src/orders', 'src/utils', 'tests', 'app', 'public', 'src/models', 'internal'];

describe('v5 folder slot numbering (1..100 pool, deleted numbers reused)', () => {
  it('first assignment is deterministic alphabetical 1..N', () => {
    const n = assignFolderNumbers(FOLDERS);
    expect(n.version).toBe(1);
    // alphabetical: app=1, internal=2, public=3, src/models=4, src/orders=5, src/utils=6, tests=7
    expect(n.byPath['app']).toBe('1');
    expect(n.byPath['internal']).toBe('2');
    expect(n.byPath['src/orders']).toBe('5');
    expect(n.byNum['1']).toBe('app');
  });

  it('deleting a folder frees its number and the next NEW folder takes it (C1)', () => {
    const n1 = assignFolderNumbers(FOLDERS);
    const deleted = FOLDERS.filter(f => f !== 'app'); // app=1 is gone
    // nothing new yet: the numbering version bumps because the set changed, 1 stays free
    const n2 = assignFolderNumbers(deleted, n1);
    expect(n2.version).toBe(2);
    expect(n2.byNum['1']).toBeUndefined();
    // a new folder arrives -> takes the freed number 1
    const n3 = assignFolderNumbers([...deleted, 'newdir'], n2);
    expect(n3.byPath['newdir']).toBe('1');
    expect(n3.byPath['internal']).toBe('2');
    expect(n3.version).toBe(3);
  });

  it('fills 1..100 first, then continues 101, 102...', () => {
    const many = Array.from({ length: 105 }, (_, i) => `d${String(i).padStart(3, '0')}`);
    const n = assignFolderNumbers(many);
    expect(n.byPath['d000']).toBe('1');
    expect(n.byPath['d099']).toBe('100');
    expect(n.byPath['d100']).toBe('101');
    expect(n.byPath['d104']).toBe('105');
    expect(n.next).toBe(106);
  });

  it('no change -> version stays the same', () => {
    const n1 = assignFolderNumbers(FOLDERS);
    const n2 = assignFolderNumbers(FOLDERS, n1);
    expect(n2.version).toBe(n1.version);
  });
});

describe('v5 new-file addressing: <num>/<file name>', () => {
  const files = [
    { path: 'app/main.ts', lang: 'ts' },
    { path: 'src/orders/orderService.ts', lang: 'ts' },
    { path: 'src/orders/orders.py', lang: 'py' },
    { path: 'README.md', lang: 'md' },
  ];
  const map = buildLayeredRepoMapFromFiles('.', files);

  it('root layer is numbered folders only', () => {
    const r = renderLayer(map, '');
    expect(r.text).toContain('1=app/');
    expect(r.text).toContain('3=src/orders/');
    expect(r.text).not.toContain('orderService');
  });

  it('resolves 1/main.ts and 3/orderService.ts, rejects unknown', () => {
    // folders (alphabetical): app=1, src=2, src/orders=3
    expect(resolveNumberedFile(map, '1', 'main.ts')?.path).toBe('app/main.ts');
    expect(resolveNumberedFile(map, '3', 'orderService.ts')?.path).toBe('src/orders/orderService.ts');
    expect(resolveNumberedFile(map, '3', 'orders.py')?.path).toBe('src/orders/orders.py');
    expect(resolveNumberedFile(map, '3', 'nope.ts')).toBeUndefined();
    expect(resolveNumberedFile(map, '99', 'main.ts')).toBeUndefined();
  });
});
