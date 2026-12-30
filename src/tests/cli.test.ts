import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execSync } from 'child_process';
import { promises as fs } from 'fs';
import * as path from 'path';

const tempDir = path.resolve('temp_cli_tests');

describe('TMC CLI Integration Tests', () => {
  beforeAll(async () => {
    await fs.mkdir(tempDir, { recursive: true });
  });

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('should parse valid TMC file and return JSON AST', async () => {
    const file = path.join(tempDir, 'sum.tmc');
    await fs.writeFile(file, 'fn sum(a:number,b:number):number { ret a + b }', 'utf-8');

    const output = execSync(`node dist/cli/main.js parse "${file}"`).toString();
    const parsed = JSON.parse(output);

    expect(parsed.nodes).toHaveLength(1);
    expect(parsed.nodes[0].name).toBe('sum');
  });

  it('should validate valid TMC file and return success code', async () => {
    const file = path.join(tempDir, 'valid.tmc');
    await fs.writeFile(file, 'fn sum(a:number):void { ret }', 'utf-8');

    const output = execSync(`node dist/cli/main.js validate "${file}"`).toString();
    expect(output).toContain('valid: true');
  });

  it('should validate invalid TMC file and return error code', async () => {
    const file = path.join(tempDir, 'invalid.tmc');
    await fs.writeFile(file, 'fn sum(a:number,a:string):void { ret }', 'utf-8');

    try {
      execSync(`node dist/cli/main.js validate "${file}"`);
      throw new Error('Expected validation command to fail');
    } catch (err: any) {
      expect(err.status).toBe(1);
      expect(err.stdout.toString()).toContain('valid: false');
    }
  });

  it('should generate TS file output', async () => {
    const file = path.join(tempDir, 'gen.tmc');
    const outFile = path.join(tempDir, 'gen.ts');
    await fs.writeFile(file, 'intf User { id: string }', 'utf-8');

    execSync(`node dist/cli/main.js generate "${file}" --out "${outFile}"`);
    const content = await fs.readFile(outFile, 'utf-8');

    expect(content).toContain('export interface User {');
  });

  it('should apply patch and generate patched TS output', async () => {
    const source = path.join(tempDir, 'source.tmc');
    const patch = path.join(tempDir, 'patch.tmc');
    const outFile = path.join(tempDir, 'patch_out.ts');

    await fs.writeFile(source, 'fn sum(a:number,b:number):number { ret a + b }', 'utf-8');
    await fs.writeFile(patch, '[fn sum] { ret a + b + 10 }', 'utf-8');

    execSync(`node dist/cli/main.js patch "${source}" "${patch}" --out "${outFile}"`);
    const content = await fs.readFile(outFile, 'utf-8');

    expect(content).toContain('return a + b + 10;');
  });

  it('should inspect TMC file and return JSON summary', async () => {
    const file = path.join(tempDir, 'inspect.tmc');
    await fs.writeFile(file, 'type UserId = string', 'utf-8');

    const output = execSync(`node dist/cli/main.js inspect "${file}"`).toString();
    const summary = JSON.parse(output);

    expect(summary.astNodeCount).toBe(1);
    expect(summary.irNodeCount).toBe(1);
    expect(summary.names).toContain('UserId');
    expect(summary.success).toBe(true);
  });

  it('should print clean error if file does not exist', () => {
    try {
      execSync('node dist/cli/main.js parse non_existent_file.tmc', { stdio: 'pipe' });
      throw new Error('Expected command to fail');
    } catch (err: any) {
      expect(err.status).toBe(1);
      expect(err.stderr.toString()).toContain('File not found');
    }
  });

  // --- Prompt 16.5A New Test Scenarios ---

  it('generate --dry-run output dosyasını yazmaz', async () => {
    const file = path.join(tempDir, 'gen_dry.tmc');
    const outFile = path.join(tempDir, 'gen_dry.ts');
    await fs.writeFile(file, 'type NewId = number', 'utf-8');

    try {
      await fs.unlink(outFile);
    } catch {}

    const output = execSync(`node dist/cli/main.js generate "${file}" --out "${outFile}" --dry-run`).toString();
    const result = JSON.parse(output);

    expect(result.ok).toBe(true);
    expect(result.dryRun).toBe(true);
    
    await expect(fs.access(outFile)).rejects.toThrow();
  });

  it('generate --dry-run changedFiles içinde hedef dosyayı döndürür', async () => {
    const file = path.join(tempDir, 'gen_dry_list.tmc');
    const outFile = path.join(tempDir, 'gen_dry_list.ts');
    await fs.writeFile(file, 'type NewId = number', 'utf-8');

    const output = execSync(`node dist/cli/main.js generate "${file}" --out "${outFile}" --dry-run`).toString();
    const result = JSON.parse(output);

    const expectedPath = path.resolve(outFile).replace(/\\/g, '/');
    expect(result.changedFiles).toContain(expectedPath);
  });

  it('Normal generate output dosyasını yazar', async () => {
    const file = path.join(tempDir, 'gen_norm.tmc');
    const outFile = path.join(tempDir, 'gen_norm.ts');
    await fs.writeFile(file, 'type NewId = number', 'utf-8');

    const output = execSync(`node dist/cli/main.js generate "${file}" --out "${outFile}"`).toString();
    const result = JSON.parse(output);

    expect(result.ok).toBe(true);
    expect(result.dryRun).toBe(false);
    expect(await fs.readFile(outFile, 'utf-8')).toContain('export type NewId = number;');
  });

  it('patch --dry-run output dosyasını yazmaz', async () => {
    const source = path.join(tempDir, 'source_dry.tmc');
    const patch = path.join(tempDir, 'patch_dry.tmc');
    const outFile = path.join(tempDir, 'patch_dry.ts');

    await fs.writeFile(source, 'fn sum(a:number,b:number):number { ret a + b }', 'utf-8');
    await fs.writeFile(patch, '[fn sum] { ret a + b + 20 }', 'utf-8');

    try {
      await fs.unlink(outFile);
    } catch {}

    const output = execSync(`node dist/cli/main.js patch "${source}" "${patch}" --out "${outFile}" --dry-run`).toString();
    const result = JSON.parse(output);

    expect(result.ok).toBe(true);
    expect(result.dryRun).toBe(true);
    await expect(fs.access(outFile)).rejects.toThrow();
  });

  it('patch --dry-run changedFiles içinde hedef dosyayı döndürür', async () => {
    const source = path.join(tempDir, 'source_dry_list.tmc');
    const patch = path.join(tempDir, 'patch_dry_list.tmc');
    const outFile = path.join(tempDir, 'patch_dry_list.ts');

    await fs.writeFile(source, 'fn sum(a:number,b:number):number { ret a + b }', 'utf-8');
    await fs.writeFile(patch, '[fn sum] { ret a + b + 20 }', 'utf-8');

    const output = execSync(`node dist/cli/main.js patch "${source}" "${patch}" --out "${outFile}" --dry-run`).toString();
    const result = JSON.parse(output);

    const expectedPath = path.resolve(outFile).replace(/\\/g, '/');
    expect(result.changedFiles).toContain(expectedPath);
  });

  it('Normal patch output dosyasını yazar', async () => {
    const source = path.join(tempDir, 'source_norm.tmc');
    const patch = path.join(tempDir, 'patch_norm.tmc');
    const outFile = path.join(tempDir, 'patch_norm.ts');

    await fs.writeFile(source, 'fn sum(a:number,b:number):number { ret a + b }', 'utf-8');
    await fs.writeFile(patch, '[fn sum] { ret a + b + 30 }', 'utf-8');

    const output = execSync(`node dist/cli/main.js patch "${source}" "${patch}" --out "${outFile}"`).toString();
    const result = JSON.parse(output);

    expect(result.ok).toBe(true);
    expect(await fs.readFile(outFile, 'utf-8')).toContain('return a + b + 30;');
  });

  it('Diagnostic error varsa output dosyası yazılmaz', async () => {
    const file = path.join(tempDir, 'gen_err.tmc');
    const outFile = path.join(tempDir, 'gen_err.ts');
    await fs.writeFile(file, 'fn test(a:number,a:string):void { ret }', 'utf-8');

    try {
      await fs.unlink(outFile);
    } catch {}

    try {
      execSync(`node dist/cli/main.js generate "${file}" --out "${outFile}"`);
      throw new Error('Expected command to fail');
    } catch (err: any) {
      expect(err.status).toBe(1);
      const result = JSON.parse(err.stdout.toString());
      expect(result.ok).toBe(false);
      expect(result.diagnostics.length).toBeGreaterThan(0);
      await expect(fs.access(outFile)).rejects.toThrow();
    }
  });

  it('Transaction failure durumunda CLI ok:false ve exit code 1 döndürür', async () => {
    const file = path.join(tempDir, 'gen_fail.tmc');
    const outDirAsFile = path.join(tempDir, 'fail_dir');

    await fs.writeFile(file, 'type Test = string', 'utf-8');
    await fs.mkdir(outDirAsFile, { recursive: true });

    try {
      execSync(`node dist/cli/main.js generate "${file}" --out "${outDirAsFile}"`);
      throw new Error('Expected command to fail due to transaction write error');
    } catch (err: any) {
      expect(err.status).toBe(1);
      const result = JSON.parse(err.stdout.toString());
      expect(result.ok).toBe(false);
      expect(result.diagnostics.length).toBeGreaterThan(0);
    }
  });

  // --- Prompt 16.5B New Test Scenarios ---

  it('index komutu temp repo’yu indexler ve registry dosyası oluşturur', async () => {
    const subRepo = path.join(tempDir, 'sub_repo');
    await fs.mkdir(subRepo, { recursive: true });
    
    const tsFile = path.join(subRepo, 'math.ts');
    await fs.writeFile(tsFile, 'export function sum(a: number): number { return a; }', 'utf-8');
    
    const regPath = path.join(subRepo, 'my_registry.json');
    try {
      await fs.unlink(regPath);
    } catch {}

    const output = execSync(`node dist/cli/main.js index "${subRepo}" --registry "${regPath}"`).toString();
    const result = JSON.parse(output);

    expect(result.ok).toBe(true);
    expect(result.fileCount).toBeGreaterThan(0);
    expect(result.symbolCount).toBeGreaterThan(0);

    await expect(fs.access(regPath)).resolves.toBeUndefined();
  });

  it('index --no-save registry dosyası oluşturmaz', async () => {
    const subRepo = path.join(tempDir, 'sub_repo_nosave');
    await fs.mkdir(subRepo, { recursive: true });
    
    const tsFile = path.join(subRepo, 'math.ts');
    await fs.writeFile(tsFile, 'export function sum(a: number): number { return a; }', 'utf-8');
    
    const regPath = path.join(subRepo, 'no_save_registry.json');
    try {
      await fs.unlink(regPath);
    } catch {}

    const output = execSync(`node dist/cli/main.js index "${subRepo}" --registry "${regPath}" --no-save`).toString();
    const result = JSON.parse(output);

    expect(result.ok).toBe(true);
    expect(result.saved).toBe(false);

    await expect(fs.access(regPath)).rejects.toThrow();
  });

  it('benchmark markdown stdout üretir', async () => {
    const benchJson = path.join(tempDir, 'bench.json');
    const casesData = {
      cases: [
        {
          filePath: 'src/math.ts',
          fullSourceInput: 'full source input text here',
          fullSourceOutput: 'full source output text here',
          tmcInput: 'tmc input text here',
          tmcOutput: 'tmc output text here',
        }
      ]
    };
    await fs.writeFile(benchJson, JSON.stringify(casesData), 'utf-8');

    const output = execSync(`node dist/cli/main.js benchmark "${benchJson}"`).toString();
    expect(output).toContain('# TMC Token Benchmark Report');
  });

  it('benchmark --format json geçerli JSON üretir', async () => {
    const benchJson = path.join(tempDir, 'bench_json.json');
    const casesData = {
      cases: [
        {
          filePath: 'src/math.ts',
          fullSourceInput: 'full source input text here',
          fullSourceOutput: 'full source output text here',
          tmcInput: 'tmc input text here',
          tmcOutput: 'tmc output text here',
        }
      ]
    };
    await fs.writeFile(benchJson, JSON.stringify(casesData), 'utf-8');

    const output = execSync(`node dist/cli/main.js benchmark "${benchJson}" --format json`).toString();
    const result = JSON.parse(output);
    expect(result.totalFullSourceTokens).toBeDefined();
    expect(result.files).toHaveLength(1);
  });

  it('benchmark --out report.md rapor dosyası yazar', async () => {
    const benchJson = path.join(tempDir, 'bench_out.json');
    const outReport = path.join(tempDir, 'report.md');
    const casesData = {
      cases: [
        {
          filePath: 'src/math.ts',
          fullSourceInput: 'full source input text here',
          fullSourceOutput: 'full source output text here',
          tmcInput: 'tmc input text here',
          tmcOutput: 'tmc output text here',
        }
      ]
    };
    await fs.writeFile(benchJson, JSON.stringify(casesData), 'utf-8');

    try {
      await fs.unlink(outReport);
    } catch {}

    const output = execSync(`node dist/cli/main.js benchmark "${benchJson}" --out "${outReport}"`).toString();
    const result = JSON.parse(output);

    expect(result.ok).toBe(true);
    expect(result.dryRun).toBe(false);
    expect(result.changedFiles).toContain(outReport.replace(/\\/g, '/'));

    const content = await fs.readFile(outReport, 'utf-8');
    expect(content).toContain('# TMC Token Benchmark Report');
  });

  it('benchmark --out report.md --dry-run rapor dosyası yazmaz ve changedFiles döndürür', async () => {
    const benchJson = path.join(tempDir, 'bench_out_dry.json');
    const outReport = path.join(tempDir, 'report_dry.md');
    const casesData = {
      cases: [
        {
          filePath: 'src/math.ts',
          fullSourceInput: 'full source input text here',
          fullSourceOutput: 'full source output text here',
          tmcInput: 'tmc input text here',
          tmcOutput: 'tmc output text here',
        }
      ]
    };
    await fs.writeFile(benchJson, JSON.stringify(casesData), 'utf-8');

    try {
      await fs.unlink(outReport);
    } catch {}

    const output = execSync(`node dist/cli/main.js benchmark "${benchJson}" --out "${outReport}" --dry-run`).toString();
    const result = JSON.parse(output);

    expect(result.ok).toBe(true);
    expect(result.dryRun).toBe(true);
    expect(result.changedFiles).toContain(outReport.replace(/\\/g, '/'));
    await expect(fs.access(outReport)).rejects.toThrow();
  });

  it('benchmark invalid JSON için temiz hata üretir', async () => {
    const benchJson = path.join(tempDir, 'bench_invalid.json');
    await fs.writeFile(benchJson, 'invalid json content', 'utf-8');

    try {
      execSync(`node dist/cli/main.js benchmark "${benchJson}"`, { stdio: 'pipe' });
      throw new Error('Expected command to fail');
    } catch (err: any) {
      expect(err.status).toBe(1);
      expect(err.stderr.toString()).toContain('INVALID_JSON');
    }
  });

  it('macro crud-resource output TypeScript dosyası üretir', async () => {
    const macroFile = path.join(tempDir, 'crud.tmc');
    const outFile = path.join(tempDir, 'crud.ts');
    await fs.writeFile(macroFile, 'macro crud-resource User { fields: id:string name:string }', 'utf-8');

    try {
      await fs.unlink(outFile);
    } catch {}

    const output = execSync(`node dist/cli/main.js macro "${macroFile}" --out "${outFile}"`).toString();
    const result = JSON.parse(output);

    expect(result.ok).toBe(true);
    const content = await fs.readFile(outFile, 'utf-8');
    expect(content).toContain('export interface User {');
    expect(content).toContain('export function createUser(');
  });

  it('macro --dry-run output dosyası yazmaz ve changedFiles döndürür', async () => {
    const macroFile = path.join(tempDir, 'crud_dry.tmc');
    const outFile = path.join(tempDir, 'crud_dry.ts');
    await fs.writeFile(macroFile, 'macro crud-resource User { fields: id:string }', 'utf-8');

    try {
      await fs.unlink(outFile);
    } catch {}

    const output = execSync(`node dist/cli/main.js macro "${macroFile}" --out "${outFile}" --dry-run`).toString();
    const result = JSON.parse(output);

    expect(result.ok).toBe(true);
    expect(result.dryRun).toBe(true);
    expect(result.changedFiles).toContain(outFile.replace(/\\/g, '/'));
    await expect(fs.access(outFile)).rejects.toThrow();
  });

  it('macro unknown macro için diagnostic üretir', async () => {
    const macroFile = path.join(tempDir, 'unknown_macro.tmc');
    const outFile = path.join(tempDir, 'unknown_macro.ts');
    await fs.writeFile(macroFile, 'macro unknown-macro-name User { fields: id:string }', 'utf-8');

    try {
      execSync(`node dist/cli/main.js macro "${macroFile}" --out "${outFile}"`, { stdio: 'pipe' });
      throw new Error('Expected command to fail');
    } catch (err: any) {
      expect(err.status).toBe(1);
      const result = JSON.parse(err.stdout.toString());
      expect(result.ok).toBe(false);
      expect(result.diagnostics.some((d: any) => d.code === 'UNKNOWN_MACRO')).toBe(true);
    }
  });

  it('tmc index --help, tmc benchmark --help, tmc macro --help komutları çalışır', () => {
    const helpIndex = execSync('node dist/cli/main.js index --help').toString();
    expect(helpIndex).toContain('Index typescript repository');

    const helpBenchmark = execSync('node dist/cli/main.js benchmark --help').toString();
    expect(helpBenchmark).toContain('Run token usage analyzer');

    const helpMacro = execSync('node dist/cli/main.js macro --help').toString();
    expect(helpMacro).toContain('Process a macro TMC file');
  });

  // --- Prompt 16.7 New Test Scenarios ---

  it('generate --out output.md hata üretir ve dosya yazmaz', async () => {
    const file = path.join(tempDir, 'gen_invalid_ext.tmc');
    const outFile = path.join(tempDir, 'output.md');
    await fs.writeFile(file, 'type Test = string', 'utf-8');

    try {
      await fs.unlink(outFile);
    } catch {}

    try {
      execSync(`node dist/cli/main.js generate "${file}" --out "${outFile}"`, { stdio: 'pipe' });
      throw new Error('Expected command to fail due to file extension planner');
    } catch (err: any) {
      expect(err.status).toBe(1);
      const result = JSON.parse(err.stdout.toString());
      expect(result.ok).toBe(false);
      expect(result.diagnostics.some((d: any) => d.code === 'INVALID_WRITE_TARGET')).toBe(true);
      await expect(fs.access(outFile)).rejects.toThrow();
    }
  });

  it('patch --out output.json hata üretir ve dosya yazmaz', async () => {
    const source = path.join(tempDir, 'source_invalid_ext.tmc');
    const patch = path.join(tempDir, 'patch_invalid_ext.tmc');
    const outFile = path.join(tempDir, 'output.json');

    await fs.writeFile(source, 'fn sum(a:number,b:number):number { ret a + b }', 'utf-8');
    await fs.writeFile(patch, '[fn sum] { ret a + b + 20 }', 'utf-8');

    try {
      await fs.unlink(outFile);
    } catch {}

    try {
      execSync(`node dist/cli/main.js patch "${source}" "${patch}" --out "${outFile}"`, { stdio: 'pipe' });
      throw new Error('Expected command to fail due to file extension planner');
    } catch (err: any) {
      expect(err.status).toBe(1);
      const result = JSON.parse(err.stdout.toString());
      expect(result.ok).toBe(false);
      expect(result.diagnostics.some((d: any) => d.code === 'INVALID_WRITE_TARGET')).toBe(true);
      await expect(fs.access(outFile)).rejects.toThrow();
    }
  });

  it('macro --out output.md hata üretir ve dosya yazmaz', async () => {
    const macroFile = path.join(tempDir, 'crud_invalid_ext.tmc');
    const outFile = path.join(tempDir, 'output.md');
    await fs.writeFile(macroFile, 'macro crud-resource User { fields: id:string name:string }', 'utf-8');

    try {
      await fs.unlink(outFile);
    } catch {}

    try {
      execSync(`node dist/cli/main.js macro "${macroFile}" --out "${outFile}"`, { stdio: 'pipe' });
      throw new Error('Expected command to fail due to file extension planner');
    } catch (err: any) {
      expect(err.status).toBe(1);
      const result = JSON.parse(err.stdout.toString());
      expect(result.ok).toBe(false);
      expect(result.diagnostics.some((d: any) => d.code === 'INVALID_WRITE_TARGET')).toBe(true);
      await expect(fs.access(outFile)).rejects.toThrow();
    }
  });

  it('benchmark --format json --out report.md hata üretir', async () => {
    const benchJson = path.join(tempDir, 'bench_format_err.json');
    const outReport = path.join(tempDir, 'report.md');
    const casesData = {
      cases: [
        {
          filePath: 'src/math.ts',
          fullSourceInput: 'full source input text here',
          fullSourceOutput: 'full source output text here',
          tmcInput: 'tmc input text here',
          tmcOutput: 'tmc output text here',
        }
      ]
    };
    await fs.writeFile(benchJson, JSON.stringify(casesData), 'utf-8');

    try {
      await fs.unlink(outReport);
    } catch {}

    try {
      execSync(`node dist/cli/main.js benchmark "${benchJson}" --format json --out "${outReport}"`, { stdio: 'pipe' });
      throw new Error('Expected command to fail due to format/extension mismatch');
    } catch (err: any) {
      expect(err.status).toBe(1);
      const result = JSON.parse(err.stdout.toString());
      expect(result.ok).toBe(false);
      expect(result.diagnostics.some((d: any) => d.code === 'BENCHMARK_FORMAT_MISMATCH')).toBe(true);
      await expect(fs.access(outReport)).rejects.toThrow();
    }
  });

  it('index --registry aliases.md hata üretir', async () => {
    const subRepo = path.join(tempDir, 'sub_repo_invalid_ext');
    await fs.mkdir(subRepo, { recursive: true });
    
    const tsFile = path.join(subRepo, 'math.ts');
    await fs.writeFile(tsFile, 'export function sum(a: number): number { return a; }', 'utf-8');
    
    const regPath = path.join(subRepo, 'aliases.md');
    try {
      await fs.unlink(regPath);
    } catch {}

    try {
      execSync(`node dist/cli/main.js index "${subRepo}" --registry "${regPath}"`, { stdio: 'pipe' });
      throw new Error('Expected command to fail due to registry extension');
    } catch (err: any) {
      expect(err.status).toBe(1);
      const result = JSON.parse(err.stdout.toString());
      expect(result.ok).toBe(false);
      expect(result.diagnostics.some((d: any) => d.code === 'INVALID_WRITE_TARGET')).toBe(true);
      await expect(fs.access(regPath)).rejects.toThrow();
    }
  });

  // --- Prompt 16.8 New Test Scenarios ---

  it('convert komutu .ts dosyasını .tmc output’a çevirir', async () => {
    const tsFile = path.join(tempDir, 'sum_to_tmc.ts');
    const tmcFile = path.join(tempDir, 'sum_to_tmc.tmc');
    await fs.writeFile(tsFile, 'export type ID = string;', 'utf-8');

    try {
      await fs.unlink(tmcFile);
    } catch {}

    const output = execSync(`node dist/cli/main.js convert "${tsFile}" --out "${tmcFile}"`).toString();
    const result = JSON.parse(output);

    expect(result.ok).toBe(true);
    expect(result.dryRun).toBe(false);
    expect(result.declarationCount).toBe(1);

    const content = await fs.readFile(tmcFile, 'utf-8');
    expect(content).toContain('type ID = string');
  });

  it('convert komutu --out yoksa TMC stdout üretir', async () => {
    const tsFile = path.join(tempDir, 'sum_stdout.ts');
    await fs.writeFile(tsFile, 'export type ID = string;', 'utf-8');

    const output = execSync(`node dist/cli/main.js convert "${tsFile}"`).toString();
    expect(output).toContain('type ID = string');
  });

  it('convert --dry-run --out converted.tmc dosya yazmaz ve changedFiles döndürür', async () => {
    const tsFile = path.join(tempDir, 'sum_dry.ts');
    const tmcFile = path.join(tempDir, 'sum_dry.tmc');
    await fs.writeFile(tsFile, 'export type ID = string;', 'utf-8');

    try {
      await fs.unlink(tmcFile);
    } catch {}

    const output = execSync(`node dist/cli/main.js convert "${tsFile}" --out "${tmcFile}" --dry-run`).toString();
    const result = JSON.parse(output);

    expect(result.ok).toBe(true);
    expect(result.dryRun).toBe(true);
    expect(result.changedFiles).toContain(tmcFile.replace(/\\/g, '/'));
    await expect(fs.access(tmcFile)).rejects.toThrow();
  });

  it('convert invalid output extension için hata üretir', async () => {
    const tsFile = path.join(tempDir, 'sum_invalid_ext.ts');
    const tmcFile = path.join(tempDir, 'sum_invalid_ext.ts'); // writing back to .ts as target should fail target validation
    await fs.writeFile(tsFile, 'export type ID = string;', 'utf-8');

    try {
      execSync(`node dist/cli/main.js convert "${tsFile}" --out "${tmcFile}"`, { stdio: 'pipe' });
      throw new Error('Expected command to fail due to file extension');
    } catch (err: any) {
      expect(err.status).toBe(1);
      const result = JSON.parse(err.stdout.toString());
      expect(result.ok).toBe(false);
      expect(result.diagnostics.some((d: any) => d.code === 'INVALID_WRITE_TARGET')).toBe(true);
    }
  });

  it('convert unsupported TS source için diagnostic üretir', async () => {
    const tsFile = path.join(tempDir, 'sum_unsupported.ts');
    // Enum is unsupported
    await fs.writeFile(tsFile, 'export enum Status { Active, Inactive }', 'utf-8');

    try {
      execSync(`node dist/cli/main.js convert "${tsFile}"`, { stdio: 'pipe' });
      throw new Error('Expected command to fail due to unsupported declarations');
    } catch (err: any) {
      expect(err.status).toBe(1);
      const result = JSON.parse(err.stdout.toString());
      expect(result.ok).toBe(false);
      expect(result.diagnostics.some((d: any) => d.code === 'NO_SUPPORTED_DECLARATIONS')).toBe(true);
    }
  });

  it('tmc convert --help çalışır', () => {
    const helpOutput = execSync('node dist/cli/main.js convert --help').toString();
    expect(helpOutput).toContain('Convert existing TypeScript/TSX code');
  });

  // --- Prompt 16.9A New Test Scenarios ---

  it('tmc llm "hello" --provider mock başarılı content üretir', () => {
    const output = execSync('node dist/cli/main.js llm "hello" --provider mock').toString();
    expect(output).toContain('Mock response content for model cheap-fast and task generate');
  });

  it('tmc llm "hello" --provider mock --json geçerli JSON üretir', () => {
    const output = execSync('node dist/cli/main.js llm "hello" --provider mock --json').toString();
    const result = JSON.parse(output);
    expect(result.ok).toBe(true);
    expect(result.content).toContain('Mock response content');
  });

  it('tmc llm "hello" --provider invalid hata üretir', () => {
    try {
      execSync('node dist/cli/main.js llm "hello" --provider invalid --json', { stdio: 'pipe' });
      throw new Error('Expected command to fail');
    } catch (err: any) {
      expect(err.status).toBe(1);
      const result = JSON.parse(err.stdout.toString());
      expect(result.ok).toBe(false);
      expect(result.diagnostics.some((d: any) => d.code === 'INVALID_PROVIDER')).toBe(true);
    }
  });

  it('tmc llm "hello" --provider openrouter API key yoksa temiz hata üretir', () => {
    // Make sure OPENROUTER_API_KEY is not defined in the spawned process env
    try {
      execSync('node dist/cli/main.js llm "hello" --provider openrouter', {
        env: { ...process.env, OPENROUTER_API_KEY: '' },
        stdio: 'pipe',
      });
      throw new Error('Expected command to fail');
    } catch (err: any) {
      expect(err.status).toBe(1);
      expect(err.stderr.toString()).toContain('MISSING_OPENROUTER_API_KEY');
    }
  });

  it('tmc llm --help çalışır', () => {
    const helpOutput = execSync('node dist/cli/main.js llm --help').toString();
    expect(helpOutput).toContain('Run prompt completion via mock or OpenRouter adapter');
  });

  // ── Prompt 16.10 — Agent Index CLI Integration ───────────────────────────

  it('tmc index --agent produces fileCount, symbolCount, nodeCount', async () => {
    const agentDir = path.join(tempDir, 'agent_index_test');
    await fs.mkdir(agentDir, { recursive: true });
    await fs.writeFile(
      path.join(agentDir, 'math.ts'),
      'export function sum(a: number, b: number): number { return a + b; }\nexport interface ICalc { add(a:number,b:number):number; }',
      'utf-8'
    );

    const output = execSync(`node dist/cli/main.js index "${agentDir}" --agent --no-save`).toString();
    const result = JSON.parse(output);
    expect(result.ok).toBe(true);
    expect(result.fileCount).toBeGreaterThanOrEqual(1);
    expect(result.symbolCount).toBeGreaterThanOrEqual(1);
    expect(result.nodeCount).toBeGreaterThanOrEqual(0);
  });

  it('tmc index --agent saves .tmc files', async () => {
    const agentDir = path.join(tempDir, 'agent_index_save_test');
    await fs.mkdir(agentDir, { recursive: true });
    await fs.writeFile(
      path.join(agentDir, 'svc.ts'),
      'export function greet(name: string): string { return "Hello, " + name; }',
      'utf-8'
    );

    execSync(`node dist/cli/main.js index "${agentDir}" --agent`);

    const tmcDir = path.join(agentDir, '.tmc');
    const aliasesExists = await fs.access(path.join(tmcDir, 'aliases.json')).then(() => true).catch(() => false);
    const nodesExists = await fs.access(path.join(tmcDir, 'nodes.json')).then(() => true).catch(() => false);
    const repoJsonExists = await fs.access(path.join(tmcDir, 'repo-index.json')).then(() => true).catch(() => false);
    const repoTmcExists = await fs.access(path.join(tmcDir, 'repo-index.tmc')).then(() => true).catch(() => false);

    expect(aliasesExists).toBe(true);
    expect(nodesExists).toBe(true);
    expect(repoJsonExists).toBe(true);
    expect(repoTmcExists).toBe(true);
  });

  it('tmc inspect --aliases reads .tmc/aliases.json and shows FILES/SYMBOLS', async () => {
    const agentDir = path.join(tempDir, 'inspect_aliases_test');
    await fs.mkdir(agentDir, { recursive: true });
    await fs.writeFile(
      path.join(agentDir, 'api.ts'),
      'export function getUser(id: string): string { return id; }',
      'utf-8'
    );
    execSync(`node dist/cli/main.js index "${agentDir}" --agent`);

    const output = execSync(
      `node dist/cli/main.js inspect --aliases --tmc-dir "${path.join(agentDir, '.tmc')}"`
    ).toString();
    expect(output).toContain('FILES:');
    expect(output).toContain('SYMBOLS:');
    expect(output).toContain('A1.F1');
  });

  it('tmc inspect --nodes reads .tmc/nodes.json and shows NODES', async () => {
    const agentDir = path.join(tempDir, 'inspect_nodes_test');
    await fs.mkdir(agentDir, { recursive: true });
    await fs.writeFile(
      path.join(agentDir, 'calc.ts'),
      'export function add(a: number, b: number): number { return a + b; }',
      'utf-8'
    );
    execSync(`node dist/cli/main.js index "${agentDir}" --agent`);

    const output = execSync(
      `node dist/cli/main.js inspect --nodes --tmc-dir "${path.join(agentDir, '.tmc')}"`
    ).toString();
    expect(output).toContain('NODES:');
  });

  it('tmc inspect --repo-index shows repo-index.tmc content', async () => {
    const agentDir = path.join(tempDir, 'inspect_repo_index_test');
    await fs.mkdir(agentDir, { recursive: true });
    await fs.writeFile(
      path.join(agentDir, 'worker.ts'),
      'export function doWork(): void { return; }',
      'utf-8'
    );
    execSync(`node dist/cli/main.js index "${agentDir}" --agent`);

    const output = execSync(
      `node dist/cli/main.js inspect --repo-index --tmc-dir "${path.join(agentDir, '.tmc')}"`
    ).toString();
    expect(output).toContain('TMC_REPO_INDEX');
    expect(output).toContain('MODE:REPO_PATCH');
    expect(output).toContain('FILES:');
  });

  it('tmc inspect --aliases exits 1 when .tmc/aliases.json not found', () => {
    try {
      execSync('node dist/cli/main.js inspect --aliases --tmc-dir /nonexistent/path', { stdio: 'pipe' });
      throw new Error('Expected failure');
    } catch (err: any) {
      expect(err.status).toBe(1);
    }
  });
});

