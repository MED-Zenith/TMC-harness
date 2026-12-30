import { describe, it, expect } from 'vitest';
import { detectFileKind, detectLanguageKind, normalizePathForPlanner, validateWriteTarget } from '../planner/index.js';

describe('TMC File & Extension Planner', () => {
  it('.patch.tmc dosyası tmc-patch olarak algılanır', () => {
    expect(detectFileKind('src/change.patch.tmc')).toBe('tmc-patch');
    expect(detectLanguageKind('src/change.patch.tmc')).toBe('tmc');
  });

  it('Normal .tmc dosyası tmc-source olarak algılanır', () => {
    expect(detectFileKind('src/main.tmc')).toBe('tmc-source');
    expect(detectLanguageKind('src/main.tmc')).toBe('tmc');
  });

  it('.ts dosyası typescript olarak algılanır', () => {
    expect(detectFileKind('src/main.ts')).toBe('typescript');
    expect(detectLanguageKind('src/main.ts')).toBe('typescript');
  });

  it('.tsx dosyası tsx olarak algılanır', () => {
    expect(detectFileKind('src/component.tsx')).toBe('tsx');
    expect(detectLanguageKind('src/component.tsx')).toBe('tsx');
  });

  it('.md, .json, .txt doğru algılanır', () => {
    expect(detectFileKind('docs/readme.md')).toBe('markdown');
    expect(detectFileKind('registry.json')).toBe('json');
    expect(detectFileKind('output.txt')).toBe('text');
  });

  it('Bilinmeyen uzantı unknown döner', () => {
    expect(detectFileKind('file.pdf')).toBe('unknown');
    expect(detectLanguageKind('file.pdf')).toBe('unknown');
  });

  it('Windows path separator normalize edilir', () => {
    expect(normalizePathForPlanner('src\\features\\user.ts')).toBe('src/features/user.ts');
  });

  it('generated-typescript role .ts kabul eder', () => {
    const res = validateWriteTarget({ path: 'out.ts', role: 'generated-typescript' });
    expect(res.ok).toBe(true);
  });

  it('generated-typescript role .tsx kabul eder', () => {
    const res = validateWriteTarget({ path: 'out.tsx', role: 'generated-typescript' });
    expect(res.ok).toBe(true);
  });

  it('generated-typescript role .md reddeder', () => {
    const res = validateWriteTarget({ path: 'out.md', role: 'generated-typescript' });
    expect(res.ok).toBe(false);
    expect(res.diagnostics.some(d => d.code === 'INVALID_WRITE_TARGET')).toBe(true);
  });

  it('macro-output role .ts kabul eder', () => {
    const res = validateWriteTarget({ path: 'macro.ts', role: 'macro-output' });
    expect(res.ok).toBe(true);
  });

  it('Yazma hedefinde path traversal (..) engellenir', () => {
    const res = validateWriteTarget({ path: '../outside/file.ts', role: 'generated-typescript' });
    expect(res.ok).toBe(false);
    expect(res.diagnostics.some(d => d.code === 'PATH_TRAVERSAL_DETECTED')).toBe(true);
  });

  it('İzin verilmeyen uzantılar (örn .exe) kesinlikle reddedilir', () => {
    const res = validateWriteTarget({ path: 'malicious.exe', role: 'generated-typescript', allowUnknown: false });
    expect(res.ok).toBe(false);
    expect(res.diagnostics.some(d => d.code === 'UNKNOWN_FILE_KIND')).toBe(true);
  });

  it('benchmark-report role .md, .json, .txt kabul eder', () => {
    expect(validateWriteTarget({ path: 'report.md', role: 'benchmark-report' }).ok).toBe(true);
    expect(validateWriteTarget({ path: 'report.json', role: 'benchmark-report' }).ok).toBe(true);
    expect(validateWriteTarget({ path: 'report.txt', role: 'benchmark-report' }).ok).toBe(true);
  });

  it('alias-registry role sadece .json kabul eder', () => {
    expect(validateWriteTarget({ path: 'registry.json', role: 'alias-registry' }).ok).toBe(true);
    expect(validateWriteTarget({ path: 'registry.md', role: 'alias-registry' }).ok).toBe(false);
  });

  it('Boş path diagnostic üretir', () => {
    const res = validateWriteTarget({ path: '', role: 'generic' });
    expect(res.ok).toBe(false);
    expect(res.diagnostics.some(d => d.code === 'EMPTY_WRITE_PATH')).toBe(true);
  });

  it('Unknown file kind default olarak error üretir', () => {
    const res = validateWriteTarget({ path: 'file.xyz', role: 'generic' });
    expect(res.ok).toBe(false);
    expect(res.diagnostics.some(d => d.code === 'UNKNOWN_FILE_KIND')).toBe(true);
  });

  it('Unknown file kind allowUnknown: true ise warning ile kabul edilir', () => {
    const res = validateWriteTarget({ path: 'file.xyz', role: 'generic', allowUnknown: true });
    expect(res.ok).toBe(true);
    expect(res.diagnostics.some(d => d.code === 'UNKNOWN_FILE_KIND' && d.severity === 'warning')).toBe(true);
  });

  it('Aynı input aynı deterministic result üretir', () => {
    const req = { path: 'a\\b.ts', role: 'generated-typescript' as const };
    const r1 = validateWriteTarget(req);
    const r2 = validateWriteTarget(req);
    expect(r1.ok).toBe(r2.ok);
    expect(r1.normalizedPath).toBe(r2.normalizedPath);
    expect(r1.diagnostics).toEqual(r2.diagnostics);
  });
});
