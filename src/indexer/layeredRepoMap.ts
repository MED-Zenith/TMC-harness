/**
 * v4 "Mapped Alias" — layered, deterministic repository map (tmc map).
 *
 * Global file alias scheme (single namespace for the whole repo):
 *   A1..A9, B1..Z9, AA1..ZZ9, AAA1..   (never A10 / Z10 — the digit is always 1..9)
 *
 * The map is a VIEW over the same global alias assignment:
 *   tmc map .           -> root layer only: folder names (+ README/entry files at root)
 *   tmc map src/orders/ -> that folder's layer only: alias lines for its files / subfolders
 *
 * Deterministic: files are sorted by path; alias for the i-th file is aliasFromIndex(i).
 * The alias assignment is global, so the same file keeps the same alias in every layer; when
 * files are added they get the next free alias and existing aliases never shift.
 */
import { promises as fs } from 'fs';
import * as path from 'path';

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const IGNORE_DIRS = ['node_modules', 'dist', '.git', 'coverage', '.tmc', 'temp_'];
/** Top-level scratch dirs that are never part of the repo map (generated artifacts) */
const HIDDEN_TOP_DIRS = ['kaggle_'];

export interface RepoMapFile {
  alias: string;      // A1.. (file alias, global)
  path: string;       // repo-relative forward-slash path
  lang: string;       // py, ts, js, ... ('' if unknown)
  name: string;       // basename
}

export interface RepoMapLayer {
  /** Folder shown by this layer, '' for repo root (always forward slashes) */
  dir: string;
  /** Parent of dir, null for root */
  parent: string | null;
  /** Sub-folder names (relative to dir) that can be entered with `tmc map <dir>/<name>` */
  dirs: string[];
  /** Files directly in this folder (each carries its global alias) */
  files: RepoMapFile[];
}

/** Folder slot numbering (v5): every folder gets a number; 1..100 are the reusable pool. */
export interface FolderNumbering {
  version: number;                 // map_version; +1 every time the numbering changes
  next: number;                    // next number to hand out when nothing below 100 is free
  byNum: Record<string, string>;   // "1" -> "src/orders" (folder path, '' = repo root never numbered)
  byPath: Record<string, string>;  // "src/orders" -> "1"
}

export interface LayeredRepoMap {
  version: number;
  root: string;
  /** All files in the repo (global assignment, sorted by path) */
  files: RepoMapFile[];
  /** alias -> file entry */
  byAlias: Map<string, RepoMapFile>;
  /** dir ('' = root) -> layer */
  layers: Map<string, RepoMapLayer>;
  /** v5 folder slot numbers */
  folderNumbers?: FolderNumbering | undefined;
}

export const FOLDER_POOL_MAX = 100;

/**
 * Assign folder slot numbers. Behaviour (C1): 1..100 pool, lowest free number first; when the
 * pool is full the next number is `next` (101, 102, ...). A deleted folder's number is free again
 * and will be given to a NEW folder (`assignFolderNumbers` with the previous numbering).
 *
 * Deterministic on first call: folders sorted alphabetically get 1,2,3,...
 */
export function assignFolderNumbers(folders: string[], prev?: FolderNumbering | null): FolderNumbering {
  const sorted = [...new Set(folders.filter(f => f !== ''))].sort();
  const prevByPath = prev?.byPath ?? {};
  const byPath: Record<string, string> = {};
  const byNum: Record<string, string> = {};
  const used = new Set<string>();
  // 1) keep previous numbers of folders that still exist
  for (const f of sorted) {
    const n = prevByPath[f];
    if (n && !used.has(n)) { byPath[f] = n; byNum[n] = f; used.add(n); }
  }
  // 2) assign numbers to new folders: lowest free in 1..100, else `next`++
  let next = prev?.next ?? FOLDER_POOL_MAX + 1;
  if (next <= FOLDER_POOL_MAX) next = FOLDER_POOL_MAX + 1;
  for (const f of sorted) {
    if (byPath[f]) continue;
    let num: number | null = null;
    for (let i = 1; i <= FOLDER_POOL_MAX; i++) {
      if (!used.has(String(i))) { num = i; break; }
    }
    if (num === null) { num = next; next++; }
    byPath[f] = String(num); byNum[String(num)] = f; used.add(String(num));
  }
  // 3) version bumps only when the numbering actually changed (or first time)
  const same = prev && Object.keys(prevByPath).length === Object.keys(byPath).length
    && Object.keys(byPath).every(k => prevByPath[k] === byPath[k]) && prev.next === next;
  const version = prev ? (same ? prev.version : prev.version + 1) : 1;
  return { version, next, byNum, byPath };
}

