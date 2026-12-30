import { Project, SyntaxKind } from 'ts-morph';
import type { Diagnostic } from '../core/diagnostics.js';
import type { TsToTmcConvertOptions, TsToTmcConvertResult, TsToTmcConvertedDeclaration } from './tsToTmcTypes.js';
import { stripBom } from '../utils/bom.js';

export function convertTsSourceToTmc(options: TsToTmcConvertOptions): TsToTmcConvertResult {
  const diagnostics: Diagnostic[] = [];
  const declarations: TsToTmcConvertedDeclaration[] = [];

  if (!options.sourceText || options.sourceText.trim().length === 0) {
    diagnostics.push({
      code: 'EMPTY_TS_SOURCE',
      message: 'TypeScript source text is empty',
      severity: 'error',
    });
    return { filePath: options.filePath || undefined, declarations, tmc: '', diagnostics };
  }

  try {
    const project = new Project({
      useInMemoryFileSystem: true,
      compilerOptions: { allowJs: true },
    });
    const sourceFile = project.createSourceFile(options.filePath || 'temp.ts', stripBom(options.sourceText));

    const statements = sourceFile.getStatements();

    for (const stmt of statements) {
      const kind = stmt.getKind();

      if (kind === SyntaxKind.FunctionDeclaration) {
        const f = stmt.asKindOrThrow(SyntaxKind.FunctionDeclaration);
        const name = f.getName();
        if (!name) {
          diagnostics.push({
            code: 'UNSUPPORTED_TS_SYNTAX',
            message: 'Unnamed function declarations are not supported',
            severity: 'error',
          });
          continue;
        }

        if (f.isAsync()) {
          // Will prepend async
        }

        let paramsOk = true;
        const paramList: string[] = [];
        for (const p of f.getParameters()) {
          let pName = p.getText(); // can be destructured
          if (pName.includes(':')) pName = pName.split(':')[0]!.trim();
          const pTypeNode = p.getTypeNode();
          if (!pTypeNode) {
            diagnostics.push({
              code: 'MISSING_PARAMETER_TYPE',
              message: `Parameter '${pName}' in function '${name}' is missing a type annotation`,
              severity: 'error',
            });
            paramsOk = false;
            break;
          }
          const pType = pTypeNode.getText().replace(/\s+/g, '');
          paramList.push(`${pName}:${pType}`);
        }

        if (!paramsOk) continue;

        let exprText = '';
        const bodyStatements = f.getStatements();
        if (bodyStatements.length === 1 && bodyStatements[0]!.getKind() === SyntaxKind.ReturnStatement) {
          const expr = bodyStatements[0]!.asKindOrThrow(SyntaxKind.ReturnStatement).getExpression();
          exprText = expr ? `ret ${expr.getText()}` : '';
        } else {
          // Complex logic allowed!
          exprText = f.getBody()?.getText().slice(1, -1).trim() || '';
          // replace return with ret
          exprText = exprText.replace(/\breturn\b/g, 'ret');
        }

        const retTypeNode = f.getReturnTypeNode();
        const returnType = retTypeNode ? retTypeNode.getText().replace(/\s+/g, '') : 'unknown';

        const asyncStr = f.isAsync() ? 'async ' : '';
        const genStr = f.isGenerator() ? '*' : '';
        const tmc = `${asyncStr}fn${genStr} ${name}(${paramList.join(',')}):${returnType} { ${exprText} }`;

        declarations.push({
          kind: 'function',
          name,
          tmc,
        });

      } else if (kind === SyntaxKind.InterfaceDeclaration) {
        const i = stmt.asKindOrThrow(SyntaxKind.InterfaceDeclaration);
        const name = i.getName();

        if (i.getTypeParameters().length > 0 || i.getExtends().length > 0) {
          diagnostics.push({
            code: 'UNSUPPORTED_TS_SYNTAX',
            message: `Interface '${name}' uses unsupported syntax (generic parameters or extends)`,
            severity: 'error',
          });
          continue;
        }

        if (i.getMethods().length > 0) {
          diagnostics.push({
            code: 'UNSUPPORTED_INTERFACE_MEMBER',
            message: `Interface '${name}' has method signatures which are not supported`,
            severity: 'error',
          });
          continue;
        }

        let propsOk = true;
        const propList: string[] = [];
        for (const prop of i.getProperties()) {
          const propName = prop.getName();
          const nameNode = prop.getNameNode();
          const isComputed = nameNode.getKind() === SyntaxKind.ComputedPropertyName;
          if (prop.hasQuestionToken() || isComputed) {
            diagnostics.push({
              code: 'UNSUPPORTED_INTERFACE_MEMBER',
              message: `Interface '${name}' has optional or computed property '${propName}' which is not supported`,
              severity: 'error',
            });
            propsOk = false;
            break;
          }

          const propTypeNode = prop.getTypeNode();
          if (!propTypeNode) {
            diagnostics.push({
              code: 'UNSUPPORTED_INTERFACE_MEMBER',
              message: `Interface '${name}' property '${propName}' is missing a type annotation`,
              severity: 'error',
            });
            propsOk = false;
            break;
          }

          propList.push(`${propName}: ${propTypeNode.getText()}`);
        }

        if (!propsOk) continue;

        const tmc = `intf ${name} { ${propList.join(' ')} }`;
        declarations.push({
          kind: 'interface',
          name,
          tmc,
        });

      } else if (kind === SyntaxKind.TypeAliasDeclaration) {
        const t = stmt.asKindOrThrow(SyntaxKind.TypeAliasDeclaration);
        const name = t.getName();

        if (t.getTypeParameters().length > 0) {
          diagnostics.push({
            code: 'UNSUPPORTED_TS_SYNTAX',
            message: `Type alias '${name}' cannot have generic type parameters`,
            severity: 'error',
          });
          continue;
        }

        const typeNode = t.getTypeNode();
        if (!typeNode) {
          diagnostics.push({
            code: 'UNSUPPORTED_TYPE_NODE',
            message: `Type alias '${name}' is missing a target type`,
            severity: 'error',
          });
          continue;
        }

        const tmc = `type ${name} = ${typeNode.getText()}`;
        declarations.push({
          kind: 'type',
          name,
          tmc,
        });
      } else if (kind === SyntaxKind.ClassDeclaration) {
        const cls = stmt.asKindOrThrow(SyntaxKind.ClassDeclaration);
        const name = cls.getName();
        if (!name) {
          diagnostics.push({
            code: 'UNSUPPORTED_TS_SYNTAX',
            message: 'Unnamed class declarations are not supported',
            severity: 'error',
          });
          continue;
        }

        const extClause = cls.getExtends();
        const extStr = extClause ? ` extends ${extClause.getText()}` : '';

        const memberLines: string[] = [];

        // Properties
        for (const prop of cls.getProperties()) {
          const pName = prop.getName();
          const pType = prop.getTypeNode()?.getText() || 'any';
          const init = prop.getInitializer()?.getText();
          const isStatic = prop.isStatic() ? 'stat ' : '';
          const vis = prop.hasModifier(SyntaxKind.PrivateKeyword) ? 'priv ' : (prop.hasModifier(SyntaxKind.ProtectedKeyword) ? 'prot ' : '');
          const initStr = init ? ` = ${init}` : '';
          memberLines.push(`  ${vis}${isStatic}${pName}: ${pType}${initStr};`);
        }

        // Methods
        for (const method of cls.getMethods()) {
          const mName = method.getName();
          const mRet = method.getReturnTypeNode()?.getText() || 'void';
          const isStatic = method.isStatic() ? 'stat ' : '';
          const vis = method.hasModifier(SyntaxKind.PrivateKeyword) ? 'priv ' : (method.hasModifier(SyntaxKind.ProtectedKeyword) ? 'pub ' : 'pub ');
          const isAsync = method.isAsync() ? 'async ' : '';

          const paramList: string[] = [];
          for (const p of method.getParameters()) {
            const pName = p.getName();
            const pType = p.getTypeNode()?.getText() || 'any';
            paramList.push(`${pName}:${pType}`);
          }

          let mBody = method.getBody()?.getText().slice(1, -1).trim() || '';
          mBody = mBody.replace(/\breturn\b/g, 'ret');

          memberLines.push(`  ${vis}${isStatic}${isAsync}${mName}(${paramList.join(', ')}): ${mRet} {\n    ${mBody}\n  }`);
        }

        const tmc = `class ${name}${extStr} {\n${memberLines.join('\n')}\n}`;
        declarations.push({
          kind: 'class',
          name,
          tmc,
        });
      } else {
        diagnostics.push({
          code: 'UNSUPPORTED_TS_SYNTAX',
          message: `Statement of kind '${stmt.getKindName()}' is not supported and will be skipped`,
          severity: 'warning',
        });
      }
    }

    if (declarations.length === 0) {
      diagnostics.push({
        code: 'NO_SUPPORTED_DECLARATIONS',
        message: 'No supported TypeScript declarations were found in the source file',
        severity: 'error',
      });
    }

    const tmcOutput = declarations.map(d => d.tmc).join('\n');

    return {
      filePath: options.filePath || undefined,
      declarations,
      tmc: tmcOutput,
      diagnostics,
    };
  } catch (err: any) {
    diagnostics.push({
      code: 'TS_PARSE_ERROR',
      message: `Failed to compile TypeScript source: ${err.message || String(err)}`,
      severity: 'error',
    });
    return { filePath: options.filePath || undefined, declarations, tmc: '', diagnostics };
  }
}
