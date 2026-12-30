/**
 * Fetch small, self-contained, permissively licensed open-source code candidates
 * from popular GitHub repositories (function files + clean single-function commit diffs).
 *
 * - only repos whose GitHub license is MIT / Apache-2.0 / BSD-2-Clause / BSD-3-Clause / ISC
 * - metadata per candidate: repo, license, path, commit SHA, content hash
 * - exact and near-duplicate removal (MinHash over token shingles)
 * - disk HTTP cache + retry/backoff + resume (safe to kill and rerun)
 * - static safety filter excludes eval/exec/child_process/network/file-delete code
 *
 * Usage: tsx scripts/fetch-open-code.ts [--out dataset/raw_sources] [--limit 120]
 *   [--per-repo-files 12] [--commits-per-repo 5] [--no-diffs] [--resume] [--fresh]
 *   [--repos owner/name,...] [--min-stars 1000]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execFileP = promisify(execFile);
const ROOT = process.cwd();
const UA = 'tmc-open-code-fetcher/1.0';
// Prefer an explicit git binary (or the portable MinGit used on Windows dev
// machines) so shallow clone + git log -p does not depend on a system install.
const GIT_BIN = (() => {
    const candidates = [
        process.env['TMC_GIT_BIN'],
        path.join(os.tmpdir(), 'opencode', 'mingit', 'cmd', 'git.exe'),
    ].filter((v) => !!v);
    for (const c of candidates) {
        if (path.isAbsolute(c) ? fs.existsSync(c) : true)
            return c;
    }
    return 'git';
})();
const ALLOWED_LICENSES = new Set(['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC']);
const MIN_STARS = 1000;
const ACTIVE_SINCE = Date.parse('2024-01-01T00:00:00Z');
// Curated high-star, active repositories. The license is still verified from
// the GitHub API response; a repo that fails the allow-list is skipped.
const REPO_CATALOG = [
    { repo: 'TheAlgorithms/Python', languages: ['python'] },
    { repo: 'TheAlgorithms/JavaScript', languages: ['javascript'] },
    { repo: 'TheAlgorithms/TypeScript', languages: ['typescript'] },
    { repo: 'TheAlgorithms/C-Sharp', languages: ['csharp'] },
    // Utility-rich permissive C# repos first so a bounded pilot reaches their
    // static helper methods before the larger application-style C# repos.
    { repo: 'icsharpcode/ILSpy', languages: ['csharp'] },
    { repo: 'icsharpcode/SharpZipLib', languages: ['csharp'] },
    { repo: 'dotnet/iot', languages: ['csharp'] },
    { repo: 'ExcelDataReader/ExcelDataReader', languages: ['csharp'] },
    { repo: 'NLog/NLog', languages: ['csharp'] },
    { repo: 'nunit/nunit', languages: ['csharp'] },
    { repo: 'Humanizr/Humanizer', languages: ['csharp'] },
    { repo: 'JamesNK/Newtonsoft.Json', languages: ['csharp'] },
    { repo: 'FluentValidation/FluentValidation', languages: ['csharp'] },
    { repo: 'App-vNext/Polly', languages: ['csharp'] },
    { repo: 'DapperLib/Dapper', languages: ['csharp'] },
    { repo: 'jashkenas/underscore', languages: ['javascript'] },
    { repo: 'lodash/lodash', languages: ['javascript'] },
    { repo: 'validatorjs/validator.js', languages: ['javascript'] },
    { repo: 'trekhleb/javascript-algorithms', languages: ['javascript'] },
    { repo: 'ramda/ramda', languages: ['javascript'] },
    { repo: 'more-itertools/more-itertools', languages: ['python'] },
    { repo: 'pallets/itsdangerous', languages: ['python'] },
    { repo: 'sindresorhus/camelcase', languages: ['typescript', 'javascript'] },
    { repo: 'sindresorhus/p-queue', languages: ['typescript'] },
    { repo: 'date-fns/date-fns', languages: ['typescript'] },
    { repo: 'axios/axios', languages: ['javascript'] },
    { repo: 'sindresorhus/is', languages: ['typescript'] },
    { repo: 'vercel/ms', languages: ['typescript', 'javascript'] },
    { repo: 'remeda/remeda', languages: ['typescript'] },
    { repo: 'sindresorhus/ky', languages: ['typescript'] },
];
const EXT_LANG = {
    '.py': 'python',
    '.ts': 'typescript',
    '.js': 'javascript',
    '.mjs': 'javascript',
    '.cjs': 'javascript',
    '.cs': 'csharp',
};
const EXCLUDE_PATH_RE = /(^|\/)(?:(?:[^/]+\.)?(?:tests?|benchmarks?)|__tests__|specs?|fixtures?|examples?|bench|docs?|dist|build|node_modules|vendor|site-packages|coverage|scripts?|tools?|samples?|artifacts|obj|bin|\.github)(\/|$)/i;
const EXCLUDE_FILE_RE = /(?:^|\/)(?:test_.*|.*_test\.(?:py|js|ts|mjs|cs)|.*\.(?:test|spec)\.(?:js|ts|mjs)|.*Tests?\.cs|.*\.Designer\.cs|AssemblyInfo\.cs|GlobalUsings\.cs|conftest\.py|__init__\.py|setup\.py|.*\.d\.ts|.*\.min\.(?:js|ts))$/i;
// Suspicious constructs are rejected before anything is stored or executed.
const UNSAFE_PATTERNS = [
    [/\beval\s*\(/, 'eval'],
    [/(?<![.\w])exec\s*\(/, 'exec (python exec)'],
    [/\bexecSync\b|\bspawnSync\b|\bspawn\s*\(|\bfork\s*\(|\bchild_process\b/, 'child_process'],
    [/\bnew\s+Function\s*\(|\bFunction\s*\(\s*['"`]/, 'Function constructor'],
    [/\brequire\s*\(\s*['"](?:child_process|fs|node:fs|os|node:os|net|node:net|http|https|dgram|cluster|vm|worker_threads)['"]/, 'dangerous require'],
    [/\bfrom\s+['"](?:child_process|fs|node:fs|os|node:os|net|node:net|http|https|dgram|cluster|vm|worker_threads)['"]/, 'dangerous import'],
    [/\bimport\s+(?:[^;\n]*from\s+)?['"](?:child_process|fs|node:fs|os|node:os|net|node:net|http|https|dgram|cluster|vm|worker_threads)['"]/, 'dangerous import'],
    [/\b(?:fs|fse|fsPromises)\s*\.\s*(?:rm|rmSync|unlink|unlinkSync|rmdir|rmdirSync|writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|chmod|chown|rename)/, 'filesystem write/delete'],
    [/\b(?:rimraf|del|removeSync|emptyDirSync)\s*\(/, 'file deletion'],
    [/\bprocess\s*\.\s*(?:exit|kill|binding|dlopen)\b/, 'process control'],
    [/\bimport\s+(?:os|sys|subprocess|shutil|socket|ctypes|multiprocessing|pathlib|glob|tempfile|signal|pickle|marshal|urllib|requests|http|ftplib|smtplib|telnetlib|webbrowser)\b/, 'dangerous python import'],
    [/\bfrom\s+(?:os|sys|subprocess|shutil|socket|ctypes|multiprocessing|pathlib|glob|tempfile|signal|pickle|marshal|urllib|requests|http|ftplib|smtplib|telnetlib|webbrowser)\b/, 'dangerous python import'],
    [/\bos\s*\.\s*(?:system|popen|remove|unlink|rmdir|removedirs|rename|replace|kill|fork|exec\w*|spawn\w*|walk|listdir|makedirs|mkdir)\b/, 'os command'],
    [/\bsubprocess\b|\bshutil\b|\bsocket\b|\bctypes\b|\bpickle\b|\bmarshal\b|\b__import__\b/, 'system module usage'],
    [/\brequests\s*\.|\burllib\b|\bhttpx\b|\baiohttp\b|\bhttp\.client\b|\bsmtplib\b|\bftplib\b|\btelnetlib\b/, 'network client'],
    [/\bopen\s*\(/, 'file open'],
    [/\bprocess\s*\.\s*env\b/, 'environment access'],
    [/rm\s+-rf|\bchmod\s+777\b|\bcurl\s+https?:\/\/|\bwget\s+https?:\/\//, 'shell command'],
    [/\bwhile\s*\(\s*(?:true|1)\s*\)/, 'unbounded while loop'],
    [/\bwhile\s+True\s*:/, 'unbounded while loop'],
];
function isSafeSource(content) {
    for (const [re, label] of UNSAFE_PATTERNS) {
        if (re.test(content))
            return { ok: false, reason: label };
    }
    return { ok: true };
}
class Fetcher {
    outDir;
    cacheDir;
    apiDir;
    rawDir;
    refresh;
    apiCalls = 0;
    cacheHits = 0;
    rateRemaining = null;
    rateReset = null;
    constructor(outDir, refresh) {
        this.outDir = outDir;
        this.cacheDir = path.join(outDir, 'cache');
        this.apiDir = path.join(this.cacheDir, 'api');
        this.rawDir = path.join(this.cacheDir, 'raw');
        this.refresh = refresh;
        fs.mkdirSync(this.apiDir, { recursive: true });
        fs.mkdirSync(this.rawDir, { recursive: true });
    }
    cachePath(kind, url) {
        const hash = crypto.createHash('sha256').update(url).digest('hex');
        return path.join(kind === 'api' ? this.apiDir : this.rawDir, `${hash}.txt`);
    }
    sleep(ms) {
        return new Promise(res => setTimeout(res, ms));
    }
    async getJson(url) {
        const file = this.cachePath('api', url);
        if (!this.refresh && fs.existsSync(file)) {
            this.cacheHits++;
            try {
                const cached = JSON.parse(fs.readFileSync(file, 'utf8'));
                return { ok: true, data: cached, fromCache: true };
            }
            catch {
                // fall through to network
            }
        }
        if (this.rateRemaining !== null && this.rateRemaining <= 0) {
            return { ok: false, error: 'GitHub API rate limit exhausted (cached responses only)', rateLimited: true };
        }
        const res = await this.fetchWithRetry(url, true);
        if (!res.ok)
            return res;
        try {
            const json = JSON.parse(res.text);
            fs.writeFileSync(file, res.text);
            return { ok: true, data: json, fromCache: false };
        }
        catch {
            return { ok: false, error: 'invalid JSON response' };
        }
    }
    async getText(url) {
        const file = this.cachePath('raw', url);
        if (!this.refresh && fs.existsSync(file)) {
            this.cacheHits++;
            return { ok: true, text: fs.readFileSync(file, 'utf8'), fromCache: true };
        }
        const res = await this.fetchWithRetry(url, false);
        if (!res.ok)
            return res;
        fs.writeFileSync(file, res.text);
        return { ok: true, text: res.text, fromCache: false };
    }
    async fetchWithRetry(url, isApi) {
        const maxAttempts = 4;
        let lastError = '';
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
            try {
                const res = await fetch(url, {
                    headers: {
                        'User-Agent': UA,
                        ...(isApi ? { Accept: 'application/vnd.github+json' } : {}),
                    },
                    signal: AbortSignal.timeout(25000),
                });
                if (isApi) {
                    this.apiCalls++;
                    const rem = res.headers.get('x-ratelimit-remaining');
                    const reset = res.headers.get('x-ratelimit-reset');
                    if (rem !== null)
                        this.rateRemaining = Number(rem);
                    if (reset !== null)
                        this.rateReset = Number(reset);
                }
                if (res.ok) {
                    return { ok: true, text: await res.text() };
                }
                const status = res.status;
                lastError = `HTTP ${status}`;
                if (status === 403 || status === 429 || status >= 500) {
                    const retryAfter = Number(res.headers.get('retry-after') ?? '0');
                    const remaining = res.headers.get('x-ratelimit-remaining');
                    if (isApi && remaining === '0') {
                        return { ok: false, error: 'GitHub API rate limit exceeded', rateLimited: true };
                    }
                    if (status === 404 || status === 451)
                        return { ok: false, error: lastError };
                    const wait = retryAfter > 0 && retryAfter <= 30
                        ? retryAfter * 1000
                        : Math.min(15000, 500 * 2 ** attempt);
                    await this.sleep(wait);
                    continue;
                }
                if (status === 404)
                    return { ok: false, error: lastError };
                await this.sleep(Math.min(4000, 250 * 2 ** attempt));
            }
            catch (err) {
                lastError = String(err?.message ?? err);
                await this.sleep(Math.min(4000, 300 * 2 ** attempt));
            }
        }
        return { ok: false, error: `request failed after retries: ${lastError}` };
    }
}
// ── near-duplicate detection ──────────────────────────────────────────────
function normalizeForShingles(content) {
    const stripped = content
        // strip block and line comments outside strings (rough but deterministic)
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')
        .replace(/(^|\s)#[^\n]*/g, '$1 ')
        .replace(/"""[\s\S]*?"""/g, ' ')
        .replace(/'''[\s\S]*?'''/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const tokens = stripped.match(/[A-Za-z_$][\w$]*|\d+(?:\.\d+)?|[^\s\w]/g) ?? [];
    return tokens;
}
const SHINGLE_K = 5;
const MINHASH_N = 32;
function minHash(content) {
    const tokens = normalizeForShingles(content);
    const shingles = new Set();
    if (tokens.length === 0)
        return new Array(MINHASH_N).fill(0);
    if (tokens.length < SHINGLE_K)
        shingles.add(tokens.join(' '));
    for (let i = 0; i + SHINGLE_K <= tokens.length; i++) {
        shingles.add(tokens.slice(i, i + SHINGLE_K).join(' '));
    }
    const sig = new Array(MINHASH_N).fill(Infinity);
    for (const sh of shingles) {
        for (let h = 0; h < MINHASH_N; h++) {
            const digest = crypto.createHash('sha1').update(`${h}:${sh}`).digest();
            const v = digest.readUInt32BE(0);
            if (v < sig[h])
                sig[h] = v;
        }
    }
    return sig.map(v => (v === Infinity ? 0 : v));
}
function minHashSimilarity(a, b) {
    if (a.length !== b.length)
        return 0;
    let same = 0;
    for (let i = 0; i < a.length; i++)
        if (a[i] === b[i])
            same++;
    return same / a.length;
}
// ── static extraction helpers ─────────────────────────────────────────────
function estimateFunctionNames(content, lang) {
    const names = [];
    if (lang === 'python') {
        for (const m of content.matchAll(/^def\s+([A-Za-z_]\w*)\s*\(/gm))
            names.push(m[1]);
    }
    else if (lang === 'csharp') {
        const re = /(?:^|\n)[ \t]*((?:(?:public|private|protected|internal|static|sealed|virtual|override|async|unsafe|extern|new|partial)\s+)*)(?:[A-Za-z_][\w.<>\[\],?]*\s+)+([A-Za-z_]\w*)\s*(?:<[^>(\n]*>)?\s*\(/g;
        for (const m of content.matchAll(re)) {
            const mods = m[1] ?? '';
            const name = m[2];
            if (!/\bstatic\b/.test(mods))
                continue;
            if (/\b(?:class|struct|interface|enum|record|delegate|namespace)\b/.test(mods))
                continue;
            if (['if', 'for', 'foreach', 'while', 'switch', 'catch', 'using', 'lock', 'new', 'return', 'throw'].includes(name))
                continue;
            names.push(name);
        }
    }
    else {
        for (const m of content.matchAll(/(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/g))
            names.push(m[1]);
        for (const m of content.matchAll(/(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/g))
            names.push(m[1]);
    }
    return [...new Set(names)].slice(0, 14);
}
function looksLikeFunctionFile(content, lang = '') {
    if (lang === 'csharp')
        return estimateFunctionNames(content, 'csharp').length > 0;
    if (lang === 'python')
        return /^def\s+[A-Za-z_]\w*\s*\(/m.test(content);
    return /(?:export\s+)?(?:async\s+)?function\s+[A-Za-z_$][\w$]*\s*\(/.test(content)
        || /(?:export\s+)?(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/.test(content);
}
function sha256(text) {
    return crypto.createHash('sha256').update(text).digest('hex');
}
function idFor(prefix, key) {
    return `${prefix}_${sha256(key).slice(0, 16)}`;
}
function rawUrl(repo, ref, filePath) {
    const encoded = filePath.split('/').map(encodeURIComponent).join('/');
    return `https://raw.githubusercontent.com/${repo}/${ref}/${encoded}`;
}
function decodeHtmlEntities(text) {
    return text
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)));
}
/**
 * Reconstruct the before revision of a file from its after content and a
 * single-hunk unified diff section (used for commits discovered via the
 * public Atom feed, which does not carry a parent SHA).
 */
function reverseApplySingleHunk(afterText, section) {
    const lines = section.split('\n');
    const hunkIdx = lines.findIndex(l => l.startsWith('@@ '));
    if (hunkIdx < 0)
        return null;
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(lines[hunkIdx]);
    if (!header)
        return null;
    const afterStart = Number(header[2]);
    const newLines = [];
    const oldLines = [];
    for (let i = hunkIdx + 1; i < lines.length; i++) {
        const l = lines[i];
        if (l.startsWith('@@ ') || l.startsWith('diff --git ') || l === '-- ' || l.startsWith('-- \r'))
            break;
        if (l.startsWith('\\'))
            continue;
        if (l.startsWith(' ')) {
            newLines.push(l.slice(1));
            oldLines.push(l.slice(1));
            continue;
        }
        if (l.startsWith('+')) {
            newLines.push(l.slice(1));
            continue;
        }
        if (l.startsWith('-')) {
            oldLines.push(l.slice(1));
            continue;
        }
        break;
    }
    if (newLines.length === 0)
        return null;
    const afterLines = afterText.split('\n');
    const start = afterStart - 1;
    for (let k = 0; k < newLines.length; k++) {
        if (afterLines[start + k] !== newLines[k])
            return null;
    }
    const beforeLines = [...afterLines.slice(0, start), ...oldLines, ...afterLines.slice(start + newLines.length)];
    return beforeLines.join('\n');
}
async function fetchAtomCommits(fetcher, repo, branch) {
    const res = await fetcher.getText(`https://github.com/${repo}/commits/${branch}.atom`);
    if (!res.ok)
        return [];
    const out = [];
    for (const entry of res.text.split(/<entry>/).slice(1)) {
        const sha = /<id>[^<]*Grit::Commit\/([0-9a-f]{40})<\/id>/.exec(entry)?.[1];
        const titleRaw = /<title>([\s\S]*?)<\/title>/.exec(entry)?.[1] ?? '';
        const title = decodeHtmlEntities(titleRaw.replace(/\s+/g, ' ').trim());
        if (sha && title)
            out.push({ sha, title });
    }
    return out;
}
async function execGit(args, timeout = 60000, maxBuffer = 8 * 1024 * 1024) {
    try {
        const { stdout } = await execFileP(GIT_BIN, args, {
            timeout,
            maxBuffer,
            env: { ...safeEnv(), GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'echo' },
        });
        return { ok: true, stdout: String(stdout) };
    }
    catch (err) {
        return { ok: false, error: String(err?.stderr || err?.message || err).slice(0, 200) };
    }
}
function safeEnv() {
    const keys = ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'COMSPEC', 'ComSpec', 'TEMP', 'TMP', 'USERPROFILE', 'HOME'];
    const env = {};
    for (const k of keys) {
        const v = process.env[k];
        if (v !== undefined)
            env[k] = v;
    }
    return env;
}
/** Shallow single-branch clone into `dir` (used with the GitHub URL or a local file:// fixture). */
export async function cloneShallowGit(url, dir, branch, depth) {
    if (fs.existsSync(path.join(dir, '.git')))
        return true;
    if (fs.existsSync(dir))
        fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    const args = ['clone', '--quiet', '--depth', String(Math.max(1, Math.floor(depth))), '--single-branch', '--no-tags'];
    if (branch)
        args.push('--branch', branch);
    args.push(url, dir);
    const res = await execGit(args, 300000, 8 * 1024 * 1024);
    return res.ok && fs.existsSync(path.join(dir, '.git'));
}
/**
 * Shallow-clone a repository locally. When branch is null, git clones the
 * remote HEAD's default branch; callers can then read the checked-out branch.
 */
async function ensureGitClone(cacheDir, repo, branch, depth) {
    const dir = path.join(cacheDir, 'git', repo.replace('/', '__'));
    const ok = await cloneShallowGit(`https://github.com/${repo}.git`, dir, branch, depth);
    return ok ? dir : null;
}
async function localGitBranch(gitDir) {
    const res = await execGit(['-C', gitDir, 'rev-parse', '--abbrev-ref', 'HEAD']);
    const branch = res.ok ? res.stdout.trim() : '';
    return branch && branch !== 'HEAD' ? branch : 'main';
}
const LOCAL_LICENSE_FILE_RE = /^(?:LICENSE|LICENCE|COPYING)(?:\.[A-Za-z0-9-]+)?$/i;
function detectLicenseText(text) {
    const t = text.replace(/\r/g, '');
    if (/GNU AFFERO GENERAL PUBLIC LICENSE/i.test(t))
        return 'AGPL-3.0';
    if (/GNU LESSER GENERAL PUBLIC LICENSE/i.test(t))
        return 'LGPL-3.0';
    if (/GNU GENERAL PUBLIC LICENSE/i.test(t)) {
        if (/Version 3/i.test(t))
            return 'GPL-3.0';
        if (/Version 2/i.test(t))
            return 'GPL-2.0';
        return 'GPL';
    }
    if (/Mozilla Public License/i.test(t))
        return 'MPL-2.0';
    if (/Eclipse Public License/i.test(t))
        return 'EPL-2.0';
    if (/(?:Apache License[\s\S]{0,80}Version 2\.0|Apache(?:\s+License)?,?\s*(?:Version\s*)?2\.0)/i.test(t))
        return 'Apache-2.0';
    if (/Permission is hereby granted, free of charge/i.test(t) && /THE SOFTWARE IS PROVIDED/i.test(t))
        return 'MIT';
    if (/Redistribution and use in source and binary forms/i.test(t)) {
        if (/Neither the name/i.test(t) || /may not be used to endorse or promote products/i.test(t))
            return 'BSD-3-Clause';
        return 'BSD-2-Clause';
    }
    if (/Permission to use, copy, modify, and\/or distribute this software for any purpose with or without fee/i.test(t))
        return 'ISC';
    return 'UNKNOWN';
}
/** Detect the SPDX license from license files committed at HEAD. */
async function detectLocalLicense(gitDir) {
    const ls = await execGit(['-C', gitDir, 'ls-tree', '--name-only', 'HEAD']);
    if (!ls.ok)
        return 'UNKNOWN';
    const names = ls.stdout
        .split(/\r?\n/)
        .map(s => s.trim())
        .filter(n => n && LOCAL_LICENSE_FILE_RE.test(path.posix.basename(n)))
        .sort((a, b) => Number(a.includes('/')) - Number(b.includes('/')) || a.localeCompare(b));
    for (const name of names) {
        const show = await execGit(['-C', gitDir, 'show', `HEAD:${name}`]);
        if (!show.ok)
            continue;
        const spdx = detectLicenseText(show.stdout);
        if (spdx !== 'UNKNOWN')
            return spdx;
    }
    return 'UNKNOWN';
}
/**
 * Mine function files and single-function commit diffs from a local shallow
 * clone without any GitHub API calls. Files come from `git ls-tree -l HEAD`;
 * diffs come from `git log -p`, and before/after blobs from `git show`.
 */
export async function mineLocalRepo(o) {
    const out = { files: 0, diffs: 0, unsafe: 0 };
    const headRes = await execGit(['-C', o.gitDir, 'rev-parse', 'HEAD']);
    if (!headRes.ok)
        return out;
    const headSha = headRes.stdout.trim();
    if (!/^[0-9a-f]{40}$/.test(headSha))
        return out;
    // ── working-tree function files ──
    if (o.perRepoFiles > 0 && o.getTotal() < o.limit) {
        const treeRes = await execGit(['-C', o.gitDir, 'ls-tree', '-r', '-l', 'HEAD'], 120000, 32 * 1024 * 1024);
        const blobs = [];
        if (treeRes.ok) {
            for (const line of treeRes.stdout.split(/\r?\n/)) {
                const m = /^\S+\s+blob\s+([0-9a-f]+)\s+(\d+)\t(.+)$/.exec(line);
                if (m)
                    blobs.push({ sha: m[1], size: Number(m[2]), path: m[3] });
            }
        }
        const eligible = blobs
            .filter(b => {
            const ext = path.posix.extname(b.path).toLowerCase();
            const lang = EXT_LANG[ext];
            if (!lang || !o.languages.includes(lang))
                return false;
            if (b.size < 80 || b.size > 12000)
                return false;
            if (EXCLUDE_PATH_RE.test(b.path) || EXCLUDE_FILE_RE.test(b.path))
                return false;
            return true;
        })
            .map(b => {
            const p = b.path;
            let score = 0;
            if (/(?:math|number|string|array|list|sort|search|hash|valid|format|parse|utility|utils?|helper|algorithm|core|stat|mean|median|sum|count|convert|normalize|escape|truncate)/i.test(p))
                score += 2;
            if (/(?:^|\/)(?:util|utils|utilities|common|helpers?|extensions?|internal)(?:\/|$)/i.test(p))
                score += 3;
            if (/(?:^|\/)(?:web_programming|project_euler|data_structures|graphs|conversions|ciphers|backtracking|dynamic_programming|maths|sorting|strings|bit_manipulation|matrix|geometry|greedy|hashes|searches|Algorithms|Extensions|Utilities|Helpers|Text|String|Math|Collections)\//i.test(p))
                score += 1;
            return { b, score };
        })
            .sort((a, b) => b.score - a.score || a.b.path.localeCompare(b.b.path))
            .slice(0, o.perRepoFiles * 4);
        for (const { b } of eligible) {
            if (out.files >= o.perRepoFiles || o.getTotal() >= o.limit)
                break;
            const filePath = b.path;
            const ext = path.posix.extname(filePath).toLowerCase();
            const language = EXT_LANG[ext];
            const show = await execGit(['-C', o.gitDir, 'show', `HEAD:${filePath}`]);
            if (!show.ok)
                continue;
            const content = show.stdout;
            if (content.length < 80 || content.length > 12000)
                continue;
            const safety = isSafeSource(content);
            if (!safety.ok) {
                out.unsafe++;
                continue;
            }
            if (!looksLikeFunctionFile(content, language))
                continue;
            const names = estimateFunctionNames(content, language);
            if (names.length === 0 || names.length > 14)
                continue;
            const contentHash = sha256(content);
            const cand = {
                id: idFor('ghf', `${o.repo}:${filePath}:${contentHash}`),
                kind: 'file',
                source: 'github',
                repo: o.repo,
                repo_url: o.repoUrl,
                stars: o.stars,
                license: o.license,
                license_spdx: o.license,
                default_branch: o.branch,
                file_path: filePath,
                language,
                commit_sha: headSha,
                file_sha: b.sha,
                content,
                content_hash: contentHash,
                size: content.length,
                estimated_functions: names,
                fetched_at: new Date().toISOString(),
            };
            if (o.emit(cand)) {
                out.files++;
            }
        }
    }
    // ── commit diffs from git log -p ──
    if (o.withDiffs && o.commitsPerRepo > 0 && o.getTotal() < o.limit) {
        const SKIP_TITLE_RE = /\b(?:typo|typos|docstring|docstrings|comments?|readme|changelog|deps?|dependencies|dependency|eslint|prettier|formatting|lint|ci|workflow|release|bump|revert|merge|generated|regenerate|renam(?:e|ing)|move|license|nuGet|version)\b/i;
        const pathspecs = Object.entries(EXT_LANG)
            .filter(([, l]) => o.languages.includes(l))
            .map(([ext]) => `*${ext}`);
        const logRes = await execGit([
            '-C', o.gitDir, 'log', '--no-merges', '-n', String(Math.max(1, o.gitCommitCap)),
            '--format=@@@%H%x1f%P%x1f%s', '-p', '--unified=3', '--no-color', '--', ...pathspecs,
        ], 180000, 64 * 1024 * 1024);
        if (!logRes.ok)
            return out;
        const blocks = logRes.stdout.split(/^@@@/m).slice(1);
        const seenCommits = new Set();
        const considerSection = async (section, sha, msg, parentSha) => {
            if (o.getTotal() >= o.limit)
                return false;
            const pathMatch = /^a\/(\S+) b\/(\S+)/m.exec(section);
            if (!pathMatch)
                return false;
            const filePath = pathMatch[2];
            const ext = path.posix.extname(filePath).toLowerCase();
            const language = EXT_LANG[ext];
            if (!language || !o.languages.includes(language))
                return false;
            if (EXCLUDE_PATH_RE.test(filePath) || EXCLUDE_FILE_RE.test(filePath))
                return false;
            const hunks = section.split(/^@@/m).slice(1);
            if (hunks.length === 0 || hunks.length > 1)
                return false;
            const changedLines = section.split('\n').filter(l => (l.startsWith('+') && !l.startsWith('+++')) || (l.startsWith('-') && !l.startsWith('---')));
            if (changedLines.length < 1 || changedLines.length > 30)
                return false;
            if (changedLines.some(l => /^[+-]\s*(?:import|using|from|class|namespace|export\s+class|public\s+class)\b/.test(l)))
                return false;
            const codeChanged = changedLines.some(l => {
                const body = l.slice(1).trim();
                return body.length > 0 && !body.startsWith('//') && !body.startsWith('#') && !body.startsWith('*') && !body.startsWith('/*');
            });
            if (!codeChanged)
                return false;
            const aRes = await execGit(['-C', o.gitDir, 'show', `${sha}:${filePath}`]);
            const bRes = await execGit(['-C', o.gitDir, 'show', `${parentSha}:${filePath}`]);
            if (!aRes.ok || !bRes.ok)
                return false;
            const after = aRes.stdout;
            const before = bRes.stdout;
            if (before.length > 9000 || after.length > 9000)
                return false;
            const safetyBefore = isSafeSource(before);
            const safetyAfter = isSafeSource(after);
            if (!safetyBefore.ok || !safetyAfter.ok) {
                out.unsafe++;
                return false;
            }
            if (!looksLikeFunctionFile(before, language) || !looksLikeFunctionFile(after, language))
                return false;
            const beforeNames = estimateFunctionNames(before, language);
            const afterNames = estimateFunctionNames(after, language);
            if (beforeNames.length === 0 || afterNames.length === 0)
                return false;
            if (beforeNames.length > 8 || afterNames.length > 8)
                return false;
            if (!beforeNames.some(n => afterNames.includes(n)))
                return false;
            const combinedHash = sha256(`${before}\u0000${after}`);
            const cand = {
                id: idFor('ghd', `${o.repo}:${filePath}:${sha}:${combinedHash}`),
                kind: 'diff',
                source: 'github',
                repo: o.repo,
                repo_url: o.repoUrl,
                stars: o.stars,
                license: o.license,
                license_spdx: o.license,
                default_branch: o.branch,
                file_path: filePath,
                language,
                commit_sha: sha,
                parent_sha: parentSha,
                commit_message: msg,
                before_content: before,
                after_content: after,
                patch: `diff --git ${section}`.slice(0, 4500),
                content_hash: combinedHash,
                size: before.length + after.length,
                estimated_functions: afterNames,
                fetched_at: new Date().toISOString(),
            };
            if (o.emit(cand)) {
                out.diffs++;
                return true;
            }
            return false;
        };
        for (const block of blocks) {
            if (out.diffs >= o.commitsPerRepo || o.getTotal() >= o.limit)
                break;
            const nl = block.indexOf('\n');
            const header = nl >= 0 ? block.slice(0, nl) : block;
            const diffText = nl >= 0 ? block.slice(nl + 1) : '';
            const parts = header.split('\x1f');
            const sha = (parts[0] ?? '').trim();
            const parents = (parts[1] ?? '').trim().split(/\s+/).filter(Boolean);
            const msg = (parts[2] ?? '').trim();
            const parentSha = parents[0] ?? '';
            if (!/^[0-9a-f]{40}$/.test(sha) || !/^[0-9a-f]{40}$/.test(parentSha) || !msg)
                continue;
            if (seenCommits.has(sha) || SKIP_TITLE_RE.test(msg))
                continue;
            seenCommits.add(sha);
            const sections = diffText.split(/^diff --git /m).slice(1);
            if (sections.length === 0 || sections.length > 2)
                continue;
            let acceptedForCommit = 0;
            for (const section of sections) {
                if (out.diffs >= o.commitsPerRepo || o.getTotal() >= o.limit || acceptedForCommit >= 1)
                    break;
                if (await considerSection(section, sha, msg, parentSha))
                    acceptedForCommit++;
            }
        }
    }
    return out;
}
function readJsonl(file) {
    if (!fs.existsSync(file))
        return [];
    return fs.readFileSync(file, 'utf8').split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => {
        try {
            return JSON.parse(l);
        }
        catch {
            return null;
        }
    }).filter(Boolean);
}
async function main() {
    const args = process.argv.slice(2);
    const argVal = (name) => {
        const i = args.indexOf(name);
        return i >= 0 ? args[i + 1] : undefined;
    };
    const outDir = path.resolve(argVal('--out') ?? path.join(ROOT, 'dataset', 'raw_sources'));
    const limit = Number(argVal('--limit') ?? '160');
    const perRepoFiles = Number(argVal('--per-repo-files') ?? '12');
    const commitsPerRepo = Number(argVal('--commits-per-repo') ?? '5');
    const minStars = Number(argVal('--min-stars') ?? String(MIN_STARS));
    const withDiffs = !args.includes('--no-diffs');
    const refresh = args.includes('--refresh');
    const fresh = args.includes('--fresh');
    const resume = args.includes('--resume') || !fresh;
    const repoFilter = argVal('--repos')?.split(',').map(s => s.trim()).filter(Boolean);
    const gitRepos = argVal('--git-repos')?.split(',').map(s => s.trim()).filter(Boolean) ?? [];
    const forceGitAll = args.includes('--git');
    const allowGitFallback = !args.includes('--no-git-fallback');
    const gitDepth = Number(argVal('--git-depth') ?? '250');
    const gitCommitCap = Number(argVal('--git-commits') ?? '150');
    if (fresh)
        fs.rmSync(outDir, { recursive: true, force: true });
    const candidatesPath = path.join(outDir, 'candidates.jsonl');
    const manifestPath = path.join(outDir, 'fetch_manifest.json');
    fs.mkdirSync(outDir, { recursive: true });
    const fetcher = new Fetcher(outDir, refresh);
    const existing = resume ? readJsonl(candidatesPath) : [];
    const seenIds = new Set(existing.map((c) => c.id));
    const seenHashes = new Set(existing.map((c) => c.content_hash));
    const sigs = existing.map((c) => ({
        id: c.id,
        sig: minHash(c.kind === 'diff' ? `${c.before_content ?? ''}\n${c.after_content ?? ''}` : (c.content ?? '')),
    }));
    let totalOut = existing.length;
    let fetchedFiles = 0;
    let fetchedDiffs = 0;
    let skippedUnsafe = 0;
    let skippedDup = 0;
    const repoSummary = [];
    const emit = (cand) => {
        if (seenIds.has(cand.id) || seenHashes.has(cand.content_hash)) {
            skippedDup++;
            return false;
        }
        const sig = minHash(cand.kind === 'diff' ? `${cand.before_content ?? ''}\n${cand.after_content ?? ''}` : (cand.content ?? ''));
        if (sigs.some(s => minHashSimilarity(s.sig, sig) >= 0.86)) {
            skippedDup++;
            return false;
        }
        seenIds.add(cand.id);
        seenHashes.add(cand.content_hash);
        sigs.push({ id: cand.id, sig });
        fs.appendFileSync(candidatesPath, JSON.stringify(cand) + '\n');
        totalOut++;
        return true;
    };
    const catalog = repoFilter
        ? REPO_CATALOG.filter(r => repoFilter.includes(r.repo))
        : REPO_CATALOG;
    for (const entry of catalog) {
        if (totalOut >= limit)
            break;
        const repo = entry.repo;
        const summary = { repo, status: 'ok', files: 0, diffs: 0 };
        repoSummary.push(summary);
        const explicitGit = forceGitAll || gitRepos.includes(repo);
        const metaRes = await fetcher.getJson(`https://api.github.com/repos/${repo}`);
        const meta = metaRes.ok ? metaRes.data : null;
        const metaError = metaRes.ok ? '' : metaRes.error;
        let license = meta ? String(meta?.license?.spdx_id ?? 'NOASSERTION') : '';
        let stars = meta ? Number(meta?.stargazers_count ?? 0) : 0;
        let branch = meta ? String(meta?.default_branch ?? 'main') : '';
        let gitDir = null;
        const cloneLocal = async () => {
            if (!gitDir)
                gitDir = await ensureGitClone(fetcher.cacheDir, repo, branch || null, gitDepth);
            if (!gitDir)
                return null;
            if (!branch)
                branch = await localGitBranch(gitDir);
            return gitDir;
        };
        const mineLocal = async (dir) => {
            summary.mode = 'local_git';
            const counts = await mineLocalRepo({
                repo, repoUrl: `https://github.com/${repo}`, languages: entry.languages,
                gitDir: dir, branch, stars, license, perRepoFiles, commitsPerRepo, withDiffs, gitCommitCap,
                limit, getTotal: () => totalOut, emit,
            });
            summary.files = counts.files;
            summary.diffs = counts.diffs;
            skippedUnsafe += counts.unsafe;
        };
        if (meta) {
            const pushedAt = Date.parse(meta?.pushed_at ?? '');
            summary.license = license;
            summary.stars = stars;
            summary.license_source = 'github_api';
            if (!ALLOWED_LICENSES.has(license)) {
                let resolved = false;
                // GitHub sometimes reports NOASSERTION for a valid permissive LICENSE
                // file (e.g. Humanizer's MIT LICENSE). Fall back to reading LICENSE at
                // the shallow clone before rejecting.
                const unknownSpdx = !license || license === 'NOASSERTION' || license === 'UNKNOWN';
                if (unknownSpdx && (explicitGit || allowGitFallback)) {
                    const dir = await cloneLocal();
                    if (dir) {
                        const localLicense = await detectLocalLicense(dir);
                        if (ALLOWED_LICENSES.has(localLicense)) {
                            license = localLicense;
                            summary.license = localLicense;
                            summary.license_source = 'local_git';
                            resolved = true;
                        }
                    }
                }
                if (!resolved) {
                    summary.status = `license_rejected:${license}`;
                    console.log(`REPO ${repo}: ${summary.status}`);
                    continue;
                }
            }
            if (stars < minStars) {
                summary.status = `too_few_stars:${stars}`;
                console.log(`REPO ${repo}: ${summary.status}`);
                continue;
            }
            if (Number.isFinite(pushedAt) && pushedAt < ACTIVE_SINCE) {
                summary.status = `inactive:${meta?.pushed_at}`;
                console.log(`REPO ${repo}: ${summary.status}`);
                continue;
            }
        }
        // API-free local git path: forced via --git/--git-repos, or used automatically
        // when GitHub metadata is unavailable (quota exhausted / network error).
        if (!meta || explicitGit) {
            if (!meta && !allowGitFallback) {
                summary.status = `metadata_failed: ${metaError}`;
                console.log(`REPO ${repo}: ${summary.status}`);
                continue;
            }
            const dir = await cloneLocal();
            if (!dir) {
                summary.status = meta ? 'git_clone_failed_fallback' : 'git_clone_failed';
                console.log(`REPO ${repo}: ${summary.status}`);
                if (!meta)
                    continue;
            }
            else {
                if (!meta) {
                    license = await detectLocalLicense(dir);
                    summary.license = license;
                    summary.license_source = 'local_git';
                    summary.stars = 0;
                    if (!ALLOWED_LICENSES.has(license)) {
                        summary.status = `license_rejected:${license}`;
                        console.log(`REPO ${repo}: ${summary.status}`);
                        continue;
                    }
                }
                await mineLocal(dir);
                summary.status = 'ok';
                console.log(`REPO ${repo} [${license}, ${stars}*] files=${summary.files} diffs=${summary.diffs} status=${summary.status} mode=local_git`);
                continue;
            }
        }
        // Latest commit on default branch: gives us commit SHA + message with one call.
        const commitRes = await fetcher.getJson(`https://api.github.com/repos/${repo}/commits/${encodeURIComponent(branch)}`);
        if (!commitRes.ok) {
            if (allowGitFallback) {
                const dir = await cloneLocal();
                if (dir) {
                    await mineLocal(dir);
                    summary.status = 'ok';
                    console.log(`REPO ${repo} [${license}, ${stars}*] files=${summary.files} diffs=${summary.diffs} status=${summary.status} mode=local_git`);
                    continue;
                }
            }
            summary.status = `commit_failed: ${commitRes.error}`;
            console.log(`REPO ${repo}: ${summary.status}`);
            continue;
        }
        const headSha = String(commitRes.data?.sha ?? '');
        if (!headSha) {
            summary.status = 'missing_head_sha';
            console.log(`REPO ${repo}: ${summary.status}`);
            continue;
        }
        const treeRes = await fetcher.getJson(`https://api.github.com/repos/${repo}/git/trees/${headSha}?recursive=1`);
        if (!treeRes.ok) {
            if (allowGitFallback) {
                const dir = await cloneLocal();
                if (dir) {
                    await mineLocal(dir);
                    summary.status = 'ok';
                    console.log(`REPO ${repo} [${license}, ${stars}*] files=${summary.files} diffs=${summary.diffs} status=${summary.status} mode=local_git`);
                    continue;
                }
            }
            summary.status = `tree_failed: ${treeRes.error}`;
            console.log(`REPO ${repo}: ${summary.status}`);
            continue;
        }
        const tree = Array.isArray(treeRes.data?.tree) ? treeRes.data.tree : [];
        const blobs = tree
            .filter(e => e && e.type === 'blob' && typeof e.path === 'string' && typeof e.size === 'number')
            .filter(e => {
            const ext = path.posix.extname(e.path).toLowerCase();
            const lang = EXT_LANG[ext];
            if (!lang || !entry.languages.includes(lang))
                return false;
            if (e.size < 80 || e.size > 12000)
                return false;
            if (EXCLUDE_PATH_RE.test(e.path) || EXCLUDE_FILE_RE.test(e.path))
                return false;
            return true;
        })
            .sort((a, b) => a.path.localeCompare(b.path));
        // Prefer files whose path hints at pure utilities/algorithms; deterministic.
        const scored = blobs
            .map(b => {
            const p = b.path;
            let score = 0;
            if (/(?:math|number|string|array|list|sort|search|hash|valid|format|parse|utility|utils?|helper|algorithm|core|stat|mean|median|sum|count)/i.test(p))
                score += 2;
            if (/(?:^|\/)(?:util|utils|utilities|common|helpers?|extensions?|internal)(?:\/|$)/i.test(p))
                score += 3;
            if (/(?:^|\/)(?:web_programming|project_euler|data_structures|graphs|conversions|ciphers|backtracking|dynamic_programming|maths|sorting|strings|bit_manipulation|matrix|geometry|greedy|hashes|searches)\//i.test(p))
                score += 1;
            return { b, score };
        })
            .sort((a, b) => b.score - a.score || String(a.b.path).localeCompare(String(b.b.path)))
            .slice(0, perRepoFiles * 3); // fetch a few more because static filters reject some
        let acceptedFiles = 0;
        for (const { b } of scored) {
            if (acceptedFiles >= perRepoFiles || totalOut >= limit)
                break;
            const filePath = b.path;
            const ext = path.posix.extname(filePath).toLowerCase();
            const language = EXT_LANG[ext];
            const raw = await fetcher.getText(rawUrl(repo, headSha, filePath));
            if (!raw.ok)
                continue;
            const content = raw.text;
            if (content.length < 80 || content.length > 12000)
                continue;
            const safety = isSafeSource(content);
            if (!safety.ok) {
                skippedUnsafe++;
                continue;
            }
            if (!looksLikeFunctionFile(content, language))
                continue;
            const names = estimateFunctionNames(content, language);
            if (names.length === 0)
                continue;
            if (names.length > 14)
                continue; // keep files small and independent
            const contentHash = sha256(content);
            const id = idFor('ghf', `${repo}:${filePath}:${contentHash}`);
            const cand = {
                id,
                kind: 'file',
                source: 'github',
                repo,
                repo_url: `https://github.com/${repo}`,
                stars,
                license,
                license_spdx: license,
                default_branch: branch,
                file_path: filePath,
                language,
                commit_sha: headSha,
                file_sha: String(b.sha ?? ''),
                content,
                content_hash: contentHash,
                size: content.length,
                estimated_functions: names,
                fetched_at: new Date().toISOString(),
            };
            if (emit(cand)) {
                acceptedFiles++;
                fetchedFiles++;
                summary.files++;
            }
        }
        // Clean single-function commit diffs (GitHub commits API + public Atom feed)
        if (withDiffs && commitsPerRepo > 0 && totalOut < limit) {
            let acceptedDiffs = 0;
            const seenCommits = new Set();
            const SKIP_TITLE_RE = /\b(?:typo|typos|docstring|docstrings|comments?|readme|changelog|deps?|dependencies|dependency|eslint|prettier|formatting|lint|ci|workflow|release|bump|revert|merge)\b/i;
            const considerSection = async (section, sha, msg, parentSha, localGitDir) => {
                if (totalOut >= limit)
                    return false;
                const pathMatch = /^a\/(\S+) b\/(\S+)/m.exec(section);
                if (!pathMatch)
                    return false;
                const filePath = pathMatch[2];
                const ext = path.posix.extname(filePath).toLowerCase();
                const language = EXT_LANG[ext];
                if (!language || !entry.languages.includes(language))
                    return false;
                if (EXCLUDE_PATH_RE.test(filePath) || EXCLUDE_FILE_RE.test(filePath))
                    return false;
                const hunks = section.split(/^@@/m).slice(1);
                if (hunks.length === 0 || hunks.length > 1)
                    return false; // one hunk = one function-level edit
                const changedLines = section.split('\n').filter(l => (l.startsWith('+') && !l.startsWith('+++')) || (l.startsWith('-') && !l.startsWith('---')));
                if (changedLines.length < 1 || changedLines.length > 30)
                    return false;
                if (changedLines.some(l => /^[+-]\s*(?:import|from|class|export\s+class)\b/.test(l)))
                    return false;
                // Pure comment/docstring edits never change the generated function.
                const codeChanged = changedLines.some(l => {
                    const body = l.slice(1).trim();
                    return body.length > 0 && !body.startsWith('//') && !body.startsWith('#') && !body.startsWith('*') && !body.startsWith('/*');
                });
                if (!codeChanged)
                    return false;
                let after = null;
                let before = null;
                if (localGitDir && parentSha) {
                    const aRes = await execGit(['-C', localGitDir, 'show', `${sha}:${filePath}`]);
                    const bRes = await execGit(['-C', localGitDir, 'show', `${parentSha}:${filePath}`]);
                    if (!aRes.ok || !bRes.ok)
                        return false;
                    after = aRes.stdout;
                    before = bRes.stdout;
                }
                else {
                    const afterRes = await fetcher.getText(rawUrl(repo, sha, filePath));
                    if (!afterRes.ok)
                        return false;
                    after = afterRes.text;
                    if (parentSha) {
                        const beforeRes = await fetcher.getText(rawUrl(repo, parentSha, filePath));
                        if (!beforeRes.ok)
                            return false;
                        before = beforeRes.text;
                    }
                    else {
                        before = reverseApplySingleHunk(after, section);
                        if (before === null)
                            return false;
                    }
                }
                if (before.length > 9000 || after.length > 9000)
                    return false;
                const safetyBefore = isSafeSource(before);
                const safetyAfter = isSafeSource(after);
                if (!safetyBefore.ok || !safetyAfter.ok) {
                    skippedUnsafe++;
                    return false;
                }
                if (!looksLikeFunctionFile(before, language) || !looksLikeFunctionFile(after, language))
                    return false;
                const beforeNames = estimateFunctionNames(before, language);
                const afterNames = estimateFunctionNames(after, language);
                if (beforeNames.length === 0 || afterNames.length === 0)
                    return false;
                if (beforeNames.length > 8 || afterNames.length > 8)
                    return false;
                if (!beforeNames.some(n => afterNames.includes(n)))
                    return false;
                const combinedHash = sha256(`${before}\u0000${after}`);
                const id = idFor('ghd', `${repo}:${filePath}:${sha}:${combinedHash}`);
                const cand = {
                    id,
                    kind: 'diff',
                    source: 'github',
                    repo,
                    repo_url: `https://github.com/${repo}`,
                    stars,
                    license,
                    license_spdx: license,
                    default_branch: branch,
                    file_path: filePath,
                    language,
                    commit_sha: sha,
                    parent_sha: parentSha ?? 'reconstructed-from-patch',
                    commit_message: msg,
                    before_content: before,
                    after_content: after,
                    patch: `diff --git ${section}`.slice(0, 4500),
                    content_hash: combinedHash,
                    size: before.length + after.length,
                    estimated_functions: estimateFunctionNames(after, language),
                    fetched_at: new Date().toISOString(),
                };
                if (emit(cand)) {
                    acceptedDiffs++;
                    fetchedDiffs++;
                    summary.diffs++;
                    return true;
                }
                return false;
            };
            const considerCommit = async (sha, msg, parentSha) => {
                if (acceptedDiffs >= commitsPerRepo || totalOut >= limit)
                    return;
                if (!sha || !msg)
                    return;
                if (seenCommits.has(sha))
                    return;
                seenCommits.add(sha);
                if (SKIP_TITLE_RE.test(msg))
                    return;
                const patchRes = await fetcher.getText(`https://github.com/${repo}/commit/${sha}.patch`);
                if (!patchRes.ok)
                    return;
                const patchText = patchRes.text;
                if (patchText.length < 80 || patchText.length > 40000)
                    return;
                if (!/^Subject:/m.test(patchText))
                    return;
                const diffSections = patchText.split(/^diff --git /m).slice(1);
                let acceptedForCommit = 0;
                for (const section of diffSections) {
                    if (acceptedDiffs >= commitsPerRepo || totalOut >= limit || acceptedForCommit >= 2)
                        break;
                    if (await considerSection(section, sha, msg, parentSha))
                        acceptedForCommit++;
                }
            };
            const commitsRes = await fetcher.getJson(`https://api.github.com/repos/${repo}/commits?per_page=${Math.max(10, commitsPerRepo * 3)}`);
            if (commitsRes.ok && Array.isArray(commitsRes.data)) {
                for (const commit of commitsRes.data) {
                    if (acceptedDiffs >= commitsPerRepo || totalOut >= limit)
                        break;
                    const sha = String(commit?.sha ?? '');
                    const msg = String(commit?.commit?.message ?? '').split(/\r?\n/)[0].trim();
                    const parents = Array.isArray(commit?.parents) ? commit.parents : [];
                    const parentSha = String(parents[0]?.sha ?? '');
                    if (!parentSha)
                        continue;
                    await considerCommit(sha, msg, parentSha);
                }
            }
            else if (!commitsRes.ok && commitsRes.rateLimited) {
                summary.status = 'partial_rate_limit';
            }
            // Public Atom feed (no API quota): adds recent commits beyond the cached API window.
            if (acceptedDiffs < commitsPerRepo && totalOut < limit) {
                const atomCommits = await fetchAtomCommits(fetcher, repo, branch);
                for (const item of atomCommits) {
                    if (acceptedDiffs >= commitsPerRepo || totalOut >= limit)
                        break;
                    await considerCommit(item.sha, item.title, undefined);
                }
            }
        }
        console.log(`REPO ${repo} [${license}, ${stars}*] files=${summary.files} diffs=${summary.diffs} status=${summary.status}`);
    }
    const all = readJsonl(candidatesPath);
    // Deterministic candidate order: catalog repo order, then kind/path/id. This
    // keeps resumed runs and bounded pilots stable and ensures C# utility repos
    // are not buried behind older candidates after a resume.
    const repoRank = new Map(REPO_CATALOG.map((e, i) => [e.repo, i]));
    all.sort((a, b) => {
        const ra = repoRank.get(a.repo) ?? Number.MAX_SAFE_INTEGER;
        const rb = repoRank.get(b.repo) ?? Number.MAX_SAFE_INTEGER;
        return ra - rb
            || a.language.localeCompare(b.language)
            || a.kind.localeCompare(b.kind)
            || a.file_path.localeCompare(b.file_path)
            || a.id.localeCompare(b.id);
    });
    fs.writeFileSync(candidatesPath, all.map(c => JSON.stringify(c)).join('\n') + (all.length ? '\n' : ''));
    const byLang = {};
    const byKind = {};
    const byLicense = {};
    for (const c of all) {
        byLang[c.language] = (byLang[c.language] ?? 0) + 1;
        byKind[c.kind] = (byKind[c.kind] ?? 0) + 1;
        byLicense[c.license] = (byLicense[c.license] ?? 0) + 1;
    }
    const manifest = {
        generated_at: new Date().toISOString(),
        out_dir: outDir,
        candidates: all.length,
        new_this_run: all.length - existing.length,
        by_language: byLang,
        by_kind: byKind,
        by_license: byLicense,
        skipped_unsafe: skippedUnsafe,
        skipped_duplicate: skippedDup,
        api_calls: fetcher.apiCalls,
        cache_hits: fetcher.cacheHits,
        repos: repoSummary,
        allowed_licenses: [...ALLOWED_LICENSES],
    };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    console.log(`candidates=${all.length} (new=${manifest.new_this_run}) files=${byKind['file'] ?? 0} diffs=${byKind['diff'] ?? 0} by_lang=${JSON.stringify(byLang)} skipped_unsafe=${skippedUnsafe} skipped_dup=${skippedDup} api_calls=${fetcher.apiCalls} cache_hits=${fetcher.cacheHits}`);
    console.log(`wrote ${candidatesPath}`);
    if (all.length === 0)
        process.exitCode = 1;
}
// Allow importing the git helpers from tests without running the CLI fetch.
const isDirectRun = process.argv[1] ? path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) : false;
if (isDirectRun) {
    main().catch(err => { console.error(err); process.exit(1); });
}
//# sourceMappingURL=fetch-open-code.js.map