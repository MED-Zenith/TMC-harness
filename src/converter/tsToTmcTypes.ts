import type { Diagnostic } from '../core/diagnostics.js';

export interface TsToTmcConvertOptions {
  filePath?: string | undefined;
  sourceText: string;
}

export interface TsToTmcConvertedDeclaration {
  kind: "function" | "interface" | "type" | "class";
  name: string;
  tmc: string;
}

export interface TsToTmcConvertResult {
  filePath?: string | undefined;
  declarations: TsToTmcConvertedDeclaration[];
  tmc: string;
  diagnostics: Diagnostic[];
}

export interface RepoToTmcOptions {
  rootDir: string;
}

export interface RepoToTmcFileResult {
  filePath: string;
  tmc: string;
  declarationCount: number;
  diagnostics: Diagnostic[];
}

export interface RepoToTmcResult {
  rootDir: string;
  files: RepoToTmcFileResult[];
  tmc: string;
  diagnostics: Diagnostic[];
}
