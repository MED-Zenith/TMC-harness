import { promises as fs } from 'fs';
import * as path from 'path';

export const MARKER_START = '<!-- TMC_SETUP_START -->';
export const MARKER_END = '<!-- TMC_SETUP_END -->';

export async function ensureDir(filePath: string): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
}

export async function readIfExists(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, 'utf-8');
  } catch {
    return null;
  }
}

export async function writeOrUpdateMarkdown(filePath: string, content: string, force?: boolean): Promise<void> {
  await ensureDir(filePath);
  const existing = await readIfExists(filePath);

  if (existing) {
    if (force) {
      await fs.writeFile(filePath, content, 'utf-8');
      return;
    }
    
    // Inject or replace marked section
    const startIdx = existing.indexOf(MARKER_START);
    const endIdx = existing.indexOf(MARKER_END);

    if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
      const before = existing.substring(0, startIdx);
      const after = existing.substring(endIdx + MARKER_END.length);
      const updated = `${before}${MARKER_START}\n${content}\n${MARKER_END}${after}`;
      await fs.writeFile(filePath, updated, 'utf-8');
    } else {
      // Append if no markers
      const updated = `${existing}\n\n${MARKER_START}\n${content}\n${MARKER_END}\n`;
      await fs.writeFile(filePath, updated, 'utf-8');
    }
  } else {
    // New file
    const wrapped = `${MARKER_START}\n${content}\n${MARKER_END}\n`;
    await fs.writeFile(filePath, wrapped, 'utf-8');
  }
}

export async function writeOrUpdateJson(filePath: string, content: any, force?: boolean): Promise<void> {
  await ensureDir(filePath);
  const existingStr = await readIfExists(filePath);

  if (existingStr && !force) {
    let existingObj;
    try {
      existingObj = JSON.parse(existingStr);
    } catch {
      // Invalid json, fallback to overwrite
      await fs.writeFile(filePath, JSON.stringify(content, null, 2), 'utf-8');
      return;
    }
    // Deep merge agents logic specifically
    if (content.agents && existingObj.agents) {
      existingObj.agents = { ...existingObj.agents, ...content.agents };
    }
    const merged = { ...existingObj, ...content, agents: existingObj.agents };
    await fs.writeFile(filePath, JSON.stringify(merged, null, 2), 'utf-8');
  } else {
    await fs.writeFile(filePath, JSON.stringify(content, null, 2), 'utf-8');
  }
}

export async function writeScript(filePath: string, content: string): Promise<void> {
  await ensureDir(filePath);
  await fs.writeFile(filePath, content, 'utf-8');
  if (filePath.endsWith('.sh')) {
    try {
      await fs.chmod(filePath, 0o755);
    } catch {
      // ignore chmod errors on Windows
    }
  }
}

export async function removeMarkedSection(filePath: string): Promise<boolean> {
  const existing = await readIfExists(filePath);
  if (!existing) return false;
  
  const startIdx = existing.indexOf(MARKER_START);
  const endIdx = existing.indexOf(MARKER_END);

  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    const before = existing.substring(0, startIdx);
    const after = existing.substring(endIdx + MARKER_END.length);
    await fs.writeFile(filePath, (before + after).trim() + '\n', 'utf-8');
    return true;
  }
  return false;
}