// ── Prompt 16.11 — Opcode Patch CLI Integration ───────────────────────────

describe('Opcode Patch CLI Integration', () => {
  let opcodeDir: string;
  let tmcDir: string;

  beforeAll(async () => {
    opcodeDir = path.join(tempDir, 'opcode_cli_test');
    tmcDir = path.join(opcodeDir, '.tmc');
    await fs.mkdir(opcodeDir, { recursive: true });

    await fs.writeFile(
      path.join(opcodeDir, 'service.ts'),
      'export function sum(a: number, b: number): number { return a + b; }',
      'utf-8'
    );

    // Build agent index
    execSync(`node dist/cli/main.js index "${opcodeDir}" --agent`);
  });

  it('tmc patch --opcode-inline dry-run returns plans', () => {
    const out = execSync(
      `node dist/cli/main.js patch --opcode-inline "[A1.F1.R1 expr=42]" --tmc-dir "${tmcDir}" --dry-run`
    ).toString();
    const result = JSON.parse(out);
    expect(result.ok).toBe(true);
    expect(result.dryRun).toBe(true);
    expect(result.applied).toBe(0);
    expect(result.plans).toHaveLength(1);
  });

  it('tmc patch --opcode-inline applies return update', async () => {
    // Fresh fixture for this test
    const fDir = path.join(tempDir, 'opcode_apply_test');
    const fTmcDir = path.join(fDir, '.tmc');
    await fs.mkdir(fDir, { recursive: true });
    await fs.writeFile(
      path.join(fDir, 'service.ts'),
      'export function sum(a: number, b: number): number { return a + b; }',
      'utf-8'
    );
    execSync(`node dist/cli/main.js index "${fDir}" --agent`);

    const out = execSync(
      `node dist/cli/main.js patch --opcode-inline "[A1.F1.R1 expr=99]" --tmc-dir "${fTmcDir}"`
    ).toString();
    const result = JSON.parse(out);
    expect(result.ok).toBe(true);
    expect(result.applied).toBe(1);

    const modified = await fs.readFile(path.join(fDir, 'service.ts'), 'utf-8');
    expect(modified).toContain('return 99');
  });

  it('tmc patch --opcode-inline --explain shows explain text', () => {
    const out = execSync(
      `node dist/cli/main.js patch --opcode-inline "[A1.F1.R1 expr=result]" --tmc-dir "${tmcDir}" --explain`
    ).toString();
    expect(out).toContain('TMC_OPCODE_PATCH_EXPLAIN v1');
    expect(out).toContain('MODIFY A1.F1.R1');
  });

  it('tmc patch --opcode-inline exits 1 for unknown alias', () => {
    try {
      execSync(
        `node dist/cli/main.js patch --opcode-inline "[A.F99.R1 expr=x]" --tmc-dir "${tmcDir}"`,
        { stdio: 'pipe' }
      );
      throw new Error('Expected failure');
    } catch (err: any) {
      expect(err.status).toBe(1);
    }
  });

  it('tmc patch --opcode applies patch from file', async () => {
    const fDir = path.join(tempDir, 'opcode_file_test');
    const fTmcDir = path.join(fDir, '.tmc');
    await fs.mkdir(fDir, { recursive: true });
    await fs.writeFile(
      path.join(fDir, 'service.ts'),
      'export function greet(name: string): string { return name; }',
      'utf-8'
    );
    execSync(`node dist/cli/main.js index "${fDir}" --agent`);

    const patchFile = path.join(fDir, 'patch.tmc');
    await fs.writeFile(patchFile, '[A1.F1.R1 expr="Hello, " + name]', 'utf-8');

    const out = execSync(
      `node dist/cli/main.js patch --opcode "${patchFile}" --tmc-dir "${fTmcDir}"`
    ).toString();
    const result = JSON.parse(out);
    expect(result.ok).toBe(true);
    expect(result.applied).toBe(1);
  });

  it('tmc patch --opcode --dry-run does not modify files', async () => {
    const fDir = path.join(tempDir, 'opcode_dryrun_cli');
    const fTmcDir = path.join(fDir, '.tmc');
    const original = 'export function fn(): number { return 1; }';
    await fs.mkdir(fDir, { recursive: true });
    await fs.writeFile(path.join(fDir, 'service.ts'), original, 'utf-8');
    execSync(`node dist/cli/main.js index "${fDir}" --agent`);

    execSync(
      `node dist/cli/main.js patch --opcode-inline "[A1.F1.R1 expr=999]" --tmc-dir "${fTmcDir}" --dry-run`
    );

    const after = await fs.readFile(path.join(fDir, 'service.ts'), 'utf-8');
    expect(after).toBe(original);
  });
});