/** i = 0 -> A1, 8 -> A9, 9 -> B1, 80 -> Z9, 81 -> AA1, ... (digit always 1..9, never A10/Z10) */
export function aliasFromIndex(i: number): string {
  // width=1 holds 26 letters * 9 digits = 234 entries (A1..Z9).
  // width=2 holds 26*26 letters * 9 digits, etc.
  let n = i;
  let width = 1;
  while (n >= Math.pow(26, width) * 9) {
    n -= Math.pow(26, width) * 9;
    width++;
  }
  const digit = (n % 9) + 1;
  let letterPart = Math.floor(n / 9);
  let letters = '';
  for (let k = 0; k < width; k++) {
    letters = LETTERS[letterPart % 26]! + letters;
    letterPart = Math.floor(letterPart / 26);
  }
  return `${letters}${digit}`;
}

export interface AliasFileInput {
  path: string;
  lang?: string;
}

/** Build a layered map from an explicit file list (stable alias = order in `files`).
 *  `prevNumbering` (optional) keeps folder slot numbers stable across calls (C1). */
export function buildLayeredRepoMapFromFiles(rootDir: string, files: AliasFileInput[], version = 1, prevNumbering?: FolderNumbering | null): LayeredRepoMap {
  const root = path.resolve(rootDir);
  const norm = files.map(f => ({ path: f.path.replace(/\\/g, '/').replace(/^\.?\//, ''), lang: f.lang ?? detectLangByExt(f.path) }));
  // deterministic: sort by path so callers do not have to
  norm.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const entries: RepoMapFile[] = norm.map((f, i) => ({
    alias: aliasFromIndex(i),
    path: f.path,
    lang: f.lang,
    name: f.path.split('/').pop() ?? f.path,
  }));
  const byAlias = new Map<string, RepoMapFile>();
  const layers = new Map<string, RepoMapLayer>();
  const layerOf = (dir: string): RepoMapLayer => {
    let l = layers.get(dir);
    if (!l) {
      const parent = dir === '' ? null : (dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '');
      l = { dir, parent, dirs: [], files: [] };
      layers.set(dir, l);
    }
    return l;
  };
  layerOf('');
  for (const f of entries) {
    byAlias.set(f.alias, f);
    const idx = f.path.lastIndexOf('/');
    const dir = idx < 0 ? '' : f.path.slice(0, idx);
    const l = layerOf(dir);
    l.files.push(f);
    // register dir + all ancestors as folders in their parent layer
    let cur = dir;
    while (cur !== '') {
      const pIdx = cur.lastIndexOf('/');
      const parentDir = pIdx < 0 ? '' : cur.slice(0, pIdx);
      const name = pIdx < 0 ? cur : cur.slice(pIdx + 1);
      const pl = layerOf(parentDir);
      if (!pl.dirs.includes(name)) pl.dirs.push(name);
      cur = parentDir;
    }
  }
  for (const l of layers.values()) l.dirs.sort();
  // v5: folder slot numbers (all folders = all layer keys except root '')
  const folderNumbers = assignFolderNumbers(Array.from(layers.keys()), prevNumbering ?? null);
  return { version, root, files: entries, byAlias, layers, folderNumbers };
}

/** Walk a folder and return its relative files (sorted). Hidden/vendor dirs are skipped. */
export async function scanFolderFiles(rootDir: string, folder: string): Promise<string[]> {
  const root = path.resolve(rootDir);
  const start = path.resolve(root, folder || '.');
  const out: string[] = [];
  async function walk(dir: string) {
    let list: import('fs').Dirent[] = [];
    try {
      list = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of list) {
      const full = path.join(dir, ent.name);
      const rel = path.relative(root, full).replace(/\\/g, '/');
      if (ent.isDirectory()) {
        if (IGNORE_DIRS.some(x => ent.name === x || rel.startsWith(x + '/'))) continue;
        if (dir === start && HIDDEN_TOP_DIRS.some(x => ent.name.startsWith(x))) continue;
        await walk(full);
      } else if (ent.isFile()) {
        if (ent.name.endsWith('.d.ts')) continue;
        out.push(rel);
      }
    }
  }
  await walk(start);
  return out.sort();
}

/** Scan the repo and build the layered map (deterministic global alias assignment + folder numbers). */
export async function buildLayeredRepoMap(rootDir: string, version = 1): Promise<LayeredRepoMap> {
  const files = await scanFolderFiles(rootDir, '');
  let prev: FolderNumbering | null = null;
  try {
    const raw = await fs.readFile(path.join(path.resolve(rootDir), '.tmc', 'map.json'), 'utf-8');
    prev = (JSON.parse(raw) as { folderNumbers?: FolderNumbering }).folderNumbers ?? null;
  } catch { /* first run */ }
  return buildLayeredRepoMapFromFiles(rootDir, files.map(p => ({ path: p, lang: detectLangByExt(p) })), version, prev);
}

/** Persist the folder numbering into .tmc/map.json (C1: deleted folder numbers are reused by
 *  the next new folder, which is why map_version is stamped in every map output). */
export async function saveFolderNumbering(rootDir: string, numbering: FolderNumbering): Promise<void> {
  const dir = path.join(path.resolve(rootDir), '.tmc');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'map.json'), JSON.stringify({ folderNumbers: numbering }, null, 1), 'utf-8');
}

/**
 * Resolve a v5 file reference `<num>/<file name>` (e.g. `1/orderService.ts`) against the map.
 * The number selects the folder (`1` -> `src/orders`), the file name is the actual file name in
 * that folder. Returns undefined when the folder number or the file does not exist.
 */
export function resolveNumberedFile(map: LayeredRepoMap, num: string, fileName: string): RepoMapFile | undefined {
  const folder = map.folderNumbers?.byNum[num];
  if (folder === undefined) return undefined;
  const target = (folder === '' ? '' : folder + '/') + fileName;
  return map.files.find(f => f.path === target);
}

/** Normalise a folder argument (`src\\orders`, `./src/orders/`) to the map's layer key. */
export function normalizeDirArg(dir: string): string {
  const d = (dir ?? '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  if (d === '.' || d === '') return '';
  return d.replace(/^\/+/, '');
}

/**
 * Render one layer as the text the model sees (this is what goes into the prompt context).
 * Root layer shows only folders (+ README/entry files at root); a folder layer shows its
 * files with global aliases and its subfolders.
 */
export function renderLayer(map: LayeredRepoMap, dirArg: string): { text: string; layer: RepoMapLayer | null; dir: string } {
  const dir = normalizeDirArg(dirArg);
  const layer = map.layers.get(dir) ?? null;
  if (!layer) return { text: '', layer: null, dir };
  const isRoot = dir === '';
  const mv = map.folderNumbers?.version ?? map.version;
  const head = `tmc map ${dir === '' ? '.' : dir + '/'} (v${mv}${layer.parent === null ? ', root' : `, parent ${layer.parent === '' ? '.' : layer.parent + '/'}`}):`;
  const lines: string[] = [head];
  if (isRoot && map.folderNumbers) {
    // v5 root layer: folder slot numbers (the real path is shown once: 1=src/orders/)
    const fn = map.folderNumbers;
    for (const sub of layer.dirs) {
      // sub = direct child folder name of the root; subfolders continue numbered (1=src/orders/)
      const prefix = sub + '/';
      const subs = Object.keys(fn.byPath).filter(p => p.startsWith(prefix)).sort();
      if (subs.length === 0) { const n = fn.byPath[sub]; lines.push(n ? `${n}=${sub}/` : `${sub}/`); }
      for (const p of subs) {
        const rest = p.slice(prefix.length);
        lines.push(`${fn.byPath[p]}=${sub}/${rest}${rest.includes('/') ? '/' : '/'}`);
      }
    }
    for (const f of layer.files) {
      if (!/^readme(\.|$)|^index\.|^main\.|^package\.json$|^pyproject\.toml$|^cargo\.toml$|^go\.mod$/i.test(f.name)) continue;
      lines.push(`${f.name}${f.lang ? ` (${f.lang})` : ''}`);
    }
    return { text: lines.join('\n'), layer, dir };
  }
  for (const sub of layer.dirs) lines.push(`${sub}/`);
  for (const f of layer.files) {
    if (isRoot) {
      // root shows only entry/README-like files, not every source file
      if (!/^readme(\.|$)|^index\.|^main\.|^package\.json$|^pyproject\.toml$|^cargo\.toml$|^go\.mod$/i.test(f.name)) continue;
    }
    lines.push(`${f.alias}=${f.name}${f.lang ? ` (${f.lang})` : ''}`);
  }
  return { text: lines.join('\n'), layer, dir };
}

/** All layer texts (root first) — for `--all` diagnostics / tests. */
export function renderAllLayers(map: LayeredRepoMap): string {
  const dirs = ['', ...Array.from(map.layers.keys()).filter(d => d !== '').sort()];
  return dirs.map(d => renderLayer(map, d).text).join('\n\n');
}

/** Reverse lookup: alias -> repo-relative path (undefined if absent). */
export function resolveAlias(map: LayeredRepoMap, alias: string): RepoMapFile | undefined {
  return map.byAlias.get(alias);
}

/** Local file extension -> TMC language code. */
export function detectLangByExt(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.py': return 'py';
    case '.ts': case '.tsx': return 'ts';
    case '.js': case '.jsx': case '.mjs': case '.cjs': return 'js';
    case '.java': return 'java';
    case '.cs': return 'cs';
    case '.go': return 'go';
    case '.rs': return 'rust';
    case '.c': case '.h': return 'c';
    case '.cc': case '.cpp': case '.cxx': case '.hpp': return 'cpp';
    case '.kt': return 'kt';
    case '.php': return 'php';
    case '.rb': return 'rb';
    case '.dart': return 'dart';
    case '.scala': return 'scala';
    case '.html': case '.htm': case '.ejs': return 'html';
    case '.css': return 'css';
    case '.svg': return 'svg';
    case '.md': return 'md';
    case '.json': return 'json';
    default: return '';
  }
}
