import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { promises as fs } from 'fs';
import * as path from 'path';
import { generateTmcRepoMap } from '../indexer/tmcRepoMap.js';

const tempDir = path.resolve('temp_repo_map_tests');

describe('TMC Repo Map (Project Skeleton Generator)', () => {
  beforeAll(async () => {
    await fs.mkdir(tempDir, { recursive: true });

    // 1. Create a TS file with classes and interfaces
    await fs.writeFile(
      path.join(tempDir, 'authService.ts'),
      `
export interface UserSession {
  token: string;
  expiresAt: number;
}

export class AuthService {
  private secret: string = "secret";

  public login(username: string, pass: string): boolean {
    if (username === "admin" && pass === "1234") {
      return true;
    }
    return false;
  }

  public logout(): void {
    console.log("Logged out");
  }
}
      `,
      'utf8'
    );

    // 2. Create a Python file
    await fs.writeFile(
      path.join(tempDir, 'mathUtils.py'),
      `
class MatrixOps:
    @staticmethod
    def determinant(m: list) -> float:
        return 1.0

def multiply_vectors(a: list, b: list) -> float:
    return sum(x * y for x, y in zip(a, b))
      `,
      'utf8'
    );

    // 3. Create a Go file
    await fs.writeFile(
      path.join(tempDir, 'cache.go'),
      `
package cache

type CacheItem struct {
    Key string
    Val string
}

func Get(key string) string {
    return "val"
}
      `,
      'utf8'
    );

    // 4. Non-source files that must NOT consume the index budget.
    //    `detectLanguage` falls back to 'typescript' for every extension, so a
    //    truthiness check on it is always true.
    await fs.writeFile(path.join(tempDir, 'README.md'), '# Docs\n\nexport const x = 1;\n', 'utf8');
    await fs.writeFile(path.join(tempDir, 'package.json'), '{ "name": "x" }\n', 'utf8');
    await fs.writeFile(path.join(tempDir, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n', 'utf8');
    await fs.writeFile(path.join(tempDir, 'types.d.ts'), 'export type A = string;\n', 'utf8');
    await fs.writeFile(path.join(tempDir, 'thing.test.ts'), 'export function t(): void {}\n', 'utf8');
  });

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('generates ultra-compact TMC repo map with high compression ratio', async () => {
    const res = await generateTmcRepoMap({ rootDir: tempDir });

    expect(res.filesIndexed).toBe(3);
    expect(res.compressionRatio).toBeGreaterThan(40); // Compression on tiny files

    // Verify signatures without implementation bodies
    expect(res.repoMap).toContain('intf UserSession');
    expect(res.repoMap).toContain('class AuthService');
    expect(res.repoMap).toContain('login(username:string, pass:string): boolean');
    expect(res.repoMap).toContain('pub logout();');
    expect(res.repoMap).toContain('class MatrixOps');
    expect(res.repoMap).toContain('fn multiply_vectors');
    expect(res.repoMap).toContain('intf CacheItem');
    expect(res.repoMap).toContain('fn Get');

    // Verify bodies are stripped out
    expect(res.repoMap).not.toContain('Logged out');
    expect(res.repoMap).not.toContain('zip(a, b)');
    expect(res.repoMap).not.toContain('admin');
  });

  it('ignores non-source files and the .tmc cache directory', async () => {
    const res = await generateTmcRepoMap({ rootDir: tempDir });

    // Only the 3 real source files; .md/.json/.yaml/.d.ts/.test.ts are skipped.
    expect(res.filesIndexed).toBe(3);
    expect(res.repoMap).not.toContain('README.md');
    expect(res.repoMap).not.toContain('package.json');
    expect(res.repoMap).not.toContain('pnpm-lock.yaml');
    expect(res.repoMap).not.toContain('types.d.ts');
    expect(res.repoMap).not.toContain('thing.test.ts');
  });

  it('does not let non-source files consume the maxFiles budget', async () => {
    // With a budget of 2, only real source files may be considered. Before the
    // fix the junk files were read first and could crowd out the sources.
    const res = await generateTmcRepoMap({ rootDir: tempDir, maxFiles: 2 });
    expect(res.filesIndexed).toBeLessThanOrEqual(2);
    // Every indexed file must be a real source file.
    expect(res.repoMap).not.toMatch(/\.(md|json|yaml|yml)\b/);
  });
});
