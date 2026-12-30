/**
 * TMC Version Information
 * Single source of truth for version across the project.
 */

export const VERSION = '0.1.0';
export const PROTOCOL_VERSION = 1;
export const CLI_NAME = 'tmc';
export const PROJECT_NAME = 'Token Minimized Coder';
export const TAGLINE = 'LLM writes intent, not code. The compiler writes the code.';

export function getVersionInfo(): string {
  return `${CLI_NAME} v${VERSION} - ${PROJECT_NAME}`;
}

export function getFullVersionInfo(): string {
  return `${getVersionInfo()}\n${TAGLINE}\nProtocol: v${PROTOCOL_VERSION}`;
}