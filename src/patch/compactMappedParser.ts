/**
 * v4 "Mapped Alias" — parse a compact TMC program that starts with a `+F <alias>` /
 * `+F NEW ph=... lg=...` header, resolving the file path + language from the layered map.
 *
 *   +F A3                      -> file = A3 from the map (path + lang resolved)
 *   +F A3
 *   A=add
 *   A1.2=a:n,b:n
 *   A5.1=a + b
 *
 * Legacy `+FILE path=... lang=...` input is still accepted by parseOpcodePatch and is NOT
 * changed here.
 */
import { splitCompactHeader, parseCompactOpcodeDsl } from '../parser/compactOpcodeParser.js';
import { parseBlockDsl } from '../parser/blockDslParser.js';
import type { TmcProgram } from '../core/tmcTypes.js';
import type { Diagnostic } from '../core/diagnostics.js';
import type { LayeredRepoMap, RepoMapFile } from '../indexer/layeredRepoMap.js';
import { detectLangByExt, resolveNumberedFile } from '../indexer/layeredRepoMap.js';

export interface MappedCompactProgram {
  ok: boolean;
  /** Resolved file path (repo-relative) */
  path?: string;
  /** TMC language code (py, ts, ...) */
  lang?: string;
  /** File alias used (+F A3) */
  alias?: string;
  /** True when the header was `+F NEW ...` (file did not come from the map) */
  isNewFile?: boolean;
  program?: TmcProgram;
  diagnostics: Diagnostic[];
}

/** Map TMC language code to the long name the code generators expect. */
export function tmcLangCodeToLong(code: string): string {
  switch (code) {
    case 'py': return 'python';
    case 'ts': return 'typescript';
    case 'js': return 'javascript';
    case 'cs': return 'csharp';
    case 'java': return 'java';
    case 'go': return 'go';
    case 'rust': return 'rust';
    case 'c': return 'c';
    case 'cpp': return 'cpp';
    case 'kt': return 'kotlin';
    case 'php': return 'php';
    case 'rb': return 'ruby';
    case 'dart': return 'dart';
    case 'scala': return 'scala';
    case 'html': return 'html';
    case 'css': return 'css';
    case 'svg': return 'svg';
    default: return code || 'typescript';
  }
}

export function parseMappedCompactProgram(source: string, map: LayeredRepoMap): MappedCompactProgram {
  const diagnostics: Diagnostic[] = [];
  // v5: +F <num>/<file> (C2) — folder slot number + file name, resolved against the map
  const numMatch = /^\s*\+F\s+(\d+)\/([A-Za-z0-9_.\-/]+)/.exec(source);
  if (numMatch && map.folderNumbers) {
    const num = numMatch[1]!;
    const fileName = numMatch[2]!;
    const folder = map.folderNumbers.byNum[num];
    if (folder === undefined) {
      diagnostics.push({ code: 'UNKNOWN_FOLDER', message: `${num}/: folder number ${num} is not in the map (map v${map.folderNumbers.version})`, severity: 'error' });
      return { ok: false, diagnostics };
    }
    const f = resolveNumberedFile(map, num, fileName);
    if (!f) {
      diagnostics.push({ code: 'UNKNOWN_FILE', message: `${num}/${fileName}: no such file in ${folder || '.'} (available: ${map.files.filter(x => (folder === '' ? '' : folder + '/') === (x.path.includes('/') ? x.path.slice(0, x.path.lastIndexOf('/') + 1) : '')).map(x => x.name).join(', ')})`, severity: 'error' });
      return { ok: false, diagnostics };
    }
    // v5 block body (#1, indentation) or v4 compact body — accept both
    const blockRes = parseBlockDsl(source);
    const useBlock = blockRes.program.nodes.length > 0 && blockRes.ok;
    const program = useBlock ? blockRes.program : parseCompactOpcodeDsl(splitCompactHeader(source).body);
    if (useBlock) diagnostics.push(...blockRes.diagnostics.filter(d => d.severity === 'error'));
    else diagnostics.push(...(program.diagnostics || []).filter(d => d.severity === 'error'));
    const langCode = map.files.find(x => x.path === f.path)?.lang || detectLangByExt(f.path);
    return {
      ok: diagnostics.length === 0 && program.diagnostics.every(d => d.severity !== 'error'),
      path: f.path,
      lang: tmcLangCodeToLong(langCode),
      alias: f.alias,
      program,
      diagnostics,
    };
  }
  const header = splitCompactHeader(source);
  if (!header.alias && !header.newFile) {
    return { ok: false, diagnostics: [{ code: 'MISSING_FILE_HEADER', message: 'Expected +F <alias> or +F NEW ph="..." lg="..."', severity: 'error' }] };
  }
  let path: string | undefined;
  let lang: string | undefined;
  let isNewFile = false;
  if (header.newFile) {
    path = header.newFile.path;
    lang = tmcLangCodeToLong(header.newFile.lang || detectLangByExt(path ?? '') || '');
    isNewFile = true;
    if (!path) {
      diagnostics.push({ code: 'INVALID_FILE_HEADER', message: '+F NEW requires ph="<path>"', severity: 'error' });
    }
  } else if (header.alias) {
    const f: RepoMapFile | undefined = map.byAlias.get(header.alias);
    if (!f) {
      diagnostics.push({ code: 'UNKNOWN_ALIAS', message: `+F ${header.alias}: file alias not found in map`, severity: 'error' });
    } else {
      path = f.path;
      lang = tmcLangCodeToLong(f.lang || detectLangByExt(f.path));
    }
  }
  const program = parseCompactOpcodeDsl(header.body);
  diagnostics.push(...program.diagnostics.filter(d => d.severity === 'error'));
  const ok = diagnostics.length === 0 && program.diagnostics.every(d => d.severity !== 'error');
  return {
    ok,
    ...(path ? { path } : {}),
    ...(lang ? { lang } : {}),
    ...(header.alias ? { alias: header.alias } : {}),
    isNewFile,
    program,
    diagnostics,
  };
}
