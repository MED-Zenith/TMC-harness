import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { promises as fs } from 'fs';
import * as path from 'path';
import { scanFiles } from '../indexer/fileScanner.js';
import { indexRepo } from '../indexer/repoIndexer.js';

const tempDir = path.resolve('temp_indexer_tests');

describe('Repo Indexer', () => {
  beforeAll(async () => {
    await fs.mkdir(tempDir, { recursive: true });
    await fs.mkdir(path.join(tempDir, 'src'), { recursive: true });
    await fs.mkdir(path.join(tempDir, 'dist'), { recursive: true });
    await fs.mkdir(path.join(tempDir, 'node_modules'), { recursive: true });

    await fs.writeFile(
      path.join(tempDir, 'src/a.ts'),
      'export function foo() {}\nexport interface User { id: string }'
    );
    await fs.writeFile(
      path.join(tempDir, 'src/b.tsx'),
      'export class Bar {}'
    );
    await fs.writeFile(
      path.join(tempDir, 'src/helper.js'),
      'export function helper() { return 1; }'
    );
    await fs.writeFile(
      path.join(tempDir, 'src/component.jsx'),
      'export function Component() { return <div />; }'
    );
    await fs.writeFile(
      path.join(tempDir, 'dist/ignored.ts'),
      'export function ignored() {}'
    );
  });

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('should scan files ignoring dist and node_modules', async () => {
    const files = await scanFiles(tempDir);
    expect(files).toContain('src/a.ts');
    expect(files).toContain('src/b.tsx');
    expect(files).toContain('src/helper.js');
    expect(files).toContain('src/component.jsx');
    expect(files).not.toContain('dist/ignored.ts');
  });

  it('should index repo and persist alias registry', async () => {
    const registryFile = path.join(tempDir, 'registry.json');
    const result = await indexRepo({
      rootDir: tempDir,
      registryPath: registryFile,
      save: true,
    });

    expect(result.diagnostics).toHaveLength(0);
    expect(result.files).toContain('F001');
    expect(result.files).toContain('F002');
    expect(result.symbols).toContain('S001');
    expect(result.symbols).toContain('S002');

    const secondResult = await indexRepo({
      rootDir: tempDir,
      registryPath: registryFile,
      save: false,
    });

    expect(secondResult.registry.files[0]?.alias).toBe('F001');
    expect(secondResult.registry.symbols[0]?.alias).toBe('S001');

    await fs.writeFile(
      path.join(tempDir, 'src/c.ts'),
      'export type NewType = number;'
    );

    const thirdResult = await indexRepo({
      rootDir: tempDir,
      registryPath: registryFile,
      save: true,
    });

    const newTypeSymbol = thirdResult.registry.symbols.find(s => s.name === 'NewType');
    expect(newTypeSymbol).toBeDefined();
    expect(thirdResult.registry.symbols.find(s => s.name === 'foo')?.alias).toBe('S001');
  });
});