// ── Prompt 16.12 — Agent Context & Instruction CLI Integration ────────────

describe('Agent Context & Instruction CLI Integration', () => {
  let cliProjDir: string;
  let tmcDir: string;

  beforeAll(async () => {
    cliProjDir = path.join(tempDir, 'agent_context_cli_test');
    tmcDir = path.join(cliProjDir, '.tmc');
    await fs.mkdir(cliProjDir, { recursive: true });

    await fs.writeFile(
      path.join(cliProjDir, 'service.ts'),
      'export function getUserById(id: string): string { const user = "bob"; return user; }',
      'utf-8'
    );

    // Build agent index
    execSync(`node dist/cli/main.js index "${cliProjDir}" --agent`);
  });

  it('tmc context builds patch mode text context packet', () => {
    const out = execSync(
      `node dist/cli/main.js context --mode patch --task "getUserById" --tmc-dir "${tmcDir}"`
    ).toString();

    expect(out).toContain('TMC_AGENT_CONTEXT v1');
    expect(out).toContain('CONTEXT_MODE:patch');
    expect(out).toContain('getUserById');
  });

  it('tmc context builds patch mode json context packet', () => {
    const out = execSync(
      `node dist/cli/main.js context --mode patch --task "getUserById" --format json --tmc-dir "${tmcDir}"`
    ).toString();

    const parsed = JSON.parse(out);
    expect(parsed.version).toBe(1);
    expect(parsed.mode).toBe('REPO_PATCH');
    expect(parsed.contextMode).toBe('patch');
  });

  it('tmc context exits 1 when index is missing', () => {
    try {
      execSync('node dist/cli/main.js context --mode patch --tmc-dir /nonexistent/path', { stdio: 'pipe' });
      throw new Error('Expected failure');
    } catch (err: any) {
      expect(err.status).toBe(1);
      expect(err.stderr.toString()).toContain('MISSING_AGENT_INDEX');
    }
  });

  it('tmc agent init initializes agent templates', async () => {
    const initDir = path.join(tempDir, 'agent_init_cli_test');
    await fs.mkdir(initDir, { recursive: true });

    const cliBin = path.resolve('dist/cli/main.js');
    execSync(`node "${cliBin}" agent init`, { cwd: initDir });

    const agentsMdExists = await fs.access(path.join(initDir, 'AGENTS.md')).then(() => true).catch(() => false);
    const protocolMdExists = await fs.access(path.join(initDir, '.tmc', 'agent-protocol.md')).then(() => true).catch(() => false);

    expect(agentsMdExists).toBe(true);
    expect(protocolMdExists).toBe(true);
  });

  it('tmc agent instructions generates target specific templates', async () => {
    const instDir = path.join(tempDir, 'agent_instructions_cli_test');
    await fs.mkdir(instDir, { recursive: true });

    const cliBin = path.resolve('dist/cli/main.js');
    execSync(`node "${cliBin}" agent instructions --target claude`, { cwd: instDir });

    const content = await fs.readFile(path.join(instDir, 'AGENTS.md'), 'utf-8');
    expect(content).toContain('Claude Agent Instructions');
  });
});

