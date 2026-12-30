import { readFileSync } from 'fs';

export abstract class TmcError extends Error {
  public readonly code: string;

  constructor(message: string, code: string, options?: { cause?: Error }) {
    super(message);
    this.name = this.constructor.name;
    this.code = code;
    if (options?.cause) {
      this.cause = options.cause;
    }
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class FileNotFoundError extends TmcError {
  constructor(public readonly filePath: string) {
    super(`File not found: ${filePath}`, 'FILE_NOT_FOUND');
    this.name = 'FileNotFoundError';
  }
}

export function formatError(error: unknown): string {
  if (error instanceof TmcError) {
    return `${error.name}: ${error.message}`;
  }
  if (error instanceof Error) {
    return `${error.name}: ${error.message}`;
  }
  return String(error);
}

export function readFileSafe(filePath: string): string {
  try {
    return readFileSync(filePath, 'utf-8');
  } catch {
    throw new FileNotFoundError(filePath);
  }
}