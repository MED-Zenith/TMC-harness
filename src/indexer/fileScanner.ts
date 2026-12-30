import { promises as fs } from 'fs';
import * as path from 'path';

export async function scanFiles(rootDir: string): Promise<string[]> {
  const results: string[] = [];

  async function walk(dir: string) {
    const list = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of list) {
      const fullPath = path.join(dir, entry.name);
      
      if (entry.isDirectory()) {
        const ignore = ['node_modules', 'dist', '.git', 'coverage'];
        if (ignore.includes(entry.name)) {
          continue;
        }
        await walk(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name);
        const ALLOWED_EXTENSIONS = new Set([
          '.ts',
          '.tsx',
          '.js',
          '.jsx',
          '.html',
          '.htm',
          '.css',
          '.py',
          '.java',
          '.cs',
          '.go',
          '.rs',
          '.c',
          '.h',
          '.cc',
          '.cpp',
          '.cxx',
          '.hpp',
          '.kt',
          '.dart',
          '.scala',
          '.php',
          '.rb',
          '.sh',
          '.sql',
        ]);
        if (ALLOWED_EXTENSIONS.has(ext) && !entry.name.endsWith('.d.ts')) {
          const relative = path.relative(rootDir, fullPath);
          results.push(relative.replace(/\\/g, '/'));
        }
      }
    }
  }

  await walk(rootDir);
  return results.sort();
}
