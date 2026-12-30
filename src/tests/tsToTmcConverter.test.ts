import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { promises as fs } from 'fs';
import * as path from 'path';
import { convertTsSourceToTmc, convertRepoToTmc } from '../converter/index.js';
import { parse } from '../parser/index.js';
import { validate } from '../validator/index.js';

const tempDir = path.resolve('temp_converter_tests');

describe('TMC TypeScript to TMC Converter', () => {
  beforeAll(async () => {
    await fs.mkdir(tempDir, { recursive: true });
  });

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('Basit exported function TMC fn çıktısına çevrilir', () => {
    const src = 'export function add(a: number, b: number): number { return a + b; }';
    const res = convertTsSourceToTmc({ sourceText: src });

    expect(res.declarations).toHaveLength(1);
    expect(res.declarations[0]!.kind).toBe('function');
    expect(res.declarations[0]!.name).toBe('add');
    expect(res.declarations[0]!.tmc).toBe('fn add(a:number,b:number):number { ret a + b }');
  });

  it('Function parametreleri ve return type korunur', () => {
    const src = 'export function greet(name: string): string { return "Hello " + name; }';
    const res = convertTsSourceToTmc({ sourceText: src });
    expect(res.declarations[0]!.tmc).toBe('fn greet(name:string):string { ret "Hello " + name }');
  });

  it('Function body tek return expression ise ret olarak çevrilir', () => {
    const src = 'export function sub(a: number, b: number): number { return a - b; }';
    const res = convertTsSourceToTmc({ sourceText: src });
    expect(res.declarations[0]!.tmc).toContain('{ ret a - b }');
  });

  it('Basit interface TMC intf çıktısına çevrilir', () => {
    const src = 'export interface Point { x: number; y: number; }';
    const res = convertTsSourceToTmc({ sourceText: src });

    expect(res.declarations).toHaveLength(1);
    expect(res.declarations[0]!.kind).toBe('interface');
    expect(res.declarations[0]!.name).toBe('Point');
    expect(res.declarations[0]!.tmc).toBe('intf Point { x: number y: number }');
  });

  it('Basit type alias TMC type çıktısına çevrilir', () => {
    const src = 'export type ID = string;';
    const res = convertTsSourceToTmc({ sourceText: src });

    expect(res.declarations).toHaveLength(1);
    expect(res.declarations[0]!.kind).toBe('type');
    expect(res.declarations[0]!.name).toBe('ID');
    expect(res.declarations[0]!.tmc).toBe('type ID = string');
  });

  it('Bir source içinde function/interface/type sırası korunur', () => {
    const src = `
      export type ID = string;
      export interface User { id: string; }
      export function sum(a: number): number { return a; }
    `;
    const res = convertTsSourceToTmc({ sourceText: src });
    expect(res.declarations).toHaveLength(3);
    expect(res.declarations[0]!.kind).toBe('type');
    expect(res.declarations[1]!.kind).toBe('interface');
    expect(res.declarations[2]!.kind).toBe('function');
  });

  it('Üretilen TMC mevcut parser’dan geçer', () => {
    const src = 'export function sum(a: number): number { return a; }';
    const res = convertTsSourceToTmc({ sourceText: src });
    const ast = parse(res.tmc);
    expect(ast.diagnostics).toHaveLength(0);
    expect(ast.nodes).toHaveLength(1);
  });

  it('Üretilen TMC validator’dan geçer', () => {
    const src = 'export function sum(a: number): number { return a; }';
    const res = convertTsSourceToTmc({ sourceText: src });
    const ast = parse(res.tmc);
    const val = validate(ast);
    expect(val.valid).toBe(true);
  });

  it('Complex function body desteklenir', () => {
    const src = `
      export function complex(a: number): number {
        const x = 5;
        return a + x;
      }
    `;
    const res = convertTsSourceToTmc({ sourceText: src });
    expect(res.declarations).toHaveLength(1);
    expect(res.declarations[0]!.tmc).toContain('ret a + x;');
  });

  it('Missing parameter type diagnostic üretir', () => {
    const src = 'export function test(a): void { return; }';
    const res = convertTsSourceToTmc({ sourceText: src });
    expect(res.declarations).toHaveLength(0);
    expect(res.diagnostics.some((d: any) => d.code === 'MISSING_PARAMETER_TYPE')).toBe(true);
  });

  it('Interface method signature diagnostic üretir', () => {
    const src = `
      export interface API {
        getData(id: string): string;
      }
    `;
    const res = convertTsSourceToTmc({ sourceText: src });
    expect(res.declarations).toHaveLength(0);
    expect(res.diagnostics.some((d: any) => d.code === 'UNSUPPORTED_INTERFACE_MEMBER')).toBe(true);
  });

  it('Generic function desteklenir', () => {
    const src = 'export function identity<T>(a: T): T { return a; }';
    const res = convertTsSourceToTmc({ sourceText: src });
    expect(res.declarations).toHaveLength(1);
    expect(res.declarations[0]!.tmc).toContain('fn identity(a:T):T');
  });

  it('Enum declaration unsupported diagnostic üretir', () => {
    const src = 'export enum Color { Red, Green, Blue }';
    const res = convertTsSourceToTmc({ sourceText: src });
    expect(res.declarations).toHaveLength(0);
    expect(res.diagnostics.some((d: any) => d.code === 'UNSUPPORTED_TS_SYNTAX')).toBe(true);
  });

  it('Class declaration TMC class çıktısına çevrilir', () => {
    const src = 'export class User { id: string = ""; pub getId(): string { return this.id; } }';
    const res = convertTsSourceToTmc({ sourceText: src });
    expect(res.declarations).toHaveLength(1);
    expect(res.declarations[0]!.kind).toBe('class');
    expect(res.declarations[0]!.name).toBe('User');
    expect(res.declarations[0]!.tmc).toContain('class User');
    expect(res.declarations[0]!.tmc).toContain('pub getId(): string {');
  });

  it('Empty source diagnostic üretir', () => {
    const res = convertTsSourceToTmc({ sourceText: '   ' });
    expect(res.diagnostics.some((d: any) => d.code === 'EMPTY_TS_SOURCE')).toBe(true);
  });

  it('Repo converter .ts ve .tsx dosyalarını dönüştürür', async () => {
    const subRepo = path.join(tempDir, 'sub_repo');
    await fs.mkdir(subRepo, { recursive: true });

    await fs.writeFile(path.join(subRepo, 'a.ts'), 'export type ID = string;', 'utf-8');
    await fs.writeFile(path.join(subRepo, 'b.tsx'), 'export interface User { id: string; }', 'utf-8');

    const result = await convertRepoToTmc({ rootDir: subRepo });
    expect(result.files).toHaveLength(2);
    expect(result.tmc).toContain('type ID = string');
    expect(result.tmc).toContain('intf User { id: string }');
  });

  it('Repo converter node_modules, dist, .d.ts dosyalarını ignore eder', async () => {
    const subRepo = path.join(tempDir, 'sub_repo_ignore');
    await fs.mkdir(subRepo, { recursive: true });

    await fs.writeFile(path.join(subRepo, 'a.ts'), 'export type ID = string;', 'utf-8');
    
    const nodeModules = path.join(subRepo, 'node_modules');
    await fs.mkdir(nodeModules, { recursive: true });
    await fs.writeFile(path.join(nodeModules, 'b.ts'), 'export type ID2 = string;', 'utf-8');

    await fs.writeFile(path.join(subRepo, 'a.d.ts'), 'export declare type ID3 = string;', 'utf-8');

    const result = await convertRepoToTmc({ rootDir: subRepo });
    expect(result.files).toHaveLength(1);
    expect(result.files[0]!.filePath).toBe('a.ts');
  });

  it('Repo converter output deterministik olur', async () => {
    const subRepo = path.join(tempDir, 'sub_repo_determ');
    await fs.mkdir(subRepo, { recursive: true });

    await fs.writeFile(path.join(subRepo, 'z.ts'), 'export type Z = string;', 'utf-8');
    await fs.writeFile(path.join(subRepo, 'a.ts'), 'export type A = string;', 'utf-8');

    const r1 = await convertRepoToTmc({ rootDir: subRepo });
    const r2 = await convertRepoToTmc({ rootDir: subRepo });
    expect(r1.tmc).toBe(r2.tmc);
    expect(r1.files[0]!.filePath).toBe('a.ts');
    expect(r1.files[1]!.filePath).toBe('z.ts');
  });
});
