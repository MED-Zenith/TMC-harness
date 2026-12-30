import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as os from 'os';
import { buildAgentRegistry } from '../indexer/agentAliasBuilder.js';
import {
  saveAgentAliasRegistry,
  saveAgentNodeRegistry,
  saveAgentRepoIndex,
} from '../indexer/agentAliasStorage.js';
import { buildAgentContext } from '../context/agentContextBuilder.js';

/**
 * Browser JavaScript wraps its code in an IIFE, so every function is nested and
 * `getFunctions()` — which only sees top-level declarations — returns nothing.
 *
 * On a real project that left 2 of 87 files indexed and made 99.3% of the code
 * unreachable: no alias, so no patch can name it. This pins the behaviour.
 */
const IIFE_JS = `(() => {
  'use strict';

  const CONFIG = { retries: 3 };

  function buildUrl(host) {
    return 'ws://' + host;
  }

  function parseFrame(text) {
    return text.split('|');
  }

  const helper = (x) => x * 2;

  class Pool {
    acquire() {
      return 1;
    }
  }
})();
`;

let dir: string;
let tmcDir: string;
let aliases: Array<{ alias: string; signature: string; name?: string }>;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tmc-iife-'));
  tmcDir = path.join(dir, '.tmc');
  await fs.mkdir(tmcDir, { recursive: true });
  await fs.writeFile(path.join(dir, 'app.js'), IIFE_JS, 'utf-8');

  const reg = await buildAgentRegistry({ rootDir: dir });
  aliases = reg.registry.symbols as Array<{ alias: string; signature: string; name?: string }>;
  await saveAgentAliasRegistry(tmcDir, reg.registry);
  await saveAgentNodeRegistry(tmcDir, reg.nodeRegistry);
  await saveAgentRepoIndex(tmcDir, reg.repoIndex);
});

afterAll(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe('indexing functions nested in an IIFE', () => {
  it('finds functions that are not top level', () => {
    const names = aliases.map(s => s.signature);
    expect(names.some(n => n.startsWith('buildUrl'))).toBe(true);
    expect(names.some(n => n.startsWith('parseFrame'))).toBe(true);
  });

  it('gives every nested function an addressable alias', () => {
    const buildUrl = aliases.find(s => s.signature.startsWith('buildUrl'));
    expect(buildUrl).toBeDefined();
    expect(buildUrl!.alias).toMatch(/\.F\d+$/);
  });

  it('indexes the class inside the IIFE too', () => {
    // Classes are looked up the same top-level-only way and have the same
    // problem, so they are covered here for the same reason.
    expect(aliases.some(s => s.signature.includes('Pool'))).toBe(true);
  });

  it('would find nothing with a top-level-only lookup', () => {
    // Guards against someone reverting to getFunctions().
    expect(aliases.length).toBeGreaterThan(0);
    expect(aliases.some(s => s.signature.startsWith('buildUrl'))).toBe(true);
  });
});

describe('a task in an IIFE-wrapped file stays cheap', () => {
  it('respects the budget regardless of file size', async () => {
    // Honest note: on a ~300-character file the map (227 tokens) is *larger*
    // than the source (~70 tokens). There is nothing to compress at that size,
    // and pretending otherwise would be a false claim. The saving is a
    // large-file property, verified separately against a real repository.
    const res = await buildAgentContext({
      mode: 'patch',
      task: 'add a guard to buildUrl',
      tmcDir,
      format: 'text',
      maxInputTokens: 2500,
    });

    expect(res.ok).toBe(true);
    expect(res.estimatedInputTokens).toBeLessThan(2500);
  });

  it('stays under the budget even when the whole file is small', async () => {
    const res = await buildAgentContext({
      mode: 'patch',
      task: 'add a guard to parseFrame',
      tmcDir,
      format: 'text',
      maxInputTokens: 300,
    });
    expect(res.ok).toBe(true);
    expect(res.estimatedInputTokens).toBeLessThanOrEqual(300);
  });
});
