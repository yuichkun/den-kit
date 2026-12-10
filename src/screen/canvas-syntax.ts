// Called only when the browser's syntax error has no source line.
import { parse, type Position } from 'acorn';

export function syntaxErrorLine(code: string): number | undefined {
  try {
    parse(code, { ecmaVersion: 'latest', sourceType: 'module' });
  } catch (error) {
    if (error instanceof SyntaxError) return (error as SyntaxError & { loc?: Position }).loc?.line;
  }
  return undefined;
}
