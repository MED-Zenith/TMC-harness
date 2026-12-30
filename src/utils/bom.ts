/**
 * Drop a leading UTF-8 BOM.
 *
 * Windows editors (Notepad, PowerShell's Set-Content, many IDEs) write UTF-8 with
 * a BOM. Left in place it glues itself to the first line, so line-oriented parsers
 * never see the first declaration: a single-function Python source converted to
 * nothing but NO_SUPPORTED_DECLARATIONS.
 */
export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}
