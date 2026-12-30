import * as prettier from 'prettier';

export async function formatCode(code: string): Promise<string> {
  try {
    return await prettier.format(code, {
      parser: 'typescript',
      semi: true,
      singleQuote: false,
      trailingComma: 'es5',
    });
  } catch {
    return code;
  }
}