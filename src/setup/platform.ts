import * as os from 'os';

export function isWindows(): boolean {
  return os.platform() === 'win32';
}

export function getShellCommand(): { command: string; args: string[] } {
  if (isWindows()) {
    return {
      command: 'powershell',
      args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', '.\\scripts\\tmc-fcc-claude.ps1']
    };
  } else {
    return {
      command: 'bash',
      args: ['./scripts/tmc-fcc-claude.sh']
    };
  }
}

export function getGenericShellCommand(): { command: string; args: string[] } {
  if (isWindows()) {
    return {
      command: 'powershell',
      args: ['-NoProfile', '-Command', '$input']
    };
  } else {
    return {
      command: 'bash',
      args: ['-c', 'cat']
    };
  }
}