// ── Prompt 16.13 — Auto Repair CLI Integration ────────────────────────────

describe('Auto Repair CLI Integration', () => {
  let repProjDir: string;
  let tmcDir: string;

  beforeAll(async () => {
    repProjDir = path.join(tempDir, 'agent_repair_cli_test');
    tmcDir = path.join(repProjDir, '.tmc');
    await fs.mkdir(repProjDir, { recursive: true });

    await fs.writeFile(
      path.join(repProjDir, 'service.ts'),
      'export function getUserById(id: string): string { const user = "bob"; return user; }',
      'utf-8'
    );

    // Build agent index
    execSync(`node dist/cli/main.js index "${repProjDir}" --agent`);
  });

  it('tmc repair-context extracts context from log file', async () => {
    const logFile = path.join(repProjDir, 'test-output.txt');
    await fs.writeFile(
      logFile,
      'FAIL src/services/userService.test.ts > getUserById > throws when user missing\nAssertionError: expected null to be instance of NotFoundError',
      'utf-8'
    );

    const out = execSync(
      `node dist/cli/main.js repair-context --from-log "${logFile}" --tmc-dir "${tmcDir}"`
    ).toString();

    expect(out).toContain('TMC_REPAIR_CONTEXT v1');
    expect(out).toContain('FAIL:');
    expect(out).toContain('target=A1.F1');
  });

  it('tmc repair returns success for passing test command', () => {
    const out = execSync(
      `node dist/cli/main.js repair --test "node -e process.exit(0)" --provider mock --tmc-dir "${tmcDir}"`
    ).toString();

    expect(out).toContain('TMC_REPAIR v1');
    expect(out).toContain('status: success');
    expect(out).toContain('attempts: 0');
  });

  it('tmc repair rejects an unknown provider but accepts a registered one', () => {
    // `tmc repair` used to refuse every provider except mock and a shell stub, so
    // claude-code and openrouter were unreachable from it. It now goes through the
    // shared provider registry: an unknown name is still refused, a real one is not.
    try {
      execSync(
        `node dist/cli/main.js repair --test "node -e process.exit(0)" --provider definitely-not-a-provider --tmc-dir "${tmcDir}"`,
        { stdio: 'pipe' }
      );
      throw new Error('Expected failure');
    } catch (err: any) {
      expect(err.status).toBe(1);
      expect(err.stderr.toString()).toContain('PROVIDER_UNAVAILABLE');
    }

    // The test command passes, so the loop finishes before touching the provider.
    const accepted = execSync(
      `node dist/cli/main.js repair --test "node -e process.exit(0)" --provider claude-code --tmc-dir "${tmcDir}"`
    ).toString();
    expect(accepted).toContain('status: success');
  });
});

