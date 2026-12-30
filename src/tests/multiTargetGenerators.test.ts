import { describe, it, expect } from 'vitest';
import { parse } from '../parser/parser.js';
import { buildIr } from '../ir/irBuilder.js';
import { generate } from '../generator/tsGenerator.js';
import { generatePython } from '../generator/pythonGenerator.js';
import { generateGo, renderGoBodyItems } from '../generator/goGenerator.js';

describe('Multi-Target TMC Generators (TMC Shorthand -> Normal Code)', () => {
  const tmcSource = `
intf UserConfig {
  id: string;
  retries: number;
  active: boolean;
}

class SessionManager {
  sessions: any[] = [];

  pub addSession(sessionId: string): void {
    c:s = sessionId;
    this.sessions.push(s);
  }

  pub isValid(sessionId: string): boolean {
    if sessionId == "" {
      ret false;
    }
    ret true;
  }
}

fn createDefaultConfig(): UserConfig {
  ret {
    id: "default",
    retries: 3,
    active: true
  };
}
`;

  it('compiles TMC Shorthand to Standard TypeScript', async () => {
    const ast = parse(tmcSource);
    expect(ast.diagnostics.filter(d => d.severity === 'error')).toHaveLength(0);
    const ir = buildIr(ast);
    const tsCode = await generate(ir);

    expect(tsCode).toContain('export interface UserConfig');
    expect(tsCode).toContain('export class SessionManager');
    expect(tsCode).toContain('public addSession(sessionId: string)');
    expect(tsCode).toContain('const s = sessionId;');
    expect(tsCode).toContain('return false;');
    expect(tsCode).toContain('export function createDefaultConfig()');
  });

  it('compiles TMC Shorthand to Standard Python', () => {
    const ast = parse(tmcSource);
    const ir = buildIr(ast);
    const pyCode = generatePython(ir);

    expect(pyCode).toContain('class UserConfig(TypedDict):');
    expect(pyCode).toContain('class SessionManager:');
    expect(pyCode).toContain('def addSession(self, sessionId):');
    expect(pyCode).toContain('s = sessionId');
    expect(pyCode).toContain('self.sessions.append(s)');
    expect(pyCode).toContain('if sessionId == "":');
    expect(pyCode).toContain('return False');
    expect(pyCode).toContain('return True');
  });

  it('compiles TMC Shorthand to Standard Go', () => {
    const ast = parse(tmcSource);
    const ir = buildIr(ast);
    const goCode = generateGo(ir);

    expect(goCode).toContain('package main');
    expect(goCode).toContain('type UserConfig struct');
    expect(goCode).toContain('type SessionManager struct');
    expect(goCode).toContain('func (self *SessionManager) addSession(sessionId string)');
    expect(goCode).toContain('func (self *SessionManager) isValid(sessionId string) bool');
    expect(goCode).toContain('func createDefaultConfig() UserConfig');
  });

  it('emits multi-line Go blocks instead of one-line C-style blocks', () => {
    // Go's automatic semicolon insertion never fires before a `}`, so the legacy
    // body text `if (n > 0) { return "pos" }` was not valid Go.
    const goCode = generateGo(buildIr(parse(
      'fn classify(n: number): string {\n  if (n > 0) { ret "pos" }\n  ret "neg"\n}'
    )));

    expect(goCode).toContain('if (n > 0) {');
    expect(goCode).toContain('\t\treturn "pos"');
    expect(goCode).not.toContain('{ return "pos" }');
  });

  it('uses := for the first assignment and = for a later one', () => {
    // Go rejects `sum := a + b` twice, and rejects a bare `total = 0` for a new name.
    const body = renderGoBodyItems(
      [
        { kind: 'variable', name: 'total', value: '0' },
        { kind: 'variable', name: 'total', value: 'total + 1' },
        { kind: 'return', expression: 'total' },
      ],
      1,
      [],
    );

    expect(body).toContain('total := 0');
    expect(body).toContain('total = total + 1');
    // A parameter is already declared, so assigning to it must not redeclare it.
    expect(renderGoBodyItems(
      [{ kind: 'variable', name: 'n', value: 'n + 1' }],
      1,
      ['n'],
    )).toContain('n = n + 1');
  });
});
