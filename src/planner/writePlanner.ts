import type { Diagnostic } from '../core/diagnostics.js';
import type { FileKind, LanguageKind, WriteTargetRole } from './fileKinds.js';
import { ROLE_ALLOWED_KINDS } from './fileKinds.js';
import { detectFileKind, detectLanguageKind, normalizePathForPlanner } from './languageDetector.js';

export interface WritePlanRequest {
  path: string;
  role: WriteTargetRole;
  content?: string;
  allowUnknown?: boolean;
}

export interface WritePlanResult {
  ok: boolean;
  path: string;
  normalizedPath: string;
  role: WriteTargetRole;
  fileKind: FileKind;
  languageKind: LanguageKind;
  diagnostics: Diagnostic[];
}

export function validateWriteTarget(request: WritePlanRequest): WritePlanResult {
  const diagnostics: Diagnostic[] = [];
  const normalizedPath = normalizePathForPlanner(request.path);
  const fileKind = detectFileKind(request.path);
  const languageKind = detectLanguageKind(request.path);

  if (!request.path || request.path.trim().length === 0) {
    diagnostics.push({
      code: 'EMPTY_WRITE_PATH',
      message: 'Write target path cannot be empty',
      severity: 'error',
    });
    return {
      ok: false,
      path: request.path,
      normalizedPath: '',
      role: request.role,
      fileKind: 'unknown',
      languageKind: 'unknown',
      diagnostics,
    };
  }

  if (request.path.includes('..')) {
    diagnostics.push({
      code: 'PATH_TRAVERSAL_DETECTED',
      message: `Path traversal is not allowed: ${request.path}`,
      severity: 'error',
    });
    return {
      ok: false,
      path: request.path,
      normalizedPath,
      role: request.role,
      fileKind,
      languageKind,
      diagnostics,
    };
  }

  if (fileKind === 'unknown') {
    if (request.allowUnknown) {
      diagnostics.push({
        code: 'UNKNOWN_FILE_KIND',
        message: `Unknown file extension for write target: ${request.path}`,
        severity: 'warning',
      });
    } else {
      diagnostics.push({
        code: 'UNKNOWN_FILE_KIND',
        message: `Unknown file extension for write target: ${request.path}`,
        severity: 'error',
      });
      return {
        ok: false,
        path: request.path,
        normalizedPath,
        role: request.role,
        fileKind,
        languageKind,
        diagnostics,
      };
    }
  }

  const allowedKinds = ROLE_ALLOWED_KINDS[request.role];
  if (allowedKinds && !allowedKinds.includes(fileKind)) {
    diagnostics.push({
      code: 'INVALID_WRITE_TARGET',
      message: `Invalid write target file kind '${fileKind}' for role '${request.role}'. Expected: ${allowedKinds.join(', ')}`,
      severity: 'error',
    });
    return {
      ok: false,
      path: request.path,
      normalizedPath,
      role: request.role,
      fileKind,
      languageKind,
      diagnostics,
    };
  }

  return {
    ok: true,
    path: request.path,
    normalizedPath,
    role: request.role,
    fileKind,
    languageKind,
    diagnostics,
  };
}

export function assertWriteTarget(request: WritePlanRequest): WritePlanResult {
  const result = validateWriteTarget(request);
  if (!result.ok) {
    throw new Error(result.diagnostics[0]!.message);
  }
  return result;
}
