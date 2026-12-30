import { promises as fs } from 'fs';
import * as path from 'path';
import { stripBom } from '../utils/bom.js';

export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export { stripBom };

export async function readFile(filePath: string): Promise<string> {
  if (!(await fileExists(filePath))) {
    throw new Error(`File not found: ${filePath}`);
  }
  return stripBom(await fs.readFile(filePath, 'utf-8'));
}

export async function writeFile(filePath: string, content: string): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(filePath, content, 'utf-8');
}

export function printJson(data: unknown): void {
  console.log(JSON.stringify(data, null, 2));
}

export function printError(message: string): void {
  console.error(message);
}