describe('Agent CLI Integration', () => {
  let agentProjDir: string;
  let tmcDir: string;
  let cliBin: string;

  beforeAll(async () => {
    agentProjDir = path.join(tempDir, 'agent_cli_run_test');
    tmcDir = path.join(agentProjDir, '.tmc');
    cliBin = path.resolve('dist/cli/main.js');
    await fs.mkdir(agentProjDir, { recursive: true });

    await fs.writeFile(
      path.join(agentProjDir, 'service.ts'),
      'export function getUserById(id: string): string { const user = "bob"; return user; }',
      'utf-8'
    );

    // Build agent index
    execSync(`node "${cliBin}" index "${agentProjDir}" --agent`);
  });

  it('tmc agent doctor shows status of project setup', () => {
    const out = execSync(
      `node "${cliBin}" agent doctor --tmc-dir "${tmcDir}"`,
      { cwd: agentProjDir }
    ).toString();

    expect(out).toContain('TMC_AGENT_DOCTOR v1');
    expect(out).toContain('repo-index: ok');
    expect(out).toContain('aliases: ok');
    expect(out).toContain('nodes: ok');
  });

  it('tmc agent doctor outputs json', () => {
    const out = execSync(
      `node "${cliBin}" agent doctor --format json --tmc-dir "${tmcDir}"`,
      { cwd: agentProjDir }
    ).toString();

    const parsed = JSON.parse(out);
    expect(parsed.version).toBe(1);
    expect(parsed.index.repoIndex).toBe('ok');
  });

  it('tmc agent run dry-runs a task', () => {
    const out = execSync(
      `node "${cliBin}" agent run --provider mock --task "test task" --tmc-dir "${tmcDir}"`,
      { cwd: agentProjDir }
    ).toString();

    expect(out).toContain('TMC_AGENT_RUN v1');
    expect(out).toContain('provider: mock');
    expect(out).toContain('status: dry_run_ok');
  });

  it('tmc agent run executes apply with mock', async () => {
    const out = execSync(
      `node "${cliBin}" agent run --provider mock --task "test task" --apply --yes --tmc-dir "${tmcDir}"`,
      { cwd: agentProjDir }
    ).toString();

    expect(out).toContain('TMC_AGENT_RUN v1');
    expect(out).toContain('status: success');
  });

  it('tmc agent run outputs json report', () => {
    const out = execSync(
      `node "${cliBin}" agent run --provider mock --task "test task" --format json --tmc-dir "${tmcDir}"`,
      { cwd: agentProjDir }
    ).toString();

    const parsed = JSON.parse(out);
    expect(parsed.version).toBe(1);
    expect(parsed.provider).toBe('mock');
    expect(parsed.status).toBe('dry_run_ok');
  });
});



