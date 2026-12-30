import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { promises as fs } from 'fs';
import * as path from 'path';
import {
  convertSourceToTmc,
  convertPythonSourceToTmc,
  convertGoSourceToTmc,
  convertPolyglotRepoToTmc,
} from '../converter/index.js';
import { parse } from '../parser/index.js';
import { validate } from '../validator/index.js';

const tempDir = path.resolve('temp_polyglot_converter_tests');

describe('Universal Polyglot TMC Converter', () => {
  beforeAll(async () => {
    await fs.mkdir(tempDir, { recursive: true });
  });

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  // 1. PYTHON CONVERTER TESTS
  describe('Python to TMC Conversion', () => {
    it('converts simple Python function to TMC fn', () => {
      const py = `
def add(a: int, b: int) -> int:
    return a + b
`;
      const res = convertPythonSourceToTmc({ sourceText: py });
      expect(res.declarations).toHaveLength(1);
      expect(res.declarations[0]!.kind).toBe('function');
      expect(res.declarations[0]!.name).toBe('add');
      expect(res.declarations[0]!.tmc).toContain('fn add(a: number, b: number): number {');
      expect(res.declarations[0]!.tmc).toContain('ret a + b;');

      const ast = parse(res.tmc);
      expect(ast.diagnostics.filter(d => d.severity === 'error')).toHaveLength(0);
    });

    it('converts Python async function to TMC afn', () => {
      const py = `
async def fetch_user(user_id: str) -> str:
    return "user_" + user_id
`;
      const res = convertPythonSourceToTmc({ sourceText: py });
      expect(res.declarations).toHaveLength(1);
      expect(res.declarations[0]!.name).toBe('fetch_user');
      expect(res.declarations[0]!.tmc).toContain('afn fetch_user(user_id: string): string {');

      const ast = parse(res.tmc);
      expect(ast.diagnostics.filter(d => d.severity === 'error')).toHaveLength(0);
    });

    it('converts Python class with methods to TMC class', () => {
      const py = `
class Calculator:
    def add(self, a: int, b: int) -> int:
        return a + b

    @staticmethod
    def version() -> str:
        return "1.0.0"
`;
      const res = convertPythonSourceToTmc({ sourceText: py });
      expect(res.declarations).toHaveLength(1);
      expect(res.declarations[0]!.kind).toBe('class');
      expect(res.declarations[0]!.name).toBe('Calculator');
      expect(res.declarations[0]!.tmc).toContain('class Calculator {');
      expect(res.declarations[0]!.tmc).toContain('pub add(a: number, b: number): number {');
      expect(res.declarations[0]!.tmc).toContain('pub stat version(): string {');

      const ast = parse(res.tmc);
      expect(ast.diagnostics.filter(d => d.severity === 'error')).toHaveLength(0);
    });
  });

  // 2. GO CONVERTER TESTS
  describe('Go to TMC Conversion', () => {
    it('converts Go function to TMC fn', () => {
      const go = `
package math

func Multiply(a int, b int) int {
    return a * b
}
`;
      const res = convertGoSourceToTmc({ sourceText: go });
      expect(res.declarations).toHaveLength(1);
      expect(res.declarations[0]!.name).toBe('Multiply');
      expect(res.declarations[0]!.tmc).toContain('fn Multiply(a: number, b: number): number {');
      expect(res.declarations[0]!.tmc).toContain('ret a * b;');

      const ast = parse(res.tmc);
      expect(ast.diagnostics.filter(d => d.severity === 'error')).toHaveLength(0);
    });

    it('converts Go struct to TMC intf', () => {
      const go = `
type UserProfile struct {
    ID int
    Username string
    IsActive bool
}
`;
      const res = convertGoSourceToTmc({ sourceText: go });
      expect(res.declarations).toHaveLength(1);
      expect(res.declarations[0]!.kind).toBe('interface');
      expect(res.declarations[0]!.name).toBe('UserProfile');
      expect(res.declarations[0]!.tmc).toContain('intf UserProfile {');
      expect(res.declarations[0]!.tmc).toContain('ID: number;');
      expect(res.declarations[0]!.tmc).toContain('Username: string;');
      expect(res.declarations[0]!.tmc).toContain('IsActive: boolean;');

      const ast = parse(res.tmc);
      expect(ast.diagnostics.filter(d => d.severity === 'error')).toHaveLength(0);
    });
  });

  // 3. TYPESCRIPT CLASS EXTENSION
  describe('TypeScript Class to TMC Conversion', () => {
    it('converts TypeScript class to TMC class', () => {
      const ts = `
export class AccountService {
  private balance: number = 0;

  public getBalance(): number {
    return this.balance;
  }

  public deposit(amount: number): void {
    this.balance += amount;
  }
}
`;
      const res = convertSourceToTmc({ sourceText: ts, filePath: 'service.ts' });
      expect(res.declarations).toHaveLength(1);
      expect(res.declarations[0]!.kind).toBe('class');
      expect(res.declarations[0]!.name).toBe('AccountService');
      expect(res.declarations[0]!.tmc).toContain('class AccountService {');
      expect(res.declarations[0]!.tmc).toContain('priv balance: number = 0;');
      expect(res.declarations[0]!.tmc).toContain('pub getBalance(): number {');

      const ast = parse(res.tmc);
      expect(ast.diagnostics.filter(d => d.severity === 'error')).toHaveLength(0);
    });
  });

  // 4. MIXED MULTI-LANGUAGE REPO TEST
  describe('Mixed Polyglot Repository Conversion', () => {
    it('converts repository with TS, Python, and Go files into unified TMC DSL', async () => {
      const repoDir = path.join(tempDir, 'mixed_repo');
      await fs.mkdir(repoDir, { recursive: true });

      // TS file
      await fs.writeFile(
        path.join(repoDir, 'calc.ts'),
        'export function calc(a: number, b: number): number { return a + b; }'
      );

      // Python file
      await fs.writeFile(
        path.join(repoDir, 'helper.py'),
        'def helper(x: int) -> int:\n    return x * 2\n'
      );

      // Go file
      await fs.writeFile(
        path.join(repoDir, 'service.go'),
        'package main\nfunc Run(code string) bool {\n    return true\n}\n'
      );

      const repoRes = await convertPolyglotRepoToTmc({ rootDir: repoDir });

      expect(repoRes.files).toHaveLength(3);
      expect(repoRes.tmc).toContain('fn calc(a:number,b:number):number');
      expect(repoRes.tmc).toContain('fn helper(x: number): number');
      expect(repoRes.tmc).toContain('fn Run(code: string): boolean');

      const ast = parse(repoRes.tmc);
      expect(ast.diagnostics.filter(d => d.severity === 'error')).toHaveLength(0);
      expect(ast.nodes.length).toBeGreaterThanOrEqual(3);
    });
  });

  describe('Go builtins do not leak into the DSL', () => {
    it('unwraps Go numeric conversions so another target language can compile the result', () => {
      // Go requires an explicit conversion for mixed-type arithmetic, but TMC
      // carries types in declarations, not casts. Passing `float64(...)` through
      // produced TypeScript that failed with "Cannot find name 'float64'".
      const go = `
package main

type OrderItem struct {
    ProductID string
    Price float64
    Quantity int
}

func CalculateSubtotal(item OrderItem) float64 {
    return item.Price * float64(item.Quantity)
}
`;
      const res = convertGoSourceToTmc({ sourceText: go });

      expect(res.tmc).toContain('ret item.Price * item.Quantity;');
      expect(res.tmc).not.toContain('float64(');
      expect(res.tmc).not.toContain('int(');

      const ast = parse(res.tmc);
      expect(ast.diagnostics.filter(d => d.severity === 'error')).toHaveLength(0);
    });

    it('unwraps a nested conversion completely', () => {
      const res = convertGoSourceToTmc({
        sourceText: 'package main\nfunc f(x float64) int {\n    return int(float64(x))\n}\n',
      });
      expect(res.tmc).toContain('ret x;');
    });
  });

  describe('UTF-8 byte order marks', () => {
    it('sees the first declaration of a source that starts with a BOM', () => {
      // Windows editors (Notepad, PowerShell's Set-Content, many IDEs) write UTF-8
      // with a BOM. It glued itself to the first line, so the line-oriented parser
      // never saw the first declaration: a single-function source converted to
      // nothing at all, reported as NO_SUPPORTED_DECLARATIONS.
      const res = convertPythonSourceToTmc({
        sourceText: '\uFEFFdef compute(x: float) -> float:\n    return x * 1.2\n',
      });

      expect(res.diagnostics.filter(d => d.severity === 'error')).toHaveLength(0);
      expect(res.tmc).toContain('fn compute(x: number): number {');
    });

    it('keeps every declaration of a BOM-prefixed source, not only the later ones', () => {
      const res = convertPythonSourceToTmc({
        sourceText:
          '\uFEFFdef first(x: float) -> float:\n    return x\n\ndef second(y: float) -> float:\n    return y\n',
      });

      expect(res.tmc).toContain('fn first(');
      expect(res.tmc).toContain('fn second(');
    });

    it('strips a BOM from Go and TypeScript sources too', () => {
      const go = convertSourceToTmc({
        sourceText: '\uFEFFpackage main\nfunc Run(code string) bool {\n    return true\n}\n',
        filePath: 'service.go',
      });
      expect(go.tmc).toContain('fn Run(code: string): boolean');

      const ts = convertSourceToTmc({
        sourceText: '\uFEFFexport function ready(): boolean { return true; }',
        filePath: 'ready.ts',
      });
      expect(ts.tmc).toContain('ready(');
    });
  });
});
